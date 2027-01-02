import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { blankScore, setMeasure, setNote, newNote, transposeScore, keyAt } from '../../src/core/score.js';
import { KEY_CHOICES, keyAlter, midi, transposeChord } from '../../src/core/pitch.js';
import * as L from '../../src/ui/logic.js';

const note = (step, oct, more) => newNote({ p: { step, oct, alter: 0 }, d: 'q', ...more });
const tune = () => setMeasure(blankScore({ title: 'Test', key: 'C', measures: 3 }), 0, { notes: ['C', 'D', 'E', 'F'].map(s => note(s, 4)) });

test('weeks are Sundays and the next free one is offered', () => {
  assert.equal(L.sundayFor('2026-12-30'), '2027-01-03');
  assert.equal(L.sundayFor('2027-01-03'), '2027-01-03');
  assert.equal(L.freeSunday(['2027-01-03'], '2026-12-30'), '2027-01-10');
  assert.equal(L.currentWeek(['2026-12-20', '2027-01-10', '2027-01-03'], '2026-12-30'), '2027-01-03');
  assert.equal(L.currentWeek(['2026-12-20'], '2026-12-30'), '2026-12-20');
  assert.equal(L.currentWeek([], '2026-12-30'), null);
});

test('library filters and sorting', () => {
  const songs = [{ title: 'Alpha', chars: 5, key: 'C', tempo: 70, time: '4/4', source: 'staff' }, { title: 'Bet', chars: 3, key: 'D', tempo: 130, time: '6/8', source: 'jianpu' }];
  assert.deepEqual(L.filterSongs(songs, { q: 'alp' }).map(s => s.title), ['Alpha']);
  assert.deepEqual(L.filterSongs(songs, { len: '3', tempo: 'f' }).map(s => s.title), ['Bet']);
  assert.deepEqual(L.filterSongs(songs, { key: 'C', meter: '6/8' }), []);
  assert.deepEqual(L.sortSongs(songs, 'tempo', -1).map(s => s.title), ['Bet', 'Alpha']);
});

test('keys step by semitone and lists reorder without mutation', () => {
  assert.equal(L.keyStep('B', 1), 'C');
  assert.equal(L.keyStep('C', -1), 'B');
  assert.equal(L.keyStep('F#', 1), 'G');
  const list = ['a', 'b', 'c'];
  assert.deepEqual(L.moveItem(list, 0, 2), ['b', 'c', 'a']);
  assert.equal(L.moveItem(list, 0, 3), list);
  assert.deepEqual(list, ['a', 'b', 'c']);
});

test('pitches typed in the week key go back to the master key', () => {
  const score = tune(), view = transposeScore(score, 'A');
  const map = L.pitchMapper(score, view);
  score.measures[0].notes.forEach((n, i) => {
    assert.deepEqual(map.to(n.p), view.measures[0].notes[i].p);
    assert.equal(midi(map.back(view.measures[0].notes[i].p)), midi(n.p));
  });
  assert.equal(L.inWeek(score, { key: 'A' }).key, 'A');
  assert.equal(L.inWeek(score, { key: 'C' }), score);
});

test('inWeek applies the week key and keeps the song tempo', () => {
  const withTempo = { ...tune(), tempo: 112 };
  const moved = L.inWeek(withTempo, { key: 'A', tempo: 90 });
  assert.equal(moved.key, 'A');
  assert.equal(moved.tempo, 112);

  const sameKey = L.inWeek(withTempo, { key: 'C', tempo: 90 });
  assert.equal(sameKey, withTempo);
  assert.equal(sameKey.tempo, 112);

  const withoutTempo = tune();
  const movedNoTempo = L.inWeek(withoutTempo, { key: 'A', tempo: 90 });
  assert.equal(movedNoTempo.key, 'A');
  assert.equal(movedNoTempo.tempo, null);
  assert.equal(L.inWeek(withoutTempo, { key: 'C', tempo: 90 }), withoutTempo);
});

