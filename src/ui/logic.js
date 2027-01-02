// Pure helpers of the UI (no DOM), tested in test/ui.
import { KEY_CHOICES, STEPS, midi, keyAlter, interval, transposePitch } from '../core/pitch.js';
import { mapPitches, pitchesOf } from '../core/stack.js';
import { noteBeats, checkBeats, newNote, insertMeasure, setMeasure, transposeScore, newId, keyAt, barNumbers } from '../core/score.js';
import { MUSIC_TAGS, kindOf, nameOf } from '../core/sections.js';
import { sectionRanges } from '../view/playback.js';

/* ---------- dates and weeks ---------- */

const pad = n => String(n).padStart(2, '0');
export const isoDate = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const fromIso = s => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };

export function addDays(iso, n) {
  const d = fromIso(iso);
  d.setDate(d.getDate() + n);
  return isoDate(d);
}

/** The Sunday on or after a 'YYYY-MM-DD' date. */
export const sundayFor = iso => addDays(iso, (7 - fromIso(iso).getDay()) % 7);

export const dateLabel = iso => { const d = fromIso(iso); return `${d.getMonth() + 1} 月 ${d.getDate()} 日`; };

/** An earlier date short, seen from another one: with the year only when it is about a year back or more. */
export function shortDate(iso, from) {
  const d = fromIso(iso), text = `${d.getMonth() + 1}/${d.getDate()}`;
  return iso > addDays(from, -335) ? text : `${d.getFullYear()}/${text}`;
}

/** Where 編輯 is: the week the song was opened from with its number there, or the master. */
export const whereLabel = (date, index) => date ? `${dateLabel(date)}歌單，第 ${index + 1} 首` : '總庫原版';

/** The week to show first: this Sunday or the next one that exists, else the latest. */
export function currentWeek(dates, today) {
  const sorted = [...dates].sort();
  return sorted.find(d => d >= today) ?? sorted.at(-1) ?? null;
}

/** The first Sunday from today that has no week yet. */
export function freeSunday(dates, today) {
  let d = sundayFor(today);
  while (dates.includes(d)) d = addDays(d, 7);
  return d;
}

/* ---------- bars ---------- */

const barNames = new WeakMap(); // score -> its numbers
/** The bar as the numbers on the score count it: 「第 5 小節」, a pickup 「弱起小節」. */
export function barLabel(score, m) {
  if (!barNames.has(score)) barNames.set(score, barNumbers(score));
  const n = barNames.get(score)[m];
  return n === 0 ? '弱起小節' : `第 ${n} 小節`;
}

/** What the section menu of a bar offers: [{tag, name, checked}]; a verse is one choice, whatever its number. */
export function sectionChoices(current) {
  const same = tag => tag === current || kindOf(tag) === 'V' && kindOf(current) === 'V';
  const tags = !current || MUSIC_TAGS.some(same) ? MUSIC_TAGS : [current, ...MUSIC_TAGS];
  return tags.map(tag => ({ tag, name: nameOf(tag), checked: same(tag) }));
}

/* ---------- lists ---------- */

export const moveItem = (list, from, to) => {
  if (from === to || from < 0 || to < 0 || from >= list.length || to >= list.length) return list;
  const out = [...list];
  out.splice(to, 0, ...out.splice(from, 1));
  return out;
};

/** The 歌序 of a score when none was set. */
export const printedOrder = score => sectionRanges(score).map(r => r.tag).filter(Boolean);
export const orderOf = score => score.order ?? printedOrder(score);

export const KIND_NAMES = { jianpu: '簡譜', staff: '五線譜', musicxml: 'MusicXML', blank: '空白' };

export const tempoBand = t => !t ? '' : t <= 75 ? 's' : t <= 115 ? 'm' : 'f';

export function filterSongs(songs, { q = '', len = '', key = '', tempo = '', meter = '' } = {}) {
  const needle = q.trim().toLowerCase();
  return songs.filter(s => (!needle || s.title.toLowerCase().includes(needle))
    && (!len || (len === '3' ? s.chars <= 3 : len === '6' ? s.chars >= 6 : s.chars === Number(len)))
    && (!key || s.key === key) && (!meter || s.time === meter) && (!tempo || tempoBand(s.tempo) === tempo));
}

