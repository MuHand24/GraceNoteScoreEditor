// Finds the printed figure 3 of a triplet on a flattened staff strip (staff spacing = SP) by comparing the ink
// with the shape of a 3 in several fonts. The strip is searched itself, not its pieces of ink: the figure
// often touches a lyric, a bracket, a beam or a staff line. Pure; no dependencies.
import { SP, HEIGHT } from './staff-lines.js';

// [name, width / height, 16 x 22 ink coverage, one hex digit a cell]: the figure 3 drawn large in an openly
// licensed font and scaled down. Sources: Leipzig and Bravura (music fonts, SIL OFL 1.1); "serif", "serif-bold",
// "serif-bold-italic" and "serif-italic" from Foxit Serif, the PDFium fonts in vendor/pdfjs/standard_fonts
// (Copyright 2014 PDFium Authors, BSD-3-Clause, see LICENSE_FOXIT there); "sans" and "sans-bold" from
// Liberation Sans (SIL OFL 1.1, LICENSE_LIBERATION there); "wide-bold-italic" from DejaVu Serif Bold Italic
// (DejaVu licence, from Bitstream Vera).
const THREES = [
  ['Leipzig', 0.782, '00000004befeb7100000007f956bffc1000005fe0000dff900000cff3000affd00001fff8000afff00000dff8000bffe000002970000effa000000000006fff300000000005eff60000003679dffe500000009fffff9200000000236dff70000000000001eff50000000000009ffd0000010000009fff3003ef800000bfff400bfff40001efff200efff40006fffd000fff90001efff4000aff1001bfff700002cfa56cffe600000006ceffc82000000'],
  ['Bravura', 0.773, '00000039dffd9200000009fecdffff7000008ff2004efff50001effb0008fffc0004ffff2006ffff0005ffff1007fffe0001eff9000bfffa00002750003fffe20000000003dffe4000000356afff910000000ffffff7000000000357dfff9000000000002efff6000000000009fffc0006b9100007fffe007fff800008fffd00dfffa0000cfffa00ffff70003ffff500dffa1000bfffb0008fb0001afffd10001bfa89efffa10000006befec82000000'],
  ['serif', 0.562, '000037beffeb7100002afffeeffffd2003ee8300028fffd12ea100000006fff5a70000000000dff7300000000000cff2000000000002fe5000000000001cd3000000000005d7000000000027dffe700000005dfffffffb100000111248efffb000000000001cfff6000000000001dffc0000000000006fff0000000000002fff0000000000000efe0000000000001ff90000000000005fe29dc610000003ed30dfffe84235ae810029ceffedb8400000'],
  ['sans-bold', 0.701, '00016bdffec82000004dfffffffff70003ffffffffffff700dffffa66affffe14ffff600008ffff47fffe000002ffff600123000001ffff500000000005ffff10000000016efff80000004eefffff800000005fffff92000000005ffffffe700000002778cffffb000000000005ffff700000000000afffd346740000008ffffdfffc000000afffe9ffff600003ffffc2fffffb87afffff607ffffffffffffc0006efffffffffa1000017beffec93000'],
  ['serif-bold', 0.644, '000016beffd930000005effffffff800007fb89dffffff4005d300007fffff801c2000000cffff900000000008ffff700000000009fffe10000000001effc30000000002cffe6000000005affffffc20000019dfffffffd100000004cffffff70000000006effffd00000000003effff000000000008fffe000000000003fffc000000000001fff6189610000001ffd0cfffd3000005fe30efffff60002de3006ffffffb8ae91000039defeda6100000'],
  ['sans', 0.671, '00016bdffeb72000005efffffffff70005fffb6446bfff601eff70000009ffe05ffb00000001eff35ab500000000bff5000000000000bff4000000000002ffe100000000002cff70000002667afff700000006ffffe81000000006ffffffc50000000000138eff90000000000002dff60000000000004ffc0000000000001fffcef3000000002ffeaff8000000007ffc4fff50000003eff60afffb64459fffc0008ffffffffffb1000028beffec93000'],
  ['serif-bold-italic', 0.669, '000000039dfeb5000000009fffffff9000000bc645bffff60000a800000bfffc000060000007ffff000000000008fffd00000000000dfff700000000009fff80000000003cffb3000000026bffff700000000abefffff500000000006efffd000000000004ffff400000000000dfff700000000000afff800000000000afff800000000000cfff500320000002fffd00aff5000008fff400ffff40004ffe4000affff847ffa1000017cefedb72000000'],
  ['serif-italic', 0.659, '000000017cfec7000000004c867cffc1000004a10000affa0000040000003ffe0000000000001ffe0000000000005ffb000000000001dfd200000000003df910000000014ad82000000038beffe8000000001237cfffb0000000000008fff6000000000000bffa0000000000005ffc0000000000001ffc0000000000000ff90000000000001ff40000000000005fc0002740000000be3000dffa100009e30000dfffd646ca2000002adffeb820000000'],
  ['wide-bold-italic', 0.845, '000037aceffdb6000006fffbacffffc10008fd30008ffff9000bf300000ffffe000db000000dfffe00032000000ffffc00000000004ffff80000000000bfffe2000000001afffe40000000bcfffd9200000001defffe9200000000005efffe200000000006ffffa00000000001ffffe00000000000fffff00000000001ffffe04c20000004ffffb07f30000009ffff60af6000003ffffd00cfe20004efffe300efffbacffffb2000159ceeeec8300000'],
];
const GW = 16, GH = 22;

