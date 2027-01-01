// Made-up pages drawn in code, for tests and tools/stress.js --drawn: a staff page with hairline grey lines and
// barlines (as printed by engraving programs, and by this app), and a jianpu page on landscape paper.
import { DIGITS } from '../src/reader/jianpu-templates.js';
import { APP_LETTERS } from '../src/reader/jianpu-app-letters.js';

const white = (width, height) => ({ width, height, data: new Uint8Array(width * height).fill(255) });

/** Ink of grey `level` over a rectangle with fractional edges, as an anti-aliasing renderer lays it down. */
function rect(img, x0, y0, x1, y1, level = 0) {
  for (let y = Math.floor(y0); y < Math.ceil(y1); y++) for (let x = Math.floor(x0); x < Math.ceil(x1); x++) {
    const cover = (Math.min(x + 1, x1) - Math.max(x, x0)) * (Math.min(y + 1, y1) - Math.max(y, y0));
    const k = y * img.width + x;
    img.data[k] = Math.min(img.data[k], Math.round(255 - (255 - level) * cover));
  }
}

/** A tilted oval, filled or a ring. */
function oval(img, cx, cy, rx, ry, hole = 0) {
  const c = Math.cos(-.4), s = Math.sin(-.4);
  for (let y = Math.floor(cy - rx); y <= cy + rx; y++) for (let x = Math.floor(cx - rx); x <= cx + rx; x++) {
    let cover = 0;
    for (const dx of [.25, .75]) for (const dy of [.25, .75]) {
      const u = (x + dx - cx) * c + (y + dy - cy) * s, v = (y + dy - cy) * c - (x + dx - cx) * s;
      const r = (u / rx) ** 2 + (v / ry) ** 2;
      if (r <= 1 && r >= hole) cover += .25;
    }
    const k = y * img.width + x;
    img.data[k] = Math.min(img.data[k], Math.round(255 * (1 - cover)));
  }
}

const NAMES = ['C4', 'D4', 'E4', 'F4', 'G4', 'A4', 'B4', 'C5'];
const nameOf = step => 'CDEFGAB'[(step % 7 + 7) % 7] + (4 + Math.floor(step / 7));

/** Anti-aliased rounded stroke from (x0, y0) to (x1, y1) of half-width r. */
function stroke(img, x0, y0, x1, y1, r, level = 0) {
  const dx = x1 - x0, dy = y1 - y0, len2 = dx * dx + dy * dy;
  const xa = Math.max(0, Math.floor(Math.min(x0, x1) - r - 1));
  const xb = Math.min(img.width - 1, Math.ceil(Math.max(x0, x1) + r + 1));
  const ya = Math.max(0, Math.floor(Math.min(y0, y1) - r - 1));
  const yb = Math.min(img.height - 1, Math.ceil(Math.max(y0, y1) + r + 1));
  for (let y = ya; y <= yb; y++) for (let x = xa; x <= xb; x++) {
    const px = x + .5 - x0, py = y + .5 - y0;
    const t = len2 > 0 ? Math.max(0, Math.min(1, (px * dx + py * dy) / len2)) : 0;
    const d = Math.hypot(px - t * dx, py - t * dy);
    if (d >= r + .8) continue;
    const cover = d <= r - .4 ? 1 : Math.max(0, Math.min(1, (r + .8 - d) / 1.2));
    const k = y * img.width + x;
    img.data[k] = Math.min(img.data[k], Math.round(255 - (255 - level) * cover));
  }
}

/** Anti-aliased polyline with optional horizontal shear (positive slant leans top right). */
function polyline(img, pts, r, { slant = 0, cy = 0, level = 0 } = {}) {
  const map = ([x, y]) => [x + slant * (cy - y), y];
  for (let i = 0; i + 1 < pts.length; i++) {
    const [x0, y0] = map(pts[i]), [x1, y1] = map(pts[i + 1]);
    stroke(img, x0, y0, x1, y1, r, level);
  }
}

/** Sampled elliptical arc as a polyline. */
function arcPts(cx, cy, rx, ry, a0, a1, steps = 20) {
  const pts = [];
  for (let i = 0; i <= steps; i++) {
    const a = a0 + (a1 - a0) * i / steps;
    pts.push([cx + rx * Math.cos(a), cy + ry * Math.sin(a)]);
  }
  return pts;
}

/** Draw a "3" centred at (cx, cy) of height h in two styles: 'serif' (bold serif) or 'sans'. */
export function drawThree(img, cx, cy, h, { style = 'serif', slant = .25, level = 0 } = {}) {
  const w = h * .58, r = Math.max(1.1, h * (style === 'serif' ? .085 : .075));
  const opts = { slant, cy, level };
  if (style === 'serif') {
    const topArc = arcPts(cx - w * .04, cy - h * .24, w * .44, h * .23, -Math.PI * .78, Math.PI * .52, 18);
    const botArc = arcPts(cx - w * .02, cy + h * .23, w * .48, h * .25, -Math.PI * .52, Math.PI * .82, 18);
    polyline(img, topArc, r, opts);
    polyline(img, botArc, r * 1.05, opts);
    // thicker right lobes + ball terminals at top-left and bottom-left
    polyline(img, arcPts(cx + w * .02, cy - h * .24, w * .38, h * .20, -Math.PI * .35, Math.PI * .35, 10), r * 1.15, opts);
    polyline(img, arcPts(cx + w * .04, cy + h * .23, w * .42, h * .22, -Math.PI * .35, Math.PI * .35, 10), r * 1.2, opts);
    polyline(img, [[cx - w * .12, cy - h * .01], [cx + w * .14, cy - h * .01]], r * .9, opts);
    const [tx, ty] = topArc[0], [bx, by] = botArc[botArc.length - 1];
    stroke(img, tx + slant * (cy - ty), ty, tx + slant * (cy - ty), ty, r * 1.25, level);
    stroke(img, bx + slant * (cy - by), by, bx + slant * (cy - by), by, r * 1.3, level);
  } else {
    const top = [[cx - w * .42, cy - h * .44], [cx + w * .10, cy - h * .44], ...arcPts(cx + w * .05, cy - h * .23, w * .38, h * .21, -Math.PI * .45, Math.PI * .50, 14)];
    const mid = [[cx - w * .16, cy - h * .02], [cx + w * .12, cy - h * .02]];
    const bot = [...arcPts(cx + w * .04, cy + h * .22, w * .42, h * .24, -Math.PI * .50, Math.PI * .78, 16)];
    polyline(img, top, r, opts);
    polyline(img, mid, r, opts);
    polyline(img, bot, r, opts);
  }
}

