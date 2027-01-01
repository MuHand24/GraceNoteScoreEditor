// Triplet detection on one flattened staff strip (staff spacing = SP). Pure; no dependencies.
import { SP, MID, HEIGHT } from './staff-lines.js';
import { findBeams } from './staff-symbols.js';
import { components } from './image.js';
import { findThrees } from './staff-three.js';

const TOP = MID - 2 * SP, BOTTOM = MID + 2 * SP;
const BEATS = { w: 4, h: 2, q: 1, e: .5, s: .25, t: .125 };
const EPS = 1e-6;
const cx = b => (b.x0 + b.x1) / 2, cy = b => (b.y0 + b.y1) / 2;

const writtenBeats = e => BEATS[e.dur] * [1, 1.5, 1.75][e.dots || 0];
const isTripletLength = len => {
  if (len <= 0) return false;
  const r = Math.log2(len / 3);
  return Number.isFinite(r) && Math.abs(r - Math.round(r)) < EPS;
};

/* ---------- bracket, beam and arc helpers ---------- */

/** Ink check for thin bracket lines outside the staff (slightly lighter threshold for blurred/hairline strokes). */
function bracketInk(st, x, y) {
  if (x < 0 || x >= st.w || y < 0 || y >= HEIGHT) return 0;
  const k = y * st.w + x;
  if (st.clean[k]) return 1;
  if (st.strip?.gray && (y < TOP - 3 || y > BOTTOM + 3)) return st.strip.gray[k] < 185 ? 1 : 0;
  return 0;
}

function vRunAt(st, x, y) {
  if (!bracketInk(st, x, y)) return null;
  let a = y, b = y;
  while (a > 0 && bracketInk(st, x, a - 1)) a--;
  while (b < HEIGHT - 1 && bracketInk(st, x, b + 1)) b++;
  return { a, b, len: b - a + 1 };
}

