import test from 'node:test';
import assert from 'node:assert/strict';
import { chordOf, chordTokens, withSigns, withRaised, mainChords, placeChords, inKey, lostSign } from '../../src/ocr/chords.js';
import { applyText } from '../../src/ocr/apply.js';
import { transposeChord } from '../../src/core/pitch.js';

const line = text => [...text].map((c, i) => ({ c, x: i * 10, conf: .99 }));
const texts = text => chordTokens(line(text)).map(t => t.text);

test('only the chord grammar passes, and every symbol survives transposing', () => {
  for (const c of ['C', 'F#m7', 'Bb', 'D/F#', 'Gsus4', 'Cmaj7', 'Am6/B', 'C#m7b5', 'Eaug/F#', 'Dadd9', 'A(add2)', 'D2', 'Bm11', '/D', '(Bb/F)']) {
    assert.equal(chordOf(c), c);
    assert.doesNotThrow(() => transposeChord(c, 'C', 'D'));
  }
  for (const c of ['Chorus', 'Coda', 'Fine', 'David', '5', 'H', 'D.C.', 'm7', '1=D']) assert.equal(chordOf(c), null);
});

test('confused shapes are repaired, symbols of one phrase are told apart, words are left alone', () => {
  assert.deepEqual(texts('GIA'), ['G/A']);
  assert.deepEqual(texts('F♯m 7'), ['F#m7']);
  assert.deepEqual(texts('B m'), ['Bm']);
  assert.deepEqual(texts('Bm A/C#'), ['Bm', 'A/C#']);
  assert.deepEqual(texts('/D A/C# /C'), ['/D', 'A/C#', '/C']);
  assert.deepEqual(texts('(C#/G# C#7)'), ['(C#/G#)', '(C#7)']);
  for (const words of ['Bridge', 'D.S. al Coda', 'Every day', 'Verse']) assert.deepEqual(texts(words), []);
});

// a small page: a capital, and after it a raised sign drawn with `stems` upright strokes
function drawn(stems) {
  const width = 60, height = 40, data = new Uint8Array(width * height).fill(255);
  const fill = (x0, y0, x1, y1) => { for (let y = y0; y < y1; y++) data.fill(0, y * width + x0, y * width + x1); };
  fill(5, 15, 17, 35);
  for (let k = 0; k < stems; k++) fill(20 + k * 4, 8, 22 + k * 4, 26);
  return { image: { width, height, data }, box: { x0: 5, y0: 15, x1: 28, y1: 35 } };
}

test('a raised flat or sharp the reading left out is found in the ink', () => {
  for (const [stems, want] of [[0, 'E'], [1, 'Eb'], [2, 'E#']]) {
    const { image, box } = drawn(stems);
    const out = withSigns(image, [{ x0: 5, y0: 15, x1: 17, y1: 35 }], box, [{ c: 'E', x: 11, conf: .99 }]);
    assert.equal(out.map(o => o.c).join(''), want);
  }
});

const chord = (x0, text) => ({ x0, x1: x0 + 20, text });

test('an alternative row is dropped, a chord set higher over its own place is kept', () => {
  const main = { y0: 100, y1: 120, chords: [chord(0, 'C'), chord(100, 'G'), chord(200, 'F')] };
  const other = { y0: 70, y1: 90, chords: [chord(100, 'E7'), chord(300, 'A')] };
  const high = { y0: 80, y1: 100, chords: [chord(300, 'Am')] };
  assert.deepEqual(mainChords([main, other, high], 'C').map(c => c.text), ['C', 'G', 'F', 'Am']);
});

test('beats follow the notes, and dashes between them', () => {
  const measures = [
    { index: 0, box: { x0: 0, x1: 400 }, notes: '1/q 2/q 3/h', xs: [20, 120, 220] },
    { index: 1, box: { x0: 400, x1: 800 }, notes: '0/w', xs: [600] },
  ];
  const at = placeChords([chord(12, 'C'), chord(112, 'F'), chord(300, 'G'), chord(405, 'Am'), chord(600, 'D7')], measures, 20);
  assert.deepEqual(at.map(c => [c.m, c.at, c.text]), [[0, 0, 'C'], [0, 1, 'F'], [0, 3, 'G'], [1, 0, 'Am'], [1, 2, 'D7']]);
});

test('a sharp or flat lost from a note of the key is suspected', () => {
  assert.equal(inKey('Bb/D', 'F'), true);
  assert.equal(lostSign('B', 'F'), true);
  assert.equal(lostSign('E/G', 'E'), true);
  assert.equal(lostSign('Eb', 'F'), false);
});

test('chords fill only measures without any; doubtful and unreadable ones are listed', () => {
  const score = { measures: [{ notes: [], chords: [] }, { notes: [], chords: [{ at: 0, text: 'E' }] }, { notes: [], chords: [] }] };
  const out = applyText(score, {
    fields: {}, conf: {}, lyrics: [], doubts: [], sections: [], boxes: [null, null, null],
    chords: [{ m: 0, at: 2, text: 'G', conf: .7, doubt: true }, { m: 1, at: 0, text: 'A', conf: .5, doubt: true }, { m: 2, at: 1, text: null, conf: .6, doubt: true }],
  });
  assert.deepEqual(out.measures.map(m => m.chords), [[{ at: 2, text: 'G' }], [{ at: 0, text: 'E' }], []]);
  assert.deepEqual(out.measures.map(m => m.warnings ?? []), [['和弦「G」不太確定'], [], ['第 2 拍的和弦讀不出來']]);
});

test('"Maj7" is the major seventh', () => {
  assert.equal(chordOf('AMaj7'), 'Amaj7');
  assert.equal(chordOf('(EbMaj9)'), '(Ebmaj9)');
});

test('raised figures read on their own go back where the line dropped them', () => {
  const read = (text, raised) => chordTokens(withRaised(line(text), raised.map(([c, x]) => ({ c, x, conf: .99 })), 16)).map(t => t.text);
  assert.deepEqual(read("D'sus", [['7', 10], ['4', 52]]), ['D7sus4']); // a tick made of the 7
  assert.deepEqual(read('Em/B', [['7', 17]]), ['Em7/B']);
  assert.deepEqual(read('Am7', [['7', 22]]), ['Am7']); // already there: not doubled
});

test('a chord over the note after a triplet lands on the third beat', () => {
  const measures = [{ index: 0, box: { x0: 0, x1: 500 }, notes: '3/q*3 2/q*3 1/q*3 5/q 5/q', xs: [40, 110, 180, 260, 380] }];
  const at = placeChords([{ x0: 35, x1: 60, text: 'C' }, { x0: 255, x1: 280, text: 'F' }], measures, 20);
  assert.deepEqual(at.map(c => [c.text, c.at]), [['C', 0], ['F', 2]]);
});

test('the ring of a diminished chord stays when its raised figure is put back', () => {
  const chars = withRaised(line('C°'), [{ c: '7', x: 20, conf: .99 }], 16);
  assert.equal(chars.map(o => o.c).join(''), 'C°7');
});

test('masculine ordinal º in a diminished chord normalises to ° through withRaised and chordTokens', () => {
  const read = (text, x) => chordTokens(withRaised(line(text), [{ c: '7', x, conf: .99 }], 16)).map(t => t.text);
  assert.deepEqual(read('Cº', 20), ['C°7']);
  assert.deepEqual(read('C°', 20), ['C°7']);
  assert.deepEqual(read('F#º', 30), ['F#°7']);
});
