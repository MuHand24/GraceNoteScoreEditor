import test from 'node:test';
import assert from 'node:assert/strict';
import { KEYS, KEY_CHOICES, midi, keyAlter, transposePitch, transposeChord } from '../../src/core/pitch.js';

test('midi and key signatures', () => {
  assert.equal(midi({ step: 'C', alter: 0, oct: 4 }), 60);
  assert.equal(midi({ step: 'C', alter: -1, oct: 4 }), 59);
  assert.equal(KEYS.Bb, -2);
  assert.equal(keyAlter('D', 'C'), 1);
  assert.equal(keyAlter('Bb', 'E'), -1);
  assert.equal(keyAlter('Bb', 'A'), 0);
});

test('pitches move by scale step', () => {
  assert.deepEqual(transposePitch({ step: 'E', alter: -1, oct: 4 }, 'Bb', 'D'), { step: 'G', alter: 0, oct: 4 });
  assert.deepEqual(transposePitch({ step: 'B', alter: 0, oct: 3 }, 'C', 'Db'), { step: 'C', alter: 0, oct: 4 });
  assert.deepEqual(transposePitch({ step: 'C', alter: 0, oct: 4 }, 'C', 'B', -1), { step: 'B', alter: 0, oct: 3 });
});

test('chords', () => {
  const up = c => transposeChord(c, 'Bb', 'D');
  assert.equal(up('Eb'), 'G');
  assert.equal(up('F7/A'), 'A7/C#');
  assert.equal(up('N.C.'), 'N.C.');
  assert.equal(up('Bbmaj7'), 'Dmaj7');
  assert.equal(transposeChord('(A/C#)', 'A', 'C'), '(C/E)');
  assert.equal(transposeChord('/G#', 'E', 'F'), '/A');
  assert.equal(transposeChord('G+/A', 'C', 'D'), 'A+/B');
  assert.equal(transposeChord('B♭', 'F', 'G'), 'C');
  assert.equal(transposeChord('E♭', 'Bb', 'Ab'), 'D♭');
});

test('chords of a key come back after transposing there and back', () => {
  const sets = { C: ['C', 'Dm7', 'Bm7b5', 'Gsus4', '(F/A)', '/E', 'N.C.', 'G+/B', 'Fmaj7'], A: ['(A/C#)', '/G#', 'G#m7b5'], Bb: ['Bbmaj7', 'F7/A'] };
  for (const [key, chords] of Object.entries(sets)) for (const to of KEY_CHOICES) {
    for (const c of chords) assert.equal(transposeChord(transposeChord(c, key, to), to, key), c, `${c} via ${to}`);
  }
});
