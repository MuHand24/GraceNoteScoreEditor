// Usage: node tools/stress.js jianpu|staff [case filter] [--held] [--all] [--raw]
// Reads artificially spoiled copies of the local samples (uneven light, tilt, curl ...) and counts the notes
// still read right, against the truth files or else against the reading of the clean page.
// --held: other spoilings, not used while tuning. --all: every sample. --raw: skip src/reader/prepare.js.
// --drawn: no samples, but the made-up page of tools/drawn.js (hairline grey staff, landscape jianpu), turned
// by angles from -5 to 5 degrees, in uneven light and on a table.
import { readFileSync, readdirSync } from 'node:fs';
import { execFile } from 'node:child_process';
import { availableParallelism } from 'node:os';
import { fileURLToPath } from 'node:url';
import { readPgm } from './pgm.js';
import { resizeToWidth } from '../src/reader/image.js';
import { prepare } from '../src/reader/prepare.js';
import { staffPage, jianpuPage } from './drawn.js';

// ---- spoilings (seeded, so that runs repeat) ----
let seed = 1;
const rnd = () => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff, gauss = () => (rnd() + rnd() + rnd() + rnd() - 2) * 1.7;
const clamp = v => v < 0 ? 0 : v > 255 ? 255 : v;

/** New image whose pixel (x, y) is taken from at(x, y) of the old one; outside it, `around`. */
function warp({ width: w, height: h, data: d }, at, around = 255, W = w, H = h) {
  const o = new Uint8Array(W * H);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
    const [sx, sy] = at(x, y), X = Math.floor(sx), Y = Math.floor(sy);
    if (X < 0 || Y < 0 || X >= w - 1 || Y >= h - 1) { o[y * W + x] = around; continue; }
    const a = sx - X, b = sy - Y, k = Y * w + X;
    o[y * W + x] = (d[k] * (1 - a) + d[k + 1] * a) * (1 - b) + (d[k + w] * (1 - a) + d[k + w + 1] * a) * b;
  }
  return { width: W, height: H, data: o };
}
const turned = (i, deg) => {
  const t = deg * Math.PI / 180, c = Math.cos(t), s = Math.sin(t), cx = i.width / 2, cy = i.height / 2;
  return (x, y) => [cx + (x - cx) * c + (y - cy) * s, cy - (x - cx) * s + (y - cy) * c];
};
const rot = deg => i => warp(i, turned(i, deg));
const map = f => i => {
  const o = new Uint8Array(i.data.length);
  for (let y = 0, k = 0; y < i.height; y++) for (let x = 0; x < i.width; x++, k++) o[k] = clamp(f(i.data[k], x / i.width, y / i.height));
  return { ...i, data: o };
};
const blur = r => i => {
  const { width: w, height: h } = i;
  let s = Float32Array.from(i.data);
  for (const [dx, dy] of [[1, 0], [0, 1]]) {
    const o = new Float32Array(s.length);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      let t = 0, n = 0;
      for (let k = -r; k <= r; k++) { const X = x + k * dx, Y = y + k * dy; if (X >= 0 && Y >= 0 && X < w && Y < h) { t += s[Y * w + X]; n++; } }
      o[y * w + x] = t / n;
    }
    s = o;
  }
  return { width: w, height: h, data: Uint8Array.from(s) };
};
const pipe = (...f) => i => f.reduce((a, g) => g(a), i);
const low = width => i => resizeToWidth(i, width);
const shade = map((v, x, y) => v * (1 - .55 * x * .8 - .25 * y)), noise = s => map(v => v + gauss() * s), grey = map(v => 95 + v * .42);
// keystone k (share of the width) and drop d (share of the height)
const persp = (k = .05, d = .006) => i => {
  const w = i.width, h = i.height;
  return warp(i, (x, y) => { const v = y / h, u = x / w; return [w * (.5 + (u - .5) * (1 + k * (1 - v))), y + h * d * (u - .5) * (1 - v) * 2]; });
};
// the rows bend by `amp` of the page height; `waves` half waves across the page
const curl = (amp = .006, waves = 1) => i => warp(i, (x, y) => [x, y + i.height * amp * Math.sin(x / i.width * Math.PI * waves)]);
// the page takes `share` of a picture of a dark table, a little turned
const onTable = (share, deg, level) => i => {
  const W = Math.round(i.width / share), H = Math.round(i.height / share), at = turned(i, deg);
  const x0 = (W - i.width) / 2, y0 = (H - i.height) / 2;
  const page = warp(i, (x, y) => at(x - x0, y - y0), 0, W, H);
  const inside = warp({ ...i, data: new Uint8Array(i.data.length).fill(255) }, (x, y) => at(x - x0, y - y0), 0, W, H);
  return { width: W, height: H, data: page.data.map((v, k) => inside.data[k] > 127 ? v : level + gauss() * 8) };
};

