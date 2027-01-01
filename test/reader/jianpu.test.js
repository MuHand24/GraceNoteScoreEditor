// The jianpu reader on made-up pages drawn in code.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readJianpu } from '../../src/reader/jianpu.js';
import { jianpuMarksPage } from '../../tools/drawn.js';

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
