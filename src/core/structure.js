// Which bars begin the verse, the chorus and so on, worked out from the music and the words. Pure.
// Only what several signs agree on is named: a missing name is quickly added, a wrong one misleads.
import { KEYS, midi } from './pitch.js';
import { kindOf } from './sections.js';
import { noteBeats, measureBeats, expectedBeats, keyAt } from './score.js';

const SLOTS = 4; // steps a beat, for comparing bars
const PHRASE = 4, LEAST = 4; // bars of a phrase, and of the shortest section

const mean = list => list.length ? list.reduce((a, b) => a + b, 0) / list.length : 0;
// 祢 and 你, 祂 and 他 are written for one another
const bare = text => text.replace(/[祢袮妳]/g, '你').replace(/[祂她]/g, '他').replace(/[\s\p{P}\p{S}]/gu, '').toLowerCase();

/** Every bar as sounds: [{ at, beats, p: semitones over the tonic, words }], tied notes as one. */
function barsOf(score) {
  let held = null, key = null, tonic = 60;
  return score.measures.map((m, i) => {
    const now = keyAt(score, i);
    if (now !== key) {
      const pc = (KEYS[now] * 7 % 12 + 12) % 12;
      tonic += (pc - tonic % 12 + 18) % 12 - 6;
      key = now;
    }
    const want = expectedBeats(score, i), have = measureBeats(m), sounds = [], slots = new Array(Math.round(want * SLOTS)).fill(null);
    // a pickup is counted from the end of its bar
    let at = i === 0 && have < want ? want - have : 0;
    const verses = new Set();
    for (const n of m.notes) {
      const beats = noteBeats(n), p = n.p ? midi(n.p) - tonic : n.slash ? 0 : null;
      if (held && held.p === p && p !== null) held.beats += beats;
      else if (p !== null) sounds.push(held = { at, beats, p, words: n.lyrics.map(bare) });
      if (p !== null) for (let s = Math.round(at * SLOTS); s < Math.round((at + beats) * SLOTS) && s < slots.length; s++) slots[s] = p;
      n.lyrics.forEach((text, v) => { if (bare(text)) verses.add(v); });
      if (!n.tie) held = null;
      else held ??= sounds.at(-1) ?? null;
      at += beats;
    }
    return { i, m, want, sounds, slots, verses: verses.size, text: sounds.map(s => s.words[0] ?? '').join(''), slash: m.notes.some(n => n.slash) };
  });
}

/** 0..1: how alike two bars are in pitch and in rhythm. */
function alike(a, b) {
  if (!a || !b || a.slots.length !== b.slots.length || !a.sounds.length !== !b.sounds.length) return 0;
  let pitch = 0;
  a.slots.forEach((p, s) => { const q = b.slots[s]; pitch += p === q ? 1 : p !== null && q !== null && Math.abs(p - q) <= 2 ? .4 : 0; });
  // a note held through the bar, or a bar's rest, says little by itself
  if (!a.sounds.length) return pitch / a.slots.length;
  const x = a.sounds.map(s => s.at.toFixed(2)), y = new Set(b.sounds.map(s => s.at.toFixed(2)));
  const both = x.filter(t => y.has(t)).length;
  return .5 * pitch / a.slots.length + .5 * both / (x.length + y.size - both);
}

