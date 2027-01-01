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

/** A natural sign centred on the line or space at y. */
function natural(img, x, y, sp) {
  rect(img, x, y - sp * 1.35, x + 1.6, y + sp * .7);
  rect(img, x + sp * .5, y - sp * .7, x + sp * .5 + 1.6, y + sp * 1.35);
  for (const dy of [-.5, .5]) for (let i = 0; i <= sp * .5; i++) rect(img, x + i, y + dy * sp - i * .25 + 1, x + i + 1.4, y + dy * sp - i * .25 + sp * .28 + 1);
}

/** Four staves of five measures; with `naturals`, a natural before every half note. -> { image, measures } */
export function staffPage({ width = 1654, height = 2339, level = 153, thick = 1.3, naturals = false } = {}) {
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
        if (half && naturals) natural(img, at - sp * 1.6, y, sp);
        const up = step < 6;
        rect(img, up ? at + sp * .55 : at - sp * .65, up ? y - sp * 3.4 : y, up ? at + sp * .55 + 1.6 : at - sp * .65 + 1.6, up ? y : y + sp * 3.4);
        const name = half && naturals ? `${NAMES[step][0]}n${NAMES[step].slice(1)}` : NAMES[step];
        notes.push(`${name}/${half ? 'h' : 'q'}`);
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

