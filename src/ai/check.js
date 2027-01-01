// The program reads first; a vision model reads the same pages independently; code compares them.
// The score keeps the program's notes: differences are only reported, never applied.
import { fromReader } from '../core/convert.js';
import { splitCredits } from '../core/credits.js';
import { checkBeats, noteBeats, keyAt, timeAt, expectedBeats } from '../core/score.js';
import { KEYS, midi } from '../core/pitch.js';
import { mapPitches } from '../core/stack.js';
import { fromPrinted } from '../core/sections.js';
import { PAGE_PROMPT, cropPrompt } from './prompt.js';

export const BATCH = 8, MAX_CROP_REQUESTS = 4;
const MAX_PAGE_IMAGES = 12;
const PAGE_TIMEOUT = 120_000, CROP_TIMEOUT = 60_000;

/* ---------- parsing the answer ---------- */

/** The JSON object in an answer that may be fenced or surrounded by talk; null if there is none. */
export function parseJson(text) {
  const s = String(text ?? ''), a = s.indexOf('{'), b = s.lastIndexOf('}');
  if (a < 0 || b <= a) return null;
  const body = s.slice(a, b + 1);
  for (const attempt of [body, body.replace(/,(\s*[}\]])/g, '$1')]) {
    try { return JSON.parse(attempt); } catch { /* next */ }
  }
  return null;
}

