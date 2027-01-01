// Shared layout and engraving for the editor view and the printed sheet.
// VexFlow draws the glyphs; horizontal spacing, text, ties and section marks are done here.
// All coordinates are VexFlow units (staff space = 10).
import { noteBeats, keyAt, timeAt, expectedBeats, barNumbers } from '../core/score.js';
import { keyAlter } from '../core/pitch.js';
import { midi } from '../core/pitch.js';
import { heldPitches, pitchesOf } from '../core/stack.js';
import { colorOf, nameOf } from '../core/sections.js';
import { endingSpans } from './playback.js';

export const SVGNS = 'http://www.w3.org/2000/svg';
export const TEXT_FONT = "'Noto Sans TC','Microsoft JhengHei','PingFang TC',sans-serif";
export const LATIN_FONT = 'Arial,Helvetica,sans-serif';
const LYRIC = { size: 19, weight: 400, font: TEXT_FONT };
const CHORD = { size: 21, weight: 700, font: LATIN_FONT };
const TAG = { size: 14, weight: 700, font: LATIN_FONT };
const BAR_NUM = { size: 12, weight: 400, font: LATIN_FONT };
const MARK = { size: 18, weight: 700, font: LATIN_FONT };
const STEPS = 'CDEFGAB';
const DUR = { w: 'w', h: 'h', q: 'q', e: '8', s: '16', t: '32' };
const WRITTEN = { w: 4, h: 2, q: 1, e: .5, s: .25, t: .125 };
const ACC = { '-2': 'bb', '-1': 'b', 0: 'n', 1: '#', 2: '##' };
const EPS = 1e-6;
export const TAG_H = 18, TAG_PAD = 6;
export const CHORD_STYLE = CHORD, TAG_STYLE = TAG, BAR_NUM_STYLE = BAR_NUM;

let measurer;
export function textWidth(text, { size, weight = 400, font = TEXT_FONT }) {
  if (typeof document === 'undefined') return [...text].reduce((w, c) => w + (c > '\u2e7f' ? 1 : .55) * size, 0);
  measurer ||= document.createElement('canvas').getContext('2d');
  measurer.font = `${weight} ${size}px ${font}`;
  return measurer.measureText(text).width;
}

export function el(parent, name, attrs = {}, text) {
  const e = parent.ownerDocument.createElementNS(SVGNS, name);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
  if (text != null) e.textContent = text;
  parent.appendChild(e);
  return e;
}

export function addText(parent, x, y, text, { size, weight = 400, font = TEXT_FONT }, extra = {}) {
  return el(parent, 'text', { x, y, 'font-family': font, 'font-size': size, 'font-weight': weight, 'font-style': 'normal', fill: '#000', stroke: 'none', ...extra }, text);
}

// A marker stroke: slightly slanted ends and uneven edges, never a box.
export function swipe(parent, x, y, w, h, color) {
  const s = Math.min(h * .18, 4);
  return el(parent, 'path', {
    d: `M${x + s} ${y + h * .08} Q${x + w * .5} ${y - h * .06} ${x + w + s * .6} ${y} L${x + w - s * .6} ${y + h * .94} Q${x + w * .5} ${y + h * 1.06} ${x - s * .6} ${y + h} Z`,
    fill: color, stroke: 'none',
  });
}

// Framed section name on the music: rounded rectangle in the section's colour (white if unknown), thin black outline.
export function drawTag(parent, x, y, tag, label, w) {
  el(parent, 'rect', {
    x, y, width: w, height: TAG_H, rx: 3,
    fill: colorOf(tag) ?? '#fff', stroke: '#000', 'stroke-width': .9,
  });
  addText(parent, x + TAG_PAD, y + 13.5, label, TAG);
}

// Small grey-black bar number at the start of a line; 0 (pickup) is omitted.
export function drawBarNumber(parent, x, y, number) {
  if (!(number > 0)) return;
  addText(parent, x, y, String(number), BAR_NUM, { fill: '#444' });
}

