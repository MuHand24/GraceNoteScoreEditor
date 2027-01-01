import test from 'node:test';
import assert from 'node:assert/strict';
import { keepPicked, pickRange, pickState, pickAll, pickText, plannedCount } from '../../src/ui/logic.js';
import { addSongsToWeek, deleteInTurn, addedText } from '../../src/ui/songs.js';
import { blankScore } from '../../src/core/score.js';

const songs = (...ids) => ids.map(id => ({ id, title: `歌 ${id}` }));
const fault = code => Object.assign(new Error(code), { code });
const tick = () => new Promise(go => setTimeout(go));

test('picks outlast a refresh, without the songs that are gone', () => {
  assert.deepEqual([...keepPicked(new Set(['a', 'x', 'c']), songs('c', 'b', 'a'))].sort(), ['a', 'c']);
});

test('a range goes either way, and is one song when it has no start on screen', () => {
  const shown = ['a', 'b', 'c', 'd'];
  assert.deepEqual(pickRange(shown, 'b', 'd'), ['b', 'c', 'd']);
  assert.deepEqual(pickRange(shown, 'c', 'a'), ['a', 'b', 'c']);
  assert.deepEqual(pickRange(shown, null, 'c'), ['c']);
  assert.deepEqual(pickRange(shown, 'hidden', 'c'), ['c']);
});

test('picked songs the search hides are counted and told', () => {
  const picked = new Set(['a', 'b', 'c']);
  assert.deepEqual(pickState(picked, ['a', 'd']), { count: 3, hidden: 2, all: false });
  assert.equal(pickText(pickState(picked, ['a', 'd'])), '已選 3 首，其中 2 首不在目前的搜尋結果');
  assert.equal(pickText(pickState(picked, ['a', 'b', 'c'])), '已選 3 首');
  assert.equal(pickText(pickState(picked, [])), '已選 3 首，都不在目前的搜尋結果');
  assert.equal(pickText(pickState(new Set(), ['a'])), '已選 0 首');
});

test('全選 keeps the hidden picks, 全部取消 drops them too', () => {
  const all = pickAll(new Set(['x']), ['a', 'b']);
  assert.deepEqual([...all].sort(), ['a', 'b', 'x']);
  assert.equal(pickState(all, ['a', 'b']).all, true);
  assert.equal(pickAll(all, ['a', 'b']).size, 0);
  // nothing found: there is nothing to pick, but the hidden picks can be dropped
  assert.equal(pickState(new Set(), []).all, false);
  assert.equal(pickAll(new Set(['x']), []).size, 0);
});

test('songs in a week from today on are counted once each', () => {
  const week = (date, ...ids) => ({ date, items: ids.map(songId => ({ songId })) });
  const weeks = [week('2027-01-03', 'a'), week('2027-01-10', 'b', 'c'), week('2027-01-17', 'b')];
  assert.equal(plannedCount(weeks, ['a', 'b', 'd'], '2027-01-10'), 1);
  assert.equal(plannedCount(weeks, ['a', 'b', 'd'], '2027-01-03'), 2);
});

/** `fail`: id -> error. Counts how many deletions run at once. */
function library(ids, fail = {}) {
  let there = [...ids], now = 0;
  const ctx = {
    user: { email: 'one@example.org' }, asked: [], most: 0, lists: 0,
    get left() { return there; },
    drop(id) { there = there.filter(x => x !== id); },
    store: {
      async deleteSong(id) {
        ctx.asked.push(id);
        ctx.most = Math.max(ctx.most, ++now);
        await tick();
        now--;
        if (fail[id]) throw fail[id];
        ctx.drop(id);
      },
      async listSongs() { ctx.lists++; return songs(...there); },
    },
  };
  return ctx;
}
const idsOf = list => list.map(s => s.id);

test('songs are deleted one after another, with progress', async () => {
  const ctx = library(['a', 'b', 'c']), steps = [];
  const r = await deleteInTurn(ctx, songs('a', 'b', 'c'), {}, { onSong: n => steps.push(n), onDone: s => steps.push(s.id) });
  assert.deepEqual(steps, [1, 'a', 2, 'b', 3, 'c']);
  assert.deepEqual([idsOf(r.done), r.failed, r.ended], [['a', 'b', 'c'], [], null]);
  assert.equal(ctx.most, 1);
  assert.equal(ctx.lists, 0);
});

