// Drawing and light-spoiling helpers for tools/challenge.js.
// Reuses exported glyph helpers from tools/drawn.js without editing it.
import { writeFileSync } from 'node:fs';
import { drawThree, drawGlyph } from './drawn.js';
import { DIGITS } from '../src/reader/jianpu-templates.js';
import { APP_LETTERS } from '../src/reader/jianpu-app-letters.js';

/** Deterministic PRNG (Mulberry32), returning floats in [0, 1). */
export function createRng(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Write an 8-bit greyscale image as binary PGM (P5). */
export function writePgm(path, { width, height, data }) {
  const header = Buffer.from(`P5\n${width} ${height}\n255\n`, 'ascii');
  writeFileSync(path, Buffer.concat([header, Buffer.from(data.buffer, data.byteOffset, width * height)]));
}

/* ---------- raster primitives ---------- */

const white = (width, height) => ({ width, height, data: new Uint8Array(width * height).fill(255) });
const clamp255 = v => v < 0 ? 0 : v > 255 ? 255 : Math.round(v);

function rect(img, x0, y0, x1, y1, level = 0) {
  const xa = Math.max(0, Math.floor(x0)), xb = Math.min(img.width, Math.ceil(x1));
  const ya = Math.max(0, Math.floor(y0)), yb = Math.min(img.height, Math.ceil(y1));
  for (let y = ya; y < yb; y++) for (let x = xa; x < xb; x++) {
    const cover = (Math.min(x + 1, x1) - Math.max(x, x0)) * (Math.min(y + 1, y1) - Math.max(y, y0));
    if (cover <= 0) continue;
    const k = y * img.width + x;
    img.data[k] = Math.min(img.data[k], Math.round(255 - (255 - level) * cover));
  }
}

function dot(img, cx, cy, r, level = 0) {
  const xa = Math.max(0, Math.floor(cx - r - 1)), xb = Math.min(img.width - 1, Math.ceil(cx + r + 1));
  const ya = Math.max(0, Math.floor(cy - r - 1)), yb = Math.min(img.height - 1, Math.ceil(cy + r + 1));
  for (let y = ya; y <= yb; y++) for (let x = xa; x <= xb; x++) {
    const d = Math.hypot(x + .5 - cx, y + .5 - cy);
    if (d >= r + .7) continue;
    const cover = d <= r - .4 ? 1 : Math.max(0, Math.min(1, (r + .7 - d) / 1.1));
    const k = y * img.width + x;
    img.data[k] = Math.min(img.data[k], Math.round(255 - (255 - level) * cover));
  }
}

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

function polyline(img, pts, r, level = 0) {
  for (let i = 0; i + 1 < pts.length; i++) stroke(img, pts[i][0], pts[i][1], pts[i + 1][0], pts[i + 1][1], r, level);
}

function arcPts(cx, cy, rx, ry, a0, a1, steps = 18) {
  const pts = [];
  for (let i = 0; i <= steps; i++) {
    const a = a0 + (a1 - a0) * i / steps;
    pts.push([cx + rx * Math.cos(a), cy + ry * Math.sin(a)]);
  }
  return pts;
}

/** Tilted notehead oval; `hole > 0` draws a hollow ring (half note). */
function oval(img, cx, cy, rx, ry, hole = 0, angle = -.4, level = 0) {
  const c = Math.cos(angle), s = Math.sin(angle), rad = Math.max(rx, ry) + 1;
  const xa = Math.max(0, Math.floor(cx - rad)), xb = Math.min(img.width - 1, Math.ceil(cx + rad));
  const ya = Math.max(0, Math.floor(cy - rad)), yb = Math.min(img.height - 1, Math.ceil(cy + rad));
  for (let y = ya; y <= yb; y++) for (let x = xa; x <= xb; x++) {
    let cover = 0;
    for (const dx of [.25, .75]) for (const dy of [.25, .75]) {
      const u = (x + dx - cx) * c + (y + dy - cy) * s, v = (y + dy - cy) * c - (x + dx - cx) * s;
      const r = (u / rx) ** 2 + (v / ry) ** 2;
      if (r <= 1 && r >= hole) cover += .25;
    }
    if (cover > 0) {
      const k = y * img.width + x;
      img.data[k] = Math.min(img.data[k], Math.round(255 - (255 - level) * cover));
    }
  }
}

/** Whole notehead: upright wide oval with thick left/right walls and slightly tilted inner cavity. */
function wholeOval(img, cx, cy, sp, level = 0) {
  const rx = sp * .78, ry = sp * .49;
  const ic = Math.cos(.35), is = Math.sin(.35), irx = sp * .36, iry = sp * .31;
  const rad = Math.ceil(rx + 1);
  const xa = Math.max(0, Math.floor(cx - rad)), xb = Math.min(img.width - 1, Math.ceil(cx + rad));
  const ya = Math.max(0, Math.floor(cy - rad)), yb = Math.min(img.height - 1, Math.ceil(cy + rad));
  for (let y = ya; y <= yb; y++) for (let x = xa; x <= xb; x++) {
    let cover = 0;
    for (const dx of [.25, .75]) for (const dy of [.25, .75]) {
      const px = x + dx - cx, py = y + dy - cy;
      if ((px / rx) ** 2 + (py / ry) ** 2 > 1) continue;
      const u = px * ic + py * is, v = py * ic - px * is;
      if ((u / irx) ** 2 + (v / iry) ** 2 >= 1) cover += .25;
    }
    if (cover > 0) {
      const k = y * img.width + x;
      img.data[k] = Math.min(img.data[k], Math.round(255 - (255 - level) * cover));
    }
  }
}

/* ---------- light spoiling (like tools/stress.js) ---------- */

function warp({ width: w, height: h, data: d }, at, around = 255) {
  const o = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const [sx, sy] = at(x, y), X = Math.floor(sx), Y = Math.floor(sy);
    if (X < 0 || Y < 0 || X >= w - 1 || Y >= h - 1) { o[y * w + x] = around; continue; }
    const a = sx - X, b = sy - Y, k = Y * w + X;
    o[y * w + x] = (d[k] * (1 - a) + d[k + 1] * a) * (1 - b) + (d[k + w] * (1 - a) + d[k + w + 1] * a) * b;
  }
  return { width: w, height: h, data: o };
}

function lightBlur(img) {
  const { width: w, height: h } = img;
  let s = Float32Array.from(img.data);
  const w0 = .56, w1 = .22;
  for (const [dx, dy] of [[1, 0], [0, 1]]) {
    const o = new Float32Array(s.length);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const xm = Math.max(0, x - dx), ym = Math.max(0, y - dy);
      const xp = Math.min(w - 1, x + dx), yp = Math.min(h - 1, y + dy);
      o[y * w + x] = w1 * s[ym * w + xm] + w0 * s[y * w + x] + w1 * s[yp * w + xp];
    }
    s = o;
  }
  return { width: w, height: h, data: Uint8Array.from(s) };
}

/** Lightly spoil a clean page: 1-3 deg tilt, uneven light, grey contrast lift, and light blur. */
export function spoilPage(img, rng) {
  const deg = (rng() < .5 ? -1 : 1) * (1 + rng() * 2);
  const rad = deg * Math.PI / 180, c = Math.cos(rad), s = Math.sin(rad);
  const cx = img.width / 2, cy = img.height / 2;
  const tilted = warp(img, (x, y) => [cx + (x - cx) * c + (y - cy) * s, cy - (x - cx) * s + (y - cy) * c], 255);
  const blurred = lightBlur(tilted);

  const floor = 25 + rng() * 30;           // grey lift (black -> dark grey)
  const range = .66 + rng() * .14;         // contrast compression
  const gx = (rng() < .5 ? 1 : -1) * (.12 + rng() * .16);
  const gy = (rng() < .5 ? 1 : -1) * (.06 + rng() * .10);
  const { width: w, height: h, data } = blurred;
  const out = new Uint8Array(data.length);
  for (let y = 0, k = 0; y < h; y++) {
    const ny = y / h - .5;
    for (let x = 0; x < w; x++, k++) {
      const nx = x / w - .5;
      const light = Math.max(.58, Math.min(1.05, 1 - gx * nx - gy * ny));
      out[k] = clamp255((floor + data[k] * range) * light);
    }
  }
  return { width: w, height: h, data: out };
}

/* ---------- staff glyphs ---------- */

const STEPS = 'CDEFGAB';
const diatonic = (step, oct) => oct * 7 + STEPS.indexOf(step);
const yOfPitch = (step, oct, bottom, sp) => bottom - (diatonic(step, oct) - 30) * (sp / 2);

const SHARP_POS = [['F', 5], ['C', 5], ['G', 5], ['D', 5], ['A', 4], ['E', 5], ['B', 4]];
const FLAT_POS = [['B', 4], ['E', 5], ['A', 4], ['D', 5], ['G', 4], ['C', 5], ['F', 4]];
const KEY_FIFTHS = { C: 0, G: 1, D: 2, A: 3, E: 4, B: 5, 'F#': 6, F: -1, Bb: -2, Eb: -3, Ab: -4, Db: -5, Gb: -6 };

