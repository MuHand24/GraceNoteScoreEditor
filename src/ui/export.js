// 匯出: pick songs from a week or the library, preview the pages, download or print.
import { h, replace } from './dom.js';
import { primary, button, iconButton, segmented, empty, busy, toast, orderLine, errorText } from './widgets.js';
import { dateLabel, isoDate, currentWeek, moveItem, orderOf, safeName, filterSongs, inWeek } from './logic.js';
import { renderSheet } from '../view/sheet.js';
import { renderOverview, exportPdf, downloadBlob, printPages } from '../view/pdf.js';

export async function show(el, ctx, { query }) {
  const [weeks, songs] = await Promise.all([ctx.store.listWeeks(), ctx.store.listSongs()]);
  weeks.sort((a, b) => a.date.localeCompare(b.date));
  const cache = new Map();
  const load = id => {
    if (!cache.has(id)) cache.set(id, ctx.store.getSong(id).catch(e => { cache.delete(id); throw e; }));
    return cache.get(id);
  };

  const one = query.get('song');
  let source = query.get('week') && weeks.some(w => w.date === query.get('week')) ? query.get('week')
    : one ? 'library' : currentWeek(weeks.filter(w => w.items.length).map(w => w.date), isoDate(new Date())) ?? 'library';
  let rows = [], overview = false, search = '', turn = 0, ready = Promise.resolve(null);

  function choose(value) {
    source = value;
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
  const download = primary('下載 PDF', 'down', () => busy(download, async () => {
    try {
      const job = await ready;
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
      const job = await ready;
      if (!job) return toast('先勾選至少一首歌');
      printPages(job.svgs, job.name.replace(/\.pdf$/, ''));
    } catch (e) { ctx.fail(e, '列印失敗'); }
  }));

  function drawList() {
    const week = weeks.find(w => w.date === source);
    const shown = week ? rows : rows.filter(r => filterSongs([{ title: r.title }], { q: search }).length);
    const all = h('input', { type: 'checkbox', checked: shown.length > 0 && shown.every(r => r.on), indeterminate: shown.some(r => r.on) && !shown.every(r => r.on), onchange: e => {
      for (const r of shown) r.on = e.target.checked;
      drawList(); preview();
    } });
    const searchBox = week ? null : h('input', { type: 'search', class: 'search', placeholder: '找歌名', 'aria-label': '找歌名', value: search, oninput: e => {
      search = e.target.value;
      drawList();
      const box = list.querySelector('.search');
      box.focus();
      box.setSelectionRange(search.length, search.length);
    } });
    const move = (i, dir) => {
      rows = moveItem(rows, rows.indexOf(shown[i]), rows.indexOf(shown[i + dir]));
      drawList(); preview();
    };
    if (!rows.length) { replace(list, h('p', { class: 'muted' }, week ? '這週還沒有歌。' : '總庫還沒有歌。')); return; }
    replace(list, searchBox, h('label', { class: 'check all' }, all, h('span', null, '全選')),
      shown.map((r, i) => {
        const meta = songs.find(s => s.id === r.id);
        const seq = h('span', { class: 'seq' });
        if (r.order) seq.append(orderLine(r.order));
        else if (r.on) load(r.id).then(({ score }) => seq.append(orderLine(orderOf(score))), () => {});
        // a library song is exported in the master's current key, which the list only knows once loaded
        const key = h('b', { class: 'key' }, r.key ?? `原調 ${meta.key}`);
        if (!r.key && r.on) load(r.id).then(({ score }) => { key.textContent = score.key; }, () => {});
        return h('div', { class: 'export-row' },
          h('label', { class: 'check' },
            h('input', { type: 'checkbox', checked: r.on, onchange: e => { r.on = e.target.checked; drawList(); preview(); } }),
            h('span', null, h('strong', null, r.title || '未命名'), key, seq)),
          iconButton('arrowUp', `${r.title} 往前移`, () => move(i, -1), { disabled: i === 0 }),
          iconButton('arrowDown', `${r.title} 往後移`, () => move(i, 1), { disabled: i === shown.length - 1 }));
      }));
  }

  function preview() {
    const mine = ++turn;
    const picked = rows.filter(r => r.on);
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
      const chosen = [];
      for (const r of picked) {
        const { score } = await load(r.id);
        chosen.push({ score: inWeek(score, r), order: r.order ?? orderOf(score), originalKey: score.originalKey ?? score.key });
      }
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

  const tabs = segmented('歌曲來源', [...weeks.map(w => [w.date, dateLabel(w.date)]), ['library', '總庫']], source, v => { choose(v); drawList(); preview(); }, { class: 'scroll' });
  replace(el,
    h('div', { class: 'page-head' }, h('h1', null, '匯出 PDF'), h('div', { class: 'head-actions' }, print, download)),
    note,
    h('div', { class: 'export-columns' },
      h('section', { class: 'export-pick', 'aria-label': '選擇歌曲' }, tabs, list,
        h('label', { class: 'check' }, h('input', { type: 'checkbox', onchange: e => { overview = e.target.checked; preview(); } }), h('span', null, '第一頁放歌單總覽'))),
      h('section', { class: 'export-preview', 'aria-label': 'PDF 預覽' }, h('div', { class: 'preview-head' }, h('h2', null, '預覽'), count), pages)));
  drawList();
  tabs.querySelector('[aria-pressed="true"]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  preview();
  return { destroy() { turn++; } };
}