test('editing in a week key and transposing review after a key change', () => {
  let score = setMeasure(blankScore({ title: 'Mod', key: 'G', measures: 3 }), 0, {
    notes: [note('G', 4), note('B', 4)],
    chords: [{ at: 0, text: 'G' }],
  });
  score = setMeasure(score, 1, {
    key: 'Ab',
    notes: [newNote({ p: { step: 'A', alter: -1, oct: 4 }, d: 'q' }), newNote({ p: { step: 'C', alter: 0, oct: 5 }, d: 'q' })],
    chords: [{ at: 0, text: 'Fm' }],
  });
  score = setMeasure(score, 2, {
    notes: [newNote({ p: { step: 'E', alter: -1, oct: 5 }, d: 'q' })],
  });

  const view = L.inWeek(score, { key: 'Db' });
  assert.equal(keyAt(view, 1), 'D');
  const map = L.pitchMapper(score, view);
  assert.deepEqual(map.to(score.measures[1].notes[0].p, 1), { step: 'D', alter: 0, oct: 4 });
  assert.deepEqual(map.back({ step: 'D', alter: 0, oct: 4 }, 1), { step: 'A', alter: -1, oct: 4 });

  // Edit a note in measure 2 (after the key change) using the week key (D major): F#4 -> C5 in Ab
  const editedPitch = L.stepPitch(view.measures[1].notes[0].p, 2, keyAt(view, 1)); // F#4 in D
  assert.deepEqual(editedPitch, { step: 'F', alter: 1, oct: 4 });
  const stored = setNote(score, 2, 0, { p: map.back(editedPitch, 2) });
  assert.deepEqual(stored.measures[2].notes[0].p, { step: 'C', alter: 0, oct: 5 });
  assert.deepEqual(L.inWeek(stored, { key: 'Db' }).measures[2].notes[0].p, editedPitch);

  // Chord typed in the week key after the key change maps back using keyAt on both sides
  const chordBack = transposeChord('Bm7', keyAt(view, 1), keyAt(score, 1));
  assert.equal(chordBack, 'Fm7');
  assert.equal(L.inWeek(setMeasure(score, 1, { chords: [{ at: 0, text: chordBack }] }), { key: 'Db' }).measures[1].chords[0].text, 'Bm7');

  // Review diffs on a measure after the key change move in that measure's key
  const reviewed = L.attachReview(score, [{
    m: 1, why: '和 AI 讀到的不同',
    program: [score.measures[1].notes[0]],
    ai: [newNote({ p: { step: 'B', alter: -1, oct: 4 }, d: 'q' })],
  }]);
  const movedReview = L.transposeReview(reviewed, transposeScore(reviewed, 'Db'));
  assert.deepEqual(movedReview.review[0].program[0].p, { step: 'D', alter: 0, oct: 4 });
  assert.deepEqual(movedReview.review[0].ai[0].p, { step: 'E', alter: 0, oct: 4 });

  // First pitched note occurring after the key change still maps both sections accurately
  const restFirst = setMeasure(score, 0, { notes: [newNote({ d: 'w' })] });
  const restView = L.inWeek(restFirst, { key: 'Db' });
  const restMap = L.pitchMapper(restFirst, restView);
  assert.deepEqual(restMap.back({ step: 'D', alter: -1, oct: 4 }, 0), { step: 'G', alter: 0, oct: 4 });
  assert.deepEqual(restMap.back({ step: 'D', alter: 0, oct: 4 }, 1), { step: 'A', alter: -1, oct: 4 });

  // Round-trip pitchMapper across all 7 key changes and 12 target keys
  const tonic = key => ({ step: key[0], alter: keyAlter(key, key[0]), oct: 4 });
  for (const [k1, k2] of [['G', 'Ab'], ['C', 'E'], ['B', 'Db'], ['F', 'G'], ['G', 'A'], ['G', 'Bb'], ['G', 'Gb']]) {
    let s = setMeasure(blankScore({ key: k1, measures: 2 }), 0, { notes: [newNote({ p: tonic(k1) })] });
    s = setMeasure(s, 1, { key: k2, notes: [newNote({ p: tonic(k2) })] });
    for (const to of KEY_CHOICES) {
      const v = L.inWeek(s, { key: to });
      const pm = L.pitchMapper(s, v);
      for (const m of [0, 1]) {
        assert.deepEqual(pm.to(s.measures[m].notes[0].p, m), v.measures[m].notes[0].p, `to ${k1}->${k2} ${to} m${m}`);
        assert.deepEqual(pm.back(v.measures[m].notes[0].p, m), s.measures[m].notes[0].p, `back ${k1}->${k2} ${to} m${m}`);
      }
    }
  }
});

