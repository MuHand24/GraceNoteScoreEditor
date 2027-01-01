import { test } from 'node:test';
import assert from 'node:assert/strict';
import { atRisk, limit, readSize, saveNew, sharedLoader, uploadOriginals } from '../../src/import/queue.js';
import { createPool } from '../../src/ocr/pool.js';
import { StoreError } from '../../src/data/errors.js';

const tick = () => new Promise(r => setImmediate(r));
function gate() {
  let open, fail;
  const promise = new Promise((ok, no) => { open = ok; fail = no; });
  return { promise, open, fail };
}

test('limit: no more than n at once, first come first served', async () => {
  const slots = limit(2), started = [], gates = [gate(), gate(), gate(), gate()];
  const all = gates.map((g, i) => slots.run(() => { started.push(i); return g.promise; }));
  assert.deepEqual(started, [0, 1]);
  gates[1].open('b');
  await tick();
  assert.deepEqual(started, [0, 1, 2]);
  gates[0].fail(new Error('boom'));
  await assert.rejects(all[0], /boom/);
  assert.deepEqual(started, [0, 1, 2, 3]);
  gates[2].open(); gates[3].open();
  await Promise.all(all.slice(1));
  assert.ok(slots.idle);
});

test('limit: an aborted waiter leaves the line without taking or freeing a slot', async () => {
  const slots = limit(1), first = gate(), stop = new AbortController(), started = [];
  const a = slots.run(() => first.promise);
  const b = slots.run(() => started.push('b'), { signal: stop.signal });
  const c = slots.run(() => started.push('c'));
  stop.abort();
  await assert.rejects(b, { name: 'AbortError' });
  await tick();
  assert.deepEqual(started, []);
  first.open();
  await Promise.all([a, c]);
  assert.deepEqual(started, ['c']);
  await assert.rejects(slots.run(() => 1, { signal: stop.signal }), { name: 'AbortError' });
  assert.ok(slots.idle);
});

test('limit: a slot is free again when the caller gets the result', async () => {
  const slots = limit(1);
  await slots.run(async () => 1);
  assert.ok(slots.idle);
});

test('readSize follows cores, memory and device', () => {
  assert.equal(readSize({ cores: 16 }), 3);
  assert.equal(readSize({ cores: 4, memory: 8 }), 2);
  assert.equal(readSize({ cores: 2 }), 1);
  assert.equal(readSize({ cores: 16, memory: 4 }), 1);
  assert.equal(readSize({ cores: 8, phone: true }), 1);
});

test('saveNew: a try that timed out but arrived is taken as saved, not written again', async () => {
  const songs = new Map();
  let late = true;
  const store = {
    async saveSong(score) {
      if (songs.has(score.id)) throw new StoreError('conflict', 'x');
      songs.set(score.id, { id: score.id, title: score.title, rev: 1 });
      if (late) { late = false; throw new StoreError('timeout', 'x'); }
      return songs.get(score.id);
    },
    async getSong(id) {
      if (!songs.has(id)) throw new StoreError('bad', 'x');
      return { meta: songs.get(id) };
    },
  };
  const score = { id: 'abc', title: 'T' };
  await assert.rejects(saveNew(store, score), { code: 'timeout' });
  assert.equal((await saveNew(store, score)).rev, 1);
  assert.equal(songs.size, 1);
  // a conflict with no such song (the backend's lock is busy) stays an error
  const locked = { saveSong: async () => { throw new StoreError('conflict', 'busy'); }, getSong: store.getSong };
  await assert.rejects(saveNew(locked, { id: 'other' }), { code: 'conflict' });
});

/* ---------- the OCR pool ---------- */

function fakes({ size = 2, stored = true } = {}) {
  const workers = [], state = { stored };
  const spawn = () => {
    const w = { sent: [], dead: false, postMessage: m => w.sent.push(m), terminate: () => { w.dead = true; } };
    const last = () => w.sent.at(-1).id;
    w.progress = () => w.onmessage({ data: { id: last(), progress: { done: .5 } } });
    w.done = result => w.onmessage({ data: { id: last(), result } });
    w.fail = () => w.onmessage({ data: { id: last(), error: 'bad page' } });
    workers.push(w);
    return w;
  };
  const pool = createPool({ size: () => size, spawn, isStored: async () => state.stored });
  return { pool, workers, state };
}

