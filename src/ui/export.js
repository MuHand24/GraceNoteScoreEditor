// 匯出: pick songs from a week or the library, choose 五線譜 or 簡譜 for each, preview, download or print.
import { h, replace } from './dom.js';
import { primary, button, iconButton, segmented, select, empty, busy, toast, orderLine, errorText, whenCalm } from './widgets.js';
import { dateLabel, isoDate, currentWeek, moveItem, safeName, filterSongs, inWeek } from './logic.js';
import { renderSheet } from '../view/sheet.js';
import { renderOverview, exportPages, sheetOrder, downloadBlob, printPages } from '../view/pdf.js';
import { sharedLoader } from '../import/queue.js';
import { recordExport } from './record.js';

const NOTATIONS = [['staff', '五線譜'], ['jianpu', '簡譜']];
const PDF = 'application/pdf';
const REMEMBERED = 'gn-notation'; // this device: { songId: 'jianpu' }, the default is not stored

function remembered() {
  try {
    const saved = JSON.parse(localStorage.getItem(REMEMBERED));
    return new Set(Object.keys(saved ?? {}).filter(id => saved[id] === 'jianpu'));
  } catch { return new Set(); }
}

function remember(ids) {
  try { localStorage.setItem(REMEMBERED, JSON.stringify(Object.fromEntries([...ids].map(id => [id, 'jianpu'])))); } catch { /* private mode: only for now */ }
}

/** Whether this browser can hand a PDF to another app. */
function canSharePdf() {
  try { return !!navigator.canShare?.({ files: [new File([''], 'a.pdf', { type: PDF })] }); } catch { return false; }
}