/** Trace one arm of a triplet bracket outward from candidate `b` (`dir` = -1 left, +1 right). */
function traceArm(st, b, dir, above) {
  const dirY = above ? 1 : -1;
  const midY = cy(b);
  const yLo = Math.max(1, Math.round(b.y0 - SP * .35)), yHi = Math.min(HEIGHT - 2, Math.round(b.y1 + SP * .35));

  // Find starting thin stroke just outside b.
  let sx = -1, sy = -1;
  for (let d = 2; d <= Math.round(SP * 1.4) && sx < 0; d++) {
    const x = dir < 0 ? b.x0 - d : b.x1 - 1 + d;
    if (x < 1 || x >= st.w - 1) break;
    let bestY = -1, bestDist = Infinity;
    for (let y = yLo; y <= yHi; y++) {
      if (!bracketInk(st, x, y)) continue;
      const r = vRunAt(st, x, y);
      if (r.len <= SP * .4) {
        const yc = (r.a + r.b) / 2, dist = Math.abs(yc - midY);
        if (dist < bestDist) { bestDist = dist; bestY = yc; }
      }
      y = r.b;
    }
    if (bestY >= 0) { sx = x; sy = bestY; }
  }
  if (sx < 0) return null;

  const checkHook = (x, curY) => {
    for (let dx = 0; dx <= 2; dx++) {
      const hx = x + dir * dx;
      if (hx < 0 || hx >= st.w) continue;
      // Find contiguous vertical ink starting near curY going in dirY (allow 1-px gap).
      let start = -1;
      for (let off = -2; off <= 3; off++) {
        const y = Math.round(curY + dirY * off);
        if (bracketInk(st, hx, y)) { start = y; break; }
      }
      if (start < 0) continue;
      let back = start, fwd = start, miss = 0;
      while (back - dirY >= 0 && back - dirY < HEIGHT && bracketInk(st, hx, back - dirY)) back -= dirY;
      while (fwd + dirY >= 0 && fwd + dirY < HEIGHT) {
        if (bracketInk(st, hx, fwd + dirY)) { fwd += dirY; miss = 0; }
        else if (miss < 1 && fwd + 2 * dirY >= 0 && fwd + 2 * dirY < HEIGHT && bracketInk(st, hx, fwd + 2 * dirY)) { fwd += dirY; miss++; }
        else break;
      }
      const toward = (fwd - curY) * dirY, away = (curY - back) * dirY;
      if (toward >= SP * .25 && toward <= SP * 1.65 && away <= SP * .25) {
        return { x: hx, y: curY, tipY: fwd, len: toward };
      }
    }
    return null;
  };

  let curY = sy, gap = 0, hook = null;
  const pts = [{ x: sx, y: sy }];
  const maxReach = Math.round(SP * 10);
  for (let step = 1; step <= maxReach; step++) {
    const x = sx + dir * step;
    if (x < 1 || x >= st.w - 1) break;
    // Find nearest vertical ink run near curY.
    let best = null, bestDist = Infinity;
    for (let dy = -3; dy <= 3; dy++) {
      const y = Math.round(curY) + dy;
      if (y < 0 || y >= HEIGHT || !bracketInk(st, x, y)) continue;
      const r = vRunAt(st, x, y);
      const dist = Math.abs((r.a + r.b) / 2 - curY);
      if (dist < bestDist) { bestDist = dist; best = r; }
    }
    if (!best) {
      if (++gap > 3) break;
      continue;
    }
    const toward = dirY > 0 ? best.b - curY : curY - best.a;
    const away = dirY > 0 ? curY - best.a : best.b - curY;
    if (toward >= SP * .25 && toward <= SP * 1.65 && away <= SP * .25 && pts.length >= SP * .4) {
      hook = { x, y: curY, tipY: dirY > 0 ? best.b : best.a, len: toward };
      // Advance to the outer edge of the hook if it is 2-3 px wide.
      for (let k = 1; k <= 3; k++) {
        const h2 = checkHook(x + dir * k, curY);
        if (h2 && h2.x === x + dir * k) hook = h2; else break;
      }
      break;
    }
    if (best.len <= SP * .42) {
      curY = (best.a + best.b) / 2;
      pts.push({ x, y: curY });
      gap = 0;
    } else break;
  }

  const last = pts[pts.length - 1];
  if (!hook) hook = checkHook(last.x, last.y) || checkHook(last.x - dir, last.y);
  if (!hook) return null;

  const span = Math.abs(hook.x - sx);
  if (span < SP * .4) return null;
  const slope = (hook.y - sy) / (hook.x - sx);
  if (Math.abs(slope) > .45) return null;
  // Straightness check.
  for (const p of pts) {
    const expY = sy + slope * (p.x - sx);
    if (Math.abs(p.y - expY) > SP * .35) return null;
  }
  return { sx, sy, hook, pts };
}

/** Detect a triplet bracket (left + right arms with hooks pointing toward the notes) flanking `b`. */
function findBracket(st, b, above) {
  const L = traceArm(st, b, -1, above), R = traceArm(st, b, 1, above);
  if (!L || !R) return null;
  const xL = L.hook.x, yL = L.hook.y, xR = R.hook.x, yR = R.hook.y;
  if (xR - xL < SP * 1.5) return null;
  const slope = (yR - yL) / (xR - xL);
  if (Math.abs(slope) > .40) return null;
  const yMid = yL + slope * (cx(b) - xL);
  const bh = b.y1 - b.y0;
  if (Math.abs(yMid - cy(b)) > Math.max(SP * .7, bh * .65)) return null;
  if (Math.abs(L.sy - (yL + slope * (L.sx - xL))) > SP * .6) return null;
  if (Math.abs(R.sy - (yL + slope * (R.sx - xL))) > SP * .6) return null;
  return {
    xL, yL, xR, yR, hookL: L.hook, hookR: R.hook, above,
    yMin: Math.min(yL, yR, L.hook.tipY, R.hook.tipY, b.y0),
    yMax: Math.max(yL, yR, L.hook.tipY, R.hook.tipY, b.y1),
  };
}