test('stepping and typing pitches follow the key signature', () => {
  assert.deepEqual(L.stepPitch({ step: 'E', oct: 4, alter: 0 }, 1, 'G'), { step: 'F', oct: 4, alter: 1 });
  assert.deepEqual(L.stepPitch({ step: 'C', oct: 5, alter: 0 }, -1, 'C'), { step: 'B', oct: 4, alter: 0 });
  assert.equal(L.nearestPitch('C', { step: 'B', oct: 4 }, 'C').oct, 5);
});

test('review items: differences, beats and warnings can each be settled', () => {
  let score = setMeasure(tune(), 1, { notes: [note('G', 4)], warnings: ['chord unclear'] });
  score = setMeasure(score, 2, { notes: [note('A', 4), note('A', 4)] });
  score = setMeasure(score, 1, { notes: [note('G', 4), note('G', 4)] });
  score = L.attachReview(score, [
    { m: 0, why: '和 AI 讀到的不同', program: score.measures[0].notes, ai: [note('C', 4), note('D', 4), note('G', 4), note('F', 4)] },
    { m: 1, why: '拍數不符（2 拍，應為 4 拍）', program: [], ai: null },
  ]);
  assert.equal(score.review.length, 1);
  const items = L.reviewItems(score);
  assert.deepEqual(items.map(i => [i.kind, i.m]), [['diff', 0], ['beats', 1], ['warn', 1], ['beats', 2]]);
  assert.deepEqual(L.diffLabels(items[0].program, items[0].ai), { program: 'E4 四分', ai: 'G4 四分' });
  const adopted = L.adoptAI(setNote(score, 0, 2, { lyrics: ['la'] }), items[0]);
  assert.equal(adopted.measures[0].notes[2].p.step, 'G');
  assert.deepEqual(adopted.measures[0].notes[2].lyrics, ['la']);
  let rest = adopted;
  for (const item of L.reviewItems(rest)) rest = L.dismissItem(rest, item);
  assert.deepEqual(L.reviewItems(rest), []);
});

test('a measure only the AI saw is inserted after its neighbour', () => {
  const score = L.attachReview(tune(), [{ m: 0, why: 'AI 在這一小節後面多讀到一小節', program: [], ai: [note('B', 4, { d: 'w' })] }]);
  const out = L.adoptAI(score, L.reviewItems(score)[0]);
  assert.equal(out.measures.length, 4);
  assert.equal(out.measures[1].notes[0].p.step, 'B');
});

test('file names are safe', () => {
  assert.equal(L.safeName('a/b:c?'), 'a b c');
  assert.equal(L.safeName(''), '樂譜');
});

test('whereLabel: the week with the number of the song, or the master', () => {
  assert.equal(L.whereLabel('2027-01-03', 0), '1 月 3 日歌單，第 1 首');
  assert.equal(L.whereLabel(undefined, -1), '總庫原版');
});

test('withLineBreaks: breaks at the given lines only, other measures untouched', () => {
  const score = { title: 't', measures: [{ id: 'a', newSystem: false }, { id: 'b', newSystem: true }, { id: 'c', newSystem: false }] };
  const out = L.withLineBreaks(score, [[0, 1], [2]]);
  assert.deepEqual(out.measures.map(m => m.newSystem), [true, false, true]);
  assert.equal(score.measures[1].newSystem, true);
  assert.equal(out.title, 't');
});

test('layoutSignature: the same for another pitch, not for another value or syllable', () => {
  const s = tune();
  const patch = fields => L.layoutSignature(setNote(s, 0, 0, fields));
  assert.equal(patch({ p: { step: 'G', oct: 5, alter: 0 } }), L.layoutSignature(s));
  assert.notEqual(patch({ p: null }), L.layoutSignature(s));
  assert.notEqual(patch({ d: 'e' }), L.layoutSignature(s));
  assert.notEqual(patch({ lyrics: ['Hal'] }), L.layoutSignature(s));
});

test('layoutSignature: a sign before a note takes width, a move within the key does not', () => {
  const s = tune();
  const sharp = setNote(s, 0, 0, { p: { step: 'C', oct: 4, alter: 1 } });
  assert.notEqual(L.layoutSignature(sharp), L.layoutSignature(s));
  const d = transposeScore(s, 'D');
  const moved = setNote(d, 0, 0, { p: { step: 'F', oct: 4, alter: 1 } });
  assert.equal(L.layoutSignature(moved), L.layoutSignature(d));
  assert.notEqual(L.layoutSignature(setNote(d, 0, 0, { p: { step: 'F', oct: 4, alter: 0 } })), L.layoutSignature(d));
});

