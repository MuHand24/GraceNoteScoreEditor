import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createStore, StoreError } from '../../src/data/store.js';
import { blankScore, newMeasure, newNote } from '../../src/core/score.js';
import { createBackend, OWNER, CLIENT_ID } from './gas.js';

const config = { apiUrl: 'https://script.example.com/exec', clientId: CLIENT_ID };
const tick = () => new Promise(go => setTimeout(go, 5));
const rejects = (promise, code) => assert.rejects(promise, e => e instanceof StoreError && e.code === code);
const tune = (title = 'Test Tune') => blankScore({ title, key: 'G', time: '3/4', tempo: 90 });

function memoryStorage() {
  const m = new Map();
  return { getItem: k => m.get(k) ?? null, setItem: (k, v) => m.set(k, v), removeItem: k => m.delete(k) };
}

/** One backend, any number of devices. `held(action)` keeps the answers of that action until release(). */
function world() {
  const backend = createBackend();
  let time = 0;
  async function device({ signIn = true, storage = memoryStorage() } = {}) {
    const sent = [], holds = new Map();
    const d = {
      sent, storage, offline: false,
      count: action => sent.filter(a => a === action).length,
      /** The server answers now; the answer arrives at release(). */
      hold(action) {
        let release;
        holds.set(action, new Promise(go => { release = go; }));
        return () => { holds.delete(action); release(); };
      },
    };
    const fetch = async (url, options) => {
      const { action } = JSON.parse(options.body);
      sent.push(action);
      if (d.offline) throw new TypeError('offline');
      const answer = backend.post(options.body), held = holds.get(action);
      await held;
      return { ok: true, json: async () => answer };
    };
    d.store = createStore(config, { fetch, storage, now: () => time, idle: fn => setTimeout(fn) });
    if (signIn) {
      await d.store.signIn(backend.idToken(OWNER));
      await tick();
    }
    return d;
  }
  const seen = store => { const names = []; store.onChange(n => names.push(...n)); return names; };
  return { backend, device, seen, later: () => { time += 30_000; } };
}

test('a cached list costs no request; an old one is fetched behind the back and reported only when different', async () => {
  const w = world(), a = await w.device(), b = await w.device();
  const names = w.seen(a.store);
  await a.store.listSongs();
  await a.store.listSongs();
  assert.equal(a.count('listSongs'), 1); // the one asked for at sign-in
  w.later();
  await a.store.listSongs();
  await tick();
  assert.equal(a.count('listSongs'), 2);
  assert.deepEqual(names, []);
  await b.store.saveSong(tune());
  w.later();
  assert.deepEqual(await a.store.listSongs(), []); // at once, as it was
  await tick();
  assert.deepEqual(names, ['songs']);
  assert.equal((await a.store.listSongs()).length, 1);
});

test('calls at the same time share a request, and what is returned can be changed freely', async () => {
  const w = world(), a = await w.device(), score = tune();
  await a.store.saveSong(score);
  await a.store.saveWeek({ date: '2027-01-03', items: [], rev: 0 });
  const fresh = await w.device({ signIn: false, storage: a.storage });
  const [x, y] = await Promise.all([fresh.store.getSong(score.id), fresh.store.getSong(score.id)]);
  assert.equal(fresh.count('getSong'), 1);
  x.score.measures.length = 0;
  x.meta.title = 'no';
  assert.ok(y.score.measures.length);
  const weeks = await a.store.listWeeks();
  weeks[0].items.push({});
  weeks[0].rev = 99;
  assert.deepEqual(await a.store.listWeeks(), [{ date: '2027-01-03', items: [], rev: 1 }]);
});