function drawClef(img, x, top, sp, weight = 1) {
  const r = Math.max(1.0, sp * .095 * weight);
  stroke(img, x + sp * 1.0, top - sp * 1.25, x + sp * 1.0, top + sp * 4.95, r);
  polyline(img, arcPts(x + sp * 1.0, top - sp * .2, sp * .55, sp * 1.0, -Math.PI * .5, Math.PI * .5, 14), r);
  polyline(img, arcPts(x + sp * 1.0, top + sp * 2.4, sp * .95, sp * 1.3, Math.PI * .4, Math.PI * 2.1, 20), r);
}

function drawSharp(img, cx, cy, sp, weight = 1) {
  const vr = Math.max(.85, sp * .065 * weight);
  const dx = sp * .23, halfH = sp * 1.30;
  stroke(img, cx - dx, cy - halfH, cx - dx, cy + halfH, vr);
  stroke(img, cx + dx, cy - halfH, cx + dx, cy + halfH, vr);
  const barW = sp * .54, barH = Math.max(.9, sp * .12 * weight), tilt = sp * .12;
  for (const dy of [-sp * .42, sp * .42]) {
    stroke(img, cx - barW, cy + dy + tilt, cx + barW, cy + dy - tilt, barH);
  }
}

function drawFlat(img, cx, cy, sp, weight = 1) {
  const vr = Math.max(1.15, sp * .085 * weight);
  const sx = cx - sp * .24;
  stroke(img, sx, cy - sp * 1.72, sx, cy + sp * .54, vr);
  // teardrop bowl: bold enough to survive 9 px resampling + blur without closing upper right
  polyline(img, arcPts(sx + sp * .05, cy + sp * .05, sp * .50, sp * .49, -Math.PI * .46, Math.PI * .52, 16), Math.max(1.2, vr * 1.18));
  polyline(img, arcPts(sx + sp * .03, cy + sp * .07, sp * .46, sp * .43, -Math.PI * .30, Math.PI * .36, 12), Math.max(1.4, vr * 1.55));
}

function drawNatural(img, cx, cy, sp, weight = 1) {
  const vr = Math.max(.85, sp * .065 * weight);
  const dx = sp * .25;
  stroke(img, cx - dx, cy - sp * 1.34, cx - dx, cy + sp * .52, vr);
  stroke(img, cx + dx, cy - sp * .52, cx + dx, cy + sp * 1.34, vr);
  const barR = Math.max(.9, sp * .115 * weight);
  stroke(img, cx - dx, cy - sp * .38, cx + dx, cy - sp * .50, barR);
  stroke(img, cx - dx, cy + sp * .50, cx + dx, cy + sp * .38, barR);
}

function drawStaffAcc(img, type, cx, cy, sp, weight) {
  if (type === '#') drawSharp(img, cx, cy, sp, weight);
  else if (type === 'b') drawFlat(img, cx, cy, sp, weight);
  else if (type === 'n') drawNatural(img, cx, cy, sp, weight);
}

function drawStaffTime(img, time, cx, top, sp, weight, commonC) {
  if (time === '4/4' && commonC) {
    const cy = top + 2 * sp, r = Math.max(1.2, sp * .12 * weight);
    polyline(img, arcPts(cx + sp * .05, cy, sp * .62, sp * .94, Math.PI * .24, Math.PI * 1.76, 22), r);
    polyline(img, arcPts(cx + sp * .08, cy, sp * .56, sp * .82, Math.PI * .72, Math.PI * 1.28, 12), r * 1.25);
    return;
  }
  const [num, den] = time.split('/');
  const h = sp * 1.84;
  const dw = Math.min(weight, .92);
  drawGlyph(img, num, cx, top + sp * .98, h, { style: 'sans', weight: dw });
  drawGlyph(img, den, cx, top + sp * 3.02, h, { style: 'sans', weight: dw });
}

function drawRepeatDots(img, x, top, sp) {
  const dr = Math.max(1.3, sp * .19);
  dot(img, x, top + 1.5 * sp, dr);
  dot(img, x, top + 2.5 * sp, dr);
}

function drawStaffBar(img, x, top, bottom, sp, lineThick, kind, level = 0) {
  const thinW = Math.max(1.2, lineThick);
  const thickW = Math.max(2.6, sp * .40);
  const gap = sp * .30;
  if (kind === 'repeatStart') {
    rect(img, x, top, x + thickW, bottom + lineThick, level);
    rect(img, x + thickW + gap, top, x + thickW + gap + thinW, bottom + lineThick, level);
    drawRepeatDots(img, x + thickW + gap + thinW + sp * .55, top, sp);
    return x + thickW + gap + thinW + sp * .95;
  }
  if (kind === 'repeatEnd') {
    const thickX = x - thickW, thinX = thickX - gap - thinW;
    drawRepeatDots(img, thinX - sp * .55, top, sp);
    rect(img, thinX, top, thinX + thinW, bottom + lineThick, level);
    rect(img, thickX, top, x, bottom + lineThick, level);
    return x;
  }
  if (kind === 'repeatBoth') {
    const thickX = x - thickW / 2;
    const thinL = thickX - gap - thinW, thinR = thickX + thickW + gap;
    drawRepeatDots(img, thinL - sp * .55, top, sp);
    rect(img, thinL, top, thinL + thinW, bottom + lineThick, level);
    rect(img, thickX, top, thickX + thickW, bottom + lineThick, level);
    rect(img, thinR, top, thinR + thinW, bottom + lineThick, level);
    drawRepeatDots(img, thinR + thinW + sp * .55, top, sp);
    return thinR + thinW + sp * .95;
  }
  if (kind === 'final') {
    const thickX = x - thickW, thinX = thickX - gap - thinW;
    rect(img, thinX, top, thinX + thinW, bottom + lineThick, level);
    rect(img, thickX, top, x, bottom + lineThick, level);
    return x;
  }
  if (kind === 'double') {
    rect(img, x - gap - thinW, top, x - gap, bottom + lineThick, level);
    rect(img, x - thinW, top, x, bottom + lineThick, level);
    return x;
  }
  rect(img, x - thinW, top, x, bottom + lineThick, level);
  return x;
}

function drawStaffRest(img, dur, cx, top, sp, weight) {
  const r = Math.max(.95, sp * .10 * weight);
  if (dur === 'w') {
    rect(img, cx - sp * .62, top + sp, cx + sp * .62, top + sp * 1.48);
  } else if (dur === 'h') {
    rect(img, cx - sp * .62, top + sp * 1.52, cx + sp * .62, top + sp * 2.0);
  } else if (dur === 'q') {
    const y0 = top + sp * .58;
    polyline(img, [
      [cx - sp * .16, y0], [cx + sp * .30, y0 + sp * .74],
      [cx - sp * .28, y0 + sp * 1.44], [cx + sp * .24, y0 + sp * 2.12],
      [cx - sp * .16, y0 + sp * 2.54], [cx + sp * .08, y0 + sp * 2.88],
    ], Math.max(1.1, sp * .115 * weight));
  } else if (dur === 'e') {
    const y0 = top + sp * 1.15;
    dot(img, cx - sp * .25, y0 + sp * .24, sp * .24);
    polyline(img, [[cx - sp * .22, y0 + sp * .32], [cx + sp * .26, y0 + sp * .20], [cx - sp * .10, y0 + sp * 1.75]], r);
  } else if (dur === 's') {
    const y0 = top + sp * .82;
    const tr = Math.max(.8, sp * .085 * weight);
    dot(img, cx - sp * .22, y0 + sp * .30, sp * .29);
    dot(img, cx - sp * .36, y0 + sp * 1.22, sp * .29);
    polyline(img, [[cx - sp * .16, y0 + sp * .38], [cx + sp * .30, y0 + sp * .24], [cx - sp * .24, y0 + sp * 2.70]], tr);
    polyline(img, [[cx - sp * .30, y0 + sp * 1.28], [cx + sp * .10, y0 + sp * 1.14]], tr);
  }
}

function drawFlags(img, stemX, tipY, up, sp, count) {
  const dir = up ? 1 : -1;
  for (let f = 0; f < count; f++) {
    const yBase = tipY + dir * f * sp * .72;
    const width = Math.max(5, Math.round(sp * .78));
    const thick = sp * .38;
    for (let i = 0; i <= width; i++) {
      const u = i / width;
      const y = yBase + dir * (u * sp * .95);
      rect(img, stemX + i, Math.min(y, y + dir * thick), stemX + i + 1.4, Math.max(y, y + dir * thick));
    }
  }
}

function drawStaffCurve(img, xa, xb, ya, yb, above, sp, weight = 1) {
  const dir = above ? -1 : 1;
  const span = Math.abs(xb - xa);
  const depth = sp * Math.min(1.1, .52 + span / (sp * 16) * .45);
  const r = Math.max(.85, sp * .065 * weight);
  const steps = Math.max(16, Math.round(span / 3));
  const pts = [];
  for (let i = 0; i <= steps; i++) {
    const u = i / steps;
    pts.push([xa + (xb - xa) * u, ya + (yb - ya) * u + dir * depth * 4 * u * (1 - u)]);
  }
  polyline(img, pts, r);
}

