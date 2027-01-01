// Triplet detection on one flattened staff strip (staff spacing = SP). Pure; no dependencies.
import { SP, MID, HEIGHT } from './staff-lines.js';
import { findBeams } from './staff-symbols.js';
import { components } from './image.js';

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

/* ---------- shape test for "3" ---------- */

const SHEARS = [0, -.12, -.22, -.32, -.42, -.52, .05];

/** Extract pixel coordinates relative to b's top-left corner, plus mean y and covariance shear. */
function extractPixels(clean, w, b) {
  const bw = b.x1 - b.x0, bh = b.y1 - b.y0;
  if (bh < 10 || bh > 40 || bw < 5 || bw > bh * 1.25) return null;
  const xs = [], ys = [];
  if (b.pixels && b.pixels.length) {
    for (let i = 0; i < b.pixels.length; i++) {
      const p = b.pixels[i], x = p % w, y = (p - x) / w;
      xs.push(x - b.x0);
      ys.push(y - b.y0);
    }
  } else {
    for (let y = b.y0; y < b.y1; y++) for (let x = b.x0; x < b.x1; x++) {
      if (clean[y * w + x]) { xs.push(x - b.x0); ys.push(y - b.y0); }
    }
  }
  const n = xs.length;
  if (n < 16) return null;
  let mx = 0, my = 0;
  for (let i = 0; i < n; i++) { mx += xs[i]; my += ys[i]; }
  mx /= n; my /= n;
  let cov = 0, vary = 0;
  for (let i = 0; i < n; i++) { const dy = ys[i] - my; cov += (xs[i] - mx) * dy; vary += dy * dy; }
  const rawCovShear = vary > 0 ? cov / vary : 0;
  const covShear = Math.max(-.55, Math.min(.05, rawCovShear));
  return { xs, ys, n, my, covShear, rawCovShear };
}

/** De-slant pixels uniformly row-by-row by `shear` so horizontal runs and topology stay intact. */
function shearGrid({ xs, ys, n, my }, shear) {
  let ux0 = Infinity, ux1 = -Infinity, uy0 = Infinity, uy1 = -Infinity;
  const uxs = new Int32Array(n), uys = new Int32Array(n);
  for (let i = 0; i < n; i++) {
    const ux = Math.round(xs[i] - shear * (ys[i] - my)), uy = ys[i];
    uxs[i] = ux; uys[i] = uy;
    if (ux < ux0) ux0 = ux; if (ux > ux1) ux1 = ux;
    if (uy < uy0) uy0 = uy; if (uy > uy1) uy1 = uy;
  }
  const W = ux1 - ux0 + 1, H = uy1 - uy0 + 1;
  const grid = new Uint8Array(W * H);
  let inkCount = 0;
  for (let i = 0; i < n; i++) {
    const k = (uys[i] - uy0) * W + (uxs[i] - ux0);
    if (!grid[k]) { grid[k] = 1; inkCount++; }
  }
  return { grid, W, H, fill: inkCount / (W * H) };
}

