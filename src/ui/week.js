// 歌單: one tab per Sunday; key and 歌序 here belong to that week only.
import { h, replace } from './dom.js';
import { button, primary, iconButton, moreButton, openMenu, attachMenu, dialog, confirmDialog, promptDialog, actions, field, select, orderLine, orderEditor, empty, toast, busy, whenCalm, keepPlace } from './widgets.js';
import { dateLabel, isoDate, sundayFor, currentWeek, freeSunday, moveItem, filterSongs } from './logic.js';
import { weekItem, downloadSong, renameSong, deleteSong } from './songs.js';
import { KEY_CHOICES } from '../core/pitch.js';

let chosen = null;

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
    draw();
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

  async function addSongs() {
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
        actions(button('取消', () => close()), button('加入', () => close([...picked]), { class: 'yellow' })));
    });
    if (!ids?.length) return;
    try {
      const items = await Promise.all(ids.map(id => weekItem(ctx, id)));
      if (weeks.some(w => w.date === date)) change(date, old => [...old, ...items]);
    } catch (e) { ctx.fail(e, '加歌失敗'); }
  }

  async function editOrder(i) {
    const date = chosen, item = week().items[i];
    let order = item.order;
    const ok = await dialog(`${item.title} 的歌序`, close => h('div', null,
      h('p', { class: 'muted small' }, '點字母移除，按 + 加一段，拖曳或用方向鍵換位置。只改這一週。'),
      orderEditor(order, v => { order = v; }),
      actions(button('取消', () => close(false)), button('完成', () => close(true), { class: 'yellow' }))));
    if (ok) patch(date, i, { order });
  }

  const editUrl = (item, date) => `#/edit/${encodeURIComponent(item.songId)}?week=${date}`;
  const viewUrl = (item, date) => `#/export?week=${date}&song=${encodeURIComponent(item.songId)}`;

  function items(item, i, master) {
    const date = chosen, n = week().items.length;
    return [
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
      { label: '往前移', disabled: i === 0, run: () => change(date, x => moveItem(x, i, i - 1)) },
      { label: '往後移', disabled: i === n - 1, run: () => change(date, x => moveItem(x, i, i + 1)) },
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

  function card(item, i) {
    const master = songs.find(s => s.id === item.songId);
    const date = chosen, title = master?.title || item.title || '未命名';
    const menu = (x, y, from) => openMenu(x, y, title, items({ ...item, title }, i, master), from);
    const keyControl = master
      ? select(KEY_CHOICES.includes(item.key) ? KEY_CHOICES : [item.key, ...KEY_CHOICES], item.key, { class: 'key-select', 'aria-label': `${title} 這週的調`, onchange: e => patch(date, i, { key: e.target.value }) })
      : h('strong', { class: 'key big' }, item.key);
    const article = h('article', { class: 'song-row' },
      h('span', { class: 'no' }, String(i + 1)),
      h('div', { class: 'song-main' },
        h('h2', null, title),
        master ? h('button', { type: 'button', class: 'order-button', title: '改歌序', 'aria-label': `歌序 ${item.order.join(' ') || '未排'}，按一下修改`, onclick: () => editOrder(i) }, orderLine(item.order))
          : h('p', { class: 'warn' }, '這首歌已從總庫刪除')),
      h('div', { class: 'song-key' }, keyControl,
        h('div', { class: 'muted small' }, !master ? '' : master.key === item.key ? '同原調' : `原調 ${master.key}`)),
      h('div', { class: 'row-actions' },
        iconButton('arrowUp', `${title} 往前移`, () => change(date, x => moveItem(x, i, i - 1)), { disabled: i === 0 }),
        iconButton('arrowDown', `${title} 往後移`, () => change(date, x => moveItem(x, i, i + 1)), { disabled: i === week().items.length - 1 }),
        master && h('a', { class: 'btn', href: editUrl(item, date) }, '開啟'),
        moreButton(`${title} 的選單`, menu)));
    attachMenu(article, menu);
    return article;
  }

  function draw() {
    const w = week();
    const thisSunday = sundayFor(today);
    replace(el,
      h('div', { class: 'page-head' }, h('h1', null, w ? `${dateLabel(w.date)}主日` : '歌單'),
        w && h('div', { class: 'head-actions' },
          w.items.length ? h('a', { class: 'btn', href: `#/export?week=${w.date}` }, '整週匯出 PDF') : null,
          primary('從總庫加歌', 'plus', addSongs))),
      h('nav', { class: 'week-tabs', 'aria-label': '週次' },
        sorted().map(x => h('button', { type: 'button', 'aria-pressed': x.date === chosen, onclick: () => { chosen = x.date; draw(); el.querySelector('.week-tabs [aria-pressed="true"]')?.focus(); } },
          dateLabel(x.date), x.date === thisSunday ? ' 本週' : '')),
        button('＋ 新增週次', e => busy(e.currentTarget, newWeek), { class: 'new-week' })),
      !w ? empty('還沒有歌單。按「新增週次」開始排歌。')
        : [
          w.items.length ? w.items.map(card) : empty('這週還沒有歌。按「從總庫加歌」挑第一首。'),
          h('div', { class: 'week-foot' },
            h('p', { class: 'muted small' }, '這裡改的調和歌序只用在這一週，總庫的原版不變。'),
            h('button', { type: 'button', class: 'link danger', onclick: removeWeek }, '刪除這一週')),
        ]);
    el.querySelector('.week-tabs [aria-pressed="true"]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }

  pickDefault();
  draw();
  ready = true;
  return { destroy: stop };
}
