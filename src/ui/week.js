// 歌單: one tab per Sunday; key and 歌序 here belong to that week only.
import { h, replace } from './dom.js';
import { button, primary, iconButton, moreButton, openMenu, attachMenu, dialog, confirmDialog, promptDialog, actions, field, select, orderLine, orderEditor, empty, toast, busy, whenCalm, keepPlace, segmented } from './widgets.js';
import { dateLabel, isoDate, sundayFor, currentWeek, freeSunday, moveItem, filterSongs, shortDate, lastUse, reuse, pickerSongs, weekText } from './logic.js';
import { downloadSong, renameSong, deleteSong, changeWeek, inTurn, addSongsToWeek, isAddingTo, onAdding, gone } from './songs.js';
import { can, canDelete, canDeleteWeek, canReview } from '../data/permissions.js';
import { KEY_CHOICES } from '../core/pitch.js';

let chosen = null;

export async function show(el, ctx, { query }) {
  // nothing from a background refresh is taken up while a change of ours is on its way
  let ready = false, closed = false, pending = 0, edits = 0;
  const calm = whenCalm(el, refresh, () => !ready || pending > 0);
  const off = ctx.store.onChange?.(names => { if (names.includes('weeks') || names.includes('songs')) calm.run(); });
  // songs on the way, from here or from 總庫: show it, then read the week again (a local store reports nothing itself)
  const offAdding = onAdding(() => { if (ready) { showAdding(); calm.run(); } });
  const stop = () => { closed = true; calm.stop(); off?.(); offAdding(); };
  let weeks, songs;
  try {
    [weeks, songs] = await Promise.all([ctx.store.listWeeks(), ctx.store.listSongs()]);
  } catch (e) { stop(); throw e; }
  const today = isoDate(new Date());
  // what this person may not do is not on the screen; the list itself is everyone's to read
  const mayPlan = can(ctx.user, 'week'), mayEdit = can(ctx.user, 'edit');
  if (query.get('date')) chosen = query.get('date');

  const sorted = () => [...weeks].sort((a, b) => a.date.localeCompare(b.date));
  const week = () => weeks.find(w => w.date === chosen);
  const pickDefault = () => { if (!week()) chosen = currentWeek(weeks.map(w => w.date), today); };

  // from the server after an error; our own successful writes are in the cache already
  async function reload({ fresh = true } = {}) {
    if (closed) return;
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

  // Changes show at once. Each is saved in turn, on top of the week as stored by then.
  function change(date, fn) {
    const w = weeks.find(x => x.date === date);
    if (!w) return;
    w.items = fn(w.items);
    keepPlace(el, draw);
    // counted from now, not from when its turn comes
    pending++;
    edits++;
    changeWeek(ctx.store, date, fn).then(async saved => {
      pending--;
      if (!saved) {
        toast(`${dateLabel(date)}的歌單已經刪除，修改沒有存到`, 'error');
        return reload();
      }
      const held = weeks.find(x => x.date === date);
      if (held) held.rev = saved.rev;
      calm.run(); // songs that arrived meanwhile
    }, async e => {
      pending--;
      ctx.fail(e, '歌單沒有存到');
      await reload();
    });
  }

  /** `act` is the control used: it keeps the focus on the row where that has gone. */
  function move(date, i, to, act) {
    const id = week().items[i].songId, other = week().items[to].songId;
    // by song, not by place: the stored list may have changed
    change(date, x => moveItem(x, x.findIndex(y => y.songId === id), x.findIndex(y => y.songId === other)));
    const row = el.querySelector(`.set-row[data-id="${CSS.escape(id)}"]`);
    const same = row?.querySelector(`[data-act="${act}"]`);
    // at either end the arrow just pressed is off
    (same && !same.disabled ? same : row?.querySelector('[data-act]:not([disabled])'))?.focus();
  }

  const patch = (date, id, values) => change(date, items => items.map(x => x.songId === id ? { ...x, ...values } : x));
  /** 沿用上次: the button goes with the difference, so the focus moves on to the row's 歌序. */
  function takeOver(date, id, values) {
    patch(date, id, values);
    el.querySelector(`.set-row[data-id="${CSS.escape(id)}"] .order-button`)?.focus({ preventScroll: true });
  }

  const remove = (date, id) => change(date, items => items.filter(x => x.songId !== id));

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
    if (!await confirmDialog('刪除這一週？', `${dateLabel(w.date)}的歌單會${!ctx.store.capabilities.shared ? '刪除'
      : `送給管理員確認，確認之前先隱藏${canReview(ctx.store) ? '。你是管理員，可以到「刪除審核」確認或還原' : ''}`}。總庫的歌不受影響。`, { ok: '刪除', danger: true })) return;
    await writing(async () => {
      try {
        await inTurn(() => ctx.store.deleteWeek(w.date));
        toast(ctx.store.capabilities.shared ? '已送出，等管理員確認' : '已刪除');
        chosen = null;
        await reload();
      } catch (e) { ctx.fail(e, '刪除失敗'); }
    });
  }

  async function copyWeek() {
    const text = weekText(week(), songs);
    try {
      await navigator.clipboard.writeText(text);
      toast('已複製，可以貼到群組');
    } catch {
      copyByHand(text);
    }
  }

  function copyByHand(text) {
    const area = h('textarea', { class: 'copy-text', readonly: true, rows: text.split('\n').length + 1, 'aria-label': '歌單文字', value: text });
    dialog('複製歌單', close => h('div', null,
      h('p', null, '沒辦法自動複製，請自己複製下面的文字。'),
      area,
      actions(button('關閉', () => close(), { class: 'main' }))));
    area.focus();
    area.select();
  }

  /** Redraw around the button that adds, which keeps the focus while it says it is busy. */
  function showAdding() {
    const had = document.activeElement?.classList.contains('add-songs');
    keepPlace(el, draw);
    if (had) el.querySelector('.add-songs')?.focus({ preventScroll: true });
  }

  async function addSongs() {
    const date = chosen;
    if (isAddingTo(date)) return;
    const have = new Set(week().items.map(i => i.songId));
    const picked = new Set();
    const ids = await dialog('從總庫加歌', close => {
      const list = h('div', { class: 'picker' });
      const search = h('input', { type: 'search', placeholder: '找歌名' });
      const add = button('加入', () => close([...picked]), { class: 'main' });
      const count = () => {
        add.textContent = picked.size ? `加入 ${picked.size} 首` : '加入';
        add.disabled = !picked.size;
      };
      let by = 'title';
      const draw = () => {
        const rows = pickerSongs(filterSongs(songs, { q: search.value }), weeks, date, by);
        replace(list, rows.length ? rows.map(({ song: s, last }) => h('label', { class: 'check' },
          h('input', { type: 'checkbox', checked: have.has(s.id) || picked.has(s.id), disabled: have.has(s.id), onchange: e => {
            if (e.target.checked) picked.add(s.id); else picked.delete(s.id);
            count();
          } }),
          h('span', null, h('strong', null, s.title || '未命名'), h('b', { class: 'key' }, s.key), have.has(s.id) ? h('span', { class: 'muted small' }, ' 已在歌單') : null,
            h('span', { class: 'quiet picker-last' }, last ? `上次 ${shortDate(last, date)}` : '尚未使用'))))
          : h('p', { class: 'muted' }, songs.length ? '沒有符合的歌。' : '總庫還沒有歌，請先匯入。'));
      };
      const sort = segmented('歌曲排序', [['title', '歌名'], ['stale', '久未唱']], by, value => { by = value; draw(); list.scrollTop = 0; }, { class: 'picker-sort' });
      search.addEventListener('input', draw);
      count();
      draw();
      return h('div', null, field('歌名', search), sort, list,
        actions(button('取消', () => close()), add));
    });
    if (!ids?.length) return;
    try {
      if (!await addSongsToWeek(ctx, date, ids)) toast(gone(date), 'error');
    } catch (e) { ctx.fail(e, '加歌失敗'); }
  }

  async function editOrder(i) {
    const date = chosen, item = week().items[i];
    let order = item.order;
    const ok = await dialog(`${item.title} 的歌序`, close => h('div', null,
      h('p', { class: 'muted small' }, '點字母移除，按 + 加一段，拖曳或用方向鍵換位置。只改這一週。'),
      orderEditor(order, v => { order = v; }),
      actions(button('取消', () => close(false)), button('完成', () => close(true), { class: 'main' }))));
    if (ok) patch(date, item.songId, { order });
  }

  const readUrl = (item, date) => `#/read/${encodeURIComponent(item.songId)}?week=${date}`;
  const editUrl = (item, date) => `#/edit/${encodeURIComponent(item.songId)}?week=${date}`;
  const viewUrl = (item, date) => `#/export?week=${date}&song=${encodeURIComponent(item.songId)}`;

  function items(item, i, master) {
    const date = chosen, n = week().items.length;
    return [
      master && { label: '看譜', run: () => ctx.go(readUrl(item, date)) },
      master && mayEdit && { label: '開啟編輯', run: () => ctx.go(editUrl(item, date)) },
      master && { label: '預覽和匯出 PDF', run: () => ctx.go(viewUrl(item, date)) },
      master && mayPlan && { label: '改歌序', run: () => editOrder(i) },
      master && mayEdit && { label: '重新命名', run: async () => {
        if (!await renameSong(ctx, item.songId, master.title)) return;
        await reload({ fresh: false });
        const title = songs.find(s => s.id === item.songId)?.title;
        if (title && mayPlan) patch(date, item.songId, { title });
      } },
      master && { label: '下載 MusicXML（本週的調）', run: () => downloadSong(ctx, item.songId, item, date) },
      mayPlan && { label: '往前移', disabled: i === 0, run: () => move(date, i, i - 1, 'more') },
      mayPlan && { label: '往後移', disabled: i === n - 1, run: () => move(date, i, i + 1, 'more') },
      (mayPlan || master && canDelete(ctx.store)) && '-',
      mayPlan && { label: '從這週移除', run: () => remove(date, item.songId) },
      master && canDelete(ctx.store) && { label: '從總庫刪除', danger: true, run: async () => {
        if (!await deleteSong(ctx, item.songId, master.title)) return;
        if (mayPlan) remove(date, item.songId);
        await inTurn(() => {});
        await reload({ fresh: false });
      } },
    ];
  }

  function row(item, i) {
    const master = songs.find(s => s.id === item.songId);
    const date = chosen, title = master?.title || item.title || '未命名';
    const menu = (x, y, from) => openMenu(x, y, title, items({ ...item, title }, i, master), from);
    const keyControl = !mayPlan && master ? h('strong', { class: 'key-gone fixed' }, h('span', { class: 'sr' }, '這週的調 '), item.key) : master
      ? select(KEY_CHOICES.includes(item.key) ? KEY_CHOICES : [item.key, ...KEY_CHOICES], item.key, { class: 'key-select', 'aria-label': `${title} 這週的調`, onchange: e => patch(date, item.songId, { key: e.target.value }) })
      : h('strong', { class: 'key-gone' }, item.key);
    // tempo and time are the song's own
    const tempo = master?.tempo ? String(master.tempo) : '—';
    const original = master && master.key !== item.key ? `原調 ${master.key}` : null;
    const fact = (name, value) => h('span', { class: 'set-fact' }, master && [h('span', { class: 'sr' }, `${name} `), value]);
    const up = iconButton('arrowUp', `${title} 往前移`, () => move(date, i, i - 1, 'up'), { class: 'plain set-move', disabled: i === 0, 'data-act': 'up' });
    const down = iconButton('arrowDown', `${title} 往後移`, () => move(date, i, i + 1, 'down'), { class: 'plain set-move', disabled: i === week().items.length - 1, 'data-act': 'down' });
    const withMenu = mayPlan || master; // else there is nothing in it
    const more = moreButton(`${title} 的選單`, menu);
    more.dataset.act = 'more';
    const last = master && lastUse(weeks, item.songId, date);
    const again = mayPlan && reuse(item, last);
    const li = h('li', { class: 'set-row', 'data-id': item.songId },
      h('span', { class: 'set-no' }, String(i + 1)),
      h('div', { class: 'set-main' },
        h('h2', null, master ? h('a', { class: 'set-title', href: readUrl(item, date) }, title) : h('span', { class: 'set-title' }, title)),
        master && !mayPlan ? h('div', { class: 'order-button fixed', role: 'group', 'aria-label': '歌序' }, orderLine(item.order))
          : master ? h('button', { type: 'button', class: 'order-button', title: '改歌序', 'aria-label': `歌序 ${item.order.join(' ') || '未排'}，按一下修改`, onclick: () => editOrder(i) }, orderLine(item.order))
          : h('p', { class: 'warn small' }, '這首歌已刪除或等待刪除'),
        master && h('p', { class: 'set-compact' }, [master.tempo ? `拍速 ${tempo}` : null, master.time, original].filter(Boolean).join('，')),
        original && h('p', { class: 'set-mid' }, original)),
      keyControl,
      h('span', { class: 'set-orig' }, master && [h('span', { class: 'sr' }, '原調 '), original ? master.key : '同原調']),
      fact('拍速', tempo),
      fact('拍號', master?.time),
      h('div', { class: 'row-actions' }, mayPlan && [up, down],
        master && mayEdit && h('a', { class: 'btn set-edit', href: editUrl(item, date), 'aria-label': `編輯 ${title}` }, '編輯'),
        withMenu && more),
      again && h('div', { class: 'set-last' },
        h('span', { class: 'quiet' }, `上次 ${shortDate(last.date, date)}${last.key ? `：${last.key}` : ''}`),
        last.order.length ? orderLine(last.order) : null,
        h('button', { type: 'button', class: 'link', 'aria-label': `沿用上次：${title}`, onclick: () => takeOver(date, item.songId, again) }, '沿用上次')));
    if (withMenu) attachMenu(li, menu);
    return li;
  }

  function draw() {
    if (closed) return;
    const w = week();
    const thisSunday = sundayFor(today);
    replace(el,
      h('div', { class: 'head' }, h('h1', null, w ? `${dateLabel(w.date)}主日` : '歌單'),
        w && h('div', { class: 'acts' },
          w.items.length ? h('a', { class: 'btn', href: `#/export?week=${w.date}` }, '整週匯出 PDF') : null,
          !mayPlan ? null : isAddingTo(w.date)
            ? primary('加入中…', null, addSongs, { class: 'add-songs', 'aria-busy': true, 'aria-disabled': true })
            : primary('從總庫加歌', 'plus', addSongs, { class: 'add-songs' }))),
      h('nav', { class: 'week-tabs', 'aria-label': '週次' },
        sorted().map(x => h('button', { type: 'button', 'aria-pressed': x.date === chosen, onclick: () => { chosen = x.date; draw(); el.querySelector('.week-tabs [aria-pressed="true"]')?.focus(); } },
          dateLabel(x.date), x.date === thisSunday ? ' 本週' : '')),
        mayPlan && button('＋ 新增週次', e => busy(e.currentTarget, newWeek), { class: 'new-week' })),
      !w ? empty(mayPlan ? '還沒有歌單。按「新增週次」開始排歌。' : '還沒有歌單。')
        : [
          w.items.length ? [
            // the names of the columns: each value says its own to a screen reader
            h('div', { class: 'set-head', 'aria-hidden': 'true' },
              ['', '歌名和歌序', '本週的調', '原調', '拍速', '拍號', ''].map((text, k) => h('span', { class: k === 3 ? 'set-orig' : null }, text))),
            h('ol', { class: 'set' }, w.items.map(row)),
          ] : empty(mayPlan ? '這週還沒有歌。按「從總庫加歌」挑第一首。' : '這週還沒有歌。'),
          h('div', { class: 'week-foot' },
            h('p', { class: 'quiet' }, mayPlan ? '這裡改的調和歌序只用在這一週，總庫的原版不變。' : '調和歌序是這一週的安排，總庫的原版不變。'),
            h('div', { class: 'week-acts' },
              w.items.length ? h('button', { type: 'button', class: 'link', onclick: copyWeek }, '複製歌單') : null,
              mayPlan && canDeleteWeek(ctx.store) && h('button', { type: 'button', class: 'link danger', onclick: removeWeek }, '刪除這一週'))),
        ]);
    el.querySelector('.week-tabs [aria-pressed="true"]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }

  pickDefault();
  draw();
  ready = true;
  return { destroy: stop };
}
