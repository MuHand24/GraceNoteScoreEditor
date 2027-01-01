// 簡譜 (numbered notation) engraving: the same systems interface as engrave(), drawn with plain SVG.
// Printed the way src/reader/jianpu.js reads it and src/core/convert.js turns it into a Score, so
// this is their inverse. Units are those of engrave.js; y = 0 is the baseline of the digits.
import { noteBeats, keyAt, expectedBeats, barNumbers } from '../core/score.js';
import { STEPS, keyAlter } from '../core/pitch.js';
import { pitchesOf } from '../core/stack.js';
import { tonicMidi, staffShift } from '../core/convert.js';
import { endingSpans } from './playback.js';
import { el, addText, drawTag, drawBarNumber, tagRowCollides, textWidth, beatUnit, tupletGroups, measureInfo, place, breakLines, justify, findCurves,
  drawEndings, loosen, TEXT_FONT, LATIN_FONT, CHORD_STYLE, BAR_NUM_STYLE, TAG_H } from './engrave.js';

const EPS = 1e-6;
const DIGIT = { size: 31, weight: 400, font: LATIN_FONT };
const LYRIC = { size: 23, weight: 400, font: TEXT_FONT };
const KEY = { size: 19, weight: 700, font: LATIN_FONT };
const TIME = { size: 19, weight: 700, font: LATIN_FONT };
const H = 22;          // height of a digit
const HALF = 9;        // half the width of a digit
const VERSE = 27;      // from one row of lyrics to the next
const WRITTEN = { w: 4, h: 2, q: 1, e: .5, s: .25, t: .125 };
const UNDERLINES = { e: 1, s: 2, t: 3 };

/** How a note value is written: { underlines, dots, dashes }. Tuplets do not change it. */
export function noteValue({ d, dots = 0 }) {
  if (!(d in WRITTEN)) d = 'q';
  const beats = WRITTEN[d] * [1, 1.5, 1.75][dots];
  if (WRITTEN[d] <= 1) return { underlines: UNDERLINES[d] ?? 0, dots, dashes: 0 };
  const whole = Math.floor(beats + EPS), rest = beats - whole;
  return { underlines: 0, dots: rest > .7 ? 2 : rest > .4 ? 1 : 0, dashes: whole - 1 };
}

const validPitch = p => p && STEPS.includes(p.step) && Number.isFinite(p.oct);

/** Scale degree 1-7 of a pitch and its octave counted from the tonic (0 = no dot). */
function degreeOf(p, key, tonic) {
  const base = STEPS.indexOf(key[0]);
  const tonicAlter = key[1] === 'b' ? -1 : key[1] === '#' ? 1 : 0;
  const tonicOct = Math.floor((tonic - tonicAlter) / 12) - 1;
  const digit = (STEPS.indexOf(p.step) - base + 7) % 7 + 1;
  return { digit, octave: p.oct - tonicOct - Math.floor((base + digit - 1) / 7) };
}

/*
 * The octave of "1" for the whole song. convert.js may have moved a song it read by an octave
 * (staffShift), so that is undone first. A song (transposed, usually) that would then carry dots on
 * most of its notes is written an octave apart instead: jianpu only fixes the notes against each other.
 */
function baseShift(degrees, pitches) {
  const shift = [0, 1, -1].find(s => staffShift(pitches.map(p => ({ ...p, oct: p.oct - s }))) === s) ?? 0;
  const dotted = s => degrees.filter(d => d.octave !== s).length / (degrees.length || 1);
  if (dotted(shift) <= .6) return shift;
  const best = [shift - 1, shift + 1].sort((a, b) => dotted(a) - dotted(b))[0];
  return dotted(best) < dotted(shift) / 2 ? best : shift;
}

/**
 * What to print for every note, measure by measure:
 * [[{ digit:'0'..'7'|'X', octave, accidental:null|'n'|'#'|'b'|'##'|'bb', underlines, dots, dashes, repeat }]].
 * Long rests and slashes are not held with dashes: the sign is repeated `repeat` times, a beat each.
 * A stack has the melody in the item itself and `lower`: [{ digit, octave, accidental }], highest first.
 */