function drawHalfCurve(img, xa, xb, y, above, sp, outgoing, weight = 1) {
  const dir = above ? -1 : 1, depth = sp * .55, r = Math.max(.85, sp * .065 * weight);
  const pts = [];
  for (let i = 0; i <= 14; i++) {
    const t = i / 14;
    const u = outgoing ? t * .5 : .5 + t * .5;
    pts.push([xa + (xb - xa) * t, y + dir * depth * 4 * u * (1 - u)]);
  }
  polyline(img, pts, r);
}

function drawTripletBracket(img, xL, xR, y, above, sp, { style = 'serif', slant = .25, weight = 1 } = {}) {
  const r = Math.max(.8, sp * .058 * weight), dirY = above ? 1 : -1, hook = sp * .55;
  const cx = (xL + xR) / 2, gap = sp * .65;
  stroke(img, xL, y, xL, y + dirY * hook, r);
  if (cx - gap > xL + 1) stroke(img, xL, y, cx - gap, y, r);
  if (xR > cx + gap + 1) stroke(img, cx + gap, y, xR, y, r);
  stroke(img, xR, y, xR, y + dirY * hook, r);
  drawThree(img, cx, y, sp * 1.08, { style, slant });
}

/** Compute beam groups inside one staff measure: arrays of note indices sharing beams. */
function staffBeamGroups(notes, time) {
  const groups = [];
  const beatUnit = time === '6/8' ? 1.5 : 1;
  const durVal = n => ({ w: 4, h: 2, q: 1, e: .5, s: .25 }[n.d]) * (n.dots ? 1.5 : 1) * (n.tuplet === 3 ? 2 / 3 : 1);
  let pos = 0, cur = null;
  const flush = () => { if (cur && cur.indices.length >= 2) groups.push(cur.indices); cur = null; };
  for (let i = 0; i < notes.length; i++) {
    const n = notes[i], v = durVal(n);
    const beamable = n.p && (n.d === 'e' || n.d === 's');
    const beatIdx = Math.floor((pos + 1e-6) / beatUnit);
    if (!beamable) { flush(); pos += v; continue; }
    // keep triplet notes grouped with their own triplet, and non-triplet notes grouped by beat
    const key = n.tuplet === 3 ? `T${n.tripletGroup}` : `B${beatIdx}`;
    if (!cur || cur.key !== key) { flush(); cur = { key, indices: [i] }; }
    else cur.indices.push(i);
    pos += v;
  }
  flush();
  return groups;
}

/* ---------- distractors: vector text, chords, lyrics, endings, section boxes ---------- */

const STROKE_CHARS = {
  A: [[[.08, .95], [.50, .05], [.92, .95]], [[.24, .65], [.76, .65]]],
  B: [[[.14, .05], [.14, .95]], [[.14, .05], [.66, .05], [.84, .18], [.84, .36], [.66, .48], [.14, .48]], [[.66, .48], [.88, .60], [.88, .80], [.68, .95], [.14, .95]]],
  C: [[[.86, .20], [.68, .05], [.32, .05], [.12, .25], [.12, .75], [.32, .95], [.68, .95], [.86, .80]]],
  D: [[[.14, .05], [.14, .95], [.58, .95], [.84, .76], [.84, .24], [.58, .05], [.14, .05]]],
  E: [[[.84, .05], [.16, .05], [.16, .95], [.84, .95]], [[.16, .48], [.70, .48]]],
  F: [[[.84, .05], [.16, .05], [.16, .95]], [[.16, .48], [.68, .48]]],
  G: [[[.86, .20], [.68, .05], [.32, .05], [.12, .25], [.12, .75], [.32, .95], [.70, .95], [.86, .78], [.86, .52], [.52, .52]]],
  I: [[[.26, .05], [.74, .05]], [[.50, .05], [.50, .95]], [[.26, .95], [.74, .95]]],
  O: [[[.30, .05], [.70, .05], [.88, .25], [.88, .75], [.70, .95], [.30, .95], [.12, .75], [.12, .25], [.30, .05]]],
  P: [[[.16, .95], [.16, .05], [.66, .05], [.86, .18], [.86, .40], [.66, .52], [.16, .52]]],
  V: [[[.10, .05], [.50, .95], [.90, .05]]],
  a: [[[.22, .44], [.44, .34], [.72, .34], [.82, .48], [.82, .95]], [[.82, .62], [.34, .62], [.16, .74], [.16, .86], [.34, .95], [.82, .86]]],
  b: [[[.18, .06], [.18, .95]], [[.18, .46], [.54, .36], [.80, .52], [.80, .80], [.54, .95], [.18, .86]]],
  d: [[[.82, .06], [.82, .95]], [[.82, .46], [.46, .36], [.20, .52], [.20, .80], [.46, .95], [.82, .86]]],
  j: [[[.58, .36], [.58, .92], [.42, 1.05], [.24, 1.02]], [[.58, .12], [.58, .16]]],
  m: [[[.08, .95], [.08, .36]], [[.08, .48], [.28, .36], [.48, .48], [.48, .95]], [[.48, .48], [.68, .36], [.88, .48], [.88, .95]]],
  s: [[[.80, .44], [.64, .35], [.30, .35], [.18, .46], [.26, .60], [.72, .66], [.82, .80], [.66, .95], [.28, .95], [.16, .86]]],
  u: [[[.18, .36], [.18, .80], [.36, .95], [.66, .95], [.82, .80]], [[.82, .36], [.82, .95]]],
  '/': [[[.20, .96], [.80, .06]]],
  '#': [[[.30, .14], [.30, .86]], [[.70, .14], [.70, .86]], [[.12, .38], [.88, .32]], [[.12, .68], [.88, .62]]],
  '.': [[[.46, .86], [.54, .86]]],
  '1': [[[.30, .22], [.54, .06], [.54, .94]], [[.32, .94], [.74, .94]]],
  '2': [[[.16, .24], [.32, .06], [.72, .06], [.86, .22], [.84, .42], [.16, .94], [.86, .94]]],
  '4': [[[.68, .94], [.68, .06], [.14, .64], [.88, .64]]],
  '6': [[[.76, .12], [.48, .06], [.22, .22], [.16, .52], [.16, .78], [.34, .94], [.70, .94], [.86, .78], [.84, .56], [.66, .44], [.32, .44], [.16, .58]]],
  '7': [[[.16, .06], [.86, .06], [.40, .94]]],
  '9': [[[.84, .42], [.66, .54], [.32, .54], [.16, .38], [.18, .18], [.36, .06], [.70, .06], [.84, .22], [.84, .66], [.66, .90], [.32, .94]]],
};

function drawStrokeText(img, text, x, y, h, weight = 1) {
  const r = Math.max(.7, h * .065 * weight);
  let cx = x;
  for (const ch of text) {
    const strokes = STROKE_CHARS[ch];
    const cw = ch === '.' ? h * .28 : ch === '/' || ch === '1' || ch === 'I' ? h * .46 : ch === 'm' ? h * .76 : h * .60;
    if (strokes) {
      for (const pts of strokes) {
        polyline(img, pts.map(([u, v]) => [cx + u * cw, y + v * h]), r);
      }
    }
    cx += cw + h * .10;
  }
  return cx - x;
}

/** Draw a CJK-like block of small strokes (lyric distractor, no real words). */
function drawLyricBlock(img, cx, y, size, variant, weight = 1) {
  const r = Math.max(.65, size * .055 * weight);
  const x0 = cx - size / 2, p = (u, v) => [x0 + u * size, y + v * size];
  const seg = (u0, v0, u1, v1) => stroke(img, ...p(u0, v0), ...p(u1, v1), r);
  const k = ((variant % 6) + 6) % 6;
  if (k === 0) {
    seg(.12, .16, .88, .16); seg(.50, .16, .50, .88);
    seg(.22, .44, .78, .44); seg(.14, .88, .86, .88);
    seg(.26, .44, .26, .72); seg(.74, .44, .74, .72);
  } else if (k === 1) {
    seg(.16, .14, .16, .86); seg(.16, .14, .84, .14); seg(.84, .14, .84, .86);
    seg(.16, .50, .84, .50); seg(.16, .86, .84, .86); seg(.50, .14, .50, .86);
  } else if (k === 2) {
    seg(.14, .20, .40, .20); seg(.28, .12, .28, .88); seg(.12, .56, .42, .46);
    seg(.52, .18, .88, .18); seg(.70, .18, .70, .86); seg(.50, .52, .88, .52); seg(.48, .86, .90, .86);
  } else if (k === 3) {
    seg(.50, .08, .50, .22); seg(.12, .24, .88, .24); seg(.12, .24, .12, .40); seg(.88, .24, .88, .40);
    seg(.24, .48, .76, .48); seg(.50, .34, .50, .88); seg(.24, .86, .50, .62); seg(.76, .86, .50, .62);
  } else if (k === 4) {
    seg(.22, .12, .78, .12); seg(.22, .12, .22, .48); seg(.78, .12, .78, .48); seg(.22, .48, .78, .48);
    seg(.12, .68, .88, .68); seg(.50, .48, .50, .92); seg(.20, .90, .44, .74); seg(.80, .90, .56, .74);
  } else {
    seg(.18, .14, .82, .14); seg(.50, .14, .20, .86); seg(.42, .42, .82, .42);
    seg(.82, .42, .74, .86); seg(.36, .66, .76, .66); seg(.16, .88, .88, .88);
  }
}

