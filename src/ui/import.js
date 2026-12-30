// 匯入: a queue of files, one song each: program reading → text recognition → AI check → human proofreading.
import { h, replace, icon } from './dom.js';
import { primary, button, segmented, errorText, toast } from './widgets.js';
import { attachReview, reviewItems, KIND_NAMES } from './logic.js';
import { loadFile } from '../import/load.js';
import { readPages } from '../import/read.js';
import { runCheck } from '../ai/check.js';
import { readTextInWorker, closeText } from '../ocr/client.js';
import { firstUseNote } from '../ocr/reread.js';
import { applyText } from '../ocr/apply.js';
import { fromMusicXML } from '../core/musicxml.js';
import { newId } from '../core/score.js';

const STEPS = ['程式讀譜', '讀文字', 'AI 對照', '人工校對'];

// The queue outlives the page: processing goes on while other pages are open.
const jobs = [];
let kind = 'auto', merge = false, skipAi = false, running = false, redraw = () => {};

const isImage = f => f.type.startsWith('image/') || /\.(png|jpe?g|webp|gif|bmp)$/i.test(f.name);
const baseName = f => f.name.replace(/\.[^.]+$/, '').trim() || '未命名';

function enqueue(ctx, fileList) {
  const files = [...fileList].sort((a, b) => a.name.localeCompare(b.name, 'zh-Hant', { numeric: true }));
  if (!files.length) return;
  const images = files.filter(isImage);
  const groups = merge && images.length > 1 ? [images, ...files.filter(f => !isImage(f)).map(f => [f])] : files.map(f => [f]);
  for (const group of groups) jobs.push({ files: group, name: baseName(group[0]), kind, skipAi, step: 0, state: 'waiting', note: '' });
  redraw();
  run(ctx);
}

async function run(ctx) {
  if (running) return;
  running = true;
  let job;
  while ((job = jobs.find(j => j.state === 'waiting'))) {
    job.state = 'working';
    redraw();
    try {
      await work(ctx, job);
      job.state = 'done';
      toast(`${job.name} 匯入完成`);
    } catch (e) {
      console.error(e);
      job.state = 'failed';
      job.note = errorText(e?.code ? e : e?.message || e);
    }
    redraw();
  }
  closeText(); // the model's memory, once the batch is through
  running = false;
}

const jpeg = canvas => new Promise((ok, no) => canvas.toBlob(b => b ? ok(b) : no(new Error('無法保存原圖')), 'image/jpeg', .9));

async function work(ctx, job) {
  const step = (n, note = '') => { job.step = n; job.note = note; redraw(); };
  step(0);
  job.aiNote = job.textNote = '';
  let score = job.score, pages = job.pages ?? [];
  if (!score) {
    let issues = [];
    const loaded = [];
    for (const file of job.files) loaded.push(await loadFile(file));
    const xml = loaded.find(l => l.kind === 'musicxml');
    if (xml) {
      score = fromMusicXML(xml.text);
      job.label = 'MusicXML';
      job.ai = job.text = 'skip';
    } else {
      pages = loaded.flatMap(l => l.pages);
      const read = await readPages(pages, { kind: job.kind, onProgress: p => step(0, p.total > 1 ? `第 ${Math.min(p.done + 1, p.total)}／${p.total} 頁` : '') });
      score = read.score;
      job.label = KIND_NAMES[read.notation];
      if (!score.measures.length) throw new Error('沒有讀到任何小節。請換清楚一點的圖，或改選樂譜類型。');
      score = await addText(job, score, pages, read.readings, step);
      if (job.skipAi || !ctx.store.capabilities.ai) {
        job.ai = 'skip';
        job.aiNote = job.skipAi ? '這份沒有送給 AI。' : '沒有 AI 對照，請直接人工校對。';
      } else {
        step(2);
        try {
          const checked = await runCheck(score, pages, (images, prompt) => ctx.store.ask(images, prompt), {
            onProgress: p => { if (p.stage === 'ai-recheck') step(2, `複查 ${p.done}／${p.total} 小節`); },
          });
          ({ score, issues } = checked);
          job.aiNote = checked.message ?? '';
          if (checked.error) job.ai = 'skip';
        } catch (e) {
          job.ai = 'skip';
          job.aiNote = `AI 對照沒有完成：${errorText(e)}`;
        }
      }
    }
    // an import is always a new song, also when the file is a copy of one in the library
    score = attachReview({ ...score, id: newId(), title: score.title?.trim() || job.name }, issues);
    job.score = score; // a retry after a failed save must not read and ask again
    job.pages = pages;
  }
  step(3, '儲存中…');
  const meta = await ctx.store.saveSong(score, {});
  job.id = meta.id;
  job.name = meta.title;
  try {
    for (let i = 0; i < pages.length; i++) await ctx.store.putOriginal(meta.id, i, await jpeg(pages[i].canvas));
  } catch (e) {
    job.aiNote = `歌已存好，但原圖沒有存到：${errorText(e)}`;
  }
  job.left = reviewItems(score).length;
  job.score = job.pages = null;
  step(3);
}

