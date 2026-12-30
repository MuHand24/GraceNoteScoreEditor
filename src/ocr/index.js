// readText: the printed text of the pages a reader has read. Pure apart from the recogniser, which is loaded
// only when a page has no usable text layer.
import { loadEngine } from './engine.js';
import { systemsOf, textComponents, rowsOf, phrasesOf, charactersOf, mayBeChinese, wordsOf, cropLine, rowsFromText } from './layout.js';
import { combine, pairUp, needsSecondLook, sungNotes, alignRow } from './lyrics.js';
import { readHeader, sectionTag } from './header.js';
import { isHan, isLetter, usual, isTraditional, toTraditional } from './chars.js';

const median = a => { const s = [...a].sort((p, q) => p - q); return s.length ? s[s.length >> 1] : 0; };
const phraseText = chars => chars.map(o => o.c).join('').replace(/\s+/g, ' ').trim();
const chinese = text => { const han = [...text].filter(isHan).length; return han > 0 && han >= .5 * [...text].filter(isLetter).length; };

/** A text layer is usable when it really carries Chinese characters. */
export function usableText(items) {
  const all = (items ?? []).map(i => i.str).join('').replace(/\s/g, '');
  if (!all) return false;
  const han = [...all].filter(c => isHan(usual(c))).length, broken = (all.match(/[\ufffd\u0000-\u001f]/g) ?? []).length;
  return han >= 8 && broken < all.length * .02;
}

async function readPhrase(engine, image, box, margin) {
  const crop = cropLine(image, box, margin);
  return (await engine.read(crop.data, crop.width)).map(o => ({ c: o.c, conf: o.conf, seen: o.seen, x: crop.toPage(o.at) }));
}

/** Rows of a page with their phrases read, leaving out the music itself. */
async function ocrRows(engine, image, systems, unit, tick) {
  const inMusic = c => { const y = (c.y0 + c.y1) / 2; return systems.some(s => y > s.top && y < s.floor); };
  const rows = rowsOf(textComponents(image, unit).filter(c => !inMusic(c)), unit)
    .map(row => ({ y0: row.y0, y1: row.y1, h: row.h, phrases: phrasesOf(row) }));
  // between two systems, long lines that cannot be Chinese (translations) are not worth reading
  const wanted = rows.flatMap(row => {
    const cy = (row.y0 + row.y1) / 2;
    const between = cy > systems[0].floor && cy < systems.at(-1).top;
    if (between && !row.phrases.some(p => mayBeChinese(p, unit))) return row.phrases.filter(p => p.x1 - p.x0 < unit * 8);
    return row.phrases;
  });
  for (const row of rows) for (const phrase of row.phrases) phrase.chars = [];
  let done = 0;
  for (const phrase of wanted) {
    phrase.chars = await readPhrase(engine, image, phrase);
    tick(++done / wanted.length);
  }
  return rows;
}

const latin = list => list.filter(o => isLetter(o.c) && !isHan(o.c));

/**
 * In a line of mixed scripts the recogniser may drop a letter of the Latin part (an initial before its full stop).
 * Each Latin run is read once more as a line of its own, with two margins, and the surer reading is taken when it
 * holds every letter of the line's reading and more. Readings that disagree otherwise leave the letters doubtful.
 */