/** Draw a simple digit, letter, flat or punctuation glyph centred at (cx, cy) of height h. */
export function drawGlyph(img, ch, cx, cy, h, { style = 'sans', slant = 0, weight = 1, level = 0 } = {}) {
  if (ch === '3') return drawThree(img, cx, cy, h, { style, slant, level });
  const w = h * .58, r = Math.max(1.1, h * .078 * weight), opts = { slant, cy, level };
  const x0 = cx - w / 2, x1 = cx + w / 2, y0 = cy - h / 2, y1 = cy + h / 2;
  if (ch === '2') {
    polyline(img, arcPts(cx, cy - h * .22, w * .46, h * .26, -Math.PI * .85, Math.PI * .15, 14), r, opts);
    polyline(img, [[cx + w * .44, cy - h * .14], [x0 + w * .05, y1 - r], [x1, y1 - r]], r, opts);
  } else if (ch === '5') {
    polyline(img, [[x1 - w * .05, y0 + r], [x0 + w * .08, y0 + r], [x0 + w * .08, cy - h * .04], ...arcPts(cx, cy + h * .22, w * .46, h * .25, -Math.PI * .65, Math.PI * .82, 16)], r, opts);
  } else if (ch === '7') {
    polyline(img, [[x0, y0 + r], [x1, y0 + r], [cx - w * .15, y1 - r]], r, opts);
  } else if (ch === '8') {
    polyline(img, arcPts(cx, cy - h * .24, w * .42, h * .24, 0, Math.PI * 2, 20), r, opts);
    polyline(img, arcPts(cx, cy + h * .23, w * .46, h * .25, 0, Math.PI * 2, 20), r, opts);
  } else if (ch === '0') {
    polyline(img, arcPts(cx, cy, w * .45, h * .46, 0, Math.PI * 2, 24), r, opts);
  } else if (ch === '1') {
    polyline(img, [[cx - w * .22, y0 + h * .18], [cx, y0 + r], [cx, y1 - r]], r, opts);
  } else if (ch === '4') {
    polyline(img, [[cx + w * .18, y1 - r], [cx + w * .18, y0 + r], [x0, cy + h * .12], [x1, cy + h * .12]], r, opts);
  } else if (ch === '6') {
    polyline(img, arcPts(cx, cy - h * .04, w * .44, h * .44, -Math.PI * .2, -Math.PI * 1.15, 16), r, opts);
    polyline(img, arcPts(cx, cy + h * .20, w * .44, h * .26, 0, Math.PI * 2, 20), r, opts);
  } else if (ch === '9') {
    polyline(img, arcPts(cx, cy - h * .20, w * .44, h * .26, 0, Math.PI * 2, 20), r, opts);
    polyline(img, arcPts(cx, cy + h * .04, w * .44, h * .44, -Math.PI * .15, Math.PI * .78, 16), r, opts);
  } else if (ch === 'C') {
    polyline(img, arcPts(cx + w * .06, cy, w * .48, h * .46, Math.PI * .26, Math.PI * 1.74, 22), r * 1.1, opts);
  } else if (ch === 'G') {
    polyline(img, arcPts(cx + w * .04, cy, w * .48, h * .46, Math.PI * .18, Math.PI * 1.74, 22), r, opts);
    polyline(img, [[cx + w * .05, cy + h * .04], [x1, cy + h * .04], [x1, cy + h * .38]], r, opts);
  } else if (ch === 'E') {
    polyline(img, [[x1, y0 + r], [x0 + r, y0 + r], [x0 + r, y1 - r], [x1, y1 - r]], r, opts);
    polyline(img, [[x0 + r, cy], [x1 - w * .12, cy]], r, opts);
  } else if (ch === 'B') {
    polyline(img, [[x0 + r, y0 + r], [x0 + r, y1 - r]], r, opts);
    polyline(img, arcPts(cx - w * .06, cy - h * .24, w * .44, h * .23, -Math.PI * .5, Math.PI * .5, 14), r, opts);
    polyline(img, arcPts(cx - w * .04, cy + h * .23, w * .48, h * .24, -Math.PI * .5, Math.PI * .5, 14), r, opts);
  } else if (ch === 'S') {
    polyline(img, arcPts(cx, cy - h * .23, w * .42, h * .23, -Math.PI * .15, -Math.PI * 1.5, 14), r, opts);
    polyline(img, arcPts(cx, cy + h * .23, w * .42, h * .24, -Math.PI * .5, Math.PI * .85, 14), r, opts);
  } else if (ch === 'J') {
    polyline(img, [[x0 + w * .2, y0 + r], [x1 - w * .08, y0 + r], [x1 - w * .12, cy + h * .18], ...arcPts(cx - w * .02, cy + h * .22, w * .42, h * .24, 0, Math.PI * .9, 14)], r, opts);
  } else if (ch === 'Z') {
    polyline(img, [[x0, y0 + r], [x1, y0 + r], [x0, y1 - r], [x1, y1 - r]], r, opts);
  } else if (ch === 'b') {
    polyline(img, [[x0 + w * .18, y0], [x0 + w * .18, y1]], r, opts);
    polyline(img, arcPts(x0 + w * .22, cy + h * .20, w * .36, h * .26, -Math.PI * .5, Math.PI * .5, 14), r, opts);
  } else if (ch === '=') {
    polyline(img, [[x0, cy - h * .14], [x1, cy - h * .14]], r, opts);
    polyline(img, [[x0, cy + h * .14], [x1, cy + h * .14]], r, opts);
  } else if (ch === '.') {
    stroke(img, cx, y1 - r * 1.3, cx, y1 - r * 1.3, r * 1.2, level);
  }
}