// True when any section name on this line overlaps an ending bracket or mark horizontally.
export function tagRowCollides(line, placed, spans) {
  const tags = [];
  line.forEach(({ pm }, j) => {
    if (pm.tag) tags.push([placed.bars[j], placed.bars[j] + pm.tagBoxW]);
  });
  if (!tags.length) return false;
  const busy = [];
  for (const s of spans) {
    const inside = line.map(({ pm }, j) => ({ i: pm.i, j })).filter(o => o.i >= s.from && o.i <= s.to);
    if (inside.length) busy.push([placed.bars[inside[0].j] + 3, placed.bars[inside.at(-1).j + 1] - 4]);
  }
  line.forEach(({ pm }, j) => {
    if (!pm.measure.marks?.length) return;
    const right = placed.bars[j + 1] - 3 - (pm.gap || 0);
    const w = textWidth(pm.measure.marks.join('  '), MARK) + 4;
    busy.push([right - w, right]);
  });
  return tags.some(([a0, a1]) => busy.some(([b0, b1]) => a0 < b1 + 6 && b0 < a1 + 6));
}

const diatonic = p => p.oct * 7 + STEPS.indexOf(p.step);
const headY = d => (38 - d) * 5; // relative to the top staff line (F5)
const validPitch = p => p && STEPS.includes(p.step) && Number.isFinite(p.oct);

/** Columns the accidentals of a stack need: signs less than a sixth apart cannot stand under each other. */
function signColumns(heads) {
  const columns = [];
  for (const { dia, acc } of heads) {
    if (!acc) continue;
    const free = columns.find(c => c.at(-1) - dia >= 6);
    if (free) free.push(dia); else columns.push([dia]);
  }
  return columns.length;
}

/** Heads a step apart: one of them stands on the other side of the stem. */
const hasSecond = heads => heads.some((h, k) => k && heads[k - 1].dia - h.dia < 2);

export function beatUnit(time) {
  const [n, d] = String(time).split('/').map(Number);
  return d === 8 && n % 3 === 0 ? 1.5 : 1;
}

// Triplet groups of a measure's items ({note, d, dots}).
export function tupletGroups(notes) {
  const tuplets = [];
  let tup = [], sum = 0;
  for (const it of notes) {
    if (it.note.tuplet !== 3) { if (tup.length) tuplets.push(tup); tup = []; sum = 0; continue; }
    tup.push(it);
    sum += WRITTEN[it.d] * (2 - 1 / 2 ** it.dots);
    if ([.375, .75, 1.5, 3, 6].some(v => Math.abs(sum - v) < EPS)) { tuplets.push(tup); tup = []; sum = 0; }
  }
  if (tup.length) tuplets.push(tup);
  return tuplets;
}

// What a measure carries whatever the notation.
export function measureInfo(score, i, number = null) {
  const measure = score.measures[i], key = keyAt(score, i), time = timeAt(score, i);
  const prevKey = i ? keyAt(score, i - 1) : key;
  const tag = measure.section || null;
  const tagLabel = tag ? nameOf(tag) : null;
  return {
    i, measure, key, time, number,
    tag, tagLabel,
    tagBoxW: tagLabel ? textWidth(tagLabel, TAG) + TAG_PAD * 2 : 0,
    tagW: 0,
    keyChange: prevKey !== key ? prevKey : null,
    timeChange: i === 0 || timeAt(score, i - 1) !== time,
  };
}

