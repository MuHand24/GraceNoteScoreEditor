// Rules and pure edit helpers for ties, slurs and triplets. See docs/ARCHITECTURE.md.
import { midi } from './pitch.js';
import { noteBeats, tupletSpans } from './score.js';

const TIE_ERR = '連結線只能連到下一個同音高的音，不同音高請用圓滑線';
const TRIPLET_ERR = '從這個音開始湊不成一組三連音';

const isPitched = n => Boolean(n?.p && !n.slash);
const samePitch = (a, b) => isPitched(a) && isPitched(b) && midi(a.p) === midi(b.p);
const isTripletLen = w => w > 0 && Number.isInteger(Math.log2(w / 3));

function flatten(score) {
  const flat = [];
  score.measures.forEach((m, mi) => {
    m.notes.forEach((note, ni) => flat.push({ mi, ni, note }));
  });
  return flat;
}

function validTies(flat) {
  return flat.map(({ note }, i) => Boolean(note.tie) && samePitch(note, flat[i + 1]?.note));
}

function validSlurSpans(flat, ties) {
  const raw = [];
  const open = [];
  for (let i = 0; i < flat.length; i++) {
    const { note } = flat[i];
    if (note.slurEnd && open.length) raw.push([open.pop(), i]);
    if (note.slurStart) open.push(i);
  }
  raw.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const merged = [];
  for (const [s, e] of raw) {
    const prev = merged.at(-1);
    if (prev && s <= prev[1]) prev[1] = Math.max(prev[1], e);
    else merged.push([s, e]);
  }
  const spans = [];
  for (let [s, e] of merged) {
    while (s <= e && !isPitched(flat[s].note)) s++;
    while (e >= s && !isPitched(flat[e].note)) e--;
    if (s >= e) continue;
    let allTied = true;
    for (let k = s; k < e; k++) if (!ties[k]) { allTied = false; break; }
    if (allTied) continue;
    spans.push([s, e]);
  }
  return spans;
}

/** Apply sparse note patches (Map<mi, Map<ni, patch>>), sharing unchanged measures and notes. */
function patchNotes(score, byMeasure) {
  if (!byMeasure.size) return score;
  let changed = false;
  const measures = score.measures.map((m, mi) => {
    const map = byMeasure.get(mi);
    if (!map) return m;
    let mChanged = false;
    const notes = m.notes.map((n, ni) => {
      const p = map.get(ni);
      if (!p) return n;
      mChanged = true;
      return { ...n, ...p };
    });
    if (!mChanged) return m;
    changed = true;
    return { ...m, notes };
  });
  return changed ? { ...score, measures } : score;
}

function addPatch(byMeasure, mi, ni, patch) {
  let map = byMeasure.get(mi);
  if (!map) byMeasure.set(mi, map = new Map());
  map.set(ni, { ...map.get(ni), ...patch });
}

function nextPitched(flat, from) {
  for (let i = from + 1; i < flat.length; i++) if (isPitched(flat[i].note)) return i;
  return -1;
}

function prevPitched(flat, from) {
  for (let i = from - 1; i >= 0; i--) if (isPitched(flat[i].note)) return i;
  return -1;
}

/** Return score unchanged if valid, else a new Score obeying rules 1-5 with structural sharing. */
export function tidyCurves(score) {
  const flat = flatten(score);
  if (!flat.length) return score;
  const ties = validTies(flat);
  const spans = validSlurSpans(flat, ties);
  const starts = new Set(spans.map(([s]) => s));
  const ends = new Set(spans.map(([, e]) => e));
  const byMeasure = new Map();
  flat.forEach(({ mi, ni, note }, i) => {
    const tie = ties[i], slurStart = starts.has(i), slurEnd = ends.has(i);
    if (Boolean(note.tie) !== tie || Boolean(note.slurStart) !== slurStart || Boolean(note.slurEnd) !== slurEnd) {
      addPatch(byMeasure, mi, ni, { tie, slurStart, slurEnd });
    }
  });
  return patchNotes(score, byMeasure);
}

/** The slur covering note (mi, ni), as { from: [m, n], to: [m, n] }, or null. */
export function slurAt(score, mi, ni) {
  if (ni === null || ni === undefined) return null;
  const flat = flatten(score);
  const idx = flat.findIndex(x => x.mi === mi && x.ni === ni);
  if (idx < 0) return null;
  const ties = validTies(flat);
  const span = validSlurSpans(flat, ties).find(([s, e]) => s <= idx && idx <= e);
  if (!span) return null;
  const [s, e] = span;
  return { from: [flat[s].mi, flat[s].ni], to: [flat[e].mi, flat[e].ni] };
}