/** The printed words and header texts. The import goes on without them when this fails (offline, say). */
async function addText(job, score, pages, readings, step) {
  step(1);
  try {
    const first = await firstUseNote();
    step(1, first);
    const text = await readTextInWorker(pages, readings, {
      onProgress: p => step(1, p.download !== undefined
        ? `${first || '載入文字辨識'}${first && p.download < 1 ? `（${Math.round(p.download * 100)}%）` : ''}`
        : p.total > 1 ? `第 ${Math.min(Math.floor(p.done) + 1, p.total)}／${p.total} 頁` : `${Math.round(p.done * 100)}%`),
    });
    return applyText(score, text);
  } catch (e) {
    console.error(e);
    closeText();
    job.text = 'skip';
    job.textNote = '沒有讀到文字（離線或裝置不支援），歌詞、和弦和抬頭請自己填。';
    return score;
  }
}

export async function show(el, ctx) {
  const queue = h('div', { class: 'queue' });
  const input = h('input', { type: 'file', multiple: true, accept: '.pdf,.png,.jpg,.jpeg,.webp,.musicxml,.xml,.mxl,application/pdf,image/*', 'aria-label': '選擇樂譜檔案', onchange: e => { enqueue(ctx, e.target.files); e.target.value = ''; } });
  const drop = h('label', { class: 'drop' },
    h('span', { class: 'drop-icon' }, icon('upload', 36)),
    h('strong', null, '把樂譜拖到這裡'),
    h('span', null, '或點一下選擇檔案，可以一次多份'),
    h('span', { class: 'muted small' }, 'PDF、PNG、JPG、MusicXML'),
    input);
  drop.addEventListener('dragover', e => { e.preventDefault(); drop.classList.add('over'); });
  drop.addEventListener('dragleave', () => drop.classList.remove('over'));
  drop.addEventListener('drop', e => { e.preventDefault(); drop.classList.remove('over'); enqueue(ctx, e.dataTransfer.files); });

  const check = (text, value, set) => h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: value, onchange: e => set(e.target.checked) }), h('span', null, text));

  redraw = () => {
    if (!jobs.length) { replace(queue, h('div', { class: 'empty' }, h('p', null, '還沒有檔案。選好樂譜後，進度會出現在這裡。'))); return; }
    replace(queue, [...jobs].reverse().map(job => {
      const steps = h('ol', { class: 'steps' }, STEPS.map((name, i) => {
        const skipped = i === 1 && job.text === 'skip' || i === 2 && job.ai === 'skip';
        const state = job.state === 'waiting' ? '' : job.state === 'done' ? (i < 3 ? 'done' : 'now') : i < job.step ? 'done' : i === job.step ? (job.state === 'failed' ? 'failed' : 'now') : '';
        const suffix = skipped ? ' 略過' : state === 'now' && job.state === 'working' ? '中' : '';
        return h('li', { class: `${state} ${skipped ? 'skipped' : ''}`, 'aria-current': state === 'now' ? 'step' : null }, name + suffix);
      }));
      return h('article', { class: 'job' },
        h('div', { class: 'job-main' },
          h('strong', null, job.name), h('span', { class: 'muted small' }, job.label ?? (job.files.length > 1 ? `${job.files.length} 張圖` : '')),
          steps,
          job.note ? h('p', { class: job.state === 'failed' ? 'warn small' : 'muted small' }, job.note) : null,
          job.textNote ? h('p', { class: 'warn small' }, job.textNote) : null,
          job.aiNote ? h('p', { class: 'muted small' }, job.aiNote) : null,
          job.state === 'waiting' ? h('p', { class: 'muted small' }, '排隊中') : null),
        job.state === 'done' && primary(job.left ? `校對 ${job.left} 處` : '開啟校對', 'arrowRight', null, { href: `#/edit/${encodeURIComponent(job.id)}` }),
        job.state === 'failed' && button('再試一次', () => { job.state = 'waiting'; job.note = ''; redraw(); run(ctx); }),
        job.state !== 'working' && h('button', { type: 'button', class: 'link', 'aria-label': `從清單移除 ${job.name}`, onclick: () => { jobs.splice(jobs.indexOf(job), 1); redraw(); } }, '移除'));
    }));
  };

  replace(el, h('h1', null, '匯入樂譜'),
    h('div', { class: 'import-columns' },
      h('section', { class: 'import-pick' },
        segmented('樂譜類型', [['auto', '自動判斷'], ['jianpu', '簡譜'], ['staff', '五線譜']], kind, v => { kind = v; }),
        drop,
        check('一次選的多張圖片是同一首歌（依檔名排頁）', merge, v => { merge = v; }),
        ctx.store.capabilities.ai
          ? check('這次不送 AI 對照（樂譜上有個人資料時）', skipAi, v => { skipAi = v; })
          : h('p', { class: 'muted small' }, '目前沒有 AI 對照，只用程式讀譜。')),
      h('section', { class: 'import-queue' }, h('h2', null, '處理中的樂譜'), queue,
        ctx.store.capabilities.ai && h('p', { class: 'muted small' }, '當天的 AI 額度用完時，會跳過 AI 對照，仍然可以校對。'))));
  redraw();
  const mine = redraw;
  return { destroy() { if (redraw === mine) redraw = () => {}; } };
}
