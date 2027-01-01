// The score model and its edit functions. Every edit is pure: it returns a new Score that shares
// whatever did not change. See docs/ARCHITECTURE.md for the shapes.
import { KEYS, keyOfFifths, midi, interval, transposePitch, transposeChord } from './pitch.js';
import { mapPitches } from './stack.js';

let counter = 0;
export const newId = () => Date.now().toString(36) + (counter++).toString(36) + Math.random().toString(36).slice(2, 8);

export const DURATIONS = { w: 4, h: 2, q: 1, e: .5, s: .25, t: .125 };
const tidy = v => Math.round(v * 1e6) / 1e6;
const same = (a, b) => Math.abs(a - b) < 1e-4;

export const noteBeats = n => DURATIONS[n.d] * [1, 1.5, 1.75][n.dots || 0] * (n.tuplet === 3 ? 2 / 3 : 1);
export const measureBeats = m => tidy(m.notes.reduce((s, n) => s + noteBeats(n), 0));

/** Triplet spans [{ first, last, written }]: a group ends when its written values make three equal parts. */
export function tupletSpans(notes) {
  const spans = [];
  let first = -1, written = 0;
  const close = last => { spans.push({ first, last, written }); first = -1; written = 0; };
  notes.forEach((n, i) => {
    if (n.tuplet !== 3) { if (first >= 0) close(i - 1); return; }
    if (first < 0) first = i;
    written += noteBeats({ ...n, tuplet: null });
    if (Number.isInteger(Math.log2(written / 3))) close(i);
  });
  if (first >= 0) close(notes.length - 1);
  return spans;
}

export const newNote = (fields = {}) => ({
  p: null, d: 'q', dots: 0, tuplet: null, tie: false, slurStart: false, slurEnd: false, slash: false, lyrics: [],
  ...fields, id: fields.id ?? newId(),
});

export const newMeasure = (fields = {}) => ({
  id: newId(), notes: [], chords: [], section: null, start: null, end: null, ending: null, key: null, time: null,
  marks: [], newSystem: false, warnings: [], src: null, ...fields,
});

const REST_VALUES = [['w', 0], ['h', 1], ['h', 0], ['q', 1], ['q', 0], ['e', 0], ['s', 0], ['t', 0]];

/** Rests that together last the given number of quarter beats. */
export function fillRests(beats) {
  const out = [];
  let left = beats;
  for (const [d, dots] of REST_VALUES) {
    const v = noteBeats({ d, dots });
    while (left >= v - 1e-6) { out.push(newNote({ d, dots })); left -= v; }
  }
  return out;
}

const beatsOfTime = time => { const [num, den] = time.split('/').map(Number); return num * 4 / den; };

export function blankScore({ id, title = '', subtitle = '', credits = '', titleEn = '', lyricist = '', composer = '', translator = '', copyright = '', key = 'C', time = '4/4', tempo = null, measures = 4 } = {}) {
  return {
    id: id ?? newId(), title, subtitle, credits, titleEn, lyricist, composer, translator, copyright, key, time, tempo, source: 'blank',
    measures: Array.from({ length: measures }, () => newMeasure({ notes: fillRests(beatsOfTime(time)) })),
  };
}

const inForce = (score, i, field) => {
  for (let k = Math.min(i, score.measures.length - 1); k >= 0; k--) if (score.measures[k][field]) return score.measures[k][field];
  return score[field];
};
export const keyAt = (score, i) => inForce(score, i, 'key');
export const timeAt = (score, i) => inForce(score, i, 'time');
export const expectedBeats = (score, i) => beatsOfTime(timeAt(score, i));

/**
 * Measures whose length is wrong: [{ i, have, want }]. A pickup, the last measure that completes it and the
 * two halves of a measure split by a line break, double bar or repeat sign are not errors. A short last
 * measure without a pickup to complete is: a note was probably missed there.
 */