export function sortSongs(songs, by, dir = 1) {
  const value = s => by === 'source' ? KIND_NAMES[s.source] ?? '' : s[by];
  return [...songs].sort((a, b) => {
    const x = value(a), y = value(b);
    const d = typeof x === 'number' || typeof y === 'number' ? (x || 0) - (y || 0) : String(x ?? '').localeCompare(String(y ?? ''), 'zh-Hant');
    return d * dir;
  });
}

/* picking several songs: `picked` is a Set of ids, `shown` the ids on screen in their order */

/** Without the songs that are no longer there. */
export const keepPicked = (picked, songs) => new Set(songs.map(s => s.id).filter(id => picked.has(id)));

/** The shown ids from one to the other, both included; only `to` when the first is not on screen. */
export function pickRange(shown, from, to) {
  const a = shown.indexOf(from), b = shown.indexOf(to);
  return a < 0 || b < 0 ? [to] : shown.slice(Math.min(a, b), Math.max(a, b) + 1);
}

/** {count, hidden: picked but not on screen, all: nothing is left to pick} */
export function pickState(picked, shown) {
  const seen = shown.filter(id => picked.has(id)).length;
  return { count: picked.size, hidden: picked.size - seen, all: picked.size > 0 && seen === shown.length };
}

/** 全選 adds what is shown to what is picked already; 全部取消 drops everything, the hidden ones too. */
export const pickAll = (picked, shown) => pickState(picked, shown).all ? new Set() : new Set([...picked, ...shown]);

export function pickText({ count, hidden }) {
  return `已選 ${count} 首${hidden ? `，${hidden === count ? '都' : `其中 ${hidden} 首`}不在目前的搜尋結果` : ''}`;
}

/** How many of the songs are in a week from `today` on. */
export function plannedCount(weeks, ids, today) {
  const planned = new Set(weeks.filter(w => w.date >= today).flatMap(w => w.items.map(i => i.songId)));
  return ids.filter(id => planned.has(id)).length;
}

/** The latest week before `beforeDate` that lists the song: {date, key, order}, or null. What it lacks is '' or []. */
export function lastUse(weeks, songId, beforeDate) {
  let date = null, item = null;
  for (const week of weeks) {
    if (week.date >= beforeDate || (date && week.date < date)) continue;
    const found = week.items.find(i => i.songId === songId);
    if (found) [date, item] = [week.date, found];
  }
  return item && { date, key: item.key || '', order: Array.isArray(item.order) ? [...item.order] : [] };
}

/** What 沿用上次 would change in a week's item, {key?, order?}; null when there is nothing to take over. */
export function reuse(item, last) {
  if (!last) return null;
  const values = {};
  if (last.key && last.key !== item.key) values.key = last.key;
  if (last.order.length && JSON.stringify(last.order) !== JSON.stringify(item.order)) values.order = [...last.order];
  return Object.keys(values).length ? values : null;
}

/**
 * The songs to pick from for the week of `date`, each with the last week before it: [{song, last: date|null}].
 * `by` is 'title', or 'stale': never used first, then the longest ago.
 */
export function pickerSongs(songs, weeks, date, by = 'title') {
  return songs.map(song => ({ song, last: lastUse(weeks, song.id, date)?.date ?? null }))
    .sort((a, b) => (by === 'stale' ? (a.last ?? '').localeCompare(b.last ?? '') : 0) || a.song.title.localeCompare(b.song.title, 'zh-Hant'));
}

/** A week as plain text, to paste into a chat. */
export function weekText(week, songs) {
  const line = (item, i) => {
    const title = songs.find(s => s.id === item.songId)?.title || item.title || '未命名';
    return [`${i + 1}. ${title}`, item.key ? `{${item.key}}` : '', item.order?.join(' ')].filter(Boolean).join('\u3000');
  };
  const head = `${dateLabel(week.date)}主日`;
  return week.items.length ? `${head}\n\n${week.items.map(line).join('\n')}` : head;
}

