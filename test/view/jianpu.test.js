import test from 'node:test';
import assert from 'node:assert/strict';
import { newMeasure, noteBeats, transposeScore, blankScore } from '../../src/core/score.js';
import { KEY_CHOICES, STEPS, keyAlter } from '../../src/core/pitch.js';
import { fromReader } from '../../src/core/convert.js';
import { jianpuNotes, noteValue, engraveJianpu } from '../../src/view/jianpu.js';
import { notes } from './fixtures.js';

const score = (key, time, ...measures) => ({ key, time, tempo: null, measures: measures.map(x => newMeasure(typeof x === 'string' ? { notes: notes(x, 0) } : { ...x, notes: notes(x.notes, 0) })) });
const written = s => jianpuNotes(s).map(m => m.map(n => (n.accidental ?? '') + n.digit + (n.octave > 0 ? "'".repeat(n.octave) : ','.repeat(-n.octave))).join(' '));

// The printed signs as the jianpu reader would report them, then read back.
const NAMES = [[1, 'q'], [.5, 'e'], [.25, 's'], [.125, 't']];
function readBack(source) {
  const printed = jianpuNotes(source);
  const measures = source.measures.map((m, i) => ({
    system: 1, key_change: m.key, time_change: m.time,
    notes: printed[i].map((p, n) => {
      const note = m.notes[n];
      const base = p.underlines ? NAMES[p.underlines][1] : 'q';
      const beats = .5 ** p.underlines * [1, 1.5, 1.75][p.dots] + p.dashes;
      const name = p.dashes ? { 2: 'h', 3: 'h.', 3.5: 'h..', 4: 'w', 6: 'w.' }[beats] : base + '.'.repeat(p.dots);
      const sign = (p.accidental ?? '') + p.digit + (p.octave > 0 ? "'".repeat(p.octave) : ','.repeat(-p.octave));
      const one = `${sign}/${name}${note.tuplet ? '*3' : ''}`;
      return Array(p.repeat).fill(one).join(' ') + (note.tie ? '~' : '');
    }).join(' '),
  }));
  return fromReader([{ notation: 'jianpu', key: source.key, time: source.time, measures }]);
}
const sound = s => s.measures.map(m => m.notes.map(n => n.p && `${n.p.step}${n.p.alter}${n.p.oct}${n.tie ? '~' : ''}`).filter(Boolean));
const length = s => s.measures.map(m => Math.round(m.notes.reduce((a, n) => a + noteBeats(n), 0) * 1000) / 1000);
const roundTrip = s => {
  const back = readBack(s);
  assert.deepEqual(sound(back), sound(s));
  assert.deepEqual(length(back), length(s));
};

test('values: underlines, dots and dashes', () => {
  assert.deepEqual(noteValue({ d: 'e', dots: 1 }), { underlines: 1, dots: 1, dashes: 0 });
  assert.deepEqual(noteValue({ d: 't' }), { underlines: 3, dots: 0, dashes: 0 });
  assert.deepEqual(noteValue({ d: 'q', dots: 1 }), { underlines: 0, dots: 1, dashes: 0 });
  assert.deepEqual(noteValue({ d: 'h' }), { underlines: 0, dots: 0, dashes: 1 });
  assert.deepEqual(noteValue({ d: 'h', dots: 1 }), { underlines: 0, dots: 0, dashes: 2 });
  assert.deepEqual(noteValue({ d: 'h', dots: 2 }), { underlines: 0, dots: 1, dashes: 2 });
  assert.deepEqual(noteValue({ d: 'w' }), { underlines: 0, dots: 0, dashes: 3 });
});

test('long rests and slashes repeat instead of holding', () => {
  const [m] = jianpuNotes(score('C', '4/4', 'h.:r q:x'));
  assert.deepEqual(m.map(n => [n.digit, n.repeat, n.dashes]), [['0', 3, 0], ['X', 1, 0]]);
});

test('digits and octave dots count from the tonic', () => {
  assert.deepEqual(written(score('C', '4/4', 'q:C4 q:G4 q:C5 q:B3')), ["1 5 1' 7,"]);
  // in G the tonic is the G below middle C's octave mate: G3 would leave this melody all dotted, so it moves up
  assert.deepEqual(written(score('F', '4/4', 'q:F4 q:A4 q:C5 q:E4')), ['1 3 5 7,']);
  assert.deepEqual(written(score('Bb', '4/4', 'q:Bb3 q:D4 q:F4 q:Bb4')), ["1 3 5 1'"]);
});

test('accidentals are relative to the scale and printed once per measure', () => {
  assert.deepEqual(written(score('F', '4/4', 'q:B4 q:B4 q:Bb4 q:Bb4', 'q:B4 q:Bb4 q:F#4 q:F4')), ['#4 4 n4 4', '#4 n4 #1 n1']);
  assert.deepEqual(written(score('D', '4/4', 'q:C4 q:C#4 h:D4')), ['b7, n7, 1']);
});

