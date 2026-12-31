// Pure helpers of 看譜 (no DOM), tested in test/ui.

/** The lines of a drawn sheet, top to bottom, from the measure boxes renderReading() returns. */
export function linesOf(measureBoxes) {
  const lines = [];
  for (const b of measureBoxes) {
    const last = lines.at(-1);
    if (last && Math.abs(last.top - b.y) < 1) last.bottom = Math.max(last.bottom, b.y + b.h);
    else lines.push({ top: b.y, bottom: b.y + b.h, m: b.m });
  }
  return lines;
}

const GAP = 6; // left above the line that is brought to the top

/**
 * Where to scroll for the next (dir 1) or previous (dir -1) screenful, moving by whole lines: forward, the
 * last line seen comes to the top; back, the first one seen goes to the bottom. `lines` are {top, bottom}
 * in page coordinates; the music shows between `top` and `bottom` of the window; `max` is the furthest the
 * page scrolls. null when there is nothing more that way.
 */
export function turnScroll(lines, { scroll, top, bottom, max }, dir) {
  if (!lines.length) return null;
  const from = scroll + top, to = scroll + bottom, height = Math.max(bottom - top, 1);
  const whole = l => l.top >= from - 1 && l.bottom <= to + 1;
  const bring = i => lines[i].top - top - GAP;
  if (dir > 0) {
    if (lines.at(-1).bottom <= to + 1 || scroll >= max - 1) return null;
    const seen = lines.map((l, i) => whole(l) ? i : -1).filter(i => i >= 0);
    const next = seen.length > 1 ? seen.at(-1)
      : seen.length ? seen[0] + 1
        : lines.findIndex(l => l.top > from + GAP + 1 && l.top < to);
    let y = next >= 0 && next < lines.length ? bring(next) : scroll;
    // a line taller than the window is gone through by the screenful
    if (y <= scroll + 1) y = scroll + height * .85;
    return Math.min(y, max);
  }
  if (scroll <= 1) return null;
  let first = lines.findIndex(l => l.top >= from - 1);
  if (first < 0) first = lines.length;
  const end = Math.min(first, lines.length - 1);
  let i = end;
  while (i > 0 && lines[end].bottom - lines[i - 1].top <= height - GAP) i--;
  if (i >= first) i = first - 1;
  if (i <= 0 && (lines[0].top >= from - 1 || lines[0].bottom - lines[0].top <= height)) return 0;
  let y = bring(Math.max(i, 0));
  if (y >= scroll - 1) y = scroll - height * .85;
  return Math.max(0, y);
}

/**
 * Where a song stands in a week: {item, at, count, previous, next}, counting only the songs still in the
 * library. null when the week does not list it (or there is no week).
 */
export function weekPlace(week, songs, id) {
  const known = new Set(songs.map(s => s.id));
  const items = (week?.items ?? []).filter(i => known.has(i.songId));
  const at = items.findIndex(i => i.songId === id);
  return at < 0 ? null : { item: items[at], at, count: items.length, previous: items[at - 1] ?? null, next: items[at + 1] ?? null };
}

/** A score with nothing to read in it. */
export const isBlank = score => !score.measures.some(m => m.chords?.some(c => c.text) || m.notes.some(n => n.p || n.slash));
