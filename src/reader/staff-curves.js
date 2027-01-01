// Thin curves (slurs, long ties) on one staff, followed through what they cross: stems, note heads, flags, staff lines.
import { SP, HEIGHT } from './staff-lines.js';

const THICK = SP * .7;                  // tallest column of a curve, where it is steep or lies against a staff line
const SHORT = 3, SEED = SP * .55;        // columns a piece needs to be joined, and to start from
const MAX_GAP = SP * 6, BLIND_GAP = SP * 2.2; // longest gap along a staff line, and through other ink
const RX = SP * .78, RY = SP * .58;    // a note head and its edge

/** The ink that can belong to a curve: note heads and everything upright taken out. */
function strokeMask(st) {
  const { w } = st, mask = Uint8Array.from(st.arcs);
  for (const e of st.events) {
    if (e.kind !== 'note') continue;
    for (let y = Math.ceil(e.y - RY); y <= e.y + RY; y++) for (let x = Math.ceil(e.x - RX); x <= e.x + RX; x++) {
      if (x >= 0 && x < w && y >= 0 && y < HEIGHT && ((x - e.x) / RX) ** 2 + ((y - e.y) / RY) ** 2 <= 1) mask[y * w + x] = 0;
    }
  }
  return mask;
}

/** Simple strokes: one run of ink per column, each touching the next, broken wherever two meet or part. */
function strokes(st, mask) {
  const { w } = st, out = [];
  let live = []; // { top, bottom, piece } in the column before
  const from = Math.max(0, Math.round(st.from));
  for (let x = from; x < w; x++) {
    const runs = [];
    for (let y = 0; y < HEIGHT; y++) {
      if (!mask[y * w + x]) continue;
      let end = y;
      while (end + 1 < HEIGHT && mask[(end + 1) * w + x]) end++;
      if (end - y < THICK) runs.push({ top: y, bottom: end, piece: null });
      y = end;
    }
    const touch = (a, b) => a.top <= b.bottom + 1 && b.top <= a.bottom + 1;
    for (const r of runs) {
      const before = live.filter(l => touch(l, r));
      if (before.length === 1 && runs.filter(o => touch(before[0], o)).length === 1) r.piece = before[0].piece;
      else out.push(r.piece = { x0: x, rows: [] });
      r.piece.rows.push([r.top, r.bottom]);
    }
    live = runs;
  }
  return out.filter(p => p.rows.length >= SHORT).map(p => ({ ...p, x1: p.x0 + p.rows.length - 1 }));
}

/** Sums for a least squares parabola; where a piece lies against a staff line its middle is off, so it counts little. */
function measure(piece, onLine) {
  const s = new Float64Array(9), pts = [];
  piece.rows.forEach(([top, bottom], i) => {
    const x = (piece.x0 + i) / 100, y = (top + bottom) / 2;
    const lined = onLine[top] || onLine[bottom], g = lined ? .15 : 1;
    pts.push([x, y, lined]);
    s[0] += g; s[1] += g * x; s[2] += g * x * x; s[3] += g * x ** 3; s[4] += g * x ** 4; s[5] += g * y; s[6] += g * x * y; s[7] += g * x * x * y; s[8] += g * y * y;
  });
  return Object.assign(piece, { s, pts });
}

/** -> [c0, c1, c2] of y = c0 + c1 x + c2 x^2 (x in hundreds of columns from `o`), or null. */
function parabola(s, o) {
  // moved to the middle of the curve first, or the sums are too alike to solve
  const [n, a, b, c, d, y, xy, xxy] = s;
  const s1 = a - n * o, s2 = b - 2 * o * a + n * o * o, s3 = c - 3 * o * b + 3 * o * o * a - n * o ** 3;
  const s4 = d - 4 * o * c + 6 * o * o * b - 4 * o ** 3 * a + n * o ** 4;
  const t1 = xy - o * y, t2 = xxy - 2 * o * xy + o * o * y;
  const det = n * (s2 * s4 - s3 * s3) - s1 * (s1 * s4 - s3 * s2) + s2 * (s1 * s3 - s2 * s2);
  if (Math.abs(det) < 1e-9) return null;
  return [
    (y * (s2 * s4 - s3 * s3) - s1 * (t1 * s4 - s3 * t2) + s2 * (t1 * s3 - s2 * t2)) / det,
    (n * (t1 * s4 - t2 * s3) - y * (s1 * s4 - s3 * s2) + s2 * (s1 * t2 - t1 * s2)) / det,
    (n * (s2 * t2 - s3 * t1) - s1 * (s1 * t2 - t1 * s2) + y * (s1 * s3 - s2 * s2)) / det,
  ];
}