/** Measure topological and geometric features of a de-slanted W x H binary grid. */
function analyzeGrid(grid, W, H) {
  const PW = W + 2, PH = H + 2;
  const vis = new Uint8Array(PW * PH);
  const stack = new Int32Array(PW * PH);
  const isInk = (x, y) => x >= 1 && x <= W && y >= 1 && y <= H && grid[(y - 1) * W + (x - 1)];
  let top = 0;
  vis[0] = 1; stack[top++] = 0;
  while (top) {
    const p = stack[--top], x = p % PW, y = (p - x) / PW;
    if (x > 0 && !vis[p - 1] && !isInk(x - 1, y)) { vis[p - 1] = 1; stack[top++] = p - 1; }
    if (x + 1 < PW && !vis[p + 1] && !isInk(x + 1, y)) { vis[p + 1] = 1; stack[top++] = p + 1; }
    if (y > 0 && !vis[p - PW] && !isInk(x, y - 1)) { vis[p - PW] = 1; stack[top++] = p - PW; }
    if (y + 1 < PH && !vis[p + PW] && !isInk(x, y + 1)) { vis[p + PW] = 1; stack[top++] = p + PW; }
  }
  const holes = [];
  for (let y = 1; y <= H; y++) for (let x = 1; x <= W; x++) {
    const p0 = y * PW + x;
    if (vis[p0] || isInk(x, y)) continue;
    let cnt = 0, hx0 = x, hx1 = x, hy0 = y, hy1 = y;
    top = 0; vis[p0] = 1; stack[top++] = p0;
    while (top) {
      const p = stack[--top], px = p % PW, py = (p - px) / PW;
      cnt++;
      if (px < hx0) hx0 = px; if (px > hx1) hx1 = px;
      if (py < hy0) hy0 = py; if (py > hy1) hy1 = py;
      if (px > 1 && !vis[p - 1] && !isInk(px - 1, py)) { vis[p - 1] = 1; stack[top++] = p - 1; }
      if (px < W && !vis[p + 1] && !isInk(px + 1, py)) { vis[p + 1] = 1; stack[top++] = p + 1; }
      if (py > 1 && !vis[p - PW] && !isInk(px, py - 1)) { vis[p - PW] = 1; stack[top++] = p - PW; }
      if (py < H && !vis[p + PW] && !isInk(px, py + 1)) { vis[p + PW] = 1; stack[top++] = p + PW; }
    }
    if (cnt >= 4 && hx1 - hx0 >= 1 && hy1 - hy0 >= 1) holes.push(cnt);
  }

  const leftX = new Int32Array(H).fill(W), rightX = new Int32Array(H).fill(-1);
  const topY = new Int32Array(W).fill(H), botY = new Int32Array(W).fill(-1);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    if (!grid[y * W + x]) continue;
    if (x < leftX[y]) leftX[y] = x;
    if (x > rightX[y]) rightX[y] = x;
    if (y < topY[x]) topY[x] = y;
    if (y > botY[x]) botY[x] = y;
  }

  const bandExtents = (ya, yb) => {
    let minL = W, maxR = -1, maxSpan = 0;
    for (let y = ya; y <= yb; y++) {
      if (rightX[y] < 0) continue;
      if (leftX[y] < minL) minL = leftX[y];
      if (rightX[y] > maxR) maxR = rightX[y];
      const sp = rightX[y] - leftX[y] + 1;
      if (sp > maxSpan) maxSpan = sp;
    }
    return { minL, maxR, maxSpan };
  };
  const topB = bandExtents(0, Math.max(1, Math.floor(H * .26)));
  const midB = bandExtents(Math.floor(H * .34), Math.min(H - 1, Math.ceil(H * .66)));
  const botB = bandExtents(Math.min(H - 2, Math.floor(H * .74)), H - 1);

  const floodFrom = startX => {
    const out = new Uint8Array(W * H);
    top = 0;
    for (let y = 0; y < H; y++) {
      const k = y * W + startX;
      if (!grid[k]) { out[k] = 1; stack[top++] = k; }
    }
    while (top) {
      const p = stack[--top], x = p % W, y = (p - x) / W;
      if (x > 0 && !out[p - 1] && !grid[p - 1]) { out[p - 1] = 1; stack[top++] = p - 1; }
      if (x + 1 < W && !out[p + 1] && !grid[p + 1]) { out[p + 1] = 1; stack[top++] = p + 1; }
      if (y > 0 && !out[p - W] && !grid[p - W]) { out[p - W] = 1; stack[top++] = p - W; }
      if (y + 1 < H && !out[p + W] && !grid[p + W]) { out[p + W] = 1; stack[top++] = p + W; }
    }
    return out;
  };
  const leftOpen = floodFrom(0), rightOpen = floodFrom(W - 1);

  const yA = Math.floor(H * .14), yB = Math.ceil(H * .86) - 1;
  let rightMiss = 0;
  for (let y = yA; y <= yB; y++) if (rightX[y] < W * .48) rightMiss++;

  const hasAbove = (x, y) => topY[x] < y || (x > 0 && topY[x - 1] < y) || (x + 1 < W && topY[x + 1] < y);
  const hasBelow = (x, y) => botY[x] > y || (x > 0 && botY[x - 1] > y) || (x + 1 < W && botY[x + 1] > y);

  const lobeRight = (ya, yb) => {
    const deepCut = Math.max(2, Math.floor(W * .28));
    let maxR = -1, ok = 0, total = 0, penMid = false, penDeep = false, bayRows = 0;
    for (let y = ya; y <= yb; y++) {
      total++;
      if (rightX[y] > maxR) maxR = rightX[y];
      if (rightX[y] >= W * .55) ok++;
      for (let x = 0; x < Math.floor(W * .48); x++) if (rightOpen[y * W + x]) penMid = true;
      for (let x = 0; x < Math.floor(W * .35); x++) if (rightOpen[y * W + x]) penDeep = true;
      // Right-facing bay depth on this row (e.g. lower half of 2, upper half of 5/S, C, E).
      let rowBay = 0;
      for (let x = W - 1; x >= 0; x--) {
        const k = y * W + x;
        if (rightOpen[k] && !leftOpen[k] && leftX[y] < x && hasAbove(x, y) && hasBelow(x, y)) {
          const depth = W - x;
          if (depth > rowBay) rowBay = depth;
        }
      }
      if (rowBay > deepCut) bayRows++;
    }
    return { maxR, ratio: total ? ok / total : 0, penMid, penDeep, bayRatio: total ? bayRows / total : 0 };
  };
  const upRight = lobeRight(Math.floor(H * .15), Math.floor(H * .38));
  const loRight = lobeRight(Math.ceil(H * .60), Math.min(H - 1, Math.floor(H * .82)));

  const scanBay = (ya, yb) => {
    let bestX = -1, bestY = -1, rows = 0, directOpen = 0;
    for (let y = ya; y <= yb; y++) {
      let rowDeep = -1;
      for (let x = 0; x < W; x++) {
        const k = y * W + x;
        if (leftOpen[k] && !rightOpen[k] && rightX[y] > x && hasAbove(x, y) && hasBelow(x, y)) {
          if (x > rowDeep) rowDeep = x;
        }
      }
      if (rowDeep >= W * .28) rows++;
      if (rowDeep > bestX) { bestX = rowDeep; bestY = y; }
      if (leftX[y] >= W * .34) directOpen++;
    }
    return { bestX, bestY, rows, directOpen };
  };
  const upBay = scanBay(Math.max(1, Math.floor(H * .12)), Math.floor(H * .48));
  const loBay = scanBay(Math.ceil(H * .52), Math.min(H - 2, Math.ceil(H * .88)));

  // Middle waist: leftmost ink of the solid run connected to the right spine (ignores disconnected left hooks like J).
  let minMidLeft = W;
  if (upBay.bestY >= 0 && loBay.bestY > upBay.bestY + 1) {
    for (let y = upBay.bestY + 1; y < loBay.bestY; y++) {
      let x = rightX[y];
      if (x < 0) continue;
      while (x > 0 && grid[y * W + x - 1]) x--;
      if (x < minMidLeft) minMidLeft = x;
    }
  }
  return { holes, topB, midB, botB, rightMiss, upRight, loRight, upBay, loBay, minMidLeft };
}