/** The places a section can begin: [{ b, gap, sign }], b the bar of the first full beat of a phrase. */
function phraseStarts(bars) {
  const { length } = bars, signAt = new Set();
  bars.forEach(({ m }, i) => {
    if (i && (m.start || m.key || bars[i - 1].m.end || bars[i - 1].m.ending && !m.ending)) signAt.add(i);
  });
  const out = new Map();
  let end = -Infinity, before = 0, clock = 0; // end: where the last sound stopped; before: how long it was
  for (const bar of bars) {
    bar.sounds.forEach((s, k) => {
      const silence = clock + s.at - end, gap = Math.max(0, silence) + Math.max(0, before - 1);
      const left = bar.want - s.at, next = bar.i + 1;
      const pickup = s.at > 0 && next < length && (left <= bar.want / 2 || signAt.has(next) && !signAt.has(bar.i));
      const b = pickup ? next : bar.i;
      // only the first phrase start of a bar, or its pickup, can begin a section; after a long note the bar
      // itself does, and that note is the close of what came before
      if (gap >= .5 && (pickup || k === 0) && (out.get(b)?.gap ?? -1) <= gap) {
        out.set(b, { b, gap: Math.min(gap, 8), sign: signAt.has(b) || pickup && signAt.has(bar.i) && !out.has(bar.i), from: pickup ? { bar: bar.i, at: s.at } : { bar: bar.i, at: 0 } });
      }
      end = clock + s.at + s.beats;
      before = s.beats;
    });
    clock += bar.want;
  }
  return [...out.values()].sort((a, b) => a.b - b.b);
}

/** The longest run of characters two texts share. */
function common(a, b) {
  let best = 0, row = new Array(b.length + 1).fill(0);
  for (let i = 1; i <= a.length; i++) {
    const next = [0];
    for (let j = 1; j <= b.length; j++) { next[j] = a[i - 1] === b[j - 1] ? row[j - 1] + 1 : 0; best = Math.max(best, next[j]); }
    row = next;
  }
  return best;
}

/** Where the music is played twice: [{ from, to }], `to` the last bar of the second ending. */
function repeatsOf(bars) {
  const out = [];
  let from = 0;
  bars.forEach(({ m, i }) => {
    if (m.start) from = i;
    if (m.end !== 'repeat') return;
    let to = i;
    while (bars[to + 1]?.m.ending && bars[to + 1].m.ending !== 1) to++;
    out.push({ from, to });
    from = i + 1;
  });
  return out;
}

const SURE = 4, CLEAR = 1; // what a chorus has to reach, and the lead it needs over the other part

/**
 * score -> [{ m, tag }], in order; [] where the music does not say. Marks that are there already are not looked at;
 * those in `printed` are taken as true: a chorus among them is the chorus, a pre-chorus comes before it, a bridge after.
 * The verse begins with the words. A chorus needs several signs that agree: the words going from several lines to
 * one, a sign in the print, new music after the verse has come back, music that itself comes back, a higher
 * melody, the words of the title, an even number of phrases. `trace` is told what was weighed.
 */
