import { test } from 'node:test';
import assert from 'node:assert/strict';
import { prepare } from '../../src/reader/prepare.js';
import { readSharper, sharpen } from '../../src/reader/image.js';
import { restType, blockRests, beamsAt, findBeams } from '../../src/reader/staff-symbols.js';
import { preparePages, readImages } from '../../src/import/read.js';
import { staffPage, jianpuPage } from '../../tools/drawn.js';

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
  const { width: w, height: h, data } = img, out = white(w, h);
  const read = (x, y) => x >= 0 && y >= 0 && x < w && y < h ? data[y * w + x] : 255;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const [sx, sy] = at(x, y), X = Math.floor(sx), Y = Math.floor(sy), a = sx - X, b = sy - Y;
    out.data[y * w + x] = Math.round((read(X, Y) * (1 - a) + read(X + 1, Y) * a) * (1 - b) + (read(X, Y + 1) * (1 - a) + read(X + 1, Y + 1) * a) * b);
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

test('text layer boxes move with a corrected page only, and keep their size', () => {
  const text = [{ str: 'x', x0: 100, y0: 100, x1: 800, y1: 120 }, { str: 'y', x0: 100, y0: 100, x1: 800, y1: 120, turned: true }];
  const img = rotated(drawing(), 3), { toPage } = prepare(img);
  const [same, moved] = preparePages([drawing(), img], [text, text]);
  assert.equal(same.text, text);
  for (const t of moved.text) {
    assert.ok(Math.abs(t.x1 - t.x0 - 700) < 1e-6 && Math.abs(t.y1 - t.y0 - 20) < 1e-6, 'a long line stays as tall as it was');
  }
  // level item: its middle goes where the middle goes; turned item: its start does
  const mid = toPage(450, 110), start = toPage(100, 100 + 20 * .85 / .97);
  const [level, turned] = moved.text;
  assert.ok(Math.abs((level.x0 + level.x1) / 2 - mid.x) < 1e-6 && Math.abs((level.y0 + level.y1) / 2 - mid.y) < 1e-6);
  assert.ok(Math.abs(turned.x0 - start.x) < 1e-6 && Math.abs(turned.y0 + 20 * .85 / .97 - start.y) < 1e-6);
});

test('a stored page is read as it is', () => {
  const img = rotated(drawing(), 2);
  assert.equal(readImages([img], { kind: 'staff', prepare: false }).pages[0].image, img);
  assert.notEqual(readImages([img], { kind: 'staff' }).pages[0].image, img);
});

test('toPage and the resampled pixels agree, also on a wide low page', () => {
  /** Draws level lines into a w by h picture, bends and turns them, then adds square marks and follows each. */
  const check = (w, h, deg, amp) => {
    const flat = white(w, h);
    for (let top = 60; top < h - 80; top += 90) for (let k = 0; k < 5; k++) fill(flat, 60, top + k * 14, w - 60, top + k * 14 + 2);
    const img = rotated(warp(flat, (x, y) => [x, y + amp * Math.sin(x / w * Math.PI)]), deg);
    const marks = [];
    for (const fx of [.2, .5, .8]) for (const fy of [.2, .5, .8]) marks.push([Math.round(w * fx), Math.round(h * fy)]);
    for (const [x, y] of marks) fill(img, x - 4, y - 4, x + 5, y + 5);
    const out = prepare(img);
    assert.equal(out.changed, true, `${w}x${h}`);
    for (const [x, y] of marks) {
      const p = out.toPage(x, y), v = out.image.data[Math.round(p.y) * out.image.width + Math.round(p.x)];
      assert.ok(v < 80, `mark ${x},${y} of ${w}x${h} is not at ${p.x.toFixed(1)},${p.y.toFixed(1)}: ${v}`);
    }
  };
  check(900, 1200, 2.5, 16);
  check(1800, 500, -1.5, 24);
});