export function checkBeats(score) {
  const ms = score.measures;
  const all = ms.map((m, i) => ({ i, have: measureBeats(m), want: expectedBeats(score, i) }));
  const fine = all.map(a => same(a.have, a.want));
  const short = a => a.have > 0 && a.have < a.want, first = all[0], last = all[all.length - 1];
  if (ms.length > 1 && short(first)) {
    fine[0] = true;
    if (same(first.have + last.have, last.want)) fine[all.length - 1] = true;
  }
  for (let i = 1; i < ms.length; i++) {
    const a = all[i - 1], b = all[i];
    // the pickup and last measure are fine on their own but may still pair with a neighbour
    const paired = same(a.have + b.have, b.want) && a.have > 0 && b.have > 0 && (ms[i].newSystem || ms[i - 1].end || ms[i].start);
    if (paired) fine[i - 1] = fine[i] = true;
  }
  return all.filter((_, i) => !fine[i]);
}

/**
 * The number each measure is counted by: a pickup is 0, and the second half of a measure split by a line
 * break, double bar or repeat sign has the number of the first.
 */
export function barNumbers(score) {
  const ms = score.measures, have = ms.map(measureBeats);
  const short = i => have[i] > 0 && have[i] < expectedBeats(score, i) - 1e-4;
  let number = 0, half = false; // half: the measure before was a second half
  return ms.map((m, i) => {
    if (i === 0) return number = ms.length > 1 && short(0) ? 0 : 1;
    half = !half && number > 0 && short(i - 1) && short(i) && same(have[i - 1] + have[i], expectedBeats(score, i))
      && !!(m.newSystem || ms[i - 1].end || m.start);
    return half ? number : ++number;
  });
}

const replaceAt = (list, i, item) => list.map((v, k) => k === i ? item : v);
const withMeasure = (score, mi, fn) => ({ ...score, measures: replaceAt(score.measures, mi, fn(score.measures[mi])) });

export const setMeasure = (score, mi, patch) => withMeasure(score, mi, m => ({ ...m, ...patch }));
export const setNote = (score, mi, ni, patch) => withMeasure(score, mi, m => ({ ...m, notes: replaceAt(m.notes, ni, { ...m.notes[ni], ...patch }) }));
export const insertNote = (score, mi, ni, note) => withMeasure(score, mi, m => ({ ...m, notes: [...m.notes.slice(0, ni), newNote(note), ...m.notes.slice(ni)] }));

/** Delete a note; ties and slurs that ended or started on it are moved or removed. */
export function deleteNote(score, mi, ni) {
  const gone = score.measures[mi].notes[ni];
  if (!gone) return score;
  const flat = score.measures.flatMap((m, i) => m.notes.map((_, n) => [i, n]));
  const at = flat.findIndex(([i, n]) => i === mi && n === ni);
  const prev = flat[at - 1], next = flat[at + 1];
  const get = ([i, n]) => score.measures[i].notes[n];
  let out = score;
  if (prev && get(prev).tie && !gone.tie) out = setNote(out, ...prev, { tie: false });
  if (gone.slurStart && !gone.slurEnd && next) {
    out = setNote(out, ...next, get(next).slurEnd ? { slurEnd: false } : { slurStart: true });
  }
  if (gone.slurEnd && !gone.slurStart && prev) {
    out = setNote(out, ...prev, get(prev).slurStart ? { slurStart: false } : { slurEnd: true });
  }
  return withMeasure(out, mi, m => ({ ...m, notes: m.notes.filter((_, k) => k !== ni) }));
}

/** Insert a measure of rests before measure mi (mi = length appends). */
export function insertMeasure(score, mi) {
  const m = newMeasure({ notes: fillRests(expectedBeats(score, Math.max(0, mi - 1))) });
  return { ...score, measures: [...score.measures.slice(0, mi), m, ...score.measures.slice(mi)] };
}

