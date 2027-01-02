// 刪除審核 (admin only): songs someone has deleted wait here until an admin deletes them for real or puts them back.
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

export async function show(el, ctx) {
  let ready = false, place = 0;
  const deciding = new Set(); // ids under way, one after another
  const turns = inTurns(settle);
  const calm = whenCalm(el, refresh, () => !ready || turns.busy);
  const off = ctx.store.onChange?.(names => { if (names.includes('removed') || names.includes('weeks')) calm.run(); });
  const stop = () => { calm.stop(); off?.(); };
  const load = () => Promise.all([ctx.store.listRemoved(), ctx.store.listWeeks()]);
  let songs, weeks;
  try { [songs, weeks] = await load(); } catch (e) { stop(); throw e; }
  const list = h('div', { class: 'review-list' });
  const count = h('span', { class: 'quiet', role: 'status' });

  async function refresh() {
    let next;
    try { next = await load(); } catch { return; }
    if (calm.blocked()) return calm.run();
    if (JSON.stringify(next) === JSON.stringify([songs, weeks])) return;
    [songs, weeks] = next;
    keepPlace(list, draw);
  }

  /** After the last decision: what the server says now, also when another admin was faster. */
  async function settle() {
    try { [songs, weeks] = await load(); } catch { /* without those decided here */ }
    if (turns.busy || !el.isConnected) return;
    const at = document.activeElement, kept = list.contains(at) ? at.getAttribute('aria-label') : null;
    const elsewhere = at && at !== document.body && !list.contains(at);
    draw();
    if (elsewhere) return;
    const same = kept && [...list.querySelectorAll('a, button')].find(b => b.getAttribute('aria-label') === kept);
    // where the decided song was there is now the next one
    const rows = list.querySelectorAll('.review-item');
    (same || rows[Math.min(place, rows.length - 1)]?.querySelector('a') || title).focus({ preventScroll: true });
  }

  async function decide(song, work, done, what) {
    if (deciding.has(song.id)) return;
    deciding.add(song.id);
    place = Math.max(0, songs.findIndex(s => s.id === song.id));
    for (const b of list.querySelectorAll('button')) if (b.dataset.song === song.id) { b.disabled = true; b.setAttribute('aria-busy', 'true'); }
    try {
      await turns.run(async () => {
        try {
          await work();
          songs = songs.filter(s => s.id !== song.id);
        } finally { deciding.delete(song.id); }
      });
      toast(done);
    } catch (e) { ctx.fail(e, what); }
  }

  function row(song) {
    const name = song.title || '未命名', dates = weeksWith(weeks, song.id, isoDate(new Date()));
    const planned = dates.length ? `排在 ${dates.map(dateLabel).join('、')}的歌單裡` : null;
    const restore = button('還原', () => decide(song, () => ctx.store.restoreSong(song.id), `「${name}」已放回總庫`, '還原失敗'), { 'aria-label': `還原 ${name}`, 'data-song': song.id, disabled: deciding.has(song.id) });
    const purge = button('確認刪除', async () => {
      if (!await confirmDialog('真的刪除這首歌？', `「${name}」會真的離開總庫，之後不能再用「還原」拿回來。檔案會移到雲端硬碟的垃圾桶。${planned ? `這首歌還${planned}。` : ''}`, { ok: '確認刪除', danger: true })) return;
      decide(song, () => ctx.store.purgeSong(song.id), `「${name}」已刪除`, '刪除失敗');
    }, { class: 'danger', 'aria-label': `確認刪除 ${name}`, 'data-song': song.id, disabled: deciding.has(song.id) });
    return h('li', { class: 'review-item' },
      h('div', { class: 'review-song' },
        h('h2', null, name, song.key ? h('b', { class: 'key' }, song.key) : null),
        h('p', { class: 'quiet' }, [song.removedBy, whenText(song.removedAt)].filter(Boolean).join('，'), ' 送出'),
        h('p', { class: planned ? 'warn small' : 'quiet' }, planned ?? '今天起的歌單都沒有排這首')),
      h('div', { class: 'review-acts' },
        h('a', { class: 'btn', href: `#/read/${encodeURIComponent(song.id)}?from=review`, 'aria-label': `看譜 ${name}` }, '看譜'), restore, purge));
  }

  function draw() {
    count.textContent = songs.length ? `${songs.length} 首等待確認` : '';
    replace(list, songs.length ? h('ul', { class: 'plain-list' }, songs.map(row)) : empty('沒有等待確認的歌。有人刪除樂譜時，會先放到這裡。'));
  }

  const title = h('h1', { tabindex: '-1' }, '刪除審核');
  replace(el,
    h('div', { class: 'head' }, title, count),
    h('p', { class: 'quiet' }, '有人刪除的歌會先放在這裡，其他人已經看不到。確認之後才會真的刪掉；還原會放回總庫；還列著這首歌的歌單會恢復正常，刪除時已經從歌單拿掉的，要再自己加回去。'),
    list);
  draw();
  ready = true;
  return { destroy: stop };
}
