// Notes sounding together on one stem: `p` is the top one (the melody), `lower` the others, highest first.
import { midi } from './pitch.js';

/** All pitches of a note, highest first; none for a rest or a slash. */
export const pitchesOf = note => note?.p && !note.slash ? [note.p, ...(note.lower ?? [])] : [];

export const isStack = note => pitchesOf(note).length > 1;

/** The note with these pitches, in any order; equal ones count once. `lower` is absent where there is only one. */
export function withPitches(note, list) {
  const { lower, ...rest } = note, seen = new Set();
  const sorted = list.filter(p => !seen.has(midi(p)) && seen.add(midi(p))).sort((a, b) => midi(b) - midi(a));
  const out = { ...rest, p: sorted[0] ?? null };
  if (sorted.length > 1) out.lower = sorted.slice(1);
  return out;
}

/** The note with every pitch changed by `fn`; a rest stays as it is. */
export const mapPitches = (note, fn) => !note.p ? note : note.lower?.length
  ? withPitches(note, [note.p, ...note.lower].map(fn)) : { ...note, p: fn(note.p) };

/** MIDI numbers held over from `note` into `next`: those of a tied note that the next one has as well. */
export function heldPitches(note, next) {
  if (!note?.tie) return new Set();
  const there = new Set(pitchesOf(next).map(midi));
  return new Set(pitchesOf(note).map(midi).filter(v => there.has(v)));
}
