// Usage: node tools/evaluate-text.js [name filter] [--show] [--ocr]
// Accuracy of src/ocr on local samples. Truth and samples are local only (.cache/, never committed):
// .cache/text-truth.json = [{ sample, notation?, fields:{…}, pages:[{ rows:[["一行歌詞", …verse 2], …] }] }]
// pages[p].rows[s] lists the Chinese rows under system s of page p, punctuation left out.
// A character is "on the right note" when truth gives it (see NOTE below) the note the program chose.
// --ocr ignores PDF text layers, which then serve as a comparison.
import { readFileSync, readdirSync } from 'node:fs';
import { readPgm } from './pgm.js';
import { readImages } from '../src/import/read.js';
import { resizeToWidth } from '../src/reader/image.js';
import { pageText } from '../src/import/pdftext.js';
import { readText } from '../src/ocr/index.js';
import { isHan } from '../src/ocr/chars.js';

const root = new URL('..', import.meta.url), U = p => new URL(encodeURI(p).replaceAll('#', '%23'), root);
const args = process.argv.slice(2), show = args.includes('--show'), noLayer = args.includes('--ocr');
const filter = args.find(a => !a.startsWith('--')) ?? '';
const truths = JSON.parse(readFileSync(U('.cache/text-truth.json'), 'utf8')).filter(t => t.sample.includes(filter));
const pgms = readdirSync(U('.cache/pgm/'));
const DPI = 200, MAX_WIDTH = 2500, MAX_PIXELS = 16e6;

async function textLayers(sample) {
  const path = `samples/${sample.replaceAll('__', '/')}.pdf`;
  let data;
  try { data = new Uint8Array(readFileSync(U(path))); } catch { return []; }
  const pdfjs = await import('../vendor/pdfjs/pdf.min.mjs');
  pdfjs.GlobalWorkerOptions.workerSrc = U('vendor/pdfjs/pdf.worker.min.mjs').href;
  const doc = await pdfjs.getDocument({ data, isEvalSupported: false, verbosity: 0, cMapUrl: U('vendor/pdfjs/cmaps/').href, cMapPacked: true }).promise;
  const out = [];
  for (let n = 1; n <= doc.numPages; n++) {
    const page = await doc.getPage(n);
    out.push(await pageText(page, page.getViewport({ scale: DPI / 72 })));
  }
  return out;
}

function load(sample) {
  const names = pgms.filter(f => f === `${sample}.pgm` || f.startsWith(`${sample}_p`)).sort();
  return names.map(f => {
    const image = readPgm(U(`.cache/pgm/${f}`));
    // as the browser does with very large pictures
    const k = Math.min(1, MAX_WIDTH / image.width, Math.sqrt(MAX_PIXELS / (image.width * image.height)));
    return k < 1 ? resizeToWidth(image, Math.round(image.width * k)) : image;
  });
}

/** Longest common subsequence of two lists -> matched index pairs. */
function match(a, b) {
  const n = a.length, m = b.length, c = Array.from({ length: n + 1 }, () => new Int32Array(m + 1));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) c[i][j] = a[i] === b[j] ? c[i + 1][j + 1] + 1 : Math.max(c[i + 1][j], c[i][j + 1]);
  const out = [];
  for (let i = 0, j = 0; i < n && j < m;) if (a[i] === b[j]) out.push([i++, j++]); else if (c[i + 1][j] >= c[i][j + 1]) i++; else j++;
  return out;
}

const total = { chars: 0, right: 0, noted: 0, placed: 0, fields: 0, fieldsOk: 0 };
for (const truth of truths) {
  const images = load(truth.sample);
  if (!images.length) { console.log(`${truth.sample}: no pgm`); continue; }
  const layers = noLayer ? [] : await textLayers(truth.sample);
  const t0 = performance.now();
  const { readings } = readImages(images, { kind: truth.notation ?? 'auto' });
  const t1 = performance.now();
  const result = await readText(images.map((im, i) => ({ ...im, text: layers[i] })), readings);
  const t2 = performance.now();

  // characters per verse, in reading order
  const verses = k => result.lyrics.filter(l => l.verse === k).sort((a, b) => a.m - b.m || a.n - b.n)
    .flatMap(l => [...l.text].filter(isHan).map(c => ({ c, l })));
  const want = [];
  for (const page of truth.pages) for (const system of page.rows) system.forEach((row, v) => (want[v] ??= []).push(...[...row].filter(isHan)));
  let chars = 0, right = 0, extra = 0, missed = [], wrong = 0;
  for (let v = 0; v < want.length; v++) {
    const got = verses(v), pairs = match(want[v], got.map(g => g.c));
    chars += want[v].length; right += pairs.length; extra += got.length - pairs.length;
    const hit = new Set(pairs.map(p => p[0]));
    missed.push(...want[v].filter((_, i) => !hit.has(i)));
  }
  // NOTE: the note of a character. truth.notes (optional) = per verse a list "m:n" aligned with its characters.
  let noted = 0, placed = 0;
  for (let v = 0; v < (truth.notes?.length ?? 0); v++) {
    const got = verses(v), places = truth.notes[v];
    for (const [i, j] of match(want[v], got.map(g => g.c))) {
      if (places[i] === undefined) continue;
      if (places[i] === `${got[j].l.m}:${got[j].l.n}`) placed++; else wrong++;
    }
    noted += places.length;
  }
  const fields = Object.entries(truth.fields ?? {}), tidy = s => String(s ?? '').replace(/\s+/g, ' ').trim();
  const bad = fields.filter(([k, v]) => tidy(result.fields[k]) !== tidy(v));
  total.chars += chars; total.right += right; total.noted += noted; total.placed += placed;
  total.fields += fields.length; total.fieldsOk += fields.length - bad.length;
  console.log(`${truth.sample}: chars ${right}/${chars} extra ${extra}, on right note ${noted ? `${placed}/${noted}` : '-'}, fields ${fields.length - bad.length}/${fields.length}, doubts ${result.doubts.length}, sections ${result.sections.map(s => `${s.tag}@${s.m + 1}`).join(' ')}, read ${Math.round(t1 - t0)}ms text ${Math.round(t2 - t1)}ms`);
  if (missed.length) console.log(`   missed: ${missed.join('')}`);
  for (const [k, v] of bad) console.log(`   ${k}: want ${JSON.stringify(v)} got ${JSON.stringify(result.fields[k] ?? '')}`);
  if (show) {
    console.log('   fields', JSON.stringify(result.fields), JSON.stringify(result.conf));
    for (let v = 0; verses(v).length; v++) console.log(`   v${v + 1}`, result.lyrics.filter(l => l.verse === v).sort((a, b) => a.m - b.m || a.n - b.n).map(l => `${l.m}:${l.n}${l.text}`).join(' '));
    console.log('   doubts', result.doubts.map(d => `${d.m + 1}:${d.text}`).join(' | '));
  }
}
console.log(`TOTAL chars ${total.right}/${total.chars} (${(100 * total.right / total.chars).toFixed(1)}%), on right note ${total.placed}/${total.noted} (${(100 * total.placed / total.noted).toFixed(1)}%), fields ${total.fieldsOk}/${total.fields}`);
