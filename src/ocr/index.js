// readText: the printed text of the pages a reader has read. Pure apart from the recogniser, which is loaded
// only when a page has no usable text layer.
import { loadEngine } from './engine.js';
import { systemsOf, textComponents, rowsOf, phrasesOf, charactersOf, mayBeChinese, wordsOf, cropLine, rowsFromText } from './layout.js';
import { combine, pairUp, needsSecondLook, sungNotes, alignRow } from './lyrics.js';
import { readHeader, sectionIn } from './header.js';
import { chordTokens, withSigns, withRaised, mainChords, placeChords, inKey, lostSign, oddSpelling } from './chords.js';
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

/**
 * A comma at the very end of a line is often left out of its reading: where the ink has one there, read again with
 * more white after it and take only the punctuation.
 */
async function trailingComma(engine, image, phrase, components) {
  const last = phrase.chars.at(-1), h = phrase.y1 - phrase.y0;
  if (!last || !isHan(last.c)) return;
  // small and low: the last piece of the phrase, or one just after it that its row did not take in
  const commaLike = c => c.x1 - c.x0 <= h * .3 && c.y1 - c.y0 <= h * .45 && c.y0 + c.y1 >= 2 * phrase.y0 + 1.2 * h;
  const end = phrase.parts.reduce((a, b) => b.x1 > a.x1 ? b : a);
  if (!commaLike(end) && !components.some(c => c.x0 >= phrase.x1 && c.x0 < phrase.x1 + h * .4 && c.y0 < phrase.y1 && commaLike(c))) return;
  for (const margin of [.25, .15]) {
    const again = await readPhrase(engine, image, { x0: phrase.x0, y0: phrase.y0, x1: phrase.x1 + h * .5, y1: phrase.y1 }, margin);
    const [before, mark] = again.slice(-2);
    if (before?.c === last.c && /[,，、;；]/.test(mark?.c ?? '')) return void phrase.chars.push(mark);
  }
}

/** Rows of ink outside the music, cut into phrases. */
function inkRows(image, systems, unit, components = textComponents(image, unit)) {
  const inMusic = c => { const y = (c.y0 + c.y1) / 2; return systems.some(s => y > s.top && y < s.floor); };
  return rowsOf(components.filter(c => !inMusic(c)), unit).map(row => ({ y0: row.y0, y1: row.y1, h: row.h, phrases: phrasesOf(row) }));
}

