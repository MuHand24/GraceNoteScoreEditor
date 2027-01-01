// Reads printed jianpu (numbered notation) lead sheets without AI. Runs in the browser and in Node.
// readJianpu({ width, height, data: gray }) -> { notation, key, time, measures: [...] }
//
// Method: find the note digits by shape, group them into rows that barlines cross, then read what
// surrounds each digit (underlines, dots, dashes, accidentals, arcs). All sizes are relative to dh,
// the height of a note digit on the page.
import { resizeToWidth, binarize, components, readSharper } from './image.js';
import { glyphGrid, matcher, unit } from './jianpu-glyphs.js';
import { DIGITS, LETTERS } from './jianpu-templates.js';
import { APP_LETTERS } from './jianpu-app-letters.js';

const WIDTH = 1786, LINE_LEVEL = 175;
const classifyDigit = matcher(DIGITS), classifyLetter = matcher(Object.fromEntries(Object.keys({ ...LETTERS, ...APP_LETTERS })
  .map(k => [k, [...LETTERS[k] ?? [], ...APP_LETTERS[k] ?? []]])));

const median = a => { const s = [...a].sort((x, y) => x - y); return s.length ? s[s.length >> 1] : 0; };
const boxW = c => c.x1 - c.x0, boxH = c => c.y1 - c.y0;
const midX = c => (c.x0 + c.x1) / 2, midY = c => (c.y0 + c.y1) / 2;

/** Digit-like components get .digit and .score. */
function classifyAll(comps, W) {
  for (const c of comps) {
    const w = boxW(c), h = boxH(c);
    if (h < 14 || h > 70 || w > 1.15 * h || w < .15 * h || c.area < .12 * w * h) continue;
    const r = classifyDigit(glyphGrid(c, W));
    c.digit = r.label === '6' && !enclosesHole(c, W) ? '5' : r.label; // a 6 has a closed loop, a 5 none
    // a 6 is told by its loop in the lower half, whatever the face: a thin narrow one matches the shapes
    // poorly, and is still read (as doubtful, below .8)
    c.score = r.label === '6' && r.score > .6 && enclosesHole(c, W, .5) ? Math.max(r.score, .73) : r.score;
  }
}

/**
 * Which digits the user should look at (n.doubt). The shapes the reader knows come from other typefaces, so
 * the page is its own judge too: a digit that matches them only fairly is sure when it looks like the other
 * digits of the page read as the same number, and unlike those read as anything else.
 */
function markDoubts(notes, W) {
  const grids = notes.map(n => glyphGrid(n.c, W)), sums = new Map();
  notes.forEach((n, i) => {
    const s = sums.get(n.digit) ?? sums.set(n.digit, { grid: new Float64Array(grids[i].length), count: 0 }).get(n.digit);
    grids[i].forEach((v, k) => { s.grid[k] += v; });
    s.count++;
  });
  const like = (a, b) => { const p = unit(a), q = unit(b); return p.reduce((sum, v, k) => sum + v * q[k], 0); };
  notes.forEach((n, i) => {
    const own = sums.get(n.digit), fellows = own.count > 3; // fewer are no measure of the page
    const likeness = fellows ? like(grids[i], own.grid.map((v, k) => v - grids[i][k])) : 0;
    const other = Math.max(0, ...[...sums].filter(([d]) => d !== n.digit).map(([, s]) => like(grids[i], s.grid)));
    n.doubt = n.score < .7 || fellows && likeness < .6 || n.score < .8 && !(fellows && likeness >= .85 && likeness - other >= .03);
  });
}

/** Background inside the component that cannot be reached from outside its box: the height (0..1) of each hole's middle. */
function holesOf(c, W) {
  const w = boxW(c) + 2, h = boxH(c) + 2, grid = new Uint8Array(w * h);
  for (const p of c.pixels) grid[(((p / W) | 0) - c.y0 + 1) * w + p % W - c.x0 + 1] = 1;
  /** Marks the background joined to cell p -> { n, sum of rows }. */
  const fill = p => {
    const stack = [p]; grid[p] = 2;
    let n = 0, sum = 0;
    while (stack.length) {
      const p = stack.pop(), x = p % w;
      n++; sum += (p / w) | 0;
      for (const q of [x && p - 1, x < w - 1 && p + 1, p - w, p + w]) if (q !== false && q >= 0 && q < w * h && !grid[q]) { grid[q] = 2; stack.push(q); }
    }
    return { n, sum };
  };
  fill(0);
  const holes = [];
  for (let p = 0; p < w * h; p++) if (!grid[p]) { const o = fill(p); if (o.n > .02 * w * h) holes.push({ n: o.n, y: o.sum / o.n / h }); }
  return holes;
}

/** Is there a hole in the component whose middle lies below `from`? */
function enclosesHole(c, W, from = 0) {
  const holes = holesOf(c, W), n = holes.reduce((sum, o) => sum + o.n, 0);
  return n > 0 && holes.reduce((sum, o) => sum + o.n * o.y, 0) / n >= from;
}

/** Rows of figures seen by their shape: glyphs of one height on one baseline, most of them some digit, with barlines. */
function figureRows(mask, comps) {
  const cand = comps.filter(c => c.score !== undefined).sort((a, b) => a.y1 - b.y1), lines = [];
  for (const c of cand) {
    if (!lines.length || c.y1 - lines.at(-1).at(-1).y1 > 3) lines.push([]);
    lines.at(-1).push(c);
  }
  return lines.flatMap(line => {
    const alike = h => line.filter(c => boxH(c) >= .9 * h && boxH(c) <= 1.1 * h);
    const row = line.length > 3 ? line.map(c => alike(boxH(c))).reduce((a, b) => b.length > a.length ? b : a) : [];
    const digits = row.filter(c => c.score > .65);
    if (digits.length < 4 || digits.length < .7 * row.length) return [];
    // (note heads, lettering and fingerings match the shapes far worse than figures of any face do, and
    // are mostly round)
    if (median(digits.map(c => c.score)) < .74 || digits.filter(c => c.digit === '0').length > .4 * digits.length) return [];
    const h = median(digits.map(boxH));
    return findBars(mask, median(digits.map(midY)), h).length > 1 ? [{ h, digits }] : [];
  });
}

/**
 * The height of a note digit, and whether the page is set in a face the shapes know only roughly. Clear
 * digits tell the height; where they are few beside the figures the rows show, the rows do.
 */
function pageDigits(mask, comps) {
  const rows = figureRows(mask, comps);
  const of = h => rows.filter(r => r.h >= .9 * h && r.h <= 1.1 * h).flatMap(r => r.digits);
  let dh = digitHeight(comps);
  const seen = rows.reduce((best, r) => of(r.h).length > of(best).length ? r.h : best, 0);
  // a handful of look-alikes is no page of figures
  if (of(seen).length >= 12 && of(seen).length > 2 * (dh ? of(dh).length : 0)) dh = seen;
  const here = of(dh);
  return { dh, rough: here.length >= 12 && here.filter(c => c.score > .85).length < .6 * here.length };
}

/** The most frequent height among clear digits. */
function digitHeight(comps) {
  const hs = comps.filter(c => c.score > .9 && !(c.digit === '1' && boxW(c) < .25 * boxH(c))).map(boxH);
  let best = 0, bestN = 0;
  for (let h = 14; h <= 70; h++) {
    const n = hs.filter(v => v >= h * .9 && v <= h * 1.1).length;
    if (n > bestN) { bestN = n; best = h; }
  }
  return median(hs.filter(v => v >= best * .9 && v <= best * 1.1));
}