/** Draw a boxed section label (e.g. [V1], [C], [B]) as a rehearsal mark distractor. */
function drawSectionBox(img, label, x, y, h, weight = 1) {
  const padX = h * .28, padY = h * .18;
  const textH = h * .76;
  const textW = drawStrokeText(img, label, x + padX, y + padY, textH, weight);
  const bw = Math.max(1.0, h * .065 * weight);
  const x1 = x + textW + padX * 2, y1 = y + textH + padY * 2;
  rect(img, x, y, x1, y + bw);
  rect(img, x, y1 - bw, x1, y1);
  rect(img, x, y, x + bw, y1);
  rect(img, x1 - bw, y, x1, y1);
}

/** Draw a first/second ending (volta) bracket above a measure. */
function drawEndingBracket(img, num, x0, x1, y, hookH, digitH, weight = 1) {
  const thick = Math.max(1.1, digitH * .11 * weight);
  rect(img, x0, y, x1, y + thick);
  rect(img, x0, y, x0 + thick, y + hookH);
  if (num === 1) rect(img, x1 - thick, y, x1, y + hookH);
  drawStrokeText(img, `${num}.`, x0 + digitH * .38, y + thick + digitH * .16, digitH, weight);
}

/**
 * Draw a jianpu digit (0-7) from a second, procedural face (seven-segment-like strokes with round joins)
 * that does not come from DIGITS.
 */
const PROC_DIGITS = {
  '0': [
    [[.24, .07], [.76, .07], [.88, .22], [.88, .78], [.76, .93], [.24, .93], [.12, .78], [.12, .22], [.24, .07]],
  ],
  '1': [
    [[.34, .22], [.54, .07], [.54, .93]],
  ],
  '2': [
    [[.14, .22], [.28, .07], [.72, .07], [.86, .22], [.84, .42], [.14, .93], [.88, .93]],
  ],
  '3': [
    [[.16, .16], [.30, .07], [.72, .07], [.86, .20], [.84, .38], [.68, .48], [.40, .48]],
    [[.60, .48], [.86, .60], [.86, .78], [.72, .93], [.28, .93], [.14, .82]],
  ],
  '4': [
    [[.68, .93], [.68, .07], [.12, .64], [.90, .64]],
  ],
  '5': [
    [[.84, .07], [.22, .07], [.16, .46], [.70, .46], [.86, .58], [.86, .78], [.70, .93], [.26, .93], [.14, .82]],
  ],
  '6': [
    [[.76, .10], [.54, .07], [.28, .16], [.14, .38], [.14, .76], [.28, .93], [.72, .93], [.86, .78], [.86, .58], [.70, .46], [.28, .46], [.14, .58]],
  ],
  '7': [
    [[.14, .07], [.86, .07], [.40, .93]],
  ],
};

export function drawProceduralDigit(img, digit, x, y, h, { slant = 0, weight = 1, level = 0 } = {}) {
  const strokes = PROC_DIGITS[digit];
  if (!strokes) return;
  const w = h * .62;
  const x0 = x + (h - w) / 2;
  const r = Math.max(1.3, h * (.072 + (weight - 1) * .03));
  for (const pts of strokes) {
    polyline(img, pts.map(([u, v]) => [x0 + u * w + slant * h * (.5 - v), y + v * h]), r, level);
  }
}

/**
 * Draw a complete generated staff page.
 * spec: { key, time, sp, weight, spacing, lineLevel, threeStyle, threeSlant, commonC, distractors, systems: [ [measure, ...] ] }
 */
