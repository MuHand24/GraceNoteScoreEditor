// Where the text is: rows, phrases and characters from a page image and the systems the reader found. Pure.
import { components } from '../reader/image.js';
import { HEIGHT } from './engine.js';

const median = a => { const s = [...a].sort((p, q) => p - q); return s.length ? s[s.length >> 1] : 0; };
const high = a => { const s = [...a].sort((p, q) => p - q); return s.length ? s[Math.floor(s.length * .75)] : 0; };
const union = list => ({
  x0: Math.min(...list.map(c => c.x0)), y0: Math.min(...list.map(c => c.y0)),
  x1: Math.max(...list.map(c => c.x1)), y1: Math.max(...list.map(c => c.y1)),
});

/**
 * The systems of one reader result, top to bottom. unit: about the size of a lyric character;
 * top..floor: the band the music itself occupies, which holds no text we want.
 * offset: number of the measures on earlier pages.
 */
export function systemsOf(reading, offset = 0) {
  const jianpu = reading.notation !== 'staff', bySystem = new Map();
  reading.measures.forEach((m, i) => {
    if (!m.box) return;
    if (!bySystem.has(m.system)) bySystem.set(m.system, []);
    bySystem.get(m.system).push({ index: offset + i, box: m.box, notes: m.notes, xs: m.xs ?? [] });
  });
  return [...bySystem.values()].map(measures => {
    const box = union(measures.map(m => m.box)), h = median(measures.map(m => m.box.y1 - m.box.y0));
    // jianpu boxes reach 1.3 digit heights above and 1.2 below the digits, staff boxes 1.5 spaces around the staff
    const step = jianpu ? h / 3.5 : h / 7;
    return {
      ...box, measures,
      unit: jianpu ? step : step * 2.2,
      top: jianpu ? box.y0 + step * 1.1 : box.y0 + step * 1.5,
      floor: jianpu ? box.y1 - step * 1.05 : box.y1 - step * 1.3,
    };
  }).sort((a, b) => a.y0 - b.y0);
}

/** Ink components of a page that could belong to text. */
export function textComponents(image, unit) {
  const data = new Uint8Array(image.data.length);
  for (let i = 0; i < data.length; i++) data[i] = image.data[i] < 165 ? 1 : 0;
  return components({ width: image.width, height: image.height, data }).filter(c => {
    const w = c.x1 - c.x0, h = c.y1 - c.y0;
    if (c.area < Math.max(4, unit * unit * .006)) return false;
    if (h > unit * 5 || w > unit * 7) return false; // staves, frames, pictures
    if (w > unit * 2.2 && (h < unit * .2 || c.area < .12 * w * h)) return false; // rules, slurs, boxes
    if (h > unit * 1.7 && w < unit * .25) return false; // barlines
    // the frame round a section name: wider than any character is, and nearly empty
    if (w > h * 1.25 && h > unit * .9 && c.area < .22 * w * h) return false;
    return true;
  }).map(({ x0, y0, x1, y1 }) => ({ x0, y0, x1, y1 }));
}

// the height of a full-size character: pieces above one another (宝) count as one
const fullHeight = parts => high(columns({ parts }).map(c => { const b = union(c.parts); return b.y1 - b.y0; }));

/** Components that stand side by side (or one on the other, as in 思) in one piece of writing. */
function runsOf(comps, unit) {
  const list = [...comps].sort((a, b) => a.x0 - b.x0), parent = list.map((_, i) => i);
  const find = i => parent[i] === i ? i : parent[i] = find(parent[i]);
  for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) {
    const a = list[i], b = list[j], ha = a.y1 - a.y0, hb = b.y1 - b.y0, gap = b.x0 - a.x1;
    if (gap > unit * 6) break;
    const overlap = Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0);
    const beside = gap < 1.2 * Math.max(ha, hb) && overlap > .45 * Math.min(ha, hb) && Math.max(ha, hb) < 2.2 * Math.min(ha, hb);
    const stacked = gap < -.5 * Math.min(a.x1 - a.x0, b.x1 - b.x0) && overlap > -unit * .12 && Math.max(a.y1, b.y1) - Math.min(a.y0, b.y0) < unit * 1.6;
    if (beside || stacked) parent[find(j)] = find(i);
  }
  const runs = new Map();
  list.forEach((c, i) => { const root = find(i); if (!runs.has(root)) runs.set(root, []); runs.get(root).push(c); });
  return [...runs.values()];
}

