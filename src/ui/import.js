// 匯入: a queue of files, one song each: program reading → text recognition → AI check → human proofreading.
import { h, replace, icon } from './dom.js';
import { primary, button, segmented, errorText, toast } from './widgets.js';
import { attachReview, reviewItems, hasMusic, KIND_NAMES } from './logic.js';
import { loadFile } from '../import/load.js';
import { readPages } from '../import/read.js';
import { runCheck, beatIssues } from '../ai/check.js';
import { limit, saveNew, atRisk, deviceReadSize, uploadOriginals } from '../import/queue.js';
import { readTextInWorker, closeText } from '../ocr/client.js';
import { firstUseNote } from '../ocr/reread.js';
import { applyText } from '../ocr/apply.js';
import { fromMusicXML } from '../core/musicxml.js';
import { newId } from '../core/score.js';
import { can } from '../data/permissions.js';
import { fillSections } from '../core/structure.js';

const STEPS = ['程式讀譜', '讀文字', 'AI 對照', '人工校對'];
const DOING = ['正在讀譜', '正在讀歌詞與和弦']; // said under the name; the later steps have words of their own
const KINDS = [['auto', '自動判斷'], ['jianpu', '簡譜'], ['staff', '五線譜']];

// The queue outlives the page: processing goes on while other pages are open.
const jobs = [];
const away = () => {};
let kind = 'auto', merge = false, skipAi = false, redraw = away; // away: 匯入 is not the open screen

// Each stage has its own limit and a job holds a slot only while in that stage.
const reading = limit(deviceReadSize());
const asking = limit(3); // requests, over all jobs: the free quota
const saving = limit(1); // the backend locks while it writes: parallel saves would fail

const busy = job => job.state === 'waiting' || job.state === 'working';

/** Whether leaving the app now would lose work of the queue. */
export const unsaved = () => jobs.some(atRisk);

/** Stop and forget every job: after signing out nothing of them is for the next person. */
export function clear() {
  for (const job of jobs) {
    job.run?.abort();
    job.originalsRun?.abort();
    job.score = job.pages = job.originals = null;
  }
  jobs.length = 0;
  redraw();
}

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

/** Report an expired session only while 匯入 is open, so background jobs never wipe unsaved edits elsewhere. */
const failAuth = (ctx, e) => { if (e?.code === 'auth' && redraw !== away) ctx.fail(e); };

/** Take a job through its stages; used again for a retry. */
async function start(ctx, job) {
  const run = new AbortController(), { signal } = run;
  Object.assign(job, { run, state: 'waiting', note: '', saving: false, aiRun: null, originals: null, originalsNote: '', originalsRun: null });
  redraw();
  try {
    const origError = await work(ctx, job, signal);
    job.state = 'done';
    if (origError) {
      if (redraw === away) toast(`${job.name} 已存好，但原圖沒有存到，請到匯入頁重傳`, 'error');
      else failAuth(ctx, origError);
    } else if (redraw === away) {
      // on this screen its card says so, and a toast would cover the cards
      toast(`${job.name} 匯入完成`);
    }
  } catch (e) {
    if (signal.aborted) return; // cancel() has said so already, and a retry may be under way
    console.error(e);
    job.state = 'failed';
    job.saving = false;
    job.note = errorText(e?.code ? e : e?.message || e);
    failAuth(ctx, e);
  }
  redraw();
}

function removeJob(job) {
  job.originalsRun?.abort();
  job.originalsRun = null;
  job.score = job.pages = job.originals = null;
  const i = jobs.indexOf(job);
  if (i >= 0) jobs.splice(i, 1);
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
  if (!hasMusic(found.score)) throw new Error('沒有讀到任何小節。請換清楚一點的圖，或改選樂譜類型。');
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
    score = { ...score, id: newId(), title: score.title?.trim() || job.name };
    // names printed on the page, read by the program or by the AI, come first; a file says itself what it has
    if (!musicxml) score = fillSections(score);
    score = attachReview(score, issues);
    job.score = score;
    job.pages = pages;
  }
  job.state = 'working';
  step(3, '等待儲存');
  let origError = null;
  await saving.run(async () => {
    job.saving = job.saveTried = true;
    step(3, '儲存中…');
    const meta = await saveNew(ctx.store, score);
    job.id = meta.id;
    job.name = meta.title;
    const pending = pages.map((p, page) => ({ page, canvas: p.canvas }));
    const res = await uploadOriginals(pending, async ({ page, canvas }) => {
      const picture = await jpeg(canvas);
      signal.throwIfAborted(); // signed out meanwhile: the rest is not sent in someone else's name
      await ctx.store.putOriginal(meta.id, page, picture);
    }, { signal });
    if (res.aborted) return;
    if (res.error) {
      job.originals = res.left;
      job.originalsNote = `歌已存好，但原圖沒有存到：${errorText(res.error)}`;
      origError = res.error;
    }
  }, { signal });
  signal.throwIfAborted();
  job.left = reviewItems(score).length;
  job.score = job.pages = null;
  job.saving = false;
  step(3);
  return origError;
}