export async function show(el, ctx, { query }) {
  let weeks, songs;
  const fetchLists = async () => {
    const [w, s] = await Promise.all([ctx.store.listWeeks(), ctx.store.listSongs()]);
    return { weeks: [...w].sort((a, b) => a.date.localeCompare(b.date)), songs: s };
  };
  ({ weeks, songs } = await fetchLists());
  // at most 4 scores at once; the store keeps what it has fetched
  const load = sharedLoader(id => ctx.store.getSong(id), 4);
  const jianpu = remembered();
  const notationOf = id => jianpu.has(id) ? 'jianpu' : 'staff';
  function setNotation(ids, value) {
    for (const id of ids) if (value === 'jianpu') jianpu.add(id); else jianpu.delete(id);
    remember(jianpu);
  }

  const one = query.get('song');
  let source = query.get('week') && weeks.some(w => w.date === query.get('week')) ? query.get('week')
    : one ? 'library' : currentWeek(weeks.filter(w => w.items.length).map(w => w.date), isoDate(new Date())) ?? 'library';
  let rows = [], overview = false, search = '', turn = 0, ready = Promise.resolve(null);
  let moved = false, shownAs = '', gone = false;
  let made = null; // {file, job}: the PDF made for 分享, until the songs or the options change
  const build = job => exportPages(job.svgs, { title: job.overview?.title || job.name.replace(/\.pdf$/i, '') || job.songs.map(s => s.score.title).join('、') });

  function choose(value) {
    source = value;
    moved = false;
    const week = weeks.find(w => w.date === value);
    const meta = id => songs.find(s => s.id === id);
    rows = week
      ? week.items.filter(i => meta(i.songId)).map(i => ({ id: i.songId, title: meta(i.songId).title, key: i.key, order: i.order, on: true }))
      : [...songs].sort((a, b) => a.title.localeCompare(b.title, 'zh-Hant')).map(s => ({ id: s.id, title: s.title, key: null, order: null, on: false }));
  }
  choose(source);
  if (one) {
    for (const r of rows) r.on = r.id === one;
    if (source === 'library') rows.sort((a, b) => b.on - a.on);
  }

  const pages = h('div', { class: 'preview-pages' });
  const count = h('span', { class: 'quiet', role: 'status' });
  const note = h('p', { class: 'export-note', role: 'status' });
  /** The preview's result; when a newer one has replaced it before it was done, the newer. null after leaving. */
  async function latest() {
    for (;;) {
      const asked = ready;
      try {
        const job = await asked;
        if (gone) return null;
        if (asked === ready) return job;
      } catch (e) {
        if (gone) return null;
        if (asked === ready) throw e;
      }
    }
  }
  const record = (format, job) => recordExport(ctx.store, { format, songs: job.songs.map(s => s.score.id), week: job.week });
  const download = primary('下載 PDF', 'down', () => busy(download, async () => {
    try {
      const job = await latest();
      if (!job) { note.textContent = '先勾選至少一首歌。'; return; }
      note.textContent = '正在做 PDF…';
      downloadBlob(await build(job), job.name);
      record('pdf', job);
      note.textContent = `已下載 ${job.name}`;
    } catch (e) {
      note.textContent = '';
      ctx.fail(e, '匯出失敗');
    }
  }));
  /** `fresh`: just made, so a refusal may only mean that the tap is too long ago. */
  async function send({ file, job }, fresh) {
    try {
      await navigator.share({ files: [file], title: file.name.replace(/\.pdf$/, '') });
      record('share', job);
      note.textContent = '';
    } catch (e) {
      if (fresh && e.name === 'NotAllowedError') note.textContent = 'PDF 準備好了，再按一次分享';
      else {
        note.textContent = '';
        if (e.name !== 'AbortError') ctx.fail(e, '分享失敗');
      }
    }
  }
  const share = canSharePdf() ? button('分享 PDF', () => busy(share, async () => {
    // nothing is awaited before this: the share has to follow the tap at once
    if (made) return send(made, false);
    try {
      const job = await latest();
      if (!job) { note.textContent = '先勾選至少一首歌。'; return; }
      const of = turn;
      note.textContent = '正在做 PDF…';
      const blob = await build(job);
      if (of !== turn) return;
      made = { file: new File([blob], job.name, { type: PDF }), job };
    } catch (e) {
      note.textContent = '';
      return ctx.fail(e, '匯出失敗');
    }
    await send(made, true);
  })) : null;
  const print = button('列印', () => busy(print, async () => {
    try {
      const job = await latest();
      if (!job) return toast('先勾選至少一首歌');
      printPages(job.svgs, job.name.replace(/\.pdf$/, ''));
      record('print', job); // whether the dialog was cancelled, no browser says
    } catch (e) { ctx.fail(e, '列印失敗'); }
  }));

  // one choice for every ticked song; nothing is pressed when they differ, and the fold says so
  const every = segmented('全部歌曲的譜式', NOTATIONS, null, value => {
    setNotation(rows.filter(r => r.on).map(r => r.id), value);
    drawList(); preview();
  });
  const mixed = h('span', { class: 'quiet' });
  function syncEvery() {
    const kinds = new Set(rows.filter(r => r.on).map(r => notationOf(r.id)));
    [...every.children].forEach((b, i) => {
      b.setAttribute('aria-pressed', String(kinds.size === 1 && kinds.has(NOTATIONS[i][0])));
      b.disabled = !kinds.size;
    });
    mixed.textContent = kinds.size > 1 ? '各首譜式不同' : '';
  }

  // the rows that are shown in the tick list: all of a week, the matches of a library search
  const shownRows = () => weeks.some(w => w.date === source) ? rows : rows.filter(r => filterSongs([{ title: r.title }], { q: search }).length);
  const find = value => { search = value; drawList(); ticks.scrollTop = 0; };
  const searchBox = h('input', { type: 'search', class: 'export-search', placeholder: '找歌名', 'aria-label': '找歌名', oninput: e => {
    if (!e.isComposing) find(e.target.value);
  }, oncompositionend: e => find(e.target.value) });
  const all = h('input', { type: 'checkbox', 'data-focus': 'all', onchange: e => {
    for (const r of shownRows()) r.on = e.target.checked;
    drawList(); preview();
  } });
  const allRow = h('label', { class: 'check export-all' }, all, h('span', null, '全選'));
  const ticks = h('ul', { class: 'export-ticks' });
  const nothing = h('p', { class: 'muted export-nothing' });
  const each = h('ul', { class: 'export-each' });
  const move = (id, dir) => {
    const picked = rows.filter(r => r.on), i = picked.findIndex(r => r.id === id);
    rows = moveItem(rows, rows.indexOf(picked[i]), rows.indexOf(picked[i + dir]));
    moved = true;
    drawList(); preview();
  };

  // The rows are rebuilt on changes: the focus goes back to the control it was on.
  function drawList() {
    const focused = pick.contains(document.activeElement) ? document.activeElement : null;
    const key = focused?.dataset.focus, group = focused?.closest('[data-focus]')?.dataset.focus;
    const scrolled = ticks.scrollTop;
    fillList();
    ticks.scrollTop = scrolled;
    syncEvery();
    if (!focused || focused.isConnected && !focused.disabled) return;
    const find = name => name && pick.querySelector(`[data-focus="${CSS.escape(name)}"]`);
    let control = find(key ?? group);
    // moved to an end of the list: on to the other arrow
    if (control?.disabled) control = find(key.replace(/^([ud]):/, (_, way) => way === 'u' ? 'd:' : 'u:'));
    if (control && !key) control = control.querySelector('[aria-pressed="true"]');
    control?.focus({ preventScroll: true });
  }

  function fillList() {
    const ticked = id => () => !gone && rows.some(r => r.id === id && r.on);
    const week = weeks.find(w => w.date === source);
    const shown = shownRows(), picked = rows.filter(r => r.on);
    searchBox.hidden = !!week || !rows.length;
    allRow.hidden = !rows.length;
    all.checked = shown.length > 0 && shown.every(r => r.on);
    all.indeterminate = shown.some(r => r.on) && !shown.every(r => r.on);
    ticks.classList.toggle('long', !week);
    nothing.textContent = !rows.length ? week ? '這週還沒有歌。' : '總庫還沒有歌。' : shown.length ? '' : '沒有符合的歌名。';
    nothing.hidden = !nothing.textContent;
    replace(ticks, shown.map(r => {
      const meta = songs.find(s => s.id === r.id);
      // a library song is exported in the master's current key, which the list only knows once loaded
      const key = h('b', { class: r.key ? 'export-key' : 'export-key master' }, r.key ?? `原調 ${meta.key}`);
      if (!r.key && r.on) load(r.id, ticked(r.id)).then(({ score }) => { key.textContent = score.key; key.classList.remove('master'); }, () => {});
      return h('li', null,
        h('label', { class: 'check' },
          h('input', { type: 'checkbox', 'data-focus': `c:${r.id}`, checked: r.on, onchange: e => { r.on = e.target.checked; drawList(); preview(); } }),
          h('span', null, r.title || '未命名')),
        key);
    }));
    replace(each, picked.map((r, i) => {
      const title = r.title || '未命名';
      const seq = h('div', { class: 'seq' });
      if (r.order?.length) seq.append(orderLine(r.order));
      else load(r.id, ticked(r.id)).then(({ score }) => seq.append(orderLine(sheetOrder(r.order, score))), () => {});
      const notation = segmented(`${title} 的譜式`, NOTATIONS, notationOf(r.id), value => {
        setNotation([r.id], value);
        syncEvery(); preview();
      }, { class: 'small' });
      notation.dataset.focus = `n:${r.id}`;
      return h('li', null, h('strong', null, title), seq, notation,
        h('div', { class: 'export-move' },
          iconButton('arrowUp', `${title} 往前移`, () => move(r.id, -1), { class: 'plain', disabled: i === 0, 'data-focus': `u:${r.id}` }),
          iconButton('arrowDown', `${title} 往後移`, () => move(r.id, 1), { class: 'plain', disabled: i === picked.length - 1, 'data-focus': `d:${r.id}` })));
    }));
    if (!picked.length) replace(each, h('li', { class: 'muted' }, '勾選歌曲後，在這裡調整各首。'));
  }

  // What the preview is made of: it is only redrawn after a refresh when this differs.
  const signature = () => JSON.stringify([weeks.find(w => w.date === source)?.date, overview,
    rows.filter(r => r.on).map(r => [r.id, r.key, r.order, notationOf(r.id), songs.find(s => s.id === r.id)?.rev])]);

  function preview() {
    const mine = ++turn;
    const picked = rows.filter(r => r.on);
    shownAs = signature();
    note.textContent = '';
    made = null;
    if (!picked.length) {
      count.textContent = '';
      pages.removeAttribute('aria-busy');
      replace(pages, empty('勾選至少一首歌，這裡就會出現預覽。'));
      ready = Promise.resolve(null);
      return;
    }
    count.textContent = '準備預覽…';
    pages.setAttribute('aria-busy', 'true');
    if (!pages.querySelector('.sheet')) replace(pages, h('p', { class: 'busy' }, '準備預覽…'));
    const week = weeks.find(w => w.date === source);
    ready = (async () => {
      let failed = false;
      const wanted = () => mine === turn && !failed;
      const loaded = await Promise.all(picked.map(r => load(r.id, wanted))).catch(e => { failed = true; throw e; });
      const chosen = picked.map((r, i) => {
        const { score } = loaded[i];
        return { score: inWeek(score, r), order: sheetOrder(r.order, score), originalKey: score.originalKey ?? score.key, notation: notationOf(r.id) };
      });
      const cover = overview ? { title: week ? `${dateLabel(week.date)}主日歌單` : '歌單' } : null;
      const svgs = cover ? renderOverview({ title: cover.title, items: chosen.map(s => ({ title: s.score.title, titleEn: s.score.titleEn, key: s.score.key, originalKey: s.originalKey, order: s.order })) }) : [];
      for (const { score, ...options } of chosen) svgs.push(...renderSheet(score, options));
      const name = `${safeName(week ? `${week.date} 主日歌譜` : chosen.length === 1 ? chosen[0].score.title : '歌譜')}.pdf`;
      return { songs: chosen, svgs, overview: cover, name, week: week?.date };
    })();
    ready.then(job => {
      if (mine !== turn) return;
      pages.removeAttribute('aria-busy');
      count.textContent = `${week ? dateLabel(week.date) : '總庫'}，${job.songs.length} 首，${job.svgs.length} 頁`;
      replace(pages, job.svgs.map((svg, i) => {
        const copy = svg.cloneNode(true);
        copy.removeAttribute('width'); copy.removeAttribute('height'); copy.removeAttribute('style');
        copy.setAttribute('role', 'img');
        copy.setAttribute('aria-label', `第 ${i + 1} 頁`);
        return h('div', { class: 'sheet' }, copy);
      }));
    }, e => {
      if (mine !== turn) return;
      pages.removeAttribute('aria-busy');
      count.textContent = '';
      replace(pages, empty(`預覽沒有完成：${errorText(e)}`, button('再試一次', preview)));
      ctx.fail(e);
    });
  }

  const sources = () => [...weeks.map(w => [w.date, dateLabel(w.date)]), ['library', '總庫']];
  const sourcePick = select(sources(), source, { onchange: e => { choose(e.target.value); drawList(); preview(); } });
  let sourcesAs = JSON.stringify(sources());

  // Fresher lists arrived in the background: rebuild, keeping ticks, order, source and search.
  async function refresh() {
    const next = await fetchLists();
    if (gone) return;
    if (calm.blocked()) return calm.run();
    const before = new Map(rows.map((r, i) => [r.id, { on: r.on, at: i }]));
    const kept = moved;
    ({ weeks, songs } = next);
    const lost = source !== 'library' && !weeks.some(w => w.date === source);
    choose(lost ? 'library' : source);
    if (!lost) {
      for (const r of rows) r.on = before.get(r.id)?.on ?? r.on;
      if (kept || one && source === 'library') rows.sort((a, b) => (before.get(a.id)?.at ?? rows.length) - (before.get(b.id)?.at ?? rows.length));
      moved = kept;
    }
    if (sourcesAs !== JSON.stringify(sources())) {
      sourcesAs = JSON.stringify(sources());
      replace(sourcePick, sources().map(([value, text]) => h('option', { value }, text)));
    }
    sourcePick.value = source;
    drawList();
    if (signature() !== shownAs) preview();
  }
  const calm = whenCalm(el, () => refresh().catch(e => { if (!gone) ctx.fail(e); }), () => gone);
  const unsubscribe = ctx.store.onChange?.(names => {
    if (names.includes('songs') || names.includes('weeks')) calm.run();
  });
  const pick = h('section', { class: 'export-pick stack', 'aria-label': '選擇歌曲' },
    h('label', null, h('span', { class: 'lab' }, '歌單'), sourcePick),
    h('div', null, h('span', { class: 'lab', 'aria-hidden': 'true' }, '全部歌曲的譜式'), every),
    h('div', null, searchBox, allRow, ticks, nothing),
    h('label', { class: 'check' }, h('input', { type: 'checkbox', onchange: e => { overview = e.target.checked; preview(); } }), h('span', null, '第一頁放歌單總覽')),
    h('details', null, h('summary', null, h('span', null, '個別調整譜式和順序'), mixed), each));
  // on phones the options come after a long preview
  const toOptions = button('調整內容', () => {
    pick.scrollIntoView({ block: 'start' });
    sourcePick.focus({ preventScroll: true });
  }, { class: 'phone export-jump' });
  replace(el,
    h('div', { class: 'head' }, h('h1', null, '匯出 PDF'), count, toOptions, h('div', { class: 'acts phone-bar' }, print, share, download)),
    note,
    h('div', { class: 'export-columns' }, pick, h('section', { class: 'export-preview', 'aria-label': 'PDF 預覽' }, pages)));
  drawList();
  preview();
  return { destroy() { turn++; gone = true; calm.stop(); unsubscribe?.(); } };
}