export function drawStaffPage(spec) {
  const { key, time, sp, weight, spacing, lineLevel, threeStyle, threeSlant, commonC, systems, distractors = true } = spec;
  const lineThick = Math.max(1.35, sp * .095 * weight);
  const barLevel = Math.min(lineLevel, 70);
  const stemW = Math.max(1.2, sp * .105 * weight);
  const fifths = KEY_FIFTHS[key] ?? 0;
  const keyCount = Math.abs(fifths);

  // Measure horizontal need per event: explicit left & right clearance so accidentals, rests and dots never collide
  const evLeft = n => {
    const signs = (n.lower ?? []).filter(h => h.printedAcc).length + (n.printedAcc ? 1 : 0);
    return (signs ? 2.75 + 1.2 * (signs - 1) : .90) * Math.max(.95, spacing) + (n.lower ? .6 : 0);
  };
  const evRight = n => (!n.p
    ? Math.max(1.90, ({ w: 3.4, h: 2.6, q: 2.1, e: 1.95, s: 1.95 }[n.d] || 2.0) * spacing)
    : ({ w: 3.6, h: 2.7, q: 2.0, e: 1.55, s: 1.35 }[n.d] * spacing)) + (n.dots ? 1.15 : 0);
  const evNeed = n => evLeft(n) + evRight(n);
  const headerSp = 3.4 + (keyCount ? .55 + keyCount * 1.15 : 0) + 2.6;
  const maxSysSp = Math.max(...systems.map(sys => {
    const barsSp = sys.reduce((s, m) => s + Math.max(10.5 * spacing, 4.6 + m.notes.reduce((a, n) => a + evNeed(n), 0) + (m.start === 'repeat' ? 1.8 : 0) + (m.end ? 1.4 : 0)), 0);
    return headerSp + barsSp;
  }));

  const marginX = Math.round(sp * 3.8);
  const width = Math.max(920, Math.round(marginX * 2 + maxSysSp * sp));
  const topPad = Math.round(sp * (distractors ? 8.8 : 9.0));
  const sysStep = Math.round(sp * (distractors ? 15.6 : 12.6));
  const height = Math.max(660, Math.round(topPad + systems.length * sysStep + sp * (distractors ? 3.5 : 3.5)));
  const img = white(width, height);
  const left = marginX, right = width - marginX;

  // Track placed notes globally so cross-bar and cross-system ties/slurs can be drawn cleanly
  const allPlaced = []; // { mIdx, nIdx, sysIdx, note, x, y, up, tipY, stemX, top, bottom, rightEdge }
  const placedByKey = new Map();
  let lyricVar = 0;

  let mGlobal = 0;
  systems.forEach((sys, si) => {
    const top = topPad + si * sysStep, bottom = top + 4 * sp;
    for (let k = 0; k < 5; k++) rect(img, left, top + k * sp, right, top + k * sp + lineThick, lineLevel);
    rect(img, left, top, left + lineThick, bottom + lineThick, lineLevel);

    if (distractors && sys[0]?.section) {
      drawSectionBox(img, sys[0].section, left, top - sp * 6.0, sp * 1.38, weight);
    }

    drawClef(img, left + sp * .5, top, sp, weight);
    let from = left + sp * 3.2;
    if (keyCount > 0) {
      const type = fifths > 0 ? '#' : 'b';
      const posList = fifths > 0 ? SHARP_POS : FLAT_POS;
      from += sp * .45;
      for (let i = 0; i < keyCount; i++) {
        const [st, oct] = posList[i];
        drawStaffAcc(img, type, from + sp * .45, yOfPitch(st, oct, bottom, sp), sp, weight);
        from += sp * 1.12;
      }
    }
    if (si === 0) {
      drawStaffTime(img, time, from + sp * 1.05, top, sp, weight, commonC);
      from += sp * 2.25;
    }

    // If first measure on this staff starts with a repeat, draw it right at `from`
    if (sys[0]?.start === 'repeat') {
      from = drawStaffBar(img, from + sp * .35, top, bottom, sp, lineThick, 'repeatStart', 0) + sp * .25;
    }

    // Allocate measure widths proportionally to their content need
    const needs = sys.map(m => Math.max(10.5 * spacing, 4.6 + m.notes.reduce((a, n) => a + evNeed(n), 0)));
    const totalNeed = needs.reduce((a, b) => a + b, 0);
    const usableW = right - from;
    let curX = from;

    sys.forEach((m, mi) => {
      const mIdx = mGlobal++;
      const mw = usableW * needs[mi] / totalNeed;
      const x0 = curX, x1 = curX + mw;
      curX = x1;

      const nextM = sys[mi + 1];
      let endKind = m.end;
      if (m.end === 'repeat' && nextM?.start === 'repeat') endKind = 'repeatBoth';
      else if (!m.end && nextM?.start === 'repeat') endKind = 'repeatStart';

      // Reserve left/right room inside the measure for signs and dots
      const padL = sp * (mi === 0 ? 1.5 : (m.start === 'repeat' ? 2.2 : 1.5));
      const padR = sp * (endKind === 'repeatEnd' || endKind === 'repeatBoth' ? 2.4 : endKind ? 1.8 : 1.3);
      const innerW = Math.max(sp * 4, (x1 - x0) - padL - padR);

      // Compute note x positions respecting each note's left (accidental) and right (dot/stem) clearance
      const noteNeeds = m.notes.map(evNeed);
      const sumN = noteNeeds.reduce((a, b) => a + b, 0);
      const scaleX = innerW / Math.max(1e-6, sumN);
      let accW = 0;
      const placed = m.notes.map((n, ni) => {
        const lW = evLeft(n) * scaleX, rW = evRight(n) * scaleX;
        const x = x0 + padL + accW + lW;
        accW += lW + rW;
        const y = n.p ? yOfPitch(n.p.step, n.p.oct, bottom, sp) : top + 2 * sp;
        const step = n.p ? diatonic(n.p.step, n.p.oct) - 30 : 4;
        // the notes stacked under it: the outermost one decides the way of the stem
        const under = (n.lower ?? []).map(h => ({ step: diatonic(h.p.step, h.p.oct) - 30, acc: h.printedAcc }));
        const low = under.length ? under.at(-1).step : step;
        const up = (step + low) / 2 < 4;
        const item = { mIdx, nIdx: ni, sysIdx: si, note: n, x, y, step, up, under, low: bottom - low * sp / 2, stemX: null, tipY: null, top, bottom, rightEdge: x1 };
        allPlaced.push(item);
        placedByKey.set(`${mIdx}:${ni}`, item);
        return item;
      });

      // Beams
      const groups = staffBeamGroups(m.notes, time);
      const beamOf = new Map();
      const beamList = [];
      for (const grp of groups) {
        const items = grp.map(i => placed[i]);
        const avgY = items.reduce((s, p) => s + (p.y + p.low) / 2, 0) / items.length;
        const up = avgY >= top + 2 * sp;
        const has16 = items.some(p => p.note.d === 's');
        const stemLen = sp * (has16 ? 3.75 : 3.35);
        const tipY = up ? Math.min(...items.map(p => p.y)) - stemLen : Math.max(...items.map(p => p.low)) + stemLen;
        const info = { up, tipY, items, has16 };
        beamList.push(info);
        for (const p of items) { p.up = up; beamOf.set(p, info); }
      }

      // Several heads on one stem: seconds on both sides of it, signs in as many columns as they need
      const drawStack = (p, b) => {
        const n = p.note, whole = n.d === 'w', heads = [{ step: p.step, acc: n.printedAcc }, ...p.under];
        const order = p.up || whole ? [...heads].reverse() : heads, side = p.up || whole ? 1 : -1;
        order.forEach((h, k) => {
          const prev = order[k - 1];
          h.across = prev && !prev.across && Math.abs(prev.step - h.step) === 1;
          h.x = p.x + (h.across ? side * sp * (whole ? 1.5 : 1.12) : 0);
          h.y = bottom - h.step * sp / 2;
        });
        const ledger = (x, s) => { const ly = bottom - s * sp / 2; rect(img, x - sp * 1.05, ly - lineThick / 2, x + sp * 1.05, ly + lineThick / 2, lineLevel); };
        for (const h of heads) {
          for (let s = -2; s >= h.step; s -= 2) { ledger(p.x, s); if (h.across) ledger(h.x, s); }
          for (let s = 10; s <= h.step; s += 2) { ledger(p.x, s); if (h.across) ledger(h.x, s); }
          if (whole) wholeOval(img, h.x, h.y, sp, 0); else oval(img, h.x, h.y, sp * .66, sp * .46, n.d === 'h' ? .32 : 0);
        }
        const columns = [], left = Math.min(...heads.map(h => h.x));
        for (const h of heads) if (h.acc) {
          let c = columns.findIndex(steps => steps.every(s => Math.abs(s - h.step) >= 6));
          if (c < 0) c = columns.push([]) - 1;
          columns[c].push(h.step);
          drawStaffAcc(img, h.acc, left - sp * (1.44 + 1.15 * c), h.y, sp, weight);
        }
        if (!whole) {
          const sx = p.up ? p.x + sp * .56 : p.x - sp * .56 - stemW, len = n.d === 's' && !b ? sp * 3.8 : sp * 3.4;
          const tip = b ? b.tipY : p.up ? p.y - len : p.low + len, end = p.up ? p.low : p.y;
          p.stemX = sx + stemW / 2; p.tipY = tip;
          rect(img, sx, Math.min(end, tip), sx + stemW, Math.max(end, tip));
          if (!b && (n.d === 'e' || n.d === 's')) drawFlags(img, sx + stemW, tip, p.up, sp, n.d === 's' ? 2 : 1);
        }
        if (n.dots) {
          const rows = new Set(), right = Math.max(...heads.map(h => h.x));
          for (const h of heads) {
            let s = h.step % 2 ? h.step : h.step + 1;
            if (rows.has(s)) s -= 2;
            if (rows.has(s)) continue;
            rows.add(s);
            dot(img, right + sp * (whole ? 1.15 : 1.08), bottom - s * sp / 2, Math.max(1.2, sp * .17));
          }
        }
      };

      // Draw each note / rest
      for (const p of placed) {
        const n = p.note;
        if (!n.p) {
          drawStaffRest(img, n.d, p.x, top, sp, weight);
          if (n.dots) dot(img, p.x + sp * .98, top + 1.5 * sp, Math.max(1.2, sp * .17));
          continue;
        }
        if (p.under.length) { drawStack(p, beamOf.get(p)); continue; }
        // Ledger lines
        if (p.step <= -2) {
          for (let s = -2; s >= p.step; s -= 2) {
            const ly = bottom - s * sp / 2;
            rect(img, p.x - sp * 1.05, ly - lineThick / 2, p.x + sp * 1.05, ly + lineThick / 2, lineLevel);
          }
        } else if (p.step >= 10) {
          for (let s = 10; s <= p.step; s += 2) {
            const ly = bottom - s * sp / 2;
            rect(img, p.x - sp * 1.05, ly - lineThick / 2, p.x + sp * 1.05, ly + lineThick / 2, lineLevel);
          }
        }
        // Accidental
        if (n.printedAcc) drawStaffAcc(img, n.printedAcc, p.x - sp * 1.44, p.y, sp, weight);

        // Notehead
        if (n.d === 'w') {
          wholeOval(img, p.x, p.y, sp, 0);
        } else {
          oval(img, p.x, p.y, sp * .66, sp * .46, n.d === 'h' ? .32 : 0);
          const b = beamOf.get(p);
          const sx = p.up ? p.x + sp * .56 : p.x - sp * .56 - stemW;
          const stemLen = n.d === 's' && !b ? sp * 3.8 : sp * 3.4;
          const tip = b ? b.tipY : (p.up ? p.y - stemLen : p.y + stemLen);
          p.stemX = sx + stemW / 2;
          p.tipY = tip;
          rect(img, sx, Math.min(p.y, tip), sx + stemW, Math.max(p.y, tip));
          if (!b && (n.d === 'e' || n.d === 's')) drawFlags(img, sx + stemW, tip, p.up, sp, n.d === 's' ? 2 : 1);
        }

        // Augmentation dot
        if (n.dots) {
          const onLine = p.step % 2 === 0;
          const dy = onLine ? -sp * .36 : 0;
          const dx = sp * (n.d === 'w' ? 1.15 : 1.08);
          dot(img, p.x + dx, p.y + dy, Math.max(1.2, sp * .17));
        }
      }

      // Draw beams (primary + secondary for 16th notes)
      for (const { up, tipY, items } of beamList) {
        const h1 = sp * .45, h2 = sp * .40, gapB = sp * .30;
        const dir = up ? 1 : -1;
        const xA = items[0].stemX - stemW / 2, xB = items.at(-1).stemX + stemW / 2;
        rect(img, xA, Math.min(tipY, tipY + dir * h1), xB, Math.max(tipY, tipY + dir * h1));

        // Secondary beam segments for 16ths
        const y2 = tipY + dir * (h1 + gapB);
        let i = 0;
        while (i < items.length) {
          if (items[i].note.d !== 's') { i++; continue; }
          let j = i;
          while (j + 1 < items.length && items[j + 1].note.d === 's') j++;
          let sxa, sxb;
          if (j > i) {
            sxa = items[i].stemX - stemW / 2;
            sxb = items[j].stemX + stemW / 2;
          } else {
            // single 16th in a beam (e.g. e. + s): short stub inward
            const stub = sp * 1.15;
            if (i === 0) { sxa = items[i].stemX - stemW / 2; sxb = sxa + stub; }
            else { sxb = items[i].stemX + stemW / 2; sxa = sxb - stub; }
          }
          rect(img, sxa, Math.min(y2, y2 + dir * h2), sxb, Math.max(y2, y2 + dir * h2));
          i = j + 1;
        }
      }

      // Triplets
      let highMusicY = top - sp * 2.6;
      let lowMusicY = bottom + sp * 2.4;
      for (const p of placed) {
        if (!p.note.p) continue;
        highMusicY = Math.min(highMusicY, p.tipY ?? p.y, p.y - sp * (p.note.printedAcc ? 2.0 : 1.0));
        lowMusicY = Math.max(lowMusicY, p.tipY ?? p.y, p.low + sp * (p.note.printedAcc ? 1.8 : 1.0));
      }
      for (const tr of m.triplets ?? []) {
        const grp = placed.slice(tr.from, tr.to + 1);
        const a = grp[0], b = grp.at(-1);
        const allBeamed = grp.every(p => p.note.p && beamOf.has(p) && beamOf.get(p) === beamOf.get(a));
        const beam = allBeamed ? beamOf.get(a) : null;
        const above = beam ? beam.up : true;
        if (!tr.bracket && beam) {
          const midX = (a.stemX + b.stemX) / 2;
          const y3 = above ? Math.min(top - sp * 1.25, beam.tipY - sp * 1.05) : Math.max(bottom + sp * 1.25, beam.tipY + sp * 1.05);
          drawThree(img, midX, y3, sp * 1.08, { style: threeStyle, slant: threeSlant });
          if (above) highMusicY = Math.min(highMusicY, y3 - sp * .65);
          else lowMusicY = Math.max(lowMusicY, y3 + sp * .65);
        } else {
          const xL = a.x - sp * .55, xR = b.x + sp * .55;
          const refY = above
            ? Math.min(top - sp * 1.65, ...grp.map(p => Math.min((p.tipY ?? p.y) - sp * 1.05, p.y - sp * (p.note.printedAcc ? 2.55 : 1.35))))
            : Math.max(bottom + sp * 1.65, ...grp.map(p => Math.max((p.tipY ?? p.y) + sp * 1.05, p.low + sp * (p.note.printedAcc ? 2.15 : 1.35))));
          drawTripletBracket(img, xL, xR, refY, above, sp, { style: threeStyle, slant: threeSlant, weight });
          if (above) highMusicY = Math.min(highMusicY, refY - sp * .65);
          else lowMusicY = Math.max(lowMusicY, refY + sp * .65);
        }
      }

      // Distractors: ending bracket, chord symbols above, lyric-like blocks below
      if (distractors) {
        let chordBottom = Math.min(top - sp * 4.0, highMusicY - sp * 1.1);
        if (m.ending) {
          const brY = Math.min(top - sp * 4.5, highMusicY - sp * 1.5);
          drawEndingBracket(img, m.ending, x0 + sp * .2, x1 - sp * .2, brY, sp * 1.35, sp * 1.0, weight);
          chordBottom = brY - sp * .55;
        }
        if (m.chords?.length) {
          const chH = sp * 1.30;
          const chY = Math.max(top - sp * 6.9, chordBottom - chH);
          for (const ch of m.chords) {
            const p = placed[Math.min(ch.ni, placed.length - 1)];
            if (p) drawStrokeText(img, ch.text, Math.max(x0 + sp * .4, p.x - sp * .5), chY, chH, weight);
          }
        }
        const lyricY = Math.min(bottom + sp * 4.9, Math.max(bottom + sp * 4.0, lowMusicY + sp * .9));
        const lyricSize = sp * 1.08;
        for (const p of placed) {
          const prev = allPlaced[allPlaced.indexOf(p) - 1];
          if (!p.note.p || prev?.note.tie) continue;
          drawLyricBlock(img, p.x, lyricY, lyricSize, lyricVar++, weight);
        }
      }

      // Closing barline of this measure
      if (endKind === 'repeatStart') {
        drawStaffBar(img, x1 - sp * .3, top, bottom, sp, lineThick, 'repeatStart', 0);
      } else if (endKind === 'repeatBoth') {
        drawStaffBar(img, x1, top, bottom, sp, lineThick, 'repeatBoth', 0);
      } else if (endKind === 'repeat') {
        drawStaffBar(img, x1, top, bottom, sp, lineThick, 'repeatEnd', 0);
      } else if (endKind === 'final' || endKind === 'double') {
        drawStaffBar(img, x1, top, bottom, sp, lineThick, endKind, 0);
      } else {
        drawStaffBar(img, Math.round(x1), top, bottom, sp, lineThick, 'plain', barLevel);
      }
    });
  });

  // Keep curves clear of the outer staff lines so a downward arc never closes a white oval against the bottom line
  const clearOuterLine = (y, above, top, bottom) => {
    if (!above && y > bottom - sp * .48 && y < bottom + sp * .38) return bottom + sp * .38;
    if (above && y < top + sp * .48 && y > top - sp * .38) return top - sp * .38;
    return y;
  };

  // Draw ties (within system and across system breaks)
  for (let i = 0; i < allPlaced.length - 1; i++) {
    const a = allPlaced[i], b = allPlaced[i + 1];
    if (!a.note.tie) continue;
    // a stack has one over its top note and one under its lowest
    for (const above of a.under.length ? [true, false] : [!a.up]) {
      const off = (above ? -1 : 1) * sp * .62;
      const ya = clearOuterLine((above ? a.y : a.low) + off, above, a.top, a.bottom);
      const yb = clearOuterLine((above ? b.y : b.low) + off, above, b.top, b.bottom);
      const xOffA = sp * (a.note.d === 'w' ? .90 : .55);
      const xOffB = sp * (b.note.d === 'w' ? .90 : .55);
      if (a.sysIdx === b.sysIdx) {
        drawStaffCurve(img, a.x + xOffA, b.x - xOffB, ya, yb, above, sp, weight);
      } else {
        drawHalfCurve(img, a.x + xOffA, Math.min(right - sp * .25, a.x + sp * 3.2), ya, above, sp, true, weight);
        drawHalfCurve(img, b.x - sp * 1.95, b.x - xOffB, yb, above, sp, false, weight);
      }
    }
  }

  // Draw slurs (2-4 notes, within a system)
  for (const sl of spec.slurs ?? []) {
    const a = placedByKey.get(`${sl.from[0]}:${sl.from[1]}`);
    const b = placedByKey.get(`${sl.to[0]}:${sl.to[1]}`);
    if (!a || !b || a.sysIdx !== b.sysIdx) continue;
    const above = !a.up;
    const off = (above ? -1 : 1) * sp * .72;
    let ya = clearOuterLine((above ? a.y : a.low) + off, above, a.top, a.bottom);
    let yb = clearOuterLine((above ? b.y : b.low) + off, above, b.top, b.bottom);
    // If either end sits just above the bottom line (or below the top line) while bowing outward across it, keep the whole arc outside
    if (!above && (ya >= a.bottom + sp * .30 || yb >= a.bottom + sp * .30)) {
      if (ya > a.bottom - sp * 1.1) ya = Math.max(ya, a.bottom + sp * .38);
      if (yb > b.bottom - sp * 1.1) yb = Math.max(yb, b.bottom + sp * .38);
    } else if (above && (ya <= a.top - sp * .30 || yb <= a.top - sp * .30)) {
      if (ya < a.top + sp * 1.1) ya = Math.min(ya, a.top - sp * .38);
      if (yb < b.top + sp * 1.1) yb = Math.min(yb, b.top - sp * .38);
    }
    drawStaffCurve(img, a.x + sp * .45, b.x - sp * .45, ya, yb, above, sp, weight);
  }

  return img;
}