test('stopping lets the song under way finish and begins no other', async () => {
  const ctx = library(['a', 'b', 'c']), job = {};
  const r = await deleteInTurn(ctx, songs('a', 'b', 'c'), job, { onSong: n => { if (n === 2) job.stopped = true; } });
  assert.deepEqual(idsOf(r.done), ['a', 'b']);
  assert.deepEqual(ctx.left, ['c']);
});

test('a failure does not stop the rest, and a song already gone counts as done', async () => {
  const ctx = library(['a', 'b', 'c'], { a: fault('network'), b: fault('bad') });
  ctx.drop('b');
  const r = await deleteInTurn(ctx, songs('a', 'b', 'c'));
  assert.deepEqual(idsOf(r.done).sort(), ['b', 'c']);
  assert.deepEqual(r.failed.map(f => [f.song.id, f.error.code]), [['a', 'network']]);
});

test('failures stay failures when the list cannot be read either', async () => {
  const ctx = library(['a'], { a: fault('network') });
  ctx.store.listSongs = async () => { throw fault('network'); };
  assert.equal((await deleteInTurn(ctx, songs('a'))).failed.length, 1);
});

test('a lost session or membership ends it', async () => {
  for (const code of ['auth', 'forbidden']) {
    const ctx = library(['a', 'b', 'c'], { b: fault(code) });
    const r = await deleteInTurn(ctx, songs('a', 'b', 'c'));
    assert.deepEqual(ctx.asked, ['a', 'b']);
    assert.deepEqual([idsOf(r.done), r.failed, r.ended.code], [['a'], [], code]);
  }
});

test('nothing more is deleted after signing out, nor under another account', async () => {
  for (const next of [null, { email: 'two@example.org' }]) {
    const ctx = library(['a', 'b']);
    await deleteInTurn(ctx, songs('a', 'b'), {}, { onDone: () => { ctx.user = next; } });
    assert.deepEqual(ctx.asked, ['a']);
  }
});

/** A store with one empty week; `load(id)` runs while a song is being fetched. */
function planner(load = tick) {
  const store = {
    saves: [], now: 0, most: 0, asked: 0,
    async getSong(id) {
      store.asked++;
      store.most = Math.max(store.most, ++store.now);
      try { await load(id); } finally { store.now--; }
      return { score: blankScore({ id, title: id }) };
    },
    async listWeeks() { return [{ date: '2027-01-03', items: [], rev: 1 }]; },
    async saveWeek(week) { store.saves.push(week); return week; },
  };
  return store;
}
const many = Array.from({ length: 11 }, (_, i) => `s${i}`);

test('several songs: four requests at a time, one save, in the order given', async () => {
  const store = planner(id => new Promise(go => setTimeout(go, id === 's0' ? 20 : 1)));
  assert.deepEqual(await addSongsToWeek({ store }, '2027-01-03', many), { added: 11 });
  assert.equal(store.most, 4);
  assert.equal(store.saves.length, 1);
  assert.deepEqual(store.saves[0].items.map(i => i.songId), many);
});

test('one song that cannot be loaded: nothing is added, and the error tells which', async () => {
  const store = planner(async id => { await tick(); if (id === 's2') throw fault('bad'); });
  await assert.rejects(addSongsToWeek({ store }, '2027-01-03', many), { code: 'bad', songId: 's2' });
  await tick();
  assert.equal(store.saves.length, 0);
  assert.ok(store.asked < many.length);
});

test('signing out while the songs are loaded: the week is not saved', async () => {
  const ctx = { user: { email: 'one@example.org' } };
  ctx.store = planner(async id => { await tick(); if (id === 's5') ctx.user = { email: 'two@example.org' }; });
  await assert.rejects(addSongsToWeek(ctx, '2027-01-03', many), { code: 'left' });
  assert.equal(ctx.store.saves.length, 0);
});

test('what is said after adding', () => {
  assert.equal(addedText('2027-01-03', 1, 1), '已加入 1 月 3 日');
  assert.equal(addedText('2027-01-03', 0, 1), '這週已經有這首歌');
  assert.equal(addedText('2027-01-03', 5, 5), '已加入 1 月 3 日：5 首');
  assert.equal(addedText('2027-01-03', 3, 5), '已加入 1 月 3 日：3 首，另外 2 首原本就有');
  assert.equal(addedText('2027-01-03', 0, 5), '1 月 3 日已經有這 5 首歌了');
});