test('history entries keep their number, a new one follows the last', () => {
  assert.equal(L.entryNumber(undefined, -1), 0);
  assert.equal(L.entryNumber(undefined, 2), 3);
  assert.equal(L.entryNumber(0, 4), 0);
});

const entry = (songId, more) => ({ songId, title: songId, key: 'C', order: ['V1'], ...more });
const past = [
  { date: '2026-12-27', items: [entry('a', { key: 'F', order: ['V1', 'C'] })] },
  { date: '2026-12-13', items: [entry('a', { key: 'G' }), entry('b', { key: '', order: undefined })] },
  { date: '2027-01-03', items: [entry('a'), entry('c')] },
];

test('the last use is the latest week before the date, with a copy of its 歌序', () => {
  const use = L.lastUse(past, 'a', '2027-01-03');
  assert.deepEqual(use, { date: '2026-12-27', key: 'F', order: ['V1', 'C'] });
  assert.notEqual(use.order, past[0].items[0].order);
  assert.equal(L.lastUse(past, 'a', '2026-12-27').date, '2026-12-13');
  assert.equal(L.lastUse(past, 'c', '2027-01-03'), null);
  assert.deepEqual(L.lastUse(past, 'b', '2027-01-03'), { date: '2026-12-13', key: '', order: [] });
});

test('沿用上次 takes over only what differs and is there', () => {
  const last = { date: '2026-12-27', key: 'F', order: ['V1', 'C'] };
  assert.deepEqual(L.reuse(entry('a'), last), { key: 'F', order: ['V1', 'C'] });
  assert.deepEqual(L.reuse(entry('a', { key: 'F' }), last), { order: ['V1', 'C'] });
  assert.deepEqual(L.reuse(entry('a', { order: ['V1', 'C'] }), last), { key: 'F' });
  assert.equal(L.reuse(entry('a', { key: 'F', order: ['V1', 'C'] }), last), null);
  assert.equal(L.reuse(entry('a'), { date: '2026-12-27', key: '', order: [] }), null);
  assert.equal(L.reuse(entry('a'), null), null);
});

test('a short date has a year only when it is about a year back', () => {
  assert.equal(L.shortDate('2027-01-03', '2027-02-07'), '1/3');
  assert.equal(L.shortDate('2026-12-27', '2027-01-03'), '12/27');
  assert.equal(L.shortDate('2026-01-04', '2027-01-03'), '2026/1/4');
});

test('the picker sorts by name, or never used first and then the longest ago', () => {
  const songs = ['a', 'b', 'c', 'd'].map(id => ({ id, title: id }));
  assert.deepEqual(L.pickerSongs(songs, past, '2027-01-03').map(x => [x.song.id, x.last]), [['a', '2026-12-27'], ['b', '2026-12-13'], ['c', null], ['d', null]]);
  assert.deepEqual(L.pickerSongs([...songs].reverse(), past, '2027-01-03', 'stale').map(x => x.song.id), ['c', 'd', 'b', 'a']);
});

test('a week as text for a chat', () => {
  const week = { date: '2027-01-03', items: [
    { songId: 'a', title: '舊名', key: 'C', order: ['V', 'C', 'V', 'V', 'C', 'C'] },
    { songId: 'b', title: '晨光', key: 'D', order: ['I', 'V', 'C', 'V', 'C', 'C', 'Tag'] },
  ] };
  assert.equal(
    L.weekText(week, [{ id: 'a', title: '星光小路' }]),
    '1 月 3 日主日\n\n1. 星光小路\u3000{C}\u3000V C V V C C\n2. 晨光\u3000{D}\u3000I V C V C C Tag',
  );
  // Missing key or 歌序 omits that part and its separator, and an empty week has no trailing line break
  const sparse = { date: '2027-01-03', items: [
    { songId: 'gone', title: '刪掉的歌', key: 'D', order: [] },
    { songId: 'c', title: '無調', key: '', order: ['V1', 'C'] },
    { songId: 'd', title: '純歌名', key: '', order: [] },
  ] };
  assert.equal(
    L.weekText(sparse, []),
    '1 月 3 日主日\n\n1. 刪掉的歌\u3000{D}\n2. 無調\u3000V1 C\n3. 純歌名',
  );
  assert.equal(L.weekText({ date: '2027-01-03', items: [] }, []), '1 月 3 日主日');
});