/** Delete a measure; signs that belong to the music around it stay. The last measure is only cleared. */
export function deleteMeasure(score, mi) {
  const ms = [...score.measures], gone = ms[mi];
  if (!gone) return score;
  if (ms.length === 1) return setMeasure(score, 0, { notes: fillRests(expectedBeats(score, 0)), chords: [], warnings: [], src: null });
  ms.splice(mi, 1);
  if (mi < ms.length) {
    const next = { ...ms[mi] };
    for (const f of ['key', 'time', 'section']) next[f] ??= gone[f];
    next.start ??= gone.start;
    next.newSystem ||= gone.newSystem;
    ms[mi] = next;
  }
  if (gone.end && mi > 0 && !ms[mi - 1].end) ms[mi - 1] = { ...ms[mi - 1], end: gone.end };
  const out = { ...score, measures: ms };
  if (mi === 0) {
    out.key = ms[0].key ?? score.key;
    out.time = ms[0].time ?? score.time;
    ms[0] = { ...ms[0], key: null, time: null };
  }
  return out;
}

/** Set the chord at a beat position; '' removes it. */
export function setChord(score, mi, at, text) {
  return withMeasure(score, mi, m => {
    const chords = m.chords.filter(c => !same(c.at, at));
    if (text) chords.push({ at, text });
    return { ...m, chords: chords.sort((a, b) => a.at - b.at) };
  });
}

export function setLyric(score, mi, ni, verse, text) {
  const lyrics = [...score.measures[mi].notes[ni].lyrics];
  while (lyrics.length < verse) lyrics.push('');
  lyrics[verse] = text;
  while (lyrics.length && !lyrics.at(-1)) lyrics.pop();
  return setNote(score, mi, ni, { lyrics });
}

// Mean pitch range that reads well on a treble staff (Eb4..D5). It is narrower than an octave on
// purpose: that makes transposing there and back give the original octave.
const LOW = 63, HIGH = 74;
const inRange = v => v >= LOW && v <= HIGH;

/** Octave shift for transposePitch: the nearer direction, unless that takes a well placed melody off the staff. */
function octaveShift(score, toKey) {
  const { semis } = interval(score.key, toKey);
  let shift = semis > 6 ? -1 : 0;
  if (Math.abs(semis) === 6 && (KEYS[toKey] > KEYS[score.key]) === (semis > 0)) shift = semis > 0 ? -1 : 1;
  const pitches = score.measures.flatMap(m => m.notes).filter(n => n.p).map(n => midi(n.p));
  if (!pitches.length) return shift;
  const mean = pitches.reduce((a, b) => a + b, 0) / pitches.length;
  const near = mean + semis + 12 * shift, otherShift = near > mean ? shift - 1 : shift + 1;
  return inRange(mean) && !inRange(near) && inRange(mean + semis + 12 * otherShift) ? otherShift : shift;
}

const SIMPLE_KEY = { Cb: 'B', 'C#': 'Db' };

export function transposeScore(score, toKey) {
  if (!(toKey in KEYS)) throw new Error(`unknown key ${toKey}`);
  if (toKey === score.key) return score;
  const from = score.key, turn = KEYS[toKey] - KEYS[from], shift = octaveShift(score, toKey);
  const delta = interval(from, toKey).semis + 12 * shift;
  let oldKey = from, newKey = toKey;
  return {
    ...score, key: toKey,
    measures: score.measures.map(m => {
      const raw = m.key && keyOfFifths(KEYS[m.key] + turn);
      const key = raw && (SIMPLE_KEY[raw] ?? raw);
      if (m.key) { oldKey = m.key; newKey = key; }
      const localShift = (delta - interval(oldKey, newKey).semis) / 12;
      return {
        ...m, key,
        notes: m.notes.map(n => mapPitches(n, p => transposePitch(p, oldKey, newKey, localShift))),
        chords: m.chords.map(c => ({ ...c, text: transposeChord(c.text, oldKey, newKey) })),
      };
    }),
  };
}