/* ---------- jianpu glyphs ---------- */

function drawTemplate(img, packed, x, y, h, { slant = 0, weight = 1, level = 0 } = {}) {
  const grid = Array.from(packed, ch => parseInt(ch, 16) / 15);
  const at = (i, j) => grid[Math.max(0, Math.min(19, j)) * 20 + Math.max(0, Math.min(19, i))];
  const bias = (weight - 1) * .25;
  for (let v = 0; v < h; v++) for (let u = 0; u < h; u++) {
    const gx = (u + .5) * 20 / h - .5, gy = (v + .5) * 20 / h - .5;
    const i = Math.floor(gx), j = Math.floor(gy), a = gx - i, b = gy - j;
    const val = (at(i, j) * (1 - a) + at(i + 1, j) * a) * (1 - b) + (at(i, j + 1) * (1 - a) + at(i + 1, j + 1) * a) * b;
    const cover = Math.max(0, Math.min(1, (val + bias - .5) * 3 + .5));
    if (cover <= 0) continue;
    const px = Math.round(x + u + slant * (h / 2 - v)), py = Math.round(y + v);
    if (px < 0 || py < 0 || px >= img.width || py >= img.height) continue;
    const k = py * img.width + px;
    img.data[k] = Math.min(img.data[k], Math.round(255 - (255 - level) * cover));
  }
}

function drawJianpuAcc(img, type, cx, cy, h, weight = 1) {
  const r = Math.max(.85, h * .09 * weight);
  if (type === '#') {
    const dx = h * .18;
    stroke(img, cx - dx, cy - h * .46, cx - dx, cy + h * .46, r);
    stroke(img, cx + dx, cy - h * .46, cx + dx, cy + h * .46, r);
    stroke(img, cx - h * .38, cy - h * .14, cx + h * .38, cy - h * .22, r * 1.15);
    stroke(img, cx - h * .38, cy + h * .22, cx + h * .38, cy + h * .14, r * 1.15);
  } else if (type === 'b') {
    const sx = cx - h * .20;
    stroke(img, sx, cy - h * .48, sx, cy + h * .46, r);
    polyline(img, arcPts(sx + h * .04, cy + h * .18, h * .32, h * .26, -Math.PI * .48, Math.PI * .52, 14), r * 1.15);
  }
}