export function jianpuNotes(score) {
  let tonic = tonicMidi(score.key), key = score.key, carried = new Map(); // a tie's "F4" -> alter
  const degrees = [], pitches = [], under = [];
  const out = score.measures.map((measure, i) => {
    const now = keyAt(score, i);
    if (now !== key) { key = now; tonic = tonicMidi(key, tonic); }
    const accidentals = new Map(); // "F4" -> alter, for the rest of this measure
    return measure.notes.map(note => {
      const item = { digit: '0', octave: 0, accidental: null, ...noteValue(note), repeat: 1 };
      if (note.slash) item.digit = 'X';
      else if (validPitch(note.p)) {
        const signs = pitchesOf(note).map(p => {
          const { step, oct } = p, alter = p.alter || 0, at = step + oct, own = keyAlter(key, step);
          const current = carried.get(at) === alter ? alter : accidentals.get(at) ?? own;
          let accidental = null;
          if (alter !== current) {
            const by = alter - own;
            accidental = by ? (by > 0 ? '#' : 'b').repeat(Math.min(2, Math.abs(by))) : 'n';
            accidentals.set(at, alter);
          }
          const d = degreeOf(p, key, tonic);
          return { digit: String(d.digit), octave: d.octave, accidental };
        });
        Object.assign(item, signs[0]);
        if (signs.length > 1) under.push(...(item.lower = signs.slice(1)));
        degrees.push(item);
        pitches.push(note.p);
      }
      carried = new Map(note.tie ? pitchesOf(note).filter(validPitch).map(p => [p.step + p.oct, p.alter || 0]) : []);
      if ((item.digit === '0' || item.digit === 'X') && item.dashes) {
        item.repeat += item.dashes;
        item.dashes = 0;
      }
      return item;
    });
  });
  const shift = baseShift(degrees, pitches);
  for (const d of [...degrees, ...under]) d.octave -= shift;
  return out;
}

// A syllable is centred on its digit without its punctuation, which hangs to the right.
function syllable(text) {
  const core = text.replace(/[\s,.;:!?、，。；：！？」』）)…—-]+$/u, '') || text;
  const w = textWidth(core, LYRIC);
  return { text, core: w, w: w + (textWidth(text, LYRIC) - w) * 1.6 };
}

/*
 * The digits of a note with the height of each above the line, highest first: a stack stands on its lowest
 * digit, so that underlines, dashes and dots stay where they are for one note, and the melody is on top.
 */
function stackSigns(item) {
  const signs = [item, ...(item.lower ?? [])].map(({ digit, octave, accidental }) => ({ digit, octave, accidental, up: 0 }));
  for (let k = signs.length - 2; k >= 0; k--) {
    const below = signs[k + 1], dots = Math.max(0, below.octave) + Math.max(0, -signs[k].octave);
    signs[k].up = below.up + H + 5 + (dots && dots * 8 + 3);
  }
  return signs;
}

