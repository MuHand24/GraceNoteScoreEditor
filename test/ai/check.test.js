import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fromReader } from '../../src/core/convert.js';
import { parseJson, parseAnswer, cleanTokens, alignMeasures, convertAnswer, sameMusic, cropRect, runCheck, BATCH, MAX_CROP_REQUESTS } from '../../src/ai/check.js';
import { PAGE_PROMPT, cropPrompt } from '../../src/ai/prompt.js';

// a made-up exercise, not a song
const TUNE = ['1/q 2/q 3/q 4/q', '5/h 3/h', '6/e 7/e 1\'/q 5/h', '4/q 3/q 2/q 1/q', '2/w'];
const read = (notes = TUNE, key = 'C') => fromReader([{
  notation: 'jianpu', key, time: '4/4',
  measures: notes.map((n, i) => ({ system: 1 + (i >> 1), notes: n, box: { x0: 10, y0: 10, x1: 110, y1: 60 } })),
}]);
const answer = (notes = TUNE, extra = {}, per = () => ({})) => '```json\n' + JSON.stringify({
  notation: 'jianpu', key: 'C', time: '4/4', ...extra,
  measures: notes.map((n, i) => ({ n: i + 1, system: 1 + (i >> 1), notes: n, ...per(i) })),
}) + '\n```';
const pages = [{ canvas: null }];
const images = { page: () => ({ mimeType: 'image/png', data: 'AAAA' }), crop: () => ({ mimeType: 'image/png', data: 'AAAA' }) };
const asker = (...replies) => {
  const calls = [];
  const ask = async (pictures, prompt) => {
    calls.push({ pictures, prompt });
    const r = replies[Math.min(calls.length - 1, replies.length - 1)];
    if (r instanceof Error) throw r;
    return r;
  };
  return { ask, calls };
};
const replace = (i, notes) => TUNE.map((n, k) => k === i ? notes : n);
const check = (score, ask) => runCheck(score, pages, ask, { images });

test('answers are parsed defensively', () => {
  assert.deepEqual(parseJson('Sure!\n```json\n{"a":[1,2,],}\n```'), { a: [1, 2] });
  for (const bad of ['', 'no', '{"a":', null]) assert.equal(parseJson(bad), null);
  assert.equal(parseAnswer('{"measures":"x"}', 'jianpu'), null);
  const a = parseAnswer('{"key":"H","tempo":"fast","measures":[null,{"notes":5,"chords":[[1],["x","C"],[2,"G"]],"lyrics":"la"}]}', 'jianpu');
  assert.deepEqual([a.key, a.tempo, a.measures.length, a.measures[0].bad, a.measures[0].chords, a.measures[0].lyrics], [null, null, 1, true, [[2, 'G']], []]);
  assert.deepEqual(cleanTokens('1/q | 9/q 2/x E4/q #4/e~', 'jianpu'), { notes: '1/q #4/e~', bad: true });
  assert.deepEqual(cleanTokens('Bb4/q 0/q X/h', 'staff'), { notes: 'Bb4/q 0/q X/h', bad: false });
});

test('alignment tolerates a missing or extra measure', () => {
  const score = read();
  const ai = list => convertAnswer(parseAnswer(answer(list), 'jianpu'), 'jianpu', score);
  const missing = alignMeasures(score.measures, ai(TUNE.filter((_, i) => i !== 2)));
  assert.deepEqual(missing.find(p => p[0] === 2), [2, null]);
  assert.deepEqual(missing.filter(p => p[0] !== 2).map(p => p[1]), [0, 1, 2, 3]);
  const extra = alignMeasures(score.measures, ai([...TUNE.slice(0, 2), '7/w', ...TUNE.slice(2)]));
  assert.deepEqual(extra.find(p => p[0] === null), [null, 2]);
});