/** Upload only the original pages that failed earlier, through the same `saving` limit. */
async function retryOriginals(ctx, job) {
  if (job.originalsRun || !job.originals?.length) return;
  const run = new AbortController(), { signal } = run;
  job.originalsRun = run;
  job.originalsNote = '等待重傳原圖…';
  redraw();
  let res;
  try {
    res = await saving.run(async () => {
      if (signal.aborted) return { left: job.originals, error: null, aborted: true };
      const pending = job.originals;
      const total = pending.length;
      let done = 0;
      const say = () => {
        job.originalsNote = total > 1 ? `正在重傳原圖（第 ${done + 1}／${total} 頁）…` : '正在重傳原圖…';
        redraw();
      };
      say();
      return uploadOriginals(pending, async ({ page, canvas }) => {
        const picture = await jpeg(canvas);
        signal.throwIfAborted(); // signed out or removed meanwhile: do not send under another account
        await ctx.store.putOriginal(job.id, page, picture);
        done++;
        if (!signal.aborted && done < total) say();
      }, { signal });
    }, { signal });
  } catch (e) {
    if (signal.aborted) return;
    res = { left: job.originals, error: e, aborted: false };
  } finally {
    if (job.originalsRun === run) job.originalsRun = null;
  }
  if (signal.aborted || res.aborted) return;
  if (res.error) {
    job.originals = res.left;
    job.originalsNote = `歌已存好，但原圖沒有存到：${errorText(res.error)}`;
    redraw();
    if (redraw === away) toast(`${job.name} 已存好，但原圖沒有存到，請到匯入頁重傳`, 'error');
    else failAuth(ctx, res.error);
    return;
  }
  job.originals = null;
  job.originalsNote = '';
  redraw();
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

/** What the card says under the name. */
function noteOf(job) {
  if (job.state === 'waiting') return '排隊中';
  if (job.state === 'cancelled') return '已取消';
  if (job.state === 'failed') return `沒有完成：${job.note}`;
  if (job.state === 'done') return job.left ? `讀好了，有 ${job.left} 處要確認` : '讀好了，沒有特別要確認的地方';
  const ai = job.aiRun;
  if (!ai) return [DOING[job.step], job.note].filter(Boolean).join('，');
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
  const name = h('strong'), label = h('span', { class: 'quiet' });
  const steps = STEPS.map(() => h('li'));
  const list = h('ol', { class: 'steps' }, steps);
  const note = h('p'), textNote = h('p'), aiNote = h('p'), origNote = h('p');
  const open = primary('開始校對', null, null, { href: '#/import' });
  const retryOrig = button('重傳原圖', () => retryOriginals(ctx, job));
  const retry = button('再試一次', () => { start(ctx, job); focus(); });
  const skip = button('略過 AI', () => { job.aiRun?.skip(); stop.focus({ preventScroll: true }); });
  const stop = button('取消', () => { cancel(job); focus(); });
  const remove = h('button', { type: 'button', class: 'link', onclick: () => removeJob(job) }, '移除');
  const actions = [open, retryOrig, retry, skip, stop, remove];
  const card = h('article', { class: 'job' },
    h('div', { class: 'job-line' },
      h('div', { class: 'job-main' }, name, label, note, textNote, aiNote, origNote),
      h('div', { class: 'job-actions' }, actions)),
    list);
  // the pressed button is gone: go on to the next one, not to the top of the page
  const focus = () => actions.find(a => !a.hidden)?.focus({ preventScroll: true });

  card.update = () => {
    const { state, step } = job;
    setText(name, job.name);
    setLine(label, job.label ?? (job.files.length > 1 ? `${job.files.length} 張圖` : ''), 'quiet');
    steps.forEach((li, i) => {
      const skipped = i === 1 && job.text === 'skip' || i === 2 && job.ai === 'skip';
      const at = i < step ? 'done' : i === step ? (state === 'failed' ? 'failed' : 'now') : '';
      setText(li, STEPS[i] + (skipped ? ' 略過' : ''));
      setClass(li, `${at} ${skipped ? 'skipped' : ''}`);
      if (at !== 'now') li.removeAttribute('aria-current');
      else li.setAttribute('aria-current', 'step');
    });
    setShown(list, state === 'working' || state === 'failed');
    setLine(note, state === 'done' && job.left && !can(ctx.user, 'edit') ? `${noteOf(job)}，請有編輯權限的人校對` : noteOf(job), state === 'failed' ? 'warn small' : 'quiet');
    setLine(textNote, job.textNote, 'warn small');
    setLine(aiNote, job.aiNote, 'quiet');
    setLine(origNote, job.originalsNote, job.originalsRun ? 'quiet' : 'warn small');
    setShown(open, state === 'done');
    if (state === 'done') {
      const mayEdit = can(ctx.user, 'edit');
      open.setAttribute('href', `#/${mayEdit ? 'edit' : 'read'}/${encodeURIComponent(job.id)}`);
      setText(open.querySelector('.primary-label'), mayEdit ? '開始校對' : '看譜');
    }
    const needOrig = state === 'done' && !!job.originals?.length;
    const hadOrigFocus = document.activeElement === retryOrig;
    setShown(retryOrig, needOrig);
    setText(retryOrig, job.originalsRun ? '重傳原圖中…' : '重傳原圖');
    retryOrig.disabled = !!job.originalsRun;
    if (job.originalsRun) retryOrig.setAttribute('aria-busy', 'true');
    else retryOrig.removeAttribute('aria-busy');
    if (hadOrigFocus && !needOrig) focus();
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
  const input = h('input', { type: 'file', class: 'sr', tabindex: -1, multiple: true, accept: '.pdf,.png,.jpg,.jpeg,.webp,.musicxml,.xml,.mxl,application/pdf,image/*', 'aria-label': '選擇樂譜檔案', onchange: e => { enqueue(ctx, e.target.files); e.target.value = ''; } });
  const drop = h('div', { class: 'drop' },
    primary('選擇樂譜檔案', 'upload', null),
    h('p', null, '也可以把檔案拖到這裡，一次多份。'),
    h('p', { class: 'quiet' }, 'PDF、PNG、JPG、MusicXML'),
    input);
  // the button and the rest of the area both open the file chooser
  drop.addEventListener('click', e => { if (e.target !== input) input.click(); });
  drop.addEventListener('dragover', e => { e.preventDefault(); drop.classList.add('over'); });
  drop.addEventListener('dragleave', e => { if (!drop.contains(e.relatedTarget)) drop.classList.remove('over'); });
  drop.addEventListener('drop', e => { e.preventDefault(); drop.classList.remove('over'); enqueue(ctx, e.dataTransfer.files); });

  // the folded settings say in their heading what is not as usual
  const changed = h('span', { class: 'quiet' });
  const sayChanged = () => {
    const list = [kind !== 'auto' && `只當${KINDS.find(k => k[0] === kind)[1]}讀`, merge && '多張圖算一首', skipAi && ctx.store.capabilities.ai && '不送 AI'].filter(Boolean);
    changed.textContent = list.length ? `已改：${list.join('、')}` : '';
  };
  sayChanged();
  const check = (text, value, set) => h('label', { class: 'check' }, h('input', { type: 'checkbox', checked: value, onchange: e => { set(e.target.checked); sayChanged(); } }), h('span', null, text));
  const settings = h('details', { class: 'import-settings' },
    h('summary', null, h('span', null, '匯入設定'), changed),
    h('div', { class: 'stack' },
      h('div', null, h('span', { class: 'lab', 'aria-hidden': 'true' }, '譜的種類'), segmented('樂譜類型', KINDS, kind, v => { kind = v; sayChanged(); })),
      check('一次選的多張圖片是同一首歌（依檔名排頁）', merge, v => { merge = v; }),
      ctx.store.capabilities.ai && check('這次不送 AI 對照（樂譜上有個人資料時）', skipAi, v => { skipAi = v; })));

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

  replace(el, h('div', { class: 'head' }, h('h1', null, '匯入樂譜')),
    h('div', { class: 'import-columns' },
      h('section', { class: 'import-pick' }, drop, settings,
        !ctx.store.capabilities.ai && h('p', { class: 'quiet' }, '目前沒有 AI 對照，只用程式讀譜。')),
      h('section', { class: 'import-queue' }, h('div', { class: 'queue-head' }, h('h2', null, '處理中的樂譜'), cancelAll), queue,
        ctx.store.capabilities.ai && h('p', { class: 'quiet' }, '當天的 AI 額度用完時，會跳過 AI 對照，仍然可以校對。'))));
  draw();
  return { destroy() { stopClock(); if (redraw === draw) redraw = away; } };
}
