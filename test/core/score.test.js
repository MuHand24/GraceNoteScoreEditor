import test from 'node:test';
import assert from 'node:assert/strict';
import * as S from '../../src/core/score.js';
import { KEY_CHOICES, STEPS, keyAlter, midi } from '../../src/core/pitch.js';
import { kindOf, colorOf, fromPrinted, TAGS } from '../../src/core/sections.js';

const q = (step, extra) => S.newNote({ p: { step, alter: 0, oct: 4 }, ...extra });
const score = (...measures) => ({ ...S.blankScore({ measures: 0 }), measures: measures.map(m => S.newMeasure(m)) });
const full = () => [q('C'), q('D'), q('E'), q('F')];
const strip = s => s.measures.map(m => ({ key: m.key, notes: m.notes.map(n => [n.p, n.d]), chords: m.chords }));

test('beats of notes, dots and triplets', () => {
  assert.equal(S.noteBeats({ d: 'q', dots: 2 }), 1.75);
  assert.equal(S.measureBeats({ notes: [1, 2, 3].map(() => q('C', { d: 'e', tuplet: 3 })) }), 1);
});

test('blank score and inserted measures are full', () => {
  const s = S.insertMeasure(S.blankScore({ time: '6/8', key: 'F' }), 4);
  assert.equal(s.measures.length, 5);
  assert.deepEqual(S.checkBeats(s), []);
});

test('pickup, split and last measures are not errors', () => {
  const s = score(
    { notes: [q('G')] },
    { notes: full().slice(0, 3), end: 'repeat' },
    { notes: [q('C')], start: 'repeat' },
    { notes: full().slice(0, 2) },
    { notes: full() },
    { notes: full().slice(0, 3) });
  assert.deepEqual(S.checkBeats(s), [{ i: 3, have: 2, want: 4 }]);
});

test('a short last measure is an error unless it completes the pickup', () => {
  const half = () => full().slice(0, 2);
  assert.deepEqual(S.checkBeats(score({ notes: full() }, { notes: full() }, { notes: half() })).map(b => b.i), [2]);
  assert.deepEqual(S.checkBeats(score({ notes: [q('G')] }, { notes: full() }, { notes: full().slice(0, 3) })), []);
  assert.deepEqual(S.checkBeats(score({ notes: [q('G')] }, { notes: full() }, { notes: half() })).map(b => b.i), [2]);
});

test('edits are pure', () => {
  const a = score({ notes: full() }, { notes: full() });
  const b = S.setNote(a, 0, 0, { d: 'h' });
  assert.equal(a.measures[0].notes[0].d, 'q');
  assert.equal(b.measures[0].notes[0].d, 'h');
  assert.equal(b.measures[1], a.measures[1]);
  assert.equal(S.insertNote(a, 0, 1, { d: 'e' }).measures[0].notes.length, 5);
  const c = S.setChord(S.setChord(a, 0, 2, 'G'), 0, 0, 'C');
  assert.deepEqual(c.measures[0].chords, [{ at: 0, text: 'C' }, { at: 2, text: 'G' }]);
  assert.equal(S.setChord(c, 0, 2, '').measures[0].chords.length, 1);
  assert.deepEqual(S.setLyric(a, 0, 0, 1, 'la').measures[0].notes[0].lyrics, ['', 'la']);
  assert.equal(S.setMeasure(a, 1, { section: 'C' }).measures[1].section, 'C');
});

test('deleting a note moves slurs and drops dangling ties', () => {
  const a = score({ notes: [q('C', { tie: true }), q('C', { slurStart: true }), q('D'), q('E', { slurEnd: true })] });
  const b = S.deleteNote(a, 0, 1);
  assert.equal(b.measures[0].notes[0].tie, false);
  assert.equal(b.measures[0].notes[1].slurStart, true);
});

test('deleting a measure keeps the signs around it', () => {
  const a = { ...score({ notes: full() }, { notes: full(), section: 'V1', key: 'D' }, { notes: full() }) };
  const b = S.deleteMeasure(a, 1);
  assert.equal(b.measures[1].section, 'V1');
  assert.equal(S.keyAt(b, 1), 'D');
  assert.equal(S.deleteMeasure(S.deleteMeasure(b, 0), 0).key, 'D');
});