export function guessSections(score, printed = [], trace) {
  const bars = barsOf(score), { length } = bars;
  const sung = bars.map(b => b.verses > 0);
  const first = sung.indexOf(true), last = sung.lastIndexOf(true);
  // without words nothing tells an introduction from a verse
  if (sung.filter(Boolean).length < LEAST * 2) return [];
  const starts = phraseStarts(bars), startAt = new Map(starts.map(s => [s.b, s])), repeats = repeatsOf(bars);

  const leadOf = b => {
    const from = startAt.get(b)?.from;
    return from && from.bar < b ? bars[from.bar].sounds.filter(s => s.at >= from.at).map(s => s.words[0] ?? '').join('') : '';
  };
  const wordsOf = (a, b) => bars.slice(a, b).map(x => x.text).join('');
  /** The words of bars a..b-1, from the pickup into a to the pickup into b. */
  const textOf = (a, b) => {
    const own = leadOf(a) + wordsOf(a, b), next = b < length ? leadOf(b) : '';
    return next && own.endsWith(next) ? own.slice(0, -next.length) : own;
  };
  /** Does the music of bar a come back at b? Its opening has to. */
  const returns = (a, b) => {
    const one = alike(bars[a], bars[b]), two = (one + alike(bars[a + 1], bars[b + 1])) / 2;
    return two >= .8 || one >= .9 && bars[a].sounds.length >= 3;
  };
  const pitch = (a, b) => mean(bars.slice(a, b).flatMap(x => x.sounds.flatMap(s => Array(Math.max(1, Math.round(s.beats * 2))).fill(s.p))));
  const lines = (a, b) => mean(bars.slice(a, b).filter(x => x.verses).map(x => x.verses));
  const title = bare(score.title ?? '');
  const named = text => title.length >= 2 && common(title, text) >= Math.min(title.length, 4);

  const words = bars[first].sounds.find(s => s.words.some(Boolean));
  const late = words.at >= bars[first].want / 2 || words.at > 0 && bars[first + 1]?.m.start;
  const verse = late && first + 1 < length ? first + 1 : first;
  const out = [], mark = (m, tag) => out.push({ m, tag });
  const played = (a, b) => bars.slice(a, b).filter(x => x.sounds.length).length;
  const opening = bars[0].sounds[0]?.at > 0 && measureBeats(bars[0].m) < bars[0].want ? 1 : 0;
  if (first - opening >= 2 && played(opening, first) >= 2) mark(opening, 'I');
  // where the verse's melody comes back it is still the verse
  const again = starts.filter(s => s.b >= verse + PHRASE && returns(verse, s.b)).map(s => s.b);
  const inside = b => repeats.some(r => r.from < b && b <= r.to);
  const candidates = [];
  for (const s of starts) {
    const c = s.b, size = c - verse, why = {};
    if (size < 6 || last - c < LEAST - 1 || !sung[c] && !sung[c + 1] || again.includes(c) || inside(c)) continue;
    const back = again.filter(r => r < c);
    if (s.sign) why.sign = 2;
    if (lines(verse, c) >= 1.7 && lines(c, c + 6) <= 1.25) why.lines = 3;
    if (back.length && c >= back.at(-1) + 3) why.fresh = 1;
    if (starts.some(r => r.b >= c + LEAST && r.b <= c + 12 && returns(c, r.b))) why.own = 1.5;
    const lift = pitch(c, Math.min(c + 8, last + 1)) - pitch(verse, c);
    why.lift = lift >= 3 ? 1.5 : lift >= 1.5 ? 1 : lift < -1.5 ? -1 : 0;
    if (named(textOf(c, last + 1)) && !named(textOf(verse, c))) why.title = 1;
    if (named((leadOf(c) + wordsOf(c, c + 2)).slice(0, title.length + 4))) why.opens = 1;
    why.gap = s.gap >= 4 ? 1 : s.gap >= 1.5 ? .5 : s.gap < 1 ? -.5 : 0;
    why.size = size % 8 === 0 ? 1 : size % 4 === 0 ? .5 : 0;
    if (bars[c].m.newSystem || s.from.bar < c && bars[s.from.bar].m.newSystem) why.system = .25;
    // the verse is not over yet
    if (again.some(r => r > c && r < c + 12)) why.verse = -3;
    candidates.push({ ...s, why, score: Object.values(why).reduce((a, b) => a + b, 0) });
  }

  // of the places close together only the best
  const places = candidates.filter(c => c.score >= SURE && !candidates.some(o => o !== c && Math.abs(o.b - c.b) <= LEAST && (o.score > c.score || o.score === c.score && o.b < c.b)));
  /** Above 0: of two parts x..y-1 and y.., the first is the chorus and not what leads to it. */
  const chorusIsFirst = (x, y) => {
    const a = textOf(x, y), b = textOf(y, length), lead = leadOf(x), sounds = bars.slice(x, y).flatMap(v => v.sounds);
    // the pickup into y belongs to y
    const into = startAt.get(y)?.from, closing = into?.bar < y ? sounds.filter(s => !bars[into.bar].sounds.some(o => o === s && s.at >= into.at)) : sounds;
    const own = (p, q) => repeats.some(r => r.from >= p - 1 && r.from < p + 3 && r.to < q);
    let e = ((closing.at(-1)?.p ?? 1) % 12 === 0 ? 1.5 : -1.5) + (own(x, y) ? 2 : 0) - (own(y, length) ? 2 : 0);
    if (bars.slice(x, y).some(v => v.m.end === 'final' || v.m.marks.includes('Fine'))) e += 3;
    if (lead && b.endsWith(lead)) e += 3; // the way back to it is printed at the end
    if (common(a.slice(0, 12), b) >= 6) e += 3;
    if (named(a) !== named(b)) e += named(a) ? 1 : -1.5;
    return e;
  };
  trace?.({ candidates, places, verse, again, starts, chorusIsFirst });
  // what is printed is known: where the chorus is, or what it stands after and before
  const told = kind => { const s = printed.find(s => kindOf(s.tag) === kind); return s ? startAt.get(s.m + 1)?.from.bar === s.m ? s.m + 1 : s.m : null; };
  const known = told('C'), lead = told('PC'), end = told('B');
  const open = places.filter(p => (lead === null || p.b >= lead + LEAST) && (end === null || p.b <= end - LEAST));
  // the first good place. Without a printed sign a better one after it counts more: with a sign, or by a clear
  // lead; when it is only a little better, either could be the chorus
  let chosen = open[0] ?? null;
  const near = chosen && !chosen.sign ? open.filter(p => p.b <= chosen.b + 10) : [];
  const better = near.find(p => p.sign && p.score > chosen.score) ?? near.reduce((a, p) => p.score > (a ?? chosen).score ? p : a, null);
  if (better) chosen = better.sign || better.score >= chosen.score + 1.5 ? better : null;
  let chorus = known ?? chosen?.b ?? null;
  if (known !== null && known < verse + LEAST) return out; // it opens the song: what follows is anyone's guess
  const fine = known === null && chorus !== null && bars[chorus - 1].m.end === 'final';
  // the piece ends before this part, which then leads back to the beginning
  if (fine && named(textOf(verse, chorus))) { mark(verse, 'C'); mark(chorus, 'V'); return out; }
  mark(verse, 'V');
  if (chorus === null || fine) return out;
  const verseOver = b => repeats.some(r => r.from <= verse && r.to >= b - 3 && r.to < b + 1);
  const second = known === null && lead === null && open.find(p => p.sign && p.b >= chorus + 6);
  const before = known !== null && places.find(p => p.b <= known - LEAST && verseOver(p.b));
  if (before && chorusIsFirst(before.b, known) <= -CLEAR) mark(before.b, 'PC');
  if (second) {
    const e = chorusIsFirst(chorus, second.b);
    if (Math.abs(e) < CLEAR) return out;
    if (e < 0) {
      // what stands between a verse that is over (played twice) and the chorus
      if (verseOver(chorus)) mark(chorus, 'PC');
      chorus = second.b;
    }
  }
  mark(chorus, 'C');

  // ---------- after the chorus ----------
  const SAME = 6; // characters in a row that are no accident
  const refrain = textOf(chorus, length).slice(0, 12), later = starts.filter(s => s.sign && s.b >= chorus + 7 && sung[s.b] && !inside(s.b) && !bars[s.b].m.ending && bars[s.b - 1].m.ending !== 1);
  let bridge = end !== null && end >= chorus + LEAST ? end : null;
  for (const { b } of later) {
    const text = textOf(b, length).slice(0, 16);
    if (common(text, refrain) >= SAME) {
      // the words that open the chorus: it is sung again
      if (b >= (bridge ?? chorus) + LEAST && (bridge !== null || bars[b].m.key || bars[b - 1].m.key)) { mark(b, 'C'); break; }
    } else if (bridge === null) {
      const known = common(text, textOf(verse, b)) >= SAME || returns(verse, b) || returns(chorus, b);
      if (!known && sung.slice(b).filter(Boolean).length >= LEAST && chorusIsFirst(chorus, b) >= CLEAR) mark(bridge = b, 'B');
    } else if (b >= bridge + LEAST && length - b >= LEAST && length - b <= 8 && common(text, textOf(chorus, bridge)) >= SAME) { mark(b, 'Tag'); break; }
  }
  // played only, at the end: back to the next verse when its words are still to be sung, else the close
  if (length - last - 1 >= LEAST && played(last + 1, length) >= LEAST) mark(last + 1, lines(verse, chorus) >= 1.7 && !repeats.length ? 'Int' : 'O');
  return out.sort((a, b) => a.m - b.m);
}