/** True if `b` sits underneath a continuous horizontal line of an ending (volta) bracket. */
function isEndingNumber(st, b) {
  if (cy(b) > TOP) return false;
  const y0 = Math.max(0, Math.round(b.y0 - SP * 1.8));
  const y1 = Math.max(0, Math.round(b.y0));
  for (let y = y0; y <= y1; y++) {
    // Look for a continuous horizontal bar spanning from left of b.x0 to well right of b.x1.
    let miss = 0, runL = 0, runR = 0;
    const xStart = Math.max(0, Math.round(b.x0 - SP * .5));
    const xEnd = Math.min(st.w - 1, Math.round(b.x1 + SP * 2.5));
    let ok = true;
    for (let x = xStart; x <= xEnd; x++) {
      if (bracketInk(st, x, y) || bracketInk(st, x, y + 1)) { miss = 0; if (x < b.x0) runL++; if (x > b.x1) runR++; }
      else if (++miss > 2) { ok = false; break; }
    }
    if (!ok || runR < SP * 2) continue;
    // Check for a downward vertical hook to the left of b.
    let lx = xStart;
    while (lx > 0 && (bracketInk(st, lx - 1, y) || bracketInk(st, lx - 1, y + 1))) lx--;
    for (let hx = Math.max(0, lx - 2); hx <= Math.min(b.x0, lx + 4); hx++) {
      let down = 0;
      for (let t = y; t < Math.min(TOP, y + SP * 2.2); t++) {
        if (bracketInk(st, hx, t) || bracketInk(st, hx + 1, t)) down++;
        else if (down > 0) break;
      }
      if (down >= SP * .8) return true;
    }
  }
  return false;
}

/** True if the figure `b` is part of printed text (chord symbol, fingering, verse number "3."). */
function isTextLookalike(st, b, above, hasBracket) {
  if (hasBracket) return false;
  const bh = b.y1 - b.y0;
  const sideOk = o => above ? o.y1 <= TOP + SP * .45 : o.y0 >= BOTTOM - SP * .45;
  for (const o of st.blobs) {
    const obw = o.x1 - o.x0, obh = o.y1 - o.y0;
    // a piece that is, or holds, the figure itself
    if (o.x0 < b.x1 - 2 && o.x1 > b.x0 + 2 && o.y0 < b.y1 && o.y1 > b.y0) continue;
    if (!sideOk(o)) continue;
    // A period immediately after "3" at its baseline ("3." in endings or verse numbers).
    if (o.x0 >= b.x1 - 1 && o.x0 - b.x1 < SP * .6 && obw < SP * .45 && obh < SP * .45 &&
      o.y0 >= b.y0 + bh * .45 && o.y1 <= b.y1 + SP * .3) return true;
    // a letter or digit close beside it, on the same line of print
    if (obh < bh * .6 || obh > bh * 1.6 || obw < SP * .3 || obw > SP * 2.4) continue;
    if (Math.abs(cy(o) - cy(b)) > bh * .35) continue;
    if (Math.max(o.x0 - b.x1, b.x0 - o.x1) < SP * .8) return true;
  }
  return false;
}

/** Group beamed stems in `events` into connected beam groups. */
function beamGroups(st, events) {
  const beams = st.beams ?? findBeams(st.clean, st.w, st.stems ?? []);
  const byStem = new Map();
  for (const e of events) if (e.stem) byStem.set(e.stem, e);
  const segs = beams.filter(({ a, b }) => byStem.has(a.stem) || byStem.has(b.stem));
  const used = new Set();
  const groups = [];
  for (const seg of segs) {
    if (used.has(seg)) continue;
    const into = seg.into;
    const stems = new Set([seg.a.stem, seg.b.stem]);
    const tips = [seg.a, seg.b];
    used.add(seg);
    let grew = true;
    while (grew) {
      grew = false;
      for (const s of segs) {
        if (used.has(s) || s.into !== into) continue;
        if (stems.has(s.a.stem) || stems.has(s.b.stem)) {
          used.add(s);
          stems.add(s.a.stem); stems.add(s.b.stem);
          tips.push(s.a, s.b);
          grew = true;
        }
      }
    }
    const beamed = events.filter(e => e.stem && stems.has(e.stem));
    if (beamed.length < 2) continue;
    const x0 = beamed[0].x, x1 = beamed[beamed.length - 1].x;
    // Include any rest strictly inside the beam span.
    const groupEvents = events.filter(e => (e.stem && stems.has(e.stem)) || (e.kind === 'rest' && e.x > x0 && e.x < x1));
    tips.sort((p, q) => p.x - q.x);
    const t0 = tips[0], t1 = tips[tips.length - 1];
    groups.push({ events: groupEvents, into, x0: t0.x, y0: t0.y, x1: t1.x, y1: t1.y });
  }
  return groups;
}