// Everything about a measure that does not depend on where it lands on the page.
function prepare(score) {
  const ms = score.measures;
  const nums = barNumbers(score);
  const prepared = [];
  let held = new Map(); // what a tie carries into the next note: "F4" -> alter
  ms.forEach((measure, i) => {
    const key = keyAt(score, i), time = timeAt(score, i);
    const want = expectedBeats(score, i) || 4;
    const accState = new Map();
    let at = 0;
    const notes = measure.notes.map((note, n) => {
      const rest = !note.slash && !validPitch(note.p);
      const item = { note, m: i, n, at, beats: noteBeats(note) || 0, rest, acc: null, dots: note.dots || 0, d: DUR[note.d] ? note.d : 'q' };
      at += item.beats;
      if (!rest && !note.slash) {
        const tied = new Map();
        item.heads = pitchesOf(note).map(p => {
          const id = p.step + p.oct, alter = p.alter || 0;
          const current = accState.has(id) ? accState.get(id) : keyAlter(key, p.step);
          const carried = held.get(id) === alter;
          if (!carried) accState.set(id, alter);
          if (note.tie) tied.set(id, alter);
          return { p, dia: diatonic(p), acc: !carried && alter !== current ? ACC[alter] ?? null : null };
        });
        item.acc = item.heads[0].acc;
        item.dia = item.heads[0].dia;
        item.low = item.heads.at(-1).dia;
        held = tied;
      } else { item.dia = item.low = 34; held = new Map(); }
      // by the head furthest from the middle line
      item.up = !note.slash && !rest && item.dia + item.low < 68;
      return item;
    });

    // Beams by beat; a short first measure counts its beats from the end.
    const unit = beatUnit(time);
    const offset = i === 0 && at < want - EPS ? want - at : 0;
    const beams = [];
    let group = [], beat = null;
    const flush = () => { if (group.length > 1) beams.push(group); group = []; };
    for (const it of notes) {
      const b = Math.floor((it.at + offset + EPS) / unit);
      const fits = it.at + offset + it.beats <= (b + 1) * unit + EPS;
      if (!['e', 's', 't'].includes(it.d) || it.rest || !fits) { flush(); continue; }
      if (b !== beat) flush();
      beat = b;
      group.push(it);
    }
    flush();
    for (const g of beams) {
      const far = g.flatMap(it => it.dia === it.low ? [it.dia] : [it.dia, it.low]).reduce((a, dia) => Math.abs(dia - 34) > Math.abs(a) ? dia - 34 : a, 0);
      const up = !g[0].note.slash && far < 0;
      g.forEach(it => { it.up = up; it.beamed = true; });
    }

    const tuplets = tupletGroups(notes);

    // Columns: every note onset, plus chord positions where no note starts.
    const chords = [...(measure.chords || [])].filter(c => c.text).sort((a, b) => a.at - b.at);
    const columns = notes.map(it => ({ at: it.at, note: it }));
    if (!notes.length) columns.push({ at: 0 });
    for (const chord of chords) {
      let col = columns.find(c => Math.abs(c.at - chord.at) < 1e-3 && !c.chord);
      if (!col) {
        col = { at: chord.at };
        const k = columns.findIndex(c => c.at > chord.at + EPS);
        columns.splice(k < 0 ? columns.length : k, 0, col);
      }
      col.chord = chord.text;
      col.chordW = textWidth(chord.text, CHORD);
    }
    const length = Math.max(at, notes.length ? 0 : want, (columns.at(-1)?.at || 0) + .5);
    columns.forEach((c, k) => {
      const dt = Math.max(.125, (columns[k + 1]?.at ?? length) - c.at);
      c.nat = 14 + 30 * dt ** .6;
      const it = c.note;
      c.left = it?.acc ? (it.acc.length > 1 ? 22 : 14) : 0;
      c.right = !it ? 6 : (it.d === 'w' ? 18 : 13) + it.dots * 8 + (it.up && !it.beamed && ['e', 's', 't'].includes(it.d) ? 10 : 0);
      if (it?.heads?.length > 1) {
        const signs = it.heads.filter(h => h.acc), second = hasSecond(it.heads);
        c.left = (signs.length ? signColumns(it.heads) * 11 + 3 + (signs.some(h => h.acc.length > 1) ? 8 : 0) : 0) + (second && !it.up ? 12 : 0);
        c.right += second && it.up ? 11 : 0;
      }
      c.lyrics = (it?.note.lyrics || []).map(t => t ? textWidth(t, LYRIC) : 0);
    });

    prepared.push({ ...measureInfo(score, i, nums[i]), notes, beams, tuplets, columns });
  });
  return prepared;
}

function makeStave(VF, pm, x, y, width, first) {
  const stave = new VF.Stave(x, y, width);
  stave.setY(y - (stave.getYForLine(0) - y)); // y is the top staff line
  const T = VF.Barline.type;
  stave.setBegBarType(pm.measure.start === 'repeat' ? T.REPEAT_BEGIN : T.NONE);
  stave.setEndBarType({ repeat: T.REPEAT_END, double: T.DOUBLE, final: T.END }[pm.measure.end] ?? T.SINGLE);
  if (first) stave.addClef('treble');
  if (pm.keyChange) stave.addKeySignature(pm.key, pm.keyChange);
  else if (first) stave.addKeySignature(pm.key);
  if (pm.timeChange) stave.addTimeSignature(pm.time);
  return stave;
}