test('pool: workers are reused, and closed only when unused', async () => {
  const { pool, workers } = fakes();
  const a = pool.run({}), b = pool.run({}), c = pool.run({});
  await tick();
  assert.equal(workers.length, 2);
  workers[0].done('a');
  assert.equal(await a, 'a');
  await tick();
  assert.equal(workers[0].sent.length, 2);
  workers[1].done('b');
  await b;
  pool.close(); // c still runs
  assert.deepEqual(workers.map(w => w.dead), [false, false]);
  workers[0].done('c');
  await c;
  pool.close();
  assert.deepEqual(workers.map(w => w.dead), [true, true]);
});

test('pool: abort and failure take only their own worker', async () => {
  const { pool, workers } = fakes({ size: 3 });
  const stop = new AbortController();
  const a = pool.run({}, { signal: stop.signal }), b = pool.run({}), c = pool.run({});
  await tick();
  stop.abort();
  await assert.rejects(a, { name: 'AbortError' });
  workers[1].fail();
  await assert.rejects(b, /bad page/);
  assert.deepEqual(workers.map(w => w.dead), [true, true, false]);
  workers[2].done('c');
  assert.equal(await c, 'c');
});

test('pool: one worker downloads the model, the others wait until it is stored', async () => {
  const { pool, workers, state } = fakes({ stored: false });
  const a = pool.run({}), b = pool.run({});
  await tick();
  assert.equal(workers.length, 1);
  state.stored = true;
  workers[0].progress();
  await tick();
  assert.equal(workers.length, 2);
  workers[0].done(1); workers[1].done(2);
  assert.deepEqual(await Promise.all([a, b]), [1, 2]);
});

test('pool: if the first fails or the model cannot be kept, the next goes on alone; waiting can be aborted', async () => {
  const { pool, workers } = fakes({ stored: false });
  const stop = new AbortController();
  const a = pool.run({}), b = pool.run({}, { signal: stop.signal }), c = pool.run({}), d = pool.run({});
  await tick();
  stop.abort();
  await assert.rejects(b, { name: 'AbortError' });
  workers[0].fail();
  await assert.rejects(a, /bad page/);
  await tick();
  assert.equal(workers.length, 2);
  workers[1].done('c');
  assert.equal(await c, 'c');
  await tick();
  assert.equal(workers.length, 2); // still one at a time, and reused
  workers[1].done('d');
  assert.equal(await d, 'd');
});

function loader(n = 1) {
  const asked = [], answers = new Map();
  const load = sharedLoader(id => new Promise((ok, no) => { asked.push(id); answers.set(id, { ok, no }); }), n);
  return { load, asked, answer: id => answers.get(id).ok(`score ${id}`), refuse: id => answers.get(id).no(new Error('down')) };
}

test('sharedLoader: a free slot loads at once', async () => {
  const l = loader();
  const a = l.load('a', () => true);
  assert.deepEqual(l.asked, ['a']);
  l.answer('a');
  assert.equal(await a, 'score a');
});

test('sharedLoader: waits in line, and a second caller joins the one waiting', async () => {
  const l = loader();
  const a = l.load('a'), b = l.load('b'), again = l.load('b');
  assert.equal(again, b);
  assert.deepEqual(l.asked, ['a']);
  l.answer('a');
  await a;
  assert.deepEqual(l.asked, ['a', 'b']);
  l.answer('b');
  assert.deepEqual(await Promise.all([b, again]), ['score b', 'score b']);
});

