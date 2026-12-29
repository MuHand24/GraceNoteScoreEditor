import test from 'node:test';
import assert from 'node:assert/strict';
import { blankScore, transposeScore } from '../../src/core/score.js';
import { toMusicXML, fromMusicXML } from '../../src/core/musicxml.js';
import { createLocalStore } from '../../src/data/local.js';
import { inWeek } from '../../src/ui/logic.js';

const moved = () => transposeScore({ ...blankScore({ title: 'Test', key: 'A' }), originalKey: 'A' }, 'B');

test('the original key survives transposing, weeks and MusicXML', () => {
  const score = moved();
  assert.deepEqual([score.key, score.originalKey], ['B', 'A']);
  const week = inWeek(score, { key: 'G' });
  assert.deepEqual([week.key, week.originalKey], ['G', 'A']);
  assert.equal(fromMusicXML(toMusicXML(score)).originalKey, 'A');
  assert.equal(fromMusicXML(toMusicXML(blankScore({ key: 'D' }))).originalKey, undefined);
});

test('the library key is the original one', async () => {
  const rows = new Map();
  const db = { get: async (s, k) => rows.get(k), all: async () => [], update: async (s, k, fn) => { const v = fn(rows.get(k)); rows.set(k, v); return v; } };
  const store = createLocalStore({ db });
  assert.equal((await store.saveSong(moved())).key, 'A');
  assert.equal((await store.saveSong(blankScore({ key: 'D' }))).key, 'D');
});