const add = (a, b) => a.map((v, i) => v + b[i]);

function fit(pieces, sums) {
  const x0 = Math.min(...pieces.map(p => p.x0)), x1 = Math.max(...pieces.map(p => p.x1)), o = (x0 + x1) / 200;
  const q = parabola(sums, o);
  if (!q) return null;
  const half = (x1 - x0) / 200, depth = Math.abs(q[2]) * half * half;
  // engraved slurs are a little flatter in the middle than a parabola, the more so the deeper they are
  const allowed = 1.3 + depth * .1;
  // most sets are wrong by far, which the sums tell without a look at every column
  const c0 = q[0] - q[1] * o + q[2] * o * o, c1 = q[1] - 2 * q[2] * o, c2 = q[2];
  if ((sums[8] - c0 * sums[5] - c1 * sums[6] - c2 * sums[7]) / sums[0] > (allowed * 2) ** 2) return null;
  const at = x => { const d = x / 100 - o; return q[0] + q[1] * d + q[2] * d * d; };
  for (const p of pieces) {
    let sum = 0, n = 0;
    for (const [x, y, lined] of p.pts) { const off = Math.abs(at(x * 100) - y); sum += lined ? Math.max(0, off - 2) : off; n++; }
    if (sum / n > allowed) return null;
  }
  return { x0, x1, at, depth, up: q[2] > 0, steepest: (Math.abs(q[1]) + 2 * Math.abs(q[2]) * half) / 100 };
}

/** How far a curve goes on beyond its inked end (dir -1 or 1) as a thin grey line. */
function fading(st, f, dir) {
  const { w, strip: { gray }, onLine } = st;
  let x = dir > 0 ? f.x1 : f.x0, y = Math.round(f.at(x)), end = x;
  for (let n = 0; n < SP * 1.5; n++) {
    x += dir;
    if (x < 1 || x >= w - 1 || y < 8 || y > HEIGHT - 9 || onLine[y]) break;
    y = [y, y - 1, y + 1].reduce((a, b) => gray[b * w + x] < gray[a * w + x] - 2 ? b : a);
    const g = gray[y * w + x];
    if (g > 225 || gray[(y - 7) * w + x] < g + 20 || gray[(y + 7) * w + x] < g + 20) break;
    end = x;
  }
  return end;
}

/**
 * Thin curves of any slope, widest first: { x0, x1, up (bulging upwards), at: x -> row, near0, near1 }. near0 and
 * near1 are the ends in front of a note head the curve seems to run through there, tip0 and tip1 the ends with the
 * part too thin and pale to be ink.
 * The pieces a curve is broken into are joined where one parabola runs through them all and everything between
 * them is ink as well.
 */