function strictThreeGrid({ grid, W, H, fill }) {
  if (W < 5 || H < 10 || W > H * .95 || W < H * .32) return false;
  if (fill < .18 || fill > .78) return false;
  const f = analyzeGrid(grid, W, H);
  // 1. No enclosed hole.
  if (f.holes.length) return false;
  // 2. Ink at top, middle and bottom.
  if (f.topB.minL > W * .45 || f.topB.maxR < W * .58 || f.topB.maxSpan < W * .32) return false;
  if (f.botB.minL > W * .45 || f.botB.maxR < W * .58 || f.botB.maxSpan < W * .30) return false;
  if (f.midB.minL > W * .58 || f.midB.maxR < W * .58) return false;
  // 3. Closed right side (no sustained right-facing bay in either lobe).
  if (f.rightMiss > Math.max(1, Math.floor(H * .09))) return false;
  if (f.upRight.penMid || f.upRight.maxR < W * .70 || f.upRight.ratio < .75 || f.upRight.bayRatio >= .5) return false;
  if (f.loRight.penMid || f.loRight.maxR < W * .70 || f.loRight.ratio < .75 || f.loRight.bayRatio >= .5) return false;
  // 4. Two bays open to the left, indenting from top and bottom and separated by a middle waist.
  const minRows = H <= 14 ? 1 : 2;
  if (f.upBay.bestX < W * .30 || f.upBay.rows < minRows || f.upBay.directOpen < 1) return false;
  if (f.loBay.bestX < W * .30 || f.loBay.rows < minRows || f.loBay.directOpen < 1) return false;
  const minIndent = W <= 8 ? 1 : 2;
  if (f.upBay.bestX + 1 - f.topB.minL < minIndent) return false;
  if (f.loBay.bestX + 1 - f.botB.minL < minIndent) return false;
  const bayWall = Math.min(f.upBay.bestX, f.loBay.bestX) + 1;
  if (f.minMidLeft > W * .58 || bayWall - f.minMidLeft < Math.max(2, Math.round(W * .14))) return false;
  return true;
}

