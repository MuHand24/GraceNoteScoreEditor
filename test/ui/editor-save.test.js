import test from 'node:test';
import assert from 'node:assert/strict';
import { entryIn, fieldChange, saveWeekEntry } from '../../src/ui/editor-save.js';

const DATE = '2027-01-03';
const item = (songId, key = 'C') => ({ songId, title: songId, key, order: ['V'], tempo: null });

function fakeStore(items, { conflicts = 0, theirs = w => w } = {}) {
  let week = items && { date: DATE, items, rev: 1 };
  const store = {
    saves: 0,
    get week() { return week; },
    async listWeeks() { return week ? [structuredClone(week)] : []; },
    async saveWeek(next) {
      store.saves++;
      if (conflicts > 0) {
        conflicts--;
        week = { ...week, items: theirs(week.items), rev: week.rev + 1 };
      }
      if (next.rev !== week.rev) throw Object.assign(new Error('衝突'), { code: 'conflict' });
      week = structuredClone({ ...next, rev: next.rev + 1 });
      return structuredClone(week);
    },
  };
  return store;
}

test('typed text changes a field only when it says something else', () => {
  const score = { title: '歌', tempo: 80 };
  assert.deepEqual(fieldChange(score, 'title', ' 新歌 '), { title: '新歌' });
  assert.equal(fieldChange(score, 'title', '歌 '), null);
  assert.equal(fieldChange(score, 'composer', ''), null);
  assert.deepEqual(fieldChange(score, 'tempo', '96'), { tempo: 96 });
  assert.equal(fieldChange(score, 'tempo', '80'), null);
  assert.deepEqual(fieldChange(score, 'tempo', '8'), { tempo: null });
  assert.equal(fieldChange({ tempo: null }, 'tempo', ''), null);
});

test('the entry being edited, else the first of the song', () => {
  const items = [item('a'), item('b'), item('a')];
  assert.equal(entryIn(items, 'a', 2), 2);
  assert.equal(entryIn(items, 'a', 1), 0);
  assert.equal(entryIn(items, 'c', 0), -1);
});

test('patches only this entry of the week as it is now, keeping what others changed', async () => {
  const store = fakeStore([item('a'), item('b')], { conflicts: 1, theirs: items => [item('c'), { ...items[1] }, { ...items[0], order: ['C'] }] });
  const done = await saveWeekEntry(store, DATE, { songId: 'a', index: 0, patch: { key: 'D' } });
  assert.equal(done.index, 2);
  assert.deepEqual(store.week.items.map(i => i.songId), ['c', 'b', 'a']);
  assert.deepEqual(done.week.items[2], { ...item('a', 'D'), order: ['C'] });
  assert.equal(done.week.rev, store.week.rev);
});

test('a song or week that is gone is not added back', async () => {
  const without = fakeStore([item('b')]);
  assert.equal(await saveWeekEntry(without, DATE, { songId: 'a', index: 0, patch: { key: 'D' } }), null);
  assert.equal(without.saves, 0);
  const deleted = fakeStore(null);
  assert.equal(await saveWeekEntry(deleted, DATE, { songId: 'a', index: 0, patch: { key: 'D' } }), null);
  assert.equal(deleted.saves, 0);
});