/** Vertical strokes of the mask that cross height cy and are about as tall as a barline: [{x0,x1,y0,y1}]. */
function findBars(mask, cy, dh) {
  const { width: W, height: H, data } = mask, y = Math.round(cy), cols = [];
  for (let x = 0; x < W; x++) {
    if (!data[y * W + x]) continue;
    let a = y, b = y;
    while (a > 0 && data[(a - 1) * W + x]) a--;
    while (b < H - 1 && data[(b + 1) * W + x]) b++;
    const len = b - a + 1;
    if (len >= 1.25 * dh && len <= 5 * dh) cols.push({ x, y0: a, y1: b + 1 });
  }
  const bars = [];
  for (const c of cols) {
    const last = bars.at(-1);
    if (last && c.x - last.x1 <= 1) { last.x1 = c.x + 1; last.y0 = Math.min(last.y0, c.y0); last.y1 = Math.max(last.y1, c.y1); }
    else bars.push({ x0: c.x, x1: c.x + 1, y0: c.y0, y1: c.y1 });
  }
  // a barline is thin and stands alone: little ink a short way to both sides
  return bars.filter(b => {
    if (b.x1 - b.x0 > .55 * dh) return false;
    const d = Math.max(3, Math.round(.12 * dh)), top = Math.round(cy - .6 * dh), bot = Math.round(cy + .6 * dh);
    let ink = 0, n = 0;
    for (let yy = top; yy <= bot; yy++) for (const x of [b.x0 - d, b.x1 - 1 + d]) { if (x >= 0 && x < W) { ink += data[yy * W + x]; n++; } }
    return ink < .3 * n;
  });
}

const isDash = (c, cy, dh) => boxH(c) <= .25 * dh && boxW(c) >= .35 * dh && boxW(c) <= 1.8 * dh && boxW(c) > 2 * boxH(c) && Math.abs(midY(c) - cy) < .28 * dh;

/** Printed rows of music: digits sharing a baseline, crossed by at least one barline. */
function findRows(mask, comps, dh, rough) {
  const cand = comps.filter(c => c.score > (rough ? .65 : .72) && boxH(c) > .85 * dh && boxH(c) < 1.18 * dh).sort((a, b) => midY(a) - midY(b));
  const groups = []; let last = -1e9;
  for (const c of cand) { if (midY(c) - last > .3 * dh) groups.push([]); groups.at(-1).push(c); last = midY(c); }
  let rows = [];
  for (const g of groups) {
    const clear = g.filter(c => c.score > (rough ? .68 : .85));
    if (!clear.length) continue;
    const cy = median(clear.map(midY)), bars = findBars(mask, cy, dh);
    if (!bars.length) continue;
    const thick = bars.some(b => b.x1 - b.x0 >= .18 * dh);
    if (clear.length < 2 && !thick) continue;
    rows.push({ cy, top: median(clear.map(c => c.y0)), bot: median(clear.map(c => c.y1)), bars, items: clear, secondVoice: false });
  }
  // two stacked voices share their barlines. The main line is the one that also carries the dashes and
  // the notes printed alone; the upper one if that does not decide.
  const lone = (r, other) => r.items.filter(c => !other.items.some(o => Math.abs(midX(o) - midX(c)) < .4 * dh)).length
    + comps.filter(c => isDash(c, r.cy, dh)).length;
  const out = [];
  for (const r of rows) {
    const p = out.at(-1);
    if (p && r.cy - p.cy < 2.4 * dh && p.bars.some(b => b.y0 <= p.cy && b.y1 >= r.cy && r.bars.some(q => Math.abs(q.x0 - b.x0) < 3))) {
      const keep = lone(r, p) > lone(p, r) ? r : p;
      keep.secondVoice = true; out[out.length - 1] = keep;
    } else out.push(r);
  }
  return out;
}

/** Long horizontal strokes (underlines) between y0 and y1: [{x0,x1,y0,y1}]. */
function horizontalStrokes(mask, y0, y1, minLen) {
  const { width: W, height: H, data } = mask, segs = [];
  for (let y = Math.max(0, Math.round(y0)); y < Math.min(H, y1); y++) {
    for (let x = 0; x < W; x++) {
      if (!data[y * W + x]) continue;
      const a = x; while (x < W && data[y * W + x]) x++;
      if (x - a < minLen) continue;
      const s = segs.find(s => y - s.y1 <= 1 && a < s.x1 && x > s.x0);
      if (s) { s.x0 = Math.min(s.x0, a); s.x1 = Math.max(s.x1, x); s.y1 = y + 1; }
      else segs.push({ x0: a, x1: x, y0: y, y1: y + 1 });
    }
  }
  // a stroke whose first scan line was broken starts as two pieces: put them together
  for (let i = segs.length - 1; i > 0; i--) {
    const b = segs[i], a = segs.slice(0, i).find(a => b.y0 <= a.y1 && a.y0 <= b.y1 && b.x0 < a.x1 && b.x1 > a.x0);
    if (a) { a.x0 = Math.min(a.x0, b.x0); a.x1 = Math.max(a.x1, b.x1); a.y0 = Math.min(a.y0, b.y0); a.y1 = Math.max(a.y1, b.y1); segs.splice(i, 1); }
  }
  return segs;
}

/** Fraction of ink along one scan line. */
function inkShare(mask, x0, x1, y) {
  let n = 0; for (let x = x0; x < x1; x++) n += mask.data[y * mask.width + x] ?? 0;
  return n / (x1 - x0);
}

const isDot = (c, dh) => {
  const w = boxW(c), h = boxH(c);
  return w >= .08 * dh && h >= .08 * dh && w <= .42 * dh && h <= .42 * dh && w < 1.8 * h && h < 1.8 * w && c.area > .6 * w * h;
};

/** A copy of a region of the mask with barlines and other boxes rubbed out, as components in page coordinates. */
function bandComponents(mask, x0, y0, x1, y1, boxes) {
  const W = mask.width, H = mask.height;
  y0 = Math.max(0, Math.round(y0)); y1 = Math.min(H, Math.round(y1));
  const data = mask.data.slice(y0 * W, y1 * W);
  for (const b of boxes) for (let y = Math.max(y0, b.y0); y < Math.min(y1, b.y1); y++) data.fill(0, (y - y0) * W + Math.max(0, b.x0), (y - y0) * W + Math.min(W, b.x1));
  return components({ width: W, height: y1 - y0, data }).map(c => ({ ...c, y0: c.y0 + y0, y1: c.y1 + y0, pixels: c.pixels.map(p => p + y0 * W) }));
}

/**
 * Ending brackets: long ruled lines. A flat slur also has a long straight stretch, but its ends bend
 * down gradually; a bracket turns a square corner or just stops. Chord letters may be printed across it.
 */
function findBrackets(mask, top, dh) {
  const { width: W, data } = mask;
  const ink = (x, y) => x >= 0 && x < W && data[y * W + x] === 1;
  // a hook starts on the line, goes straight down and does not stick out above (letters do)
  // returns where the hook ends, or 0
  const hook = (s, x) => Math.max(...[-2, -1, 0, 1, 2].map(d => {
    let n = 0; while (ink(x + d, s.y1 + n)) n++;
    return n >= .25 * dh && !ink(x + d, s.y0 - 3) ? s.y1 + n : 0;
  }));
  const bends = (s, x, dir) => {
    let lo = s.y0, hi = s.y1 - 1;
    for (let i = 1; i <= 1.8 * dh; i++) {
      const ys = [];
      for (let y = lo - 1; y <= hi + 1; y++) if (ink(x + dir * i, y)) ys.push(y);
      if (!ys.length) return false;
      lo = ys[0]; hi = ys.at(-1);
      if (hi - lo > .3 * dh) return false; // ran into a letter or a barline
      if (lo >= s.y0 + Math.max(3, .1 * dh)) return true;
    }
    return false;
  };
  return horizontalStrokes(mask, top - 3.2 * dh, top - .4 * dh, 2.5 * dh)
    .filter(s => s.y1 - s.y0 <= .2 * dh)
    .map(s => ({ ...s, hookLeft: hook(s, s.x0), hookRight: hook(s, s.x1 - 1), curved: bends(s, s.x0, -1) || bends(s, s.x1 - 1, 1) }))
    .filter(s => s.hookLeft || s.hookRight || !s.curved);
}