test('a tie carries its accidental over the barline', () => {
  const s = score('C', '4/4', 'h.:G4 q:F#4~', 'q:F#4 q:F#4 h:F4');
  assert.deepEqual(written(s), ['5 #4', '4 #4 n4']);
  roundTrip(s);
});

const MELODY = ['q:E4 e:F4 e:G4 q.:A4 e:B4', 'h:C5 q:r e:D5 e:C#5', 's:D5 s:C5 e:B4 e.:A4 s:G4 h:F#4~', 'q:F#4 q:G4 q:F4 q:E4', 'q3:G4 q3:A4 q3:B4 h.:C5', 'w:C4', 'h:r q:r e:r e:G3'];

test('round trip through the reader, in several keys', () => {
  const c = score('C', '4/4', ...MELODY);
  roundTrip(c);
  for (const key of ['Db', 'D', 'Eb', 'E', 'F', 'Gb', 'A', 'Bb', 'B']) roundTrip(transposeScore(c, key));
});

test('a transposed song is not written with dots on most notes', () => {
  const s = transposeScore(score('D', '4/4', 'q:D4 q:E4 q:F#4 q:A4', 'q:B4 q:A4 q:F#4 q:D4'), 'G');
  assert.deepEqual(written(s), ['1 2 3 5', '6 5 3 1']);
});

test('key change in the middle of a song', () => {
  const s = score('G', '4/4', 'q:G4 q:B4 q:D5 q:G4', { notes: 'q:Ab4 q:C5 q:Eb5 q:Db5', key: 'Ab' }, 'q:G4 h.:Ab4');
  assert.deepEqual(written(s), ['1 3 5 1', '1 3 5 4', '7, 1']);
  roundTrip(s);
  const moved = transposeScore(s, 'Db');
  assert.equal(moved.measures[1].key, 'D');
  assert.equal(jianpuNotes(moved)[1][0].digit, '1');
  assert.equal(jianpuNotes(moved)[1][0].accidental, null);
});

test('transposing a key-changing song preserves jianpu digits and accidentals across all keys', () => {
  const noteOf = (key, deg, extra = 0) => {
    const i = STEPS.indexOf(key[0]) + deg;
    const step = STEPS[i % 7];
    const alter = keyAlter(key, step) + extra;
    const sign = alter > 0 ? '#'.repeat(alter) : alter < 0 ? 'b'.repeat(-alter) : '';
    return `q:${step}${sign}${4 + Math.floor(i / 7)}`;
  };
  const sig = s => jianpuNotes(s).map(m => m.map(n => [n.digit, n.accidental]));
  for (const [k1, k2] of [['G', 'Ab'], ['C', 'E'], ['B', 'Db'], ['F', 'G'], ['G', 'A'], ['G', 'Bb'], ['G', 'Gb']]) {
    const s = score(k1, '4/4',
      [0, 2, 4, 3].map((d, i) => noteOf(k1, d, i === 3 ? 1 : 0)).join(' '),
      { key: k2, notes: [0, 1, 2, 5].map(d => noteOf(k2, d)).join(' ') },
      [4, 6, 6, 0].map((d, i) => noteOf(k2, d, i === 1 ? -1 : 0)).join(' '));
    const want = sig(s);
    for (const to of KEY_CHOICES) {
      assert.deepEqual(sig(transposeScore(s, to)), want, `${k1}->${k2} to ${to}`);
    }
  }
});

test('six-eight and an empty song', () => {
  const s = score('E', '6/8', 'e:E4 e:F#4 e:G#4 q.:B4', 'h.:C#5', 'q.:B4 e:A4 s:G#4 s:A4 e:B4');
  roundTrip(s);
  assert.equal(jianpuNotes(s)[1][0].dashes, 2);
  assert.equal(jianpuNotes(blankScore({ key: 'A' })).length, 4);
});

test('a slur over a whole line has numbers in every path', () => {
  const s = score('C', '4/4', 'q:C4 q:D4 h:E4', 'w:F4', 'h:G4 h:A4');
  s.measures[0].notes[0].slurStart = true;
  s.measures[2].notes[1].slurEnd = true;
  // just enough of an SVG to record what is drawn
  const element = () => ({
    attrs: {}, children: [],
    setAttribute(k, v) { this.attrs[k] = String(v); },
    appendChild(e) { this.children.push(e); },
    get ownerDocument() { return { createElementNS: () => element() }; },
  });
  const lines = engraveJianpu(s, { width: 900, measuresPerLine: 1 });
  assert.equal(lines.length, 3);
  const arcs = lines.map(line => {
    const group = element();
    line.draw({ openGroup: () => group, closeGroup() {} }, 0, 0);
    const paths = group.children.map(c => c.attrs.d).filter(Boolean);
    for (const d of paths) assert.doesNotMatch(d, /NaN|undefined/);
    return paths.filter(d => /^M\S+ \S+ C.* Z$/.test(d));
  });
  assert.deepEqual(arcs.map(a => a.length), [1, 1, 1]);
});