/** A simple treble clef spanning the staff. */
function drawClef(img, x, top, sp) {
  const r = Math.max(1.2, sp * .09);
  stroke(img, x + sp * 1.0, top - sp * 1.2, x + sp * 1.0, top + sp * 4.9, r);
  polyline(img, arcPts(x + sp * 1.0, top - sp * .2, sp * .55, sp * 1.0, -Math.PI * .5, Math.PI * .5, 14), r);
  polyline(img, arcPts(x + sp * 1.0, top + sp * 2.4, sp * .95, sp * 1.3, Math.PI * .4, Math.PI * 2.1, 20), r);
}

/** Common-time C centred on line 3 (closed = true closes the right opening to simulate a small scan). */
function drawCommonC(img, cx, top, sp, closed = false) {
  const cy = top + 2 * sp, rx = sp * .62, ry = sp * .96, r = Math.max(1.4, sp * .12);
  if (closed) {
    oval(img, cx, cy, rx * 1.05, ry * .56, .28);
  } else {
    polyline(img, arcPts(cx + sp * .05, cy, rx, ry, Math.PI * .24, Math.PI * 1.76, 24), r);
    // thicker left spine
    polyline(img, arcPts(cx + sp * .08, cy, rx * .92, ry * .85, Math.PI * .72, Math.PI * 1.28, 12), r * 1.3);
  }
}

/** Repeat start sign: thick bar, thin bar, and two dots. */
function drawRepeatStart(img, x, top, bottom, sp) {
  const thickW = sp * .42, thinX = x + thickW + sp * .28, thinW = Math.max(1.6, sp * .12);
  rect(img, x, top, x + thickW, bottom + 1);
  rect(img, thinX, top, thinX + thinW, bottom + 1);
  const dx = thinX + thinW + sp * .52, dr = sp * .18;
  for (const dy of [1.5, 2.5]) stroke(img, dx, top + dy * sp, dx, top + dy * sp, dr);
  return dx + sp * .5;
}

/** Eighth rest centred near (cx, top + 2*sp). */
function drawEighthRest(img, cx, top, sp) {
  const y0 = top + sp * 1.15, r = Math.max(1.1, sp * .09);
  stroke(img, cx - sp * .28, y0 + sp * .22, cx - sp * .22, y0 + sp * .22, sp * .22);
  polyline(img, [[cx - sp * .25, y0 + sp * .32], [cx + sp * .25, y0 + sp * .22], [cx - sp * .12, y0 + sp * 1.75]], r);
}

/** Quarter rest centred at (cx, top + 2*sp). */
function drawQuarterRest(img, cx, top, sp) {
  const y0 = top + sp * .6, r = Math.max(1.2, sp * .11);
  polyline(img, [
    [cx - sp * .15, y0], [cx + sp * .30, y0 + sp * .75],
    [cx - sp * .28, y0 + sp * 1.45], [cx + sp * .25, y0 + sp * 2.15],
    [cx - sp * .15, y0 + sp * 2.55], [cx + sp * .08, y0 + sp * 2.9],
  ], r);
}

/** Eighth-note flag attached to the right of a stem tip. */
function drawFlag(img, stemX, tipY, up, sp) {
  const dir = up ? 1 : -1;
  for (let i = 0; i <= Math.round(sp * .7); i++) {
    const u = i / (sp * .7);
    const y = tipY + dir * (u * sp * 1.1);
    rect(img, stemX + i, Math.min(y, y + dir * sp * .36), stemX + i + 1.4, Math.max(y, y + dir * sp * .36));
  }
}

/** Triplet bracket with outer hooks pointing toward the notes and a "3" (or custom label) in the middle gap. */
function drawTripletBracket(img, xL, xR, yL, yR, above, sp, { style = 'serif', slant = .25, level = 0, drawLabel = null } = {}) {
  const r = Math.max(.85, sp * .055), dirY = above ? 1 : -1, hook = sp * .55;
  const cx = (xL + xR) / 2, cy = (yL + yR) / 2, gap = sp * .62;
  const slope = (yR - yL) / Math.max(1, xR - xL);
  const yGapL = cy - slope * gap, yGapR = cy + slope * gap;
  stroke(img, xL, yL, xL, yL + dirY * hook, r, level);
  stroke(img, xL, yL, cx - gap, yGapL, r, level);
  stroke(img, cx + gap, yGapR, xR, yR, r, level);
  stroke(img, xR, yR, xR, yR + dirY * hook, r, level);
  if (drawLabel) drawLabel(img, cx, cy, sp * 1.05);
  else drawThree(img, cx, cy, sp * 1.05, { style, slant, level });
}

/** Slur-like tuplet arc with a "3" in its gap or just outside it. */
function drawTupletArc(img, xL, xR, yEnd, above, sp, { gap = true, style = 'serif', slant = .25, level = 0 } = {}) {
  const r = Math.max(.85, sp * .055), dir = above ? -1 : 1, depth = sp * .75;
  const cx = (xL + xR) / 2, yPeak = yEnd + dir * depth;
  const sample = (ua, ub) => {
    const pts = [];
    for (let i = 0; i <= 18; i++) {
      const u = ua + (ub - ua) * i / 18;
      pts.push([xL + (xR - xL) * u, yEnd + dir * depth * 4 * u * (1 - u)]);
    }
    return pts;
  };
  if (gap) {
    const g = Math.min(.22, (sp * .65) / Math.max(1, xR - xL));
    polyline(img, sample(0, .5 - g), r, { level });
    polyline(img, sample(.5 + g, 1), r, { level });
    drawThree(img, cx, yPeak, sp * 1.0, { style, slant, level });
  } else {
    polyline(img, sample(0, 1), r, { level });
    drawThree(img, cx, yPeak + dir * sp * .65, sp * 1.0, { style, slant, level });
  }
}

