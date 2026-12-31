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

// songs on their way into a week: one at a time each, and the button that asked says so
const adding = new Set();
export const isAdding = id => adding.has(id);

export async function addToWeek(ctx, id, title) {
  if (adding.has(id)) return;
  adding.add(id);
  try { await add(ctx, id, title); } finally { adding.delete(id); }
}

async function add(ctx, id, title) {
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
  try {
    // the slow part first: then it is added to what the week holds by then
    const item = await weekItem(ctx, id);
    const week = (await ctx.store.listWeeks({ fresh: true })).find(w => w.date === date) ?? { date, items: [], rev: 0 };
    if (week.items.some(i => i.songId === id)) return toast('這週已經有這首歌');
    await ctx.store.saveWeek({ ...week, items: [...week.items, item] });
    toast(`已加入 ${dateLabel(date)}`);
  } catch (e) { ctx.fail(e, '加入失敗'); }
}