const PITCH = { jianpu: /^([#bn]?[1-7][',]*|0|X)$/, staff: /^([A-G][#bn]?-?\d|0|X)$/ };
const TOKEN = /^([^/\s]+)\/[whqest]\.{0,2}(\*3)?[~()]*$/;

/** A notes string -> { notes: the well-formed tokens, bad: whether anything was dropped }. */
export function cleanTokens(notes, notation) {
  if (typeof notes !== 'string') return { notes: '', bad: true };
  const all = notes.split(/\s+/).filter(t => t && t !== '|');
  const good = all.filter(t => PITCH[notation].test(TOKEN.exec(t)?.[1] ?? ''));
  return { notes: good.join(' '), bad: good.length !== all.length || !good.length };
}

const str = (v, max = 200) => typeof v === 'string' ? v.replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, max) : '';
const keyName = v => {
  const k = str(v, 3).replace('♭', 'b').replace('♯', '#');
  return Object.hasOwn(KEYS, k) ? k : null;
};
const timeName = v => /^([1-9]|1[0-6])\/(2|4|8|16)$/.test(str(v, 5)) ? str(v, 5) : null;

/** The model's page answer in a safe, regular shape; null if it holds no measures. */
export function parseAnswer(text, notation) {
  const data = parseJson(text);
  if (!data || !Array.isArray(data.measures)) return null;
  const measures = data.measures.slice(0, 2000).filter(m => m && typeof m === 'object').map(m => ({
    system: Number(m.system) || 0,
    section: str(m.section, 30) || null,
    key_change: keyName(m.key_change),
    ...cleanTokens(m.notes, notation),
    chords: (Array.isArray(m.chords) ? m.chords : [])
      .filter(c => Array.isArray(c) && Number.isFinite(Number(c[0])) && str(c[1], 20)).map(c => [Number(c[0]), str(c[1], 20)]),
    lyrics: (Array.isArray(m.lyrics) ? m.lyrics : []).slice(0, 8)
      .map(v => Array.isArray(v) ? v.slice(0, 64).map(x => str(x, 20)) : []),
  }));
  if (!measures.length) return null;
  const tempo = Number(data.tempo);
  return {
    title: str(data.title), subtitle: str(data.subtitle), credits: str(data.credits, 500),
    titleEn: str(data.title_en), lyricist: str(data.lyricist), composer: str(data.composer), translator: str(data.translator),
    copyright: str(data.copyright, 500),
    key: keyName(data.key), time: timeName(data.time), tempo: tempo >= 20 && tempo <= 400 ? Math.round(tempo) : null,
    measures,
  };
}

/* ---------- conversion and comparison ---------- */

/** AI measures -> Score measures, through the same rules as the program's reading. */
export function convertAnswer(answer, notation, score) {
  // key and time are read by the program too: its values are used, so that only the notes are compared
  const changes = measures => measures.map(m => ({ system: m.system, key_change: m.key_change, notes: m.notes }));
  const page = { notation, key: score.key, time: score.time, measures: changes(answer.measures) };
  return fromReader([page], { source: score.source }).measures.slice(0, answer.measures.length);
}

const signature = m => m.notes.map(n => ({ p: n.p ? midi(n.p) : null, slash: !!n.slash, beats: noteBeats(n), tuplet: n.tuplet ?? null, tie: !!n.tie }));
const sameBeats = (a, b) => Math.abs(a - b) < 1e-4;
const samePitch = (a, b, shift) => a.slash === b.slash && (a.p === null ? b.p === null : b.p !== null && b.p + shift === a.p);

/** Do two measures sound the same? `shift` (semitones) is added to the second one. */
export function sameMusic(a, b, shift = 0) {
  const x = signature(a), y = signature(b);
  return x.length === y.length && x.every((n, i) => sameBeats(n.beats, y[i].beats) && n.tuplet === y[i].tuplet && n.tie === y[i].tie && samePitch(n, y[i], shift));
}

/** 0 = identical, 1 = nothing in common. Pitch classes, so that an octave convention does not matter. */
function distance(a, b) {
  const x = signature(a), y = signature(b);
  if (!x.length || !y.length) return x.length === y.length ? 0 : 1;
  const sub = (p, q) => {
    const pitch = p.p === null || q.p === null ? p.p === q.p && p.slash === q.slash : (p.p - q.p) % 12 === 0;
    return (pitch ? 0 : .7) + (sameBeats(p.beats, q.beats) ? 0 : .3);
  };
  let row = y.map((_, j) => j + 1);
  row.unshift(0);
  for (let i = 1; i <= x.length; i++) {
    const next = [i];
    for (let j = 1; j <= y.length; j++) next[j] = Math.min(row[j - 1] + sub(x[i - 1], y[j - 1]), row[j] + 1, next[j - 1] + 1);
    row = next;
  }
  return row[y.length] / Math.max(x.length, y.length);
}

const GAP = .6;

/**
 * Match the two measure lists in order, allowing measures missing on either side.
 * -> [[programIndex|null, aiIndex|null]]
 */
export function alignMeasures(program, ai) {
  const n = program.length, m = ai.length;
  const lineStart = list => list.map((v, i) => i === 0 || !!v.newSystem);
  const ls = lineStart(program), la = lineStart(ai);
  const cost = (i, j) => distance(program[i], ai[j]) + (ls[i] === la[j] ? 0 : .05);
  const c = Array.from({ length: n + 1 }, () => new Float64Array(m + 1));
  for (let i = 0; i <= n; i++) for (let j = 0; j <= m; j++) {
    if (!i || !j) c[i][j] = (i + j) * GAP;
    else c[i][j] = Math.min(c[i - 1][j - 1] + cost(i - 1, j - 1), c[i - 1][j] + GAP, c[i][j - 1] + GAP);
  }
  const out = [];
  let i = n, j = m;
  while (i || j) {
    if (i && j && c[i][j] === c[i - 1][j - 1] + cost(i - 1, j - 1)) out.push([--i, --j]);
    else if (i && c[i][j] === c[i - 1][j] + GAP) out.push([--i, null]);
    else out.push([null, --j]);
  }
  return out.reverse();
}

/** Jianpu does not fix the octave of "1": if nearly everything differs by whole octaves, that is the reason. */
export function octaveShift(program, ai, pairs) {
  const counts = new Map();
  let total = 0;
  for (const [i, j] of pairs) {
    if (i === null || j === null) continue;
    const x = signature(program[i]), y = signature(ai[j]);
    if (x.length !== y.length) continue;
    x.forEach((n, k) => {
      if (n.p === null || y[k].p === null) return;
      total++;
      const d = n.p - y[k].p;
      if (d % 12 === 0) counts.set(d, (counts.get(d) ?? 0) + 1);
    });
  }
  const [shift, count] = [...counts].sort((a, b) => b[1] - a[1])[0] ?? [0, 0];
  return count > total * .6 ? shift : 0;
}

const shiftNotes = (notes, semitones) => semitones ? notes.map(n => mapPitches(n, p => ({ ...p, oct: p.oct + semitones / 12 }))) : notes;

/* ---------- filling what only the model reads ---------- */

/** Pair each of the model's sung notes with one of ours: by position, or by onset when the counts differ. */
function sungNotes(measure, aiMeasure) {
  const onsets = m => {
    let at = 0;
    return m.notes.map((n, i) => { const o = { i, at, sung: !!n.p || !!n.slash }; at += noteBeats(n); return o; }).filter(o => o.sung);
  };
  const ours = onsets(measure), theirs = onsets(aiMeasure);
  if (!ours.length) return [];
  return theirs.map((t, k) => ours.length === theirs.length ? ours[k].i
    : ours.reduce((best, o) => Math.abs(o.at - t.at) < Math.abs(best.at - t.at) ? o : best).i);
}

/** A copy of the score with chords, lyrics, section names and header texts from the answer, only where empty. */
export function fillFromAnswer(score, answer, aiMeasures, pairs) {
  const hasLyrics = score.measures.some(m => m.notes.some(n => n.lyrics?.some(Boolean)));
  const hasChords = score.measures.some(m => m.chords.length);
  const measures = score.measures.slice();
  for (const [i, j] of pairs) {
    if (i === null || j === null) continue;
    let measure = measures[i];
    const raw = answer.measures[j];
    if (!hasChords) {
      const length = expectedBeats(score, i), taken = new Set();
      const chords = raw.chords.map(([beat, text]) => ({ at: beat - 1, text }))
        .filter(c => c.at >= 0 && c.at < length && !taken.has(c.at) && taken.add(c.at))
        .sort((a, b) => a.at - b.at);
      if (chords.length) measure = { ...measure, chords };
    }
    if (!hasLyrics && raw.lyrics.some(v => v.some(Boolean))) {
      const where = sungNotes(measure, aiMeasures[j]);
      const notes = measure.notes.map(n => ({ ...n, lyrics: [] }));
      raw.lyrics.forEach((verse, v) => where.forEach((ni, k) => {
        const lyrics = notes[ni].lyrics;
        while (lyrics.length <= v) lyrics.push('');
        lyrics[v] += verse[k] ?? '';
      }));
      measure = { ...measure, notes };
    }
    const tag = !measure.section && raw.section && fromPrinted(raw.section);
    if (tag) measure = { ...measure, section: tag };
    measures[i] = measure;
  }
  const out = { ...score, measures };
  for (const field of ['title', 'subtitle', 'credits', 'titleEn', 'lyricist', 'composer', 'translator', 'copyright', 'tempo']) {
    if (!out[field] && answer[field]) out[field] = answer[field];
  }
  return splitCredits(out); // an answer in the old form names them in `credits` only
}

/* ---------- images ---------- */

const toImage = canvas => {
  const url = canvas.toDataURL('image/jpeg', .9);
  return { mimeType: 'image/jpeg', data: url.slice(url.indexOf(',') + 1) };
};

function newCanvas(width, height) {
  const canvas = document.createElement('canvas');
  canvas.width = width; canvas.height = height;
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, width, height);
  return { canvas, ctx };
}

/** A whole page, small enough to send. */
export function pageImage(page) {
  const source = page.canvas, scale = Math.min(1, 1700 / source.width);
  const { canvas, ctx } = newCanvas(Math.round(source.width * scale), Math.round(source.height * scale));
  ctx.drawImage(source, 0, 0, canvas.width, canvas.height);
  return toImage(canvas);
}

/** The area around a measure box, with margin, kept inside the page. */
export function cropRect(box, width, height) {
  const h = box.y1 - box.y0, mx = Math.round(Math.max(h * .2, (box.x1 - box.x0) * .08)), my = Math.round(h * .25);
  const x = Math.max(0, box.x0 - mx), y = Math.max(0, box.y0 - my);
  return { x, y, w: Math.max(1, Math.min(width, box.x1 + mx) - x), h: Math.max(1, Math.min(height, box.y1 + my) - y) };
}

/** One measure, enlarged, with its label in the top left corner. */
export function cropImage(page, box, label) {
  const source = page.canvas, r = cropRect(box, source.width, source.height);
  const scale = Math.max(1, Math.min(4, 900 / r.w, 500 / r.h)), band = 36;
  const { canvas, ctx } = newCanvas(Math.round(r.w * scale), Math.round(r.h * scale) + band);
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(source, r.x, r.y, r.w, r.h, 0, band, canvas.width, canvas.height - band);
  ctx.fillStyle = '#c00';
  ctx.font = 'bold 28px sans-serif';
  ctx.fillText(String(label), 6, 28);
  return toImage(canvas);
}

/* ---------- the check ---------- */

/**
 * Convert the second answers in the context of the whole first answer, so that keys and the octave of
 * "1" are decided the same way. -> { byProgram: Map(program index -> converted measure), measures, pairs }
 */
function secondReading(answer, notation, score, pairs, answers) {
  const measures = [], where = new Map(), pairs2 = [];
  for (const [i, j] of pairs) {
    const notes = answers.get(i);
    let k = null;
    if (j !== null) {
      k = measures.length;
      measures.push(notes === undefined ? answer.measures[j] : { ...answer.measures[j], notes });
    } else if (notes !== undefined) {
      k = measures.length;
      measures.push({ system: measures.at(-1)?.system ?? 0, key_change: null, notes });
    }
    if (i !== null && k !== null) pairs2.push([i, k]);
    if (i !== null && notes !== undefined) where.set(i, k);
  }
  const converted = convertAnswer({ measures }, notation, score);
  return {
    byProgram: new Map([...where].map(([i, k]) => [i, converted[k]])),
    measures: converted,
    pairs: pairs2,
  };
}

/** The only issues there are without a second reader. */
export const beatIssues = score => checkBeats(score).map(({ i, have, want }) =>
  ({ m: i, why: `拍數不符（${have} 拍，應為 ${want} 拍）`, program: score.measures[i].notes, ai: null }));

const failureText = e => e?.code === 'quota'
  ? 'AI 的免費額度暫時用完了。已保留程式辨識的結果，只標出拍數不符的小節。'
  : e?.code === 'timeout'
    ? 'AI 花的時間太久。已保留程式辨識的結果，請自行核對。'
    : 'AI 檢查沒有完成。已保留程式辨識的結果，請自行核對。';

/**
 * -> { score, issues:[{ m, why, program, ai }], message?, error? }
 * ask(images, prompt, { signal, timeout }) -> text; how many run at once is up to it.
 * Aborting `signal` rejects. `images` in the options ({ page, crop }) replaces the canvas work in tests.
 */
export async function runCheck(score, pages, ask, { onProgress, signal, images = {} } = {}) {
  const draw = { page: pageImage, crop: cropImage, ...images };
  const notation = score.source;
  if (!pages?.length || (notation !== 'jianpu' && notation !== 'staff')) return { score, issues: beatIssues(score) };
  const fallback = (message, error) => ({ score, issues: beatIssues(score), message, error });

  signal?.throwIfAborted();
  onProgress?.({ stage: 'ai-read', done: 0, total: 1 });
  let answer;
  try {
    answer = parseAnswer(await ask(pages.slice(0, MAX_PAGE_IMAGES).map(p => draw.page(p)), PAGE_PROMPT, { signal, timeout: PAGE_TIMEOUT }), notation);
  } catch (e) {
    signal?.throwIfAborted();
    return fallback(failureText(e), e?.code ?? 'bad');
  }
  if (!answer) return fallback('AI 的回覆無法解讀。已保留程式辨識的結果。', 'bad');
  onProgress?.({ stage: 'ai-read', done: 1, total: 1 });

  const ai = convertAnswer(answer, notation, score);
  const pairs = alignMeasures(score.measures, ai);
  const shift = notation === 'jianpu' ? octaveShift(score.measures, ai, pairs) : 0;
  const wrongBeats = new Map(checkBeats(score).map(b => [b.i, b]));
  const agrees = (i, other) => sameMusic(score.measures[i], other, shift);

  const doubts = [], extras = [];
  let previous = -1;
  for (const [i, j] of pairs) {
    if (i === null) { extras.push({ after: previous, j }); continue; }
    previous = i;
    if (j !== null && !answer.measures[j].bad && agrees(i, ai[j]) && !wrongBeats.has(i)) continue;
    doubts.push({ i, j });
  }

  // second question: only the doubtful measures, enlarged, a few per request
  const askable = doubts.filter(d => score.measures[d.i].src && pages[score.measures[d.i].src.page]).slice(0, BATCH * MAX_CROP_REQUESTS);
  const answers = new Map(); // program index -> the notes string of the second answer
  const batches = [];
  for (let start = 0; start < askable.length; start += BATCH) batches.push(askable.slice(start, start + BATCH));
  const failures = [];
  let done = 0;
  const progress = () => onProgress?.({ stage: 'ai-recheck', done, total: askable.length });
  if (batches.length) progress();
  // all at once; the answers that do arrive count, whatever happens to the others
  await Promise.all(batches.map(async batch => {
    try {
      const crops = batch.map((d, k) => ({ label: k + 1, key: keyAt(score, d.i), time: timeAt(score, d.i) }));
      const pictures = batch.map((d, k) => {
        const src = score.measures[d.i].src;
        return draw.crop(pages[src.page], src, k + 1);
      });
      const reply = parseJson(await ask(pictures, cropPrompt(notation, crops), { signal, timeout: CROP_TIMEOUT }));
      for (const item of Array.isArray(reply?.measures) ? reply.measures : []) {
        const d = batch[Number(item?.n) - 1];
        if (!d) continue;
        const { notes, bad } = cleanTokens(item.notes, notation);
        if (!bad) answers.set(d.i, notes);
      }
    } catch (e) {
      signal?.throwIfAborted();
      failures.push(e);
    }
    done += batch.length;
    progress();
  }));
  signal?.throwIfAborted();
  const failure = failures.find(e => e?.code === 'quota') ?? failures[0];
  const message = failure && failureText(failure), error = failure && (failure.code ?? 'bad');
  const { byProgram: second, measures: ai2, pairs: pairs2 } = secondReading(answer, notation, score, pairs, answers);
  const shift2 = notation === 'jianpu' ? octaveShift(score.measures, ai2, pairs2) : 0;

  const issues = [];
  for (const { i, j } of doubts) {
    const again = second.get(i);
    if (again && sameMusic(score.measures[i], again, shift2)) continue;
    const first = j === null || !ai[j].notes.length ? null : shiftNotes(ai[j].notes, shift);
    const beats = wrongBeats.get(i);
    const differs = again || j === null || answer.measures[j].bad || !agrees(i, ai[j]);
    const why = [
      beats && `拍數不符（${beats.have} 拍，應為 ${beats.want} 拍）`,
      differs && (j === null && !again ? 'AI 沒有讀到這一小節' : '和 AI 讀到的不同'),
    ].filter(Boolean).join('；');
    issues.push({ m: i, why, program: score.measures[i].notes, ai: again ? shiftNotes(again.notes, shift2) : first });
  }
  for (const { after, j } of extras) {
    if (!ai[j].notes.length) continue;
    issues.push({ m: Math.max(0, after), why: after < 0 ? 'AI 在開頭多讀到一小節' : 'AI 在這一小節後面多讀到一小節', program: [], ai: shiftNotes(ai[j].notes, shift) });
  }
  if (answer.key && answer.key !== score.key) {
    issues.push({ m: 0, why: `調號不同：程式讀到 ${score.key}，AI 讀到 ${answer.key}`, program: score.measures[0].notes, ai: null });
  }
  if (answer.time && answer.time !== score.time) {
    issues.push({ m: 0, why: `拍號不同：程式讀到 ${score.time}，AI 讀到 ${answer.time}`, program: score.measures[0].notes, ai: null });
  }
  issues.sort((a, b) => a.m - b.m);
  onProgress?.({ stage: 'done', done: 1, total: 1 });
  return { score: fillFromAnswer(score, answer, ai, pairs), issues, ...(message && { message, error }) };
}
