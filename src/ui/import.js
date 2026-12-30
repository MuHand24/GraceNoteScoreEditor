// 匯入: a queue of files, one song each: program reading → text recognition → AI check → human proofreading.
import { h, replace, icon } from './dom.js';
import { primary, button, segmented, errorText, toast } from './widgets.js';
import { attachReview, reviewItems, KIND_NAMES } from './logic.js';
import { loadFile } from '../import/load.js';
import { readPages } from '../import/read.js';
import { runCheck, beatIssues } from '../ai/check.js';
import { limit, saveNew, deviceReadSize } from '../import/queue.js';
import { readTextInWorker, closeText } from '../ocr/client.js';
import { firstUseNote } from '../ocr/reread.js';
import { applyText } from '../ocr/apply.js';
import { fromMusicXML } from '../core/musicxml.js';
import { newId } from '../core/score.js';

const STEPS = ['程式讀譜', '讀文字', 'AI 對照', '人工校對'];

// The queue outlives the page: processing goes on while other pages are open.
const jobs = [];
let kind = 'auto', merge = false, skipAi = false, redraw = () => {};

// Each stage has its own limit and a job holds a slot only while in that stage.
const reading = limit(deviceReadSize());
const asking = limit(3); // requests, over all jobs: the free quota
const saving = limit(1); // the backend locks while it writes: parallel saves would fail

const busy = job => job.state === 'waiting' || job.state === 'working';

const isImage = f => f.type.startsWith('image/') || /\.(png|jpe?g|webp|gif|bmp)$/i.test(f.name);
const baseName = f => f.name.replace(/\.[^.]+$/, '').trim() || '未命名';

function enqueue(ctx, fileList) {
  const files = [...fileList].sort((a, b) => a.name.localeCompare(b.name, 'zh-Hant', { numeric: true }));
  if (!files.length) return;
  const images = files.filter(isImage);
  const groups = merge && images.length > 1 ? [images, ...files.filter(f => !isImage(f)).map(f => [f])] : files.map(f => [f]);
  const added = groups.map(group => ({ files: group, name: baseName(group[0]), kind, skipAi, step: 0, state: 'waiting', note: '' }));
  jobs.push(...added);
  for (const job of added) start(ctx, job); // in this order they line up
}

/** Take a job through its stages; used again for a retry. */
async function start(ctx, job) {
  const run = new AbortController(), { signal } = run;
  Object.assign(job, { run, state: 'waiting', note: '', saving: false, aiRun: null });
  redraw();
  try {
    await work(ctx, job, signal);
    job.state = 'done';
    toast(`${job.name} 匯入完成`);
  } catch (e) {
    if (signal.aborted) return; // cancel() has said so already, and a retry may be under way
    console.error(e);
    job.state = 'failed';
    job.saving = false;
    job.note = errorText(e?.code ? e : e?.message || e);
  }
  redraw();
}

function cancel(job) {
  if (!busy(job) || job.saving) return;
  job.run.abort();
  Object.assign(job, { state: 'cancelled', note: '', aiRun: null });
  // start clean next time; but a save that was tried may have arrived, so that song keeps its id
  if (!job.saveTried) job.score = job.pages = null;
  redraw();
}

const jpeg = canvas => new Promise((ok, no) => canvas.toBlob(b => b ? ok(b) : no(new Error('無法保存原圖')), 'image/jpeg', .9));

/** 程式讀譜 and 讀文字. -> { score, pages, musicxml? } */
async function read(job, signal, step) {
  job.state = 'working';
  step(0);
  const loaded = [];
  for (const file of job.files) {
    loaded.push(await loadFile(file));
    signal.throwIfAborted();
  }
  const xml = loaded.find(l => l.kind === 'musicxml');
  if (xml) {
    job.label = 'MusicXML';
    job.ai = job.text = 'skip';
    return { score: fromMusicXML(xml.text), pages: [], musicxml: true };
  }
  const pages = loaded.flatMap(l => l.pages);
  const found = await readPages(pages, { kind: job.kind, signal, onProgress: p => { if (!signal.aborted) step(0, p.total > 1 ? `第 ${Math.min(p.done + 1, p.total)}／${p.total} 頁` : ''); } });
  signal.throwIfAborted();
  job.label = KIND_NAMES[found.notation];
  if (!found.score.measures.length) throw new Error('沒有讀到任何小節。請換清楚一點的圖，或改選樂譜類型。');
  const score = await addText(job, found.score, pages, found.readings, step, signal);
  return { score, pages: pages.map(p => ({ canvas: p.canvas })) }; // the gray copy is no longer needed
}

