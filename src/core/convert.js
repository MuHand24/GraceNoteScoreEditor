// Reader output (src/reader) -> Score. Pitches become sounding pitches here.
import { KEYS, STEPS, midi, keyAlter } from './pitch.js';
import { newId, newMeasure, newNote } from './score.js';
import { pitchesOf, withPitches } from './stack.js';
import { tidyCurves } from './curves.js';

const TOKEN = /^([^/]+)\/([whqest])(\.{0,2})(\*3)?([~()]*)$/;
const ACCIDENTAL = { '#': 1, b: -1, n: 0 };
// notes outside this range sit awkwardly on a treble staff (A3..A5)
const LOW = 57, HIGH = 81;

function parse(token) {
  const m = TOKEN.exec(token);
  if (!m) return null;
  const [, pitch, d, dots, triplet, marks] = m;
  return { pitch, d, dots: dots.length, tuplet: triplet ? 3 : null, tie: marks.includes('~'), slurStart: marks.includes('('), slurEnd: marks.includes(')') };
}

/** Octave of the tonic: between G3 and F#4 at first, afterwards the one nearest the previous tonic. */
export function tonicMidi(key, previous) {
  const pc = ((KEYS[key] * 7) % 12 + 12) % 12;
  let v = 55 + (pc - 55 % 12 + 12) % 12;
  if (previous !== undefined) v = previous + ((pc - previous % 12 + 18) % 12) - 6;
  return v;
}

/** Jianpu digit pitch ("#4'", "b7,") -> { step, oct, sign } with the octave counted from the tonic. */
function degree(text, key, tonic) {
  const m = /^([#bn]?)([1-7])([#bn]?)([',]*)$/.exec(text);
  if (!m) return null;
  const sign = m[1] || m[3];
  const base = STEPS.indexOf(key[0]);
  // the written octave of the tonic: Cb4 sounds below C4, so take the octave from the natural step
  const tonicAlter = key[1] === 'b' ? -1 : key[1] === '#' ? 1 : 0;
  const tonicOct = Math.floor((tonic - tonicAlter) / 12) - 1;
  const n = base + Number(m[2]) - 1;
  const ups = [...m[4]].filter(c => c === "'").length, downs = m[4].length - ups;
  return { step: STEPS[n % 7], oct: tonicOct + Math.floor(n / 7) + ups - downs, sign };
}

function written(text) {
  const m = /^([A-G])([#bn]?)(-?\d)$/.exec(text);
  return m && { step: m[1], sign: m[2], oct: Number(m[3]) };
}

/**
 * pages: readJianpu / readStaff results in page order. meta: { id, title, subtitle, credits, tempo }
 * plus key / time used when no page prints one. measure.src.page is the 0-based page index.
 */
export function fromReader(pages, meta = {}) {
  const jianpuPages = pages.every(p => p.notation !== 'staff');
  const firstKey = pages.map(p => p.key).find(k => k in KEYS) ?? (meta.key in KEYS ? meta.key : 'C');
  const firstTime = pages.find(p => p.measures.length)?.time ?? meta.time ?? '4/4';
  const measures = [];
  let key = firstKey, time = firstTime, startKey = firstKey, startTime = firstTime;
  let tonic = tonicMidi(key), lastSystem = null, carried = new Map(); // the pitches a tie carries on: "F4" -> alter
  const placed = []; // jianpu pitches, for the choice of octave

  pages.forEach((page, pi) => {
    const jianpu = page.notation !== 'staff';
    const guessedTime = page.warnings?.some(w => /time signature not read/.test(w));
    page.measures.forEach((src, k) => {
      const warnings = (src.warnings ?? []).filter(w => !/^beats /.test(w)); // checkBeats tells that live
      if (k === 0) warnings.push(...(page.warnings ?? []));
      let newKey = src.key_change ?? (k === 0 ? page.key : null);
      let newTime = src.time_change ?? (k === 0 && !guessedTime ? page.time : null);
      const measure = newMeasure({
        start: src.start ?? null, end: src.end ?? null, ending: src.ending ?? null,
        newSystem: lastSystem !== null && lastSystem !== `${pi}:${src.system}`,
        src: src.box ? { page: pi, ...src.box } : null, warnings,
      });
      lastSystem = `${pi}:${src.system}`;
      if (newKey && newKey in KEYS && newKey !== key) {
        key = newKey;
        tonic = tonicMidi(key, tonic);
        if (measures.length) measure.key = key; else startKey = key;
      }
      if (newTime && newTime !== time) {
        time = newTime;
        if (measures.length) measure.time = time; else startTime = time;
      }
      const accidentals = new Map(); // "F4" -> alter, for the rest of this measure
      const sounding = q => {
        const at = q.step + q.oct;
        // jianpu signs are relative to the scale of the key, staff signs are absolute
        if (q.sign) accidentals.set(at, ACCIDENTAL[q.sign] + (jianpu ? keyAlter(key, q.step) : 0));
        else if (carried.has(at)) return { step: q.step, alter: carried.get(at), oct: q.oct };
        return { step: q.step, alter: accidentals.get(at) ?? keyAlter(key, q.step), oct: q.oct };
      };
      for (const [i, token] of (src.notes ?? '').split(/\s+/).filter(Boolean).entries()) {
        const t = parse(token);
        if (!t) { measure.warnings.push(`unreadable note "${token}"`); continue; }
        let note = newNote({ d: t.d, dots: t.dots, tuplet: t.tuplet, slurStart: t.slurStart, slurEnd: t.slurEnd });
        if (t.pitch === 'X') note.slash = true;
        else if (t.pitch !== '0') {
          const q = jianpu ? degree(t.pitch, key, tonic) : written(t.pitch);
          if (!q) { measure.warnings.push(`unreadable note "${token}"`); continue; }
          note.p = sounding(q);
          note.tie = t.tie;
          const lower = (src.lower?.[i] ?? []).map(written).filter(Boolean);
          if (lower.length) note = withPitches(note, [note.p, ...lower.map(sounding)]);
          if (jianpu) placed.push(note.p);
        }
        carried = new Map(note.tie ? pitchesOf(note).map(p => [p.step + p.oct, p.alter]) : []);
        measure.notes.push(note);
      }
      measures.push(measure);
    });
  });

  if (jianpuPages) shiftIntoStaff(placed);
  if (!measures.length) measures.push(newMeasure());
  return tidyCurves({
    id: meta.id ?? newId(), title: meta.title ?? '', subtitle: meta.subtitle ?? '', credits: meta.credits ?? '',
    titleEn: meta.titleEn ?? '', lyricist: meta.lyricist ?? '', composer: meta.composer ?? '', translator: meta.translator ?? '', copyright: meta.copyright ?? '',
    key: startKey, time: startTime, tempo: meta.tempo ?? null,
    source: meta.source ?? (jianpuPages ? 'jianpu' : 'staff'), measures,
  });
}

/** Move the whole song an octave if that puts clearly more of it on the staff. */
function shiftIntoStaff(pitches) {
  const shift = staffShift(pitches);
  for (const p of pitches) p.oct += shift;
}

/** The octave (-1, 0 or 1) shiftIntoStaff moves these pitches by. */
export function staffShift(pitches) {
  const off = shift => pitches.reduce((s, p) => { const v = midi(p) + 12 * shift; return s + Math.max(0, LOW - v, v - HIGH); }, 0) / pitches.length;
  if (!pitches.length || off(0) <= .5) return 0;
  const best = off(1) < off(-1) ? 1 : -1;
  return off(best) < off(0) / 2 ? best : 0;
}