export function traceCurves(st) {
  const { w, ink, onLine } = st;
  const signs = st.events.filter(e => e.kind === 'note' && e.acc);
  const inSign = p => signs.some(e => p.x0 > e.x - SP * 2.2 && p.x1 < e.x - SP * .5 && p.rows.every(([top, bottom]) => top > e.y - SP * 1.7 && bottom < e.y + SP * 1.7));
  const pieces = strokes(st, strokeMask(st)).filter(p => !inSign(p)).map(p => measure(p, onLine)).sort((a, b) => a.x0 - b.x0);
  const inked = (x, y) => { const r = Math.round(y); return r > 0 && r < HEIGHT - 1 && (ink[r * w + x] || ink[(r - 1) * w + x] || ink[(r + 1) * w + x]); };
  // a thin line just there is the curve itself, lost to one of the clean-ups before
  const thin = (x, y) => { let n = 0; for (let v = Math.round(y) - 6; v <= y + 6; v++) n += ink[v * w + x] ?? 0; return n < SP * .4; };
  const bridged = (f, xa, xb) => {
    let blank = 0, blind = 0;
    for (let x = xa; x <= xb; x++) {
      const y = f.at(x);
      if (!inked(x, y)) blank++; else if (!onLine[Math.round(y)] && !thin(x, y)) blind++;
    }
    return blank <= 1 + (xb - xa) * .08 && blind <= BLIND_GAP;
  };
  const found = [];
  const used = new Set();
  for (const seed of pieces.filter(p => p.x1 - p.x0 >= SEED).sort((a, b) => b.rows.length - a.rows.length)) {
    if (used.has(seed)) continue;
    let set = [seed], sums = seed.s, f = fit(set, sums);
    if (!f) continue;
    for (let grown = true; grown;) {
      grown = false;
      const near = [];
      for (const p of pieces) {
        if (p.x0 > f.x1 + MAX_GAP) break;
        const gap = p.x0 > f.x1 - 3 ? p.x0 - f.x1 : p.x1 < f.x0 + 3 ? f.x0 - p.x1 : Infinity;
        if (gap <= MAX_GAP && !set.includes(p)) near.push({ p, gap });
      }
      for (const { p } of near.sort((a, b) => a.gap - b.gap)) {
        const next = fit([...set, p], add(sums, p.s));
        if (!next || !(p.x0 > f.x1 - 3 ? bridged(next, f.x1 + 1, p.x0 - 1) : bridged(next, p.x1 + 1, f.x0 - 1))) continue;
        set = [...set, p]; sums = add(sums, p.s); f = next; grown = true;
        break;
      }
    }
    // a scrap behind the note head a curve ends at is no part of it
    set.sort((a, b) => a.x0 - b.x0);
    const whole = set.length, { at } = f;
    const scrap = (p, xa, xb) => { let n = 0; for (let x = xa + 1; x < xb; x++) if (!onLine[Math.round(at(x))]) n++; return p.rows.length < Math.min(n, SP * .5); };
    while (set.length > 1 && scrap(set[0], set[0].x1, set[1].x0)) set.shift();
    while (set.length > 1 && scrap(set.at(-1), set.at(-2).x1, set.at(-1).x0)) set.pop();
    if (set.length < whole) f = fit(set, set.map(p => p.s).reduce(add));
    if (!f) continue;
    const width = f.x1 - f.x0, seen = set.reduce((n, p) => n + p.rows.length, 0);
    if (width < SP * 1.3 || f.depth < SP * .17 || f.depth > width * .65 || f.steepest > 3.2 || seen < width * .4) continue;
    // a piece lying on a staff line nearly all the way is what is left of the line
    if (set.reduce((n, p) => n + p.pts.filter(t => !t[2]).length, 0) < width * .12) continue;
    for (const p of set) used.add(p);
    // what goes on behind a head near the end may be part of another sign
    let near0 = f.x0, near1 = f.x1;
    for (const e of st.events) {
      if (e.kind !== 'note') continue;
      let xa = 0, xb = 0;
      for (let x = Math.ceil(e.x - RX); x <= e.x + RX; x++) if (((x - e.x) / RX) ** 2 + ((f.at(x) - e.y) / RY) ** 2 <= 1) { xa ||= x; xb = x; }
      if (!xa) continue;
      if (xb > f.x0 && xa < f.x0 + SP * 1.5) near0 = Math.max(near0, xb + 1);
      if (xa < f.x1 && xb > f.x1 - SP * 1.5) near1 = Math.min(near1, xa - 1);
    }
    if (near1 - near0 < SP) { near0 = f.x0; near1 = f.x1; }
    found.push({ x0: f.x0, x1: f.x1, near0, near1, tip0: fading(st, f, -1), tip1: fading(st, f, 1), up: f.up, at: f.at });
  }
  return found.sort((a, b) => b.x1 - b.x0 - a.x1 + a.x0);
}