/** Simple tie/slur arc between two note positions. */
function drawCurve(img, xa, xb, ya, yb, above, sp) {
  const dir = above ? -1 : 1, depth = sp * .6, r = Math.max(.85, sp * .055);
  const pts = [];
  for (let i = 0; i <= 20; i++) {
    const u = i / 20;
    pts.push([xa + (xb - xa) * u, ya + (yb - ya) * u + dir * depth * 4 * u * (1 - u)]);
  }
  polyline(img, pts, r);
}

/** A slur as engraving programs draw it: thin ends, thick middle, flatter there than a parabola. depth and thin in spaces. */
function drawSlur(img, [xa, ya], [xb, yb], above, sp, depth, thin = .03) {
  const dir = above ? -1 : 1, span = xb - xa, lean = Math.min(.3, sp * 1.5 / span), steps = Math.max(24, Math.round(span / 2));
  const at = t => {
    const u = 1 - t, along = 3 * u * u * t * lean + 3 * u * t * t * (1 - lean) + t ** 3;
    return [xa + span * along, ya + (yb - ya) * along + dir * depth * sp * 4 * u * t];
  };
  for (let i = 0; i < steps; i++) {
    const t = (i + .5) / steps;
    polyline(img, [at(i / steps), at((i + 1) / steps)], sp * (thin + (.11 - thin) * 4 * t * (1 - t)));
  }
}

/** The page as a small soft scan: `scale` times as large, each pixel the mean of `blur` times its own area. */
export function softScan({ width: W, height: H, data }, scale, blur = 1.4) {
  const width = Math.floor(W * scale), height = Math.floor(H * scale), out = new Uint8Array(width * height), r = blur / scale / 2;
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const cx = (x + .5) / scale, cy = (y + .5) / scale;
    let sum = 0, n = 0;
    for (let v = Math.max(0, Math.round(cy - r)); v < Math.min(H, cy + r); v++) for (let u = Math.max(0, Math.round(cx - r)); u < Math.min(W, cx + r); u++) { sum += data[v * W + u]; n++; }
    out[y * width + x] = sum / n;
  }
  return { width, height, data: out };
}

/** Ending (volta) bracket with a continuous horizontal roof and a label inside the top-left corner. */
function drawEndingBracket(img, x0, x1, y, sp, label = '3') {
  const r = Math.max(.9, sp * .06);
  stroke(img, x0, y, x0, y + sp * 1.7, r);
  stroke(img, x0, y, x1, y, r);
  drawGlyph(img, label, x0 + sp * .8, y + sp * .85, sp * 1.05, { style: 'sans' });
  drawGlyph(img, '.', x0 + sp * 1.35, y + sp * .85, sp * 1.05, { style: 'sans' });
}

/** A natural sign centred on the line or space at y. */
function natural(img, x, y, sp) {
  rect(img, x, y - sp * 1.35, x + 1.6, y + sp * .7);
  rect(img, x + sp * .5, y - sp * .7, x + sp * .5 + 1.6, y + sp * 1.35);
  for (const dy of [-.5, .5]) for (let i = 0; i <= sp * .5; i++) rect(img, x + i, y + dy * sp - i * .25 + 1, x + i + 1.4, y + dy * sp - i * .25 + sp * .28 + 1);
}

function sharp(img, x, y, sp) {
  rect(img, x + sp * .12, y - sp * 1.2, x + sp * .12 + 1.6, y + sp * 1.3);
  rect(img, x + sp * .62, y - sp * 1.35, x + sp * .62 + 1.6, y + sp * 1.15);
  for (const dy of [-.55, .4]) for (let i = 0; i <= sp * .9; i++) rect(img, x + i, y + dy * sp - i * .2 + 2, x + i + 1.4, y + dy * sp - i * .2 + sp * .28 + 2);
}

/**
 * Four staves of five measures; with `naturals`, a natural before every half note. -> { image, measures }
 * Optional staff extensions: `staves`, `perLine`, `time` ('C'|'closedC'|'3/4'), `repeatStart`, `custom`
 * (map of measure index -> { items, triplets, extras }). An item may have `stack`: [{ step, acc, column }], more heads
 * on its stem (`step` itself is the head the stem ends in); seconds go to the other side of the stem.
 */