/** The component leaning back upright by k (columns per row), to read a slanted figure. */
export function upright(c, W, k) {
  const mid = (c.y0 + c.y1) / 2;
  const xy = Array.from(c.pixels, p => { const y = (p / W) | 0; return [p % W + Math.round(k * (y - mid)), y]; });
  let x0 = Infinity, x1 = -Infinity;
  for (const [x] of xy) { x0 = Math.min(x0, x); x1 = Math.max(x1, x + 1); }
  // counted from its own left edge: a column outside the picture would wrap into the next row
  return { x0: 0, x1: x1 - x0, y0: c.y0, y1: c.y1, pixels: xy.map(([x, y]) => y * W + x - x0) };
}

/** Components close enough to be pieces of one broken figure. */
function clusters(comps, gap) {
  const out = [];
  for (const c of comps) {
    let group = { x0: c.x0, x1: c.x1, y0: c.y0, y1: c.y1, pixels: [...c.pixels] };
    for (let i = out.length - 1; i >= 0; i--) {
      const o = out[i];
      if (group.x0 - o.x1 > gap || o.x0 - group.x1 > gap || group.y0 - o.y1 > gap || o.y0 - group.y1 > gap) continue;
      group = { x0: Math.min(o.x0, group.x0), x1: Math.max(o.x1, group.x1), y0: Math.min(o.y0, group.y0), y1: Math.max(o.y1, group.y1), pixels: o.pixels.concat(group.pixels) };
      out.splice(i, 1);
    }
    out.push(group);
  }
  return out;
}

/** Small figures just above the notes that look like a 3, upright or slanted: [{ x0, x1, y0, y1, score }]. */
function findThrees(comps, W, top, dh) {
  const small = comps.filter(c => boxH(c) <= .85 * dh && boxW(c) < .65 * dh && c.y1 >= top - 1.8 * dh);
  return clusters(small, Math.max(2, Math.round(.12 * dh))).flatMap(c => {
    const w = boxW(c), h = boxH(c);
    if (h < .4 * dh || h > .85 * dh || w < .2 * dh || w > 1.1 * h) return [];
    let best = null;
    for (const k of [0, .15, .3]) {
      const r = classifyDigit(glyphGrid(k ? upright(c, W, k) : c, W));
      if (!best || r.score > best.score) best = r;
    }
    return best.label === '3' && best.score > .55 ? [{ ...c, score: best.score }] : [];
  });
}

/**
 * An arc with a figure printed in a gap of it comes as two pieces of ink: put them together, so that it
 * is measured as the one curve it is (and what else shares its far end is cut off it as usual).
 */
function bridge(comps, threes, dh) {
  let out = comps;
  for (const t of threes) {
    const piece = c => boxW(c) >= .4 * dh && boxH(c) <= .55 * boxW(c) && c.y0 <= t.y1 && c.y1 >= t.y0;
    const left = out.find(c => piece(c) && c.x1 <= t.x0 + 2 && t.x0 - c.x1 < .7 * dh);
    const right = out.find(c => piece(c) && c.x0 >= t.x1 - 2 && c.x0 - t.x1 < .7 * dh);
    if (!left || !right) continue;
    t.bridged = true;
    out = [...out.filter(c => c !== left && c !== right), {
      x0: left.x0, x1: right.x1, y0: Math.min(left.y0, right.y0), y1: Math.max(left.y1, right.y1),
      pixels: [...left.pixels, ...right.pixels], mark: t,
    }];
  }
  return out;
}

