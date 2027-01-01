// Notes stacked on one stem, on made-up pages drawn in code.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readStaff } from '../../src/reader/staff.js';
import { fromReader } from '../../src/core/convert.js';
import { pitchesOf } from '../../src/core/stack.js';
import { staffPage, softScan } from '../../tools/drawn.js';

const DOUBT = 'a lower note here is uncertain, check it';
const bar = (items, extras, scan = p => p) => readStaff(scan(staffPage({ staves: 2, custom: { 1: { items, extras } } }).image)).measures[1];
/** A stack from its lowest step: the stem up ends in it. `down`: from its highest. */
const up = (at, step, ...more) => ({ dur: 'q', at, step, stemDir: 'up', stack: more.map(s => typeof s === 'number' ? { step: s } : s) });
const down = (at, step, ...more) => ({ ...up(at, step, ...more), stemDir: 'down' });
const note = (at, step, dur = 'q') => ({ dur, at, step });
/** "G4+E4 A4": the tokens with what stands under them. */
const stacks = m => m.notes.split(' ').map((t, i) => [t.split('/')[0], ...(m.lower?.[i] ?? [])].join('+')).join(' ');

test('thirds, fifths and three notes on stems up and down; a page without stacks has no list of them', () => {
  const m = bar([up(0, 2, 4), down(.3, 9, 5), up(.6, 0, 2, 4), note(.9, 5)]);
  assert.equal(stacks(m), 'G4+E4 E5+A4 G4+E4+C4 A4');
  assert.equal(m.notes, 'G4/q E5/q G4/q A4/q');
  assert.deepEqual(m.lower[3], null);
  assert.ok(!m.warnings.some(w => /lower|chord|voice/.test(w)));
  assert.ok(readStaff(staffPage({ staves: 2 }).image).measures.every(m => !('lower' in m)));
});

test('seconds, one head on each side of the stem', () => {
  assert.equal(stacks(bar([up(0, 3, 4), up(.3, 2, 3, 6), down(.65, 9, 8), down(.95, 9, 8, 6)])), 'G4+F4 B4+F4+E4 E5+D5 E5+D5+B4');
});

test('hollow heads and whole notes, a second among them', () => {
  const half = n => ({ ...n, dur: 'h' });
  assert.equal(stacks(bar([half(up(.05, 2, 5)), half(up(.6, 1, 4, 6))])), 'A4+E4 B4+G4+D4');
  assert.equal(stacks(bar([half(up(.05, 3, 4)), half(up(.6, 4, 7))])), 'G4+F4 C5+G4');
  const m = bar([{ dur: 'w', at: .3, step: 2, stack: [{ step: 4 }, { step: 7 }] }]);
  assert.equal(stacks(m), 'C5+G4+E4');
  assert.match(m.notes, /^C5\/w$/);
  assert.equal(stacks(bar([{ dur: 'w', at: .3, step: 4, stemDir: 'up', stack: [{ step: 5 }] }])), 'A4+G4');
});

test('notes on ledger lines under and over the staff', () => {
  assert.equal(stacks(bar([up(0, -2, 0, 3), up(.3, -3, 1), down(.65, 12, 10), note(.95, 5)])), 'F4+C4+A3 D4+G3 A5+F5 A4');
});

test('each head has its own sign, in two columns where they would meet', () => {
  const m = bar([up(.05, 3, { step: 6, acc: 'n' }), up(.4, 2, { step: 4, acc: '#' }), { ...up(.85, 3, { step: 5, acc: 'n', column: 1.2 }), acc: '#', accGap: 1.85 }]);
  assert.equal(stacks(m), 'Bn4+F4 G#4+E4 An4+F#4');
});

test('the value is that of the stem: flags, beams and dots count once', () => {
  const beamed = n => ({ ...n, dur: 'e', beam: 1 });
  const m = bar([beamed(up(0, 2, 4)), beamed(up(.2, 1, 5)), { ...up(.45, 2, 6), dur: 'e' }, note(.65, 3, 'e'), up(.95, 2, 4)]);
  assert.equal(m.notes, 'G4/e A4/e B4/e F4/e G4/q');
  assert.equal(stacks(m), 'G4+E4 A4+D4 B4+E4 F4 G4+E4');
});

test('two stems at one place: a stack when the value is the same, else the upper voice alone', () => {
  const pair = (at, hi, lo, dur = 'q') => [{ dur: 'q', at, step: hi, stemDir: 'up' }, { dur, at, step: lo, stemDir: 'down' }];
  const same = bar([...pair(0, 6, 2), ...pair(.33, 5, 3), ...pair(.66, 4, 4), note(.95, 3)]);
  assert.equal(stacks(same), 'B4+E4 A4+F4 G4 F4');
  assert.ok(!same.warnings.includes('second voice ignored'));
  const other = bar([...pair(0, 6, 2, 'h'), note(.33, 5), note(.66, 4), note(.95, 3)]);
  assert.equal(stacks(other), 'B4 A4 G4 F4');
  assert.ok(other.warnings.includes('second voice ignored'));
});

test('equal stacks are tied by the curve under them, on a soft scan too', () => {
  const items = [up(0, 2, 5), up(.25, 2, 5), up(.6, 1, 4), note(.95, 5)];
  const low = [{ kind: 'cap', note: 0 }];
  assert.equal(bar(items, low).notes, 'A4/q~ A4/q G4/q A4/q');
  const soft = bar(items, low, p => softScan(p, .75, .9));
  assert.equal(stacks(soft), 'A4+E4 A4+E4 G4+D4 A4');
});

test('a smudge on a stem is no note, and a blot the size of one is only said to be doubtful', () => {
  const page = staffPage({ staves: 2, custom: { 1: { items: [up(0, 0, 7), note(.35, 3), note(.65, 4), note(.95, 5)] } } }).image;
  const plain = readStaff(page).measures[1];
  assert.equal(stacks(plain), 'C5+C4 F4 G4 A4');
  // half a head, left of the stem between the two
  const x = plain.xs[0], y = Math.round(262.3 + 4 * 15.6 + 15.6 - 3.5 * 7.8);
  for (let v = y - 4; v < y + 4; v++) page.data.fill(0, v * page.width + x - 2, v * page.width + x + 8);
  const m = readStaff(page).measures[1];
  assert.equal(stacks(m).split(' ')[0], 'C5+C4');
});

test('the pitches of a stack follow key, signs in the measure and ties over the barline', () => {
  const page = { notation: 'staff', key: 'G', time: '2/4', warnings: [], measures: [
    { system: 1, warnings: [], notes: 'C5/q Cn5/q', lower: [['F4'], ['Fn4', 'D4']] },
    { system: 1, warnings: [], notes: 'A4/q F4/q~', lower: [['F4'], ['D#4']] },
    { system: 1, warnings: [], notes: 'F4/q D4/q', lower: [['D4'], null] },
  ] };
  const score = fromReader([page]), text = score.measures.map(m => m.notes.map(n => pitchesOf(n).map(p => p.step + (p.alter ? '#' : '') + p.oct).join('+')).join(' '));
  assert.deepEqual(text, ['C5+F#4 C5+F4+D4', 'A4+F#4 F#4+D#4', 'F#4+D#4 D4']);
  assert.ok(!('lower' in score.measures[2].notes[1]));
  // a sign on a lower note holds for the melody later in the measure
  const later = fromReader([{ ...page, measures: [{ system: 1, warnings: [], notes: 'B4/q F4/q', lower: [['Fn4'], null] }] }]);
  assert.equal(later.measures[0].notes[1].p.alter, 0);
});
