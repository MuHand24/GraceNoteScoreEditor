// 歌單: one tab per Sunday; key and 歌序 here belong to that week only.
import { h, replace } from './dom.js';
import { button, primary, iconButton, moreButton, openMenu, attachMenu, dialog, confirmDialog, promptDialog, actions, field, select, orderLine, orderEditor, empty, toast, busy, whenCalm, keepPlace } from './widgets.js';
import { dateLabel, isoDate, sundayFor, currentWeek, freeSunday, moveItem, filterSongs } from './logic.js';
import { weekItem, downloadSong, renameSong, deleteSong } from './songs.js';
import { KEY_CHOICES } from '../core/pitch.js';

let chosen = null;
// the week songs are being fetched for, and the page now open: both outlive a change of screen
let adding = null, page = null;

export async function show(el, ctx, { query }) {
  // nothing from a background refresh is taken up while a change of ours is on its way
  let ready = false, pending = 0, edits = 0;
  const calm = whenCalm(el, refresh, () => !ready || pending > 0);
  const off = ctx.store.onChange?.(names => { if (names.includes('weeks') || names.includes('songs')) calm.run(); });
  const stop = () => { calm.stop(); off?.(); };
  let weeks, songs;
  try {
    [weeks, songs] = await Promise.all([ctx.store.listWeeks(), ctx.store.listSongs()]);
  } catch (e) { stop(); throw e; }
  const today = isoDate(new Date());
  if (query.get('date')) chosen = query.get('date');
  let saving = Promise.resolve();

  const sorted = () => [...weeks].sort((a, b) => a.date.localeCompare(b.date));
  const week = () => weeks.find(w => w.date === chosen);
  const pickDefault = () => { if (!week()) chosen = currentWeek(weeks.map(w => w.date), today); };

  // from the server after an error; our own successful writes are in the cache already
  async function reload({ fresh = true } = {}) {
    try { [weeks, songs] = await Promise.all([ctx.store.listWeeks({ fresh }), ctx.store.listSongs({ fresh })]); } catch (e) { ctx.fail(e); }
    pickDefault();
    draw();
  }

  async function refresh() {
    const before = edits;
    let next;
    try { next = await Promise.all([ctx.store.listWeeks(), ctx.store.listSongs()]); } catch { return; }
    if (before !== edits || calm.blocked()) return calm.run();
    if (JSON.stringify(next) === JSON.stringify([weeks, songs])) return;
    [weeks, songs] = next;
    pickDefault();
    const tabs = el.querySelector('.week-tabs')?.scrollLeft;
    keepPlace(el, () => {
      draw();
      if (tabs !== undefined) el.querySelector('.week-tabs').scrollLeft = tabs;
    });
  }

  /** A change of the weeks: a refresh waits until it is through. */
  async function writing(work) {
    pending++;
    edits++;
    try { return await work(); } finally { pending--; }
  }

  // Changes show at once and are saved one after another, so revisions stay in step.
  function change(date, fn) {
    const w = weeks.find(x => x.date === date);
    w.items = fn(w.items);
    keepPlace(el, draw);
    // counted from now, not from when its turn comes
    pending++;
    edits++;
    saving = saving.then(async () => {
      const latest = weeks.find(x => x.date === date);
      if (!latest) return;
      try {
        const saved = await ctx.store.saveWeek({ date, items: latest.items, rev: latest.rev });
        latest.rev = saved.rev;
      } catch (e) {
        ctx.fail(e, '歌單沒有存到');
        await reload();
      }
    }).finally(() => { pending--; });
  }
  /** `act` is the control used: it keeps the focus on the row where that has gone. */
  function move(date, i, to, act) {
    const id = week().items[i].songId;
    change(date, x => moveItem(x, i, to));
    const row = el.querySelector(`.set-row[data-id="${CSS.escape(id)}"]`);
    const same = row?.querySelector(`[data-act="${act}"]`);
    // at either end the arrow just pressed is off
    (same && !same.disabled ? same : row?.querySelector('[data-act]:not([disabled])'))?.focus();
  }

  const patch = (date, i, values) => change(date, items => items.map((x, k) => k === i ? { ...x, ...values } : x));

  async function newWeek() {
    const value = await promptDialog('新增週次', '主日日期', freeSunday(weeks.map(w => w.date), today), { ok: '新增', type: 'date' });
    if (!value) return;
    const date = sundayFor(value);
    chosen = date;
    if (week()) { draw(); return toast('這週已經有了'); }
    await writing(async () => {
      try {
        weeks.push(await ctx.store.saveWeek({ date, items: [], rev: 0 }));
        draw();
      } catch (e) { ctx.fail(e, '新增失敗'); await reload(); }
    });
  }

  async function removeWeek() {
    const w = week();
    if (!await confirmDialog('刪除這一週？', `${dateLabel(w.date)}的歌單會刪除，總庫的歌不受影響。`, { ok: '刪除', danger: true })) return;
    await saving;
    await writing(async () => {
      try {
        await ctx.store.deleteWeek(w.date);
        chosen = null;
        await reload();
      } catch (e) { ctx.fail(e, '刪除失敗'); }
    });
  }

  /** Redraw around the button that adds, which keeps the focus while it says it is busy. */
  function showAdding() {
    const had = document.activeElement?.classList.contains('add-songs') || document.activeElement === document.body;
    keepPlace(el, draw);
    if (had) el.querySelector('.add-songs')?.focus({ preventScroll: true });
  }

  /** Put fetched songs in a week, leaving out those that are there by now. */
  function addItems(date, items) {
    const w = weeks.find(x => x.date === date);
    const more = items.filter(x => !w?.items.some(y => y.songId === x.songId));
    if (more.length) change(date, old => [...old, ...more]);
  }

  async function addSongs() {
    if (adding) return;
    const date = chosen;
    const have = new Set(week().items.map(i => i.songId));
    const picked = new Set();
    const ids = await dialog('從總庫加歌', close => {
      const list = h('div', { class: 'picker' });
      const search = h('input', { type: 'search', placeholder: '找歌名' });
      const draw = () => {
        const rows = filterSongs(songs, { q: search.value }).sort((a, b) => a.title.localeCompare(b.title, 'zh-Hant'));
        replace(list, rows.length ? rows.map(s => h('label', { class: 'check' },
          h('input', { type: 'checkbox', checked: have.has(s.id) || picked.has(s.id), disabled: have.has(s.id), onchange: e => e.target.checked ? picked.add(s.id) : picked.delete(s.id) }),
          h('span', null, h('strong', null, s.title || '未命名'), h('b', { class: 'key' }, s.key), have.has(s.id) ? h('span', { class: 'muted small' }, ' 已在歌單') : null)))
          : h('p', { class: 'muted' }, songs.length ? '沒有符合的歌。' : '總庫還沒有歌，請先匯入。'));
      };
      search.addEventListener('input', draw);
      draw();
      return h('div', null, field('歌名', search), list,
        actions(button('取消', () => close()), button('加入', () => close([...picked]), { class: 'main' })));
    });
    if (!ids?.length) return;
    adding = date;
    page.showAdding();
    try {
      const items = await Promise.all(ids.map(id => weekItem(ctx, id)));
      page.addItems(date, items);
    } catch (e) { ctx.fail(e, '加歌失敗'); } finally {
      adding = null;
      page.showAdding();
    }
  }

  async function editOrder(i) {
    const date = chosen, item = week().items[i];
    let order = item.order;
    const ok = await dialog(`${item.title} 的歌序`, close => h('div', null,
      h('p', { class: 'muted small' }, '點字母移除，按 + 加一段，拖曳或用方向鍵換位置。只改這一週。'),
      orderEditor(order, v => { order = v; }),
      actions(button('取消', () => close(false)), button('完成', () => close(true), { class: 'main' }))));
    if (ok) patch(date, i, { order });
  }

  const readUrl = (item, date) => `#/read/${encodeURIComponent(item.songId)}?week=${date}`;
  const editUrl = (item, date) => `#/edit/${encodeURIComponent(item.songId)}?week=${date}`;
  const viewUrl = (item, date) => `#/export?week=${date}&song=${encodeURIComponent(item.songId)}`;

  function items(item, i, master) {
    const date = chosen, n = week().items.length;
    return [
      master && { label: '看譜', run: () => ctx.go(readUrl(item, date)) },
      master && { label: '開啟編輯', run: () => ctx.go(editUrl(item, date)) },
      master && { label: '預覽和匯出 PDF', run: () => ctx.go(viewUrl(item, date)) },
      master && { label: '改歌序', run: () => editOrder(i) },
      master && { label: '重新命名', run: async () => {
        if (!await renameSong(ctx, item.songId, master.title)) return;
        await reload({ fresh: false });
        const title = songs.find(s => s.id === item.songId)?.title;
        const k = weeks.find(w => w.date === date)?.items.findIndex(x => x.songId === item.songId) ?? -1;
        if (title && k >= 0) patch(date, k, { title });
      } },
      master && { label: '下載 MusicXML（本週的調）', run: () => downloadSong(ctx, item.songId, item) },
      { label: '往前移', disabled: i === 0, run: () => move(date, i, i - 1, 'more') },
      { label: '往後移', disabled: i === n - 1, run: () => move(date, i, i + 1, 'more') },
      '-',
      { label: '從這週移除', run: () => change(date, x => x.filter((_, k) => k !== i)) },
      master && { label: '從總庫刪除', danger: true, run: async () => {
        if (!await deleteSong(ctx, item.songId, master.title)) return;
        change(date, x => x.filter(y => y.songId !== item.songId));
        await saving;
        await reload({ fresh: false });
      } },
    ];
  }

  function row(item, i) {
    const master = songs.find(s => s.id === item.songId);
    const date = chosen, title = master?.title || item.title || '未命名';
    const menu = (x, y, from) => openMenu(x, y, title, items({ ...item, title }, i, master), from);
    const keyControl = master
      ? select(KEY_CHOICES.includes(item.key) ? KEY_CHOICES : [item.key, ...KEY_CHOICES], item.key, { class: 'key-select', 'aria-label': `${title} 這週的調`, onchange: e => patch(date, i, { key: e.target.value }) })
      : h('strong', { class: 'key-gone' }, item.key);
    // tempo and time are the song's own
    const tempo = master?.tempo ? String(master.tempo) : '—';
    const original = master && master.key !== item.key ? `原調 ${master.key}` : null;
    const fact = (name, value) => h('span', { class: 'set-fact' }, master && [h('span', { class: 'sr' }, `${name} `), value]);
    const up = iconButton('arrowUp', `${title} 往前移`, () => move(date, i, i - 1, 'up'), { class: 'plain set-move', disabled: i === 0, 'data-act': 'up' });
    const down = iconButton('arrowDown', `${title} 往後移`, () => move(date, i, i + 1, 'down'), { class: 'plain set-move', disabled: i === week().items.length - 1, 'data-act': 'down' });
    const more = moreButton(`${title} 的選單`, menu);
    more.dataset.act = 'more';
    const li = h('li', { class: 'set-row', 'data-id': item.songId },
      h('span', { class: 'set-no' }, String(i + 1)),
      h('div', { class: 'set-main' },
        h('h2', null, master ? h('a', { class: 'set-title', href: readUrl(item, date) }, title) : h('span', { class: 'set-title' }, title)),
        master ? h('button', { type: 'button', class: 'order-button', title: '改歌序', 'aria-label': `歌序 ${item.order.join(' ') || '未排'}，按一下修改`, onclick: () => editOrder(i) }, orderLine(item.order))
          : h('p', { class: 'warn small' }, '這首歌已從總庫刪除'),
        master && h('p', { class: 'set-compact' }, [master.tempo ? `拍速 ${tempo}` : null, master.time, original].filter(Boolean).join('，')),
        original && h('p', { class: 'set-mid' }, original)),
      keyControl,
      h('span', { class: 'set-orig' }, master && [h('span', { class: 'sr' }, '原調 '), original ? master.key : '同原調']),
      fact('拍速', tempo),
      fact('拍號', master?.time),
      h('div', { class: 'row-actions' }, up, down,
        master && h('a', { class: 'btn set-edit', href: editUrl(item, date), 'aria-label': `編輯 ${title}` }, '編輯'),
        more));
    attachMenu(li, menu);
    return li;
  }

  function draw() {
    const w = week();
    const thisSunday = sundayFor(today);
    replace(el,
      h('div', { class: 'head' }, h('h1', null, w ? `${dateLabel(w.date)}主日` : '歌單'),
        w && h('div', { class: 'acts' },
          w.items.length ? h('a', { class: 'btn', href: `#/export?week=${w.date}` }, '整週匯出 PDF') : null,
          adding === w.date
            ? primary('加入中…', null, addSongs, { class: 'add-songs', 'aria-busy': true, 'aria-disabled': true })
            : primary('從總庫加歌', 'plus', addSongs, { class: 'add-songs' }))),
      h('nav', { class: 'week-tabs', 'aria-label': '週次' },
        sorted().map(x => h('button', { type: 'button', 'aria-pressed': x.date === chosen, onclick: () => { chosen = x.date; draw(); el.querySelector('.week-tabs [aria-pressed="true"]')?.focus(); } },
          dateLabel(x.date), x.date === thisSunday ? ' 本週' : '')),
        button('＋ 新增週次', e => busy(e.currentTarget, newWeek), { class: 'new-week' })),
      !w ? empty('還沒有歌單。按「新增週次」開始排歌。')
        : [
          w.items.length ? [
            // the names of the columns: each value says its own to a screen reader
            h('div', { class: 'set-head', 'aria-hidden': 'true' },
              ['', '歌名和歌序', '本週的調', '原調', '拍速', '拍號', ''].map((text, k) => h('span', { class: k === 3 ? 'set-orig' : null }, text))),
            h('ol', { class: 'set' }, w.items.map(row)),
          ] : empty('這週還沒有歌。按「從總庫加歌」挑第一首。'),
          h('div', { class: 'week-foot' },
            h('p', { class: 'quiet' }, '這裡改的調和歌序只用在這一週，總庫的原版不變。'),
            h('button', { type: 'button', class: 'link danger', onclick: removeWeek }, '刪除這一週')),
        ]);
    el.querySelector('.week-tabs [aria-pressed="true"]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }

  pickDefault();
  draw();
  page = { showAdding, addItems };
  ready = true;
  return { destroy: stop };
}
