// What 編輯 stores, apart from the screen: a typed song field and the week's key and 歌序. No DOM, so Node can test it.
import { changeWeek } from './songs.js';

const tempoOf = text => { const v = Math.round(Number(text)); return v >= 20 && v <= 400 ? v : null; };

/** What the text typed into a field changes in the score, {name: value}; null when it says what the score says. */
export function fieldChange(score, name, text) {
  const value = name === 'tempo' ? tempoOf(text) : text.trim();
  return value === (score[name] ?? (name === 'tempo' ? null : '')) ? null : { [name]: value };
}

/** Where a week lists the song: the entry at `index` if it still is that song, else its first; -1 when it is not listed. */
export const entryIn = (items, songId, index) =>
  items[index]?.songId === songId ? index : items.findIndex(i => i.songId === songId);

/**
 * Put `patch` ({title, and key and/or order}) into the song's entry of the week as it is stored now.
 * -> {week, index}, or null when the week or the song in it is gone; nothing is added back then.
 */
export async function saveWeekEntry(store, date, { songId, index, patch }) {
  let at = -1;
  const week = await changeWeek(store, date, items => {
    at = entryIn(items, songId, index);
    return at < 0 ? items : items.map((x, i) => i === at ? { ...x, ...patch } : x);
  });
  return week && at >= 0 ? { week, index: at } : null;
}