test('a blank page as large as a photo has no shape, and no error', () => {
  const shaded = map(white(), (v, x) => 255 - x / 8);
  const out = prepare(shaded);
  assert.equal(out.angle, 0);
  assert.equal(out.bend, 0);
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

/** The notes of a reading that match the drawn page, measure by measure. */
const rightMeasures = (result, want) => result.readings[0].measures.filter((m, i) => m.notes.replace(/[~()]/g, '') === want[i]).length;

test('a page with hairline grey staff lines is read whole, level or turned', () => {
  const { image, measures } = staffPage();
  for (const deg of [0, .5, -1, 1.5, -2, 3, -5, 5]) {
    const out = readImages([deg ? rotated(image, deg) : image]);
    assert.equal(out.notation, 'staff', `${deg} degrees`);
    assert.equal(out.readings[0].measures.length, 20, `${deg} degrees`);
    assert.ok(rightMeasures(out, measures) >= 19, `${deg} degrees: ${rightMeasures(out, measures)} measures right`);
  }
});

test('grey lines stay readable in uneven light and on a table', () => {
  const { image, measures } = staffPage();
  const shaded = map(image, (v, x, y) => v * (1 - .3 * x / image.width - .15 * y / image.height));
  const table = white(2068, 2807);
  table.data.fill(35);
  for (let y = 0; y < image.height; y++) table.data.set(image.data.subarray(y * image.width, (y + 1) * image.width), (y + 234) * 2068 + 207);
  for (const [name, img] of [['shade', shaded], ['table', table]]) {
    const out = readImages([img]);
    assert.equal(out.readings[0].measures.length, 20, name);
    assert.ok(rightMeasures(out, measures) >= 19, name);
  }
});

test('a turned page is rotated, never bent, also a landscape one', () => {
  for (const { image, measures } of [jianpuPage(), staffPage()]) {
    for (const deg of [.5, 1, -2, 3, 5]) {
      const out = prepare(rotated(image, deg));
      assert.equal(out.bend, 0, `${image.width}x${image.height} at ${deg}`);
      if (Math.abs(deg) >= .5) assert.ok(Math.abs(Math.abs(out.angle) - Math.abs(deg)) < .2, `angle ${out.angle} for ${deg}`);
    }
    assert.equal(measures.length, 20);
  }
});

test('a half note behind a natural is read', () => {
  const { image, measures } = staffPage({ naturals: true });
  for (const deg of [0, 2]) {
    const out = readImages([deg ? rotated(image, deg) : image]);
    // every half note, each behind its natural
    const read = out.readings[0].measures.map(m => m.notes).join(' ').split(' ');
    const halves = text => text.filter(t => /n\d\/h/.test(t)).length;
    assert.equal(halves(read), halves(measures.join(' ').split(' ')), `${deg} degrees`);
  }
});

test('a jianpu page with its key at the right and a time signature in the first row', () => {
  for (const key of ['G', 'B', 'E']) {
    const { image, measures } = jianpuPage({ key });
    const [read] = readImages([image], { kind: 'jianpu' }).readings;
    assert.equal(read.key, key);
    assert.equal(read.measures.length, 20);
    assert.equal(read.measures[0].notes, measures[0], 'the signature is no note');
  }
});

/** An empty staff strip (spacing 20, middle line at row 160) with filled rectangles. */
function strip(...rects) {
  const w = 200, ink = new Uint8Array(w * 320);
  for (const [x0, y0, x1, y1] of rects) for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) ink[y * w + x] = 1;
  return { w, ink };
}

test('a half rest is counted once', () => {
  const { w, ink } = strip([80, 150, 104, 160]);
  const found = blockRests(ink, w, { rows: [120, 140, 160, 180, 200], thick: 2 }, 0);
  assert.equal(found.filter(r => r.type === 'h').length, 1);
});

test('lettering under a stem is no flag, a flag is', () => {
  const head = { x: 90, y: 130, size: 1, dir: 'down', stem: { xa: 79, xb: 81, y0: 130, y1: 201 } };
  const stem = [79, 130, 82, 201];
  const flagged = strip(stem, [82, 190, 96, 201]);
  assert.equal(beamsAt(flagged.clean ?? flagged.ink, flagged.w, head, [head]), 1);
  const lettered = strip(stem, [70, 201, 96, 204], [85, 208, 96, 212]);
  assert.equal(beamsAt(lettered.ink, lettered.w, head, [head]), 0);
});

test('the outline of a flag beside its stem makes no beam', () => {
  const { w, ink } = strip([60, 190, 82, 201]);
  const stems = [{ x: 61, y0: 130, y1: 201 }, { x: 81, y0: 150, y1: 201 }];
  assert.equal(findBeams(ink, w, stems).length, 0);
});
