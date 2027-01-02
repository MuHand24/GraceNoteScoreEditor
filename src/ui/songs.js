// Actions on a song, shared by the library and the weekly list.
import { h } from './dom.js';
import { toast, errorText, confirmDialog, promptDialog, dialog, actions, button, field, select } from './widgets.js';
import { canReview } from '../data/permissions.js';
import { toMusicXML } from '../core/musicxml.js';
import { downloadBlob } from '../view/pdf.js';
import { recordExport } from './record.js';
import { safeName, orderOf, dateLabel, isoDate, freeSunday, sundayFor, inWeek, plannedCount } from './logic.js';

/** `week`: the date, when it is as in that week. */
export function downloadMusicXML(ctx, score, week) {
  downloadBlob(new Blob([toMusicXML(score)], { type: 'application/vnd.recordare.musicxml+xml' }), `${safeName(score.title)}.musicxml`);
  recordExport(ctx.store, { format: 'musicxml', songs: [score.id], week });
}

/** `item`: the song's entry in the week of `date`. */
export async function downloadSong(ctx, id, item, date) {
  try {
    const { score } = await ctx.store.getSong(id);
    downloadMusicXML(ctx, inWeek(score, item), date);
  } catch (e) { ctx.fail(e, '下載失敗'); }
}

/** -> true when renamed */
export async function renameSong(ctx, id, title) {
  const next = await promptDialog('重新命名', '歌名', title, { ok: '儲存' });
  if (!next || next === title) return false;
  try {
    await ctx.store.renameSong(id, next);
    toast('已改名');
    return true;
  } catch (e) { ctx.fail(e, '改名失敗'); return false; }
}

const whereTo = ctx => !ctx.store.capabilities.shared ? '會從總庫刪除。這個瀏覽器裡的資料會刪掉，無法復原。'
  : `會送給管理員確認，確認之前先從總庫隱藏。${canReview(ctx.store) ? '你是管理員，可以到「刪除審核」確認或還原。' : ''}`;
const SENT = '已送出，等管理員確認';

/** -> true when deleted */
export async function deleteSong(ctx, id, title) {
  if (!await confirmDialog('刪除這首歌？', `「${title}」${whereTo(ctx)}`, { ok: '刪除', danger: true })) return false;
  try {
    await ctx.store.deleteSong(id);
    toast(ctx.store.capabilities.shared ? SENT : '已刪除');
    return true;
  } catch (e) { ctx.fail(e, '刪除失敗'); return false; }
}

/* ---------- deleting several ---------- */

/**
 * One after another: the backend locks while it writes. `job.stopped` ends it after the song under way, and so
 * does another person signing in. One failure leaves the rest to go on, except when nobody is let in any more.
 * A song that turns out to be gone counts as done.
 * -> {done: [song], failed: [{song, error}], ended: what ended it early or null}
 */
export async function deleteInTurn(ctx, songs, job = {}, { onSong, onDone } = {}) {
  const who = ctx.user?.email, same = () => ctx.user?.email === who;
  const done = [];
  let failed = [], ended = null;
  const gone = song => { done.push(song); onDone?.(song); };
  for (const [i, song] of songs.entries()) {
    if (job.stopped || !same()) break;
    onSong?.(i + 1);
    try {
      await ctx.store.deleteSong(song.id);
      gone(song);
    } catch (error) {
      if (error?.code === 'auth' || error?.code === 'forbidden') { ended = error; break; }
      failed.push({ song, error });
    }
  }
  if (failed.length && !ended && same()) {
    // someone else was first, or it went through and only the answer was lost
    const left = await ctx.store.listSongs({ fresh: true }).catch(() => null);
    if (left) {
      const there = new Set(left.map(s => s.id));
      for (const { song } of failed) if (!there.has(song.id)) gone(song);
      failed = failed.filter(f => there.has(f.song.id));
    }
  }
  return { done, failed, ended };
}

let deleting = false; // also while the page that began it is gone

const titleOf = song => song.title || '未命名';
const titleList = songs => h('ul', { class: 'titles', tabindex: '0', 'aria-label': '歌名' }, songs.map(s => h('li', null, titleOf(s))));

