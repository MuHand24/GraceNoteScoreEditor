// Playback order (repeats, endings, D.C./Fine, weekly 歌序) and a small WebAudio player.
import { noteBeats, measureBeats, expectedBeats } from '../core/score.js';
import { midi } from '../core/pitch.js';
import { pitchesOf } from '../core/stack.js';
import { kindOf } from '../core/sections.js';

// Section spans in printed order: [{tag, from, to}] (to is inclusive). Measures before the first mark have tag null.
export function sectionRanges(score) {
  const out = [];
  score.measures.forEach((m, i) => {
    if (m.section || !out.length) out.push({ tag: m.section || null, from: i, to: i });
    else out[out.length - 1].to = i;
  });
  return out;
}

// The section an order tag refers to: exact tag first, else the same kind (V2 -> V, C -> C1).
export function findSection(ranges, tag) {
  return ranges.find(r => r.tag === tag)
    || ranges.find(r => r.tag && kindOf(r.tag) === kindOf(tag))
    || null;
}

// Volta brackets: [{n, from, to}]. A bracket covers consecutive measures with the same number and
// continues over unmarked ones when the repeat sign that closes it comes shortly after.
export function endingSpans(measures) {
  const spans = [];
  for (let i = 0; i < measures.length; i++) {
    const n = measures[i].ending;
    if (!n) continue;
    let to = i;
    while (measures[to + 1]?.ending === n && measures[to].end !== 'repeat') to++;
    if (measures[to].end !== 'repeat') {
      for (let j = to + 1; j < Math.min(measures.length, to + 4); j++) {
        if (measures[j].ending || measures[j].start === 'repeat') break;
        if (measures[j].end === 'repeat') { to = j; break; }
      }
    }
    spans.push({ n, from: i, to });
    i = to;
  }
  return spans;
}

function walk(measures, from, to, endingAt, out) {
  let start = from, pass = 1;
  const done = new Set();
  for (let i = from; i <= to && out.length < 2000; i++) {
    const m = measures[i];
    if (m.start === 'repeat' && i !== start) { start = i; pass = 1; }
    if (endingAt[i] && endingAt[i] !== pass) continue;
    out.push(i);
    if (m.end === 'repeat' && !done.has(i)) { done.add(i); pass++; i = start - 1; }
  }
}

// Indexes of the measures in the order they sound.
export function playOrder(score, order) {
  const ms = score.measures, endingAt = [], out = [];
  for (const s of endingSpans(ms)) for (let i = s.from; i <= s.to; i++) endingAt[i] = s.n;
  if (order?.length) {
    const ranges = sectionRanges(score);
    const pickup = ranges[0]?.tag === null && ranges[0].to === 0 && ranges[1]
      && findSection(ranges, order[0]) === ranges[1]
      && measureBeats(ms[0]) > 0 && measureBeats(ms[0]) < expectedBeats(score, 0) - 1e-4;
    if (pickup) out.push(0);
    for (const tag of order) {
      const r = findSection(ranges, tag);
      if (r) walk(ms, r.from, r.to, endingAt, out);
    }
    if (out.length) return out;
  }
  if (!ms.length) return out;
  walk(ms, 0, ms.length - 1, endingAt, out);
  if (ms.some(m => m.marks?.some(t => /D\.\s?C\.|\bDC\b/i.test(t)))) {
    // Da capo: once more from the top, without repeats, taking the last ending, stopping at Fine.
    const last = {};
    for (let i = 0; i < ms.length; i++) if (endingAt[i]) last.n = Math.max(last.n || 0, endingAt[i]);
    for (let i = 0; i < ms.length; i++) {
      if (endingAt[i] && endingAt[i] !== last.n) continue;
      out.push(i);
      if (ms[i].marks?.some(t => /^fine$/i.test(t.trim()))) break;
    }
  }
  return out;
}

// Sounding notes as [{at, dur, midi, measure}] in quarter-note beats, ties joined; `starts` lists measure onsets.
// Notes that sound together also have `level`, so that together they are as loud as one.
export function buildEvents(score, { order } = {}) {
  const events = [], starts = [];
  let t = 0, tied = new Map(); // midi -> the event a tie holds
  for (const i of playOrder(score, order)) {
    const m = score.measures[i];
    starts.push({ at: t, measure: i });
    let at = t;
    for (const note of m.notes) {
      const dur = noteBeats(note);
      const pitches = pitchesOf(note).map(midi), held = new Map();
      for (const pitch of pitches) {
        let ev = tied.get(pitch);
        if (ev) ev.dur += dur;
        else {
          events.push(ev = { at, dur, midi: pitch, measure: i });
          if (pitches.length > 1) ev.level = 1 / Math.sqrt(pitches.length);
        }
        if (note.tie) held.set(pitch, ev);
      }
      tied = held;
      at += dur;
    }
    t = m.notes.length ? at : t + (expectedBeats(score, i) || 4);
  }
  return { events, starts, length: t };
}

export function play(score, { tempo, order, onMeasure } = {}) {
  const ctx = new (window.AudioContext || window.webkitAudioContext)();
  const spb = 60 / (tempo || score.tempo || 80);
  const { events, starts, length } = buildEvents(score, { order });
  const t0 = ctx.currentTime + 0.1;
  const master = ctx.createGain();
  master.gain.value = 0.25;
  master.connect(ctx.destination);
  for (const e of events) {
    const a = t0 + e.at * spb, b = a + e.dur * spb;
    const osc = ctx.createOscillator(), g = ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.value = 440 * 2 ** ((e.midi - 69) / 12);
    g.gain.setValueAtTime(0, a);
    const level = e.level ?? 1;
    g.gain.linearRampToValueAtTime(level, a + 0.015);
    g.gain.exponentialRampToValueAtTime(0.35 * level, Math.max(a + 0.05, b - 0.04));
    g.gain.linearRampToValueAtTime(0, b);
    osc.connect(g).connect(master);
    osc.start(a);
    osc.stop(b + 0.02);
  }
  let stopped = false;
  const timers = starts.map(s => setTimeout(() => onMeasure?.(s.measure), (0.1 + s.at * spb) * 1000));
  const stop = () => {
    if (stopped) return;
    stopped = true;
    timers.forEach(clearTimeout);
    ctx.close();
  };
  timers.push(setTimeout(() => { stop(); onMeasure?.(null); }, (0.3 + length * spb) * 1000));
  return { stop };
}
