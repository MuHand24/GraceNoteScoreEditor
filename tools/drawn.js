// Made-up pages drawn in code, for tests and tools/stress.js --drawn: a staff page with hairline grey lines and
// barlines (as printed by engraving programs, and by this app), and a jianpu page on landscape paper.
import { DIGITS } from '../src/reader/jianpu-templates.js';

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

/** Four staves of five measures. -> { image, measures: ['C4/q ...', ...] } */
export function staffPage({ width = 1654, height = 2339, level = 153, thick = 1.3 } = {}) {
  const img = white(width, height), sp = 15.6, left = 93.4, right = width - 93.4, measures = [];
  for (let s = 0; s < 4; s++) {
    const top = 262.3 + s * 179.4, bottom = top + 4 * sp;
    for (let k = 0; k < 5; k++) rect(img, left, top + k * sp, right, top + k * sp + thick, level);
    const from = left + 70, each = (right - from) / 5;
    for (let m = 0; m < 5; m++) {
      const x = from + m * each, notes = [];
      rect(img, x + each - thick, top, x + each, bottom + thick, level);
      for (let n = 0; n < 4; n++) {
        const half = m === 4 && n > 1;
        if (half && n === 3) break;
        const step = (s * 3 + m * 5 + n * 3) % 8, at = x + 30 + n * (each - 40) / 4;
        const y = bottom + sp + thick / 2 - step * sp / 2; // step 0 is middle C, on its ledger line
        if (step === 0) rect(img, at - sp, y - thick / 2, at + sp, y + thick / 2, level);
        oval(img, at, y, sp * .66, sp * .46, half ? .3 : 0);
        const up = step < 6;
        rect(img, up ? at + sp * .55 : at - sp * .65, up ? y - sp * 3.4 : y, up ? at + sp * .55 + 1.6 : at - sp * .65 + 1.6, up ? y : y + sp * 3.4);
        notes.push(`${NAMES[step]}/${half ? 'h' : 'q'}`);
      }
      measures.push(notes.join(' '));
    }
  }
  return { image: img, measures };
}

/** A digit from the reader's own shape templates, h pixels tall with its top left corner at (x, y). */
function digit(img, label, x, y, h) {
  const grid = Array.from(DIGITS[label][0], ch => parseInt(ch, 16) / 15);
  const at = (i, j) => grid[Math.max(0, Math.min(19, j)) * 20 + Math.max(0, Math.min(19, i))];
  for (let v = 0; v < h; v++) for (let u = 0; u < h; u++) {
    const gx = (u + .5) * 20 / h - .5, gy = (v + .5) * 20 / h - .5, i = Math.floor(gx), j = Math.floor(gy), a = gx - i, b = gy - j;
    const value = (at(i, j) * (1 - a) + at(i + 1, j) * a) * (1 - b) + (at(i, j + 1) * (1 - a) + at(i + 1, j + 1) * a) * b;
    const k = (y + v) * img.width + x + u;
    img.data[k] = Math.min(img.data[k], Math.round(255 * (1 - Math.max(0, Math.min(1, (value - .5) * 3 + .5)))));
  }
}

/** Four rows of five measures. -> { image, measures: ['1/q ...', ...] } */
export function jianpuPage({ width = 2339, height = 1100 } = {}) {
  const img = white(width, height), h = 34, measures = [];
  for (let s = 0; s < 4; s++) {
    const y = 180 + s * 220, left = 120, each = (width - 2 * left) / 5;
    rect(img, left, y - 14, left + 3, y + h + 14);
    for (let m = 0; m < 5; m++) {
      const x = left + m * each, notes = [];
      rect(img, x + each, y - 14, x + each + 3, y + h + 14);
      for (let n = 0; n < 4; n++) {
        const label = String(1 + (s * 2 + m * 3 + n) % 7);
        digit(img, label, Math.round(x + 40 + n * (each - 40) / 4), y, h);
        notes.push(`${label}/q`);
      }
      measures.push(notes.join(' '));
    }
  }
  return { image: img, measures };
}