async function rereadRuns(engine, image, phrase, words, alone) {
  const runs = [];
  alone.forEach((read, w) => {
    if (read.some(o => isHan(o.c))) runs.push(null);
    else { if (!runs.at(-1)) runs.push([]); runs.at(-1).push(words[w]); }
  });
  for (const run of runs) {
    if (!run) continue;
    const x0 = run[0].x0, x1 = run.at(-1).x1, near = phrase.h * .25;
    const from = phrase.chars.findIndex(o => o.x > x0 - near && o.x < x1 + near && !isHan(o.c));
    if (from < 0) continue;
    let to = from;
    while (to < phrase.chars.length && phrase.chars[to].x < x1 + near && !isHan(phrase.chars[to].c)) to++;
    const old = phrase.chars.slice(from, to);
    if (!latin(old).length) continue;
    let best = null, sure = 0;
    for (const margin of [.25, .15]) {
      const read = await readPhrase(engine, image, { x0, x1, y0: phrase.y0, y1: phrase.y1 }, margin);
      const least = Math.min(...read.filter(o => o.c !== ' ').map(o => o.conf));
      if (read.length && least > sure) { best = read; sure = least; }
    }
    if (!best || sure < .5 || best.some(o => isHan(o.c))) continue;
    const had = latin(old).map(o => o.c), has = latin(best).map(o => o.c), same = commonPairs(had, has).length;
    if (same === had.length && has.length === had.length) continue;
    if (same === had.length) {
      // the space before the run is not part of it
      if (old[0].c === ' ') best.unshift(old[0]);
      phrase.chars.splice(from, old.length, ...best);
    } else for (const o of latin(old)) o.conf = Math.min(o.conf, .8);
  }
}

/**
 * Spaces the recogniser dropped from Latin text: read the clusters of ink one by one and put a space
 * where the line's reading passes from one cluster to the next. Letters confirmed this way count as sure.
 */
async function restoreSpaces(engine, image, phrase) {
  const words = wordsOf(phrase);
  if (words.length < 2) return;
  const reads = [];
  for (const word of words) reads.push(await readPhrase(engine, image, { ...word, y0: phrase.y0, y1: phrase.y1 }));
  if (phrase.chars.some(o => isHan(o.c))) await rereadRuns(engine, image, phrase, words, reads);
  const alone = reads.flatMap((read, w) => read.filter(o => o.c !== ' ').map(o => ({ c: o.c, w })));
  const line = phrase.chars.filter(o => o.c !== ' ');
  const pairs = commonPairs(line.map(o => o.c), alone.map(o => o.c)), word = new Map(pairs.map(([i, j]) => [line[i], alone[j].w]));
  const out = [];
  let previous = null;
  for (const o of phrase.chars) {
    const before = out.at(-1), w = word.get(o);
    if (w !== undefined && previous !== null && w !== previous && before && before.c !== ' ' && o.c !== ' ' && !(isHan(before.c) && isHan(o.c)) && !(/\d/.test(before.c) && /\d/.test(o.c))
      && !/^[,.;:!?)\]）]/.test(o.c) && !/[(\[（，、。；：！？]$/.test(before.c)) out.push({ c: ' ', conf: 1, x: (before.x + o.x) / 2 });
    out.push(word.has(o) ? { ...o, conf: Math.max(o.conf, .9) } : o);
    if (o.c !== ' ') previous = w ?? null;
  }
  // a slanted slash touches its neighbour: space it like the other side
  for (let i = out.length - 2; i > 0; i--) if (out[i].c === '/' && out[i - 1].c === ' ' && out[i + 1].c !== ' ') out.splice(i + 1, 0, { c: ' ', conf: 1, x: out[i].x });
  phrase.chars = out;
}

/** Longest common subsequence -> matched index pairs. */
export function commonPairs(a, b) {
  const n = a.length, m = b.length, c = Array.from({ length: n + 1 }, () => new Int32Array(m + 1));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) c[i][j] = a[i] === b[j] ? c[i + 1][j + 1] + 1 : Math.max(c[i + 1][j], c[i][j + 1]);
  const out = [];
  for (let i = 0, j = 0; i < n && j < m;) if (a[i] === b[j]) out.push([i++, j++]); else if (c[i + 1][j] >= c[i][j + 1]) i++; else j++;
  return out;
}