/** Toggle a slur on (mi, ni): remove covering slur, extend next slur, or slur to next pitched note. */
export function toggleSlur(score, mi, ni) {
  const flat = flatten(score);
  const idx = flat.findIndex(x => x.mi === mi && x.ni === ni);
  if (idx < 0) return { score, error: '圓滑線只能加在有音高的音符上' };
  const ties = validTies(flat);
  const spans = validSlurSpans(flat, ties);
  const cover = spans.find(([s, e]) => s <= idx && idx <= e);
  if (cover) {
    const [s, e] = cover;
    const byMeasure = new Map();
    addPatch(byMeasure, flat[s].mi, flat[s].ni, { slurStart: false });
    addPatch(byMeasure, flat[e].mi, flat[e].ni, { slurEnd: false });
    return { score: tidyCurves(patchNotes(tidyCurves(score), byMeasure)), error: null };
  }
  if (!isPitched(flat[idx].note)) return { score, error: '圓滑線只能加在有音高的音符上' };
  const next = nextPitched(flat, idx);
  if (next < 0) return { score, error: '後面沒有可以連的音符' };
  const byMeasure = new Map();
  const following = spans.find(([s]) => s === next);
  if (following) {
    addPatch(byMeasure, mi, ni, { slurStart: true });
    addPatch(byMeasure, flat[next].mi, flat[next].ni, { slurStart: false });
    return { score: tidyCurves(patchNotes(tidyCurves(score), byMeasure)), error: null };
  }
  if (next === idx + 1 && ties[idx]) {
    return { score, error: '這兩個音已經有連結線，不需要再加圓滑線' };
  }
  addPatch(byMeasure, mi, ni, { slurStart: true });
  addPatch(byMeasure, flat[next].mi, flat[next].ni, { slurEnd: true });
  return { score: tidyCurves(patchNotes(tidyCurves(score), byMeasure)), error: null };
}

/** Move the end of the slur covering (mi, ni) to the next (by = 1) or previous (by = -1) pitched note. */
export function stretchSlur(score, mi, ni, by) {
  if (by !== 1 && by !== -1) return score;
  const flat = flatten(score);
  const idx = flat.findIndex(x => x.mi === mi && x.ni === ni);
  if (idx < 0) return score;
  const ties = validTies(flat);
  const spans = validSlurSpans(flat, ties);
  const cover = spans.find(([s, e]) => s <= idx && idx <= e);
  if (!cover) return score;
  const [s, e] = cover;
  const byMeasure = new Map();
  if (by === 1) {
    const next = nextPitched(flat, e);
    if (next < 0) return score;
    addPatch(byMeasure, flat[e].mi, flat[e].ni, { slurEnd: false });
    const hit = spans.find(([os]) => os === next);
    if (hit) addPatch(byMeasure, flat[next].mi, flat[next].ni, { slurStart: false });
    else addPatch(byMeasure, flat[next].mi, flat[next].ni, { slurEnd: true });
  } else {
    const prev = prevPitched(flat, e);
    addPatch(byMeasure, flat[e].mi, flat[e].ni, { slurEnd: false });
    if (prev <= s) addPatch(byMeasure, flat[s].mi, flat[s].ni, { slurStart: false });
    else addPatch(byMeasure, flat[prev].mi, flat[prev].ni, { slurEnd: true });
  }
  return tidyCurves(patchNotes(tidyCurves(score), byMeasure));
}

/** Toggle tie on (mi, ni); refuses unless followed immediately by a pitched note of the same sounding pitch. */
export function toggleTie(score, mi, ni) {
  const flat = flatten(score);
  const idx = flat.findIndex(x => x.mi === mi && x.ni === ni);
  if (idx < 0) return { score, error: TIE_ERR };
  const cur = flat[idx].note;
  if (cur.tie) {
    const byMeasure = new Map();
    addPatch(byMeasure, mi, ni, { tie: false });
    return { score: tidyCurves(patchNotes(score, byMeasure)), error: null };
  }
  if (!samePitch(cur, flat[idx + 1]?.note)) return { score, error: TIE_ERR };
  const byMeasure = new Map();
  addPatch(byMeasure, mi, ni, { tie: true });
  return { score: tidyCurves(patchNotes(score, byMeasure)), error: null };
}

/** Toggle triplet on (mi, ni): clears whole group if in one, else marks 2..6 notes totaling 3 * 2^k written beats. */
export function toggleTriplet(score, mi, ni) {
  const measure = score.measures[mi];
  const cur = measure?.notes[ni];
  if (!cur) return { score, error: TRIPLET_ERR };
  const byMeasure = new Map();
  if (cur.tuplet === 3) {
    const span = tupletSpans(measure.notes).find(sp => sp.first <= ni && ni <= sp.last);
    if (!span) return { score, error: TRIPLET_ERR };
    for (let k = span.first; k <= span.last; k++) addPatch(byMeasure, mi, k, { tuplet: null });
    return { score: patchNotes(score, byMeasure), error: null };
  }
  const beforeSpans = tupletSpans(measure.notes);
  if (ni > 0 && measure.notes[ni - 1].tuplet === 3) {
    const prev = beforeSpans.find(sp => sp.last === ni - 1);
    if (prev && !isTripletLen(prev.written)) return { score, error: TRIPLET_ERR };
  }
  let written = 0, end = -1;
  const limit = Math.min(measure.notes.length, ni + 6);
  for (let k = ni; k < limit; k++) {
    const n = measure.notes[k];
    if (n.tuplet === 3) break;
    written += noteBeats({ ...n, tuplet: null });
    if (k - ni + 1 >= 2 && isTripletLen(written)) { end = k; break; }
  }
  if (end < 0) return { score, error: TRIPLET_ERR };
  for (let k = ni; k <= end; k++) addPatch(byMeasure, mi, k, { tuplet: 3 });
  const next = patchNotes(score, byMeasure);
  const afterSpans = tupletSpans(next.measures[mi].notes);
  const exact = afterSpans.some(sp => sp.first === ni && sp.last === end && isTripletLen(sp.written));
  const rest = afterSpans.filter(sp => sp.first !== ni || sp.last !== end);
  if (!exact || rest.length !== beforeSpans.length
    || rest.some((sp, i) => sp.first !== beforeSpans[i].first || sp.last !== beforeSpans[i].last)) {
    return { score, error: TRIPLET_ERR };
  }
  return { score: next, error: null };
}
