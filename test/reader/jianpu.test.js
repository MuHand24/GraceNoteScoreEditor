// The jianpu reader on made-up pages drawn in code.
import test from 'node:test';
import { drawProceduralDigit } from '../../tools/challenge-draw.js';
import assert from 'node:assert/strict';
import { readJianpu, upright } from '../../src/reader/jianpu.js';
import { staffPage, jianpuPage, jianpuMarksPage, jianpuDoubtPage, jianpuKeyPage, jianpuSheet } from '../../tools/drawn.js';

const { image, measures } = jianpuMarksPage();
const read = readJianpu(image);

test('a slanted 3 in the gap of a curve marks a triplet, and the curve beside it stays a tie', () => {
  assert.equal(read.measures[0]?.notes, measures[0]);
});

test('a note held over a line break is tied to the dashes that open the next row', () => {
  assert.deepEqual(read.measures.slice(1, 3).map(m => m.notes), measures.slice(1, 3));
  assert.ok(!read.measures[2].warnings.includes('dash without a note in this measure'));
});

test('curves never share a note, and lettering below a note is no underline or octave dot', () => {
  assert.equal(read.measures[3]?.notes, measures[3]);
  assert.ok(read.measures[3].warnings.includes('a curve here could not be read'));
  assert.equal(read.measures.length, measures.length);
});

test('a 3 that is not clearly read counts where the measure is right only with it', () => {
  const doubt = jianpuDoubtPage(), [needed, spare] = readJianpu(doubt.image).measures;
  assert.equal(needed.notes, doubt.measures[0]);
  assert.deepEqual(needed.warnings, []);
  // right without it: no triplet is made of it, and the doubt is said
  assert.equal(spare.notes, doubt.measures[1]);
  assert.deepEqual(spare.warnings, ['a triplet may be marked here']);
});

test('the key is read from "Key: X", and a longer word after the colon is no key', () => {
  for (const letter of ['C', 'G']) assert.equal(readJianpu(jianpuKeyPage(letter).image).key, letter);
  assert.equal(readJianpu(jianpuKeyPage('C', { more: true }).image).key, null);
});

test('figures of a face the reader knows less well are not doubted when the page agrees with itself', () => {
  const page = jianpuPage({ slant: .1 }), read = readJianpu(page.image);
  const right = read.measures.filter((m, i) => m.notes === page.measures[i]);
  assert.equal(right.length, page.measures.length);
  // (a leaning 7 matches so badly that it stays doubted)
  assert.deepEqual(right.filter(m => !m.notes.includes('7/') && m.warnings.includes('low digit confidence')), []);
});

const notesOf = image => readJianpu(image).measures.map(m => m.notes);
const plain = ['1', '2', '3', '4', '|']; // enough bars of four to fix the time

test('a doubtful 3 that overlaps a sure triplet undoes nothing of it', () => {
  const image = jianpuSheet([['5', '3', '5', '4', '2', '|', ...plain, ...plain]], [[0, 0, 1.9, 0], [0, 2.1, 4, .45]]);
  assert.equal(notesOf(image)[0], '5/q*3 3/q*3 5/q*3 4/q 2/q');
});

test('dashes before and after a barline at the start of a row all hold the note on', () => {
  const image = jianpuSheet([['1', '2', '3', '4', '|', ...plain], ['-', '-', '|', '-', '4', '4', '4', '|', ...plain]]);
  assert.deepEqual(notesOf(image).slice(1, 4), ['1/q 2/q 3/q 4/q~', '4/h~', '4/q 4/q 4/q 4/q']);
});

test('a held note takes no accidental with it into the next bar', () => {
  const image = jianpuSheet([['1', '2', '3', '#4', '|'], ['-', '-', '4', '4', '|', ...plain]]);
  assert.deepEqual(notesOf(image).slice(0, 2), ['1/q 2/q 3/q #4/q~', '4/h 4/q 4/q']);
});

test('a tie drawn only up to its later note still holds a sharp over the barline', () => {
  const image = jianpuSheet([['1', '2', '3', '#4', '|', '4', '4', '4', '4', '|', ...plain]], [[0, 3.42, 5]]);
  assert.equal(notesOf(image)[0], '1/q 2/q 3/q #4/q~');
});

test('4 and #4 under one curve are a slur, not a chain of ties', () => {
  const image = jianpuSheet([['4', '#4', '4', '5', '|', ...plain, ...plain]], [[0, 0, 2]]);
  assert.equal(notesOf(image)[0], '4/q( #4/q 4/q) 5/q');
});

test('a figure leaning over the edge of the picture does not wrap into the next row', () => {
  const W = 20, c = { x0: 17, x1: 20, y0: 0, y1: 10, pixels: Array.from({ length: 10 }, (_, y) => y * W + 19) };
  const u = upright(c, W, .5);
  assert.ok(u.pixels.every(p => p % W >= u.x0 && p % W < u.x1));
  assert.deepEqual([...u.pixels].map(p => (p / W) | 0), [...Array(10).keys()]);
});

test('a page in a typeface unlike the shapes the reader knows is read by its rows of figures', () => {
  const rows = [['1', '2', '3', '4', '|', '5', '6', '7', '1', '|'], ['6', '5', '4', '3', '|', '2', '5', '6', '4', '|'], ['5', '6', '4', '2', '|', '3', '7', '6', '5', '|']];
  const measures = readJianpu(jianpuSheet(rows, [], { face: drawProceduralDigit })).measures;
  assert.deepEqual(measures.map(m => m.notes), rows.flatMap(row => row.join(' ').split('|').slice(0, -1).map(bar => bar.trim().split(' ').map(d => `${d}/q`).join(' '))));
});

test('a blank page and a staff page are no jianpu', () => {
  const blank = { width: 1200, height: 900, data: new Uint8Array(1200 * 900).fill(255) };
  assert.deepEqual(readJianpu(blank).measures, []);
  assert.deepEqual(readJianpu(staffPage().image).measures, []);
});

test('a printed 6/8 or 9/8 is read, above the music or inside the first row', () => {
  const row = ['1', '2', '3', '4', '5', '6', '|', '1', '2', '3', '4', '5', '6', '|'];
  for (const sign of [['6', '8'], ['9', '8']]) for (const inRow of [false, true]) {
    const read = readJianpu(jianpuSheet([row], [], { time: { sign, inRow } }));
    assert.equal(read.time, sign.join('/'), `${sign} ${inRow}`);
    assert.equal(read.measures.length, 2);
  }
});

test('with no time printed, three beats are 6/8 or 3/4 as the underlines join them, else 3/4 and said so', () => {
  const six = ['1', '2', '3', '4', '5', '6', '|', '1', '2', '3', '4', '5', '6', '|'];
  const halves = [[0, 0, 2], [0, 3, 5], [0, 7, 9], [0, 10, 12]], pairs = [[0, 0, 1], [0, 2, 3], [0, 4, 5], [0, 7, 8], [0, 9, 10], [0, 11, 12]];
  for (const [joins, time] of [[halves, '6/8'], [pairs, '3/4']]) {
    const read = readJianpu(jianpuSheet([six], [], { joins }));
    assert.equal(read.time, time);
    assert.equal(read.warnings, undefined);
  }
  const plain = readJianpu(jianpuSheet([['1', '2', '3', '|', '4', '5', '6', '|']]));
  assert.equal(plain.time, '3/4');
  assert.deepEqual(plain.warnings, ['time signature not read, assuming 3/4']);
});