test('a reading with no note in it holds no music', () => {
  const score = measures => ({ measures });
  assert.equal(L.hasMusic(score([{ notes: [] }])), false);
  assert.equal(L.hasMusic(score([{ notes: [{ p: null }] }])), false);
  assert.equal(L.hasMusic(score([{ notes: [] }, { notes: [{ p: { step: 'C', alter: 0, oct: 4 } }] }])), true);
  assert.equal(L.hasMusic(score([{ notes: [{ p: null, slash: true }] }])), true);
});

test('triplet reader warnings map to Traditional Chinese', () => {
  assert.equal(L.warningText('triplet here is uncertain, check it'), '三連音請確認');
  assert.equal(L.warningText('this measure may contain a triplet, check it'), '這小節可能有三連音，請確認');
});

test('noteText and diffLabels distinguish triplets, double dots, ties and slurs, and never show both missing when notes exist', () => {
  assert.equal(L.noteText(note('E', 4)), 'E4 四分');
  assert.equal(L.noteText(note('E', 4, { dots: 1 })), 'E4 附點四分');
  assert.equal(L.noteText(note('E', 4, { dots: 2 })), 'E4 雙附點四分');
  assert.equal(L.noteText(note('E', 4, { d: 'e', tuplet: 3 })), 'E4 八分三連音');
  assert.equal(L.noteText(note('E', 4, { tie: true })), 'E4 四分（連到下一音）');
  assert.equal(L.noteText(note('E', 4, { slurStart: true })), 'E4 四分（圓滑線起）');
  assert.equal(L.noteText(note('F', 4, { slurEnd: true })), 'F4 四分（圓滑線止）');

  // Readings that differ only in tuplet, double dot, tie or slur are told apart
  for (const [a, b] of [
    [[note('C', 4, { d: 'e', tuplet: 3 })], [note('C', 4, { d: 'e' })]],
    [[note('C', 4, { dots: 2 })], [note('C', 4, { dots: 1 })]],
    [[note('C', 4, { tie: true }), note('C', 4)], [note('C', 4), note('C', 4)]],
    [[note('C', 4, { slurStart: true }), note('D', 4, { slurEnd: true })], [note('C', 4), note('D', 4)]],
  ]) {
    const d = L.diffLabels(a, b);
    assert.notEqual(d.program, d.ai);
    assert.notEqual(d.program, '（沒有這個音）');
    assert.notEqual(d.ai, '（沒有這個音）');
  }

  // Identical non-empty readings never produce both （沒有這個音）
  const same = [note('C', 4), note('D', 4)];
  const d = L.diffLabels(same, same);
  assert.ok(!(d.program === '（沒有這個音）' && d.ai === '（沒有這個音）'));
  assert.equal(d.program, 'C4 四分、D4 四分');
  assert.equal(d.ai, 'C4 四分、D4 四分');
});