export function staffPage({ width = 1654, height = 2339, level = 153, thick = 1.3, naturals = false, staves = 4, perLine = 5, time = null, repeatStart = false, custom = null } = {}) {
  const img = white(width, height), sp = 15.6, left = 93.4, right = width - 93.4, measures = [];
  for (let s = 0; s < staves; s++) {
    const top = 262.3 + s * 179.4, bottom = top + 4 * sp;
    for (let k = 0; k < 5; k++) rect(img, left, top + k * sp, right, top + k * sp + thick, level);
    let from = left + 70;
    if (time || repeatStart) {
      drawClef(img, left + sp * .5, top, sp);
      from = left + sp * 3.4;
      if (s === 0 && time) {
        if (time === 'C' || time === 'closedC') {
          drawCommonC(img, from + sp * .8, top, sp, time === 'closedC');
          from += sp * 2.1;
        } else if (time === '3/4') {
          drawThree(img, from + sp * .65, top + sp, sp * 1.9, { style: 'sans', slant: 0 });
          drawGlyph(img, '4', from + sp * .65, top + 3 * sp, sp * 1.9);
          from += sp * 2.0;
        }
      }
      if (s === 0 && repeatStart) {
        from = drawRepeatStart(img, from + sp * .3, top, bottom, sp) + sp * .4;
      }
    }
    const each = (right - from) / perLine;
    for (let m = 0; m < perLine; m++) {
      const mi = s * perLine + m;
      const x = from + m * each, notes = [];
      rect(img, x + each - thick, top, x + each, bottom + thick, level);
      const spec = custom?.[mi];
      if (!spec) {
        for (let n = 0; n < 4; n++) {
          const half = m === 4 && n > 1;
          if (half && n === 3) break;
          const step = (s * 3 + m * 5 + n * 3) % 8, at = x + 30 + n * (each - 40) / 4;
          const y = bottom + sp + thick / 2 - step * sp / 2; // step 0 is middle C, on its ledger line
          if (step === 0) rect(img, at - sp, y - thick / 2, at + sp, y + thick / 2, level);
          oval(img, at, y, sp * .66, sp * .46, half ? .3 : 0);
          if (half && naturals) natural(img, at - sp * 1.6, y, sp);
          const up = step < 6;
          rect(img, up ? at + sp * .55 : at - sp * .65, up ? y - sp * 3.4 : y, up ? at + sp * .55 + 1.6 : at - sp * .65 + 1.6, up ? y : y + sp * 3.4);
          const name = half && naturals ? `${NAMES[step][0]}n${NAMES[step].slice(1)}` : NAMES[step];
          notes.push(`${name}/${half ? 'h' : 'q'}`);
        }
        measures.push(notes.join(' '));
        continue;
      }

      // Custom measure layout (for triplets, rests, curves, and look-alikes).
      const items = spec.items ?? [];
      const padL = sp * 1.8, padR = sp * 1.6, usable = each - padL - padR;
      const placed = items.map((it, idx) => {
        const at = it.at !== undefined ? x + padL + it.at * usable : x + padL + (idx + .5) * usable / Math.max(1, items.length);
        const step = it.step ?? 4;
        const y = it.kind === 'rest' ? top + 2 * sp : bottom + sp + thick / 2 - step * sp / 2;
        const up = it.stemDir ? it.stemDir === 'up' : step < 6;
        return { ...it, at, y, up, stemX: null, tipY: null };
      });

      // Pre-compute shared beam heights for beamed groups.
      const beamGroups = new Map();
      for (const p of placed) if (p.beam !== undefined && p.kind !== 'rest') {
        if (!beamGroups.has(p.beam)) beamGroups.set(p.beam, []);
        beamGroups.get(p.beam).push(p);
      }
      const beamInfo = new Map();
      for (const [id, grp] of beamGroups) {
        const up = grp[0].stemDir ? grp[0].stemDir === 'up' : grp.reduce((s, p) => s + p.y, 0) / grp.length >= top + 2 * sp;
        const ys = grp.flatMap(p => [p.step, ...(p.stack ?? []).map(h => h.step)]).map(step => bottom + sp + thick / 2 - step * sp / 2);
        const tipY = up ? Math.min(...ys) - sp * 3.3 : Math.max(...ys) + sp * 3.3;
        for (const p of grp) p.up = up;
        beamInfo.set(id, { up, tipY, grp });
      }

      for (const p of placed) {
        if (p.kind === 'rest') {
          if (p.dur === 'e') drawEighthRest(img, p.at, top, sp);
          else drawQuarterRest(img, p.at, top, sp);
          notes.push(`0/${p.dur}${p.triplet ? '*3' : ''}`);
          continue;
        }
        const half = p.dur === 'h', whole = p.dur === 'w';
        const ledger = (at, l) => { const ly = bottom + sp + thick / 2 - l * sp / 2; rect(img, at - sp, ly - thick / 2, at + sp, ly + thick / 2, level); };
        const ledgers = (at, step) => { for (let l = 0; l >= step; l -= 2) ledger(at, l); for (let l = 12; l <= step; l += 2) ledger(at, l); };
        if (p.step === 0) rect(img, p.at - sp, p.y - thick / 2, p.at + sp, p.y + thick / 2, level);
        oval(img, p.at, p.y, sp * .66, sp * .46, half || whole ? .3 : 0);
        if (!whole) {
          const sx = p.up ? p.at + sp * .55 : p.at - sp * .65;
          const b = p.beam !== undefined ? beamInfo.get(p.beam) : null;
          const far = (p.stack ?? []).map(h => bottom + sp + thick / 2 - h.step * sp / 2);
          const tip = b ? b.tipY : (p.up ? Math.min(p.y, ...far) - sp * 3.4 : Math.max(p.y, ...far) + sp * 3.4);
          p.stemX = sx + .8; p.tipY = tip;
          rect(img, sx, Math.min(p.y, tip), sx + 1.6, Math.max(p.y, tip));
          if (!b && p.dur === 'e') drawFlag(img, sx + 1.6, tip, p.up, sp);
        }
        if (p.stack) {
          const sides = new Map([[p.step, 0]]), order = [...p.stack].sort((a, b) => p.up ? a.step - b.step : b.step - a.step);
          for (const h of [p, ...order]) {
            if (h === p) { ledgers(p.at, p.step); continue; }
            const beside = sides.get(h.step + (p.up ? -1 : 1)) === 0, across = beside ? (p.up ? 1 : -1) * sp * (whole ? 1.25 : 1.15) : 0;
            sides.set(h.step, across);
            const hy = bottom + sp + thick / 2 - h.step * sp / 2;
            ledgers(p.at, h.step);
            oval(img, p.at + across, hy, sp * .66, sp * .46, half || whole ? .3 : 0);
            if (h.acc) (h.acc === '#' ? sharp : natural)(img, p.at - sp * (1.6 + 1.15 * (h.column ?? 0)) - (p.up ? 0 : sp * (h.clear ?? 0)), hy, sp);
          }
        }
        if (p.acc) (p.acc === '#' ? sharp : natural)(img, p.at - sp * (p.accGap ?? 1.6), p.y, sp);
        const mark = p.mark ?? '', name = nameOf(p.step);
        notes.push(`${name[0]}${p.acc ?? ''}${name.slice(1)}/${p.dur}${p.triplet ? '*3' : ''}${mark}`);
      }

      for (const { up, tipY, grp } of beamInfo.values()) {
        if (grp.length < 2) continue;
        const x0 = grp[0].stemX - .8, x1 = grp[grp.length - 1].stemX + .8;
        const hBeam = sp * .42;
        rect(img, x0, up ? tipY : tipY - hBeam, x1, up ? tipY + hBeam : tipY);
      }

      for (const p of placed) {
        if (!p.curveTo) continue;
        const q = placed[p.curveTo];
        if (!q) continue;
        const above = p.curveAbove ?? !p.up;
        const off = above ? -sp * .7 : sp * .7;
        drawCurve(img, p.at + sp * .6, q.at - sp * .6, p.y + off, q.y + off, above, sp);
      }

      for (const tr of spec.triplets ?? []) {
        const a = placed[tr.from], b = placed[tr.to];
        const grp = placed.slice(tr.from, tr.to + 1);
        const above = tr.above ?? true;
        const style = tr.style ?? 'serif', slant = tr.slant ?? (style === 'serif' ? .26 : 0);
        const beam = a.beam !== undefined && b.beam === a.beam ? beamInfo.get(a.beam) : null;
        if (tr.kind === 'bare') {
          const midX = beam ? (a.stemX + b.stemX) / 2 : (a.at + b.at) / 2;
          const baseY = beam ? beam.tipY : (above ? Math.min(top, ...grp.map(p => p.tipY ?? p.y)) : Math.max(bottom, ...grp.map(p => p.tipY ?? p.y)));
          const y3 = above ? Math.min(top - sp * 1.1, baseY - sp * 1.0) : Math.max(bottom + sp * 1.1, baseY + sp * 1.0);
          if (tr.drawLabel) tr.drawLabel(img, midX, y3, sp * 1.05);
          else drawThree(img, midX, y3, sp * 1.05, { style, slant });
        } else if (tr.kind === 'arc' || tr.kind === 'gapArc') {
          const xL = a.at - sp * .3, xR = b.at + sp * .3;
          const yEnd = above ? Math.min(top - sp * .8, ...grp.map(p => (p.tipY ?? p.y) - sp * .6))
            : Math.max(bottom + sp * .8, ...grp.map(p => (p.tipY ?? p.y) + sp * .6));
          drawTupletArc(img, xL, xR, yEnd, above, sp, { gap: tr.kind === 'gapArc', style, slant });
        } else {
          const xL = a.at - sp * .5, xR = b.at + sp * .5;
          const refY = above ? Math.min(top - sp * 1.5, ...grp.map(p => (p.tipY ?? p.y) - sp * .9))
            : Math.max(bottom + sp * 1.5, ...grp.map(p => (p.tipY ?? p.y) + sp * .9));
          const dy = (tr.slope ?? 0) * (xR - xL) / 2;
          drawTripletBracket(img, xL, xR, refY - dy, refY + dy, above, sp, { style, slant, drawLabel: tr.drawLabel });
        }
      }

      for (const ex of spec.extras ?? []) {
        if (ex.kind === 'voiceRests') { // a quarter rest above and below the staff, as two voices print them
          const at = x + ex.at * each;
          drawQuarterRest(img, at, top - sp * 3.4, sp);
          drawQuarterRest(img, at, top + sp * 3.4, sp);
          // dotted: a dot in the space over each rest's middle
          if (ex.dotted) for (const dy of [-3.4, 3.4]) oval(img, at + sp, top + sp * (1.5 + dy), sp * .2, sp * .2);
        } else if (ex.kind === 'head') { // one more head, e.g. a chord note along a stem
          const p = placed[ex.note];
          oval(img, p.at, bottom + sp + thick / 2 - ex.step * sp / 2, sp * .66, sp * .46);
        } else if (ex.kind === 'slur') { // ends: spaces right of and below the heads of two notes
          const p = placed[ex.note], q = placed[ex.to], [ax, ay] = ex.start, [bx, by] = ex.end;
          drawSlur(img, [p.at + ax * sp, p.y + ay * sp], [q.at + bx * sp, q.y + by * sp], ex.above ?? false, sp, ex.depth, ex.thin);
        } else if (ex.kind === 'cap') { // the short tie of two close notes: a small curve midway under them
          const p = placed[ex.note], q = placed[ex.note + 1], mid = (p.at + q.at) / 2;
          drawCurve(img, mid - sp * .55, mid + sp * .55, p.y + sp * .75, p.y + sp * .75, false, sp * .6);
        } else if (ex.kind === 'cut') { // a symbol broken where a line was taken out of it
          const p = placed[ex.note];
          for (let v = Math.round(top + sp * 2.45); v < top + sp * 2.75; v++) for (let u = Math.round(p.at - sp * .6); u < p.at + sp * .6; u++) img.data[v * img.width + u] = 255;
        } else if (ex.kind === 'chord') {
          const text = ex.text ?? 'C13', cx0 = x + (ex.at ?? .4) * each, cy = top - sp * (ex.dy ?? 3.2);
          [...text].forEach((ch, idx) => drawGlyph(img, ch, cx0 + idx * sp * .9, cy, sp * 1.1, { style: 'sans' }));
        } else if (ex.kind === 'fingering') {
          const p = placed[ex.note ?? 0];
          const cy = Math.min(top - sp * 1.2, (p.tipY ?? p.y) - sp * 1.1);
          drawThree(img, p.at, cy, sp * .95, { style: 'sans', slant: 0 });
        } else if (ex.kind === 'measureNum') {
          drawThree(img, left + sp * 1.2, top - sp * 1.8, sp * 1.0, { style: 'sans', slant: 0 });
        } else if (ex.kind === 'ending3') {
          drawEndingBracket(img, x, x + each - sp * .5, top - sp * 3.0, sp, '3');
        } else if (ex.kind === 'verse3') {
          const vy = bottom + sp * (ex.dy ?? 2.6);
          drawThree(img, x + sp * 1.0, vy, sp * 1.05, { style: 'sans', slant: 0 });
          drawGlyph(img, '.', x + sp * 1.6, vy, sp * 1.05);
          for (let k = 0; k < 3; k++) drawGlyph(img, 'E', x + sp * (2.6 + k * 2.5), vy, sp * 1.05);
        } else if (ex.kind === 'tempo') {
          const ty = top - sp * 3.6, tx = x + sp * 1.5;
          ['=', '1', '3', '2'].forEach((ch, idx) => drawGlyph(img, ch, tx + idx * sp * .85, ty, sp * 1.05));
        }
      }
      measures.push(notes.join(' '));
    }
  }
  return { image: img, measures };
}