/** Slurs, ties, ending brackets and triplet marks above one row. */
function readAbove(mask, row, notes, dh, blurry) {
  const slack = (blurry ? .13 : .06) * dh; // how far above its ends the joint of two arcs may sit
  const W = mask.width, brackets = findBrackets(mask, row.top, dh);
  const comps = bandComponents(mask, 0, row.top - 3.2 * dh, W, row.top - 2, [
    ...row.bars.map(b => ({ x0: b.x0 - 1, x1: b.x1 + 1, y0: b.y0, y1: b.y1 })),
    ...brackets.map(s => ({ x0: s.x0 - 2, x1: s.x1 + 2, y0: s.y0 - 1, y1: s.y1 + 1 })),
    // only as far down as the hook goes: a slur may pass just under it
    ...brackets.flatMap(s => [s.hookLeft && { x0: s.x0 - 2, x1: s.x0 + 4, y0: s.y0, y1: s.hookLeft },
      s.hookRight && { x0: s.x1 - 4, x1: s.x1 + 2, y0: s.y0, y1: s.hookRight }].filter(Boolean)),
  ]);
  // (what is left of a chord letter where its bracket line was rubbed out is no figure)
  const arcs = [], threes = findThrees(comps, W, row.top, dh)
    .filter(t => !brackets.some(s => t.x0 < s.x1 && t.x1 > s.x0 && t.y0 <= s.y1 + 2 && t.y1 >= s.y0 - 2));
  for (const c of bridge(comps, threes, dh)) {
    const w = boxW(c), h = boxH(c);
    if (h >= .4 * dh && h <= .85 * dh && w < h) continue;
    if (w < .65 * dh || c.y1 < row.top - 1.8 * dh || h > .55 * w) continue; // arcs are wide and low; letters are not
    // what is left of a chord letter after its bracket line is rubbed out
    if (w < 1.3 * dh && brackets.some(s => c.x0 < s.x1 && c.x1 > s.x0 && c.y0 <= s.y1 + 2 && c.y1 >= s.y0 - 2)) continue;
    // topmost ink of every column
    const top = new Array(w).fill(1e9), count = new Array(w).fill(0);
    for (const p of c.pixels) { const x = p % W - c.x0, y = (p / W) | 0; if (y < top[x]) top[x] = y; count[x]++; }
    const thickness = median(count.filter(n => n));
    if (thickness > .22 * dh) continue;
    // a curve is one thin line all along: letters run together have upright strokes
    if (count.filter(n => n > .35 * dh).length > .15 * w) continue;
    for (let x = 1, from = 0; x < w; x++) { // carry the outline over the gap of a figure
      if (top[x] === 1e9) continue;
      for (let i = from + 1; i < x; i++) top[i] = Math.round(top[from] + (top[x] - top[from]) * (i - from) / (x - from));
      from = x;
    }
    // arcs that share an end are one blob of ink: cut where the outline comes back down
    const base = Math.min(top[0], top[w - 1]), pieces = [];
    let from = 0;
    for (let x = Math.round(.4 * dh); x < w - .4 * dh; x++) {
      if (top[x] < base - slack || top[x] - c.y0 < (blurry ? .1 : .15) * dh) continue;
      let x2 = x; while (x2 + 1 < w - .4 * dh && top[x2 + 1] >= base - slack) x2++;
      const deepest = Math.max(...top.slice(x, x2 + 1)), joint = (top.indexOf(deepest, x) + top.lastIndexOf(deepest, x2)) >> 1;
      if (x2 - x < (blurry ? .9 : .25) * dh && joint - from >= .8 * dh && w - joint >= .8 * dh) { pieces.push([from, joint]); from = joint + 1; }
      x = x2 + Math.round(.3 * dh);
    }
    pieces.push([from, w]);
    for (const [a, b] of pieces) addArc(c.x0 + a, top.slice(a, b));
    if (!c.mark) nestedArcs(c, w);
  }
  // short curves under a long one that share its ends are one blob: follow the lower outline from each end
  function nestedArcs(c, w) {
    const columns = Array.from({ length: w }, () => []);
    for (const p of c.pixels) columns[p % W - c.x0].push((p / W) | 0);
    let double = 0;
    const low = columns.map(ys => {
      ys.sort((a, b) => b - a);
      let i = 0; while (i + 1 < ys.length && ys[i] - ys[i + 1] === 1) i++;
      if (i + 1 < ys.length) double++;
      return ys[i];
    });
    if (double < .12 * w) return;
    let a = 1; while (a < w && Math.abs(low[a] - low[a - 1]) <= 3) a++;
    let b = w - 1; while (b > 0 && Math.abs(low[b] - low[b - 1]) <= 3) b--;
    if (a < .6 * w) addArc(c.x0, low.slice(0, a));
    if (w - b < .6 * w) addArc(c.x0 + b, low.slice(b));
  }
  function addArc(x0, top) {
    const w = top.length, y0 = Math.min(...top);
    if (w < .5 * dh) return;
    const ymid = Math.min(...top.slice(w >> 2, w - (w >> 2)));
    // the ends are what curls down: on a long curve a sixteenth of it would reach well into the flat part
    const e = Math.max(1, Math.min(w >> 4, Math.round(.25 * dh))), left = median(top.slice(0, e)), right = median(top.slice(-e));
    const dropL = left - ymid > .1 * dh, dropR = right - ymid > .1 * dh;
    if (!dropL && !dropR) return;
    arcs.push({ x0, x1: x0 + w, y: y0, open0: !dropL, open1: !dropR });
  }
  // a small "3" in the gap of an arc, or over one, marks a triplet; that arc is the triplet's own, no slur
  for (const t of threes) {
    const x = midX(t);
    // the number stands in the middle of its curve and on its line or just over it: in its gap, over one
    // curve, or between two halves. A figure higher up is lettering of a chord name.
    const level = arcs.filter(a => t.y1 > a.y - .4 * dh && t.y0 < a.y + .4 * dh);
    let near = level.filter(a => t.bridged ? a.x0 < x && a.x1 > x : Math.abs((a.x0 + a.x1) / 2 - x) < .22 * (a.x1 - a.x0));
    if (!near.length) {
      const before = level.find(a => a.x1 <= x && t.x0 - a.x1 < .7 * dh), after = level.find(a => a.x0 >= x && a.x0 - t.x1 < .7 * dh);
      if (before && after) near = [before, after];
    }
    if (!near.length) continue;
    const x0 = Math.min(...near.map(a => a.x0)), x1 = Math.max(...near.map(a => a.x1));
    let group = notes.filter(n => n.cx > x0 - .5 * dh && n.cx < x1 + .5 * dh);
    if (group.length !== 3) {
      const i = notes.reduce((best, n, i) => Math.abs(n.cx - x) < Math.abs(notes[best].cx - x) ? i : best, 0);
      group = notes.slice(Math.max(0, i - 1), i + 2);
    }
    // a figure that is not clearly a 3 waits for the arithmetic of its measure
    if (t.score > .75) for (const n of group) n.triplet = true;
    else if (group.length === 3) for (const n of group) n.maybe = group;
    for (const a of near) a.used = true;
  }
  // ending brackets carry a small number inside their left end
  const endings = [];
  for (const s of brackets) {
    const small = comps.find(d => boxH(d) >= .3 * dh && boxH(d) <= .8 * dh && boxW(d) < boxH(d) && d.x0 > s.x0 && d.x0 < s.x0 + 1.5 * dh && d.y0 > s.y0 + 1 && d.y0 < s.y0 + dh);
    // the number is set in a serif face of its own: only 2 and 3 are distinctive, anything else is the 1
    const read = s.hookLeft && small ? classifyDigit(glyphGrid(small, W)).label : null;
    const num = read && (read === '2' ? 2 : read === '3' ? 0 : 1); // 0: a third ending or later
    endings.push({ x0: s.x0, x1: s.x1, y: s.y0, num, hookLeft: s.hookLeft, hookRight: s.hookRight });
  }
  // a hairline curve may be broken, or cut by rubbing out a barline: put two level halves together
  // (not over a repeat or double sign: two curves meeting there belong to different places)
  const plain = row.bars.filter(b => b.x1 - b.x0 < .18 * dh && !row.bars.some(o => o !== b && Math.abs(o.x0 - b.x0) < .8 * dh));
  arcs.sort((a, b) => a.x0 - b.x0);
  for (let i = arcs.length - 1; i > 0; i--) {
    const b = arcs[i], a = arcs.find(a => a !== b && a.open1 && b.open0 && Math.abs(a.y - b.y) < .12 * dh
      && (b.x0 >= a.x1 && b.x0 - a.x1 <= .15 * dh
        || plain.some(bar => a.x1 <= bar.x0 + 2 && b.x0 >= bar.x1 - 2 && b.x0 - a.x1 <= bar.x1 - bar.x0 + 4)));
    if (!a) continue;
    Object.assign(a, { x1: b.x1, open1: b.open1, used: a.used || b.used });
    arcs.splice(i, 1);
  }
  return { arcs: arcs.filter(a => !a.used), endings: endings.sort((a, b) => a.x0 - b.x0) };
}