/** Find a beam group that candidate `b` is centred on (on the beam side). */
function matchBeamGroup(groups, b, above) {
  const bx = cx(b), by = cy(b);
  let best = null, bestDist = Infinity;
  for (const g of groups) {
    if (above !== (g.into === 1)) continue;
    if (g.events.length < 2 || g.events.length > 4) continue;
    const len = g.events.reduce((s, e) => s + writtenBeats(e), 0);
    if (!isTripletLength(len)) continue;
    const ex0 = g.events[0].x, ex1 = g.events[g.events.length - 1].x;
    if (bx < ex0 - SP * .2 || bx > ex1 + SP * .2) continue;
    const mid = (g.x0 + g.x1) / 2, span = Math.max(SP, g.x1 - g.x0);
    const dx = Math.abs(bx - mid);
    if (dx > Math.max(SP * 1.0, span * .3)) continue;
    const beamY = g.y0 + (g.y1 - g.y0) * (bx - g.x0) / Math.max(1, g.x1 - g.x0);
    const dy = above ? beamY - by : by - beamY;
    if (dy < SP * .15 || dy > SP * 3.0) continue;
    if (dx < bestDist) { bestDist = dx; best = g.events; }
  }
  return best;
}

/** Find a run of 2 or 3 successive events centred on `b` whose written length is 3 * 2^k. */
function matchEventRun(events, b) {
  const bx = cx(b);
  let best = null, bestScore = Infinity;
  for (const size of [3, 2]) {
    for (let i = 0; i + size <= events.length; i++) {
      const g = events.slice(i, i + size);
      const len = g.reduce((s, e) => s + writtenBeats(e), 0);
      if (!isTripletLength(len)) continue;
      const x0 = g[0].x, x1 = g[size - 1].x, span = Math.max(SP, x1 - x0);
      if (bx <= x0 - SP * .15 || bx >= x1 + SP * .15) continue;
      const mid = (x0 + x1) / 2, dx = Math.abs(bx - mid);
      const tol = Math.max(SP * .95, span * (size === 2 ? .36 : .28));
      if (dx > tol) continue;
      // Slightly prefer 3-event runs over 2-event runs on ties.
      const score = dx + (size === 2 ? SP * .15 : 0);
      if (score < bestScore) { bestScore = score; best = g; }
    }
  }
  return best;
}

/** Find thin arc components in `st.arcs` that belong to a triplet `3` (gap arc or slur-like tuplet arc). */
function findTupletArc(st, b, group, above) {
  if (!st.arcs || !group.length) return null;
  const x0 = Math.max(0, Math.floor(group[0].x - SP * .9));
  const x1 = Math.min(st.w, Math.ceil(group[group.length - 1].x + SP * .9));
  const y0 = Math.max(0, Math.floor(b.y0 - SP * 1.4));
  const y1 = Math.min(HEIGHT, Math.ceil(b.y1 + SP * 1.4));
  const cw = x1 - x0, ch = y1 - y0;
  if (cw < SP || ch < 4) return null;
  const crop = new Uint8Array(cw * ch);
  for (let y = 0; y < ch; y++) for (let x = 0; x < cw; x++) crop[y * cw + x] = st.arcs[(y0 + y) * st.w + (x0 + x)];
  // Exclude the "3" blob itself so it does not look like an arc.
  if (b.pixels) {
    for (let i = 0; i < b.pixels.length; i++) {
      const p = b.pixels[i], px = p % st.w - x0, py = (p - p % st.w) / st.w - y0;
      if (px >= 0 && px < cw && py >= 0 && py < ch) crop[py * cw + px] = 0;
    }
  }
  const comps = components({ width: cw, height: ch, data: crop });
  const bx = cx(b) - x0;
  const hits = [];
  for (const c of comps) {
    const bw = c.x1 - c.x0, bh = c.y1 - c.y0;
    if (bw < SP * .8 || c.area > bw * SP * .45 || bh > SP * 1.6) continue;
    // Either spans over/under the 3, or flanks one side of the 3.
    const spans = c.x0 < bx - SP * .4 && c.x1 > bx + SP * .4 && bw >= SP * 1.5;
    const flanksL = c.x1 <= b.x0 - x0 + SP * .6 && c.x1 >= b.x0 - x0 - SP * 1.2;
    const flanksR = c.x0 >= b.x1 - x0 - SP * .6 && c.x0 <= b.x1 - x0 + SP * 1.2;
    if (spans || flanksL || flanksR) hits.push({ x0: c.x0 + x0, y0: c.y0 + y0, x1: c.x1 + x0, y1: c.y1 + y0, cw, ox: x0, oy: y0, pixels: c.pixels });
  }
  if (!hits.length) return null;
  const hasSpan = hits.some(h => h.x0 < cx(b) - SP * .4 && h.x1 > cx(b) + SP * .4);
  const hasL = hits.some(h => h.x1 <= b.x0 + SP * .6);
  const hasR = hits.some(h => h.x0 >= b.x1 - SP * .6);
  if (!hasSpan && !(hasL && hasR)) return null;
  return { above, parts: hits };
}