test('the same sounding notes agree, whatever the spelling', () => {
  const a = read(['#1/w']).measures[0], b = read(['b2/w']).measures[0];
  assert.ok(sameMusic(a, b));
  assert.ok(!sameMusic(a, read(['1/w']).measures[0]));
  assert.ok(!sameMusic(read(['1/h~ 1/h']).measures[0], read(['1/h 1/h']).measures[0]));
});

test('agreement: one request, no issues, gaps filled', async () => {
  const { ask, calls } = asker(answer(TUNE, { title: 'Exercise', tempo: 70 },
    i => i ? {} : { section: 'Verse 1', chords: [[1, 'C'], [3, 'G7'], [9, 'F']], lyrics: [['a', 'b', 'c', 'd'], ['e', 'f', 'g', 'h']] }));
  const score = read();
  const out = await check(score, ask);
  assert.equal(calls.length, 1);
  assert.deepEqual(out.issues, []);
  assert.equal(out.score.title, 'Exercise');
  assert.equal(out.score.tempo, 70);
  const m = out.score.measures[0];
  assert.equal(m.section, 'V1');
  assert.deepEqual(m.chords, [{ at: 0, text: 'C' }, { at: 2, text: 'G7' }]);
  assert.deepEqual(m.notes[1].lyrics, ['b', 'f']);
  assert.equal(score.measures[0].chords.length, 0, 'input untouched');
});

test('existing content is never overwritten', async () => {
  const score = read();
  score.title = 'Mine';
  score.measures[0].chords = [{ at: 0, text: 'Am' }];
  const out = await check(score, asker(answer(TUNE, { title: 'Theirs' }, () => ({ chords: [[1, 'C']] }))).ask);
  assert.equal(out.score.title, 'Mine');
  assert.deepEqual(out.score.measures.map(m => m.chords.length), [1, 0, 0, 0, 0]);
});

test('second answer equal to the program settles the doubt', async () => {
  const { ask, calls } = asker(answer(replace(1, '5/h 2/h')), JSON.stringify({ measures: [{ n: 1, notes: TUNE[1] }] }));
  const out = await check(read(), ask);
  assert.equal(calls.length, 2);
  assert.equal(calls[1].pictures.length, 1);
  assert.deepEqual(out.issues, []);
});

test('a real difference is reported and the program notes are kept', async () => {
  const score = read();
  const { ask } = asker(answer(replace(1, '5/h 2/h')), JSON.stringify({ measures: [{ n: 1, notes: '5/h 2/h' }] }));
  const out = await check(score, ask);
  assert.equal(out.issues.length, 1);
  assert.equal(out.issues[0].m, 1);
  assert.deepEqual(out.issues[0].program, score.measures[1].notes);
  assert.equal(out.issues[0].ai[1].p.step, 'D');
  assert.deepEqual(out.score.measures[1].notes, score.measures[1].notes);
});