/** AI 對照. -> { score, issues } */
async function compare(ctx, job, score, pages, signal) {
  const ai = new AbortController();
  const stop = () => ai.abort(signal.reason);
  signal.addEventListener('abort', stop, { once: true });
  const status = job.aiRun = { running: 0, since: 0, done: 0, total: 0, skip: () => ai.abort() };
  redraw();
  const ask = (images, prompt, options) => asking.run(async () => {
    if (!status.running++) status.since = Date.now();
    redraw();
    try {
      return await ctx.store.ask(images, prompt, options);
    } finally {
      status.running--;
      redraw();
    }
  }, options);
  try {
    const checked = await runCheck(score, pages, ask, {
      signal: ai.signal,
      onProgress: p => { if (p.stage === 'ai-recheck') { status.done = p.done; status.total = p.total; redraw(); } },
    });
    job.aiNote = checked.message ?? '';
    if (checked.error) job.ai = 'skip';
    return checked;
  } catch (e) {
    signal.throwIfAborted();
    job.ai = 'skip';
    job.aiNote = ai.signal.aborted ? '已略過 AI 對照，請直接人工校對。' : `AI 對照沒有完成：${errorText(e)}`;
    return { score, issues: beatIssues(score) };
  } finally {
    signal.removeEventListener('abort', stop);
    if (job.aiRun === status) job.aiRun = null;
  }
}

async function work(ctx, job, signal) {
  const step = (n, note = '') => { job.step = n; job.note = note; redraw(); };
  let score = job.score, pages = job.pages ?? [];
  if (!score) { // else: a retry after a failed save, which must not read and ask again
    Object.assign(job, { step: 0, label: undefined, ai: undefined, text: undefined, aiNote: '', textNote: '' });
    let issues = [], musicxml;
    ({ score, pages, musicxml } = await reading.run(() => read(job, signal, step), { signal })
      .finally(() => { if (reading.idle) closeText(); })); // the models' memory, once all are read
    signal.throwIfAborted();
    if (!musicxml) {
      if (job.skipAi || !ctx.store.capabilities.ai) {
        job.ai = 'skip';
        job.aiNote = job.skipAi ? '這份沒有送給 AI。' : '沒有 AI 對照，請直接人工校對。';
      } else {
        step(2);
        ({ score, issues = [] } = await compare(ctx, job, score, pages, signal));
        signal.throwIfAborted();
      }
    }
    // an import is always a new song, also when the file is a copy of one in the library
    score = attachReview({ ...score, id: newId(), title: score.title?.trim() || job.name }, issues);
    job.score = score;
    job.pages = pages;
  }
  job.state = 'working';
  step(3, '等待儲存');
  await saving.run(async () => {
    job.saving = job.saveTried = true;
    step(3, '儲存中…');
    const meta = await saveNew(ctx.store, score);
    job.id = meta.id;
    job.name = meta.title;
    try {
      for (let i = 0; i < pages.length; i++) await ctx.store.putOriginal(meta.id, i, await jpeg(pages[i].canvas));
    } catch (e) {
      job.aiNote = `歌已存好，但原圖沒有存到：${errorText(e)}`;
    }
  }, { signal });
  job.left = reviewItems(score).length;
  job.score = job.pages = null;
  job.saving = false;
  step(3);
}

/** The printed words and header texts. The import goes on without them when this fails (offline, say). */
async function addText(job, score, pages, readings, step, signal) {
  step(1);
  try {
    const first = await firstUseNote();
    signal.throwIfAborted();
    step(1, first);
    const text = await readTextInWorker(pages, readings, {
      signal,
      onProgress: p => signal.aborted || step(1, p.download !== undefined
        ? `${first || '載入文字辨識'}${first && p.download < 1 ? `（${Math.round(p.download * 100)}%）` : ''}`
        : p.total > 1 ? `第 ${Math.min(Math.floor(p.done) + 1, p.total)}／${p.total} 頁` : `${Math.round(p.done * 100)}%`),
    });
    return applyText(score, text);
  } catch (e) {
    signal.throwIfAborted();
    console.error(e);
    job.text = 'skip';
    job.textNote = '沒有讀到文字（離線或裝置不支援），歌詞、和弦和抬頭請自己填。';
    return score;
  }
}

/** What the card says under the steps. */
function noteOf(job) {
  if (job.state === 'waiting') return '排隊中';
  if (job.state === 'cancelled') return '已取消';
  const ai = job.state === 'working' && job.aiRun;
  if (!ai) return job.note;
  const now = ai.running ? `等 AI 回覆，已 ${Math.floor((Date.now() - ai.since) / 1000)} 秒` : '等待 AI 空檔';
  return ai.total ? `${now}，複查 ${ai.done}／${ai.total} 小節` : now;
}

// only real changes reach the page: a button that is replaced or rewritten loses clicks and focus
const setText = (node, text) => { if (node.textContent !== text) node.textContent = text; };
const setClass = (node, name) => { if (node.className !== name) node.className = name; };
const setShown = (node, shown) => { if (node.hidden === shown) node.hidden = !shown; };
const setLine = (node, text, name = 'muted small') => { setText(node, text ?? ''); setClass(node, name); setShown(node, !!text); };