function headWidth(VF, pm, first) {
  return makeStave(VF, pm, 0, 0, 1000, first).getNoteStartX();
}

// Positions for one line with stretch factor f. Lyrics and chords push columns apart as needed.
export function place(line, f) {
  // `gap` and `minW` are only set by loosen().
  let x = 0;
  const bars = [0], xs = [];
  const lastLyric = [];
  let lastChord = null, lastTag = null;
  line.forEach((item, j) => {
    const { pm, head } = item;
    const cols = pm.columns, pos = [];
    // 簡譜's `1=X` mark (and line-start bar number) sits on the chord row, so chords start after it.
    const tagW = item.tagW ?? pm.tagW;
    if (tagW) lastChord = Math.max(lastChord ?? 0, x + tagW);
    if (pm.tag) lastTag = x + (pm.tagBoxW || 0);
    let prevX = null, prev = null;
    for (const c of cols) {
      let cx;
      if (!prev) {
        const widest = Math.max(0, ...c.lyrics);
        cx = x + head + 10 + c.left + Math.max(0, widest / 2 - 16);
      } else cx = prevX + Math.max(prev.nat * f, prev.right + c.left + 4);
      c.lyrics.forEach((w, v) => { if (w && lastLyric[v]) cx = Math.max(cx, lastLyric[v].x + (lastLyric[v].w + w) / 2 + 5); });
      if (c.chord && lastChord != null) cx = Math.max(cx, lastChord + 9);
      pos.push(cx);
      c.lyrics.forEach((w, v) => { if (w) lastLyric[v] = { x: cx, w }; });
      if (c.chord) lastChord = cx + c.chordW;
      prevX = cx;
      prev = c;
    }
    let end = prevX + Math.max(prev.nat * f, prev.right + 8);
    if (pm.measure.end === 'repeat') end += 12;
    end = Math.max(end, x + head + 70, x + (pm.minW || 0));
    // A one-bar section must widen enough for its framed name to fit before the next section name.
    const nextItem = line[j + 1], next = nextItem?.pm;
    if (next?.tag && lastTag != null) end = Math.max(end, lastTag + 6);
    // A long chord may not run under `1=X` that opens the next bar.
    const nextTagW = nextItem ? (nextItem.tagW ?? next.tagW) : 0;
    if (nextTagW && lastChord != null) end = Math.max(end, lastChord + (next.gap || 0));
    x = end;
    bars.push(x);
    xs.push(pos);
  });
  // A chord, syllable or section name at the very end must stay inside the line.
  const over = Math.max(lastChord ?? 0, lastTag ?? 0, ...lastLyric.map(l => l ? l.x + 6 + l.w / 2 : 0));
  if (over > x) bars[bars.length - 1] = x = over;
  return { bars, xs, width: x };
}

/*
 * The room a `fit` asks for, for reading on screen (printed pages have none of it): `gap` units of air
 * around `1=X` marks, and bars at least as wide as the marks (D.C. ...) that end them.
 */
export function loosen(pms, gap = 0) {
  for (const pm of pms) {
    pm.gap = gap;
    if (pm.tagW) pm.tagW += gap;
    if (pm.measure.marks?.length) pm.minW = Math.max(pm.minW || 0, textWidth(pm.measure.marks.join('  '), MARK) + 12);
  }
}

const toLine = (VF, pms) => pms.map((pm, k) => ({ pm, head: headWidth(VF, pm, k === 0) }));