/** Everything printed in one row: notes with their marks, barlines, arcs. */
function readRow(mask, faint, comps, row, dh, upscaled, rough) {
  const W = mask.width, { cy, top, bot } = row;
  const near = comps.filter(c => c.y1 > cy - 2.6 * dh && c.y0 < cy + 2.6 * dh);
  const digits = near.filter(c => c.score > (rough ? .65 : .68) && boxH(c) > .85 * dh && boxH(c) < 1.18 * dh && Math.abs(midY(c) - cy) < .25 * dh);
  // two voices squeezed into one column are printed small: keep the one nearer the line
  const small = near.filter(c => c.score > .65 && boxH(c) > .58 * dh && boxH(c) <= .85 * dh);
  for (const c of small) {
    if (Math.abs(midY(c) - cy) < .55 * dh && !digits.some(d => Math.abs(midX(d) - midX(c)) < .5 * dh)
      && small.some(o => o !== c && Math.abs(midX(o) - midX(c)) < .25 * dh && c.y0 - o.y1 >= 0 && c.y0 - o.y1 < dh && Math.abs(boxH(o) - boxH(c)) < .15 * dh)) digits.push(c);
  }
  // a key change printed inside the row ("1= C") is not music
  const changes = keyMarks(near.filter(c => Math.abs(midY(c) - cy) < 1.6 * dh), W, dh).filter(m => Math.abs(m.cy - cy) < .4 * dh);
  const times = timeMarks(near.filter(c => Math.abs(midY(c) - cy) < 1.2 * dh), W, dh);
  const marks = [...changes, ...times];
  const inChange = x => marks.some(m => x >= m.x0 && x <= m.x1);
  digits.splice(0, digits.length, ...digits.filter(c => !inChange(midX(c))));
  digits.sort((a, b) => a.x0 - b.x0);
  const strokes = horizontalStrokes(faint, bot + 1, bot + 1.1 * dh, .62 * dh).filter(s => s.y1 - s.y0 < .25 * dh
    && inkShare(faint, s.x0, s.x1, s.y0 - 2) < .4 && inkShare(faint, s.x0, s.x1, s.y1 + 1) < .4); // not the top of some lettering
  // underlines hang close under the digits and each other; a level stroke further down belongs to the lyrics
  const lines = [];
  for (const s of strokes.sort((a, b) => a.y0 - b.y0)) {
    if (s.y0 - bot <= .6 * dh || lines.some(k => s.x0 < k.x1 && s.x1 > k.x0 && s.y0 - k.y1 <= .45 * dh)) lines.push(s);
  }
  const dots = near.flatMap(c => {
    if (isDot(c, dh)) return [c];
    // two octave dots of small print often run together into one tall blob
    const w = boxW(c), h = boxH(c);
    if (w < .12 * dh || w > .3 * dh || h < 1.7 * w || h > 2.4 * w || c.area < .55 * w * h) return [];
    return [{ ...c, y1: c.y0 + (h >> 1) }, { ...c, y0: c.y1 - (h >> 1) }];
  });
  // a dot printed against its underline is one blob with it: look again with the underlines rubbed out
  const freed = bandComponents(mask, 0, bot, W, bot + 1.7 * dh, lines.map(s => ({ x0: s.x0 - 1, x1: s.x1 + 1, y0: s.y0, y1: s.y1 })));
  for (const c of freed) {
    if (isDot(c, dh) && lines.some(s => c.x0 >= s.x0 && c.x1 <= s.x1 && c.y0 <= s.y1 + 1 && c.y1 > s.y0 - 1 )
      && !dots.some(d => Math.abs(midX(d) - midX(c)) < .15 * dh && Math.abs(midY(d) - midY(c)) < .2 * dh)) dots.push(c);
  }
  // vertically paired dots belong to repeat signs
  const paired = new Set();
  for (const a of dots) for (const b of dots) {
    const d = midY(b) - midY(a);
    if (Math.abs(midX(a) - midX(b)) < .15 * dh && d > .25 * dh && d < 1.1 * dh && Math.abs((midY(a) + midY(b)) / 2 - cy) < .3 * dh
      && row.bars.some(bar => Math.abs(midX(a) - (bar.x0 + bar.x1) / 2) < .9 * dh)) paired.add(a).add(b);
  }
  const free = dots.filter(d => !paired.has(d));
  const used = new Set(paired);
  const notes = digits.map(c => {
    const cx = midX(c);
    const under = lines.filter(s => s.x0 <= cx + .15 * dh && s.x1 >= cx - .15 * dh);
    const inColumn = free.filter(d => Math.abs(midX(d) - cx) < .3 * dh);
    let up = 0, edge = c.y0;
    for (const d of inColumn.filter(d => d.y1 <= c.y0).sort((a, b) => b.y1 - a.y1)) {
      if (edge - d.y1 > (up ? .35 : .55) * dh) break; // stacked dots sit close together
      up++; edge = d.y0; used.add(d);
    }
    let down = 0; edge = Math.max(c.y1, ...under.map(s => s.y1));
    for (const d of inColumn.filter(d => d.y0 >= c.y1).sort((a, b) => a.y0 - b.y0)) {
      if (d.y0 - edge > (down ? .35 : .5) * dh) break; // anything further off belongs to the lyrics
      down++; edge = d.y1; used.add(d);
    }
    // between two stacked small notes a dot cannot tell which it belongs to; a low note with its own dot below has none above
    if (boxH(c) <= .85 * dh && down) up = 0;
    return { c, cx, digit: c.digit, score: c.score, under: Math.min(3, under.length), joined: under[0], up: Math.min(2, up), down: Math.min(2, down), aug: 0, dashes: 0, accidental: '', triplet: false, tie: false, open: 0, close: 0, second: false, warnings: [] };
  });

  for (const n of notes) {
    // augmentation dots: level with the digit, a little to its right
    let edge = n.c.x1;
    const next = notes[notes.indexOf(n) + 1];
    for (const d of free.filter(d => d.x0 >= n.c.x1 - 1 && (!next || d.x1 <= next.c.x0 + 1) && Math.abs(midY(d) - cy) < .28 * dh).sort((a, b) => a.x0 - b.x0)) {
      if (d.x0 - edge > (n.aug ? .6 : 1.9) * dh || n.aug === 2) break;
      n.aug++; edge = d.x1; used.add(d);
    }
    // accidentals: small sign raised on the left
    const acc = near.find(c => boxH(c) > .4 * dh && boxH(c) < 1.1 * dh && c.y0 < n.c.y0 - .1 * dh && boxW(c) > .15 * dh && boxW(c) < .65 * dh
      && c.x1 <= n.c.x0 + .1 * dh && c.x1 > n.c.x0 - .4 * dh && midY(c) < cy - .1 * dh && c.y0 > top - .6 * dh);
    if (acc) {
      let ink = 0; for (const p of acc.pixels) if (p % W >= midX(acc) && ((p / W) | 0) < acc.y0 + boxH(acc) * .35) ink++;
      n.accidental = ink < .06 * boxW(acc) * boxH(acc) ? 'b' : '#';
    }
    // a second voice printed over or under this note
    n.second = boxH(n.c) <= .85 * dh || comps.some(c => c.score > .8 && boxH(c) > .6 * dh && boxH(c) < 1.3 * dh && Math.abs(midX(c) - n.cx) < .4 * dh
      && (row.secondVoice ? Math.abs(midY(c) - cy) > .9 * dh && Math.abs(midY(c) - cy) < 2.3 * dh : c.y1 < top - 2 && c.y1 > top - .8 * dh)); // chord letters stand further off
  }
  const dashes = near.filter(c => isDash(c, cy, dh) && !inChange(midX(c)));
  const { arcs, endings } = readAbove(upscaled ? faint : mask, row, notes, dh, upscaled);
  // any other round dot among the notes may be an octave or length mark that was missed
  for (const d of dots) {
    // the full stop after an ending number sits under its bracket
    const underBracket = endings.some(e => midX(d) > e.x0 && midX(d) < e.x0 + 2.5 * dh && midY(d) < e.y + dh);
    // the dot of an "i" or of "D.S." has lettering beside it
    const lettering = near.some(c => !notes.some(n => n.c === c) && boxH(c) > .35 * dh && c.x0 < d.x1 + .35 * dh && c.x1 > d.x0 - .35 * dh
      && c.y0 < d.y1 + .2 * dh && c.y1 > d.y0 - .2 * dh);
    if (used.has(d) || underBracket || lettering || midY(d) < top - 1.2 * dh || midY(d) > bot + 1.1 * dh || inChange(midX(d))) continue;
    const n = notes.reduce((best, n) => !best || Math.abs(n.cx - midX(d)) < Math.abs(best.cx - midX(d)) ? n : best, null);
    if (n && Math.abs(n.cx - midX(d)) < 1.5 * dh) { complain(n, 'a dot here was not understood'); n.stray = d; }
  }

  // barlines, with neighbouring strokes merged into one sign
  const signs = [];
  for (const b of row.bars) {
    const last = signs.at(-1);
    if (last && b.x0 - last.x1 < .6 * dh) { last.strokes.push(b); last.x1 = b.x1; }
    else signs.push({ x0: b.x0, x1: b.x1, strokes: [b] });
  }
  for (const s of signs) {
    const beside = side => [...paired].some(d => side < 0 ? d.x1 <= s.x0 && s.x0 - d.x1 < .7 * dh : d.x0 >= s.x1 && d.x0 - s.x1 < .7 * dh);
    s.repeatEnd = beside(-1); s.repeatStart = beside(1);
    const thick = s.strokes.some(b => b.x1 - b.x0 >= .18 * dh);
    s.kind = thick ? 'final' : s.strokes.length > 1 ? 'double' : null;
  }
  // a figure of full height left of everything that was read: a note may be missing there
  const first = Math.min(...notes.map(n => n.c.x0), Infinity);
  const unread = dashes.some(d => d.x0 < first && near.some(c => boxH(c) > .6 * dh && boxH(c) < 1.3 * dh && boxW(c) > .2 * dh
    && c.x1 <= d.x0 && d.x0 - c.x1 < 3 * dh && Math.abs(midY(c) - cy) < .4 * dh));
  return { row, notes, dashes, signs, arcs, endings, lines, changes, unread, time: times.find(t => t.time)?.time };
}