/** The shape at `hex` scaled to a w x h picture with values 0..1. */
function scaled(hex, w, h) {
  const out = new Float64Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let sum = 0;
    for (let j = 0; j < 3; j++) for (let i = 0; i < 3; i++) {
      sum += parseInt(hex[Math.floor((y + (j + .5) / 3) / h * GH) * GW + Math.floor((x + (i + .5) / 3) / w * GW)], 16);
    }
    out[y * w + x] = sum / (9 * 15);
  }
  return out;
}

/** A template: the scaled shape with a blank rim, mean taken out, and its norm. */
function template(hex, aspect, height) {
  const iw = Math.max(4, Math.round(height * aspect)), ih = Math.round(height), inner = scaled(hex, iw, ih);
  const w = iw + 2, h = ih + 2, t = new Float64Array(w * h);
  for (let y = 0; y < ih; y++) for (let x = 0; x < iw; x++) t[(y + 1) * w + x + 1] = inner[y * iw + x];
  const mean = t.reduce((s, v) => s + v, 0) / t.length;
  for (let i = 0; i < t.length; i++) t[i] -= mean;
  return { w, h, height, t, norm: Math.hypot(...t) };
}

// heights of the figure in strip pixels searched first: 0.9 to 1.55 staff spaces
const ROUGH = [18, 22, 26.5, 31];
// the first search is at half size with a few averaged shapes: slanted bold, slanted thin, upright serif, sans
const COARSE = [[0,1,6,8],[7],[4,2],[5,3]].map(group => ({
  hex: [...THREES[group[0]][2]].map((_, i) => Math.round(group.reduce((s, k) => s + parseInt(THREES[k][2][i], 16), 0) / group.length).toString(16)).join(''),
  aspect: group.reduce((s, k) => s + THREES[k][1], 0) / group.length,
}));
const small = COARSE.flatMap(c => ROUGH.map(h => ({ ...template(c.hex, c.aspect, h / 2), full: h })));
const cache = new Map();
const full = (k, h) => {
  const key = k * 100 + h;
  if (!cache.has(key)) cache.set(key, template(THREES[k][2], THREES[k][1], h));
  return cache.get(key);
};

/** Normalised correlation of template T with the picture at (x, y); 0 outside it or on blank paper. */
function match(img, W, H, T, x, y) {
  const { w, h, t, norm } = T;
  if (x < 0 || y < 0 || x + w > W || y + h > H) return 0;
  let sum = 0, squares = 0, dot = 0;
  for (let j = 0; j < h; j++) {
    const row = (y + j) * W + x, q = j * w;
    for (let i = 0; i < w; i++) { const v = img[row + i]; sum += v; squares += v * v; dot += v * t[q + i]; }
  }
  const variance = squares - sum * sum / (w * h);
  return variance > 1e-3 ? dot / (norm * Math.sqrt(variance)) : 0;
}

/** Ink darkness 0..1 of columns x0..x1 of the strip, with the removed staff lines left out. */
function darkness(st, x0, x1) {
  const cw = x1 - x0, img = new Float64Array(cw * HEIGHT), { w, clean } = st, gray = st.strip?.gray, ink = st.strip?.ink;
  for (let y = 0; y < HEIGHT; y++) for (let x = 0; x < cw; x++) {
    const k = y * w + x + x0;
    img[y * cw + x] = !gray ? clean[k] : ink[k] && !clean[k] ? 0 : Math.max(0, Math.min(1, (235 - gray[k]) / 200));
  }
  return img;
}

// the figure stands outside the staff or on one of its outer lines, never within it
const ROWS = [[0, 132], [188, HEIGHT]];
// how good a match of the first search must be to be looked at closely
const WORTH = .6;

/**
 * The figures that look like a 3 with their centre in columns xa..xb:
 * { x0, x1, y0, y1, score (up to 1), pixels (the ink in that box) }, best first.
 */
