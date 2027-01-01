// Chord symbols: which printed phrases are chords, how they are spelled, and on which beat they stand. Pure.
import { KEYS, STEPS } from '../core/pitch.js';

const CHORD = /^([A-G][#b]?)?((?:maj|Maj|MAJ|min|m|M|dim|aug|°|ø|\+|-)?(?:M7|maj7|Maj7|13|11|2|4|5|6|7|9)?(?:sus[24]?)?(?:\(?add(?:2|4|9|11|13)\)?)?(?:\(?[#b](?:5|9|11|13)\)?)*)(\/[A-G][#b]?)?$/;

/** The symbol in the app's spelling if it is a chord, else null. A bare bass ("/D") counts. */
export function chordOf(text) {
  const bracket = /^\(.*\)$/.test(text) && !/^\(add|^\([#b]/.test(text);
  const body = bracket ? text.slice(1, -1) : text;
  const m = CHORD.exec(body);
  if (!m || !m[1] && (!m[3] || m[2])) return null;
  const spelt = body.replace(/Maj|MAJ/g, 'maj');
  return bracket ? `(${spelt})` : spelt;
}

/** The shapes the recogniser confuses in chord symbols. One character stays one character. */
function normal(chars) {
  const out = chars.map(o => ({ ...o, c: o.c.replace(/º/g, '°').normalize('NFKC').replace(/[♯‡＃井]/g, '#').replace('♭', 'b') }));
  for (let i = 1; i < out.length; i++) {
    const before = out[i - 1].c, next = out[i + 1]?.c ?? '';
    // a slash leaning against its neighbours is read as a letter or a one
    if (/^[Il|1]$/.test(out[i].c) && /[A-G#bm79)]/.test(before) && /[A-G]/.test(next)) out[i].c = '/';
    // a sharp right after a root letter
    else if (/^[H廿]$/.test(out[i].c) && /[A-G]/.test(before)) out[i].c = '#';
  }
  return out;
}

/**
 * The reading of one phrase -> [{ text, x, conf }] when all of it is chords, [] when it is no chord phrase.
 * chars: [{ c, x, conf }]. A token that looks like a chord among chords but cannot be parsed has text null.
 */
export function chordTokens(chars) {
  let spaced = false;
  const list = normal(chars).filter(o => {
    if (/^\s+$/.test(o.c)) return !(spaced = true);
    if (/^[.,;:'"`‘’“”·•●\-—–_…]+$/.test(o.c)) return false;
    o.spaced = spaced;
    spaced = false;
    return true;
  });
  if (!list.length || /^D\.?[CS]/.test(chars.map(o => o.c).join(''))) return [];
  const tokens = [];
  for (const o of list) {
    const last = tokens.at(-1), text = last?.map(p => p.c).join('') ?? '';
    // a new chord starts at a root letter or a bracket, or at the slash of a bare bass after a space
    const starts = /^[A-G]$/.test(o.c) ? !/[\/(]$/.test(text) : o.c === '/' && o.spaced && /[A-G]/.test(text) || o.c === '(' && !/^(add|[#b]\d)/.test(list.slice(list.indexOf(o) + 1).map(p => p.c).join(''));
    if (!last || starts) tokens.push([o]);
    else last.push(o);
  }
  // a bracket round several symbols is given to each of them
  let open = false;
  const out = tokens.map(t => {
    let text = t.map(o => o.c).join('');
    const opens = /^\(/.test(text), closes = /\)$/.test(text) && !/\((add\d+|[#b]\d+)\)$/.test(text);
    if (opens) text = text.slice(1);
    if (closes) text = text.slice(0, -1);
    const bracket = open || opens || closes;
    open = (open || opens) && !closes;
    const chord = chordOf(text);
    return { text: chord && bracket ? `(${chord})` : chord, raw: text, x: t[0].x, conf: Math.min(...t.map(o => o.conf)) };
  }).filter(t => t.raw);
  const good = out.filter(t => t.text).length;
  // words ("David", "Chorus") fail; a real chord phrase has at most one symbol that cannot be made out
  if (!good || out.length - good > (good > 1 ? 1 : 0)) return [];
  return out.every(t => t.text || t.raw.length <= 6 && !/\p{Script=Han}|=/u.test(t.raw)) ? out : [];
}

/**
 * Raised ♭ and ♯ are often left out of a reading: find them in the ink. They stand above the capital before
 * them: a flat shows one thin stem up there, a sharp two. parts: the ink pieces of the phrase, box: its box.
 */
export function withSigns(image, parts, box, chars) {
  const root = [...parts].sort((a, b) => a.x0 - b.x0).find(c => c.x1 - c.x0 > (c.y1 - c.y0) * .45);
  if (!root) return chars;
  const h = root.y1 - root.y0, line = root.y0 - Math.max(2, h * .18), from = Math.max(0, Math.round(root.y0 - h * .8));
  const ink = (x, y) => image.data[y * image.width + x] < 165;
  const strokes = [];
  // a little past the box: a sign may hang together with whatever lies below (a fingering diagram)
  for (let x = root.x1; x < Math.min(image.width, box.x1 + h * .7); x++) {
    let top = from;
    while (top <= line && !ink(x, top)) top++;
    // what runs on above is no sign of this symbol
    if (top > line || top === from) continue;
    // an upright stroke, not the bar of a raised 7 or a leaning slash
    let end = top;
    while (end + 1 < image.height && ink(x, end + 1)) end++;
    if (end - top < h * .5) continue;
    let bottom = Math.min(image.height - 1, root.y1 + Math.round(h * .5));
    while (bottom > top && !ink(x, bottom)) bottom--;
    const last = strokes.at(-1);
    if (last && x === last.x1) Object.assign(last, { x1: x + 1, bottom: Math.max(last.bottom, bottom) });
    else strokes.push({ x0: x, x1: x + 1, bottom });
  }
  const signs = [];
  for (const s of strokes) {
    const last = signs.at(-1);
    if (last && s.x0 - last.x1 <= h * .3) Object.assign(last, { x1: s.x1, count: last.count + 1, wide: last.wide || s.x1 - s.x0 > h * .25 });
    else signs.push({ ...s, count: 1, wide: s.x1 - s.x0 > h * .25 });
  }
  const out = [...chars];
  for (const sign of signs) {
    if (sign.wide || sign.count > 2 || sign.count === 1 && sign.bottom > root.y1 - h * .1) continue;
    const near = o => Math.abs(o.x - (sign.x0 - h * .4));
    const letter = out.filter(o => /^[A-G]$/.test(o.c) && o.x < sign.x1 && near(o) < h * .9).sort((a, b) => near(a) - near(b))[0];
    if (!letter) continue;
    const i = out.indexOf(letter), next = out[i + 1];
    if (next && /^[#b♯♭]$/.test(next.c)) continue;
    // whatever was made of the sign instead goes
    const junk = next && /^[°º'’"“”*‘^]$/.test(next.c) ? 1 : 0;
    out.splice(i + 1, junk, { c: sign.count === 2 ? '#' : 'b', x: (sign.x0 + sign.x1) / 2, conf: Math.min(letter.conf, .95) });
  }
  return out;
}

/**
 * The small raised figures of a symbol (the 7 of D⁷sus⁴) are often dropped, or taken for a tick, in the
 * reading of a whole line. raised: [{ c, x, conf }] as each was read alone; h: height of a full-size letter.
 */
export function withRaised(chars, raised, h) {
  const out = [...chars];
  for (const digit of raised) {
    const near = o => Math.abs(o.x - digit.x);
    if (out.some(o => o.c === digit.c && near(o) < h * .8)) continue;
    // what was made of it in the line is replaced; else it goes after everything to its left
    // (a ring right after a root is the diminished sign, as in C°7, not a tick)
    const junk = out.findIndex((o, i) => /^['’‘"“”`^?*°º{}!]$/.test(o.c) && near(o) < h * .7 && !(/^[°º]$/.test(o.c) && /^[A-G#b♯♭]$/.test(out[i - 1]?.c ?? '')));
    if (junk >= 0) out.splice(junk, 1, digit);
    else out.splice(out.reduce((after, o, i) => o.x < digit.x ? i + 1 : after, 0), 0, digit);
  }
  return out;
}

const PITCH = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
const pc = name => (PITCH[name[0]] + (name[1] === '#' ? 1 : name[1] === 'b' ? -1 : 0) + 12) % 12;
const namesOf = text => (text.replace(/[()]/g, '').match(/^[A-G][#b]?|\/[A-G][#b]?/g) ?? []).map(n => n.replace('/', ''));

/** Are root and bass notes of the key? */
export function inKey(text, key) {
  const tonic = ((KEYS[key] ?? 0) * 7 + 120) % 12;
  return namesOf(text).every(n => [0, 2, 4, 5, 7, 9, 11].includes((pc(n) - tonic + 12) % 12));
}

/** Would a sharp or flat added to a plain root or bass put the symbol into the key? */
export const lostSign = (text, key) => ['b', '#'].some(sign => {
  const signed = text.replace(/(^\(?|\/)([A-G])(?![#b])/g, (all, before, step) => inKey(step, key) ? all : before + step + sign);
  return signed !== text && inKey(signed, key);
});

/** Spellings that hardly ever are printed: most likely a misread sign. */
export const oddSpelling = text => namesOf(text).some(n => /^(B#|E#|Cb|Fb)$/.test(n) || !STEPS.includes(n[0]));

/**
 * Which rows of chords belong to the system below them. rows: [{ y0, y1, chords:[{ x0, x1, text }] }].
 * The row with most chords (the lower of equals) is the main one; a row over the same places is an
 * alternative (or another key's), dropped unless it fits the key better; chords set a little higher or
 * lower than their neighbours, over places of their own, are kept.
 */
export function mainChords(rows, key) {
  const fit = r => r.chords.filter(c => c.text && inKey(c.text, key)).length / r.chords.length;
  const order = [...rows].sort((a, b) => b.chords.length - a.chords.length || b.y1 - a.y1);
  let main = order[0];
  if (!main) return [];
  for (const r of order.slice(1)) if (r.chords.length >= .6 * main.chords.length && r.chords.length > 1 && fit(r) > fit(main) + .3) main = r;
  const h = main.y1 - main.y0, out = [...main.chords];
  for (const r of rows.filter(r => r !== main).sort((a, b) => b.y1 - a.y1)) {
    if (Math.abs(r.y0 + r.y1 - main.y0 - main.y1) > 5 * h) continue;
    // one chord over the place of another makes the whole row an alternative
    if (!r.chords.some(c => main.chords.some(o => c.x0 < o.x1 + h * .3 && o.x0 < c.x1 + h * .3))) out.push(...r.chords);
  }
  return out.sort((a, b) => a.x0 - b.x0);
}

const LENGTH = { w: 4, h: 2, q: 1, e: .5, s: .25, t: .125 };

/** Onsets of a measure's tokens: { length, notes:[{ at, x }] } */
function timing(measure) {
  let at = 0;
  const notes = [];
  measure.notes.split(/\s+/).filter(Boolean).forEach((token, i) => {
    const [, d, dots, triplet] = /\/([whqest])(\.{0,2})(\*3)?/.exec(token) ?? [];
    if (!d) return;
    if (measure.xs[i] !== undefined) notes.push({ at, x: measure.xs[i] });
    at += LENGTH[d] * [1, 1.5, 1.75][dots.length] * (triplet ? 2 / 3 : 1);
  });
  return { length: Math.round(at * 96) / 96, notes };
}

/**
 * Chords of one system -> [{ m, at, text, conf, doubt }]. measures: systemsOf(…).measures; chords: left to
 * right with x0; unit: size of a character. Beats come from the places of the notes, those between and after
 * them (dashes, held notes) by interpolation to the barline; note onsets and whole beats are preferred.
 */
export function placeChords(chords, measures, unit) {
  const inside = measures.map(() => []);
  for (const chord of chords) {
    const x = chord.x0 + unit * .35;
    // one that starts just before a barline and runs mostly past it belongs behind it
    const middle = (chord.x0 + chord.x1) / 2;
    let i = measures.findIndex(m => x < m.box.x1 && !(chord.x0 > m.box.x1 - unit * .8 && middle > m.box.x1));
    if (i < 0) i = measures.length - 1;
    // past the last, short note of a measure (a pickup, mostly) a symbol belongs to what follows the barline
    if (i + 1 < measures.length) {
      const { length, notes } = timing(measures[i]), last = notes.at(-1);
      if (last && length - last.at <= 1 && x > last.x + unit * .8) i++;
    }
    inside[i].push({ ...chord, ref: x });
  }
  return inside.flatMap((list, i) => {
    if (!list.length) return [];
    const measure = measures[i], { length, notes } = timing(measure), box = measure.box;
    if (!length) return [];
    // a whole rest or a lone long note is printed in the middle: its beats run from the barline
    const anchors = notes.length > 1 || notes[0] && notes[0].x - box.x0 < (box.x1 - box.x0) * .3 ? [...notes] : [{ at: 0, x: box.x0 + unit }];
    if (anchors[0].at > 0) anchors.unshift({ at: 0, x: box.x0 + unit * .5 });
    anchors.push({ at: length, x: Math.max(box.x1, anchors.at(-1).x + 1) });
    const xAt = at => {
      const k = Math.max(1, anchors.findIndex(a => a.at >= at));
      const a = anchors[k - 1], b = anchors[k];
      return a.x + (b.x - a.x) * (at - a.at) / (b.at - a.at || 1);
    };
    const onsets = new Set(notes.map(n => n.at));
    const places = [...new Set([...onsets, ...Array.from({ length: Math.ceil(length * 2) }, (_, k) => k / 2)])].filter(at => at < length).sort((a, b) => a - b);
    const price = (chord, at, first) => {
      if (first && at === 0 && chord.ref <= xAt(0) + unit) return 0;
      const whole = at % 1 === 0;
      return Math.abs(chord.ref - xAt(at)) / unit + (onsets.has(at) ? (whole ? 0 : .25) : whole ? .35 : 1);
    };
    // best strictly increasing choice of places
    let best = places.map((at, j) => ({ cost: price(list[0], at, true), path: [j] }));
    for (let c = 1; c < list.length; c++) {
      let low = null;
      best = places.map((at, j) => {
        if (j && (!low || best[j - 1].cost < low.cost)) low = best[j - 1];
        return low && Number.isFinite(low.cost) ? { cost: low.cost + price(list[c], at, false), path: [...low.path, j] } : { cost: Infinity, path: [] };
      });
    }
    const { path } = best.reduce((a, b) => b.cost < a.cost ? b : a);
    return path.map((j, c) => ({ m: measure.index, at: places[j], text: list[c].text, conf: list[c].conf, doubt: list[c].doubt }));
  });
}