test('sharedLoader: skipped when nobody wants it at its turn, loaded when one still does', async () => {
  const l = loader();
  let first = true;
  const a = l.load('a');
  const b = l.load('b', () => first), bToo = l.load('b', () => false);
  const c = l.load('c', () => false), cToo = l.load('c', () => true);
  first = false;
  const gone = Promise.all([assert.rejects(b, /no longer wanted/), assert.rejects(bToo, /no longer wanted/)]);
  l.answer('a');
  await a;
  await gone;
  await new Promise(done => setImmediate(done));
  assert.deepEqual(l.asked, ['a', 'c']);
  l.answer('c');
  assert.deepEqual(await Promise.all([c, cToo]), ['score c', 'score c']);
});

test('sharedLoader: an error reaches every caller and the next call asks again', async () => {
  const l = loader();
  const a = l.load('a'), b = l.load('b'), bToo = l.load('b');
  l.answer('a');
  await a;
  const failed = Promise.all([assert.rejects(b, /down/), assert.rejects(bToo, /down/)]);
  l.refuse('b');
  await failed;
  l.load('b');
  await new Promise(done => setImmediate(done));
  assert.deepEqual(l.asked, ['a', 'b', 'b']);
});

test('atRisk: under way, failed after reading, or originals left to upload; cancelled is not at risk', () => {
  assert.equal(atRisk({ state: 'waiting' }), true);
  assert.equal(atRisk({ state: 'working' }), true);
  assert.equal(atRisk({ state: 'failed', score: {} }), true);
  assert.equal(atRisk({ state: 'failed' }), false);
  assert.equal(atRisk({ state: 'cancelled', score: {} }), false);
  assert.equal(atRisk({ state: 'cancelled', score: null }), false);
  assert.equal(atRisk({ state: 'done', score: null }), false);
  assert.equal(atRisk({ state: 'done', score: null, originals: [] }), false);
  assert.equal(atRisk({ state: 'done', score: null, originals: [{ page: 1 }] }), true);
});

test('uploadOriginals: stops on first failure, reports remaining pages, retry sends only the rest', async () => {
  const pages = [{ page: 0, id: 'p0' }, { page: 1, id: 'p1' }, { page: 2, id: 'p2' }];
  const sent = [];
  const err = new StoreError('network', 'down');
  const first = await uploadOriginals(pages, async item => {
    sent.push(item.page);
    if (item.page === 1) throw err;
  });
  assert.deepEqual(sent, [0, 1]);
  assert.equal(first.error, err);
  assert.equal(first.aborted, false);
  assert.deepEqual(first.left, [pages[1], pages[2]]);
  assert.equal(pages.length, 3, 'input list is not mutated');

  sent.length = 0;
  const retry = await uploadOriginals(first.left, async item => { sent.push(item.page); });
  assert.deepEqual(sent, [1, 2]);
  assert.equal(retry.error, null);
  assert.equal(retry.aborted, false);
  assert.deepEqual(retry.left, []);
});

test('uploadOriginals: abort stops between pages and before sending after abort', async () => {
  const pages = [{ page: 0 }, { page: 1 }, { page: 2 }];
  const stop = new AbortController();
  const sent = [];
  const between = await uploadOriginals(pages, async item => {
    sent.push(item.page);
    if (item.page === 0) stop.abort();
  }, { signal: stop.signal });
  assert.deepEqual(sent, [0]);
  assert.equal(between.aborted, true);
  assert.equal(between.error, null);
  assert.deepEqual(between.left, [pages[1], pages[2]]);

  // already aborted before starting: sends nothing
  const sent2 = [];
  const pre = await uploadOriginals(pages, async item => { sent2.push(item.page); }, { signal: stop.signal });
  assert.deepEqual(sent2, []);
  assert.equal(pre.aborted, true);
  assert.equal(pre.error, null);
  assert.deepEqual(pre.left, pages);

  // abort while send is awaiting (send throws AbortError)
  const stop3 = new AbortController();
  const during = await uploadOriginals(pages, async item => {
    if (item.page === 1) { stop3.abort(); stop3.signal.throwIfAborted(); }
  }, { signal: stop3.signal });
  assert.equal(during.aborted, true);
  assert.equal(during.error, null);
  assert.deepEqual(during.left, [pages[1], pages[2]]);
});