/**
 * Text lines: [{ y0, y1, h, parts }], h = height of a full-size character in the line. Built from runs, so that
 * neighbouring texts of different size on nearly the same height (two footers) stay separate lines.
 */
export function rowsOf(comps, unit) {
  const big = [], small = [], rows = [];
  for (const c of comps) {
    const h = c.y1 - c.y0;
    (h < unit * .32 || c.x1 - c.x0 > 4 * h && h < unit * .5 ? small : big).push(c);
  }
  // runs of one line share their middle and are of about one size
  const runs = runsOf(big, unit).map(parts => ({ ...union(parts), parts }));
  const height = r => r.y1 - r.y0;
  for (const run of runs.sort((a, b) => height(b) - height(a))) {
    const cy = run.y0 + run.y1;
    const row = rows.find(r => Math.abs(cy - r.y0 - r.y1) < .7 * Math.min(height(run), height(r)) && height(run) > height(r) * .55);
    if (row) { row.parts.push(...run.parts); row.y0 = Math.min(row.y0, run.y0); row.y1 = Math.max(row.y1, run.y1); }
    else rows.push({ y0: run.y0, y1: run.y1, parts: [...run.parts] });
  }
  for (const r of rows) r.h = fullHeight(r.parts);
  for (const c of small) {
    const cx = (c.x0 + c.x1) / 2, cy = (c.y0 + c.y1) / 2;
    const near = r => Math.min(...r.parts.map(p => Math.max(0, p.x0 - cx, cx - p.x1)));
    const row = rows.filter(r => cy > r.y0 - r.h * .08 && cy < r.y1 + r.h * .12).sort((a, b) => near(a) - near(b))[0];
    if (row) row.parts.push(c);
  }
  return rows.sort((a, b) => a.y0 + a.y1 - b.y0 - b.y1);
}

/** Phrases of a row, split at wide gaps: [{ x0,y0,x1,y1, h, parts }]. */
export function phrasesOf(row) {
  const out = [];
  for (const c of [...row.parts].sort((a, b) => a.x0 - b.x0)) {
    const last = out.at(-1);
    // by the larger of the line's size and these neighbours': lines of different size can share a height
    const size = last && Math.max(row.h, last.h, c.y1 - c.y0);
    if (last && c.x0 - last.x1 < size * 1.7) { last.parts.push(c); last.x1 = Math.max(last.x1, c.x1); last.h = Math.max(last.h, c.y1 - c.y0); }
    else out.push({ parts: [c], x1: c.x1, h: c.y1 - c.y0 });
  }
  return out.map(({ parts }) => ({ ...union(parts), h: fullHeight(parts), parts }))
    .filter(p => p.x1 - p.x0 > row.h * .3 || p.y1 - p.y0 > row.h * .5);
}

/** Pieces of a phrase that share no column. */
function columns(phrase) {
  const list = [];
  for (const c of [...phrase.parts].sort((a, b) => a.x0 - b.x0)) {
    const last = list.at(-1);
    if (last && c.x0 < last.x1) { last.parts.push(c); last.x1 = Math.max(last.x1, c.x1); }
    else list.push({ x0: c.x0, x1: c.x1, parts: [c] });
  }
  return list;
}

/** Can this phrase be Chinese? Some of its pieces then are about as wide and as tall as the line. */
export function mayBeChinese(phrase, unit) {
  // lyrics are about as large as the reader's unit; translations under them are clearly smaller
  const list = columns(phrase), h = Math.max(phrase.y1 - phrase.y0, unit * .85);
  const square = list.filter(p => { const b = union(p.parts); return b.x1 - b.x0 >= h * .7 && b.y1 - b.y0 >= h * .68; }).length;
  return square > 0 && square >= list.length * .2;
}

/** Ink clusters of a phrase at gaps that look like spaces between words: wide next to the line's own letter gaps. */
export function wordsOf(phrase) {
  const out = [], list = columns(phrase);
  const space = Math.max(phrase.h * .2, Math.min(phrase.h * .28, 1.8 * median(list.slice(1).map((c, i) => c.x0 - list[i].x1))));
  for (const c of list) {
    const last = out.at(-1);
    if (last && c.x0 - last.x1 < space) { last.parts.push(...c.parts); last.x1 = c.x1; }
    else out.push({ x1: c.x1, parts: [...c.parts] });
  }
  return out.map(({ parts }) => union(parts));
}

