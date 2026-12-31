// Actions on a song, shared by the library and the weekly list.
import { h } from './dom.js';
import { toast, confirmDialog, promptDialog, dialog, actions, button, field, select } from './widgets.js';
import { toMusicXML } from '../core/musicxml.js';
import { downloadBlob } from '../view/pdf.js';
import { safeName, orderOf, dateLabel, isoDate, freeSunday, sundayFor, inWeek } from './logic.js';

export function downloadMusicXML(score) {
  downloadBlob(new Blob([toMusicXML(score)], { type: 'application/vnd.recordare.musicxml+xml' }), `${safeName(score.title)}.musicxml`);
}

export async function downloadSong(ctx, id, week) {
  try {
    const { score } = await ctx.store.getSong(id);
    downloadMusicXML(inWeek(score, week));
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

/** -> true when deleted */
export async function deleteSong(ctx, id, title) {
  const where = ctx.store.capabilities.shared ? '檔案會移到雲端硬碟的垃圾桶。' : '這個瀏覽器裡的資料會刪掉，無法復原。';
  if (!await confirmDialog('刪除這首歌？', `「${title}」會從總庫刪除。${where}`, { ok: '刪除', danger: true })) return false;
  try {
    await ctx.store.deleteSong(id);
    toast('已刪除');
    return true;
  } catch (e) { ctx.fail(e, '刪除失敗'); return false; }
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

/** The slow part first (the songs), then the week as it is by then, without doubles. */
async function put(ctx, date, ids, options) {
  const items = await Promise.all(ids.map(id => weekItem(ctx, id)));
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

export const gone = date => `${dateLabel(date)}的歌單已經刪除，歌沒有加進去`;

/** 加入歌單: ask which Sunday. */
export async function addToWeek(ctx, id, title) {
  if (isAdding(id)) return;
  const job = { date: null, ids: [id] };
  await marked(job, async () => {
    let weeks;
    try { weeks = await ctx.store.listWeeks(); } catch (e) { return ctx.fail(e); }
    const today = isoDate(new Date());
    const dates = weeks.map(w => w.date);
    const upcoming = [...new Set([...dates.filter(d => d >= sundayFor(today)), sundayFor(today), freeSunday(dates, today)])].sort();
    const date = await dialog('加入歌單', close => {
      const pick = select(upcoming.map(d => [d, dateLabel(d) + (dates.includes(d) ? '' : '（新的一週）')]), upcoming[0]);
      return h('div', null, h('p', null, title), field('哪一個主日', pick),
        actions(button('取消', () => close()), button('加入', () => close(pick.value), { class: 'main' })));
    });
    if (!date) return;
    job.date = date;
    tell();
    try {
      // only a week offered as new is made
      const done = await put(ctx, date, [id], { create: !dates.includes(date) });
      if (!done) return toast(gone(date), 'error');
      toast(done.added ? `已加入 ${dateLabel(date)}` : '這週已經有這首歌');
    } catch (e) { ctx.fail(e, '加入失敗'); }
  });
}
