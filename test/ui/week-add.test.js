import test from 'node:test';
import assert from 'node:assert/strict';
import { addSongsToWeek, changeWeek, isAdding, isAddingTo, onAdding } from '../../src/ui/songs.js';
import { blankScore } from '../../src/core/score.js';

const DATE = '2027-01-03';
const item = id => ({ songId: id, title: id, key: 'C', order: [], tempo: null });

/** Weeks with revisions like the real stores. `conflicts` saves find that someone else has just saved. */
function fakeStore({ items = [item('a')], conflicts = 0, getSong } = {}) {
  let week = { date: DATE, items, rev: 1 };
  const store = {
    saves: 0,
    get week() { return week; },
    delete() { week = null; },
    async getSong(id) { await getSong?.(store); return { score: blankScore({ id, title: id }) }; },
    async listWeeks() { return week ? [structuredClone(week)] : []; },
    async saveWeek(next) {
      store.saves++;
      if (conflicts > 0) {
        conflicts--;
        week = { ...week, items: [...week.items, item('theirs')], rev: week.rev + 1 };
      }
      if ((next.rev || 0) !== (week?.rev ?? 0)) throw Object.assign(new Error('衝突'), { code: 'conflict' });
      week = structuredClone({ ...next, rev: next.rev + 1 });
      return structuredClone(week);
    },
  };
  return store;
}
const ids = store => store.week.items.map(i => i.songId);

test('adds what is not in the week yet, once', async () => {
  const store = fakeStore();
  assert.deepEqual(await addSongsToWeek({ store }, DATE, ['a', 'b']), { added: 1 });
  assert.deepEqual(ids(store), ['a', 'b']);
  assert.deepEqual(await addSongsToWeek({ store }, DATE, ['b']), { added: 0 });
  assert.equal(store.saves, 1);
});

test('a week deleted while the songs were fetched stays deleted', async () => {
  const store = fakeStore({ getSong: s => s.delete() });
  assert.equal(await addSongsToWeek({ store }, DATE, ['b']), null);
  assert.equal(store.week, null);
  assert.equal(store.saves, 0);
});

test('a week offered as new is made', async () => {
  const store = fakeStore();
  store.delete();
  assert.deepEqual(await addSongsToWeek({ store }, DATE, ['b'], { create: true }), { added: 1 });
  assert.deepEqual(ids(store), ['b']);
});

test('one conflict is tried again on the newer week, a second is reported', async () => {
  const once = fakeStore({ conflicts: 1 });
  await addSongsToWeek({ store: once }, DATE, ['b']);
  assert.deepEqual(ids(once), ['a', 'theirs', 'b']);

  const twice = fakeStore({ conflicts: 2 });
  await assert.rejects(addSongsToWeek({ store: twice }, DATE, ['b']), { code: 'conflict' });
  assert.ok(!ids(twice).includes('b'));
});

test('a change and an add under way at the same time both stay, without a conflict', async () => {
  const store = fakeStore({ items: [item('a'), item('b')] });
  const adding = addSongsToWeek({ store }, DATE, ['c']);
  const changing = changeWeek(store, DATE, list => list.map(x => x.songId === 'a' ? { ...x, key: 'D' } : x));
  await Promise.all([adding, changing]);
  assert.deepEqual(ids(store), ['a', 'b', 'c']);
  assert.equal(store.week.items[0].key, 'D');
  assert.equal(store.saves, 2);
});

test('screens are told what is on its way, also when it fails', async () => {
  const store = fakeStore({ getSong: () => { throw new Error('沒有'); } });
  const seen = [];
  const off = onAdding(() => seen.push([isAdding('b'), isAddingTo(DATE), isAddingTo('2027-01-10')]));
  await assert.rejects(addSongsToWeek({ store }, DATE, ['b']));
  off();
  assert.deepEqual(seen, [[true, true, false], [false, false, false]]);
});