test('a song is fetched again only when its revision moved; own writes fill the cache', async () => {
  const w = world(), a = await w.device(), b = await w.device(), score = tune();
  await a.store.saveSong(score);
  assert.equal((await a.store.getSong(score.id)).score.title, 'Test Tune');
  assert.equal((await a.store.listSongs())[0].rev, 1);
  assert.equal(a.count('getSong'), 0);
  await b.store.saveSong({ ...score, title: 'Theirs' }, { rev: 1 });
  w.later();
  await a.store.listSongs();
  await tick();
  assert.equal((await a.store.getSong(score.id)).score.title, 'Theirs');
  await a.store.getSong(score.id);
  assert.equal(a.count('getSong'), 1);
  assert.equal((await a.store.renameSong(score.id, 'Mine')).rev, 3);
  assert.equal((await a.store.getSong(score.id)).score.title, 'Mine');
  await a.store.deleteSong(score.id);
  assert.deepEqual(await a.store.listSongs(), []);
  // an admin can still look at it, until it is deleted for real
  assert.equal((await a.store.getSong(score.id)).score.title, 'Mine');
  await a.store.purgeSong(score.id);
  await rejects(a.store.getSong(score.id), 'bad');
});

test('a list asked for before a write does not overwrite it', async () => {
  const w = world(), a = await w.device();
  const release = a.hold('listSongs');
  w.later();
  await a.store.listSongs(); // old: refetch under way, holding the empty library
  await a.store.saveSong(tune());
  release();
  await tick();
  assert.equal((await a.store.listSongs()).length, 1);
});

test('saving a week updates weeks and lastUsed at once', async () => {
  const w = world(), a = await w.device(), score = tune();
  await a.store.saveSong(score);
  const week = await a.store.saveWeek({ date: '2027-01-03', items: [{ songId: score.id, title: 'T', key: 'A', order: [], tempo: 80 }], rev: 0 });
  assert.equal((await a.store.listSongs())[0].lastUsed, '2027-01-03');
  assert.equal((await a.store.listWeeks())[0].items[0].key, 'A');
  await a.store.deleteWeek(week.date);
  assert.equal((await a.store.listSongs())[0].lastUsed, null);
  assert.deepEqual(await a.store.listWeeks(), []);
  assert.equal(a.count('listWeeks'), 1);
});

test('a week list asked for while weeks are being saved waits for them, the next queued one too', async () => {
  const w = world(), a = await w.device();
  const release = a.hold('saveWeek');
  const first = a.store.saveWeek({ date: '2027-01-03', items: [], rev: 0 });
  const chain = first.then(() => a.store.saveWeek({ date: '2027-01-03', items: [], rev: 1 }));
  const listed = a.store.listWeeks();
  release();
  await chain;
  assert.equal((await listed)[0].rev, 2);
});

test('after a conflict the list, the song and the week come from the server', async () => {
  const w = world(), a = await w.device(), b = await w.device(), score = tune();
  await a.store.saveSong(score);
  await a.store.saveWeek({ date: '2027-01-03', items: [], rev: 0 });
  await b.store.saveSong({ ...score, title: 'Theirs' }, { rev: 1 });
  await rejects(a.store.saveSong(score, { rev: 1 }), 'conflict');
  assert.equal((await a.store.getSong(score.id)).score.title, 'Theirs');
  assert.equal((await a.store.listSongs())[0].rev, 2);
  await b.store.saveWeek({ date: '2027-01-03', items: [], rev: 1 });
  await rejects(a.store.saveWeek({ date: '2027-01-03', items: [], rev: 1 }), 'conflict');
  assert.equal((await a.store.listWeeks())[0].rev, 2);
});

test('sign-out and sign-in empty the cache, and answers that come later are dropped', async () => {
  const w = world(), a = await w.device(), score = tune();
  await a.store.saveSong(score);
  const list = a.hold('listSongs');
  w.later();
  await a.store.listSongs();
  await a.store.signOut();
  list();
  await tick();
  await rejects(a.store.listSongs(), 'auth');
  await rejects(a.store.getSong(score.id), 'auth');
  await a.store.signIn(w.backend.idToken(OWNER));
  await tick();
  const before = a.count('getSong');
  await a.store.getSong(score.id);
  assert.equal(a.count('getSong'), before + 1);
});

