// Pitches, keys and transposition. A pitch is { step:'C'..'B', alter, oct }, always the sounding pitch.

/** Major key name -> number of sharps (negative: flats). */
export const KEYS = { Cb: -7, Gb: -6, Db: -5, Ab: -4, Eb: -3, Bb: -2, F: -1, C: 0, G: 1, D: 2, A: 3, E: 4, B: 5, 'F#': 6, 'C#': 7 };
/** The 12 key names offered in the UI. */
export const KEY_CHOICES = ['C', 'Db', 'D', 'Eb', 'E', 'F', 'Gb', 'G', 'Ab', 'A', 'Bb', 'B'];

export const STEPS = 'CDEFGAB';
const SEMI = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
const ALTERS = { '#': 1, '♯': 1, b: -1, '♭': -1 };

/** MIDI number; middle C (C4) = 60. */
export const midi = p => 12 * (p.oct + 1) + SEMI[p.step] + (p.alter || 0);

/** Alteration the key signature puts on a step: -1, 0 or 1. */
export function keyAlter(key, step) {
  const f = KEYS[key] ?? 0;
  if (f > 0) return 'FCGDAEB'.indexOf(step) < f ? 1 : 0;
  return 'BEADGCF'.indexOf(step) < -f ? -1 : 0;
}

/** Key name for a number of fifths, wrapped into -7..7. */
export function keyOfFifths(f) {
  while (f > 7) f -= 12;
  while (f < -7) f += 12;
  return Object.keys(KEYS).find(k => KEYS[k] === f);
}

/** Upward interval between two tonics as letter steps (0..6) and semitones. */
export function interval(fromKey, toKey) {
  const at = k => ({ i: STEPS.indexOf(k[0]), v: SEMI[k[0]] + (ALTERS[k[1]] ?? 0) });
  const a = at(fromKey), b = at(toKey);
  return { steps: (b.i - a.i + 7) % 7, semis: b.v - a.v + (b.i < a.i ? 12 : 0) };
}

function move(step, alter, oct, { steps, semis }) {
  const n = STEPS.indexOf(step) + steps, next = STEPS[n % 7], nextOct = oct + Math.floor(n / 7);
  return { step: next, oct: nextOct, alter: midi({ step, alter, oct }) + semis - midi({ step: next, alter: 0, oct: nextOct }) };
}

/**
 * Transpose by the interval from the tonic of fromKey UP to the tonic of toKey, then move by
 * octaveShift octaves (-1 therefore goes down). The letter moves with the key, so spelling follows it.
 */
export function transposePitch(p, fromKey, toKey, octaveShift = 0) {
  if (!p) return p;
  const q = move(p.step, p.alter || 0, p.oct, interval(fromKey, toKey));
  return { step: q.step, alter: q.alter, oct: q.oct + octaveShift };
}

function respell(step, alter, dir) {
  const next = STEPS[(STEPS.indexOf(step) + dir + 7) % 7];
  const gap = ((SEMI[next] - SEMI[step]) * dir + 12) % 12;
  return { step: next, alter: alter - dir * gap };
}

// A chord root or bass: a capital A-G at the start, or after a bracket, slash, space or dash.
const ROOT = /(^|[(\[/\s-])([A-G])([#♯b♭]?)/g;
const MINOR = /^(?:m(?!aj)|-(?![A-G]))/;

/** Transpose a chord symbol: root and slash bass move, everything else is kept. */
export function transposeChord(text, fromKey, toKey) {
  const by = interval(fromKey, toKey), pretty = /[♯♭]/.test(text);
  let rootShift = 0, rootEnd = -1;
  return text.replace(ROOT, (match, before, step, acc, offset) => {
    let { step: s, alter } = move(step, ALTERS[acc] ?? 0, 4, by);
    // double sharps and flats are never written in chord symbols
    while (Math.abs(alter) > 1) ({ step: s, alter } = respell(s, alter, alter > 0 ? 1 : -1));
    if (before === '/') {
      if (rootShift && !/\s/.test(text.slice(rootEnd, offset)) && alter === rootShift) {
        ({ step: s, alter } = respell(s, alter, rootShift));
      }
      rootShift = 0;
    } else {
      const rest = text.slice(offset + match.length);
      if ((s === 'F' && alter === -1) || (s === 'C' && alter === -1 && MINOR.test(rest))) {
        ({ step: s, alter } = respell(s, alter, -1));
        rootShift = -1;
      } else if ((s === 'E' && alter === 1) || (s === 'B' && alter === 1)) {
        ({ step: s, alter } = respell(s, alter, 1));
        rootShift = 1;
      } else {
        rootShift = 0;
      }
      rootEnd = offset + match.length;
    }
    const sign = alter > 0 ? (pretty ? '♯' : '#') : alter < 0 ? (pretty ? '♭' : 'b') : '';
    return before + s + sign.repeat(Math.abs(alter));
  });
}