/** Relaxed shape check for a figure that narrowly misses `isThree` inside a hooked triplet bracket. */
function nearThreeGrid({ grid, W, H, fill }) {
  if (W < 4 || H < 10 || W > H * 1.05 || W < H * .28) return false;
  if (fill < .15 || fill > .85) return false;
  const f = analyzeGrid(grid, W, H);
  // Allow at most one small enclosed hole (e.g. a pinched lobe on a heavy blurred 3), never two holes or a giant loop.
  if (f.holes.length > 1 || (f.holes.length === 1 && f.holes[0] > Math.max(10, W * H * .08))) return false;
  // Ink present at top, middle and bottom.
  if (f.topB.maxSpan < W * .25 || f.botB.maxSpan < W * .25 || f.midB.maxR < W * .50) return false;
  // Predominantly closed right side (not C, E, 2, 5, 7, S).
  if (f.rightMiss > Math.max(2, Math.floor(H * .18))) return false;
  if (f.upRight.penDeep || f.loRight.penDeep) return false;
  if (f.upRight.maxR < W * .65 || f.loRight.maxR < W * .65) return false;
  // At least one genuine left-open bay (or clear left indentation).
  return f.upBay.bestX >= W * .25 || f.loBay.bestX >= W * .25;
}

function testShears(clean, w, b, check) {
  const px = extractPixels(clean, w, b);
  if (!px || px.rawCovShear > .12) return false;
  for (const s of SHEARS) if (check(shearGrid(px, s))) return true;
  if (!SHEARS.some(s => Math.abs(s - px.covShear) < .04)) {
    if (check(shearGrid(px, px.covShear))) return true;
  }
  return false;
}

/**
 * True if component `b` has the shape of a printed "3": two bays open to the left, closed right side,
 * no enclosed hole, ink at top, middle and bottom; tolerant of italic slant and 1-2 px of noise.
 */
export function isThree(clean, w, b) {
  return testShears(clean, w, b, strictThreeGrid);
}

/** True if component `b` narrowly misses `isThree` while still resembling a 3-like figure. */
export function isNearThree(clean, w, b) {
  return testShears(clean, w, b, nearThreeGrid);
}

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

/** True if `b` is part of printed text (chord symbol, tempo, verse number, lyrics). */
function isTextLookalike(st, b, above, hasBracket, underBeam) {
  const bh = b.y1 - b.y0;
  const sideOk = o => above ? o.y1 <= TOP + SP * .45 : o.y0 >= BOTTOM - SP * .45;
  let rowText = 0;
  for (const o of st.blobs) {
    if (o === b || !sideOk(o)) continue;
    const obw = o.x1 - o.x0, obh = o.y1 - o.y0;
    // A period immediately after "3" at its baseline ("3." in endings or verse numbers).
    if (o.x0 >= b.x1 - 1 && o.x0 - b.x1 < SP * .6 && obw < SP * .45 && obh < SP * .45 &&
      o.y0 >= b.y0 + bh * .45 && o.y1 <= b.y1 + SP * .3) return true;
    // Ignore blobs that extend deep into the staff (stems/notes) or very thin horizontal rules/arcs.
    if (obh > SP * 2.4 || obh < SP * .42 || obw > SP * 2.4) continue;
    if (Math.abs(cy(o) - cy(b)) > Math.max(bh, obh, SP) * .65) continue;
    const gap = Math.max(o.x0 - b.x1, b.x0 - o.x1);
    if (!hasBracket && gap < SP * 1.1) return true;
    if (gap < SP * 5) rowText++;
  }
  // Below the staff, a row of lyric/verse characters at the same vertical band (when not bracketed or under a beam).
  if (!above && !hasBracket && !underBeam && rowText >= 2) return true;
  return false;
}