test('a session found dead in the background empties the cache and says so', async () => {
  const w = world(), a = await w.device();
  await a.store.saveSong(tune());
  const gone = [];
  a.store.onExpired(e => gone.push(e.code));
  w.backend.properties.set('HMAC_SECRET', 'rotated');
  w.later();
  assert.equal((await a.store.listSongs()).length, 1);
  await tick();
  assert.deepEqual(gone, ['auth']);
  await rejects(a.store.listSongs(), 'auth');
});

test('a background failure is silent and tried again', async () => {
  const w = world(), a = await w.device();
  const names = w.seen(a.store);
  a.offline = true;
  w.later();
  assert.deepEqual(await a.store.listSongs(), []);
  await tick();
  a.offline = false;
  await a.store.listSongs();
  await tick();
  assert.equal(a.count('listSongs'), 3);
  assert.deepEqual(names, []);
});

test('restore asks for the lists alongside me and keeps nothing when that fails', async () => {
  const w = world(), a = await w.device();
  const b = await w.device({ signIn: false, storage: a.storage });
  const me = b.hold('me');
  const restoring = b.store.restore();
  await tick();
  assert.deepEqual([...b.sent].sort(), ['listSongs', 'listWeeks', 'me']);
  me();
  assert.ok(await restoring);
  await b.store.listSongs();
  assert.equal(b.count('listSongs'), 1);
  w.backend.properties.set('HMAC_SECRET', 'rotated');
  const c = await w.device({ signIn: false, storage: a.storage });
  assert.equal(await c.store.restore(), null);
  await rejects(c.store.listSongs(), 'auth');
});

test('warm loads the scores of the coming week only', async () => {
  const w = world(), a = await w.device();
  const songs = [tune('one'), tune('two'), tune('three')];
  for (const s of songs) await a.store.saveSong(s);
  const items = list => list.map(s => ({ songId: s.id, title: s.title, key: 'G', order: [], tempo: null }));
  await a.store.saveWeek({ date: '2027-01-03', items: items(songs.slice(0, 2)), rev: 0 });
  await a.store.saveWeek({ date: '2027-01-10', items: items(songs.slice(2)), rev: 0 });
  const b = await w.device();
  await b.store.warm();
  assert.equal(b.count('getSong'), 2);
  await b.store.getSong(songs[0].id);
  assert.equal(b.count('getSong'), 2);
});

test('originals are kept for a few songs and dropped when written', async () => {
  const w = world(), a = await w.device(), score = tune();
  await a.store.saveSong(score);
  assert.deepEqual(await a.store.getOriginals(score.id), []);
  await a.store.putOriginal(score.id, 0, new Blob(['x'], { type: 'image/png' }));
  await a.store.getOriginals(score.id);
  assert.equal((await a.store.getOriginals(score.id)).length, 1);
  assert.equal(a.count('getOriginals'), 2);
});

test('cached saveSong and remote getSong both return tidied curves', async () => {
  const w = world(), a = await w.device(), b = await w.device();
  const dirty = {
    ...tune(),
    measures: [newMeasure({
      notes: [
        newNote({ p: { step: 'C', alter: 0, oct: 4 }, d: 'q', tie: true, slurStart: true }),
        newNote({ p: { step: 'C', alter: 0, oct: 4 }, d: 'q', slurEnd: true }),
        newNote({ p: { step: 'E', alter: 0, oct: 4 }, d: 'q', tie: true }),
      ],
    })],
  };
  await a.store.saveSong(dirty);
  const fromCache = (await a.store.getSong(dirty.id)).score;
  assert.equal(a.count('getSong'), 0);
  const fromServer = (await b.store.getSong(dirty.id)).score;
  const flags = s => s.measures[0].notes.map(n => [n.tie, n.slurStart, n.slurEnd]);
  assert.deepEqual(flags(fromCache), [[true, false, false], [false, false, false], [false, false, false]]);
  assert.deepEqual(flags(fromServer), flags(fromCache));
});