const SIGNS = { '#': 1, b: -1 };
// a sign printed on the later note is another pitch if it changes the one in force on the earlier; without
// one the later note has that pitch already, from the measure or carried by the tie
const samePitch = (a, b) => a.digit === b.digit && a.up === b.up && a.down === b.down && (!b.accidental || SIGNS[b.accidental] === a.alter);

const complain = (n, text) => { if (n && !n.warnings.includes(text)) n.warnings.push(text); };

const ELSEWHERE = 'a curve to or from another place (repeat or jump) is not recorded';

/**
 * Turn arcs into ties and slurs, following arcs that continue on the next row. Guarantees: "~" only
 * joins neighbouring notes of one pitch, slurs never overlap or touch, and neither end is a rest.
 */
function applyArcs(rows, dh) {
  const all = rows.flatMap(r => r.notes);
  all.forEach((n, i) => n.index = i);
  // the accidental in force on each note: a printed one lasts to the end of its measure, a held note keeps it
  let measure, inForce;
  for (const [i, n] of all.entries()) {
    if (n.measure !== measure) { measure = n.measure; inForce = new Map(); }
    const name = n.digit + "'".repeat(n.up) + ','.repeat(n.down);
    if (n.accidental) inForce.set(name, SIGNS[n.accidental]);
    n.alter = n.held ? all[i - 1]?.alter ?? 0 : inForce.get(name) ?? 0;
  }
  const links = [];
  const link = (a, b) => {
    if (!a || !b || a === b) return complain(a ?? b, 'a curve here could not be read');
    if (a.index > b.index) return;
    links.push([a, b]);
  };
  let pending = null;
  for (const r of rows) {
    if (!r.notes.length) continue;
    const at = x => { let best = null; for (const n of r.notes) if (Math.abs(n.cx - x) < 1.1 * dh && (!best || Math.abs(n.cx - x) < Math.abs(best.cx - x))) best = n; return best; };
    const first = r.notes[0], last = r.notes.at(-1), end = r.row.bars.at(-1);
    let continued = false;
    const carried = pending; // several curves can arrive from the row above (a tie under a phrase mark)
    for (const arc of r.arcs) {
      let a = at(arc.x0), b = at(arc.x1);
      // one end found and none at the other: a tie to the neighbour of the same pitch, if that one fits
      const beside = (n, step, x) => { const o = r.notes[r.notes.indexOf(n) + step]; return o && (step < 0 ? samePitch(o, n) : samePitch(n, o)) && Math.abs(o.cx - x) < 2 * dh ? o : null; };
      // leaning on a repeat sign: the curve belongs to the music on the other side of the repeat
      // (the same after a heavy double bar, where a jump lands)
      const from = r.signs.find(s => (s.repeatEnd || s.kind) && Math.abs(arc.x0 - s.x1) < .6 * dh);
      const to = r.signs.find(s => s.repeatEnd && Math.abs(arc.x1 - s.x0) < .6 * dh);
      if (to || (from && !(carried && b === first && samePitch(carried, b)))) {
        complain((from ? b : a) ?? a ?? b ?? first, ELSEWHERE);
        continue;
      }
      const fromBefore = arc.x0 < first.cx - .65 * dh || (arc.open0 && arc.x0 < first.cx + .5 * dh);
      // runs past the last note, or over the barline that closes the row
      const onward = arc.x1 > last.cx + .65 * dh || (arc.open1 && arc.x1 > last.cx - .5 * dh)
        || (end && end.x0 > last.cx && arc.x1 > end.x1 + .15 * dh);
      if (fromBefore) {
        // without an open arc on the previous row there is nothing to tie to
        if (carried) { link(carried, b ?? first); if (pending === carried) pending = null; continued = true; }
        else complain(b ?? first, ELSEWHERE);
        continue;
      }
      if (onward) { if (pending && !continued) { link(pending, first); continued = true; } pending = a ?? last; continue; }
      link(a ?? (b && beside(b, -1, arc.x0)), b ?? (a && beside(a, 1, arc.x1)));
    }
    // an arc left open on the previous row without a matching piece here ends on the first note
    if (pending && pending.index < first.index) { if (!continued) link(pending, first); pending = null; }
  }
  complain(pending, ELSEWHERE); // runs off the end of the page

  const slurs = [];
  for (const [a, b] of links.sort((p, q) => p[0].index - q[0].index)) {
    const between = all.slice(a.index, b.index + 1);
    if (a.digit === '0' || b.digit === '0' || between.some(n => n.digit === '0') || b.measure - a.measure > 2) {
      complain(a, 'a curve here could not be read');
    } else if (between.every((n, i) => !i || samePitch(between[i - 1], n))) for (const n of between.slice(0, -1)) n.tie = true;
    else {
      // slurs never overlap or share a note: one inside another is dropped, one that reaches further is
      // left out and said, rather than drawn as one long slur
      const prev = slurs.at(-1);
      if (!prev || a.index > prev[1].index) slurs.push([a, b]);
      else if (b.index > prev[1].index) complain(a, 'a curve here could not be read');
    }
  }
  for (const [a, b] of slurs) { a.open = 1; b.close = 1; }
}

const LENGTHS = [[6, 'w.'], [4, 'w'], [3, 'h.'], [2, 'h'], [1.5, 'q.'], [1, 'q'], [.75, 'e.'], [.5, 'e'], [.375, 's.'], [.25, 's'], [.125, 't']];

function token(n) {
  const beats = .5 ** n.under * [1, 1.5, 1.75][n.aug] + n.dashes;
  const pitch = n.accidental + n.digit + "'".repeat(n.up) + ','.repeat(n.down);
  const parts = [];
  for (let left = beats; left > .1;) {
    const [v, name] = LENGTHS.find(([v]) => v <= left + 1e-6) ?? LENGTHS.at(-1);
    parts.push(name); left -= v;
  }
  return parts.map((d, i) => `${pitch}/${d}${n.triplet ? '*3' : ''}` + (i < parts.length - 1 ? (n.digit === '0' ? '' : '~') : (n.tie ? '~' : '') + ')'.repeat(n.close) + '('.repeat(n.open))).join(' ');
}

const beatsOf = n => (.5 ** n.under * [1, 1.5, 1.75][n.aug] + n.dashes) * (n.triplet ? 2 / 3 : 1);

const TIMES = ['2/4', '3/4', '4/4', '3/8', '6/8', '9/8', '12/8', '2/2'];

/** A figure of a time signature. An 8 is told by its two holes and a 9 by its one high up: neither has a shape to match. */
function timeDigit(c, W) {
  const holes = holesOf(c, W), r = classifyDigit(glyphGrid(c, W));
  if (holes.length === 2 && (holes[0].y - .5) * (holes[1].y - .5) < 0) return '8';
  if (holes.length === 1 && holes[0].y < .42 && !(r.label === '4' && r.score > .7)) return '9';
  return r.score > .6 ? r.label : '?';
}

/** The time signature whose rule is `bar`: the small numbers right above and below it, or null. */
function timeAt(comps, bar, W, dh) {
  const part = above => comps.filter(c => boxH(c) > .3 * dh && boxH(c) < dh && c.x0 >= bar.x0 - .3 * dh && c.x1 <= bar.x1 + .3 * dh
    && (above ? c.y1 <= bar.y0 && bar.y0 - c.y1 < .4 * dh : c.y0 >= bar.y1 && c.y0 - bar.y1 < .4 * dh)).sort((a, b) => a.x0 - b.x0).map(c => timeDigit(c, W)).join('');
  const time = `${part(true)}/${part(false)}`;
  return TIMES.includes(time) ? time : null;
}