/** A glyph from the reader's own shape templates, h pixels tall with its top left corner at (x, y). */
function glyph(img, packed, x, y, h, slant = 0) {
  const grid = Array.from(packed, ch => parseInt(ch, 16) / 15);
  const at = (i, j) => grid[Math.max(0, Math.min(19, j)) * 20 + Math.max(0, Math.min(19, i))];
  for (let v = 0; v < h; v++) for (let u = 0; u < h; u++) {
    const gx = (u + .5) * 20 / h - .5, gy = (v + .5) * 20 / h - .5, i = Math.floor(gx), j = Math.floor(gy), a = gx - i, b = gy - j;
    const value = (at(i, j) * (1 - a) + at(i + 1, j) * a) * (1 - b) + (at(i, j + 1) * (1 - a) + at(i + 1, j + 1) * a) * b;
    const k = (y + v) * img.width + x + u + Math.round(slant * (h / 2 - v));
    img.data[k] = Math.min(img.data[k], Math.round(255 * (1 - Math.max(0, Math.min(1, (value - .5) * 3 + .5)))));
  }
}

/**
 * Four rows of five measures. With `key`, "1=" and that letter at the top right and a 4/4 sign before the
 * first note, as this app prints them. `slant` leans the figures below the first row: a typeface the reader knows less well.
 * -> { image, measures: ['1/q ...', ...] }
 */
