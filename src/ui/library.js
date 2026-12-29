// 總庫: search, filter, sort, and the song menu.
import { h, replace } from './dom.js';
import { primary, moreButton, openMenu, attachMenu, field, select, empty } from './widgets.js';
import { filterSongs, sortSongs, KIND_NAMES } from './logic.js';
import { downloadSong, renameSong, deleteSong, addToWeek } from './songs.js';

const COLUMNS = [['title', '歌名', 'c-title'], ['chars', '字數', 'c-chars'], ['key', '原調', 'c-key'], ['tempo', '拍速', 'c-tempo'], ['time', '拍號', 'c-time'], ['source', '原譜', 'c-source'], ['lastUsed', '上次使用', 'c-last']];
const NONE = { q: '', len: '', key: '', tempo: '', meter: '' };
let filters = { ...NONE }, sort = { by: 'title', dir: 1 };

export async function show(el, ctx) {
  let songs = await ctx.store.listSongs();
  const count = h('strong', { class: 'count', 'aria-live': 'polite' });
  const table = h('div', { class: 'table-wrap' });
  const controls = {};
  const set = (name, control) => {
    controls[name] = control;
    control.addEventListener(name === 'q' ? 'input' : 'change', () => { filters[name] = control.value; draw(); });
    return control;
  };
  const options = list => [['', '不限'], ...list];
  const unique = f => [...new Set([...songs.map(s => s[f]), filters[f === 'time' ? 'meter' : f]].filter(Boolean))].sort();

  const panel = h('div', { class: 'panel filters' },
    field('歌名', set('q', h('input', { type: 'search', value: filters.q, placeholder: '例如：恩典' })), { class: 'wide' }),
    field('歌名字數', set('len', select(options([['3', '3 字以下'], ['4', '4 字'], ['5', '5 字'], ['6', '6 字以上']]), filters.len))),
    field('原調', set('key', select(options(unique('key').map(k => [k, k])), filters.key))),
    field('拍速', set('tempo', select(options([['s', '慢，75 以下'], ['m', '中，76 到 115'], ['f', '快，116 以上']]), filters.tempo))),
    field('拍號', set('meter', select(options(unique('time').map(k => [k, k])), filters.meter))));

  async function reload() {
    try { songs = await ctx.store.listSongs(); draw(); } catch (e) { ctx.fail(e); }
  }

  const items = song => [
    ctx.canEdit && { label: '開啟編輯', run: () => ctx.go(`#/edit/${encodeURIComponent(song.id)}`) },
    { label: '預覽和匯出 PDF', run: () => ctx.go(`#/export?song=${encodeURIComponent(song.id)}`) },
    ctx.canEdit && { label: '加入歌單', run: async () => { await addToWeek(ctx, song.id, song.title); reload(); } },
    ctx.canEdit && { label: '重新命名', run: async () => { if (await renameSong(ctx, song.id, song.title)) reload(); } },
    { label: '下載 MusicXML', run: () => downloadSong(ctx, song.id) },
    ctx.canEdit && '-',
    ctx.canEdit && { label: '刪除', danger: true, run: async () => { if (await deleteSong(ctx, song.id, song.title)) reload(); } },
  ];

  function draw() {
    const rows = sortSongs(filterSongs(songs, filters), sort.by, sort.dir);
    count.textContent = `${rows.length} 首`;
    if (!songs.length) {
      replace(table, empty(ctx.canEdit ? '總庫還沒有歌。匯入第一份樂譜吧。' : '總庫還沒有歌。'));
      return;
    }
    if (!rows.length) { replace(table, empty('沒有符合的歌。放寬一個條件，或清除條件。')); return; }
    const cell = (cls, ...c) => h('td', { class: cls }, c);
    replace(table, h('table', null,
      h('thead', null, h('tr', null,
        COLUMNS.map(([by, label, cls]) => h('th', { scope: 'col', class: cls, 'aria-sort': sort.by === by ? (sort.dir > 0 ? 'ascending' : 'descending') : 'none' },
          h('button', { type: 'button', onclick: () => { sort = { by, dir: sort.by === by ? -sort.dir : 1 }; draw(); table.querySelector(`th.${cls} button`)?.focus(); } },
            label, sort.by === by ? (sort.dir > 0 ? ' ▲' : ' ▼') : ''))),
        h('th', { class: 'c-more' }, h('span', { class: 'sr' }, '選單')))),
      h('tbody', null, rows.map(song => {
        const title = song.title || '未命名';
        const href = ctx.canEdit ? `#/edit/${encodeURIComponent(song.id)}` : `#/export?song=${encodeURIComponent(song.id)}`;
        const more = (x, y, from) => openMenu(x, y, title, items(song), from);
        const row = h('tr', null,
          h('th', { scope: 'row', class: 'c-title' }, h('a', { href }, title)),
          cell('c-chars', String(song.chars ?? '')), cell('c-key key', song.key), cell('c-tempo', song.tempo ? String(song.tempo) : '—'),
          cell('c-time', song.time), cell('c-source', KIND_NAMES[song.source] ?? ''), cell('c-last', song.lastUsed ? song.lastUsed.replaceAll('-', '/') : '尚未使用'),
          cell('c-more', moreButton(`${title} 的選單`, more)));
        attachMenu(row, more);
        return row;
      }))));
  }

  replace(el,
    h('div', { class: 'page-head' }, h('h1', null, '樂譜總庫'), ctx.canEdit && primary('匯入樂譜', 'plus', null, { href: '#/import' })),
    panel,
    h('div', { class: 'list-head' }, count,
      h('span', { class: 'muted small' }, '按右鍵、長按或點 ⋯ 看更多操作'),
      h('button', { type: 'button', class: 'link', onclick: () => {
        filters = { ...NONE };
        for (const [k, c] of Object.entries(controls)) c.value = filters[k];
        draw();
      } }, '清除條件')),
    table);
  draw();
}