/** One job's card. It is made once and then only updated. */
function jobCard(ctx, job) {
  const name = h('strong'), label = h('span', { class: 'muted small' });
  const steps = STEPS.map(() => h('li'));
  const note = h('p'), textNote = h('p'), aiNote = h('p');
  const open = primary('開啟校對', 'arrowRight', null, { href: '#/import' });
  const retry = button('再試一次', () => { start(ctx, job); focus(); });
  const skip = button('略過 AI', () => { job.aiRun?.skip(); stop.focus({ preventScroll: true }); });
  const stop = button('取消', () => { cancel(job); focus(); });
  const remove = h('button', { type: 'button', class: 'link', onclick: () => { jobs.splice(jobs.indexOf(job), 1); redraw(); } }, '移除');
  const actions = [open, retry, skip, stop, remove];
  const card = h('article', { class: 'job' },
    h('div', { class: 'job-main' }, name, label, h('ol', { class: 'steps' }, steps), note, textNote, aiNote),
    h('div', { class: 'job-actions' }, actions));
  // the pressed button is gone: go on to the next one, not to the top of the page
  const focus = () => actions.find(a => !a.hidden)?.focus({ preventScroll: true });

  card.update = () => {
    const { state, step } = job;
    setText(name, job.name);
    setText(label, job.label ?? (job.files.length > 1 ? `${job.files.length} 張圖` : ''));
    steps.forEach((li, i) => {
      const skipped = i === 1 && job.text === 'skip' || i === 2 && job.ai === 'skip';
      const at = state === 'waiting' ? '' : state === 'done' ? (i < 3 ? 'done' : 'now') : i < step ? 'done' : i === step ? (state === 'failed' ? 'failed' : state === 'working' ? 'now' : '') : '';
      setText(li, STEPS[i] + (skipped ? ' 略過' : at === 'now' && state === 'working' ? '中' : ''));
      setClass(li, `${at} ${skipped ? 'skipped' : ''}`);
      if (at !== 'now') li.removeAttribute('aria-current');
      else li.setAttribute('aria-current', 'step');
    });
    setLine(note, noteOf(job), state === 'failed' ? 'warn small' : 'muted small');
    setLine(textNote, job.textNote, 'warn small');
    setLine(aiNote, job.aiNote);
    setShown(open, state === 'done');
    if (state === 'done') {
      setText(open.querySelector('.primary-label'), job.left ? `校對 ${job.left} 處` : '開啟校對');
      open.setAttribute('href', `#/edit/${encodeURIComponent(job.id)}`);
    }
    setShown(retry, state === 'failed' || state === 'cancelled');
    setShown(skip, state === 'working' && !!job.aiRun);
    setShown(stop, busy(job) && !job.saving);
    setShown(remove, !busy(job));
    remove.setAttribute('aria-label', `從清單移除 ${job.name}`);
  };
  return card;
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

  const nothing = h('div', { class: 'empty' }, h('p', null, '還沒有檔案。選好樂譜後，進度會出現在這裡。'));
  queue.append(nothing);
  const cancelAll = button('全部取消', () => jobs.forEach(cancel));
  const cards = new Map();
  let timer = null;
  const stopClock = () => { clearInterval(timer); timer = null; };
  const draw = () => {
    for (const [job, card] of cards) if (!jobs.includes(job)) { card.remove(); cards.delete(job); }
    for (const job of jobs) { // new ones only come at the end, so none has to move
      if (!cards.has(job)) { cards.set(job, jobCard(ctx, job)); queue.append(cards.get(job)); }
      cards.get(job).update();
    }
    setShown(nothing, !jobs.length);
    setShown(cancelAll, jobs.filter(j => busy(j) && !j.saving).length >= 2);
    // the seconds of a waiting AI request
    if (!jobs.some(j => j.aiRun?.running)) stopClock();
    else timer ??= setInterval(draw, 1000);
  };
  redraw = draw;

  replace(el, h('h1', null, '匯入樂譜'),
    h('div', { class: 'import-columns' },
      h('section', { class: 'import-pick' },
        segmented('樂譜類型', [['auto', '自動判斷'], ['jianpu', '簡譜'], ['staff', '五線譜']], kind, v => { kind = v; }),
        drop,
        check('一次選的多張圖片是同一首歌（依檔名排頁）', merge, v => { merge = v; }),
        ctx.store.capabilities.ai
          ? check('這次不送 AI 對照（樂譜上有個人資料時）', skipAi, v => { skipAi = v; })
          : h('p', { class: 'muted small' }, '目前沒有 AI 對照，只用程式讀譜。')),
      h('section', { class: 'import-queue' }, h('div', { class: 'queue-head' }, h('h2', null, '處理中的樂譜'), cancelAll), queue,
        ctx.store.capabilities.ai && h('p', { class: 'muted small' }, '當天的 AI 額度用完時，會跳過 AI 對照，仍然可以校對。'))));
  draw();
  return { destroy() { stopClock(); if (redraw === draw) redraw = () => {}; } };
}