/**
 * Ask, then delete. `job`: {stopped, left}, set by the page; `left` when it is gone.
 * -> what deleteInTurn gives, or null when nothing was begun
 */
export async function deleteSongs(ctx, songs, job, on) {
  if (deleting) { toast('上一批還在刪除，請稍候'); return null; }
  deleting = true;
  try {
    let weeks;
    try { weeks = await ctx.store.listWeeks(); } catch (e) { if (!job.left) ctx.fail(e, '還沒有刪除'); return null; }
    if (job.left) return null;
    const planned = plannedCount(weeks, songs.map(s => s.id), isoDate(new Date()));
    const sure = await dialog(`刪除 ${songs.length} 首歌？`, close => [
      h('p', null, `這些歌${whereTo(ctx)}`),
      planned > 0 && h('p', { class: 'warn' }, `其中 ${planned} 首排在今天起的歌單裡，那裡會顯示「這首歌已刪除或等待刪除」。`),
      titleList(songs),
      actions(button('取消', () => close(false), { autofocus: true }), button(`刪除 ${songs.length} 首`, () => close(true), { class: 'danger-fill' })),
    ]);
    if (!sure || job.left) return null;
    return await deleteInTurn(ctx, songs, job, on);
  } finally { deleting = false; }
}

/** Say what was done: what failed stays on screen until it is read, if the page is still there. */
export async function reportDeleted(ctx, songs, { done, failed, ended }, job) {
  const rest = songs.length - done.length - failed.length;
  const text = [
    !done.length ? '沒有刪除任何歌' : ctx.store.capabilities.shared ? `已送出 ${done.length} 首，等管理員確認` : `已刪除 ${done.length} 首`,
    failed.length && `${failed.length} 首刪除失敗`,
    rest && `其餘 ${rest} 首沒有刪`,
  ].filter(Boolean).join('，');
  // on the way out a lost session is for the next page to find; here it leads to the login page
  if (ended && !job.left) ctx.fail(ended, '刪除中斷');
  if (!failed.length || job.left || ended) {
    if (!job.left || done.length || failed.length) toast(text, failed.length || ended ? 'error' : '');
    return;
  }
  await dialog(`${failed.length} 首刪除失敗`, close => [
    h('p', null, `${text}。${errorText(failed[0].error)}。這些歌還選著：`),
    titleList(failed.map(f => f.song)),
    actions(button('知道了', () => close(), { class: 'main', autofocus: true })),
  ]);
}

/** A week item for a song, with its own key and 歌序. */
export async function weekItem(ctx, id) {
  const { score } = await ctx.store.getSong(id);
  return { songId: id, title: score.title, key: score.key, order: [...orderOf(score)], tempo: score.tempo ?? null };
}

/* ---------- changing a week ---------- */

// every screen's changes go one after another: none works from a revision another is about to replace
let turn = Promise.resolve();
export function inTurn(work) {
  const done = turn.then(work);
  turn = done.catch(() => {});
  return done;
}

/**
 * Change a week as it is stored now. `edit` is items -> items and finds songs by songId, so that it also
 * holds for a list someone else has changed; returning the list it was given saves nothing. A conflict is
 * tried once more on a fresh copy. -> the week, or null when it has been deleted (and `create` is off).
 */
export function changeWeek(store, date, edit, { create = false } = {}) {
  return inTurn(async () => {
    for (let again = false; ; again = true) {
      const week = (await store.listWeeks({ fresh: again })).find(w => w.date === date) ?? (create ? { date, items: [], rev: 0 } : null);
      if (!week) return null;
      const items = edit(week.items);
      if (items === week.items) return week;
      try {
        return await store.saveWeek({ date, items, rev: week.rev });
      } catch (e) {
        if (again || e.code !== 'conflict') throw e;
      }
    }
  });
}

/* ---------- adding songs ---------- */