// `lineOf(measures)` gives the line items ({pm, head}); `keep` is how tight a printed line may be squeezed.
export function breakLines(pms, width, perLine, lineOf, keep = .4) {
  const fits = (list, f) => place(lineOf(list), f).width <= width;
  const segments = [];
  for (const pm of pms) {
    if (!segments.length || (pm.measure.newSystem && !perLine)) segments.push([]);
    segments.at(-1).push(pm);
  }
  const lines = [];
  for (const seg of segments) {
    if (!perLine && seg.length <= 6 && fits(seg, keep)) { lines.push(seg); continue; }
    const greedy = cap => {
      const out = [];
      let cur = [];
      for (const pm of seg) {
        const next = [...cur, pm];
        const full = cur.length && (perLine
          ? next.length > perLine
          : next.length > cap || !fits(next, next.length <= 3 ? .55 : .85));
        if (full) { out.push(cur); cur = [pm]; } else cur = next;
      }
      if (cur.length) out.push(cur);
      return out;
    };
    let own = greedy(5);
    // Spread the measures evenly if that needs no extra line (4+3 rather than 5+2).
    if (!perLine && own.length > 1) {
      const even = greedy(Math.ceil(seg.length / own.length));
      if (even.length === own.length) own = even;
    }
    // No lonely last measure.
    const n = own.length;
    if (!perLine && n > 1 && own[n - 1].length === 1 && own[n - 2].length > 2) {
      const moved = [own[n - 2].at(-1), ...own[n - 1]];
      if (fits(moved, .4)) { own[n - 2] = own[n - 2].slice(0, -1); own[n - 1] = moved; }
    }
    lines.push(...own);
  }
  return lines;
}

export function justify(line, width, isLast) {
  const natural = place(line, 1).width;
  if (natural < width * (isLast ? .72 : .4)) {
    const p = place(line, isLast ? 1 : 1.5);
    return p.width <= width ? p : place(line, 1);
  }
  let lo = 0, hi = 8;
  for (let k = 0; k < 30; k++) {
    const mid = (lo + hi) / 2;
    if (place(line, mid).width > width) hi = mid; else lo = mid;
  }
  const p = place(line, lo);
  // Leftover pixels go to the last barline so every full line ends at the same place.
  if (p.width < width) { p.bars[p.bars.length - 1] = width; p.width = width; }
  return p;
}

// Vertical room above and below the staff for one line.
function measureHeights(line, placed, spans, curved, verses, gap) {
  let top = 0, bottom = 40;
  for (const { pm } of line) {
    for (const it of pm.notes) {
      const y = it.rest || it.note.slash ? 20 : headY(it.dia), yLow = it.rest || it.note.slash ? 20 : headY(it.low);
      const stem = it.rest || it.d === 'w' ? 8 : 38;
      top = Math.min(top, it.up ? y - stem : y - 7);
      bottom = Math.max(bottom, it.up || it.rest ? yLow + 7 : yLow + stem);
      if (curved.has(`${it.m},${it.n}`)) top = Math.min(top, y - 24); // a tie or slur arching above
    }
    if (pm.tuplets.length) top = Math.min(top, -22, ...pm.tuplets.flat().map(it => (it.up ? headY(it.dia) - 56 : headY(it.dia) - 24)));
  }
  const has = f => line.some(({ pm }) => f(pm));
  const barNum = line[0].pm.number > 0 ? line[0].pm.number : null;
  const barNumY = -22;
  const chordY = Math.min(-19, top - 7) - gap;
  let above = has(pm => pm.columns.some(c => c.chord)) ? chordY - 17 : top - 4;
  above = Math.min(above, barNum ? barNumY - 11 : -20);
  const markRow = has(pm => pm.measure.marks?.length || spans.some(s => s.from <= pm.i && s.to >= pm.i));
  const tagRow = has(pm => pm.tag);
  const markY = above - 4 - gap;
  let tagY = markY - TAG_H;
  if (markRow) above = markY - 20;
  if (tagRow) {
    if (markRow && tagRowCollides(line, placed, spans)) tagY = markY - 25 - TAG_H;
    above = Math.min(above, tagY - 1);
  }
  const lyricY = bottom + 20;
  const below = verses ? lyricY + (verses - 1) * 22 + 7 : bottom + 6;
  return { top: -above + 2, below, chordY, markY, tagY, barNum, barNumY, lyricY };
}

/**
 * Lay a score out in lines of `width` units. Each system has {measures, width, height, draw(ctx, x, y, opts)}.
 * draw() returns {measureBoxes, noteBoxes, tagBoxes} in the coordinates of ctx.
 * `fit` ({gap, keep, floor, lines(measures, lineOf)}) is for reading on screen: it chooses the lines, and a
 * line that cannot be set within `width` without crowding (stretch `keep`) is shrunk alone, down to `floor`
 * times the size, and past that comes out wider.
 */