export function jianpuPage({ width = 2339, height = 1100, key, slant = 0 } = {}) {
  const img = white(width, height), h = 34, measures = [];
  if (key) {
    glyph(img, DIGITS[1][0], width - 200, 50, 28);
    for (const dy of [59, 67]) rect(img, width - 176, dy, width - 156, dy + 4);
    glyph(img, APP_LETTERS[key][0], width - 148, 50, 28);
    glyph(img, DIGITS[4][0], 133, 178, 17);
    rect(img, 131, 197, 153, 199);
    glyph(img, DIGITS[4][0], 133, 201, 17);
  }
  for (let s = 0; s < 4; s++) {
    const y = 180 + s * 220, left = 120, each = (width - 2 * left) / 5;
    rect(img, left, y - 14, left + 3, y + h + 14);
    for (let m = 0; m < 5; m++) {
      const x = left + m * each, notes = [];
      rect(img, x + each, y - 14, x + each + 3, y + h + 14);
      for (let n = 0; n < 4; n++) {
        const label = String(1 + (s * 2 + m * 3 + n) % 7);
        glyph(img, DIGITS[label][0], Math.round(x + 60 + n * (each - 60) / 4), y, h, s ? slant : 0);
        notes.push(`${label}/q`);
      }
      measures.push(notes.join(' '));
    }
  }
  return { image: img, measures };
}

/** A thin curve from x0 to x1 that curls down at both ends, `rise` above them; `gap` leaves room in its middle. */
function curve(img, x0, x1, y, rise = 14, gap = 0) {
  const r = Math.min(30, (x1 - x0) / 2);
  for (let x = x0; x < x1; x += .25) {
    const into = Math.max(0, 1 - Math.min(x - x0, x1 - x) / r);
    if (gap && Math.abs(x - (x0 + x1) / 2) < gap) continue;
    const at = y - rise * Math.sqrt(1 - into * into);
    rect(img, Math.floor(x), at, Math.floor(x) + 1, at + 2.5);
  }
}

/**
 * Two rows with the marks that are easy to misread: a triplet whose slanted 3 sits in a gap of its curve,
 * with a tie hanging on the same note; a note held over the line break; two curves sharing a note; and
 * level strokes and specks of lettering below the notes. -> { image, measures: ['1/q ...', ...] }
 */
export function jianpuMarksPage({ width = 2339, height = 620 } = {}) {
  const img = white(width, height), h = 34, left = 120, step = 180;
  const x = i => left + 70 + i * step, mid = i => x(i) + 12;
  const row = (y, places) => places.forEach(([i, what]) => {
    if (what === '|') rect(img, x(i), y - 14, x(i) + 3, y + h + 14);
    else if (what === '-') rect(img, x(i), y + h / 2 - 2, x(i) + 28, y + h / 2 + 2);
    else glyph(img, DIGITS[what][0], x(i), y, h);
  });
  const first = 180, second = 420;
  rect(img, left, first - 14, left + 3, first + h + 14);
  row(first, [[0, '5'], [1, '3'], [2, '5'], [3, '5'], [4, '3'], [5, '|'], [6, '1'], [10, '|']]);
  curve(img, mid(0), mid(2), first - 6, 14, 13);
  glyph(img, DIGITS[3][0], mid(1) - 9, first - 29, 17, .25);
  curve(img, mid(2), mid(3), first - 6);
  row(second, [[0, '-'], [1, '-'], [2, '4'], [3, '|'], [4, '1'], [5, '2'], [6, '3'], [7, '4'], [8, '|']]);
  curve(img, mid(4), mid(5), second - 6);
  curve(img, mid(5), mid(6), second - 6);
  // lettering of the words below: a level stroke and a speck under a note
  for (const i of [4, 7]) {
    rect(img, x(i), second + h + 27, x(i) + 30, second + h + 30);
    rect(img, x(i) + 10, second + h + 19, x(i) + 16, second + h + 24);
  }
  return { image: img, measures: ['5/q*3 3/q*3 5/q*3~ 5/q 3/q', '1/q~', '1/h 4/q', '1/q( 2/q) 3/q 4/q'] };
}