test('transposing changes everything and comes back', () => {
  const s = { ...score({ notes: full(), chords: [{ at: 0, text: 'C' }] }, { notes: full(), key: 'F' }), key: 'C' };
  const d = S.transposeScore(s, 'D');
  assert.equal(d.key, 'D');
  assert.equal(d.measures[1].key, 'G');
  assert.equal(d.measures[0].chords[0].text, 'D');
  for (const oct of [3, 4, 5]) for (const from of KEY_CHOICES) for (const to of KEY_CHOICES) {
    const a = { ...score({ notes: full().map(n => ({ ...n, p: { ...n.p, oct } })) }), key: from };
    const moved = S.transposeScore(a, to);
    assert.deepEqual(strip(S.transposeScore(moved, from)), strip(a), `${from} ${to} ${oct}`);
    const jump = midi(moved.measures[0].notes[0].p) - midi(a.measures[0].notes[0].p);
    assert.ok(Math.abs(jump) <= 11);
  }
});

test('transposing a song that changes key in the middle', () => {
  const bug = {
    ...score(
      { notes: [S.newNote({ p: { step: 'G', alter: 0, oct: 4 } })], chords: [{ at: 0, text: 'G' }] },
      { key: 'Ab', notes: [S.newNote({ p: { step: 'A', alter: -1, oct: 4 } })], chords: [{ at: 0, text: 'Fm' }] }),
    key: 'G',
  };
  const movedBug = S.transposeScore(bug, 'Db');
  assert.equal(movedBug.measures[1].key, 'D');
  assert.deepEqual(movedBug.measures[1].notes[0].p, { step: 'D', alter: 0, oct: 5 });
  assert.equal(movedBug.measures[1].chords[0].text, 'Bm');

  const gToAb = {
    ...score(
      { notes: [S.newNote({ p: { step: 'G', alter: 0, oct: 4 } })], chords: [{ at: 0, text: 'G' }] },
      { key: 'Ab', notes: [S.newNote({ p: { step: 'A', alter: -1, oct: 4 } })], chords: [{ at: 0, text: 'Ab' }, { at: 2, text: 'Eb7/G' }] }),
    key: 'G',
  };
  const inBb = S.transposeScore(gToAb, 'Bb');
  assert.equal(inBb.measures[1].key, 'B');
  assert.deepEqual(inBb.measures[1].chords.map(c => c.text), ['B', 'F#7/A#']);
  assert.equal(S.transposeScore(gToAb, 'G'), gToAb);
  assert.equal(S.transposeScore(gToAb, 'Cb').key, 'Cb');
  assert.equal(S.transposeScore(gToAb, 'C#').key, 'C#');

  const scalePitch = (key, deg, oct = 4) => {
    const i = STEPS.indexOf(key[0]) + deg;
    const step = STEPS[i % 7];
    return { step, alter: keyAlter(key, step), oct: oct + Math.floor(i / 7) };
  };
  const nameOf = p => p.step + (p.alter > 0 ? '#' : p.alter < 0 ? 'b' : '');
  const rootDegrees = (text, key) => {
    const base = STEPS.indexOf(key[0]);
    const tonic = midi({ step: key[0], alter: key[1] === '#' ? 1 : key[1] === 'b' ? -1 : 0, oct: 4 });
    return [...text.matchAll(/(^|\/)([A-G])([#b]?)/g)].map(([, , step, acc]) => {
      const semi = midi({ step, alter: acc === '#' ? 1 : acc === 'b' ? -1 : 0, oct: 4 });
      return [(STEPS.indexOf(step) - base + 7) % 7, (semi - tonic + 12) % 12];
    });
  };
  const sectionNotes = (key, degs) => degs.map(d => S.newNote({ p: scalePitch(key, d) }));
  const sectionChords = key => [
    { at: 0, text: nameOf(scalePitch(key, 0)) },
    { at: 1, text: `${nameOf(scalePitch(key, 5))}m` },
    { at: 2, text: `${nameOf(scalePitch(key, 3))}maj7` },
    { at: 3, text: `${nameOf(scalePitch(key, 4))}7/${nameOf(scalePitch(key, 2))}` },
  ];

  for (const [k1, k2] of [['G', 'Ab'], ['C', 'E'], ['B', 'Db'], ['F', 'G'], ['G', 'A'], ['G', 'Bb'], ['G', 'Gb']]) {
    const orig = {
      ...score(
        { notes: sectionNotes(k1, [0, 1, 2, 3, 4, 5, 6]), chords: sectionChords(k1) },
        { key: k2, notes: sectionNotes(k2, [0, 1, 2, 3]), chords: sectionChords(k2) },
        { notes: sectionNotes(k2, [4, 5, 6, 0]), chords: sectionChords(k2) }),
      key: k1,
    };
    const origMidis = orig.measures.flatMap(m => m.notes.map(n => midi(n.p)));
    for (const to of KEY_CHOICES) {
      const tag = `${k1}->${k2} to ${to}`;
      const moved = S.transposeScore(orig, to);
      const movedMidis = moved.measures.flatMap(m => m.notes.map(n => midi(n.p)));
      const deltas = movedMidis.map((v, i) => v - origMidis[i]);
      assert.ok(deltas.every(d => d === deltas[0]), `uniform semitones: ${tag}`);
      moved.measures.forEach((m, mi) => {
        const curKey = S.keyAt(moved, mi), origKey = S.keyAt(orig, mi);
        assert.ok(curKey !== 'Cb' && curKey !== 'C#', `no Cb/C# section key: ${tag} m${mi} ${curKey}`);
        for (const n of m.notes) assert.ok(Math.abs(n.p.alter) <= 1, `no double accidental: ${tag} m${mi}`);
        m.chords.forEach((c, ci) => {
          assert.deepEqual(rootDegrees(c.text, curKey), rootDegrees(orig.measures[mi].chords[ci].text, origKey), `chord degree: ${tag} m${mi} ${c.text}`);
        });
      });
      const back = S.transposeScore(moved, k1);
      assert.deepEqual(back.measures.flatMap(m => m.notes.map(n => midi(n.p))), origMidis, `round-trip midi: ${tag}`);
    }
  }
  assert.equal(S.transposeScore({ ...score({ notes: sectionNotes('C', [0]) }, { key: 'E', notes: sectionNotes('E', [0]) }), key: 'C' }, 'D').measures[1].key, 'F#');
  assert.equal(S.transposeScore({ ...score({ notes: sectionNotes('B', [0]) }, { key: 'Db', notes: sectionNotes('Db', [0]) }), key: 'B' }, 'E').measures[1].key, 'Gb');
});

test('section tags', () => {
  assert.equal(kindOf('V2'), 'V');
  assert.equal(kindOf('PC'), 'PC');
  assert.equal(kindOf('x'), null);
  assert.equal(colorOf('C1'), '#ffe66b');
  assert.ok(TAGS.every(t => colorOf(t)));
  const names = { 'Verse 1': 'V1', Chorus: 'C', Bridge: 'B', 'Pre-Chorus': 'PC', Intro: 'I', Interlude: 'Int', Outro: 'O', Ending: 'O', Tag: 'Tag', 主歌: 'V', 副歌: 'C', 橋段: 'B', 前奏: 'I', 間奏: 'Int', 尾奏: 'O', Fine: null };
  for (const [text, want] of Object.entries(names)) assert.equal(fromPrinted(text), want, text);
});

test('barNumbers: a pickup is 0 and the halves of a split measure count once', () => {
  const bar = (beats, extra = {}) => S.newMeasure({ notes: S.fillRests(beats), ...extra });
  const of = (...measures) => S.barNumbers({ ...S.blankScore(), measures });
  assert.deepEqual(of(bar(4), bar(4), bar(4)), [1, 2, 3]);
  assert.deepEqual(of(bar(1), bar(4), bar(4), bar(3)), [0, 1, 2, 3]);
  assert.deepEqual(of(bar(4), bar(3, { end: 'repeat' }), bar(1), bar(4)), [1, 2, 2, 3]);
  assert.deepEqual(of(bar(4), bar(3), bar(1), bar(4)), [1, 2, 3, 4]); // nothing splits them: a misread bar
  assert.deepEqual(of(bar(4), bar(2), bar(2, { newSystem: true }), bar(2, { newSystem: true }), bar(4)), [1, 2, 2, 3, 4]);
});
