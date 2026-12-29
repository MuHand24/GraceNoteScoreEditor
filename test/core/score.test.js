import test from 'node:test';
import assert from 'node:assert/strict';
import * as S from '../../src/core/score.js';
import { KEY_CHOICES, midi } from '../../src/core/pitch.js';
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

test('section tags', () => {
  assert.equal(kindOf('V2'), 'V');
  assert.equal(kindOf('PC'), 'PC');
  assert.equal(kindOf('x'), null);
  assert.equal(colorOf('C1'), '#ffe66b');
  assert.ok(TAGS.every(t => colorOf(t)));
  const names = { 'Verse 1': 'V1', Chorus: 'C', Bridge: 'B', 'Pre-Chorus': 'PC', Intro: 'I', Interlude: 'I', Outro: 'O', Ending: 'O', Tag: 'Tag', 主歌: 'V', 副歌: 'C', 橋段: 'B', 前奏: 'I', 間奏: 'I', 尾奏: 'O', Fine: null };
  for (const [text, want] of Object.entries(names)) assert.equal(fromPrinted(text), want, text);
});
