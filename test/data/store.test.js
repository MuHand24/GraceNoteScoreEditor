import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createStore, StoreError } from '../../src/data/store.js';
import { blankScore, newMeasure, newNote } from '../../src/core/score.js';
import { createBackend, OWNER, CLIENT_ID } from './gas.js';

function memoryDb() {
  const data = new Map();
  const table = s => data.get(s) ?? data.set(s, new Map()).get(s);
  return {
    get: async (s, k) => structuredClone(table(s).get(k)),
    all: async s => structuredClone([...table(s).values()]),
    update: async (s, k, fn) => {
      const next = fn(structuredClone(table(s).get(k)));
      if (next === null) table(s).delete(k); else table(s).set(k, next);
      return structuredClone(next);
    },
  };
}

function memoryStorage() {
  const m = new Map();
  return { getItem: k => m.get(k) ?? null, setItem: (k, v) => m.set(k, v), removeItem: k => m.delete(k) };
}

async function remote() {
  const backend = createBackend();
  const sent = [];
  const fetch = async (url, options) => {
    sent.push({ url, options });
    const answer = backend.post(options.body);
    return { ok: true, json: async () => answer };
  };
  const storage = memoryStorage();
  const store = createStore({ apiUrl: 'https://script.example.com/exec', clientId: CLIENT_ID }, { fetch, storage });
  await store.signIn(backend.idToken(OWNER));
  return { store, backend, storage, sent, fetch };
}

const rejects = (promise, code) => assert.rejects(promise, e => e instanceof StoreError && e.code === code);
const tune = () => blankScore({ title: 'Test Tune', key: 'G', time: '3/4', tempo: 90 });

for (const [name, make] of [['local', async () => createStore({ apiUrl: '', clientId: '' }, { db: memoryDb() })], ['remote', async () => (await remote()).store]]) {
  test(`${name}: songs, revisions, originals and weeks`, async () => {
    const store = await make();
    const score = tune();
    const meta = await store.saveSong(score);
    assert.deepEqual([meta.id, meta.rev, meta.chars, meta.key, meta.time, meta.tempo], [score.id, 1, 8, 'G', '3/4', 90]);
    await rejects(store.saveSong(score), 'conflict');
    await rejects(store.saveSong(score, { rev: 5 }), 'conflict');
    assert.equal((await store.saveSong(score, { rev: 1 })).rev, 2);
    assert.equal((await store.renameSong(score.id, 'Other')).title, 'Other');
    assert.equal((await store.getSong(score.id)).score.title, 'Other');
    await rejects(store.getSong('missing'), 'bad');

    await store.putOriginal(score.id, 1, new Blob(['second'], { type: 'image/png' }));
    await store.putOriginal(score.id, 0, new Blob(['first'], { type: 'image/png' }));
    const originals = await store.getOriginals(score.id);
    assert.deepEqual(await Promise.all(originals.map(b => b.text())), ['first', 'second']);
    assert.equal(originals[0].type, 'image/png');

    const week = await store.saveWeek({ date: '2027-01-03', items: [{ songId: score.id, title: 'Other', key: 'A', order: ['V1'], tempo: 80 }] });
    assert.equal(week.rev, 1);
    await rejects(store.saveWeek({ ...week, rev: 0 }), 'conflict');
    assert.equal((await store.saveWeek(week)).rev, 2);
    assert.equal((await store.listWeeks()).length, 1);
    assert.equal((await store.listSongs())[0].lastUsed, '2027-01-03');
    await store.deleteWeek('2027-01-03');
    assert.equal((await store.listSongs())[0].lastUsed, null);

    await store.deleteSong(score.id);
    assert.deepEqual(await store.listSongs(), []);
    await rejects(store.saveSong(score, { rev: 3 }), 'conflict');
  });

  test(`${name}: getSong tidies invalid curves on load`, async () => {
    const store = await make();
    const dirty = {
      ...tune(),
      measures: [newMeasure({
        notes: [
          newNote({ p: { step: 'C', alter: 0, oct: 4 }, d: 'q', tie: true, slurStart: true }),
          newNote({ p: { step: 'D', alter: 0, oct: 4 }, d: 'q' }),
          newNote({ p: null, d: 'q', slurEnd: true }),
        ],
      })],
    };
    await store.saveSong(dirty);
    const loaded = (await store.getSong(dirty.id, { fresh: true })).score;
    assert.deepEqual(loaded.measures[0].notes.map(n => [n.tie, n.slurStart, n.slurEnd]), [
      [false, true, false],
      [false, false, true],
      [false, false, false],
    ]);
  });
}