function drawJianpuCurve(img, x0, x1, y, rise, gap = 0, thick = 2.4) {
  const r = Math.min(30, Math.max(4, (x1 - x0) / 2));
  const mid = (x0 + x1) / 2;
  for (let x = x0; x <= x1; x += .35) {
    if (gap && Math.abs(x - mid) < gap) continue;
    const into = Math.max(0, 1 - Math.min(x - x0, x1 - x) / r);
    const at = y - rise * Math.sqrt(Math.max(0, 1 - into * into));
    rect(img, x, at, x + 1.1, at + thick);
  }
}

function drawJianpuHalfCurve(img, x0, x1, y, rise, outgoing, thick = 2.4) {
  const span = Math.max(4, x1 - x0);
  const r = Math.min(30, span);
  for (let x = x0; x <= x1; x += .35) {
    const d = outgoing ? (x - x0) : (x1 - x);
    const into = Math.max(0, 1 - d / r);
    const at = y - rise * Math.sqrt(Math.max(0, 1 - into * into));
    rect(img, x, at, x + 1.1, at + thick);
  }
}

function drawJianpuBar(img, x, y, dh, weight, kind) {
  const y0 = y - dh * .42, y1 = y + dh * 1.42, cy = y + dh / 2;
  const thinW = Math.max(2, dh * .085 * weight);
  const thickW = Math.max(5, dh * .24 * weight);
  const gap = dh * .16;
  const dr = Math.max(2, dh * .11);
  if (kind === 'repeatStart') {
    rect(img, x, y0, x + thickW, y1);
    rect(img, x + thickW + gap, y0, x + thickW + gap + thinW, y1);
    const dx = x + thickW + gap + thinW + dh * .28;
    dot(img, dx, cy - dh * .28, dr);
    dot(img, dx, cy + dh * .28, dr);
    return dx + dh * .3;
  }
  if (kind === 'repeatEnd') {
    const thickX = x - thickW, thinX = thickX - gap - thinW;
    dot(img, thinX - dh * .28, cy - dh * .28, dr);
    dot(img, thinX - dh * .28, cy + dh * .28, dr);
    rect(img, thinX, y0, thinX + thinW, y1);
    rect(img, thickX, y0, x, y1);
    return x;
  }
  if (kind === 'repeatBoth') {
    const thickX = x - thickW / 2, thinL = thickX - gap - thinW, thinR = thickX + thickW + gap;
    dot(img, thinL - dh * .28, cy - dh * .28, dr);
    dot(img, thinL - dh * .28, cy + dh * .28, dr);
    rect(img, thinL, y0, thinL + thinW, y1);
    rect(img, thickX, y0, thickX + thickW, y1);
    rect(img, thinR, y0, thinR + thinW, y1);
    dot(img, thinR + thinW + dh * .28, cy - dh * .28, dr);
    dot(img, thinR + thinW + dh * .28, cy + dh * .28, dr);
    return thinR + thinW + dh * .6;
  }
  if (kind === 'final') {
    const thickX = x - thickW, thinX = thickX - gap - thinW;
    rect(img, thinX, y0, thinX + thinW, y1);
    rect(img, thickX, y0, x, y1);
    return x;
  }
  if (kind === 'double') {
    rect(img, x - gap - thinW, y0, x - gap, y1);
    rect(img, x - thinW, y0, x, y1);
    return x;
  }
  rect(img, x - thinW, y0, x, y1);
  return x;
}

/**
 * Draw a complete generated jianpu page.
 * spec: { key, time, sp, dh, weight, spacing, fontIdx, slant, threeStyle, threeSlant, keyRight, systems }
 */