/** Read the single characters of a Chinese row and merge them with the reading of its phrases. */
async function rowCharacters(engine, image, row) {
  const out = [];
  for (const phrase of row.phrases) {
    if (!phrase.parts) { // text layer: nothing to verify
      for (const o of phrase.chars) {
        const c = usual(o.c);
        if (isHan(c)) out.push({ c, x: o.x, conf: 1, doubt: false });
        else if (/[，。、；：？！,.;:?!~～…]/.test(c) && out.length && o.x - out.at(-1).x < row.h * 2 && out.at(-1).c.length < 3) out.at(-1).c += c;
      }
      continue;
    }
    const boxes = charactersOf(phrase, row.h), partner = pairUp(phrase.chars, boxes, row.h), singles = [];
    for (const [i, box] of boxes.entries()) {
      let read = [];
      if (needsSecondLook(partner[i])) {
        // the height of the line, so that a low or flat character keeps its place in it
        read = await readPhrase(engine, image, { x0: box.x0, x1: box.x1, y0: Math.min(box.y0, phrase.y0), y1: Math.max(box.y1, phrase.y1) });
      }
      // a lone level stroke in the middle of the line is 一, which the recogniser takes for a dash
      const flat = box.y1 - box.y0 < row.h * .25 && box.x1 - box.x0 > row.h * .6 && Math.abs(box.y0 + box.y1 - phrase.y0 - phrase.y1) < row.h * .4;
      singles.push({ x0: box.x0, x1: box.x1, flat, read: read.filter(o => o.c.trim()) });
    }
    out.push(...combine(phrase.chars, singles, row.h));
  }
  return out;
}

/** Which rows under each system are its Chinese lyrics. -> per system, rows top to bottom. */
function lyricRows(systems, rows) {
  const regions = systems.map((s, i) => {
    const end = systems[i + 1]?.top ?? Infinity;
    return rows.filter(r => (r.y0 + r.y1) / 2 >= s.floor && (r.y0 + r.y1) / 2 < end);
  });
  // a slur or a dash read as a character is flat and doubtful; lyrics are neither
  const sung = (r, s) => r.h > s.unit * .65 && r.phrases.some(p => chinese(p.text) && p.hanConf > .5 && p.x1 > s.x0 && p.x0 < s.x1) && !r.phrases.some(p => /版權|版权|copyright|©/i.test(p.text));
  const firsts = regions.flatMap((list, i) => { const r = list.find(r => sung(r, systems[i])); return r ? [r.y0 - systems[i].floor] : []; });
  const usualOffset = median(firsts);
  // under a system come labels and footers too: lyrics sit as they do elsewhere on the page
  const take = (list, i, most = Infinity, space = 1.9) => {
    const out = [];
    let bottom = systems[i].floor;
    for (const row of list) {
      if (out.length >= most || out.length && row.y0 - out.at(-1).y1 > row.h * space && sung(row, systems[i])) break;
      if (out.length && row.y0 - bottom > row.h * 1.9) break;
      if (sung(row, systems[i])) {
        if (!out.length && row.y0 - systems[i].floor > (firsts.length > 1 ? usualOffset + row.h * 1.5 : row.h * 4)) break;
        out.push(row);
      }
      bottom = Math.max(bottom, row.y1);
    }
    return out;
  };
  const out = regions.map((list, i) => take(list, i));
  // below the last system nothing limits the region: no more verses, and no wider apart, than above
  const last = out.length - 1, above = out.slice(0, last);
  if (above.some(list => list.length)) {
    const gaps = above.flatMap(list => list.slice(1).map((r, k) => (r.y0 - list[k].y1) / r.h));
    out[last] = take(regions[last], last, Math.max(...above.map(list => list.length)), gaps.length ? Math.max(...gaps) + .5 : 1.9);
  }
  return out;
}

/**
 * pages: [{ width, height, data, text? }] (text: items of a PDF text layer); readings: reader results, one a page.
 * -> { fields:{ title, titleEn, … }, conf:{ field: 0..1 }, lyrics:[{ m, n, verse, text }], doubts:[{ m, text }],
 *      sections:[{ m, tag }], boxes:[{ page, x0, y0, x1, y1 }|null] }   m, n: measure and note in reading order.
 */
