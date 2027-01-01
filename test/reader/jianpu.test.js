// The jianpu reader on made-up pages drawn in code.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readJianpu } from '../../src/reader/jianpu.js';
import { jianpuPage, jianpuMarksPage, jianpuDoubtPage, jianpuKeyPage } from '../../tools/drawn.js';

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
  assert.ok(right.length >= 15);
  assert.deepEqual(right.filter(m => m.warnings.includes('low digit confidence')), []);
});
