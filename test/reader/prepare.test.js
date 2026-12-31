import { test } from 'node:test';
import assert from 'node:assert/strict';
import { prepare } from '../../src/reader/prepare.js';
import { readSharper, sharpen } from '../../src/reader/image.js';
import { restType } from '../../src/reader/staff-symbols.js';
import { preparePages } from '../../src/import/read.js';

const W = 900, H = 1200;
const white = (w = W, h = H) => ({ width: w, height: h, data: new Uint8Array(w * h).fill(255) });
const fill = (img, x0, y0, x1, y1, v = 0) => {
  for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) img.data[y * img.width + x] = v;
};
/** A made-up page: five staves of ruled lines with blobs on them. */
function drawing() {
  const img = white();
  for (let s = 0; s < 5; s++) {
    const top = 120 + s * 200;
    for (let k = 0; k < 5; k++) fill(img, 80, top + k * 14, 820, top + k * 14 + 2);
    for (let n = 0; n < 12; n++) fill(img, 120 + n * 58, top + (n % 5) * 7, 134 + n * 58, top + (n % 5) * 7 + 11);
  }
  return img;
}
/** New picture whose pixel (x, y) comes from at(x, y) of the old one. */
function warp(img, at) {
  const out = white(img.width, img.height);
  for (let y = 0; y < img.height; y++) for (let x = 0; x < img.width; x++) {
    const [sx, sy] = at(x, y).map(Math.round);
    if (sx >= 0 && sy >= 0 && sx < img.width && sy < img.height) out.data[y * img.width + x] = img.data[sy * img.width + sx];
  }
  return out;
}
const rotated = (img, deg) => {
  const c = Math.cos(deg * Math.PI / 180), s = Math.sin(deg * Math.PI / 180), cx = img.width / 2, cy = img.height / 2;
  return warp(img, (x, y) => [cx + (x - cx) * c + (y - cy) * s, cy - (x - cx) * s + (y - cy) * c]);
};
/** How many rows are mostly ink across the drawn width: high only when the lines are level. */
function fullRows(img) {
  let rows = 0;
  for (let y = 0; y < img.height; y++) {
    let n = 0;
    for (let x = 0; x < img.width; x++) if (img.data[y * img.width + x] < 140) n++;
    if (n > 600) rows++;
  }
  return rows;
}
const map = (img, f) => ({ ...img, data: img.data.map((v, k) => f(v, k % img.width, (k / img.width) | 0)) });

test('a clean page is handed back untouched', () => {
  const img = drawing(), out = prepare(img);
  assert.equal(out.changed, false);
  assert.equal(out.image, img);
  assert.deepEqual(out.toPage(10, 20), { x: 10, y: 20 });
});

test('blank pages and pictures are left alone', () => {
  assert.equal(prepare(white()).changed, false);
  let seed = 5;
  const noise = map(white(), () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) % 256);
  const shape = prepare(noise);
  assert.equal(shape.angle, 0);
  assert.equal(shape.bend, 0);
});

test('a tilted page is turned level, and toPage follows', () => {
  const img = rotated(drawing(), 2.5), out = prepare(img);
  assert.ok(Math.abs(Math.abs(out.angle) - 2.5) < .2, `angle ${out.angle}`);
  assert.ok(fullRows(img) < 10);
  assert.ok(fullRows(out.image) > 30, `${fullRows(out.image)}`);
  // the middle of the page stays in the middle of the (possibly larger) page
  const mid = out.toPage(W / 2, H / 2);
  assert.ok(Math.abs(mid.x - out.image.width / 2) < 40 && Math.abs(mid.y - out.image.height / 2) < 40);
});

test('curled rows are pulled straight', () => {
  const img = warp(drawing(), (x, y) => [x, y + 16 * Math.sin(x / W * Math.PI)]), out = prepare(img);
  assert.equal(out.changed, true);
  assert.ok(out.bend > 6, `bend ${out.bend}`);
  const before = fullRows(warp(drawing(), (x, y) => [x, y + 16 * Math.sin(x / W * Math.PI)]));
  assert.ok(before < 5 && fullRows(out.image) > 20, `${before} -> ${fullRows(out.image)}`);
});

test('grey paper and uneven light become black on white', () => {
  for (const f of [v => 95 + v * .42, v => v * .6, (v, x, y) => v * (1 - .45 * x / W - .25 * y / H), (v, x) => v * (x > 500 ? .55 : 1)]) {
    const out = prepare(map(drawing(), f));
    assert.equal(out.lit, true);
    const at = (x, y) => out.image.data[y * out.image.width + x];
    for (const [x, y] of [[40, 40], [860, 40], [450, 1150], [860, 1150]]) assert.ok(at(x, y) > 235, `paper ${at(x, y)} at ${x},${y}`);
    for (const x of [100, 450, 800]) assert.ok(at(x, 121) < 100, `ink ${at(x, 121)} at ${x}`);
  }
});

test('a dark table around the page is turned white, the page is kept', () => {
  const page = drawing(), img = white(1100, 1400);
  img.data.fill(60);
  for (let y = 0; y < H; y++) img.data.set(page.data.subarray(y * W, (y + 1) * W), (y + 100) * 1100 + 100);
  const out = prepare(img);
  assert.equal(out.changed, true);
  assert.equal(out.image.data[20 * out.image.width + 20], 255);
  assert.ok(fullRows(out.image) > 30);
});

test('text layer boxes move with a corrected page only', () => {
  const text = [{ str: 'x', x0: 100, y0: 100, x1: 160, y1: 120 }];
  const [same, turned] = preparePages([drawing(), rotated(drawing(), 2)], [text, text]);
  assert.equal(same.text, text);
  assert.notDeepEqual(turned.text, text);
  assert.ok(Math.abs(turned.text[0].y0 - 100) < 60);
});

test('a second, sharpened reading is taken only when clearly better', () => {
  const measure = ok => ({ warnings: ok ? [] : ['beats 3, expected 4'] });
  const img = drawing();
  const reader = (plain, crisp) => page => ({ measures: (page === img ? plain : crisp).map(measure) });
  const bad = page => page.measures.filter(m => m.warnings.length).length;
  assert.equal(bad(readSharper(img, reader([0, 0, 1], [1, 1, 1]))), 0);
  assert.equal(bad(readSharper(img, reader([0, 0, 1], [1, 0, 1]))), 1); // two points better
  assert.equal(readSharper(img, reader([0, 0, 1], [0, 0])).measures.length, 3);
  let calls = 0;
  readSharper(img, () => (calls++, { measures: [measure(1), measure(0)] }));
  assert.equal(calls, 1, 'one odd measure does not call for a second reading');
  assert.equal(sharpen(white(10, 10), 1.5).data.every(v => v === 255), true);
});

test('an eighth rest with a long tail is told from a sixteenth', () => {
  const w = 60, clean = new Uint8Array(w * 320);
  const set = (x0, y0, x1, y1) => { for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) clean[y * w + x] = 1; };
  set(10, 140, 20, 149); // the dot
  set(20, 146, 30, 149);
  for (let y = 146; y < 188; y++) set(Math.round(30 - (y - 146) * .4), y, Math.round(30 - (y - 146) * .4) + 3, y + 1);
  let area = 0; for (const v of clean) area += v;
  assert.equal(restType(clean, w, { x0: 10, x1: 33, y0: 140, y1: 188, area }), 'e');
});