/** Collapse chord heads on the same stem / column if `events` was not pre-collapsed. */
function collapseChords(events) {
  const out = [];
  for (const e of events) {
    const prev = out[out.length - 1];
    if (prev && prev.kind === 'note' && e.kind === 'note' && (e.stem && e.stem === prev.stem || Math.abs(e.x - prev.x) < SP * .7)) {
      if (e.y < prev.y) out[out.length - 1] = e;
      continue;
    }
    out.push(e);
  }
  return out;
}

/** Pick non-overlapping candidates, preferring subsets that sum to `beats`, then bracketed/beamed ones. */
function resolveOverlaps(cands, rawBeats, beats) {
  if (cands.length <= 1) return cands;
  const overlaps = (a, b) => a.events.some(e => b.events.includes(e));
  const weight = c => (c.bracket ? 4 : c.beamed ? 2 : 1) + c.score;
  // Small number of candidates per measure (typically 1-4): enumerate non-overlapping subsets.
  const list = [...cands].sort((a, b) => b.score - a.score).slice(0, 10);
  let best = [], bestExact = false, bestScore = -1;
  const pick = (i, cur, reduction) => {
    if (i === list.length) {
      if (!cur.length) return;
      const exact = beats > 0 && Math.abs(rawBeats - reduction - beats) < EPS;
      const sc = cur.reduce((s, c) => s + weight(c), 0);
      if ((exact && !bestExact) || (exact === bestExact && sc > bestScore)) {
        bestExact = exact; bestScore = sc; best = cur.slice();
      }
      return;
    }
    pick(i + 1, cur, reduction);
    if (!cur.some(o => overlaps(o, list[i]))) {
      cur.push(list[i]);
      pick(i + 1, cur, reduction + list[i].written / 3);
      cur.pop();
    }
  };
  pick(0, [], 0);
  return best;
}

/** Where a figure 3 could stand: over the middle of any run of events that can make a triplet. Merged [from, to]. */
function searchWindows(events, from, to) {
  const spans = [];
  for (let i = 0; i < events.length; i++) for (let size = 2; size <= 4 && i + size <= events.length; size++) {
    const g = events.slice(i, i + size);
    if (!isTripletLength(g.reduce((s, e) => s + writtenBeats(e), 0))) continue;
    const x0 = g[0].x, x1 = g[size - 1].x, mid = (x0 + x1) / 2, tol = Math.max(SP * 1.3, (x1 - x0) * .36);
    spans.push([Math.max(from, mid - tol), Math.min(to, mid + tol)]);
  }
  const out = [];
  for (const [a, b] of spans.sort((p, q) => p[0] - q[0])) {
    const last = out[out.length - 1];
    if (last && a <= last[1]) last[1] = Math.max(last[1], b); else if (b > a) out.push([a, b]);
  }
  return out;
}

// How much a figure looks like a 3 (1 = exactly). SURE counts where it stands. PROBABLE needs a second witness:
// its bracket or beam, or else that it makes the measure right (and is then marked as doubtful).
const SURE = .78, PROBABLE = .68, CLEAR = .82;
const DOUBT = 'triplet here is uncertain, check it', MAYBE = 'this measure may contain a triplet, check it';