export const safeName = text => (String(text ?? '').replace(/[\\/:*?"<>|\x00-\x1f]/g, ' ').trim().slice(0, 80) || '樂譜');

/* ---------- keys and pitches ---------- */

const SAME_KEY = { Cb: 'B', 'F#': 'Gb', 'C#': 'Db' };

export function keyStep(key, dir) {
  const i = KEY_CHOICES.indexOf(SAME_KEY[key] ?? key);
  return KEY_CHOICES[(i + dir + 12) % 12];
}

/** The score as played in a week: its key, the master untouched. */
export function inWeek(score, { key } = {}) {
  return key && key !== score.key ? transposeScore(score, key) : score;
}

/**
 * How pitches move between a score and its transposition: { to(p, m?), back(p, m?) }.
 * The semitone distance is read off the first pitched note of the two scores.
 */
export function pitchMapper(from, to) {
  let delta = interval(from.key, to.key).semis;
  if (delta > 6) delta -= 12;
  outer: for (let m = 0; m < from.measures.length; m++) {
    for (let n = 0; n < from.measures[m].notes.length; n++) {
      const a = from.measures[m].notes[n].p, b = to.measures[m]?.notes[n]?.p;
      if (a && b) { delta = midi(b) - midi(a); break outer; }
    }
  }
  const shift = (a, b, want) => Math.round((want - interval(a, b).semis) / 12);
  const move = (p, a, b, want) => !p || (a === b && !want) ? p : transposePitch(p, a, b, shift(a, b, want));
  return {
    to: (p, m = 0) => move(p, keyAt(from, m), keyAt(to, m), delta),
    back: (p, m = 0) => move(p, keyAt(to, m), keyAt(from, m), -delta),
  };
}

/** One staff step up or down, taking the key signature. */
export function stepPitch(p, dir, key) {
  const i = STEPS.indexOf(p.step) + dir;
  const step = STEPS[(i + 7) % 7];
  return { step, oct: p.oct + Math.floor(i / 7), alter: keyAlter(key, step) };
}

/** The pitch of a letter closest to a reference pitch. */
export function nearestPitch(step, ref, key) {
  const want = ref ? ref.oct * 7 + STEPS.indexOf(ref.step) : 4 * 7 + 6;
  const oct = Math.round((want - STEPS.indexOf(step)) / 7);
  return { step, oct, alter: keyAlter(key, step) };
}

export const onsetOf = (measure, n) => measure.notes.slice(0, n).reduce((s, note) => s + noteBeats(note), 0);

/** The note before or after a position, going over measure lines; null at the ends. */
export function neighbour(score, { m, n }, dir) {
  const count = i => score.measures[i].notes.length;
  if (n !== null && n + dir >= 0 && n + dir < count(m)) return { m, n: n + dir };
  if (n === null && dir > 0 && count(m)) return { m, n: 0 };
  const next = m + dir;
  if (next < 0 || next >= score.measures.length) return null;
  return { m: next, n: count(next) ? (dir > 0 ? 0 : count(next) - 1) : null };
}

/** The score with exactly these lines (arrays of measure indices) as its line breaks, for drawing on screen. */
export function withLineBreaks(score, lines) {
  const starts = new Set(lines.map(line => line[0]));
  return { ...score, measures: score.measures.map((m, i) => !!m.newSystem === starts.has(i) ? m : { ...m, newSystem: starts.has(i) }) };
}

/**
 * What the choice of lines on screen depends on. Of a pitch only the sign that is written before the note
 * counts, as it takes width: moving notes up and down in the key keeps the lines, and the engraver shrinks
 * a line that no longer fits.
 */
export function layoutSignature(score) {
  return JSON.stringify([score.key, score.time, score.measures.map((measure, m) => {
    const { id, src, notes, ...rest } = measure;
    const key = keyAt(score, m), written = new Map();
    return [rest, notes.map(({ id, p, lower, ...note }) => {
      if (!p) return [note, null];
      const signs = [p, ...(lower ?? [])].map(({ step, alter = 0, oct }) => {
        const at = step + oct, sign = alter === (written.get(at) ?? keyAlter(key, step)) ? '' : alter;
        written.set(at, alter);
        return sign;
      });
      // heads a step apart stand side by side
      const place = q => q.oct * 7 + STEPS.indexOf(q.step);
      const wide = (lower ?? []).some((q, i) => place(i ? lower[i - 1] : p) - place(q) < 2);
      return [note, ...signs, ...(wide ? ['wide'] : [])];
    })];
  })]);
}

/* ---------- history ---------- */

/** The number of a history entry: the one it carries, else the one after the entry it was added to. */
export const entryNumber = (stamp, last) => stamp ?? last + 1;

/* ---------- names ---------- */

export const VALUE_NAMES = { w: '全', h: '二分', q: '四分', e: '八分', s: '十六分', t: '三十二分' };
const SIGN = { '-2': '𝄫', '-1': '♭', 0: '', 1: '♯', 2: '𝄪' };

export const pitchName = p => `${p.step}${SIGN[p.alter || 0]}${p.oct}`;

export function noteText(note) {
  const pitch = note.slash ? '斜線' : note.p ? pitchesOf(note).map(pitchName).join('+') : '休止';
  const dots = note.dots >= 2 ? '雙附點' : note.dots ? '附點' : '';
  const tuplet = note.tuplet === 3 ? '三連音' : '';
  const marks = [note.tie && '連到下一音', note.slurStart && '圓滑線起', note.slurEnd && '圓滑線止'].filter(Boolean);
  return `${pitch} ${dots}${VALUE_NAMES[note.d]}${tuplet}${marks.length ? `（${marks.join('、')}）` : ''}`;
}

// the AI gives the melody only, so what is stacked under it is no difference
const melodyText = ({ lower, ...note }) => noteText(note);
const sameNote = (a, b) => !!a && !!b && melodyText(a) === melodyText(b);

/** Short labels for the two choices of a difference: only the notes that differ. */
export function diffLabels(program, ai) {
  let start = 0, end = 0;
  while (start < program.length && sameNote(program[start], ai[start])) start++;
  while (end < program.length - start && end < ai.length - start && sameNote(program.at(-1 - end), ai.at(-1 - end))) end++;
  const format = list => list.slice(0, 4).map(noteText).join('、') + (list.length > 4 ? '…' : '');
  const pCut = program.slice(start, program.length - end);
  const aCut = ai.slice(start, ai.length - end);
  if (!pCut.length && !aCut.length && program.length && ai.length) {
    return { program: format(program), ai: format(ai) };
  }
  const part = (cut, list) => cut.length ? format(cut) : list.length ? '（沒有這個音）' : '（沒有）';
  return { program: part(pCut, program), ai: part(aCut, ai) };
}

/* ---------- proofreading ---------- */

/** Store the findings of the AI check in the score, tied to measures by id. Plain beat problems are live. */
export function attachReview(score, issues) {
  const review = (issues ?? []).filter(i => i.ai || !/^拍數不符[^；]*$/.test(i.why)).map(i => ({
    id: newId(), mid: score.measures[i.m]?.id ?? score.measures[0]?.id, why: i.why, program: i.program ?? [], ai: i.ai ?? null,
  }));
  return { ...score, review };
}

const WARNINGS = [
  [/[\u4e00-\u9fff]/, null],
  [/staff .*not read/i, '這一頁有一行五線譜沒有讀到，請對照原圖'],
  [/no staff found/i, '這一頁沒有找到五線譜'],
  [/time signature not read(?:, assuming (\d+\/\d+))?/i, '沒有讀到拍號，暫以 $1 計算，請確認'],
  [/time signature/i, '拍號請確認'],
  [/key change.*not readable/i, '這裡有轉調，但調號看不清楚，請確認'],
  [/key signature.*differently/i, '這一行的調號讀起來和前面不同，請確認'],
  [/key/i, '調號請確認'],
  [/tie that only a lower note has/i, '有一條連結線只連到疊音裡下面的音，沒有保留，請確認'],
  [/a lower note here is uncertain/i, '這裡可能還有一個疊在下面的音，請確認'],
  [/chord:\s*lower notes ignored|chords of notes/i, '這裡有兩個以上的音疊在一起，請確認留下的是主旋律'],
  [/chord/i, '和弦請確認'],
  [/second voice ignored/i, '這裡有第二聲部，只讀了上面的旋律'],
  [/low digit confidence/i, '有數字看不清楚，請對照原圖'],
  [/beamed stem has no note head/i, '有符桿缺少符頭，可能漏讀了音符，請對照原圖'],
  [/unidentified sign before a note/i, '音符前面有看不清楚的記號（可能是升降記號），請確認'],
  [/empty measure/i, '這一小節沒有讀到音符，請對照原圖'],
  [/dot here was not understood/i, '這裡有個點看不出意思，請確認八度點或附點'],
  [/dash without a note/i, '這裡有延長線但前面沒有音符，請對照原圖'],
  [/ending number.*taken as 2/i, '房子編號看不清楚，暫時當作第 2 房，請確認'],
  [/ending number/i, '房子編號看不清楚，請確認'],
  [/curve to or from another place/i, '跨反覆或跳段的連結線沒有記錄，請確認'],
  [/curve|slur|tie/i, '連結線或圓滑線請確認'],
  [/lyric/i, '歌詞請確認'],
  [/may contain a triplet/i, '這小節可能有三連音，請確認'],
  [/a triplet may be marked here/i, '這裡可能是三連音，請確認'],
  [/triplet/i, '三連音請確認'],
  [/^beats /i, '拍數不符，請確認'],
];

/** Whether a reading holds anything at all: not so for a blank page or a picture that is no score. */
export const hasMusic = score => score.measures.some(m => m.notes.some(n => n.p || n.slash));

/** Reader warnings are written in English; say them briefly in Chinese. */
export function warningText(w) {
  const hit = WARNINGS.find(([re]) => re.test(w));
  return hit ? hit[1]?.replace('$1', () => hit[0].exec(w)[1] ?? '4/4') ?? w : '這一小節讀得不確定，請對照原圖';
}

/** Everything still to be looked at, in measure order: differences, wrong beats and reader warnings. */
export function reviewItems(score) {
  const at = new Map(score.measures.map((m, i) => [m.id, i]));
  const items = (score.review ?? []).filter(r => at.has(r.mid)).map(r => ({ ...r, kind: 'diff', m: at.get(r.mid) }));
  const covered = new Set(items.filter(i => i.why.includes('拍數不符')).map(i => i.mid));
  const fine = new Set(score.okBeats ?? []);
  for (const { i, have, want } of checkBeats(score)) {
    const mid = score.measures[i].id, mark = `${mid}:${have}`;
    if (!covered.has(mid) && !fine.has(mark)) items.push({ kind: 'beats', id: mark, mid, m: i, why: `拍數不符（${have} 拍，應為 ${want} 拍）` });
  }
  score.measures.forEach((measure, m) => {
    if (measure.warnings?.length) items.push({ kind: 'warn', id: `w:${measure.id}`, mid: measure.id, m, why: [...new Set(measure.warnings.map(warningText))].join('；') });
  });
  return items.sort((a, b) => a.m - b.m);
}

/** Mark an item as looked at without changing any note. */
export function dismissItem(score, item) {
  if (item.kind === 'beats') return { ...score, okBeats: [...(score.okBeats ?? []), item.id] };
  if (item.kind === 'warn') return setMeasure(score, item.m, { warnings: [] });
  return { ...score, review: score.review.filter(r => r.id !== item.id) };
}

/** What is stacked under the melody notes that stay when `next` replaces `old`: index in `next` -> lower pitches. */
function keptLower(old, next) {
  const out = new Map();
  if (!old.some(n => n.lower)) return out;
  // the longest run of equal melody notes, in order
  const same = (i, j) => !!old[i].p && !!next[j].p && midi(old[i].p) === midi(next[j].p);
  const best = Array.from({ length: old.length + 1 }, () => new Array(next.length + 1).fill(0));
  for (let i = old.length - 1; i >= 0; i--) for (let j = next.length - 1; j >= 0; j--) {
    best[i][j] = same(i, j) ? best[i + 1][j + 1] + 1 : Math.max(best[i + 1][j], best[i][j + 1]);
  }
  for (let i = 0, j = 0; i < old.length && j < next.length;) {
    if (same(i, j)) { if (old[i].lower) out.set(j, old[i].lower.map(p => ({ ...p }))); i++; j++; }
    else if (best[i + 1][j] >= best[i][j + 1]) i++;
    else j++;
  }
  return out;
}

/** Put the AI's notes in (lyrics stay with sung notes). An empty `program` means an extra measure. */
export function adoptAI(score, item) {
  if (!item.ai) return score;
  const extra = !item.program.length;
  let notes;
  if (extra) {
    notes = item.ai.map(n => newNote({ ...n, id: undefined, lyrics: n.lyrics ?? [] }));
  } else {
    const old = score.measures[item.m].notes;
    const prev = score.measures[item.m - 1]?.notes.at(-1);
    const sung = list => {
      const idx = [];
      let tiedMidi = prev?.p && prev.tie ? midi(prev.p) : null;
      list.forEach((n, i) => {
        const pitch = n.p ? midi(n.p) : null;
        const continued = pitch !== null && pitch === tiedMidi;
        tiedMidi = pitch !== null && n.tie ? pitch : null;
        if (pitch !== null && !continued) idx.push(i);
      });
      return idx;
    };
    const hasLyric = ls => ls.some(Boolean);
    const oldSung = new Set(sung(old));
    const entries = old.flatMap((n, i) => {
      const ls = n.lyrics ?? [];
      return oldSung.has(i) || hasLyric(ls) ? [[...ls]] : [];
    });
    const targets = sung(item.ai);
    while (entries.length > targets.length) {
      let drop = entries.length - 1;
      while (drop >= 0 && hasLyric(entries[drop])) drop--;
      if (drop < 0) break;
      entries.splice(drop, 1);
    }
    if (targets.length && entries.length > targets.length) {
      const tail = entries.splice(targets.length - 1);
      const verses = Math.max(0, ...tail.map(ls => ls.length));
      const joined = Array.from({ length: verses }, (_, v) => tail.map(ls => ls[v] || '').join(''));
      while (joined.length && !joined.at(-1)) joined.pop();
      entries.push(joined);
    }
    const target = new Map(targets.map((ni, k) => [ni, entries[k] ?? []]));
    const lower = keptLower(old, item.ai);
    notes = item.ai.map((n, i) => newNote({ ...n, id: undefined, lyrics: target.get(i) ?? [], ...(lower.has(i) && { lower: lower.get(i) }) }));
  }
  let out = score, m = item.m;
  if (extra) {
    if (!item.why.includes('開頭')) m += 1;
    out = insertMeasure(out, m);
    if (m === 0) {
      const { key, time, section } = out.measures[1];
      out = setMeasure(setMeasure(out, 0, { key, time, section }), 1, { key: null, time: null, section: null });
    }
  }
  return dismissItem(setMeasure(out, m, { notes }), item);
}

/** Move the notes remembered in the review along with a transposition of the score. */
export function transposeReview(before, after) {
  if (!before.review?.length) return after;
  const map = pitchMapper(before, after);
  const at = new Map(before.measures.map((m, i) => [m.id, i]));
  const move = (list, m) => list && list.map(n => mapPitches(n, p => map.to(p, m)));
  return {
    ...after,
    review: before.review.map(r => {
      const m = at.get(r.mid) ?? 0;
      return { ...r, program: move(r.program, m), ai: move(r.ai, m) };
    }),
  };
}

/** The song 編輯 had open last, {id, week}: stored as JSON, by older versions as the bare id. */
export function lastSong(stored) {
  if (!stored) return null;
  try {
    const v = JSON.parse(stored);
    if (typeof v?.id === 'string') return { id: v.id, week: typeof v.week === 'string' ? v.week : null };
  } catch { /* a bare id */ }
  return { id: stored, week: null };
}