/**
 * Two triplets whose 3 is too slanted to be sure of: in the first measure the sum is right only with the
 * triplet, in the second it is already right without. -> { image, measures }
 */
export function jianpuDoubtPage({ width = 2339, height = 400, slant = .45 } = {}) {
  const img = white(width, height), h = 34, y = 180, x = i => 190 + i * 132;
  rect(img, 120, y - 14, 123, y + h + 14);
  ['5', '3', '5', '4', '2', '|', '5', '3', '5', '4', '|', '1', '2', '3', '4', '|'].forEach((what, i) => {
    if (what === '|') rect(img, x(i), y - 14, x(i) + 3, y + h + 14);
    else glyph(img, DIGITS[what][0], x(i), y, h);
  });
  for (const i of [0, 6]) {
    curve(img, x(i) + 12, x(i + 2) + 12, y - 6, 14, 14);
    glyph(img, DIGITS[3][0], x(i + 1) + 3, y - 29, 17, slant);
  }
  return { image: img, measures: ['5/q*3 3/q*3 5/q*3 4/q 2/q', '5/q 3/q 5/q 4/q'] };
}

/** A small raised sharp, as printed before a figure h pixels tall at (x, y). */
function raisedSharp(img, x, y, h) {
  for (const dx of [.08, .24]) rect(img, x + dx * h, y - h * .2, x + dx * h + 2, y + h * .42);
  for (const dy of [.02, .2]) rect(img, x, y + dy * h, x + h * .38, y + dy * h + 3);
}

/**
 * Rows of figures ('5', '#4', '-' a dash, '|' a barline). curves: [row, from, to] by place in the row, with an
 * optional fourth value that puts a 3 on the curve, slanted that much. face(img, digit, x, y, h) draws the
 * figures in a typeface of its own. joins: [row, from, to] underlines. time: { sign: ['6', '8'], inRow } prints
 * a time signature in the header, or at the start of the first row. -> the image
 */
export function jianpuSheet(rows, curves = [], { width = 2339, step = 132, face, joins = [], time } = {}) {
  const h = 34, img = white(width, 200 + 220 * rows.length), x = i => 190 + i * step, top = r => 180 + r * 220;
  rows.forEach((row, r) => {
    const y = top(r);
    rect(img, 120, y - 14, 123, y + h + 14);
    row.forEach((what, i) => {
      if (what === '|') rect(img, x(i), y - 14, x(i) + 3, y + h + 14);
      else if (what === '-') rect(img, x(i), y + h / 2 - 2, x(i) + 28, y + h / 2 + 2);
      else {
        if (what.startsWith('#')) raisedSharp(img, x(i) - 15, y, h);
        if (face) face(img, what.at(-1), x(i), y, h);
        else glyph(img, DIGITS[what.at(-1)][0], x(i), y, h);
      }
    });
  });
  for (const [r, from, to, slant] of curves) {
    curve(img, x(from) + 12, x(to) + 12, top(r) - 6, 14, slant === undefined ? 0 : 14);
    if (slant !== undefined) glyph(img, DIGITS[3][0], Math.round((x(from) + x(to)) / 2) + 3, top(r) - 29, 17, slant);
  }
  for (const [r, from, to] of joins) rect(img, x(from), top(r) + h + 7, x(to) + 26, top(r) + h + 11);
  if (time) {
    const left = time.inRow ? 138 : 320, middle = time.inRow ? top(0) + h / 2 : 70;
    rect(img, left, middle - 2, left + 28, middle + 2);
    time.sign.forEach((figure, i) => drawGlyph(img, figure, left + 14, middle + (i ? 18 : -18), 24, { weight: 1.2 }));
  }
  return img;
}

/** A page of one row under a header "Key: X", the word drawn as plain strokes. `more`: letters run on after X. */
export function jianpuKeyPage(letter, { more = false } = {}) {
  const { image, measures } = jianpuPage();
  const top = 50, base = top + 24, x = 120;
  rect(image, x, top, x + 4, base); // K
  for (let i = 0; i < 12; i++) { rect(image, x + 4 + i, top + 11 - i, x + 8 + i, top + 13 - i); rect(image, x + 4 + i, top + 11 + i, x + 8 + i, top + 13 + i); }
  for (const dy of [8, 14, 21]) rect(image, x + 22, top + dy, x + 36, top + dy + 3); // e
  rect(image, x + 22, top + 8, x + 25, top + 24);
  rect(image, x + 33, top + 8, x + 36, top + 17);
  rect(image, x + 40, top + 8, x + 43, base); // y
  rect(image, x + 50, top + 8, x + 53, base + 8);
  rect(image, x + 40, base - 3, x + 53, base);
  for (const dy of [9, 19]) rect(image, x + 58, top + dy, x + 63, top + dy + 5);
  glyph(image, APP_LETTERS[letter][0], x + 74, top, 24);
  if (more) rect(image, x + 100, top + 8, x + 112, base);
  return { image, measures };
}

