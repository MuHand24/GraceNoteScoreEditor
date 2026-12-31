// 總庫: search, filter, sort, and the song menu.
import { h, replace } from './dom.js';
import { button, primary, moreButton, openMenu, attachMenu, select, empty, whenCalm, keepPlace } from './widgets.js';
import { filterSongs, sortSongs, KIND_NAMES } from './logic.js';
import { downloadSong, renameSong, deleteSong, addToWeek, isAdding, onAdding } from './songs.js';

const COLUMNS = [['title', '歌名', 'c-title'], ['key', '原調', 'c-key'], ['chars', '字數', 'c-chars'], ['tempo', '拍速', 'c-tempo'], ['time', '拍號', 'c-time'], ['source', '原譜', 'c-source'], ['lastUsed', '上次使用', 'c-last']];
const NONE = { q: '', len: '', key: '', tempo: '', meter: '' };
let filters = { ...NONE }, sort = { by: 'title', dir: 1 };

export async function show(el, ctx) {
  let ready = false, closed = false;
  const calm = whenCalm(el, refresh, () => !ready);
  const off = ctx.store.onChange?.(names => { if (names.includes('songs')) calm.run(); });
  // a song on its way into a week: show it, then read again for 上次使用 (a local store reports nothing itself)
  const offAdding = onAdding(() => { if (ready) { keepPlace(table, draw); calm.run(); } });
  const stop = () => { closed = true; calm.stop(); off?.(); offAdding(); };
  let songs;
  try { songs = await ctx.store.listSongs(); } catch (e) { stop(); throw e; }
  const count = h('span', { class: 'quiet', 'aria-live': 'polite' });
  const table = h('div', { class: 'table-wrap' });
  const controls = {};
  const set = (name, control) => {
    controls[name] = control;
    control.addEventListener(name === 'q' ? 'input' : 'change', () => { filters[name] = control.value; draw(); });
    return control;
  };
  const options = (name, list) => [['', `${name}不限`], ...list];
  const filter = (name, label, list) => set(name, select(options(label, list), filters[name], { 'aria-label': label }));
  const unique = f => [...new Set([...songs.map(s => s[f]), filters[f === 'time' ? 'meter' : f]].filter(Boolean))].sort();

  const search = set('q', h('input', { type: 'search', class: 'search', value: filters.q, placeholder: '找歌名', 'aria-label': '歌名' }));
  const panel = h('div', { class: 'filters' },
    filter('len', '歌名字數', [['3', '3 字以下'], ['4', '4 字'], ['5', '5 字'], ['6', '6 字以上']]),
    filter('key', '原調', unique('key').map(k => [k, k])),
    filter('tempo', '拍速', [['s', '慢，75 以下'], ['m', '中，76 到 115'], ['f', '快，116 以上']]),
    filter('meter', '拍號', unique('time').map(k => [k, k])));

  async function reload() {
    if (closed) return;
    try { songs = await ctx.store.listSongs(); keepPlace(table, draw); } catch (e) { ctx.fail(e); }
  }

  async function refresh() {
    let next;
    try { next = await ctx.store.listSongs(); } catch { return; }
    if (calm.blocked()) return calm.run();
    if (JSON.stringify(next) === JSON.stringify(songs)) return;
    songs = next;
    for (const [name, key, label] of [['key', 'key', '原調'], ['meter', 'time', '拍號']]) {
      const control = controls[name];
      replace(control, options(label, unique(key).map(k => [k, k])).map(([value, text]) => h('option', { value }, text)));
      control.value = filters[name];
    }
    const left = table.scrollLeft;
    keepPlace(table, draw);
    table.scrollLeft = left;
  }

  const addSong = song => addToWeek(ctx, song.id, song.title);

  const items = song => [
    { label: '看譜', run: () => ctx.go(`#/read/${encodeURIComponent(song.id)}`) },
    { label: '開啟編輯', run: () => ctx.go(`#/edit/${encodeURIComponent(song.id)}`) },
    { label: '預覽和匯出 PDF', run: () => ctx.go(`#/export?song=${encodeURIComponent(song.id)}`) },
    { label: '加入歌單', run: () => addSong(song) },
    { label: '重新命名', run: async () => { if (await renameSong(ctx, song.id, song.title)) reload(); } },
    { label: '下載 MusicXML', run: () => downloadSong(ctx, song.id) },
    '-',
    { label: '刪除', danger: true, run: async () => { if (await deleteSong(ctx, song.id, song.title)) reload(); } },
  ];

  const clear = h('button', { type: 'button', class: 'link', onclick: () => {
    filters = { ...NONE };
    for (const [k, c] of Object.entries(controls)) c.value = filters[k];
    draw();
    search.focus(); // the button is gone
  } }, '清除條件');

  function draw() {
    if (closed) return;
    clear.hidden = !Object.values(filters).some(Boolean);
    const rows = sortSongs(filterSongs(songs, filters), sort.by, sort.dir);
    count.textContent = `${rows.length} 首`;
    if (!songs.length) {
      replace(table, empty('總庫還沒有歌。匯入第一份樂譜吧。'));
      return;
    }
    if (!rows.length) { replace(table, empty('沒有符合的歌。放寬一個條件，或清除條件。')); return; }
    const cell = (cls, ...c) => h('td', { class: cls }, c);
    replace(table, h('table', null,
      h('thead', null, h('tr', null,
        COLUMNS.map(([by, label, cls]) => h('th', { scope: 'col', class: cls, 'aria-sort': sort.by === by ? (sort.dir > 0 ? 'ascending' : 'descending') : 'none' },
          h('button', { type: 'button', onclick: () => { sort = { by, dir: sort.by === by ? -sort.dir : 1 }; draw(); table.querySelector(`th.${cls} button`)?.focus(); } },
            label, sort.by === by ? (sort.dir > 0 ? ' ▲' : ' ▼') : ''))),
        h('th', { class: 'c-add' }, h('span', { class: 'sr' }, '加入歌單')),
        h('th', { class: 'c-more' }, h('span', { class: 'sr' }, '選單')))),
      h('tbody', null, rows.map(song => {
        const title = song.title || '未命名';
        const href = `#/edit/${encodeURIComponent(song.id)}`;
        const more = (x, y, from) => openMenu(x, y, title, items(song), from);
        const used = song.lastUsed ? song.lastUsed.replaceAll('-', '/') : '尚未使用';
        const source = KIND_NAMES[song.source] ?? '';
        // phones: one quiet line, without what is not known
        const [, month, day] = song.lastUsed?.split('-') ?? [];
        const brief = [song.tempo ? `拍速 ${song.tempo}` : null, month ? `上次 ${Number(month)}/${Number(day)}` : null].filter(Boolean).join('，');
        const row = h('tr', null,
          h('th', { scope: 'row', class: 'c-title' }, h('a', { href }, title),
            // the columns a narrow window has no room for
            h('span', { class: 'facts' }, [source, song.lastUsed ? `上次使用 ${used}` : used].filter(Boolean).join('，')),
            h('span', { class: 'brief' }, brief)),
          cell('c-key', song.key), cell('c-chars', String(song.chars ?? '')),
          cell('c-tempo', song.tempo ? String(song.tempo) : '—'),
          cell('c-time', song.time), cell('c-source', source), cell('c-last', used),
          cell('c-add', button(isAdding(song.id) ? '加入中…' : '加入歌單', () => addSong(song),
            { 'aria-label': `${title} 加入歌單`, ...isAdding(song.id) && { 'aria-busy': true, 'aria-disabled': true } })),
          cell('c-more', moreButton(`${title} 的選單`, more)));
        attachMenu(row, more);
        return row;
      }))));
  }

  replace(el,
    h('div', { class: 'head' }, h('h1', null, '樂譜總庫'), count, h('div', { class: 'acts' }, primary('匯入樂譜', 'upload', null, { href: '#/import' }))),
    search,
    panel,
    h('div', { class: 'list-head' },
      h('span', { class: 'quiet desk' }, '按右鍵、長按或點 ⋯ 看更多操作'),
      clear),
    table);
  draw();
  ready = true;
  return { destroy: stop };
}