/** Time signatures printed inside a row: a short rule with a small number right above and right below it. */
function timeMarks(comps, W, dh) {
  return comps.filter(c => boxH(c) <= .2 * dh && boxW(c) >= .45 * dh && boxW(c) <= 1.8 * dh).flatMap(bar => {
    const beside = above => comps.some(c => boxH(c) > .3 * dh && boxH(c) < .85 * dh && c.x0 >= bar.x0 - .3 * dh && c.x1 <= bar.x1 + .3 * dh
      && (above ? c.y1 <= bar.y0 && bar.y0 - c.y1 < .25 * dh : c.y0 >= bar.y1 && c.y0 - bar.y1 < .25 * dh));
    return beside(true) && beside(false) ? [{ x0: bar.x0 - .3 * dh, x1: bar.x1 + .3 * dh, time: timeAt(comps, bar, W, dh) }] : [];
  });
}

/** Time signature from the small stacked numbers in the header, if they can be read. */
function readTime(comps, firstRowTop, W, dh) {
  for (const bar of comps) {
    if (bar.y1 > firstRowTop || boxH(bar) > .2 * dh || boxW(bar) < .45 * dh || boxW(bar) > 1.8 * dh) continue;
    const time = timeAt(comps, bar, W, dh);
    if (time) return time;
  }
  return null;
}

/** Otherwise the measure length that occurs most often decides. */
function inferTime(measures) {
  const count = v => measures.filter(m => Math.abs(m.beats - v) < 1e-6).length;
  const [best] = [[4, '4/4'], [3, '3/4'], [6, '12/8'], [2, '2/4']].sort((a, b) => count(b[0]) - count(a[0]));
  return best[1];
}

/**
 * Three beats are 3/4 or 6/8: the underlines say which, one beat of notes joined or a beat and a half.
 * null where they do not say it clearly.
 */
function compoundOrSimple(measures) {
  let beat = 0, longer = 0;
  for (const m of measures) {
    const groups = new Map();
    for (const n of m.list) if (n.joined) groups.set(n.joined, [...groups.get(n.joined) ?? [], beatsOf(n)]);
    for (const group of groups.values()) {
      const total = group.reduce((sum, v) => sum + v, 0);
      if (group.length > 1 && Math.abs(total - 1) < 1e-6) beat++;
      if (group.length > 2 && Math.abs(total - 1.5) < 1e-6) longer++;
    }
  }
  return longer > 1 && !beat ? '6/8' : beat > 1 && !longer ? '3/4' : null;
}

/** "b", "#" or "" for the sign printed before the key letter ("bE") or, by some programs, after it ("Eb"). */
function keySign(letter, right, cy, dh, W) {
  const sign = right.find(c => c !== letter && c.x1 <= letter.x0 + 2 && midY(c) < midY(letter))
    ?? right.find(c => c.x0 >= letter.x1 - 2 && c.x0 - letter.x1 < .25 * boxH(letter) && boxH(c) > .5 * dh && boxW(c) < .9 * boxH(c) && Math.abs(midY(c) - cy) < .5 * dh);
  if (!sign) return '';
  let ink = 0; for (const p of sign.pixels) if (p % W >= midX(sign) && ((p / W) | 0) < sign.y0 + boxH(sign) * .35) ink++;
  return ink < .06 * boxW(sign) * boxH(sign) ? 'b' : '#';
}

/**
 * The key printed as "Key: X". The word is told by its outline: a capital, a small letter and one that
 * hangs below the line, then a colon and a letter that stands alone.
 */
function readKeyWord(comps, W, dh) {
  const dots = comps.filter(c => boxW(c) <= .3 * dh && boxH(c) <= .3 * dh && c.area > .5 * boxW(c) * boxH(c));
  for (const low of dots) {
    const high = dots.find(d => Math.abs(midX(d) - midX(low)) < .15 * dh && low.y0 - d.y1 > .1 * dh && low.y0 - d.y1 < .8 * dh);
    if (!high) continue;
    const line = comps.filter(c => boxH(c) > .3 * dh && c.y0 < low.y1 && c.y1 > high.y0);
    // (a thin letter may be broken into pieces that still touch)
    const word = clusters(line.filter(c => c.x1 <= low.x0 + 1 && low.x0 - c.x1 < 3 * dh), 1).sort((a, b) => a.x0 - b.x0).slice(-3);
    if (word.length < 3) continue;
    const [k, e, y] = word, cap = boxH(k), on = c => Math.abs(c.y1 - low.y1) < .15 * cap;
    if (!on(k) || !on(e) || e.y0 - k.y0 < .2 * cap || Math.abs(y.y0 - e.y0) > .2 * cap || y.y1 - low.y1 < .15 * cap) continue;
    const right = comps.filter(c => c.x0 >= low.x1 && c.x0 - low.x1 < 2.5 * cap && boxH(c) > .3 * cap && c.y0 < low.y1 && c.y1 > high.y0 - cap / 2).sort((a, b) => a.x0 - b.x0);
    const letter = right.find(c => Math.abs(boxH(c) - cap) < .2 * cap && on(c));
    // the first letter of a longer word is no key
    if (!letter || right.some(c => c !== letter && boxW(c) > .45 * cap && c.x0 >= letter.x1 - 1 && c.x0 - letter.x1 < .2 * cap)) continue;
    const r = classifyLetter(glyphGrid(letter, W));
    if (r.score > .65) return r.label + keySign(letter, right, midY(letter), dh, W);
  }
  return null;
}

/** Every "1=X" among the components: [{ x0, x1, y0, y1, key }], key null if the letter is unreadable. */
function keyMarks(comps, W, dh) {
  const marks = [];
  const bars = comps.filter(c => boxH(c) <= .22 * dh && boxW(c) >= .3 * dh && boxW(c) <= 1.4 * dh && c.area > .7 * boxW(c) * boxH(c));
  for (const a of bars) {
    const b = bars.find(b => b.y0 > a.y1 && b.y0 - a.y1 < .5 * dh && Math.abs(a.x0 - b.x0) < 3 && Math.abs(a.x1 - b.x1) < 3);
    if (!b) continue;
    const cy = (a.y0 + b.y1) / 2;
    const one = comps.find(c => c.x1 <= a.x0 && a.x0 - c.x1 < dh && boxH(c) > .5 * dh && boxH(c) < 1.3 * dh && Math.abs(midY(c) - cy) < .3 * dh && c.digit === '1');
    if (!one) continue;
    const right = comps.filter(c => c.x0 >= a.x1 && c.x0 - a.x1 < 2.2 * dh && boxH(c) > .3 * dh && boxH(c) < 1.6 * dh && Math.abs(midY(c) - cy) < 1.3 * dh).sort((p, q) => p.x0 - q.x0);
    const letter = right.find(c => boxH(c) > .55 * dh && Math.abs(midY(c) - cy) < .35 * dh);
    let key = null;
    if (letter && classifyLetter(glyphGrid(letter, W)).score > .65) {
      key = classifyLetter(glyphGrid(letter, W)).label + keySign(letter, right, cy, dh, W); // printed "bE", returned "Eb"
    }
    marks.push({ x0: one.x0, x1: letter ? letter.x1 : Math.round(a.x1 + 2 * dh), y0: one.y0, y1: one.y1, cy, key });
  }
  return marks;
}

export function readJianpu(img) {
  return readSharper(img, readPage);
}