const TUNED = {
  clean: i => i, skew1: rot(1), 'skew-2': rot(-2), skew4: rot(4), grey, shade, dark: map(v => v * .6), noise: noise(18),
  low1100: low(1100), low850: low(850), curl: curl(), persp: persp(),
  photo: pipe(rot(1.3), persp(), curl(), shade, blur(1), noise(6)),
  photo2: pipe(rot(-2.2), curl(), map((v, x, y) => 40 + v * (.75 - .4 * Math.hypot(x - .2, y - .8))), noise(6)),
};
const HELD = {
  'skew.6': rot(.6), 'skew2.7': rot(2.7), 'skew-5.5': rot(-5.5),
  'curl-up': curl(-.01), 'curl-S': curl(.006, 2), 'curl-half': curl(.012, .5),
  persp2: persp(.09, .015), 'persp-': persp(-.07, -.01),
  spot: map((v, x, y) => v * (1 - .7 * Math.min(1, Math.hypot(x - .7, y - .3)))),
  shadow: map((v, x, y) => v * (x + y * .6 > .9 ? .55 : 1)),
  table: onTable(.82, 1.5, 55), page90: onTable(.9, -1, 90),
  phone: pipe(curl(-.005), persp(.04, -.008), onTable(.88, -3, 70), map((v, x, y) => v * (.95 - .4 * y)), blur(1), noise(5)),
};

const DRAWN = {
  ...Object.fromEntries([0, -5, -3, -2, -1.5, -1, -.5, .5, 1, 1.5, 2, 3, 5].map(a => [`turn${a}`, rot(a)])),
  uneven: map((v, x, y) => v * (1 - .3 * x - .15 * y)), table: onTable(.8, 0, 40), tabletilt: onTable(.8, 3, 40),
};

// ---- reading and scoring ----
const root = new URL('..', import.meta.url), U = p => new URL(encodeURI(p).replaceAll('#', '%23'), root);
const args = process.argv.slice(2), flags = args.filter(a => a.startsWith('--'));
const [kind, only = ''] = args.filter(a => !a.startsWith('--'));
const flag = name => flags.includes(name), cases = flag('--drawn') ? DRAWN : flag('--held') ? HELD : TUNED;
if (kind !== 'jianpu' && kind !== 'staff') { console.error('usage: node tools/stress.js jianpu|staff [case filter] [--held] [--drawn] [--all] [--raw]'); process.exit(1); }
const read = kind === 'jianpu' ? (await import('../src/reader/jianpu.js')).readJianpu : (await import('../src/reader/staff.js')).readStaff;

const JIANPU = n => n.includes('second_sample_simple') || ['above all', '只為你國你名', '神真是我的力量', '宇宙歡唱'].includes(n);
const truths = JSON.parse(readFileSync(U('recognition-test/truth/index.json'), 'utf8'));
const drawn = flag('--drawn') && (kind === 'jianpu' ? jianpuPage() : staffPage());
const names = drawn ? [] : readdirSync(U('.cache/pgm/')).map(f => f.replace(/\.pgm$/, '')).filter(n => JIANPU(n) === (kind === 'jianpu'));
const sample = drawn ? ['drawn'] : flag('--all') ? names : names.filter((n, i) => truths.some(t => t.sample === n) || i % (kind === 'jianpu' ? 5 : 4) === 0);
const tokens = s => s.trim().split(/\s+/).filter(Boolean).map(t => t.replace(/[~()]/g, ''));
const notesOf = image => read(image).measures.flatMap(m => tokens(m.notes));
const common = (a, b) => {
  let row = new Uint16Array(b.length + 1);
  for (const x of a) {
    const next = new Uint16Array(b.length + 1);
    for (let j = 1; j <= b.length; j++) next[j] = x === b[j - 1] ? row[j - 1] + 1 : Math.max(row[j], next[j - 1]);
    row = next;
  }
  return row[b.length];
};

function runCase(name) {
  let hit = 0, all = 0, extra = 0, ready = 0, reading = 0;
  const per = [];
  for (const n of sample) {
    const image = drawn ? drawn.image : readPgm(U(`.cache/pgm/${n}.pgm`)), truth = !drawn && truths.find(t => t.sample === n);
    const want = drawn ? drawn.measures.flatMap(tokens) : truth ? readFileSync(U('recognition-test/truth/' + truth.file), 'utf8').split('\n').filter(l => l.trim()).flatMap(l => tokens(l.slice(l.indexOf(':') + 1)))
      : notesOf(flag('--raw') ? image : prepare(image).image);
    seed = 7;
    const spoilt = cases[name](image);
    let got = [];
    const t0 = performance.now();
    try {
      const page = flag('--raw') ? spoilt : prepare(spoilt).image;
      ready += performance.now() - t0;
      got = notesOf(page);
    } catch (e) { per.push('ERR ' + e.message); }
    reading += performance.now() - t0;
    const h = common(want, got);
    hit += h; all += want.length; extra += got.length - h;
    per.push(`${(100 * h / want.length).toFixed(0)}/${got.length - h}`);
  }
  return `${name.padEnd(9)} ${(100 * hit / all).toFixed(1).padStart(5)}% extra ${String(extra).padStart(4)}  prepare ${String(ready / sample.length | 0).padStart(4)}ms of ${String(reading / sample.length | 0).padStart(4)}ms   ${per.join(' ')}`;
}

if (process.env.STRESS_CASE) console.log(runCase(process.env.STRESS_CASE));
else {
  const list = Object.keys(cases).filter(c => c.includes(only));
  const results = [];
  let next = 0;
  const worker = async () => {
    while (next < list.length) {
      const i = next++;
      results[i] = await new Promise(done => execFile(process.execPath, [fileURLToPath(import.meta.url), ...args], { env: { ...process.env, STRESS_CASE: list[i] } },
        (error, out, err) => done(error ? `${list[i]} FAILED ${err.split('\n').slice(0, 5).join(' ')}` : out.trimEnd())));
    }
  };
  await Promise.all(Array.from({ length: Math.min(list.length, Math.max(1, availableParallelism() - 2)) }, worker));
  console.log(results.join('\n'));
}