export const GUESSED = '段落是自動判斷的，請確認';
export const COMPLETED = '沒有印名稱的段落是自動判斷的，請確認';

/** The score with these section marks in place of those it has, and without the requests to check guessed ones. */
export function withSections(score, sections) {
  const tags = new Map(sections.map(s => [s.m, s.tag]));
  return {
    ...score, measures: score.measures.map((m, i) => {
      const section = tags.get(i) ?? null, asked = m.warnings?.some(w => w === GUESSED || w === COMPLETED);
      if ((m.section ?? null) === section && !asked) return m;
      return { ...m, section, ...(asked && { warnings: m.warnings.filter(w => w !== GUESSED && w !== COMPLETED) }) };
    }),
  };
}

/** The marks a score has: [{ m, tag }]. */
export const sectionsOf = score => score.measures.flatMap((m, i) => m.section ? [{ m: i, tag: m.section }] : []);

/**
 * What a guess adds to the marks a score has: [{ m, tag }], of kinds it has nowhere, away from every mark and
 * only where they make sense beside them. Without any marks the whole guess.
 */
export function missingSections(score) {
  const has = sectionsOf(score);
  if (!has.length) return guessSections(score);
  const kinds = new Set(has.map(s => kindOf(s.tag))), out = [];
  const all = () => [...has, ...out];
  const first = (...of) => Math.min(...all().filter(s => of.includes(kindOf(s.tag))).map(s => s.m)); // Infinity: none
  for (const s of guessSections(score, has)) {
    if (kinds.has(kindOf(s.tag)) || has.some(o => Math.abs(o.m - s.m) < LEAST)) continue;
    const fits = {
      I: () => has.every(o => o.m > s.m),
      V: () => s.m < first('C', 'PC', 'B', 'Tag', 'O'),
      PC: () => s.m < first('C', 'B') && !(s.m < first('V') && first('V') < Infinity),
      C: () => s.m < first('B', 'Tag', 'O') && !(s.m < first('V') && first('V') < Infinity) && !(s.m < first('PC') && first('PC') < Infinity),
      B: () => s.m > first('C'),
      Tag: () => s.m > first('C'),
      // played at the end, unless it is the end of something played, or something is printed after it
      Int: () => has.every(o => o.m < s.m) && !['I', 'Int', 'O'].includes(kindOf(has.at(-1).tag)),
      O: () => has.every(o => o.m < s.m) && !['I', 'Int', 'O'].includes(kindOf(has.at(-1).tag)),
    }[s.tag];
    if (fits()) out.push(s);
  }
  return out;
}

/** The score with these marks beside those it has; those stay as they are. */
export function addSections(score, sections) {
  const tags = new Map(sections.map(s => [s.m, s.tag]));
  return sections.length ? { ...score, measures: score.measures.map((m, i) => tags.has(i) && !m.section ? { ...m, section: tags.get(i) } : m) } : score;
}

/** After an import: the sections no name was read for, with one request to check them. */
export function fillSections(score) {
  const found = missingSections(score);
  if (!found.length) return score;
  const out = addSections(score, found), first = out.measures[found[0].m];
  first.warnings = [...first.warnings ?? [], sectionsOf(score).length ? COMPLETED : GUESSED]; // a copy made just now
  return out;
}