// Everything about a measure that does not depend on where it lands on the page.
// With `firstKey` the first bar says what `1` is, like a later change of key.
function prepare(score, firstKey) {
  const written = jianpuNotes(score);
  const nums = barNumbers(score);
  return score.measures.map((measure, i) => {
    const info = measureInfo(score, i, nums[i]);
    const want = expectedBeats(score, i) || 4;
    let at = 0;
    const notes = measure.notes.map((note, n) => {
      const item = { note, m: i, n, at, beats: noteBeats(note) || 0, ...written[i][n], d: note.d in WRITTEN ? note.d : 'q' };
      item.rest = item.digit === '0';
      item.signs = stackSigns(item);
      item.value = written[i][n];
      at += item.beats;
      return item;
    });
    const tuplets = tupletGroups(notes.map(it => ({ note: it.note, d: it.d, dots: it.note.dots || 0, it }))).map(g => g.map(o => o.it));

    // A column for every sign: digits, the dashes that hold them and the repeats of long rests.
    const columns = [];
    for (const it of notes) {
      const unit = it.note.tuplet === 3 ? 2 / 3 : 1;
      for (let k = 0; k < it.repeat + it.dashes; k++) {
        columns.push({ at: it.at + k * unit, note: it, kind: k && it.dashes ? 'dash' : 'digit', first: !k, last: k === it.repeat + it.dashes - 1 });
      }
    }
    if (!notes.length) for (let k = 0; k < Math.max(1, Math.round(want)); k++) columns.push({ at: k, kind: 'digit', filler: true });
    for (const chord of [...(measure.chords || [])].filter(c => c.text).sort((a, b) => a.at - b.at)) {
      let col = columns.find(c => Math.abs(c.at - chord.at) < 1e-3 && !c.chord);
      if (!col) {
        col = { at: chord.at };
        const k = columns.findIndex(c => c.at > chord.at + EPS);
        columns.splice(k < 0 ? columns.length : k, 0, col);
      }
      col.chord = chord.text;
      col.chordW = textWidth(chord.text, CHORD_STYLE);
    }

    // Underlines are joined across a beat, like beams; a short first measure counts from the end.
    const beat = beatUnit(info.time);
    const offset = i === 0 && at < want - EPS ? want - at : 0;
    const groups = [];
    let group = null, last = null;
    for (const c of columns) {
      const it = c.note;
      if (!it?.underlines) { if (it) group = last = null; continue; }
      const id = tuplets.find(t => t.includes(it)) ?? Math.floor((it.at + offset + EPS) / beat);
      if (id !== last) groups.push(group = []);
      last = id;
      group.push(c);
    }
    for (const g of groups) g.forEach(c => { c.group = g; });

    const length = Math.max(at, notes.length ? 0 : want, (columns.at(-1)?.at || 0) + .5);
    columns.forEach((c, k) => {
      const next = columns[k + 1], it = c.note;
      const dt = Math.max(.125, (next?.at ?? length) - c.at);
      // a little more room where one beat's underline ends and the next begins
      const apart = c.group && next?.group && next.group !== c.group ? 7 : 0;
      c.nat = 13 + 28 * dt ** .65 + apart;
      c.left = c.kind !== 'digit' || !c.first || !it ? 0 : 11 * Math.max(...it.signs.map(s => (s.accidental ?? '').length));
      c.right = 19 + apart + (c.kind === 'digit' && c.last && it?.dots ? it.dots * 10 : 0);
      c.words = c.kind === 'digit' && c.first ? (it?.note.lyrics || []).map(t => t ? syllable(t) : null) : [];
      c.lyrics = Array.from(c.words, s => s?.w ?? 0);
    });

    const keyMark = info.keyChange || (firstKey && i === 0) ? `1=${info.key}` : null;
    const keyW = keyMark ? textWidth(keyMark, KEY) : 0;
    // place() keeps chords clear of `tagW`, which here covers `1=X` (and at line start, the bar number)
    const lead = measure.start === 'repeat' ? 14 : 2;
    return { ...info, keyMark, keyW, notes, tuplets, columns, lead, tagW: keyMark ? lead + keyW + 10 : 0 };
  });
}

// Room before the first digit: repeat sign and time signature.
const headOf = pm => 7 + (pm.measure.start === 'repeat' ? 16 : 0) + (pm.timeChange ? 28 : 0);
const barNumW = pm => pm.number > 0 ? textWidth(String(pm.number), BAR_NUM_STYLE) : 0;
const keyMarkX = (pm, first) => {
  const nw = first ? barNumW(pm) : 0;
  return nw ? Math.max(pm.lead, nw + 6) : pm.lead;
};
function lineTagW(pm, first) {
  const nw = first ? barNumW(pm) : 0;
  if (pm.keyMark) return keyMarkX(pm, first) + pm.keyW + 10 + (pm.gap || 0);
  return nw ? nw + 5 : 0;
}
const toLine = pms => pms.map((pm, k) => ({ pm, head: headOf(pm), tagW: lineTagW(pm, k === 0) }));

// The highest point of a note's own signs, without curves.
function topOf(it) {
  let top = -H;
  if (it.octave > 0) top = -H - 3 - it.octave * 8;
  if (it.accidental) top = Math.min(top, -H - 6);
  return top - it.signs[0].up;
}

const lowDotY = underlines => underlines ? 5 * underlines + 7 : 9;
const bottomOf = it => {
  const { octave } = it.signs.at(-1);
  return octave < 0 ? lowDotY(it.underlines) + (-octave - 1) * 8 + 3 : it.underlines ? 5 * it.underlines + 1 : 6;
};

// Curves and triplet marks of one line: how high each sits; `tops` is how far up each note is occupied.
function arcsOf(line, curves, order) {
  const notes = line.flatMap(({ pm }) => pm.notes);
  const tops = new Map(notes.map(it => [it, topOf(it)]));
  const triplets = line.flatMap(({ pm }) => pm.tuplets).map(g => {
    const y = Math.min(...g.map(it => tops.get(it))) - 10;
    for (const it of g) tops.set(it, y - 9);
    return { g, y };
  });
  const first = notes.length ? order.get(notes[0].note) : 0, last = first + notes.length - 1;
  const inLine = line.map(({ pm }) => pm.i);
  const arcs = [];
  const span = c => [order.get(c.a.note), order.get(c.b.note)];
  // inner curves first, so that the ones around them go over them
  for (const curve of [...curves].sort((p, q) => (span(p)[1] - span(p)[0]) - (span(q)[1] - span(q)[0]))) {
    const [a, b] = span(curve);
    const hasA = inLine.includes(curve.a.m), hasB = inLine.includes(curve.b.m);
    if (!hasA && !hasB && !(curve.a.m < inLine[0] && curve.b.m > inLine.at(-1))) continue;
    const under = notes.length ? notes.slice(Math.max(a, first) - first, Math.min(b, last) - first + 1) : [];
    let y = Math.min(-H, ...under.map(it => tops.get(it))) - 4;
    for (const o of arcs) if (o.a >= a && o.b <= b && o.y - 13 < y + 3) y = o.y - 7;
    arcs.push({ a, b, y, curve, hasA, hasB });
  }
  return { arcs, triplets, tops };
}