/**
 * Find triplets in one measure segment `(from, to)` expecting `beats` beats.
 * Returns an Array of `{ events, x, bracket, arc, blob, above, doubt }` with `.doubts = [{ x, text }]`.
 */
export function findTriplets(st, { from, to, beats, events: given } = {}) {
  const events = given ?? collapseChords((st.events ?? []).filter(e => e.x > from && e.x < to));
  const out = [];
  out.doubts = [];
  if (events.length < 2) return out;

  const groups = beamGroups(st, events);
  const firstEventX = events[0].x, lastEventX = events[events.length - 1].x;
  const sure = [], probable = [];

  const figures = searchWindows(events, from, to).flatMap(([a, b]) => findThrees(st, a, b));
  for (const b of figures) {
    const bx = cx(b), above = cy(b) < MID;
    if (b.score < PROBABLE || bx < from || bx > to) continue;
    // Measure numbers sit at the left end of a line, before the first event.
    if (bx < firstEventX - SP * .15 || bx > lastEventX + SP * .15) continue;
    // Not inside an ending bracket.
    if (isEndingNumber(st, b)) continue;

    const bracket = findBracket(st, b, above);
    if (isTextLookalike(st, b, above, !!bracket)) continue;
    const beamEvt = !bracket ? matchBeamGroup(groups, b, above) : null;
    const group = bracket ? events.filter(e => e.x >= bracket.xL - SP * .5 && e.x <= bracket.xR + SP * .5)
      : beamEvt ?? matchEventRun(events, b);
    if (!group || group.length < 2) continue;

    const written = group.reduce((s, e) => s + writtenBeats(e), 0);
    if (!isTripletLength(written)) continue;

    const arc = !bracket ? findTupletArc(st, b, group, above) : null;
    (b.score >= SURE || bracket || beamEvt ? sure : probable).push({ events: group, x: bx, written, bracket, arc, beamed: !!beamEvt, blob: b, above, score: b.score });
  }

  const rawBeats = events.reduce((s, e) => s + writtenBeats(e), 0);
  const exactly = list => beats > 0 && list.length > 0 && Math.abs(rawBeats - list.reduce((s, c) => s + c.written / 3, 0) - beats) < EPS;
  const alreadyRight = beats > 0 && Math.abs(rawBeats - beats) < EPS;
  let chosen = resolveOverlaps(sure, rawBeats, beats), unsure = false;
  if (!alreadyRight && !exactly(chosen) && probable.length) {
    const more = resolveOverlaps([...sure, ...probable], rawBeats, beats);
    if (exactly(more)) { chosen = more; unsure = true; }
  }

  if (chosen.length) {
    const exact = exactly(chosen);
    for (const c of chosen) {
      // in a measure already right only a bracket can still speak for a triplet
      if (!exact && alreadyRight && !c.bracket) {
        // a clear figure that the arithmetic speaks against is not passed over in silence
        if (c.score >= CLEAR) out.doubts.push({ x: c.x, text: MAYBE });
        continue;
      }
      const doubt = !exact || (unsure && probable.includes(c)) ? DOUBT : null;
      out.push({ events: c.events, x: c.x, bracket: c.bracket, arc: c.arc, blob: c.blob, above: c.above, doubt });
      if (doubt) out.doubts.push({ x: c.x, text: doubt });
    }
    return out;
  }

  // No 3 in print: never mark a triplet, but flag if the measure is too long by one group of 3 equal neighbouring notes.
  if (beats > 0 && rawBeats > beats + EPS) {
    const excess = rawBeats - beats;
    for (let i = 0; i + 2 < events.length; i++) {
      const a = events[i], b = events[i + 1], c = events[i + 2];
      if (a.kind !== 'note' || b.kind !== 'note' || c.kind !== 'note') continue;
      if (a.dur !== b.dur || b.dur !== c.dur || a.dots || b.dots || c.dots) continue;
      const d = writtenBeats(a);
      if (isTripletLength(3 * d) && Math.abs(d - excess) < EPS) {
        out.doubts.push({ x: b.x, text: MAYBE });
        break;
      }
    }
  }
  return out;
}
