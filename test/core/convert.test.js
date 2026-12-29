import test from 'node:test';
import assert from 'node:assert/strict';
import { fromReader } from '../../src/core/convert.js';
import { midi } from '../../src/core/pitch.js';

const bar = (notes, extra = {}) => ({ system: 1, start: null, end: null, ending: null, key_change: null, warnings: [], box: { x0: 1, y0: 2, x1: 3, y1: 4 }, notes, ...extra });
const page = (notation, key, measures, extra = {}) => ({ notation, key, time: '4/4', measures, ...extra });
const names = m => m.notes.map(n => n.p ? n.p.step + ({ '-1': 'b', 0: '', 1: '#' })[n.p.alter] + n.p.oct : n.slash ? 'X' : '-').join(' ');

test('jianpu degrees, accidentals and ties', () => {
  const s = fromReader([page('jianpu', 'F', [bar('#4/q 4/q 4\'/q 4/q~'), bar('4/q 4/q b7/q 0/q')])]);
  assert.equal(names(s.measures[0]), 'B4 B4 Bb5 B4');
  assert.equal(names(s.measures[1]), 'B4 Bb4 Eb5 -');
  assert.equal(s.source, 'jianpu');
});

test('jianpu tonic lies between G3 and F#4', () => {
  const first = key => midi(fromReader([page('jianpu', key, [bar('1/q 3/q 5/q 3/q')])]).measures[0].notes[0].p);
  assert.deepEqual(['C', 'G', 'F', 'F#', 'Bb', 'B'].map(first), [60, 55, 65, 66, 58, 59]);
});

test('jianpu key change takes the nearest tonic', () => {
  const s = fromReader([page('jianpu', 'F', [bar('1/w'), bar('1/w', { key_change: 'G' })])]);
  assert.equal(s.measures[1].key, 'G');
  assert.equal(midi(s.measures[1].notes[0].p), 67);
});

test('a melody far below the staff moves up', () => {
  const s = fromReader([page('jianpu', 'G', [bar('1,/q 3,/q 5,/q 1/q')])]);
  assert.equal(names(s.measures[0]), 'G3 B3 D4 G4');
});

test('staff pitches apply the signature and printed accidentals', () => {
  const s = fromReader([page('staff', 'D', [bar('F4/q Fn4/q F4/q F5/q'), bar('F4/e*3( G4/e*3 A4/e*3) X/q 0/h', { system: 2, time_change: '3/4' })])]);
  assert.equal(names(s.measures[0]), 'F#4 F4 F4 F#5');
  assert.equal(names(s.measures[1]), 'F#4 G4 A4 X -');
  assert.equal(s.measures[1].newSystem, true);
  assert.equal(s.measures[1].time, '3/4');
  assert.equal(s.measures[1].notes[0].tuplet, 3);
  assert.equal(s.measures[1].notes[0].slurStart, true);
  assert.equal(s.measures[1].notes[2].slurEnd, true);
  assert.deepEqual(s.measures[0].src, { page: 0, x0: 1, y0: 2, x1: 3, y1: 4 });
});

test('several pages, meta and warnings', () => {
  const s = fromReader([
    page('staff', 'G', [bar('G4/w', { warnings: ['beats 1, expected 4', 'look here'] })]),
    page('staff', 'G', [bar('F4/w')], { warnings: ['time signature not read, assuming 4/4'] }),
  ], { title: 'Made up', tempo: 80 });
  assert.equal(s.title, 'Made up');
  assert.equal(s.tempo, 80);
  assert.deepEqual(s.measures[0].warnings, ['look here']);
  assert.equal(s.measures[1].src.page, 1);
  assert.equal(names(s.measures[1]), 'F#4');
});