export function drawJianpuPage(spec) {
  const { key, time, dh, weight, spacing, fontIdx, digitFace = 'template', slant, threeStyle, threeSlant, keyRight, systems, distractors = true } = spec;
  const beatW = dh * 1.45 * spacing;

  const drawDigit = (ch, x, y, h, opts = {}) => {
    if (digitFace === 'procedural' && PROC_DIGITS[ch]) drawProceduralDigit(img, ch, x, y, h, opts);
    else drawTemplate(img, DIGITS[ch][fontIdx], x, y, h, opts);
  };

  const evSlots = n => {
    const dashCount = n.dashes || 0;
    const base = n.d === 's' ? .95 : n.d === 'e' ? 1.08 : 1.18;
    return base + dashCount * .95 + (n.acc ? .62 : 0) + (n.dots ? .48 : 0);
  };
  const maxRowSlots = Math.max(...systems.map(sys =>
    sys.reduce((s, m) => s + Math.max(4.5, 1.4 + m.notes.reduce((a, n) => a + evSlots(n), 0) + (m.start === 'repeat' ? .9 : 0) + (m.end ? .9 : 0)), 0)
  ));

  const marginX = Math.round(dh * 3.5);
  const width = Math.max(1500, Math.round(marginX * 2 + maxRowSlots * beatW));
  const topPad = Math.round(dh * (distractors ? 6.6 : 5.2));
  const rowStep = Math.round(dh * (distractors ? 7.8 : 6.0));
  const height = Math.max(700, Math.round(topPad + systems.length * rowStep + dh * (distractors ? 3.5 : 2.5)));
  const img = white(width, height);
  const left = marginX, right = width - marginX;

  // Header: 1=Key and stacked time signature
  const hdrH = Math.round(dh * .85);
  const hdrY = Math.round(dh * 1.2);
  const keyX = keyRight ? right - hdrH * 4.5 : left;
  drawDigit('1', keyX, hdrY, hdrH, { weight });
  const eqX = keyX + hdrH * 1.05;
  rect(img, eqX, hdrY + hdrH * .32, eqX + hdrH * .68, hdrY + hdrH * .44);
  rect(img, eqX, hdrY + hdrH * .58, eqX + hdrH * .68, hdrY + hdrH * .70);
  let lx = eqX + hdrH * .95;
  const keyLetter = key[0], keySign = key.slice(1);
  if (keySign) {
    drawJianpuAcc(img, keySign, lx + hdrH * .20, hdrY + hdrH * .22, hdrH * .52, weight);
    lx += hdrH * .62;
  }
  drawTemplate(img, APP_LETTERS[keyLetter][0], lx, hdrY, hdrH, { weight });

  // Time signature (above first row, beside 1=X)
  const [tNum, tDen] = time.split('/');
  const tx = keyRight ? left + dh * .4 : lx + hdrH * 1.8;
  const tH = Math.round(dh * .60);
  const tMidY = hdrY + hdrH * .5;
  const drawTimeDigit = (ch, cx, cy) => {
    if (DIGITS[ch]) drawDigit(ch, Math.round(cx - tH / 2), Math.round(cy - tH / 2), tH, { weight });
    else drawGlyph(img, ch, cx, cy, tH, { style: 'sans', weight });
  };
  drawTimeDigit(tNum, tx + tH * .5, tMidY - tH * .76);
  rect(img, tx - tH * .05, tMidY - Math.max(1.5, dh * .05), tx + tH * 1.05, tMidY + Math.max(1.5, dh * .05));
  drawTimeDigit(tDen, tx + tH * .5, tMidY + tH * .76);

  const allPlaced = [];
  const placedByKey = new Map();
  let mGlobal = 0, lyricVar = 0;

  systems.forEach((sys, si) => {
    const y = topPad + si * rowStep, cy = y + dh / 2, bot = y + dh;
    const uThick = Math.max(2, Math.round(dh * .085 * weight));
    const u1Y = bot + Math.round(dh * .18);
    const u2Y = u1Y + uThick + Math.max(3, Math.round(dh * .14));
    const dotR = Math.max(2, dh * .10);

    if (distractors && sys[0]?.section) {
      drawSectionBox(img, sys[0].section, left - dh * .3, y - dh * 3.15, dh * .85, weight);
    }

    let startX = left;
    if (sys[0]?.start === 'repeat') {
      startX = drawJianpuBar(img, left, y, dh, weight, 'repeatStart') + dh * .25;
    } else {
      drawJianpuBar(img, left + Math.max(2, dh * .085 * weight), y, dh, weight, 'plain');
    }

    const needs = sys.map(m => Math.max(4.5, 1.4 + m.notes.reduce((a, n) => a + evSlots(n), 0)));
    const totalNeed = needs.reduce((a, b) => a + b, 0);
    const usableW = right - startX;
    let curX = startX;

    sys.forEach((m, mi) => {
      const mIdx = mGlobal++;
      const mw = usableW * needs[mi] / totalNeed;
      const x0 = curX, x1 = curX + mw;
      curX = x1;

      const nextM = sys[mi + 1];
      let endKind = m.end;
      if (m.end === 'repeat' && nextM?.start === 'repeat') endKind = 'repeatBoth';
      else if (!m.end && nextM?.start === 'repeat') endKind = 'repeatStart';

      const padL = dh * (mi === 0 ? .75 : (m.start === 'repeat' ? 1.15 : .72));
      const padR = dh * (endKind === 'repeat' || endKind === 'repeatBoth' ? 1.35 : endKind ? 1.05 : .82);
      const innerW = Math.max(dh * 2.5, (x1 - x0) - padL - padR);

      const slots = m.notes.map(evSlots);
      const sumS = slots.reduce((a, b) => a + b, 0);
      let accS = 0;

      const placed = m.notes.map((n, ni) => {
        const wSlot = innerW * slots[ni] / Math.max(1e-6, sumS);
        const leadAcc = n.acc ? dh * .65 : 0;
        const unit = (wSlot - leadAcc) / (1 + (n.dashes || 0));
        const gx = Math.min(x1 - padR - dh * .85, x0 + padL + accS + leadAcc + Math.max(0, (unit - dh) * .35));
        const cx = gx + dh / 2;
        accS += wSlot;

        // Digit glyph
        drawDigit(n.digit, Math.round(gx), Math.round(y), dh, { slant, weight });

        // Accidental (raised to top-left, aligned to the digit's real left ink edge)
        if (n.acc) {
          const accX = n.digit === '1' ? gx + dh * .02 : gx - dh * .22;
          drawJianpuAcc(img, n.acc, accX, y + dh * .05, dh * .56, weight);
        }

        // High octave dots
        for (let k = 0; k < (n.up || 0); k++) {
          dot(img, cx, y - dh * (.24 + k * .26), dotR);
        }

        // Augmentation dot
        if (n.dots) {
          dot(img, gx + dh * 1.05, cy, dotR);
        }

        // Dashes for h / h. / w
        for (let d = 0; d < (n.dashes || 0); d++) {
          const dx = gx + (d + 1) * unit + dh * .15;
          rect(img, dx, cy - uThick * .6, dx + dh * .68, cy + uThick * .6);
        }

        const under = n.d === 's' ? 2 : n.d === 'e' ? 1 : 0;
        const item = { mIdx, nIdx: ni, sysIdx: si, note: n, gx, cx, y, top: y, bot, under };
        allPlaced.push(item);
        placedByKey.set(`${mIdx}:${ni}`, item);
        return item;
      });

      // Underlines: join consecutive underlined notes within each beat/triplet, single note gets its own underline
      const beatUnit = time === '6/8' ? 1.5 : 1;
      const durVal = n => ({ w: 4, h: 2, q: 1, e: .5, s: .25 }[n.d]) * (n.dots ? 1.5 : 1) * (n.tuplet === 3 ? 2 / 3 : 1);
      const drawUnderLevel = (lvl, yLine) => {
        let pos = 0, run = null;
        const flush = () => {
          if (!run) return;
          const xa = run.items[0].gx - dh * .05;
          const xb = run.items.at(-1).gx + dh * 1.05;
          // ensure single note underline is at least 0.85 * dh wide (reader minLen is 0.62 * dh)
          const minW = dh * .9;
          const mid = (xa + xb) / 2;
          const xL = Math.min(xa, mid - minW / 2), xR = Math.max(xb, mid + minW / 2);
          rect(img, xL, yLine, xR, yLine + uThick);
          run = null;
        };
        for (let i = 0; i < placed.length; i++) {
          const p = placed[i], n = p.note, v = durVal(n);
          const keyG = n.tuplet === 3 ? `T${n.tripletGroup}` : `B${Math.floor((pos + 1e-6) / beatUnit)}`;
          if (p.under >= lvl) {
            if (!run || run.key !== keyG) { flush(); run = { key: keyG, items: [p] }; }
            else run.items.push(p);
          } else flush();
          pos += v;
        }
        flush();
      };
      drawUnderLevel(1, u1Y);
      drawUnderLevel(2, u2Y);

      // Low octave dots (placed below any underlines!)
      for (const p of placed) {
        if (!p.note.down) continue;
        const underBot = p.under === 2 ? u2Y + uThick : p.under === 1 ? u1Y + uThick : bot;
        for (let k = 0; k < p.note.down; k++) {
          dot(img, p.cx, underBot + dh * (.24 + k * .26), dotR);
        }
      }

      // Triplets (arc with 3 in gap, or arc with 3 over it)
      const curveThick = Math.max(2, dh * .075 * weight);
      for (const tr of m.triplets ?? []) {
        const grp = placed.slice(tr.from, tr.to + 1);
        const a = grp[0], b = grp.at(-1);
        const maxUp = Math.max(...grp.map(p => p.note.up || 0));
        const baseY = y - dh * (.22 + maxUp * .28);
        const rise = dh * .42;
        const midX = (a.cx + b.cx) / 2;
        const threeH = Math.round(dh * .56);
        if (tr.bracket) {
          // broken curve with 3 cleanly inside its gap
          drawJianpuCurve(img, a.cx, b.cx, baseY, rise, dh * .48, curveThick);
          drawThree(img, midX, baseY - rise, threeH, { style: threeStyle, slant: threeSlant });
        } else {
          // continuous curve with 3 clearly separated above its peak
          drawJianpuCurve(img, a.cx, b.cx, baseY, rise, 0, curveThick);
          drawThree(img, midX, baseY - rise - threeH * .5 - dh * .16, threeH, { style: threeStyle, slant: threeSlant });
        }
      }

      // Distractors: ending bracket, chord symbols above, lyric-like blocks below
      if (distractors) {
        let chordY = y - dh * 2.85;
        if (m.ending) {
          const brY = y - dh * 2.15;
          drawEndingBracket(img, m.ending, x0 + dh * .15, x1 - dh * .15, brY, dh * .55, dh * .48, weight);
          chordY = y - dh * 3.30;
        }
        if (m.chords?.length) {
          const chH = dh * .68;
          for (const ch of m.chords) {
            const p = placed[Math.min(ch.ni, placed.length - 1)];
            if (!p) continue;
            // Avoid overlapping a section box at the very start of the row
            const cxStart = mi === 0 && ch.ni === 0 && sys[0]?.section ? Math.max(p.gx, left + dh * 1.9) : p.gx;
            drawStrokeText(img, ch.text, cxStart, chordY, chH, weight);
          }
        }
        const lyricY = bot + dh * 1.50;
        const lyricSize = dh * .90;
        for (const p of placed) {
          const prev = allPlaced[allPlaced.indexOf(p) - 1];
          if (p.note.digit === '0' || prev?.note.tie) continue;
          drawLyricBlock(img, p.cx, lyricY, lyricSize, lyricVar++, weight);
        }
      }

      // Closing barline
      if (endKind === 'repeatStart') drawJianpuBar(img, x1 - dh * .2, y, dh, weight, 'repeatStart');
      else if (endKind === 'repeatBoth') drawJianpuBar(img, x1, y, dh, weight, 'repeatBoth');
      else if (endKind === 'repeat') drawJianpuBar(img, x1, y, dh, weight, 'repeatEnd');
      else if (endKind === 'final' || endKind === 'double') drawJianpuBar(img, x1, y, dh, weight, endKind);
      else drawJianpuBar(img, x1, y, dh, weight, 'plain');
    });
  });

  // Draw ties (within row and across row breaks)
  const curveThick = Math.max(2, dh * .075 * weight);
  for (let i = 0; i < allPlaced.length - 1; i++) {
    const a = allPlaced[i], b = allPlaced[i + 1];
    if (!a.note.tie) continue;
    const rise = dh * .40;
    if (a.sysIdx === b.sysIdx) {
      const up = Math.max(a.note.up || 0, b.note.up || 0);
      const baseY = a.y - dh * (.20 + up * .28);
      drawJianpuCurve(img, a.cx, b.cx, baseY, rise, 0, curveThick);
    } else {
      const baseA = a.y - dh * (.20 + (a.note.up || 0) * .28);
      const baseB = b.y - dh * (.20 + (b.note.up || 0) * .28);
      drawJianpuHalfCurve(img, a.cx, Math.min(right - dh * .15, a.cx + dh * 1.8), baseA, rise, true, curveThick);
      drawJianpuHalfCurve(img, Math.max(left + dh * .2, b.cx - dh * 1.4), b.cx, baseB, rise, false, curveThick);
    }
  }

  // Draw slurs (2-4 notes within a row)
  for (const sl of spec.slurs ?? []) {
    const a = placedByKey.get(`${sl.from[0]}:${sl.from[1]}`);
    const b = placedByKey.get(`${sl.to[0]}:${sl.to[1]}`);
    if (!a || !b || a.sysIdx !== b.sysIdx) continue;
    const idxA = allPlaced.indexOf(a), idxB = allPlaced.indexOf(b);
    const maxUp = Math.max(...allPlaced.slice(idxA, idxB + 1).map(p => p.note.up || 0));
    const baseY = a.y - dh * (.22 + maxUp * .28);
    drawJianpuCurve(img, a.cx, b.cx, baseY, dh * .44, 0, curveThick);
  }

  return img;
}