export function engrave(score, { width, measuresPerLine, fit } = {}) {
  const VF = globalThis.Vex.Flow;
  const pms = prepare(score);
  if (fit) loosen(pms, fit.gap);
  const lineOf = list => toLine(VF, list);
  const lines = (fit ? fit.lines(pms, lineOf) : breakLines(pms, width, measuresPerLine, lineOf)).map(lineOf);
  const spans = endingSpans(score.measures);
  const curves = findCurves(pms);
  // Curves go opposite the stem of their first note: these ends arch upwards.
  const curved = new Set(curves.filter(c => !c.a.up).flatMap(c => [`${c.a.m},${c.a.n}`, `${c.b.m},${c.b.n}`]));
  return lines.map((line, index) => {
    const room = fit ? Math.max(width, place(line, fit.keep).width) : width;
    const placed = justify(line, room, index === lines.length - 1);
    // on screen, a line that is too long is shrunk by itself, but no further than `fit.floor`
    const shrink = Math.max(fit?.floor ?? 0, Math.min(1, width / placed.width));
    const verses = Math.max(0, ...line.flatMap(({ pm }) => pm.notes.map(it => (it.note.lyrics || []).reduce((n, t, v) => t ? v + 1 : n, 0))));
    const h = measureHeights(line, placed, spans, curved, verses, fit?.gap ?? 0);
    return {
      measures: line.map(({ pm }) => pm.i),
      width: placed.width * shrink,
      height: (h.top + h.below) * shrink,
      draw: (ctx, x, y, opts = {}) => drawLine(VF, ctx, { line, placed, h, spans, curves, x, y, k: shrink, opts }),
    };
  });
}

// Ties and slurs as pairs of note ids [m, n].
export function findCurves(pms) {
  const all = pms.flatMap(pm => pm.notes);
  const curves = [];
  let slur = null;
  all.forEach((it, k) => {
    if (it.note.slurEnd && slur) { curves.push({ a: slur, b: it, tie: false }); slur = null; }
    if (it.note.slurStart) slur = it;
    if (it.note.tie && !it.rest && all[k + 1] && !all[k + 1].rest) curves.push({ a: it, b: all[k + 1], tie: true });
  });
  return curves;
}

