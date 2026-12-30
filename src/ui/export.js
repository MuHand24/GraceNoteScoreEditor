// 匯出: pick songs from a week or the library, choose 五線譜 or 簡譜 for each, preview, download or print.
import { h, replace } from './dom.js';
import { primary, button, iconButton, segmented, empty, busy, toast, orderLine, errorText } from './widgets.js';
import { dateLabel, isoDate, currentWeek, moveItem, orderOf, safeName, filterSongs, inWeek } from './logic.js';
import { renderSheet } from '../view/sheet.js';
import { renderOverview, exportPdf, downloadBlob, printPages } from '../view/pdf.js';
import { sharedLoader } from '../import/queue.js';

const NOTATIONS = [['staff', '五線譜'], ['jianpu', '簡譜']];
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

export async function show(el, ctx, { query }) {
  let weeks, songs;
  const fetchLists = async () => {
    const [w, s] = await Promise.all([ctx.store.listWeeks(), ctx.store.listSongs()]);
    weeks = [...w].sort((a, b) => a.date.localeCompare(b.date));
    songs = s;
  };
  await fetchLists();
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

  function choose(value) {
    source = value;
    moved = false;
    const week = weeks.find(w => w.date === value);
    const meta = id => songs.find(s => s.id === id);
    rows = week
      ? week.items.filter(i => meta(i.songId)).map(i => ({ id: i.songId, title: meta(i.songId).title, key: i.key, tempo: i.tempo, order: i.order, on: true }))
      : [...songs].sort((a, b) => a.title.localeCompare(b.title, 'zh-Hant')).map(s => ({ id: s.id, title: s.title, key: null, tempo: null, order: null, on: false }));
  }
  choose(source);
  if (one) {
    for (const r of rows) r.on = r.id === one;
    if (source === 'library') rows.sort((a, b) => b.on - a.on);
  }

  const list = h('div', { class: 'panel export-list' });
  const pages = h('div', { class: 'preview-pages' });
  const count = h('span', { class: 'muted small', role: 'status' });
  const note = h('p', { class: 'export-note', role: 'status' });
  /** The preview's result; when a newer one has replaced it before it was done, the newer. null after leaving. */
  async function latest() {
    for (;;) {
      const asked = ready;
      try { return await asked; } catch (e) {
        if (gone) return null;
        if (asked === ready) throw e;
      }
    }
  }
  const download = primary('下載 PDF', 'down', () => busy(download, async () => {
    try {
      const job = await latest();
      if (!job) { note.textContent = '先勾選至少一首歌。'; return; }
      note.textContent = '正在做 PDF…';
      const blob = await exportPdf(job.songs, { fileName: job.name, overview: job.overview });
      downloadBlob(blob, job.name);
      note.textContent = `已下載 ${job.name}`;
    } catch (e) {
      note.textContent = '';
      ctx.fail(e, '匯出失敗');
    }
  }));
  const print = button('列印', () => busy(print, async () => {
    try {
      const job = await latest();
      if (!job) return toast('先勾選至少一首歌');
      printPages(job.svgs, job.name.replace(/\.pdf$/, ''));
    } catch (e) { ctx.fail(e, '列印失敗'); }
  }));

  // the control above the list: every ticked song at once; nothing is pressed when they differ
  const every = segmented('全部歌曲的譜式', NOTATIONS, null, value => {
    setNotation(rows.filter(r => r.on).map(r => r.id), value);
    drawList(); preview();
  }, { class: 'compact' });
  function syncEvery() {
    const kinds = new Set(rows.filter(r => r.on).map(r => notationOf(r.id)));
    [...every.children].forEach((b, i) => {
      b.setAttribute('aria-pressed', String(kinds.size === 1 && kinds.has(NOTATIONS[i][0])));
      b.disabled = !kinds.size;
    });
  }

  // The list is rebuilt on changes: the focus goes back to the control it was on.
  function drawList() {
    const focused = list.contains(document.activeElement) ? document.activeElement : null;
    const key = focused?.dataset.focus, pressed = focused?.closest('[data-focus]')?.dataset.focus;
    const caret = focused?.type === 'search' ? focused.selectionStart : null;
    fillList();
    syncEvery();
    if (!focused) return;
    const target = list.querySelector(`[data-focus="${CSS.escape(key ?? pressed ?? '')}"]`);
    const control = !target ? null : target.disabled ? target.parentNode.querySelector('button:not([disabled])') : key ? target : target.querySelector('[aria-pressed="true"]');
    control?.focus({ preventScroll: true });
    if (caret !== null) control?.setSelectionRange(caret, caret);
  }

  function fillList() {
    const ticked = id => () => !gone && rows.some(r => r.id === id && r.on);
    const week = weeks.find(w => w.date === source);
    const shown = week ? rows : rows.filter(r => filterSongs([{ title: r.title }], { q: search }).length);
    const all = h('input', { type: 'checkbox', 'data-focus': 'all', checked: shown.length > 0 && shown.every(r => r.on), indeterminate: shown.some(r => r.on) && !shown.every(r => r.on), onchange: e => {
      for (const r of shown) r.on = e.target.checked;
      drawList(); preview();
    } });
    const searchBox = week ? null : h('input', { type: 'search', class: 'search', placeholder: '找歌名', 'aria-label': '找歌名', 'data-focus': 'search', value: search, oninput: e => {
      if (e.isComposing) return;
      search = e.target.value;
      drawList();
    }, oncompositionend: e => { search = e.target.value; drawList(); } });
    const move = (i, dir) => {
      rows = moveItem(rows, rows.indexOf(shown[i]), rows.indexOf(shown[i + dir]));
      moved = true;
      drawList(); preview();
    };
    if (!rows.length) { replace(list, h('p', { class: 'muted' }, week ? '這週還沒有歌。' : '總庫還沒有歌。')); return; }
    replace(list, searchBox, h('label', { class: 'check all' }, all, h('span', null, '全選')),
      shown.map((r, i) => {
        const meta = songs.find(s => s.id === r.id);
        const seq = h('span', { class: 'seq' });
        if (r.order) seq.append(orderLine(r.order));
        else if (r.on) load(r.id, ticked(r.id)).then(({ score }) => seq.append(orderLine(orderOf(score))), () => {});
        // a library song is exported in the master's current key, which the list only knows once loaded
        const key = h('b', { class: 'key' }, r.key ?? `原調 ${meta.key}`);
        if (!r.key && r.on) load(r.id, ticked(r.id)).then(({ score }) => { key.textContent = score.key; }, () => {});
        const notation = !r.on ? null : segmented(`${r.title || '未命名'} 的譜式`, NOTATIONS, notationOf(r.id), value => {
          setNotation([r.id], value);
          syncEvery(); preview();
        }, { class: 'compact notation', 'data-focus': `n:${r.id}` });
        return h('div', { class: 'export-row' },
          h('label', { class: 'check' },
            h('input', { type: 'checkbox', 'data-focus': `c:${r.id}`, checked: r.on, onchange: e => { r.on = e.target.checked; drawList(); preview(); } }),
            h('span', null, h('strong', null, r.title || '未命名'), key, seq)),
          iconButton('arrowUp', `${r.title} 往前移`, () => move(i, -1), { disabled: i === 0, 'data-focus': `u:${r.id}` }),
          iconButton('arrowDown', `${r.title} 往後移`, () => move(i, 1), { disabled: i === shown.length - 1, 'data-focus': `d:${r.id}` }),
          notation);
      }));
  }

  // What the preview is made of: it is only redrawn after a refresh when this differs.
  const signature = () => JSON.stringify([weeks.find(w => w.date === source)?.date, overview,
    rows.filter(r => r.on).map(r => [r.id, r.key, r.tempo, r.order, notationOf(r.id), songs.find(s => s.id === r.id)?.rev])]);

  function preview() {
    const mine = ++turn;
    const picked = rows.filter(r => r.on);
    shownAs = signature();
    note.textContent = '';
    if (!picked.length) {
      count.textContent = '';
      replace(pages, empty('勾選至少一首歌，這裡就會出現預覽。'));
      ready = Promise.resolve(null);
      return;
    }
    count.textContent = '準備預覽…';
    pages.setAttribute('aria-busy', 'true');
    const week = weeks.find(w => w.date === source);
    ready = (async () => {
      let failed = false;
      const wanted = () => mine === turn && !failed;
      const loaded = await Promise.all(picked.map(r => load(r.id, wanted))).catch(e => { failed = true; throw e; });
      const chosen = picked.map((r, i) => {
        const { score } = loaded[i];
        return { score: inWeek(score, r), order: r.order ?? orderOf(score), originalKey: score.originalKey ?? score.key, notation: notationOf(r.id) };
      });
      const cover = overview ? { title: week ? `${dateLabel(week.date)}主日歌單` : '歌單' } : null;
      const svgs = cover ? renderOverview({ title: cover.title, items: chosen.map(s => ({ title: s.score.title, titleEn: s.score.titleEn, key: s.score.key, originalKey: s.originalKey, order: s.order })) }) : [];
      for (const { score, ...options } of chosen) svgs.push(...renderSheet(score, options));
      const name = `${safeName(week ? `${week.date} 主日歌譜` : chosen.length === 1 ? chosen[0].score.title : '歌譜')}.pdf`;
      return { songs: chosen, svgs, overview: cover, name };
    })();
    ready.then(job => {
      if (mine !== turn) return;
      pages.removeAttribute('aria-busy');
      count.textContent = `${job.songs.length} 首，${job.svgs.length} 頁`;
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
  const makeTabs = () => segmented('歌曲來源', sources(), source, v => { choose(v); drawList(); preview(); }, { class: 'scroll' });
  let tabs = makeTabs(), tabsAs = JSON.stringify(sources());

  // Fresher lists arrived in the background: rebuild, keeping ticks, order, source and search.
  async function refresh() {
    const before = new Map(rows.map((r, i) => [r.id, { on: r.on, at: i }]));
    const kept = moved;
    await fetchLists();
    if (gone) return;
    const lost = source !== 'library' && !weeks.some(w => w.date === source);
    choose(lost ? 'library' : source);
    if (!lost) {
      for (const r of rows) r.on = before.get(r.id)?.on ?? r.on;
      if (kept || one && source === 'library') rows.sort((a, b) => (before.get(a.id)?.at ?? rows.length) - (before.get(b.id)?.at ?? rows.length));
      moved = kept;
    }
    if (tabsAs !== JSON.stringify(sources())) {
      const inside = tabs.contains(document.activeElement);
      const next = makeTabs();
      tabs.replaceWith(next);
      tabs = next;
      tabsAs = JSON.stringify(sources());
      if (inside) tabs.querySelector('[aria-pressed="true"]')?.focus({ preventScroll: true });
    }
    drawList();
    if (signature() !== shownAs) preview();
  }
  const unsubscribe = ctx.store.onChange?.(names => {
    if (names.includes('songs') || names.includes('weeks')) refresh().catch(e => ctx.fail(e));
  });
  replace(el,
    h('div', { class: 'page-head' }, h('h1', null, '匯出 PDF'), h('div', { class: 'head-actions' }, print, download)),
    note,
    h('div', { class: 'export-columns' },
      h('section', { class: 'export-pick', 'aria-label': '選擇歌曲' }, tabs,
        h('div', { class: 'export-every' }, h('span', { 'aria-hidden': 'true' }, '全部'), every), list,
        h('label', { class: 'check' }, h('input', { type: 'checkbox', onchange: e => { overview = e.target.checked; preview(); } }), h('span', null, '第一頁放歌單總覽'))),
      h('section', { class: 'export-preview', 'aria-label': 'PDF 預覽' }, h('div', { class: 'preview-head' }, h('h2', null, '預覽'), count), pages)));
  drawList();
  tabs.querySelector('[aria-pressed="true"]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  preview();
  return { destroy() { turn++; gone = true; unsubscribe?.(); } };
}