export async function readText(pages, readings, { onProgress, onDownload } = {}) {
  const lyrics = [], doubts = [], sections = [], head = [], outside = [], boxes = [];
  let offset = 0;
  for (let p = 0; p < pages.length; p++) {
    const image = pages[p], reading = readings[p];
    const report = share => onProgress?.({ done: p + share, total: pages.length });
    report(0);
    const systems = systemsOf(reading, offset);
    reading.measures.forEach((m, i) => boxes[offset + i] = m.box ? { page: p, ...m.box } : null);
    offset += reading.measures.length;
    if (!systems.length) continue;
    const unit = median(systems.map(s => s.unit));
    let rows, engine = null;
    if (usableText(image.text)) rows = rowsFromText(image.text);
    else {
      engine = await loadEngine({ onDownload });
      rows = await ocrRows(engine, image, systems, unit, share => report(share * .6));
    }
    const note = phrase => {
      phrase.text = phraseText(phrase.chars.map(o => ({ ...o, c: usual(o.c) })));
      const sure = phrase.chars.filter(o => isLetter(o.c)).map(o => o.conf);
      phrase.conf = sure.length ? Math.min(...sure) : 0;
      const han = phrase.chars.filter(o => isHan(usual(o.c))).map(o => o.conf);
      phrase.hanConf = han.length ? han.reduce((s, v) => s + v, 0) / han.length : 0;
      phrase.page = p;
    };
    for (const row of rows) row.phrases.forEach(note);

    // header and footer lines in Latin letters are copied onto the score: get their spaces right
    if (engine) for (const row of rows) for (const phrase of row.phrases) {
      const cy = (row.y0 + row.y1) / 2;
      if (cy > systems[0].floor && cy < systems.at(-1).floor || (phrase.text.match(/[A-Za-z]/g)?.length ?? 0) < 4 && !/\d[:：]\d/.test(phrase.text)) continue;
      await restoreSpaces(engine, image, phrase);
      note(phrase);
    }

    const chosen = lyricRows(systems, rows);
    const sung = new Set(chosen.flat());
    for (let i = 0; i < systems.length; i++) {
      const system = systems[i], notes = sungNotes(system.measures);
      for (let verse = 0; verse < chosen[i].length; verse++) {
        const chars = await rowCharacters(engine, image, chosen[i][verse]);
        for (const { char, note } of alignRow(chars, notes, system.unit)) {
          if (note) lyrics.push({ m: note.m, n: note.n, verse, text: char.c, seen: char.seen });
          const m = note?.m ?? (system.measures.find(q => char.x < q.box.x1) ?? system.measures.at(-1)).index;
          if (!note) doubts.push({ m, text: `歌詞「${char.c}」沒有對到音符`, conf: 0 });
          else if (char.doubt) doubts.push({ m, text: `歌詞「${[...char.c][0]}」不太確定`, conf: char.conf });
        }
      }
      report(.6 + .4 * (i + 1) / systems.length);
    }

    for (const row of rows) {
      if (sung.has(row)) continue;
      const cy = (row.y0 + row.y1) / 2;
      const next = systems.find(s => cy < s.top);
      for (const phrase of row.phrases) {
        outside.push(phrase);
        if (p === 0 && next === systems[0]) head.push(phrase);
        const tag = next && next.y0 - phrase.y1 < next.unit * 3 ? sectionTag(phrase.text) : null;
        if (!tag) continue;
        const x = (phrase.x0 + phrase.x1) / 2;
        sections.push({ m: (next.measures.find(q => x < q.box.x1) ?? next.measures.at(-1)).index, tag });
      }
    }
  }

  const { fields, conf } = readHeader(head, outside);
  if (isTraditional(lyrics.map(l => l.text).join('') + Object.values(fields).join(''))) {
    // where the model offered a traditional shape of its own, that beats the table
    for (const l of lyrics) l.text = toTraditional(l.seen ? l.seen + l.text.slice(1) : l.text);
    for (const d of doubts) d.text = toTraditional(d.text);
    for (const [k, v] of Object.entries(fields)) if (typeof v === 'string' && k !== 'copyright') fields[k] = toTraditional(v);
  }
  for (const l of lyrics) delete l.seen;
  // keep the list to be checked short: the least certain first
  const few = doubts.sort((a, b) => a.conf - b.conf).slice(0, 10).map(({ m, text }) => ({ m, text }));
  return { fields, conf, lyrics, doubts: few, sections, boxes };
}