function drawLine(VF, ctx, { line, placed, h, spans, curves, x, y, k, opts }) {
  const group = ctx.openGroup();
  group.setAttribute('transform', `translate(${x} ${y}) scale(${k})`);
  const staffY = h.top, height = h.top + h.below;
  const box = (bx, by, w, hh) => ({ x: x + bx * k, y: y + by * k, w: w * k, h: hh * k });
  const measureBoxes = [], noteBoxes = [], tagBoxes = [];
  const drawn = new Map(); // "m,n" -> {x, y, up, w}

  line.forEach(({ pm }, j) => {
    const x0 = placed.bars[j], x1 = placed.bars[j + 1];
    measureBoxes.push({ m: pm.i, ...box(x0, 0, x1 - x0, height) });
    if (opts.issues?.has(pm.i)) el(group, 'rect', { x: x0 + 1, y: staffY - 14, width: x1 - x0 - 2, height: 68, fill: '#cfe9e7', stroke: 'none' });
  });

  drawBarNumber(group, 0, staffY + h.barNumY, h.barNum);

  // Framed section names: only where a section starts, in a row above the chords.
  line.forEach(({ pm }, j) => {
    if (!pm.tag) return;
    const bx = placed.bars[j], by = staffY + h.tagY, bw = pm.tagBoxW;
    drawTag(group, bx, by, pm.tag, pm.tagLabel, bw);
    tagBoxes.push({ m: pm.i, ...box(bx, by, bw, TAG_H) });
  });

  line.forEach(({ pm }, j) => {
    const x0 = placed.bars[j], x1 = placed.bars[j + 1];
    const stave = makeStave(VF, pm, x0, staffY, x1 - x0, j === 0);
    stave.setContext(ctx).draw();
    const xs = placed.xs[j];

    const made = new Map();
    for (const it of pm.notes) made.set(it, makeNote(VF, it));
    const beams = pm.beams.map(g => new VF.Beam(g.map(it => made.get(it))));
    const tuplets = pm.tuplets.map(g => new VF.Tuplet(g.map(it => made.get(it)), {
      num_notes: 3, notes_occupied: 2, ratioed: false, location: 1, bracketed: !g.every(it => it.beamed),
    }));

    pm.columns.forEach((col, c) => {
      const cx = xs[c], it = col.note;
      if (col.chord) addText(group, cx - 1, staffY + h.chordY, col.chord, CHORD);
      if (!it) return;
      const note = made.get(it);
      const centred = it.rest && it.d === 'w' && pm.notes.length === 1;
      const hx = centred ? (Math.max(stave.getNoteStartX(), x0) + x1) / 2 - 8 : cx;
      position(VF, note, stave, hx);
      note.setContext(ctx);
      const w = it.d === 'w' ? 17 : 12;
      drawn.set(`${it.m},${it.n}`, { x: hx, y: it.note.slash || it.rest ? staffY + 20 : staffY + headY(it.dia), yLow: staffY + headY(it.low), up: it.up, w, line: true });
      (it.note.lyrics || []).forEach((t, v) => { if (t) addText(group, hx + w / 2, staffY + h.lyricY + v * 22, t, LYRIC, { 'text-anchor': 'middle' }); });
      const nx = hx - col.left - 4;
      const nw = Math.max(22, (xs[c + 1] ?? x1) - cx - 2);
      const noteBox = { m: it.m, n: it.n, ...box(nx, staffY - 16, Math.min(nw, 60) + col.left, Math.max(72, h.below - staffY + 12)) };
      // where each head of a stack is, highest first
      if (it.heads?.length > 1) {
        const aside = note.note_heads?.map(o => o.isDisplaced()).reverse() ?? [];
        noteBox.heads = it.heads.map(({ dia }, k) => box(hx + (aside[k] ? (it.up ? w - 1 : 1 - w) : 0), staffY + headY(dia) - 5, w, 10));
      }
      noteBoxes.push(noteBox);
    });

    if (!pm.notes.length) {
      const rest = makeNote(VF, { note: {}, rest: true, d: 'w', dots: 0, acc: null });
      position(VF, rest, stave, (stave.getNoteStartX() + x1) / 2 - 8);
      rest.setContext(ctx).draw();
    }
    for (const note of made.values()) note.draw();
    for (const beam of beams) beam.setContext(ctx).draw();
    for (const tuplet of tuplets) tuplet.setContext(ctx).draw();

    // Marks (Fine, D.C. ...) end at the right barline.
    if (pm.measure.marks?.length) addText(group, x1 - 3 - (pm.gap || 0), staffY + h.markY - 3, pm.measure.marks.join('  '), MARK, { 'text-anchor': 'end', 'font-style': 'italic' });
  });

  drawEndings(group, line, placed, spans, staffY + h.markY);
  drawCurves(group, line, placed, curves, drawn);
  ctx.closeGroup();
  return { measureBoxes, noteBoxes, tagBoxes };
}

function makeNote(VF, it) {
  const slash = it.note.slash;
  const type = it.rest ? 'r' : slash ? 's' : '';
  const heads = it.rest || slash ? [] : [...it.heads].reverse(); // VexFlow counts from the lowest
  const keys = it.rest ? [it.d === 'w' ? 'd/5' : 'b/4'] : slash ? ['b/4'] : heads.map(({ p }) => `${p.step.toLowerCase()}/${p.oct}`);
  const note = new VF.StaveNote({ clef: 'treble', keys, duration: DUR[it.d] + type, dots: it.dots, stem_direction: it.up ? 1 : -1 });
  heads.forEach(({ acc }, k) => { if (acc) note.addModifier(new VF.Accidental(acc), k); });
  for (let d = 0; d < it.dots; d++) VF.Dot.buildAndAttach([note], { all: true });
  return note;
}

// Put the left edge of the notehead at x.
function position(VF, note, stave, x) {
  const tick = new VF.TickContext();
  tick.addTickable(note);
  const mods = new VF.ModifierContext();
  note.addToModifierContext(mods);
  mods.preFormat();
  tick.preFormat();
  note.setStave(stave);
  tick.setX(0);
  tick.setX(x - note.getAbsoluteX());
}