/** Rows of a page with their phrases read, leaving out the music itself. */
async function ocrRows(engine, image, systems, unit, tick) {
  const components = textComponents(image, unit), rows = inkRows(image, systems, unit, components);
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
    await trailingComma(engine, image, phrase, components);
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

/**
 * A chord's small signs (a raised sharp, an m set apart) can fall into another row: the box of a phrase,
 * widened over the ink that hangs on to it.
 */
function grown(phrase, components) {
  const h = phrase.y1 - phrase.y0, box = { x0: phrase.x0, y0: phrase.y0, x1: phrase.x1, y1: phrase.y1 };
  for (const c of components) { // left to right
    if (c.x0 < phrase.x0 || c.x0 > box.x1 + h * .4 || c.x1 <= box.x1 && c.y0 >= box.y0 && c.y1 <= box.y1) continue;
    if (c.x1 - c.x0 > h * 1.3 || c.y1 - c.y0 > h * 1.5 || c.y0 < phrase.y0 - h * .7 || c.y1 > phrase.y1 + h * .3 || c.y1 < phrase.y0) continue;
    box.x1 = Math.max(box.x1, c.x1); box.y0 = Math.min(box.y0, c.y0); box.y1 = Math.max(box.y1, c.y1);
  }
  return box;
}

/** The figures standing raised in a phrase, each read by itself: [{ c, x, conf }], left to right. */
async function raisedDigits(engine, image, phrase, box, components) {
  const h = Math.max(...phrase.parts.map(c => c.y1 - c.y0));
  const base = Math.max(...phrase.parts.filter(c => c.y1 - c.y0 >= h * .7).map(c => c.y1));
  const out = [];
  for (const c of components) { // left to right
    const w = c.x1 - c.x0, tall = c.y1 - c.y0;
    if (c.x0 < box.x0 || c.x1 > box.x1 || c.y0 < box.y0 || c.y1 > base - h * .25 || tall < h * .45 || tall > h * .8 || w < tall * .4 || w > tall) continue;
    const read = await readPhrase(engine, image, c);
    if (read.length === 1 && /^[1-9]$/.test(read[0].c) && read[0].conf > .85) out.push({ c: read[0].c, x: (c.x0 + c.x1) / 2, conf: read[0].conf });
  }
  return { list: out, h };
}

// a reading with a sharp or flat more is the better one: small signs are lost far more often than made up
const score = tokens => tokens.filter(t => t.text).length * 10 - tokens.filter(t => !t.text).length * 5
  + 2 * tokens.reduce((n, t) => n + (t.text?.match(/[#b]/g)?.length ?? 0), 0) + Math.min(1, ...tokens.map(t => t.conf));

/** The chords of one phrase: [{ x0, x1, text, conf }], x0 the left edge of the symbol. */
async function chordsOfPhrase(engine, image, phrase, components) {
  if (/\p{Script=Han}/u.test((phrase.chars ?? []).map(o => o.c).join(''))) return [];
  let chars = phrase.chars ?? await readPhrase(engine, image, phrase);
  const chordLike = /^[(（]?\s*[A-G\/]/.test(chars.map(o => o.c).join('').trim());
  const raised = chordLike ? await raisedDigits(engine, image, phrase, grown(phrase, components), components) : { list: [] };
  const read = (list, box) => chordTokens(withRaised(withSigns(image, phrase.parts, box, list), raised.list, raised.h));
  let tokens = read(chars, phrase);
  // worth a second look: it begins like a chord and is not surely read, or ink hangs on to it
  const printed = chars.map(o => o.c).join('').trim();
  if (/^[(（]?\s*[A-G\/]/.test(printed) && (tokens.length || printed.length <= 12)) {
    const box = grown(phrase, components), more = box.x1 > phrase.x1 + 1 || box.y0 < phrase.y0 - 1;
    if (more || !tokens.length || tokens.some(t => !t.text || t.conf < .97)) {
      for (const margin of [.25, .15, .4]) {
        if (!more && margin === .25) continue;
        const again = await readPhrase(engine, image, box, margin), found = read(again, box);
        if (found.length && (!tokens.length || score(found) > score(tokens) || more && margin === .25 && score(found) > score(tokens) - .2)) tokens = found, chars = again;
        if (found.length && found.every(t => t.text && t.conf >= .97)) break;
      }
      if (more) phrase = { ...phrase, x1: box.x1 };
    }
  }
  if (!tokens.length) return [];
  // the recogniser's places are rough: the left edge of the ink where a symbol begins is exact
  const edges = [...phrase.parts].sort((a, b) => a.x0 - b.x0).reduce((list, c) => {
    if (list.length && c.x0 - list.at(-1).x1 < (phrase.y1 - phrase.y0) * .3) list.at(-1).x1 = Math.max(list.at(-1).x1, c.x1);
    else list.push({ x0: c.x0, x1: c.x1 });
    return list;
  }, []);
  const lefts = tokens.map((t, k) => k ? edges.reduce((best, e) => Math.abs(e.x0 - t.x) < Math.abs(best - t.x) ? e.x0 : best, t.x - (phrase.y1 - phrase.y0) * .3) : phrase.x0);
  return tokens.map((t, k) => ({ x0: lefts[k], x1: lefts[k + 1] ?? phrase.x1, text: t.text, conf: t.conf }));
}

/** The page without its long thin level lines: a symbol resting on a volta bracket is otherwise one piece with it. */
function withoutRules(image, unit) {
  const { width, height } = image, data = image.data.slice(), thick = Math.max(3, unit * .2);
  const dark = i => image.data[i] < 165;
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    let end = x;
    while (end < width && dark(y * width + end)) end++;
    if (end - x > unit * 3) for (let i = x; i < end; i++) {
      let run = 1;
      for (let v = y - 1; v >= 0 && run <= thick && dark(v * width + i); v--) run++;
      for (let v = y + 1; v < height && run <= thick && dark(v * width + i); v++) run++;
      if (run <= thick) data[y * width + i] = 255;
    }
    x = end;
  }
  return { width, height, data };
}

/** A phrase cut at the gaps wider than a space, if it has any. */
function pieces(phrase) {
  const out = [], h = phrase.y1 - phrase.y0;
  for (const c of [...phrase.parts].sort((a, b) => a.x0 - b.x0)) {
    const last = out.at(-1);
    if (last && c.x0 - last.x1 < h * .7) {
      last.parts.push(c);
      Object.assign(last, { x1: Math.max(last.x1, c.x1), y0: Math.min(last.y0, c.y0), y1: Math.max(last.y1, c.y1) });
    } else out.push({ ...c, parts: [c] });
  }
  return out.length > 1 ? out : [];
}

/** The chords above each system, placed on beats. -> [{ m, at, text, conf, doubt }] (text null: not readable) */
async function readChords(engine, page, systems, unit, key, read) {
  const image = withoutRules(page, unit), components = textComponents(image, unit).sort((a, b) => a.x0 - b.x0), out = [];
  const rows = inkRows(image, systems, unit, components);
  // what the lyrics and header already read need not be read again
  const place = p => `${p.x0} ${p.y0} ${p.x1} ${p.y1}`, known = new Map(read.flatMap(r => r.phrases).map(p => [place(p), p.chars]));
  for (let i = 0; i < systems.length; i++) {
    const system = systems[i], above = [];
    for (const row of rows) {
      const cy = (row.y0 + row.y1) / 2;
      // a box stretched by stacked digits or a high note reaches into the chords of the next system
      if (cy >= system.top || cy < system.top - unit * 5 || i && cy <= (systems[i - 1].top + systems[i - 1].floor) / 2) continue;
      const chords = [];
      for (const phrase of row.phrases) {
        if (phrase.x1 < system.x0 - unit || phrase.x0 > system.x1 + unit) continue;
        phrase.chars = known.get(place(phrase));
        if (!phrase.chars?.length) phrase.chars = await readPhrase(engine, image, phrase);
        const whole = await chordsOfPhrase(engine, image, phrase, components);
        if (whole.length) chords.push(...whole);
        // chords beside a note in Chinese or a section label: read what stands apart on its own
        // (never out of the key signature line "1=D")
        // (words alone, lyrics and the key line "1=D" hold none)
        else {
          const printed = phrase.chars.map(o => o.c).join('');
          if (/[A-G]/.test(printed) && /\p{Script=Han}|[【】[\]⊕]|D\.?[CS]|coda|chorus|bridge|verse|intro|outro/iu.test(printed) && !/[=＝]/.test(printed)) {
            for (const piece of pieces(phrase)) chords.push(...await chordsOfPhrase(engine, image, piece, components));
          }
        }
      }
      const sure = chords.filter(c => c.text && c.conf > .5);
      if (sure.length) above.push({ y0: row.y0, y1: row.y1, chords: chords.filter(c => c.conf > .5 || !c.text) });
    }
    for (const c of placeChords(mainChords(above, key).map(c => ({
      // B where the key has B♭ (or F for F♯) is a lost sign more often than a borrowed chord
      ...c, doubt: !c.text || c.conf < .8 || oddSpelling(c.text) || !inKey(c.text, key) && (c.conf < .97 || lostSign(c.text, key)),
    })), system.measures, system.unit)) out.push(c);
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
      // measured by the size of the lyrics too: a speck between two verses has no size to judge a gap by
      if (out.length && row.y0 - bottom > Math.max(row.h, out.at(-1).h) * 1.9) break;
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
  const lyrics = [], doubts = [], sections = [], head = [], outside = [], boxes = [], chords = [];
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
    try {
      // chords are read from the picture even where there is a text layer: music fonts leave their signs out of it
      const reader = engine ?? await loadEngine({ onDownload });
      chords.push(...await readChords(reader, image, systems, unit, reading.key, engine ? rows : []));
    } catch (e) {
      if (engine) throw e; // a text layer still gives everything else
    }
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
        const name = next && next.y0 - phrase.y1 < next.unit * 3 ? sectionIn(phrase.chars.map(o => ({ c: usual(o.c), x: o.x }))) : null;
        if (!name) continue;
        const x = (name.x0 + name.x1) / 2;
        sections.push({ m: (next.measures.find(q => x < q.box.x1) ?? next.measures.at(-1)).index, tag: name.tag });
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
  return { fields, conf, lyrics, doubts: few, sections, boxes, chords };
}
