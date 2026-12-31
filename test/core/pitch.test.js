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

test('impracticable chord roots are respelled and slash basses follow', () => {
  // Brief examples
  assert.equal(transposeChord('Ab', 'C', 'Ab'), 'E');
  assert.equal(transposeChord('Fm', 'C', 'Ab'), 'Dbm');
  assert.equal(transposeChord('F', 'G', 'Gb'), 'E');
  assert.equal(transposeChord('Cm', 'G', 'Gb'), 'Bm');
  assert.equal(transposeChord('E', 'Gb', 'G'), 'F');
  assert.equal(transposeChord('Bm', 'Gb', 'G'), 'Cm');

  // Minor Cb respells to B; major Cb stays Cb
  assert.equal(transposeChord('Cm7', 'G', 'Gb'), 'Bm7');
  assert.equal(transposeChord('Cmin7', 'G', 'Gb'), 'Bmin7');
  assert.equal(transposeChord('C-', 'G', 'Gb'), 'B-');
  assert.equal(transposeChord('C-7', 'G', 'Gb'), 'B-7');
  assert.equal(transposeChord('Cmmaj7', 'G', 'Gb'), 'Bmmaj7');
  assert.equal(transposeChord('F', 'C', 'Gb'), 'Cb');
  assert.equal(transposeChord('Fmaj7', 'C', 'Gb'), 'Cbmaj7');
  assert.equal(transposeChord('FM7', 'C', 'Gb'), 'CbM7');
  assert.equal(transposeChord('FM', 'C', 'Gb'), 'CbM');
  assert.equal(transposeChord('F-G', 'C', 'Gb'), 'Cb-Db');

  // E# -> F and B# -> C
  assert.equal(transposeChord('F#', 'C', 'B'), 'F');
  assert.equal(transposeChord('C#m', 'C', 'B'), 'Cm');
  assert.equal(transposeChord('B', 'Gb', 'G'), 'C');

  // Slash bass follows when root is respelled; natural stays; unrespelled root keeps bass
  assert.equal(transposeChord('F/A', 'G', 'Gb'), 'E/G#');
  assert.equal(transposeChord('Cm/G', 'G', 'Gb'), 'Bm/F#');
  assert.equal(transposeChord('Cm7/G', 'G', 'Gb'), 'Bm7/F#');
  assert.equal(transposeChord('Cm/Eb', 'G', 'Gb'), 'Bm/D');
  assert.equal(transposeChord('F/C', 'G', 'Gb'), 'E/B');
  assert.equal(transposeChord('Ab/C', 'C', 'Ab'), 'E/G#');
  assert.equal(transposeChord('Ab/Eb', 'C', 'Ab'), 'E/B');
  assert.equal(transposeChord('Ab/Gb', 'C', 'Ab'), 'E/D');
  assert.equal(transposeChord('E/G#', 'Gb', 'G'), 'F/A');
  assert.equal(transposeChord('Bm/F#', 'Gb', 'G'), 'Cm/G');
  assert.equal(transposeChord('Bm/D', 'Gb', 'G'), 'Cm/Eb');
  assert.equal(transposeChord('E/B', 'Gb', 'G'), 'F/C');
  assert.equal(transposeChord('C/E', 'C', 'C#'), 'C#/E#');
  assert.equal(transposeChord('G/B', 'C', 'F#'), 'C#/E#');
  assert.equal(transposeChord('F/A', 'C', 'Gb'), 'Cb/Eb');
  assert.equal(transposeChord('E C/E', 'C', 'C#'), 'F C#/E#');

  // Brackets, unicode accidentals, N.C.
  assert.equal(transposeChord('(F/A)', 'G', 'Gb'), '(E/G#)');
  assert.equal(transposeChord('[Cm7/G]', 'G', 'Gb'), '[Bm7/F#]');
  assert.equal(transposeChord('A♭/C', 'C', 'Ab'), 'E/G♯');
  assert.equal(transposeChord('N.C.', 'G', 'Gb'), 'N.C.');
});

test('diatonic, borrowed and slash chords keep sounding pitch classes across all 12 keys and back', () => {
  const chords = [
    'C', 'Dm', 'Em', 'F', 'G', 'Am', 'Bb', 'Bdim',
    'C/E', 'Dm/F', 'Em/G', 'F/A', 'G/B', 'Am/C', 'Bb/D', 'Bb/F', 'Bdim/D', 'F/C', 'Am/G', 'G/F', '(F/A)', '(Bb/D)',
  ];
  const alters = { '#': 1, '♯': 1, b: -1, '♭': -1 };
  const pitchClasses = text => [...text.matchAll(/(^|[(\[/\s-])([A-G])([#♯b♭]*)/g)].map(([, , step, acc]) => {
    assert.ok(acc.length <= 1, `double accidental in ${text}`);
    return ((midi({ step, alter: alters[acc] ?? 0, oct: 4 }) % 12) + 12) % 12;
  });
  const keyPC = k => ((midi({ step: k[0], alter: alters[k[1]] ?? 0, oct: 4 }) % 12) + 12) % 12;
  const badRoot = /(?:^|[(\[\s-])(?:Fb|E#|B#|Cb(?:m(?!aj)|-(?![A-G])))/;

  for (const to of KEY_CHOICES) {
    const shift = (keyPC(to) - keyPC('C') + 12) % 12;
    for (const c of chords) {
      const moved = transposeChord(c, 'C', to);
      const back = transposeChord(moved, to, 'C');
      assert.ok(!badRoot.test(moved), `impracticable root: ${c} -> ${moved} (${to})`);
      assert.ok(!badRoot.test(back), `impracticable root back: ${c} -> ${moved} -> ${back} (${to})`);
      const origPCs = pitchClasses(c);
      assert.deepEqual(pitchClasses(moved), origPCs.map(pc => (pc + shift) % 12), `${c} -> ${moved} (${to})`);
      assert.deepEqual(pitchClasses(back), origPCs, `${c} -> ${moved} -> ${back} (${to})`);
    }
  }
});