function readPage(img) {
  const scale = WIDTH / img.width;
  const gray = img.width === WIDTH ? img : resizeToWidth(img, WIDTH);
  const mask = binarize(gray, 150), W = mask.width;
  const faint = binarize(gray, LINE_LEVEL); // underlines are hair-thin and fade when a scan is enlarged
  const comps = components(mask);
  classifyAll(comps, W);
  const { dh, rough } = pageDigits(mask, comps);
  const empty = { notation: 'jianpu', key: null, time: '4/4', measures: [] };
  if (!dh) return empty;
  const rows = findRows(mask, comps, dh, rough).map(row => readRow(mask, faint, comps, row, dh, scale > 1.4, rough));
  if (!rows.length) return empty;
  markDoubts(rows.flatMap(r => r.notes), W);
  const measures = [];
  let nextKey; // a key change waiting for the measure that follows it
  let running = null; // ending number of a bracket still open at the end of the previous row
  let lastEnding = null;
  rows.forEach((r, system) => {
    const { row, signs } = r;
    let before = null;
    for (const e of r.endings) {
      // a "first" ending right after another first ending is a misread later number
      if (e.num === 1 && before?.num === 1 && e.x0 - before.x1 < 2 * dh) { e.num = 0; e.unread = true; }
      before = e;
      if (!e.hookLeft && running) e.num = running;
      // a new bracket whose small number cannot be read, after a first ending, is the second
      else if (e.hookLeft && e.num === null && lastEnding === 1) { e.num = 2; e.guessed = true; }
      if (e.num) lastEnding = e.num;
    }
    running = r.endings.find(e => e.num && !e.hookRight && r.notes.length && e.x1 > r.notes.at(-1).cx)?.num ?? null;
    // dashes that open a row hold on the note that ended the row before, unless a figure that could not
    // be read stands in front of them; those behind a barline hold it on once more
    const leading = r.dashes.filter(d => !r.notes.length || midX(d) < r.notes[0].cx).sort((a, b) => a.x0 - b.x0);
    let previous = rows[system - 1]?.notes.at(-1);
    const carried = !!previous && !r.unread && leading.length > 0;
    if (carried) {
      const parts = [];
      for (const d of leading) {
        const bars = signs.filter(s => s.x0 < midX(d)).length;
        if (parts.at(-1)?.bars === bars) parts.at(-1).dashes.push(d);
        else parts.push({ bars, dashes: [d] });
      }
      r.notes.unshift(...parts.map(({ dashes }) => {
        const held = { ...previous, held: true, accidental: '', c: dashes[0], cx: midX(dashes[0]), under: 0, aug: 0, dashes: dashes.length - 1, triplet: false, maybe: null, tie: false, open: 0, close: 0, second: false, warnings: [] };
        if (held.digit !== '0') previous.tie = true;
        return previous = held;
      }));
    }
    const events = [
      ...r.notes.map(n => ({ x: n.cx, n })),
      ...r.dashes.filter(d => !carried || !leading.includes(d)).map(d => ({ x: midX(d), dash: true })),
      ...r.changes.map(c => ({ x: c.x0, change: c })),
      ...signs.map(s => ({ x: (s.x0 + s.x1) / 2, sign: s })),
    ].sort((a, b) => a.x - b.x);
    let notes = [], left = null, stray = false;
    const close = sign => {
      if (notes.length) {
        const x0 = left ? left.x1 : notes[0].c.x0 - dh / 2, x1 = sign ? sign.x0 : notes.at(-1).c.x1 + dh / 2;
        const warnings = [];
        if (nextKey === null) warnings.push('key change here, not readable');
        if (stray) warnings.push('dash without a note in this measure');
        // under a bracket if it covers a fair part of the measure (the line may stop short at a chord letter)
        if (r.endings.some(e => e.unread && Math.min(x1, e.x1) - Math.max(x0, e.x0) > .25 * (x1 - x0))) warnings.push('ending number not readable');
        const ending = r.endings.find(e => e.num && Math.min(x1, e.x1) - Math.max(x0, e.x0) > .25 * (x1 - x0));
        if (ending?.guessed) warnings.push('ending number not readable, taken as 2');
        for (const n of notes) n.measure = measures.length;
        measures.push({
          n: measures.length + 1, system: system + 1,
          start: left?.repeatStart ? 'repeat' : null,
          end: sign?.repeatEnd ? 'repeat' : sign?.repeatStart ? null : sign?.kind ?? null,
          ending: ending?.num ?? null,
          key_change: nextKey ?? null,
          list: notes,
          warnings,
          box: { x0: Math.round(x0 / scale), y0: Math.round((row.top - 1.3 * dh) / scale), x1: Math.round(x1 / scale), y1: Math.round((row.bot + 1.2 * dh) / scale) },
        });
        nextKey = undefined;
      }
      notes = []; stray = false;
    };
    for (const e of events) {
      if (e.n) notes.push(e.n);
      else if (e.change) { close(null); nextKey = e.change.key; }
      else if (e.dash) { if (notes.length) notes.at(-1).dashes++; else stray = true; }
      else { close(e.sign); left = e.sign; }
    }
    close(null);
  });
  applyArcs(rows, dh); // after the measures: it needs to know how far apart two notes are
  const sum = m => m.list.reduce((s, n) => s + beatsOf(n), 0);
  for (const m of measures) m.beats = sum(m);
  const top = rows[0].row.top - dh;
  let time = readTime(comps, top, W, dh) ?? rows[0].time;
  const warnings = [];
  if (!time) {
    time = inferTime(measures);
    if (time === '3/4') {
      const told = compoundOrSimple(measures);
      if (told) time = told;
      else warnings.push(`time signature not read, assuming ${time}`);
    }
  }
  const [num, den] = time.split('/').map(Number), full = num * 4 / den;
  // a doubtful "3" counts where the measure is exactly right with it and not without
  for (const m of measures) {
    // (all of it in this measure, and no note of it in a triplet already: undoing it must undo nothing else)
    for (const group of new Set(m.list.map(n => n.maybe).filter(Boolean))) {
      if (!group.every(n => !n.triplet && m.list.includes(n))) continue;
      const before = m.beats;
      for (const n of group) n.triplet = true;
      m.beats = sum(m);
      if (Math.abs(before - full) > 1e-6 && Math.abs(m.beats - full) < 1e-6) continue;
      for (const n of group) n.triplet = false;
      m.beats = before;
      m.warnings.push('a triplet may be marked here');
    }
  }
  for (const m of measures) {
    m.notes = m.list.map(token).join(' ');
    m.xs = m.list.flatMap(n => token(n).split(' ').map(() => Math.round(n.cx / scale)));
    if (m.list.some(n => n.doubt)) m.warnings.push('low digit confidence');
    if (m.list.some(n => n.second)) m.warnings.push('second voice ignored');
    for (const n of m.list) for (const w of n.warnings) if (!m.warnings.includes(w)) m.warnings.push(w);
    delete m.list;
  }

  // short measures that are meant to be short: a pickup, the measure that completes it at the end, and
  // the two halves of a measure split by a line break or by a double or repeat sign
  const fine = measures.map(m => Math.abs(m.beats - full) < 1e-6);
  const complete = (a, b) => Math.abs(a.beats + b.beats - full) < 1e-6;
  if (measures.length && measures[0].beats < full) {
    fine[0] = true;
    const last = measures.length - 1;
    if (complete(measures[0], measures[last])) fine[last] = true;
  }
  for (let i = 1; i < measures.length; i++) {
    const a = measures[i - 1], b = measures[i];
    if (!fine[i - 1] && !fine[i] && complete(a, b) && (a.system !== b.system || a.end || b.start)) fine[i - 1] = fine[i] = true;
  }
  measures.forEach((m, i) => {
    if (!fine[i]) m.warnings.unshift(`beats ${+m.beats.toFixed(3)}, expected ${full}`);
    delete m.beats;
  });
  // usually at the left above the music; some programs (this one too) print it at the right
  const printed = keyMarks(comps.filter(c => c.y1 < top), W, dh).filter(m => m.key);
  const header = printed.find(m => m.x0 < W * .3) ?? printed.find(m => m.x0 > W * .7);
  return { notation: 'jianpu', key: header?.key ?? readKeyWord(comps.filter(c => c.y1 < top), W, dh), time, measures, ...warnings.length && { warnings } };
}
