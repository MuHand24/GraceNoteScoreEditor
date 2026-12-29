// Regenerates src/reader/jianpu-templates.js from labelled rows of the sample scores (needs .cache/pgm).
//   node tools/build-jianpu-templates.js          write the templates
//   node tools/build-jianpu-templates.js --list NAME [h0 h1]   list candidate rows of a sample (to label new ones)
import { writeFileSync } from 'node:fs';
import { readPgm } from './pgm.js';
import { resizeToWidth, binarize, components } from '../src/reader/image.js';
import { glyphGrid, packGrid } from '../src/reader/jianpu-glyphs.js';

const root = new URL('..', import.meta.url);
const load = n => {
  let img = readPgm(new URL(encodeURI(`.cache/pgm/${n}.pgm`), root));
  if (img.width !== 1786) img = resizeToWidth(img, 1786);
  return { img, comps: components(binarize(img, 150)) };
};

/** Digit-row candidates: components of height h0..h1 sharing a vertical centre. */
function rows(comps, h0, h1) {
  const cand = comps.filter(c => { const w = c.x1 - c.x0, h = c.y1 - c.y0; return h >= h0 && h <= h1 && w <= 1.1 * h && w >= .2 * h && c.area > .15 * w * h; })
    .sort((a, b) => a.y0 + a.y1 - b.y0 - b.y1);
  const out = []; let last = -99;
  for (const c of cand) { const cy = (c.y0 + c.y1) / 2; if (cy - last > 5) out.push([]); out.at(-1).push(c); last = cy; }
  return out.filter(r => r.length > 1).map(r => r.sort((a, b) => a.x0 - b.x0));
}

// Each label row is matched to a candidate row with exactly that many glyphs, in page order.
// Characters: digits as printed; '.' marks a candidate to skip (bracket, stray letter).
const DIGITS = {
  rows: [
    {"sample": "只為你國你名", "face": "a", "height": [22, 45], "rows": [[6, "05171227655017122121330"], [10, "6712234332111066611656505"], [14, "67122345551102333422122"], [18, "0511233034412202337110171"], [21, "543012216665455611534434465"], [24, "501112330344122023371"]]},
    {"sample": "second_sample_simple__叫我抬起頭的神", "face": "b", "height": [16, 32], "rows": [[6, "52355235523533325235523552353332"], [8, "5235523552353212222117701020"], [11, "355533275517112335611122"], [16, "15543212203555332755"], [19, "1711233561111651143217110"], [25, "166666543332171171167"]]},
    {"sample": "second_sample_simple__讓他的喜樂充滿你", "face": "c", "height": [14, 34], "rows": [[5, "0667122521153445667550"], [8, "0667122521123443113220"], [11, "0667122521153445667550"], [23, "106161433503235221711061665112"]]},
  ],
  letters: [ // header key letter: position in the page resized to 1786 px
    {"sample": "只為你國你名", "letter": "D", "at": [182, 301]},
    {"sample": "above all", "letter": "G", "at": [185, 343]},
    {"sample": "second_sample_simple__氣息_A", "letter": "A", "at": [180, 291]},
    {"sample": "second_sample_simple__寶貴十架", "letter": "A", "at": [184, 292]},
    {"sample": "second_sample_simple__找到我", "letter": "F", "at": [178, 319]},
    {"sample": "second_sample_simple__活出愛", "letter": "C", "at": [177, 302]},
    {"sample": "second_sample_simple__叫我抬起頭的神", "letter": "E", "at": [265, 276]},
    {"sample": "second_sample_simple__你的愛", "letter": "D", "at": [264, 276]},
    {"sample": "second_sample_simple__敬拜耶穌", "letter": "G", "at": [181, 300]},
    {"sample": "second_sample_simple__奇妙恩典", "letter": "E", "at": [182, 290]},
    {"sample": "second_sample_simple__讓他的喜樂充滿你", "letter": "G", "at": [163, 232]},
    {"sample": "second_sample_simple__喜樂泉源", "letter": "G", "at": [176, 240]},
    {"sample": "second_sample_simple__神真是我的力量", "letter": "A", "at": [180, 359]},
    {"sample": "second_sample_simple__這是天父世界", "letter": "C", "at": [181, 354]},
    {"sample": "second_sample_simple__我們歡迎君王降臨", "letter": "F", "at": [182, 353]},
  ],
};

if (process.argv[2] === '--list') {
  const [, , , name, h0 = 22, h1 = 45] = process.argv;
  rows(load(name).comps, +h0, +h1).forEach((r, i) => console.log(i, 'y', r[0].y0, 'n', r.length, 'x', r.map(c => c.x0).join(' '), 'h', r[0].y1 - r[0].y0));
} else {
  const sets = { digits: {}, letters: {} }, seen = {};
  for (const src of DIGITS.rows) {
    const { img, comps } = load(src.sample), rs = rows(comps, ...src.height);
    for (const [index, labels] of src.rows) {
      const r = rs[index];
      if (!r || r.length !== labels.length) { console.log(`skip ${src.sample} row ${index}: ${r?.length} glyphs, ${labels.length} labels`); continue; }
      r.forEach((c, i) => { if (labels[i] !== '.') (seen[src.face + labels[i]] ??= []).push(glyphGrid(c, img.width)); });
    }
  }
  // one averaged template per face and digit
  for (const [k, grids] of Object.entries(seen)) {
    const mean = grids[0].map((_, i) => grids.reduce((s, g) => s + g[i], 0) / grids.length);
    (sets.digits[k.at(-1)] ??= []).push(packGrid(mean));
  }
  for (const src of DIGITS.letters) {
    const { img, comps } = load(src.sample), [x, y] = src.at;
    const c = comps.filter(c => c.x0 <= x + 6 && c.x0 >= x - 6 && c.y0 <= y + 6 && c.y0 >= y - 6).sort((a, b) => b.area - a.area)[0];
    if (!c) { console.log('skip letter', src.sample); continue; }
    (sets.letters[src.letter] ??= []).push(packGrid(glyphGrid(c, img.width)));
  }
  console.log('digit templates', Object.entries(sets.digits).map(([k, v]) => `${k}:${v.length}`).join(' '));
  writeFileSync(new URL('src/reader/jianpu-templates.js', root),
    '// Generated by tools/build-jianpu-templates.js; do not edit by hand.\n' +
    `export const DIGITS = ${JSON.stringify(sets.digits, null, 1)};\nexport const LETTERS = ${JSON.stringify(sets.letters, null, 1)};\n`);
}