test('an octave dot is a difference, a whole-song octave convention is not', async () => {
  const low = replace(1, '5,/h 3/h');
  const out = await check(read(), asker(answer(low), JSON.stringify({ measures: [{ n: 1, notes: low[1] }] })).ask);
  assert.deepEqual(out.issues.map(i => i.m), [1]);
  const all = TUNE.map(m => m.replace(/(\d)('?)\//g, "$1$2,/"));
  const { ask, calls } = asker(answer(all));
  assert.deepEqual((await check(read(), ask)).issues, []);
  assert.equal(calls.length, 1);
});

test('wrong beats are asked again, and settled or reported by the second answer', async () => {
  const bad = replace(1, '5/h 3/q');
  const same = asker(answer(bad), JSON.stringify({ measures: [{ n: 1, notes: '5/h 3/q' }] }));
  assert.deepEqual((await check(read(bad), same.ask)).issues, []);
  assert.equal(same.calls.length, 2);
  const { ask } = asker(answer(bad), JSON.stringify({ measures: [{ n: 1, notes: '5/h 3/h' }] }));
  const out = await check(read(bad), ask);
  assert.equal(out.issues.length, 1);
  assert.match(out.issues[0].why, /拍數/);
});

test('extra and unreadable measures', async () => {
  const more = [...TUNE.slice(0, 2), '7/w', ...TUNE.slice(2)];
  const out = await check(read(), asker(answer(more)).ask);
  assert.deepEqual(out.issues.map(i => [i.m, i.program.length, i.ai.length]), [[1, 0, 1]]);
  const junk = await check(read(), asker(answer(replace(0, 'do re mi')), 'nonsense').ask);
  assert.deepEqual(junk.issues.map(i => [i.m, i.ai]), [[0, null]]);
});

test('a different key is one issue, not one per measure', async () => {
  const { ask, calls } = asker(answer(TUNE, { key: 'D' }));
  const out = await check(read(), ask);
  assert.equal(calls.length, 1);
  assert.equal(out.issues.length, 1);
  assert.match(out.issues[0].why, /調號/);
});

test('crop requests are batched and capped', async () => {
  const notes = Array(50).fill('1/w');
  const { ask, calls } = asker(answer(Array(50).fill('2/w')), '{}');
  const out = await check(read(notes), ask);
  assert.equal(calls.length, 1 + MAX_CROP_REQUESTS);
  assert.ok(calls.slice(1).every(c => c.pictures.length === BATCH));
  assert.equal(out.issues.length, 50);
});

test('failure and quota leave a usable score with beat issues only', async () => {
  const score = read(replace(1, '5/h 3/q'));
  const quota = Object.assign(new Error('x'), { code: 'quota' });
  for (const [reply, error] of [[quota, 'quota'], [new Error('down'), 'bad'], ['not json', 'bad']]) {
    const out = await check(score, asker(reply).ask);
    assert.equal(out.score, score);
    assert.equal(out.error, error);
    assert.ok(out.message);
    assert.deepEqual(out.issues.map(i => [i.m, i.ai]), [[1, null]]);
  }
  const later = await check(read(), asker(answer(replace(2, '1/w')), quota).ask);
  assert.equal(later.error, 'quota');
  assert.deepEqual(later.issues.map(i => i.m), [2]);
});

test('crop rectangle stays on the page', () => {
  assert.deepEqual(cropRect({ x0: 0, y0: 0, x1: 100, y1: 40 }, 105, 200), { x: 0, y: 0, w: 105, h: 50 });
});

test('English title, names and copyright fill only empty fields; an old answer with credits is split', async () => {
  const extra = { title_en: 'A Made-up Song', lyricist: '王測試', composer: '李範例', translator: null, copyright: 'Copyright 2012 Example Music. CCLI #0000000' };
  const filled = (await check({ ...read(), composer: 'typed' }, asker(answer(TUNE, extra)).ask)).score;
  assert.deepEqual([filled.titleEn, filled.lyricist, filled.composer, filled.translator, filled.copyright],
    ['A Made-up Song', '王測試', 'typed', '', 'Copyright 2012 Example Music. CCLI #0000000']);
  const old = (await check(read(), asker(answer(TUNE, { credits: '詞曲：王測試' })).ask)).score;
  assert.deepEqual([old.lyricist, old.composer, old.credits], ['王測試', '王測試', '詞曲：王測試']);
});

const boxed = () => read(Array.from({ length: BATCH * 2 }, () => '1/w'));
const allWrong = answer(Array.from({ length: BATCH * 2 }, () => '2/w'));

test('the crop questions go out together, and one failing keeps the answers of the others', async () => {
  const waiting = [], timeouts = [], seen = [];
  const ask = (pictures, prompt, { timeout }) => {
    timeouts.push(timeout);
    if (timeouts.length === 1) return Promise.resolve(allWrong);
    return new Promise((ok, no) => waiting.push({ ok, no }));
  };
  const done = runCheck(boxed(), pages, ask, { images, onProgress: p => { if (p.stage === 'ai-recheck') seen.push(p.done); } });
  await new Promise(r => setImmediate(r));
  assert.equal(waiting.length, 2); // neither waits for the other
  assert.deepEqual(timeouts, [120_000, 60_000, 60_000]);
  waiting[1].ok(JSON.stringify({ measures: Array.from({ length: BATCH }, (_, k) => ({ n: k + 1, notes: '1/w' })) }));
  waiting[0].no(Object.assign(new Error('slow'), { code: 'timeout' }));
  const out = await done;
  assert.equal(out.error, 'timeout');
  assert.match(out.message, /時間太久.*保留程式辨識的結果/);
  assert.equal(out.issues.length, BATCH); // the second batch settled its measures
  assert.deepEqual(seen, [0, BATCH, BATCH * 2]);
});

test('a timeout of the page question keeps the program\'s reading; an abort rejects', async () => {
  const slow = await runCheck(read(), pages, async () => { throw Object.assign(new Error('slow'), { code: 'timeout' }); }, { images });
  assert.equal(slow.error, 'timeout');
  assert.match(slow.message, /時間太久/);
  for (const at of [1, 2]) {
    const stop = new AbortController();
    let calls = 0;
    const ask = async () => {
      if (++calls < at) return allWrong;
      stop.abort();
      throw stop.signal.reason;
    };
    await assert.rejects(runCheck(boxed(), pages, ask, { images, signal: stop.signal }), { name: 'AbortError' });
  }
});

test('second pass computes its own jianpu octave shift when crop answers change staffShift', async () => {
  // Program is all C4 (staffShift = 0).
  // Pass 1 AI uses the lower octave convention (1, = C3) on m0..m2 and misreads m3 as 5'' (G6),
  // which prevents fromReader's staffShift from firing on pass 1 (so shift = +12).
  // Pass 2 fixes m3 to 1,; now all four measures are C3 so fromReader's staffShift shifts pass 2 up
  // by +12 to C4, meaning shift2 must be 0, not pass 1's +12.
  const score = read(['1/w', '1/w', '1/w', '1/w']);
  const pass1 = answer(['1,/w', '1,/w', '1,/w', "5''/w"]);
  const pass2 = JSON.stringify({ measures: [{ n: 1, notes: '1,/w' }] });
  const { ask, calls } = asker(pass1, pass2);
  const out = await check(score, ask);
  assert.equal(calls.length, 2);
  assert.deepEqual(out.issues, []);
});

test('triplets: prompt documents *3, comparing distinguishes tuplet, and AI issues keep tuplet', async () => {
  assert.match(PAGE_PROMPT, /\*3/);
  assert.match(cropPrompt('staff', [{ label: 1, key: 'C', time: '4/4' }]), /\*3/);
  assert.deepEqual(cleanTokens('1/e*3 0/e*3 3/e*3~', 'jianpu'), { notes: '1/e*3 0/e*3 3/e*3~', bad: false });
  assert.deepEqual(cleanTokens('E4/q*3 0/q*3 G4/q*3', 'staff'), { notes: 'E4/q*3 0/q*3 G4/q*3', bad: false });

  // Dotted triplet (1/e.*3 = 0.5 beat) has the same duration as plain 1/e, but differs in tuplet
  assert.ok(!sameMusic(read(['1/e.*3 2/e*3 3/h.']).measures[0], read(['1/e 2/e*3 3/h.']).measures[0]));
  assert.ok(sameMusic(read(['1/e*3 2/e*3 3/e*3 4/h.']).measures[0], read(['1/e*3 2/e*3 3/e*3 4/h.']).measures[0]));

  // When program misses a triplet and AI reads it, the reported AI notes preserve tuplet: 3
  const prog = read(['1/e 2/e 3/e 4/h.']);
  const aiNotes = '1/e*3 2/e*3 3/e*3 4/h.';
  const { ask } = asker(answer([aiNotes]), JSON.stringify({ measures: [{ n: 1, notes: aiNotes }] }));
  const out = await check(prog, ask);
  assert.equal(out.issues.length, 1);
  assert.deepEqual(out.issues[0].ai.map(n => n.tuplet), [3, 3, 3, null]);
});