function measureHeights(line, placed, spans, extra, verses, gap) {
  let top = -H - 4, bottom = 8;
  for (const { pm } of line) {
    for (const it of pm.notes) {
      top = Math.min(top, extra.tops.get(it));
      bottom = Math.max(bottom, bottomOf(it));
    }
    if (pm.timeChange) top = Math.min(top, -30);
  }
  for (const a of extra.arcs) top = Math.min(top, a.y - 11);
  const has = f => line.some(({ pm }) => f(pm));
  const barNum = line[0].pm.number > 0 ? line[0].pm.number : null;
  const chordRow = has(pm => pm.keyMark || pm.columns.some(c => c.chord));
  const chordY = top - 6;
  let above = chordRow ? chordY - 17 : barNum ? chordY - 11 : top - 2;
  const markRow = has(pm => pm.measure.marks?.length || spans.some(s => s.from <= pm.i && s.to >= pm.i));
  const tagRow = has(pm => pm.tag);
  const markY = above - 4 - gap;
  let tagY = markY - TAG_H;
  if (markRow) above = markY - 21;
  if (tagRow) {
    if (markRow && tagRowCollides(line, placed, spans)) tagY = markY - 25 - TAG_H;
    above = Math.min(above, tagY - 1);
  }
  const lyricY = bottom + 23;
  const below = verses ? lyricY + (verses - 1) * VERSE + 8 : bottom + 4;
  return { top: -above + 2, below, chordY, markY, tagY, barNum, lyricY };
}

/**
 * Lay a score out in 簡譜 in lines of `width` units: the same systems as engrave(), each
 * {measures, width, height, draw(ctx, x, y)} with draw() returning {measureBoxes, noteBoxes, tagBoxes}.
 * `fit` works as in engrave().
 */
export function engraveJianpu(score, { width, measuresPerLine, fit } = {}) {
  const pms = prepare(score, !!fit);
  if (fit) loosen(pms, fit.gap);
  const lines = (fit ? fit.lines(pms, toLine) : breakLines(pms, width, measuresPerLine, toLine, .45)).map(toLine);
  const spans = endingSpans(score.measures);
  const curves = findCurves(pms);
  const order = new Map(pms.flatMap(pm => pm.notes).map((it, k) => [it.note, k]));
  return lines.map((line, index) => {
    const room = fit ? Math.max(width, place(line, fit.keep).width) : width;
    const placed = justify(line, room, index === lines.length - 1);
    // on screen, a line that is too long is shrunk by itself, but no further than `fit.floor`
    const shrink = Math.max(fit?.floor ?? 0, Math.min(1, width / placed.width));
    const verses = Math.max(0, ...line.flatMap(({ pm }) => pm.notes.map(it => (it.note.lyrics || []).reduce((n, t, v) => t ? v + 1 : n, 0))));
    const extra = arcsOf(line, curves, order);
    const h = measureHeights(line, placed, spans, extra, verses, fit?.gap ?? 0);
    return {
      measures: line.map(({ pm }) => pm.i),
      width: placed.width * shrink,
      height: (h.top + h.below) * shrink,
      draw: (ctx, x, y) => drawLine(ctx, { line, placed, h, spans, extra, x, y, k: shrink }),
    };
  });
}

const ink = { fill: '#000', stroke: 'none' };
const rect = (g, x, y, width, height) => el(g, 'rect', { x, y, width, height, ...ink });
const dot = (g, cx, cy, r = 2.9) => el(g, 'circle', { cx, cy, r, ...ink });
const stroke = (g, d, w) => el(g, 'path', { d, fill: 'none', stroke: '#000', 'stroke-width': w });