export function drawEndings(group, line, placed, spans, y) {
  for (const s of spans) {
    const inside = line.map(({ pm }, j) => ({ i: pm.i, j })).filter(o => o.i >= s.from && o.i <= s.to);
    if (!inside.length) continue;
    const a = inside[0], b = inside.at(-1);
    const xa = placed.bars[a.j] + 3, xb = placed.bars[b.j + 1] - 4;
    const starts = a.i === s.from;
    const closes = b.i === s.to && line[b.j].pm.measure.end === 'repeat';
    el(group, 'path', {
      d: `${starts ? `M${xa} ${y + 2} L${xa} ${y - 19}` : `M${xa} ${y - 19}`} L${xb} ${y - 19}${closes ? ` L${xb} ${y + 2}` : ''}`,
      fill: 'none', stroke: '#000', 'stroke-width': 1.4,
    });
    if (starts) addText(group, xa + 6, y - 2, `${s.n}.`, { size: 17, weight: 700, font: LATIN_FONT });
  }
}

const staffTop = (at, item) => at.y - headY(item.dia);

function drawCurves(group, line, placed, curves, drawn) {
  const inLine = new Set(line.map(({ pm }) => pm.i));
  const startX = placed.bars[0] + line[0].head;
  const endX = placed.width - 2;
  for (const { a, b, tie } of curves) {
    const hasA = inLine.has(a.m), hasB = inLine.has(b.m);
    const spansLine = !hasA && !hasB && a.m < line[0].pm.i && b.m > line.at(-1).pm.i;
    if (!hasA && !hasB && !spansLine) continue;
    const pa = drawn.get(`${a.m},${a.n}`), pb = drawn.get(`${b.m},${b.n}`);
    const ref = pa || pb;
    if (!ref) continue;
    const dir = (pa ? a.up : b.up) ? 1 : -1; // opposite the stem
    const xa = pa ? pa.x + pa.w * (tie ? .8 : .5) : startX;
    const xb = pb ? pb.x + pb.w * (tie ? .2 : .5) : endX;
    // `inner`: between other heads, flat and close to its own, from the side of one head to the side of the other
    const arc = (dir, ya, yb, inner) => {
      const [x1, x2] = inner ? [xa + (pa ? pa.w * .25 : 0), xb - (pb ? pb.w * .25 : 0)] : [xa, xb];
      const c1 = x1 + (x2 - x1) * .25, c2 = x1 + (x2 - x1) * .75, off = dir * (inner ? 2 : 8);
      const y1 = ya + off, y2 = yb + off, bulge = dir * (inner ? 5 : Math.min(16, 7 + (x2 - x1) * .04));
      el(group, 'path', {
        d: `M${x1} ${y1} C${c1} ${y1 + bulge} ${c2} ${y2 + bulge} ${x2} ${y2} C${c2} ${y2 + bulge + dir * 3} ${c1} ${y1 + bulge + dir * 3} ${x1} ${y1} Z`,
        fill: '#000', stroke: '#000', 'stroke-width': .5,
      });
    };
    const stacked = a.heads?.length > 1 || b.heads?.length > 1;
    if (!tie || !stacked) {
      // a slur under a stack starts at its lowest head
      const side = o => dir > 0 ? o.yLow : o.y;
      arc(dir, side(pa || pb), side(pb || pa));
      continue;
    }
    // one tie for each pitch both have: the upper half arches up, the lower half down
    const top = staffTop(ref, pa ? a : b), common = heldPitches(a.note, b.note);
    const heads = (a.heads.length > 1 ? a : b).heads;
    for (const { p, dia } of heads) {
      if (!common.has(midi(p))) continue;
      const k = heads.findIndex(o => o.p === p), middle = (heads.length - 1) / 2;
      const other = b.heads.find(o => midi(o.p) === midi(p)) ?? { dia };
      const ya = top + headY(a.heads.find(o => midi(o.p) === midi(p))?.dia ?? dia), yb = top + headY(other.dia);
      arc(k < middle ? -1 : k > middle ? 1 : dir, pa ? ya : yb, pb ? yb : ya, k > 0 && k < heads.length - 1);
    }
  }
}