/** Group beamed stems in `events` into connected beam groups. */
function beamGroups(st, events) {
  const beams = findBeams(st.clean, st.w, st.stems ?? []);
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
  const weight = c => (c.bracket ? 4 : c.beamed ? 2 : 1);
  // Small number of candidates per measure (typically 1-4): enumerate non-overlapping subsets.
  const list = cands.slice(0, 8);
  let best = [], bestExact = false, bestScore = -1;
  const pick = (i, cur, reduction) => {
    if (i === list.length) {
      if (!cur.length) return;
      const exact = beats > 0 && Math.abs(rawBeats - reduction - beats) < EPS;
      const sc = cur.reduce((s, c) => s + weight(c), 0) * 10 + cur.length;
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
  const cands = [], nearCands = [];

  for (const b of st.blobs ?? []) {
    const bw = b.x1 - b.x0, bh = b.y1 - b.y0;
    const bx = cx(b), by = cy(b);
    if (bx < from || bx > to) continue;
    // Fitting size: about 0.7 to 1.5 SP high (with tolerance for blur/tilt) and narrower than high.
    if (bh < SP * .6 || bh > SP * 1.65 || bw < SP * .28 || bw > bh * 1.15) continue;
    // Outside the staff: above or below.
    const above = b.y1 <= TOP + SP * .4;
    const below = b.y0 >= BOTTOM - SP * .4;
    if (!above && !below) continue;
    // Measure numbers sit at the left end of a line, before the first event.
    if (bx < firstEventX - SP * .15 || bx > lastEventX + SP * .15) continue;
    // Not inside an ending bracket.
    if (isEndingNumber(st, b)) continue;

    const strict = isThree(st.clean, st.w, b);
    if (!strict && !isNearThree(st.clean, st.w, b)) continue;

    const bracket = findBracket(st, b, above);
    // A candidate that fails isThree narrowly is only considered with a hooked bracket around it.
    if (!strict && !bracket) continue;
    const beamEvt = !bracket ? matchBeamGroup(groups, b, above) : null;
    if (isTextLookalike(st, b, above, !!bracket, !!beamEvt)) continue;

    let group = null;
    if (bracket) {
      group = events.filter(e => e.x >= bracket.xL - SP * .5 && e.x <= bracket.xR + SP * .5);
    } else if (beamEvt) {
      group = beamEvt;
    } else {
      group = matchEventRun(events, b);
    }
    if (!group || group.length < 2) continue;

    const written = group.reduce((s, e) => s + writtenBeats(e), 0);
    if (!isTripletLength(written)) continue;

    const arc = !bracket ? findTupletArc(st, b, group, above) : null;
    const cand = { events: group, x: bx, written, bracket, arc, beamed: !!beamEvt, blob: b, above };
    if (strict) cands.push(cand); else nearCands.push(cand);
  }

  const rawBeats = events.reduce((s, e) => s + writtenBeats(e), 0);
  const chosen = resolveOverlaps(cands, rawBeats, beats);
  const totalReduction = chosen.reduce((s, c) => s + c.written / 3, 0);
  const alreadyRight = beats > 0 && Math.abs(rawBeats - beats) < EPS;
  const exactWith = chosen.length > 0 && beats > 0 && Math.abs(rawBeats - totalReduction - beats) < EPS;

  // Fallback: if the measure is still too long by exactly what one bracketed near-3 group would save, accept it with doubt.
  if (!exactWith && beats > 0 && nearCands.length) {
    const remBeats = rawBeats - totalReduction;
    if (remBeats > beats + EPS) {
      const overlapsChosen = c => chosen.some(o => o.events.some(e => c.events.includes(e)));
      const hit = nearCands.find(c => !overlapsChosen(c) && Math.abs(remBeats - c.written / 3 - beats) < EPS);
      if (hit) {
        for (const c of chosen) out.push({ events: c.events, x: c.x, bracket: c.bracket, arc: c.arc, blob: c.blob, above: c.above, doubt: null });
        const doubt = 'triplet here is uncertain, check it';
        out.push({ events: hit.events, x: hit.x, bracket: hit.bracket, arc: hit.arc, blob: hit.blob, above: hit.above, doubt });
        out.doubts.push({ x: hit.x, text: doubt });
        return out;
      }
    }
  }

  if (chosen.length) {
    if (exactWith) {
      for (const c of chosen) out.push({ events: c.events, x: c.x, bracket: c.bracket, arc: c.arc, blob: c.blob, above: c.above, doubt: null });
    } else if (alreadyRight) {
      for (const c of chosen) {
        if (!c.bracket) continue;
        const doubt = 'triplet here is uncertain, check it';
        out.push({ events: c.events, x: c.x, bracket: c.bracket, arc: c.arc, blob: c.blob, above: c.above, doubt });
        out.doubts.push({ x: c.x, text: doubt });
      }
    } else {
      for (const c of chosen) {
        const doubt = 'triplet here is uncertain, check it';
        out.push({ events: c.events, x: c.x, bracket: c.bracket, arc: c.arc, blob: c.blob, above: c.above, doubt });
        out.doubts.push({ x: c.x, text: doubt });
      }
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
        out.doubts.push({ x: b.x, text: 'this measure may contain a triplet, check it' });
        break;
      }
    }
  }
  return out;
}