test('every reader and OCR warning maps to a specific Chinese message', () => {
  const GENERIC = '這一小節讀得不確定，請對照原圖';
  assert.equal(L.warningText('chord: lower notes ignored, check that the kept note is the top one'), '這裡有兩個以上的音疊在一起，請確認留下的是主旋律');
  assert.equal(L.warningText('a curve here is in no tie or slur, check it'), '連結線或圓滑線請確認');
  assert.equal(L.warningText('slur over several notes could not be read'), '連結線或圓滑線請確認');
  assert.equal(L.warningText('a triplet may be marked here'), '這裡可能是三連音，請確認');
  assert.equal(L.warningText('second voice ignored'), '這裡有第二聲部，只讀了上面的旋律');
  assert.equal(L.warningText('low digit confidence'), '有數字看不清楚，請對照原圖');

  // Extract warning strings directly from src/reader/*.js and src/ocr/*.js
  const found = new Set();
  const clean = raw => raw.replace(/\$\{[^}]+\}/g, 'X');
  for (const dir of ['src/reader', 'src/ocr']) {
    for (const file of readdirSync(dir).filter(f => f.endsWith('.js'))) {
      const src = readFileSync(join(dir, file), 'utf8');
      const consts = new Map();
      for (const m of src.matchAll(/\bconst\s+([A-Za-z_]\w*)\s*=\s*(['"`])((?:\\.|(?!\2)[^\\])+)\2/g)) {
        consts.set(m[1], clean(m[3]));
      }
      const add = val => { if (val && val.length > 2) found.add(val); };
      // Direct string literals in warnings.push/unshift, warnings: [...], complain(..., '...'), warn(..., '...'), doubts.push({ ..., text: '...' })
      for (const re of [
        /(?:warnings|chordWarnings)\.(?:push|unshift)\(\s*(['"`])((?:\\.|(?!\1)[^\\])+)\1/g,
        /warnings:\s*\[\s*(['"`])((?:\\.|(?!\1)[^\\])+)\1/g,
        /\b(?:complain|warn)\([^,]+,\s*(['"`])((?:\\.|(?!\1)[^\\])+)\1/g,
        /\btext:\s*(['"`])((?:\\.|(?!\1)[^\\])+)\1/g,
      ]) {
        for (const m of src.matchAll(re)) add(clean(m[2]));
      }
      // Indirect constants passed to warnings.push(ident), complain(..., ident), doubts.push({ ..., text: ident })
      for (const re of [
        /(?:warnings|chordWarnings)\.(?:push|unshift)\(\s*([A-Za-z_]\w*)\s*\)/g,
        /\bcomplain\([^,]+,\s*([A-Za-z_]\w*)\s*\)/g,
        /\bdoubts\.push\(\{[^}]*\btext:\s*([A-Za-z_]\w*)\s*\}/g,
      ]) {
        for (const m of src.matchAll(re)) if (consts.has(m[1])) add(consts.get(m[1]));
      }
      // Ternary strings in warn(..., cond ? `...` : `...`)
      for (const m of src.matchAll(/\bwarn\([^,]+,\s*[^?]+\?\s*`([^`]+)`\s*:\s*`([^`]+)`/g)) {
        add(clean(m[1]));
        add(clean(m[2]));
      }
    }
  }
  assert.ok(found.size >= 15, `expected to extract >= 15 warning strings, got ${found.size}`);
  for (const w of found) {
    assert.notEqual(L.warningText(w), GENERIC, `warning fell back to generic text: ${JSON.stringify(w)}`);
  }
});

test('adoptAI carries lyrics by sung notes (skipping rests and tie continuations) and keeps tuplet', () => {
  const rest = (d = 'q') => newNote({ p: null, d });
  let score = blankScore({ key: 'C', measures: 2 });
  // Measure 0 ends tied on C4
  score = setMeasure(score, 0, { notes: [note('C', 4, { d: 'h' }), note('C', 4, { d: 'h', tie: true, lyrics: ['主'] })] });
  // Measure 1: tie continuation C4, rest, D4 ('恩'), D4 (tie continuation), E4 ('典')
  score = setMeasure(score, 1, {
    notes: [
      note('C', 4, { d: 'q' }),
      rest('q'),
      note('D', 4, { d: 'e', tie: true, lyrics: ['恩', '光'] }),
      note('D', 4, { d: 'e' }),
      note('E', 4, { d: 'q', lyrics: ['典', '照'] }),
    ],
  });
  // AI reads: tie continuation C4, D4 (quarter, no rest, no tie), triplet E4-F4-G4
  const aiNotes = [
    note('C', 4, { d: 'q' }),
    note('D', 4, { d: 'q' }),
    note('E', 4, { d: 'e', tuplet: 3 }),
    note('F', 4, { d: 'e', tuplet: 3 }),
    note('G', 4, { d: 'e', tuplet: 3 }),
  ];
  score = L.attachReview(score, [{ m: 1, why: '和 AI 讀到的不同', program: score.measures[1].notes, ai: aiNotes }]);
  const adopted = L.adoptAI(score, L.reviewItems(score)[0]);
  const out = adopted.measures[1].notes;
  // Note 0 is tie continuation from m0 -> no lyrics; Note 1 (first sung) gets ['恩','光']; Note 2 (second sung) gets ['典','照']
  assert.deepEqual(out.map(n => n.lyrics), [[], ['恩', '光'], ['典', '照'], [], []]);
  assert.deepEqual(out.map(n => n.tuplet), [null, null, 3, 3, 3]);
});

test('the time signature warning names the time that was assumed', () => {
  assert.equal(L.warningText('time signature not read, assuming 3/4'), '沒有讀到拍號，暫以 3/4 計算，請確認');
  assert.equal(L.warningText('time signature not read, assuming 4/4'), '沒有讀到拍號，暫以 4/4 計算，請確認');
});

test('adoptAI never drops syllables when program and AI disagree on a tie', () => {
  const adopt = (prevNotes, oldNotes, aiNotes) => {
    let score = blankScore({ key: 'C', measures: 2 });
    score = setMeasure(score, 0, { notes: prevNotes });
    score = setMeasure(score, 1, { notes: oldNotes });
    score = L.attachReview(score, [{ m: 1, why: '和 AI 讀到的不同', program: oldNotes, ai: aiNotes }]);
    return L.adoptAI(score, L.reviewItems(score)[0]).measures[1].notes.map(n => n.lyrics);
  };

  // Failing case 1a: program has no tie (2 sung notes), AI ties them (1 sung note) -> surplus joined onto last sung note
  assert.deepEqual(
    adopt([note('G', 4, { d: 'w' })], [note('C', 4, { lyrics: ['主'] }), note('C', 4, { lyrics: ['啊'] })], [note('C', 4, { tie: true }), note('C', 4)]),
    [['主啊'], []],
  );

  // Failing case 1b: empty sung entry is dropped before joining when AI has fewer sung notes
  assert.deepEqual(
    adopt([note('G', 4, { d: 'w' })], [note('C', 4), note('D', 4, { lyrics: ['主'] }), note('E', 4, { lyrics: ['啊'] })], [note('C', 4, { tie: true }), note('C', 4), note('D', 4)]),
    [['主'], [], ['啊']],
  );

  // Failing case 2: program has a tie continuation carrying a syllable; AI drops or keeps the tie
  const tiedWithLyric = [note('C', 4, { tie: true, lyrics: ['主'] }), note('C', 4, { lyrics: ['恩'] }), note('D', 4, { lyrics: ['典'] })];
  assert.deepEqual(
    adopt([note('G', 4, { d: 'w' })], tiedWithLyric, [note('C', 4), note('C', 4), note('D', 4)]),
    [['主'], ['恩'], ['典']],
  );
  assert.deepEqual(
    adopt([note('G', 4, { d: 'w' })], tiedWithLyric, [note('C', 4, { tie: true }), note('C', 4), note('D', 4)]),
    [['主'], [], ['恩典']],
  );

  // Cross-barline tie continuation with a lyric in old
  const tiedPrev = [note('C', 4, { d: 'w', tie: true })];
  const crossOld = [note('C', 4, { lyrics: ['續'] }), note('D', 4, { lyrics: ['主'] })];
  assert.deepEqual(adopt(tiedPrev, crossOld, [note('D', 4), note('E', 4)]), [['續'], ['主']]);
  assert.deepEqual(adopt(tiedPrev, crossOld, [note('C', 4), note('D', 4)]), [[], ['續主']]);

  // Fewer syllables than AI sung notes leaves the rest empty
  assert.deepEqual(
    adopt([note('G', 4, { d: 'w' })], [note('C', 4, { lyrics: ['主'] })], [note('C', 4), note('D', 4), note('E', 4)]),
    [['主'], [], []],
  );
});

test('adoptAI moves all verses together when dropping empties or joining surplus', () => {
  const adopt = (oldNotes, aiNotes) => {
    let score = setMeasure(blankScore({ key: 'C', measures: 1 }), 0, { notes: oldNotes });
    score = L.attachReview(score, [{ m: 0, why: '和 AI 讀到的不同', program: oldNotes, ai: aiNotes }]);
    return L.adoptAI(score, L.reviewItems(score)[0]).measures[0].notes.map(n => n.lyrics);
  };

  // Empty entry dropped first, then remaining 3 entries across 2 verses join surplus onto the 2nd sung note
  const old = [
    note('C', 4),
    note('D', 4, { lyrics: ['主', '歌'] }),
    note('E', 4, { lyrics: ['', '頌'] }),
    note('F', 4, { lyrics: ['恩', '讚'] }),
  ];
  assert.deepEqual(
    adopt(old, [note('C', 4, { tie: true }), note('C', 4), note('D', 4)]),
    [['主', '歌'], [], ['恩', '頌讚']],
  );

  // Tie continuation with two verses stays aligned when AI removes the tie
  assert.deepEqual(
    adopt(
      [note('C', 4, { tie: true, lyrics: ['主', '光'] }), note('C', 4, { lyrics: ['恩', '照'] }), note('D', 4, { lyrics: ['典', '耀'] })],
      [note('C', 4), note('C', 4), note('D', 4), note('E', 4)],
    ),
    [['主', '光'], ['恩', '照'], ['典', '耀'], []],
  );
});

test('adoptAI never loses a syllable across random ties and verses (fixed seed)', () => {
  let state = 0x5eed1234;
  const rand = () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const pick = list => list[Math.floor(rand() * list.length)];
  const steps = ['C', 'D', 'E'];
  const mkNote = (withLyrics, trial, idx) => {
    const kind = rand();
    const n = kind < 0.18 ? newNote({ p: null, d: 'q' })
      : kind < 0.28 ? newNote({ p: null, d: 'q', slash: true })
        : note(pick(steps), 4, { tie: rand() < 0.45 });
    if (withLyrics && rand() < 0.7) {
      const verses = 1 + Math.floor(rand() * 3);
      const ls = Array.from({ length: verses }, (_, v) => rand() < 0.65 ? `t${trial}n${idx}v${v}|` : '');
      while (ls.length && !ls.at(-1)) ls.pop();
      n.lyrics = ls;
    }
    return n;
  };
  const sungOf = (list, prev) => {
    const set = new Set();
    let tiedMidi = prev?.p && prev.tie ? midi(prev.p) : null;
    list.forEach((n, i) => {
      const pitch = n.p ? midi(n.p) : null;
      const continued = pitch !== null && pitch === tiedMidi;
      tiedMidi = pitch !== null && n.tie ? pitch : null;
      if (pitch !== null && !continued) set.add(i);
    });
    return set;
  };

  let withSung = 0, withoutSung = 0;
  for (let trial = 0; trial < 300; trial++) {
    const prev = rand() < 0.25 ? newNote({ p: null, d: 'w' }) : note(pick(steps), 4, { d: 'w', tie: rand() < 0.5 });
    const oldNotes = Array.from({ length: 1 + Math.floor(rand() * 7) }, (_, i) => mkNote(true, trial, i));
    const aiNotes = Array.from({ length: 1 + Math.floor(rand() * 7) }, (_, i) => mkNote(false, trial, i));
    let score = blankScore({ key: 'C', measures: 2 });
    score = setMeasure(score, 0, { notes: [prev] });
    score = setMeasure(score, 1, { notes: oldNotes });
    score = L.attachReview(score, [{ m: 1, why: '和 AI 讀到的不同', program: oldNotes, ai: aiNotes }]);

    const out = L.adoptAI(score, L.reviewItems(score)[0]).measures[1].notes;
    const aiSung = sungOf(aiNotes, prev);
    if (aiSung.size) {
      withSung++;
      const maxVerses = Math.max(0, ...oldNotes.map(n => n.lyrics.length), ...out.map(n => n.lyrics.length));
      for (let v = 0; v < maxVerses; v++) {
        assert.equal(
          out.map(n => n.lyrics[v] ?? '').join(''),
          oldNotes.map(n => n.lyrics[v] ?? '').join(''),
          `trial ${trial} verse ${v}`,
        );
      }
      out.forEach((n, i) => {
        if (!aiSung.has(i)) assert.deepEqual(n.lyrics, [], `trial ${trial} unsung note ${i}`);
      });
    } else {
      withoutSung++;
      assert.deepEqual(out.map(n => n.lyrics), aiNotes.map(() => []));
    }
  }
  assert.ok(withSung > 200 && withoutSung > 0);
});

test('barLabel counts as the numbers on the score do', () => {
  const s = blankScore({ measures: 3 });
  assert.deepEqual([0, 1, 2].map(m => L.barLabel(s, m)), ['第 1 小節', '第 2 小節', '第 3 小節']);
  const pickup = setMeasure(s, 0, { notes: [newNote({ p: { step: 'G', alter: 0, oct: 4 } })] });
  assert.deepEqual([0, 1, 2].map(m => L.barLabel(pickup, m)), ['弱起小節', '第 1 小節', '第 2 小節']);
});

test('sectionChoices: full names, one verse whatever its number, and a mark of another kind is kept', () => {
  const checked = tag => L.sectionChoices(tag).filter(c => c.checked).map(c => c.name);
  assert.deepEqual(L.sectionChoices(null).map(c => c.name), ['Intro', 'Verse', 'Pre-Chorus', 'Chorus', 'Chorus 1', 'Chorus 2', 'Bridge', 'Interlude', 'Tag', 'Outro']);
  assert.deepEqual([null, 'V', 'V2', 'C', 'C2', 'B2'].map(checked), [[], ['Verse'], ['Verse'], ['Chorus'], ['Chorus 2'], ['Bridge 2']]);
});
