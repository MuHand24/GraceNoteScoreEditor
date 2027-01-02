// 刪除審核 (admin only): songs and whole weeks someone has deleted wait here until an admin deletes them for real or puts them back.
import { h, replace } from './dom.js';
import { button, confirmDialog, toast, empty, whenCalm, keepPlace } from './widgets.js';
import { dateLabel, isoDate } from './logic.js';
import { inTurns } from './turns.js';

/** The Sundays from `today` on whose list has the song. */
export const weeksWith = (weeks, id, today) =>
  weeks.filter(w => w.date >= today && w.items.some(i => i.songId === id)).map(w => w.date).sort();

/** '2027/1/2 14:05' on this device's clock; '' for what is no time. */
export function whenText(iso) {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return `${d.getFullYear()}/${d.getMonth() + 1}/${d.getDate()} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

const TAKEN = '已經有新的歌單，要先刪除那一份，才能還原這一份。';

export async function show(el, ctx) {
  let ready = false, place = 0;
  const lists = ctx.store.capabilities.log; // an older backend keeps only songs
  const deciding = new Set(); // keys under way, one after another
  const turns = inTurns(settle);
  const calm = whenCalm(el, refresh, () => !ready || turns.busy);
  const off = ctx.store.onChange?.(names => { if (['removed', 'removedWeeks', 'weeks'].some(n => names.includes(n))) calm.run(); });
  const stop = () => { calm.stop(); off?.(); };
  const load = () => Promise.all([ctx.store.listRemoved(), ctx.store.listWeeks(), lists ? ctx.store.listRemovedWeeks() : []]);
  let songs, weeks, gone; // gone: the weeks waiting here
  try { [songs, weeks, gone] = await load(); } catch (e) { stop(); throw e; }
  const list = h('div', { class: 'review-list' });
  const count = h('span', { class: 'quiet', role: 'status' });

  async function refresh() {
    let next;
    try { next = await load(); } catch { return; }
    if (calm.blocked()) return calm.run();
    if (JSON.stringify(next) === JSON.stringify([songs, weeks, gone])) return;
    [songs, weeks, gone] = next;
    keepPlace(list, draw);
  }

  /** After the last decision: what the server says now, also when another admin was faster. */
  async function settle() {
    try { [songs, weeks, gone] = await load(); } catch { /* without those decided here */ }
    if (turns.busy || !el.isConnected) return;
    const at = document.activeElement, kept = list.contains(at) ? at.getAttribute('aria-label') : null;
    const elsewhere = at && at !== document.body && !list.contains(at);
    draw();
    if (elsewhere) return;
    const same = kept && [...list.querySelectorAll('a, button')].find(b => b.getAttribute('aria-label') === kept);
    // where the decided song was there is now the next one
    const rows = list.querySelectorAll('.review-item');
    (same || rows[Math.min(place, rows.length - 1)]?.querySelector('a, button') || title).focus({ preventScroll: true });
  }

  const keyOf = x => x.id ?? `${x.date} ${x.removedAt}`; // a day can wait here more than once
  const by = x => h('p', { class: 'quiet' }, x.removedByName || x.removedBy, x.removedByName && h('span', { class: 'small' }, `（${x.removedBy}）`), whenText(x.removedAt) && `，${whenText(x.removedAt)}`, ' 送出');

  async function decide(item, work, done, what) {
    const key = keyOf(item);
    if (deciding.has(key)) return;
    deciding.add(key);
    place = Math.max(0, [...songs, ...gone].findIndex(x => keyOf(x) === key));
    for (const b of list.querySelectorAll('button')) if (b.dataset.item === key) { b.disabled = true; b.setAttribute('aria-busy', 'true'); }
    try {
      await turns.run(async () => {
        try {
          await work();
          songs = songs.filter(x => keyOf(x) !== key);
          gone = gone.filter(x => keyOf(x) !== key);
        } finally { deciding.delete(key); }
      });
      toast(done);
    } catch (e) {
      if (item.date && e.code === 'conflict' && /新的歌單/.test(e.message)) toast(`沒有還原：${dateLabel(item.date)}${TAKEN}`, 'error');
      else ctx.fail(e, what);
    }
  }

  const act = (item, label, name, run, props = {}) => button(label, run, { ...props, 'aria-label': `${label} ${name}`, 'data-item': keyOf(item), disabled: deciding.has(keyOf(item)) });

  function weekRow(week) {
    const name = `${dateLabel(week.date)}的歌單`, n = week.items.length, taken = weeks.some(w => w.date === week.date);
    const restore = act(week, '還原', name, () => decide(week, () => ctx.store.restoreWeek(week.date, week.removedAt), `${name}已還原`, '還原失敗'));
    const purge = act(week, '確認刪除', name, async () => {
      if (!await confirmDialog('真的刪除這份歌單？', `${name}（${n} 首歌）會真的刪掉，之後不能再用「還原」拿回來。總庫的歌不受影響。`, { ok: '確認刪除', danger: true })) return;
      decide(week, () => ctx.store.purgeWeek(week.date, week.removedAt), `${name}已刪除`, '刪除失敗');
    }, { class: 'danger' });
    return h('li', { class: 'review-item' },
      h('div', { class: 'review-song' },
        h('h3', null, `${week.date.slice(0, 4)} 年 ${dateLabel(week.date)}`),
        h('p', null, n ? week.items.map(i => i.title || '未命名').join('、') : '沒有歌'),
        by(week),
        taken && h('p', { class: 'warn small' }, `這一天${TAKEN}`)),
      h('div', { class: 'review-acts' }, restore, purge));
  }

  function row(song) {
    const name = song.title || '未命名', dates = weeksWith(weeks, song.id, isoDate(new Date()));
    const planned = dates.length ? `排在 ${dates.map(dateLabel).join('、')}的歌單裡` : null;
    const restore = act(song, '還原', name, () => decide(song, () => ctx.store.restoreSong(song.id), `「${name}」已放回總庫`, '還原失敗'));
    const purge = act(song, '確認刪除', name, async () => {
      if (!await confirmDialog('真的刪除這首歌？', `「${name}」會真的離開總庫，之後不能再用「還原」拿回來。檔案會移到雲端硬碟的垃圾桶。${planned ? `這首歌還${planned}。` : ''}`, { ok: '確認刪除', danger: true })) return;
      decide(song, () => ctx.store.purgeSong(song.id), `「${name}」已刪除`, '刪除失敗');
    }, { class: 'danger' });
    return h('li', { class: 'review-item' },
      h('div', { class: 'review-song' },
        h(lists ? 'h3' : 'h2', null, name, song.key ? h('b', { class: 'key' }, song.key) : null),
        by(song),
        h('p', { class: planned ? 'warn small' : 'quiet' }, planned ?? '今天起的歌單都沒有排這首')),
      h('div', { class: 'review-acts' },
        h('a', { class: 'btn', href: `#/read/${encodeURIComponent(song.id)}?from=review`, 'aria-label': `看譜 ${name}` }, '看譜'), restore, purge));
  }

  function draw() {
    count.textContent = [songs.length && `${songs.length} 首歌`, gone.length && `${gone.length} 份歌單`].filter(Boolean).join('、') + (songs.length + gone.length ? '等待確認' : '');
    const part = (heading, items, draw) => items.length > 0 && h('section', null, lists && h('h2', null, heading), h('ul', { class: 'plain-list' }, items.map(draw)));
    replace(list, part('樂譜', songs, row), part('歌單', gone, weekRow),
      !songs.length && !gone.length && empty(lists ? '沒有等待確認的樂譜和歌單。有人刪除時，會先放到這裡。' : '沒有等待確認的歌。有人刪除樂譜時，會先放到這裡。'));
  }

  const title = h('h1', { tabindex: '-1' }, '刪除審核');
  replace(el,
    h('div', { class: 'head' }, title, count),
    h('p', { class: 'quiet' }, `有人刪除的${lists ? '歌和歌單' : '歌'}會先放在這裡，其他人已經看不到。確認之後才會真的刪掉。還原的歌會放回總庫；還列著這首歌的歌單會恢復正常，刪除時已經從歌單拿掉的，要再自己加回去。`),
    list);
  draw();
  ready = true;
  return { destroy: stop };
}