/** Single characters of a Chinese phrase: pieces joined, nearest first, while they stay one character wide. */
export function charactersOf(phrase, size) {
  const list = columns(phrase);
  for (;;) {
    let best = -1, gap = size * .3;
    for (let i = 0; i + 1 < list.length; i++) {
      const g = list[i + 1].x0 - list[i].x1;
      if (g < gap && list[i + 1].x1 - list[i].x0 <= size * 1.12) { best = i; gap = g; }
    }
    if (best < 0) break;
    const [a, b] = list.splice(best, 2);
    list.splice(best, 0, { x0: a.x0, x1: b.x1, parts: [...a.parts, ...b.parts] });
  }
  return list.map(({ parts }) => union(parts))
    // punctuation is left to the reading of the whole phrase
    .filter(b => b.x1 - b.x0 > size * .45 || b.y1 - b.y0 > size * .65);
}

/**
 * The recogniser's input for a box of the page: cut to the ink, white margin (by default a quarter of the height),
 * scaled to HEIGHT. -> { data, width, toPage(at) } where at is 0..1 along the input.
 */
export function cropLine(image, box, margin = .25) {
  const h = box.y1 - box.y0, pad = Math.max(2, h * margin);
  const k = (h + 2 * pad) / HEIGHT; // page pixels per input pixel
  const width = Math.max(16, Math.ceil((box.x1 - box.x0 + 2 * pad) / k));
  const left = box.x0 - pad, top = box.y0 - pad, data = new Uint8Array(width * HEIGHT);
  const at = (x, y) => x >= box.x0 && x < box.x1 && y >= box.y0 && y < box.y1 ? image.data[y * image.width + x] : 255;
  const n = Math.max(1, Math.ceil(k)); // samples per input pixel and direction
  for (let v = 0; v < HEIGHT; v++) for (let u = 0; u < width; u++) {
    let sum = 0;
    for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
      const x = left + (u + (i + .5) / n) * k - .5, y = top + (v + (j + .5) / n) * k - .5;
      const x0 = Math.floor(x), y0 = Math.floor(y), a = x - x0, b = y - y0;
      sum += (at(x0, y0) * (1 - a) + at(x0 + 1, y0) * a) * (1 - b) + (at(x0, y0 + 1) * (1 - a) + at(x0 + 1, y0 + 1) * a) * b;
    }
    data[v * width + u] = sum / (n * n);
  }
  return { data, width, toPage: at => left + at * width * k };
}

/**
 * The same phrases from a PDF text layer. items: [{ str, x0, y0, x1, y1 }] in page pixels.
 * -> rows [{ y0, y1, h, phrases: [{ x0,y0,x1,y1, h, chars: [{ c, x, conf }] }] }]
 */
export function rowsFromText(items) {
  const glyphs = [];
  for (const item of items) {
    const list = [...item.str].filter(c => !/[\ue000-\uf8ff\ufffd\u0000-\u001f]/.test(c));
    if (!list.length) continue;
    const wide = list.map(c => /[\u2e80-\u9fff\uf900-\ufaff\uff00-\uff60]/.test(c) ? 1 : .5);
    const total = wide.reduce((s, v) => s + v, 0);
    let x = item.x0;
    list.forEach((c, i) => {
      const w = (item.x1 - item.x0) * wide[i] / total;
      glyphs.push({ c, x0: x, x1: x + w, y0: item.y0, y1: item.y1 });
      x += w;
    });
  }
  const rows = [];
  for (const g of glyphs.filter(g => g.c.trim()).sort((a, b) => (b.y1 - b.y0) - (a.y1 - a.y0))) {
    const cy = (g.y0 + g.y1) / 2;
    const row = rows.find(r => Math.abs(cy - r.cy) < .45 * r.h);
    if (row) row.list.push(g); else rows.push({ cy, h: g.y1 - g.y0, list: [g] });
  }
  return rows.sort((a, b) => a.cy - b.cy).map(row => {
    const phrases = [];
    for (const g of row.list.sort((a, b) => a.x0 - b.x0)) {
      let p = phrases.at(-1);
      if (!p || g.x0 - p.x1 > row.h * 1.7) phrases.push(p = { x1: g.x1, list: [], chars: [] });
      else if (g.x0 - p.x1 > row.h * .18) p.chars.push({ c: ' ', x: (p.x1 + g.x0) / 2, conf: 1 });
      p.list.push(g);
      p.chars.push({ c: g.c, x: (g.x0 + g.x1) / 2, conf: 1 });
      p.x1 = Math.max(p.x1, g.x1);
    }
    const done = phrases.map(({ list, chars }) => ({ ...union(list), h: row.h, chars }));
    return { ...union(done), h: row.h, phrases: done };
  });
}