// ♯ ♭ ♮ drawn as paths, in a box 9 wide and 17 high with its top left at (x, y).
function accidentalSign(g, kind, x, y) {
  if (kind === '#') {
    stroke(g, `M${x + 2.8} ${y + 1.5} V${y + 17} M${x + 6.6} ${y} V${y + 15.5}`, 1.2);
    stroke(g, `M${x + .2} ${y + 7} L${x + 9.2} ${y + 4.4} M${x + .2} ${y + 12.6} L${x + 9.2} ${y + 10}`, 2.4);
  } else if (kind === 'b') {
    stroke(g, `M${x + 2} ${y} V${y + 16}`, 1.4);
    stroke(g, `M${x + 2} ${y + 9.5} C${x + 5} ${y + 6.5} ${x + 8.6} ${y + 7.5} ${x + 8} ${y + 10.5} C${x + 7.5} ${y + 12.5} ${x + 4.5} ${y + 14} ${x + 2} ${y + 16}`, 1.9);
  } else {
    stroke(g, `M${x + 2} ${y} V${y + 13} M${x + 7.2} ${y + 4} V${y + 17}`, 1.3);
    stroke(g, `M${x + 2} ${y + 6.4} L${x + 7.2} ${y + 5} M${x + 2} ${y + 12.2} L${x + 7.2} ${y + 10.8}`, 2.4);
  }
}

function drawSign(g, c, x, y) {
  const it = c.note;
  if (c.kind === 'dash') { rect(g, x - 8, y - 12.4, 16, 2.6); return; }
  for (const { digit, octave, accidental, up } of it?.signs ?? [{ digit: '0', octave: 0, accidental: null, up: 0 }]) {
    const at = y - up;
    if (digit === 'X') stroke(g, `M${x - 7} ${at - H + 2} L${x + 7} ${at - 1} M${x + 7} ${at - H + 2} L${x - 7} ${at - 1}`, 2.3);
    else addText(g, x, at, digit, DIGIT, { 'text-anchor': 'middle' });
    for (let k = 0; k < octave; k++) dot(g, x, at - H - 6 - k * 8);
    // the underlines are below the lowest digit only
    for (let k = 0; k < -octave; k++) dot(g, x, at + lowDotY(up ? 0 : it.underlines) + k * 8);
    if (c.last && !up) for (let k = 0; k < it.dots; k++) dot(g, x + 16 + k * 9, at - 9);
    if (c.first && accidental) {
      const marks = accidental === 'n' ? ['n'] : [...accidental];
      marks.forEach((s, k) => accidentalSign(g, s, x - HALF - 10 * (marks.length - k), at - H - 5));
    }
  }
}

function drawUnderlines(g, columns, xs, y) {
  const done = new Set();
  for (const c of columns) {
    if (!c.group || done.has(c.group)) continue;
    done.add(c.group);
    for (let level = 1; level <= 3; level++) {
      let from = null, to = null;
      const flush = () => { if (from !== null) rect(g, from, y + 5 * level - 1, to - from, 2.1); from = null; };
      for (const m of c.group) {
        const x = xs[columns.indexOf(m)];
        if (m.note.underlines < level) { flush(); continue; }
        from ??= x - HALF;
        to = x + HALF + (m.last ? m.note.dots * 9 : 0);
      }
      flush();
    }
  }
}

// The barline that closes a measure and the repeat sign that opens one, at x.
function barline(g, x, y, end, start) {
  const top = y - H - 4, h = H + 11;
  const thin = at => rect(g, at - .7, top, 1.4, h), thick = at => rect(g, at, top, 4.5, h);
  const dots = at => { dot(g, at, y - 15, 2.6); dot(g, at, y - 5, 2.6); };
  if (end === 'repeat') { dots(x - 12); thin(x - 6); thick(x - 3); }
  else if (end === 'final') { thin(x - 6); thick(x - 3.5); }
  else if (end === 'double') { thin(x - 4); thin(x); }
  else if (end === 'single' && !start) thin(x);
  if (start) {
    const at = x + (end === 'repeat' || end === 'final' ? 4 : 0);
    thick(at - 1); thin(at + 6.5); dots(at + 12);
  }
}

