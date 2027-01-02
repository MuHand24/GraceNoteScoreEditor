// 總庫: search, filter, sort, the song menu, and picking several songs for a week or to delete.
import { h, replace } from './dom.js';
import { toast, button, primary, moreButton, openMenu, attachMenu, select, empty, whenCalm, keepPlace } from './widgets.js';
import { filterSongs, sortSongs, keepPicked, pickRange, pickState, pickAll, pickText, KIND_NAMES } from './logic.js';
import { downloadSong, renameSong, deleteSong, deleteSongs, reportDeleted, addToWeek, addAllToWeek, isAdding, onAdding } from './songs.js';
import { can, canDelete } from '../data/permissions.js';

const COLUMNS = [['title', '歌名', 'c-title'], ['key', '原調', 'c-key'], ['chars', '字數', 'c-chars'], ['tempo', '拍速', 'c-tempo'], ['time', '拍號', 'c-time'], ['source', '原譜', 'c-source'], ['lastUsed', '上次使用', 'c-last']];
const NONE = { q: '', len: '', key: '', tempo: '', meter: '' };
let filters = { ...NONE }, sort = { by: 'title', dir: 1 };

export async function show(el, ctx) {
  let ready = false, closed = false;
  const calm = whenCalm(el, refresh, () => !ready);
  const off = ctx.store.onChange?.(names => { if (names.includes('songs')) calm.run(); });
  // a song on its way into a week: show it, then read again for 上次使用 (a local store reports nothing itself)
  const offAdding = onAdding(() => { if (ready) { keepPlace(table, draw); calm.run(); } });
  let picking = false, picked = new Set(), anchor = null, shown = [];
  let job = null, progress = null; // the deletion under way and what it says
  const stop = () => {
    closed = true; calm.stop(); off?.(); offAdding();
    document.removeEventListener('keydown', escape);
    if (job) job.stopped = job.left = true;
  };
  // what this person may not do is not on the screen
  const mayPlan = can(ctx.user, 'week'), mayEdit = can(ctx.user, 'edit'), mayImport = can(ctx.user, 'import'), mayDelete = canDelete(ctx.store);
  let songs;
  try { songs = await ctx.store.listSongs(); } catch (e) { stop(); throw e; }
  const count = h('span', { class: 'quiet', 'aria-live': 'polite' });
  const table = h('div', { class: `table-wrap${mayPlan ? '' : ' no-add'}` });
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
    mayEdit && { label: '開啟編輯', run: () => ctx.go(`#/edit/${encodeURIComponent(song.id)}`) },
    { label: '預覽和匯出 PDF', run: () => ctx.go(`#/export?song=${encodeURIComponent(song.id)}`) },
    mayPlan && { label: '加入歌單', run: () => addSong(song) },
    mayEdit && { label: '重新命名', run: async () => { if (await renameSong(ctx, song.id, song.title)) reload(); } },
    { label: '下載 MusicXML', run: () => downloadSong(ctx, song.id) },
    mayDelete && '-',
    mayDelete && { label: '刪除', danger: true, run: async () => { if (await deleteSong(ctx, song.id, song.title)) reload(); } },
  ];

  const clear = h('button', { type: 'button', class: 'link', onclick: () => {
    filters = { ...NONE };
    for (const [k, c] of Object.entries(controls)) c.value = filters[k];
    draw();
    search.focus(); // the button is gone
  } }, '清除條件');

  /* ---------- picking ---------- */

  const mode = button('選取', () => setPicking(!picking));
  const hint = h('span', { class: 'quiet desk' });
  const head = h('div', { class: 'list-head' }, hint, clear, mode);
  const status = h('span', { class: 'pick-count', role: 'status' });
  const all = button('全選', () => { if (!job) { picked = pickAll(picked, shown); anchor = null; showPicks(); } });
  const add = button('加入歌單', addPicked);
  const remove = button('刪除', removePicked, { class: 'danger' });
  const halt = button('停止', () => { if (job) { job.stopped = true; showPicks(); } });
  const bar = h('div', { class: 'pick-bar', role: 'group', 'aria-label': '選取的歌' }, status, h('div', { class: 'pick-acts' }, all, add, remove, halt));

  function setPicking(on) {
    if (progress) return;
    picking = on;
    picked = new Set();
    anchor = null;
    keepPlace(table, draw);
    mode.focus({ preventScroll: true });
  }

  function escape(e) {
    if (e.key !== 'Escape' || !picking || e.defaultPrevented || e.isComposing || document.querySelector('dialog[open], .menu')) return;
    // there Escape has a use of its own
    if (e.target.matches('select') || e.target === search && search.value) return;
    setPicking(false);
  }

  function pick(id, range) {
    if (progress) return;
    const on = !picked.has(id);
    for (const x of range ? pickRange(shown, anchor, id) : [id]) {
      if (on) picked.add(x);
      else picked.delete(x);
    }
    anchor = id;
    showPicks();
  }

  /** The ticks and the bar, without drawing the table again. */
  function showPicks() {
    for (const box of table.querySelectorAll('.c-pick input')) {
      box.checked = picked.has(box.value);
      box.disabled = !!progress;
      box.closest('tr').classList.toggle('picked', box.checked);
    }
    bar.hidden = !picking;
    head.classList.toggle('picking', picking);
    mode.hidden = !songs.length || !mayPlan && !mayDelete;
    mode.disabled = !!progress;
    mode.textContent = picking ? '完成' : '選取';
    hint.textContent = picking ? '點一列就選取，按住 Shift 再點可選一整段' : '按右鍵、長按或點 ⋯ 看更多操作';
    const state = pickState(picked, shown);
    const text = progress ? progress + (job.stopped ? '，這首完成後停止' : '') : pickText(state);
    if (status.textContent !== text) status.textContent = text;
    all.hidden = !!progress;
    add.hidden = !!progress || !mayPlan;
    remove.hidden = !!progress || !mayDelete;
    halt.hidden = !progress;
    halt.setAttribute('aria-disabled', !!job?.stopped);
    all.textContent = state.all ? '全部取消' : '全選';
    all.disabled = !state.all && !shown.length;
    const adding = [...picked].some(isAdding);
    add.textContent = adding ? '加入中…' : '加入歌單';
    for (const b of [add, remove]) { b.disabled = !state.count; b.setAttribute('aria-disabled', adding); }
  }

  /** In the order of the library, those the search hides too. */
  const chosen = () => sortSongs(songs.filter(s => picked.has(s.id)), sort.by, sort.dir);

  /** After an action its button is off or gone: the keyboard goes on from the bar. */
  function refocus() {
    const at = document.activeElement;
    if (at && at !== document.body && !at.disabled && !at.closest('[hidden]')) return;
    [all, mode, search].find(b => !b.disabled && !b.closest('[hidden]'))?.focus({ preventScroll: true });
  }

  async function addPicked() {
    const list = chosen();
    if (job || !list.length || list.some(s => isAdding(s.id)) || !await addAllToWeek(ctx, list) || closed) return;
    for (const s of list) picked.delete(s.id);
    showPicks();
    refocus();
  }

  async function removePicked() {
    const list = chosen();
    if (job || !list.length || list.some(s => isAdding(s.id))) return;
    const mine = job = { stopped: false, left: false };
    const result = await deleteSongs(ctx, list, mine, {
      onSong: n => {
        progress = `${ctx.store.capabilities.shared ? '送出' : '刪除'}中 ${n}／${list.length}`;
        if (closed) return;
        showPicks();
        if (n === 1) halt.focus({ preventScroll: true });
      },
      onDone: song => {
        songs = songs.filter(s => s.id !== song.id);
        keepPlace(table, draw);
      },
    });
    job = progress = null;
    if (!closed) showPicks();
    if (!result) return;
    if (!closed) refocus();
    const { failed, ended } = result;
    await reportDeleted(ctx, list, result, mine);
    if (failed.length && !ended) reload();
  }

  function draw() {
    if (closed) return;
    picked = keepPicked(picked, songs);
    if (!songs.length) picking = false;
    drawTable();
    showPicks();
  }

  function drawTable() {
    clear.hidden = !Object.values(filters).some(Boolean);
    const rows = sortSongs(filterSongs(songs, filters), sort.by, sort.dir);
    shown = rows.map(s => s.id);
    count.textContent = `${rows.length} 首`;
    if (!songs.length) {
      replace(table, empty(mayImport ? '總庫還沒有歌。匯入第一份樂譜吧。' : '總庫還沒有歌。'));
      return;
    }
    if (!rows.length) { replace(table, empty('沒有符合的歌。放寬一個條件，或清除條件。')); return; }
    const cell = (cls, ...c) => h('td', { class: cls }, c);
    replace(table, h('table', null,
      h('thead', null, h('tr', null,
        picking && h('th', { class: 'c-pick' }, h('span', { class: 'sr' }, '選取')),
        COLUMNS.map(([by, label, cls]) => h('th', { scope: 'col', class: cls, 'aria-sort': sort.by === by ? (sort.dir > 0 ? 'ascending' : 'descending') : 'none' },
          h('button', { type: 'button', onclick: () => { sort = { by, dir: sort.by === by ? -sort.dir : 1 }; draw(); table.querySelector(`th.${cls} button`)?.focus(); } },
            label, sort.by === by ? (sort.dir > 0 ? ' ▲' : ' ▼') : ''))),
        !picking && [mayPlan && h('th', { class: 'c-add' }, h('span', { class: 'sr' }, '加入歌單')),
          h('th', { class: 'c-more' }, h('span', { class: 'sr' }, '選單'))])),
      h('tbody', null, rows.map(song => {
        const title = song.title || '未命名';
        const href = `#/${mayEdit ? 'edit' : 'read'}/${encodeURIComponent(song.id)}`;
        const more = (x, y, from) => openMenu(x, y, title, items(song), from);
        const used = song.lastUsed ? song.lastUsed.replaceAll('-', '/') : '尚未使用';
        const source = KIND_NAMES[song.source] ?? '';
        // phones: one quiet line, without what is not known
        const [, month, day] = song.lastUsed?.split('-') ?? [];
        const brief = [song.tempo ? `拍速 ${song.tempo}` : null, month ? `上次 ${Number(month)}/${Number(day)}` : null].filter(Boolean).join('，');
        const row = h('tr', picking ? { onclick: e => pick(song.id, e.shiftKey) } : null,
          picking && cell('c-pick', h('input', { type: 'checkbox', value: song.id, 'aria-label': title })),
          h('th', { scope: 'row', class: 'c-title' }, picking ? h('span', { class: 'name' }, title) : h('a', { href }, title),
            // the columns a narrow window has no room for
            h('span', { class: 'facts' }, [source, song.lastUsed ? `上次使用 ${used}` : used].filter(Boolean).join('，')),
            h('span', { class: 'brief' }, brief)),
          cell('c-key', song.key), cell('c-chars', String(song.chars ?? '')),
          cell('c-tempo', song.tempo ? String(song.tempo) : '—'),
          cell('c-time', song.time), cell('c-source', source), cell('c-last', used),
          !picking && [mayPlan && cell('c-add', button(isAdding(song.id) ? '加入中…' : '加入歌單', () => addSong(song),
            { 'aria-label': `${title} 加入歌單`, ...isAdding(song.id) && { 'aria-busy': true, 'aria-disabled': true } })),
          cell('c-more', moreButton(`${title} 的選單`, more))]);
        if (!picking) attachMenu(row, more);
        return row;
      }))));
  }

  replace(el,
    h('div', { class: 'head' }, h('h1', null, '樂譜總庫'), count, mayImport && h('div', { class: 'acts' }, primary('匯入樂譜', 'upload', null, { href: '#/import' }))),
    search,
    panel,
    head,
    table,
    bar);
  document.addEventListener('keydown', escape);
  draw();
  ready = true;
  return { destroy: stop };
}