test('local mode is a single admin without AI', async () => {
  const store = createStore({}, { db: memoryDb() });
  assert.equal((await store.restore()).role, 'admin');
  assert.deepEqual(store.capabilities, { ai: false, shared: false, review: false, log: false });
  await rejects(store.ask([], 'x'), 'bad');
  assert.deepEqual(await store.listRemoved(), []);
  await rejects(store.restoreSong('x'), 'bad');
  await rejects(store.purgeSong('x'), 'bad');
  assert.deepEqual(await store.listRemovedWeeks(), []);
  await rejects(store.setName('x'), 'bad');
  await rejects(store.exportData(), 'bad');
  await store.logExport({ format: 'pdf', songs: ['x'] });
});

test('remote: request shape, MusicXML sent, session kept and dropped', async () => {
  const { store, backend, storage, sent, fetch } = await remote();
  assert.equal(sent[0].options.headers['Content-Type'], 'text/plain;charset=utf-8');
  assert.equal(sent[0].options.redirect, 'follow');
  assert.deepEqual([store.capabilities.ai, store.capabilities.shared], [false, true]);
  await store.saveSong(tune());
  const body = JSON.parse(sent.at(-1).options.body);
  assert.ok(body.musicxml.startsWith('<') && body.score.measures.length);

  const again = createStore({ apiUrl: 'https://script.example.com/exec', clientId: CLIENT_ID }, { fetch, storage });
  assert.equal((await again.restore()).email, OWNER);

  backend.properties.set('HMAC_SECRET', 'rotated');
  await rejects(store.listSongs({ fresh: true }), 'auth');
  assert.equal(store.user, null);
  assert.equal(storage.getItem('gnse.session'), null);
  assert.equal(await again.restore(), null);
});

test('remote: members, AI and network errors', async () => {
  const { store, backend } = await remote();
  await store.saveMember({ email: 'a@example.com', role: 'member' });
  assert.equal((await store.listMembers()).length, 2);
  await store.removeMember('a@example.com');
  backend.properties.set('GEMINI_API_KEY', 'k');
  assert.equal(await store.ask([{ mimeType: 'image/png', data: 'AAAA' }], 'p'), '{"ok":1}');
  const offline = createStore({ apiUrl: 'https://script.example.com/exec', clientId: CLIENT_ID },
    { fetch: async () => { throw new TypeError('offline'); }, storage: memoryStorage() });
  await rejects(offline.signIn('a.b.c'), 'network');
});

const hanging = () => {
  const storage = memoryStorage();
  storage.setItem('gnse.session', 's');
  // like fetch: it settles only when its signal aborts, also while the body is read
  const until = signal => new Promise((_, no) => signal.addEventListener('abort', () => no(signal.reason), { once: true }));
  const make = fetch => createStore({ apiUrl: 'https://script.example.com/exec', clientId: CLIENT_ID }, { fetch, storage });
  return {
    headers: make((url, { signal }) => until(signal)),
    body: make(async (url, { signal }) => ({ ok: true, json: () => until(signal) })),
  };
};

test('remote: a request that takes too long ends with timeout, also while the body is read', async () => {
  const { headers, body } = hanging();
  await rejects(headers.ask([], 'p', { timeout: 5 }), 'timeout');
  await rejects(body.ask([], 'p', { timeout: 5 }), 'timeout');
});

test('remote: the caller\'s abort is told apart from a network error', async () => {
  const { headers } = hanging();
  const stop = new AbortController();
  const asked = headers.ask([], 'p', { signal: stop.signal });
  stop.abort();
  await assert.rejects(asked, e => e.name === 'AbortError' && !(e instanceof StoreError));
  await assert.rejects(headers.ask([], 'p', { signal: stop.signal }), { name: 'AbortError' });
});