function drawLine(ctx, { line, placed, h, spans, extra, x, y, k }) {
  const group = ctx.openGroup();
  group.setAttribute('transform', `translate(${x} ${y}) scale(${k})`);
  const base = h.top, height = h.top + h.below;
  const box = (bx, by, w, hh) => ({ x: x + bx * k, y: y + by * k, w: w * k, h: hh * k });
  const measureBoxes = [], noteBoxes = [], tagBoxes = [];
  const drawn = new Map(); // note -> x

  drawBarNumber(group, 0, base + h.chordY, h.barNum);

  line.forEach(({ pm }, j) => {
    const x0 = placed.bars[j], x1 = placed.bars[j + 1], xs = placed.xs[j];
    measureBoxes.push({ m: pm.i, ...box(x0, 0, x1 - x0, height) });

    const ty = base + h.chordY;
    if (pm.tag) {
      const bx = x0, by = base + h.tagY, bw = pm.tagBoxW;
      drawTag(group, bx, by, pm.tag, pm.tagLabel, bw);
      tagBoxes.push({ m: pm.i, ...box(bx, by, bw, TAG_H) });
    }
    if (pm.keyMark) addText(group, x0 + keyMarkX(pm, j === 0), ty, pm.keyMark, KEY);

    if (pm.timeChange) {
      const [num, den] = String(pm.time).split('/');
      // at the start of a line the time signature comes before the repeat sign
      const tx = x0 + (j && pm.measure.start === 'repeat' ? 29 : 13);
      addText(group, tx, base - 13, num, TIME, { 'text-anchor': 'middle' });
      rect(group, tx - 9, base - 10.5, 18, 1.8);
      addText(group, tx, base + 7, den, TIME, { 'text-anchor': 'middle' });
    }

    pm.columns.forEach((c, i) => {
      const cx = xs[i];
      if (c.chord) addText(group, cx - 8, ty, c.chord, CHORD_STYLE);
      if (!c.kind) return;
      drawSign(group, c, cx, base);
      c.words?.forEach((s, v) => { if (s) addText(group, cx - s.core / 2, base + h.lyricY + v * VERSE, s.text, LYRIC); });
      if (c.note && c.first) {
        drawn.set(c.note.note, cx);
        const up = c.note.signs[0].up;
        noteBoxes.push({ m: c.note.m, n: c.note.n, ...box(cx - 14, base - H - 12 - up, 28, H + 30 + up) });
      }
    });
    drawUnderlines(group, pm.columns, xs, base);

    barline(group, x1, base, pm.measure.end ?? 'single', line[j + 1]?.pm.measure.start === 'repeat');
    if (!j && pm.measure.start === 'repeat') barline(group, x0 + (pm.timeChange ? 27 : 2), base, null, true);
    if (pm.measure.marks?.length) addText(group, x1 - 3 - (pm.gap || 0), base + h.markY - 3, pm.measure.marks.join('  '), { size: 18, weight: 700, font: LATIN_FONT }, { 'text-anchor': 'end', 'font-style': 'italic' });
  });

  for (const { g, y: ty } of extra.triplets) {
    const a = drawn.get(g[0].note), b = drawn.get(g.at(-1).note), mid = (a + b) / 2, at = base + ty;
    stroke(group, `M${a - 4} ${at + 5} Q${a} ${at - 2} ${mid - 8} ${at - 3} M${mid + 8} ${at - 3} Q${b} ${at - 2} ${b + 4} ${at + 5}`, 1.5);
    addText(group, mid, at + 2, '3', { size: 15, weight: 700, font: LATIN_FONT }, { 'text-anchor': 'middle' });
  }

  const startX = placed.bars[0] + line[0].head - 7, endX = placed.width - 2;
  for (const { curve, y: cy, hasA, hasB } of extra.arcs) {
    // a curve carried over from the line above needs some length even before the first digit
    // one that only passes over this line has neither end here and runs from edge to edge
    const x1 = hasA ? drawn.get(curve.a.note) + 2 : hasB ? Math.min(startX, drawn.get(curve.b.note) - 30) : startX;
    const x2 = hasB ? drawn.get(curve.b.note) - 2 : endX;
    const at = base + cy, rise = Math.min(10, 5 + (x2 - x1) * .05) * 1.33, lean = Math.min(20, (x2 - x1) * .3);
    el(group, 'path', {
      d: `M${x1} ${at} C${x1 + lean} ${at - rise} ${x2 - lean} ${at - rise} ${x2} ${at} C${x2 - lean} ${at - rise + 2.6} ${x1 + lean} ${at - rise + 2.6} ${x1} ${at} Z`,
      fill: '#000', stroke: '#000', 'stroke-width': .7,
    });
  }

  drawEndings(group, line, placed, spans, base + h.markY);
  ctx.closeGroup();
  return { measureBoxes, noteBoxes, tagBoxes };
}