export function findThrees(st, xa, xb) {
  const x0 = Math.max(0, Math.floor(xa - SP)), x1 = Math.min(st.w, Math.ceil(xb + SP)), cw = x1 - x0;
  if (cw < SP) return [];
  const img = darkness(st, x0, x1), hw = cw >> 1, hh = HEIGHT >> 1, low = new Float64Array(hw * hh);
  for (let y = 0; y < hh; y++) for (let x = 0; x < hw; x++) {
    const k = 2 * y * cw + 2 * x;
    low[y * hw + x] = (img[k] + img[k + 1] + img[k + cw] + img[k + cw + 1]) / 4;
  }
  // running sums, to pass over blank paper and solid black quickly
  const W1 = hw + 1, sums = new Float64Array(W1 * (hh + 1)), squares = new Float64Array(W1 * (hh + 1));
  for (let y = 0; y < hh; y++) {
    let row = 0, row2 = 0;
    for (let x = 0; x < hw; x++) {
      const v = low[y * hw + x];
      row += v; row2 += v * v;
      sums[(y + 1) * W1 + x + 1] = sums[y * W1 + x + 1] + row;
      squares[(y + 1) * W1 + x + 1] = squares[y * W1 + x + 1] + row2;
    }
  }
  const total = (s, x, y, a, b) => s[(y + b) * W1 + x + a] - s[y * W1 + x + a] - s[(y + b) * W1 + x] + s[y * W1 + x];
  const mean = (x, y, a, b) => total(sums, x, y, a, b) / (a * b);

  // how many rows in a row, from each row down, have any ink: a figure has some in every one of its rows
  const inked = new Uint16Array(hh + 1);
  for (let y = hh - 1; y >= 0; y--) inked[y] = total(sums, 0, y, hw, 1) > .25 ? inked[y + 1] + 1 : 0;

  const peaks = [];
  for (const T of small) {
    const { w, h } = T;
    for (const [top, bottom] of ROWS) {
      for (let y = top >> 1; y + h <= hh && y + (h >> 1) < bottom >> 1; y++) {
        if (y + (h >> 1) < top >> 1 || inked[y + 2] < h - 4) continue;
        for (let x = Math.max(0, Math.floor((xa - x0) / 2 - w / 2)); x + w <= hw && x + w / 2 <= (xb - x0) / 2; x++) {
          // a 3 has ink in its upper, middle and lower part, and white in it
          const a = w - 2, third = (h - 2) / 3 | 0, ink = mean(x + 1, y + 1, a, h - 2);
          if (ink < .15 || ink > .75 || mean(x + 1, y + 1, a, third) < .1 || mean(x + 1, y + 1 + third, a, third) < .1 || mean(x + 1, y + h - 1 - third, a, third) < .1) continue;
          // the correlation of match(), with the window's spread taken from the running sums
          const sum = total(sums, x, y, w, h), variance = total(squares, x, y, w, h) - sum * sum / (w * h);
          if (variance <= 1e-3) continue;
          let dot = 0;
          for (let j = 0, q = 0; j < h; j++) for (let i = 0, k = (y + j) * hw + x; i < w; i++) dot += low[k++] * T.t[q++];
          const score = dot / (T.norm * Math.sqrt(variance));
          if (score >= WORTH) peaks.push({ score, height: T.full, x: 2 * x + w, y: 2 * y + h });
        }
      }
    }
  }
  peaks.sort((a, b) => b.score - a.score);
  const kept = [];
  for (const p of peaks) {
    if (kept.some(q => Math.abs(q.x - p.x) < SP * .7 && Math.abs(q.y - p.y) < SP * .9)) continue;
    kept.push(p);
    if (kept.length === 5) break;
  }

  const out = [];
  for (const p of kept) {
    // every shape near the size found, two pixels apart, then the neighbours of the best one
    let best = null;
    const attempt = (k, h, x, y) => {
      const score = match(img, cw, HEIGHT, full(k, h), x, y);
      if (!best || score > best.score) best = { score, k, h, x, y };
    };
    const around = Math.round(p.height);
    for (let h = around - 2; h <= around + 2; h += 2) for (let k = 0; k < THREES.length; k++) {
      const T = full(k, h), cx = Math.round(p.x - T.w / 2), cy = Math.round(p.y - T.h / 2);
      for (let y = cy - 2; y <= cy + 2; y += 2) for (let x = cx - 2; x <= cx + 2; x += 2) attempt(k, h, x, y);
    }
    const { k, h, x: bx, y: by } = best;
    for (let y = by - 1; y <= by + 1; y++) for (let x = bx - 1; x <= bx + 1; x++) attempt(k, h, x, y);
    for (const other of [h - 1, h + 1]) attempt(k, other, best.x, best.y);
    const T = full(best.k, best.h);
    const box = { score: best.score, x0: x0 + best.x + 1, y0: best.y + 1, x1: x0 + best.x + T.w - 1, y1: best.y + T.h - 1 };
    const pixels = [];
    for (let y = Math.max(0, box.y0); y < Math.min(HEIGHT, box.y1); y++) for (let x = box.x0; x < box.x1; x++) if (st.clean[y * st.w + x]) pixels.push(y * st.w + x);
    out.push({ ...box, pixels: Int32Array.from(pixels) });
  }
  return out.sort((a, b) => b.score - a.score);
}
