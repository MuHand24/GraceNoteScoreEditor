// The staff reader on made-up pages drawn in code.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readStaff, chordTop } from '../../src/reader/staff.js';
import { staffPage } from '../../tools/drawn.js';

test('a whole note alone in the first bar is a note where the time is given from the page before', () => {
  const { image } = staffPage({ custom: { 0: { items: [{ dur: 'w', step: 6, at: 0 }] } } });
  // a barline close behind it, as round a "C" for common time
  for (let y = 262; y < 326; y++) image.data.fill(0, y * image.width + 228, y * image.width + 230);
  assert.equal(readStaff(image, { time: '4/4' }).measures[0].notes, 'B4/w');
});

const firstBar = spec => readStaff(staffPage({ custom: { 0: spec } }).image).measures[0];
const note = (step, at, more) => ({ dur: 'q', step, at, ...more });

test('a curve over three notes is a slur from its first note to its last', () => {
  const m = firstBar({ items: [note(0, 0, { curveTo: 3, curveAbove: false }), note(5, .3), note(5, .6), note(1, .95)] });
  assert.equal(m.notes, 'C4/q( A4/q A4/q D4/q)');
});

test('with a rest above and below the staff, the upper voice is kept', () => {
  const m = firstBar({
    items: [note(4, .05, { stemDir: 'up' }), note(0, .08, { stemDir: 'down' }), note(5, .35, { stemDir: 'up' }), note(6, .6, { stemDir: 'up' })],
    extras: [{ kind: 'voiceRests', at: .85 }],
  });
  assert.equal(m.notes, 'G4/q A4/q B4/q 0/q');
  assert.ok(m.warnings.includes('second voice ignored'));
});

test('the top note of a chord met along a long stem is the one kept', () => {
  const beamed = { dur: 'e', beam: 1, stemDir: 'up' };
  const page = staffPage({ custom: { 1: { items: [note(1, 0, beamed), note(3, .25, beamed), note(2, .55), note(2, .75), note(2, .95)], extras: [{ kind: 'head', note: 0, step: 5 }] } } });
  assert.equal(readStaff(page.image).measures[1].notes, 'A4/e F4/e E4/q E4/q E4/q');
});

test('a small curve between two close notes of one pitch ties them', () => {
  const m = firstBar({ items: [note(1, 0, { dur: 'e' }), note(1, .25, { dur: 'e' }), note(5, .55), note(3, .75), note(2, .95)], extras: [{ kind: 'cap', note: 0 }] });
  assert.match(m.notes, /^D4\/e~ D4\/e /);
});

test('an eighth rest broken in two is still read', () => {
  const m = firstBar({ items: [{ kind: 'rest', dur: 'e', at: 0 }, note(4, .2, { dur: 'e' }), note(5, .45), note(3, .7), note(2, .95)], extras: [{ kind: 'cut', note: 0 }] });
  assert.match(m.notes, /^0\/e G4\/e /);
});

test('a slur passing two notes of one pitch does not tie them; their own tie inside it stays', () => {
  const items = tie => [note(3, 0, { curveTo: 3, curveAbove: false }), note(2, .3, tie), note(2, .55), note(3, .85)];
  assert.equal(firstBar({ items: items() }).notes, 'F4/q( E4/q E4/q F4/q)');
  assert.equal(firstBar({ items: items({ curveTo: 2, curveAbove: true }) }).notes, 'F4/q( E4/q~ E4/q F4/q)');
});

test('a slur over one line of the staff with different signs is a slur, not a chain of ties', () => {
  const m = firstBar({ items: [note(1, 0, { curveTo: 3, curveAbove: false }), note(1, .28, { acc: '#' }), note(1, .56, { acc: 'n' }), note(1, .9)] });
  assert.equal(m.notes, 'D4/q( D#4/q Dn4/q D4/q)');
});

test('a chord keeps the value at the end of the stem and its dot, whatever the order of the heads', () => {
  const head = (y, dir, dur = 'q', dots = 0) => ({ y, dir, dur, dots });
  const dotted = chordTop(head(100, null, 'q', 1), head(140, 'up', 'q'));
  assert.deepEqual([dotted.y, dotted.dur, dotted.dots], [100, 'q', 1]);
  // beside a flag the top head's "dot" is the flag's tip
  assert.equal(chordTop(head(100, null, 'q', 1), head(140, 'up', 's')).dots, 0);
  // three heads, the one at the stem's end met first: the value goes on to the top one
  const three = chordTop(chordTop(head(140, 'up', 'e', 1), head(120, null)), head(100, null));
  assert.deepEqual([three.y, three.dur, three.dots], [100, 'e', 1]);
});

test('dotted rests of two voices keep their dot', () => {
  const m = firstBar({
    items: [note(4, .05, { stemDir: 'up' }), note(0, .08, { stemDir: 'down' }), note(5, .28, { stemDir: 'up' }), { dur: 'e', step: 6, at: .46, stemDir: 'up' }],
    extras: [{ kind: 'voiceRests', at: .75, dotted: true }],
  });
  assert.equal(m.notes, 'G4/q A4/q B4/e 0/q.');
});

test('a sloped slur is read, though its middle is not beyond both its ends', () => {
  const m = firstBar({ items: [note(1, 0, { curveTo: 2, curveAbove: false }), note(3, .35), note(7, .7), note(5, .95)] });
  assert.equal(m.notes, 'D4/q( F4/q C5/q) A4/q');
});

test('a slur running through the heads of the notes under it keeps both its ends', () => {
  const m = firstBar({ items: [note(3, 0, { curveTo: 3, curveAbove: false }), note(1, .3), note(1, .62), note(2, .95)] });
  assert.equal(m.notes, 'F4/q( D4/q D4/q E4/q)');
});

test('a slur hidden in a staff line for part of its way is read whole', () => {
  const m = firstBar({ items: [note(6, 0, { curveTo: 3, curveAbove: true }), note(4, .3), note(3, .62), note(6, .95)] });
  assert.equal(m.notes, 'B4/q( G4/q F4/q B4/q)');
});

test('part of a slur does not tie the two notes of one pitch it begins with', () => {
  const m = firstBar({ items: [note(7, 0, { curveTo: 2, curveAbove: true }), note(7, .3), note(5, .65), note(4, .95)] });
  assert.equal(m.notes, 'C5/q( C5/q A4/q) G4/q');
});

test('a curve with a note at one end only is left out and warned about', () => {
  const m = firstBar({ items: [note(1, 0, { curveTo: 2, curveAbove: false }), note(3, .35), { kind: 'rest', dur: 'q', at: .7 }, note(5, .95)] });
  assert.equal(m.notes, 'D4/q F4/q 0/q A4/q');
  assert.ok(m.warnings.includes('a curve here is in no tie or slur, check it'));
});