// what is on its way into a week; the screens open at the time show it and are told when it changes
const adds = new Set(), watching = new Set();
const tell = () => { for (const fn of watching) fn(); };
export const isAdding = id => [...adds].some(a => a.ids.includes(id));
export const isAddingTo = date => [...adds].some(a => a.date === date);
export function onAdding(fn) {
  watching.add(fn);
  return () => watching.delete(fn);
}

async function marked(job, work) {
  adds.add(job);
  tell();
  try { return await work(); } finally {
    adds.delete(job);
    tell();
  }
}

const LOADS = 4; // songs asked for at the same time

/** The week items of the songs, in their order. The first failure ends it: the error carries the song's id. */
async function weekItems(ctx, ids) {
  const who = ctx.user?.email, items = [];
  let next = 0, failed = false;
  await Promise.all(Array.from({ length: LOADS }, async () => {
    while (next < ids.length && !failed) {
      const i = next++;
      try {
        items[i] = await weekItem(ctx, ids[i]);
        // signed out meanwhile: nothing goes on under another account
        if (ctx.user?.email !== who) throw { code: 'left' };
      } catch (e) {
        failed = true;
        if (ctx.user && ctx.user.email !== who) throw { code: 'left' };
        if (e && typeof e === 'object') e.songId = ids[i];
        throw e;
      }
    }
  }));
  return items;
}

/** The slow part first (the songs), then the week as it is by then, without doubles. */
async function put(ctx, date, ids, options) {
  const items = await weekItems(ctx, ids);
  let added = 0;
  const week = await changeWeek(ctx.store, date, old => {
    const more = items.filter(x => !old.some(y => y.songId === x.songId));
    added = more.length;
    return added ? [...old, ...more] : old;
  }, options);
  return week && { added };
}

/** -> { added: how many were not there yet }, or null when the week has been deleted */
export const addSongsToWeek = (ctx, date, ids, options) => marked({ date, ids }, () => put(ctx, date, ids, options));

export function addedText(date, added, asked) {
  if (asked === 1) return added ? `已加入 ${dateLabel(date)}` : '這週已經有這首歌';
  if (!added) return `${dateLabel(date)}已經有這 ${asked} 首歌了`;
  return `已加入 ${dateLabel(date)}：${added} 首${added < asked ? `，另外 ${asked - added} 首原本就有` : ''}`;
}

export const gone = date => `${dateLabel(date)}的歌單已經刪除，歌沒有加進去`;

/** 加入歌單: ask which Sunday. */
export const addToWeek = (ctx, id, title) => addAllToWeek(ctx, [{ id, title }]);

/** The same for several songs [{id, title}], added in this order by one save. -> true when they are in the week */
export async function addAllToWeek(ctx, songs) {
  const ids = songs.map(s => s.id), one = songs.length === 1;
  if (!ids.length || ids.some(isAdding)) return false;
  const job = { date: null, ids };
  return marked(job, async () => {
    let weeks;
    try { weeks = await ctx.store.listWeeks(); } catch (e) { ctx.fail(e); return false; }
    const today = isoDate(new Date());
    const dates = weeks.map(w => w.date);
    const upcoming = [...new Set([...dates.filter(d => d >= sundayFor(today)), sundayFor(today), freeSunday(dates, today)])].sort();
    const date = await dialog('加入歌單', close => {
      const pick = select(upcoming.map(d => [d, dateLabel(d) + (dates.includes(d) ? '' : '（新的一週）')]), upcoming[0]);
      return h('div', null, h('p', null, one ? songs[0].title : `${songs.length} 首歌`), field('哪一個主日', pick),
        actions(button('取消', () => close()), button('加入', () => close(pick.value), { class: 'main' })));
    });
    if (!date) return false;
    job.date = date;
    tell();
    try {
      // only a week offered as new is made
      const done = await put(ctx, date, ids, { create: !dates.includes(date) });
      if (!done) { toast(gone(date), 'error'); return false; }
      toast(addedText(date, done.added, ids.length));
      return true;
    } catch (e) {
      const song = !one && songs.find(s => s.id === e?.songId);
      if (e?.code !== 'left') ctx.fail(e, song ? `都沒有加入，「${titleOf(song)}」讀取失敗` : '加入失敗');
      return false;
    }
  });
}
