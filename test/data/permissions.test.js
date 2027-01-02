import test from 'node:test';
import assert from 'node:assert/strict';
import { createStore, StoreError } from '../../src/data/store.js';
import { can, canDelete, canReview, ALL_PERMS, PERMS } from '../../src/data/permissions.js';
import { blankScore } from '../../src/core/score.js';
import { saveNew } from '../../src/import/queue.js';
import { whatBecame } from '../../src/ui/editor-save.js';
import { memberChanges } from '../../src/ui/turns.js';
import { createBackend, OWNER, CLIENT_ID } from './gas.js';
import { oldBackend } from './old-backend.js';

const MEMBER = 'member@example.com';
const tick = () => new Promise(go => setTimeout(go, 5));
const refused = (promise, code) => assert.rejects(promise, e => e instanceof StoreError && e.code === code);
const tune = (title = '自編一首') => blankScore({ title, key: 'C', time: '4/4' });

function world({ old = false } = {}) {
  const backend = old ? oldBackend(createBackend()) : createBackend();
  let time = 0;
  async function device(email) {
    const held = new Map(), sent = [];
    const storage = { getItem: k => held.get(k) ?? null, setItem: (k, v) => held.set(k, v), removeItem: k => held.delete(k) };
    const fetch = async (url, options) => {
      sent.push(JSON.parse(options.body));
      const answer = backend.post(options.body);
      return { ok: true, json: async () => structuredClone(answer) };
    };
    const store = createStore({ apiUrl: 'https://script.example.com/exec', clientId: CLIENT_ID }, { fetch, storage, now: () => time, idle: fn => setTimeout(fn) });
    await store.signIn(backend.idToken(email));
    await tick();
    const told = [];
    store.onChange(names => told.push(...names));
    return { store, sent, told, count: action => sent.filter(r => r.action === action).length };
  }
  return { backend, device, later: () => { time += 30_000; } };
}

/** An admin and a member with these permissions, and a song. */
async function pair(perms) {
  const w = world(), admin = await w.device(OWNER);
  await admin.store.saveMember({ email: MEMBER, role: 'member', perms });
  const meta = await admin.store.saveSong(tune());
  return { ...w, admin, member: await w.device(MEMBER), id: meta.id };
}

test('can: admins always, members by their set, everyone with an older backend, nobody signed out', () => {
  assert.deepEqual(ALL_PERMS, ['week', 'import', 'edit', 'remove']);
  assert.ok(PERMS.every(p => p.label && p.about));
  for (const perm of ALL_PERMS) {
    assert.equal(can({ role: 'admin', perms: [] }, perm), true);
    assert.equal(can({ role: 'member' }, perm), true);
    assert.equal(can({ role: 'member', perms: [] }, perm), false);
    assert.equal(can({ role: 'member', perms: [perm] }, perm), true);
    assert.equal(can(null, perm), false);
  }
});

test('deleting is offered with a removal area and the permission, or on this device alone', () => {
  const store = (shared, review, user) => ({ capabilities: { shared, review }, user });
  const member = { role: 'member', perms: ['remove'] };
  assert.equal(canDelete(store(false, false, { role: 'admin' })), true);
  assert.equal(canDelete(store(true, true, member)), true);
  assert.equal(canDelete(store(true, true, { role: 'member', perms: ['edit'] })), false);
  assert.equal(canDelete(store(true, false, { role: 'admin' })), false);
  assert.equal(canReview(store(true, true, { role: 'admin' })), true);
  assert.equal(canReview(store(true, true, member)), false);
  assert.equal(canReview(store(true, false, { role: 'admin' })), false);
});

test('members are saved with their permissions, and sign in with them', async () => {
  const { admin, member, backend } = await pair(['week', 'edit']);
  assert.deepEqual(member.store.user.perms, ['week', 'edit']);
  assert.equal(member.store.capabilities.review, true);
  assert.deepEqual(admin.store.user.perms, ALL_PERMS);
  const mine = async () => (await admin.store.listMembers()).find(m => m.email === MEMBER);
  // left out: kept
  await admin.store.saveMember({ email: MEMBER, role: 'member' });
  assert.deepEqual((await mine()).perms, ['week', 'edit']);
  assert.equal('perms' in admin.sent.at(-1), false);
  await admin.store.saveMember({ email: MEMBER, role: 'admin' });
  assert.deepEqual((await mine()).perms, ALL_PERMS);
  await admin.store.saveMember({ email: MEMBER, role: 'member' });
  assert.deepEqual((await mine()).perms, ['week', 'edit']);
  await admin.store.saveMember({ email: 'new@example.com', role: 'member' });
  assert.deepEqual((await admin.store.listMembers()).find(m => m.email === 'new@example.com').perms, ALL_PERMS);
  await refused(admin.store.saveMember({ email: MEMBER, role: 'member', perms: ['all'] }), 'bad');
  assert.ok(backend);
});

test('a deleted song waits in the removal area; an admin restores it', async () => {
  const { admin, member, id } = await pair(ALL_PERMS);
  const date = '2027-01-03';
  await member.store.saveWeek({ date, items: [{ songId: id, title: '自編一首', key: 'D', order: [], tempo: null }] });
  assert.deepEqual(await admin.store.listRemoved(), []);
  await member.store.deleteSong(id);
  assert.deepEqual(await member.store.listSongs(), []);
  await refused(member.store.getSong(id), 'bad');
  await member.store.deleteSong(id); // once more is no error
  const [song] = await admin.store.listRemoved({ fresh: true });
  assert.deepEqual([song.id, song.title, song.removedBy], [id, '自編一首', MEMBER]);
  assert.ok(!Number.isNaN(Date.parse(song.removedAt)));
  assert.equal((await admin.store.getSong(id)).score.id, id);
  await refused(admin.store.saveSong((await admin.store.getSong(id)).score, { rev: 1 }), 'conflict');

  await admin.store.listSongs({ fresh: true });
  admin.told.length = 0;
  const meta = await admin.store.restoreSong(id);
  assert.equal(meta.id, id);
  assert.deepEqual(admin.told.filter(n => n !== 'weeks').sort().filter((n, i, all) => n !== all[i - 1]), ['removed', 'songs']);
  assert.deepEqual(await admin.store.listRemoved(), []);
  assert.deepEqual((await admin.store.listSongs()).map(s => s.id), [id]);
  assert.equal((await admin.store.listWeeks({ fresh: true }))[0].items[0].songId, id);
});

test('an admin deletes for real only what is in the removal area', async () => {
  const { admin, id } = await pair(ALL_PERMS);
  await refused(admin.store.purgeSong(id), 'bad');
  await admin.store.listRemoved();
  await admin.store.deleteSong(id);
  assert.ok(admin.told.includes('removed'));
  assert.deepEqual((await admin.store.listRemoved()).map(s => s.id), [id]); // no need to ask for it fresh
  await admin.store.purgeSong(id);
  assert.deepEqual(await admin.store.listRemoved({ fresh: true }), []);
  await refused(admin.store.getSong(id), 'bad');
});

test('a decision another admin took first: the error is told and the list asked for again', async () => {
  const { admin, device, id } = await pair(ALL_PERMS), second = await device(OWNER);
  await admin.store.deleteSong(id);
  await Promise.all([admin.store.listRemoved(), second.store.listRemoved()]);
  await second.store.restoreSong(id);
  await refused(admin.store.purgeSong(id), 'bad');
  assert.deepEqual(await admin.store.listRemoved(), []);
  assert.deepEqual((await admin.store.listSongs()).map(s => s.id), [id]);
});

test('each permission opens its own actions and no others', async () => {
  for (const perm of [...ALL_PERMS, null]) {
    const { member, id } = await pair(perm ? [perm] : []);
    const run = async work => { try { await work(); return true; } catch (e) { assert.equal(e.code, 'forbidden', `${perm}: ${e.message}`); return false; } };
    const { store } = member, { score, meta } = await store.getSong(id);
    const got = {
      week: await run(() => store.saveWeek({ date: '2027-01-10', items: [], rev: 0 })),
      import: await run(() => store.saveSong(tune('另一首'))),
      edit: await run(() => store.saveSong({ ...score, title: '改名' }, { rev: meta.rev })),
      remove: await run(() => store.deleteSong(id)),
    };
    assert.deepEqual(Object.keys(got).filter(k => got[k]), perm ? [perm] : []);
    await refused(store.listRemoved(), 'forbidden');
    await refused(store.listMembers(), 'forbidden');
    await store.listWeeks();
  }
});

test('a permission taken away while the app is open: the refusal tells the screens, the lists still load', async () => {
  const { admin, member, id } = await pair(ALL_PERMS);
  await admin.store.saveMember({ email: MEMBER, role: 'member', perms: ['edit'] });
  assert.equal(can(member.store.user, 'week'), true);
  await refused(member.store.saveWeek({ date: '2027-01-10', items: [], rev: 0 }), 'forbidden');
  await tick();
  assert.ok(member.told.includes('user'));
  assert.deepEqual(member.store.user.perms, ['edit']);
  assert.deepEqual((await member.store.listSongs()).map(s => s.id), [id]);
  // refused again with nothing new: the screens are left alone
  member.told.length = 0;
  await refused(member.store.deleteSong(id), 'forbidden');
  await tick();
  assert.equal(member.told.includes('user'), false);
});

test('a first save that arrived although its answer was lost: someone who may only import gets on', async () => {
  const { member, admin } = await pair(['import']), score = tune('新的一首');
  await member.store.saveSong(score);
  assert.deepEqual([(await saveNew(member.store, score)).id, (await saveNew(member.store, score)).rev], [score.id, 1]);
  assert.equal((await admin.store.listSongs({ fresh: true })).length, 2);
});

test('taken off the list: a refusal leads to the login page', async () => {
  const { admin, member } = await pair(['edit']);
  const ended = [];
  member.store.onExpired(e => ended.push(e.code));
  // refused first, and off the list by the time `me` is asked
  const real = member.store.saveWeek({ date: '2027-01-10', items: [], rev: 0 });
  await admin.store.removeMember(MEMBER);
  await refused(real, 'forbidden');
  await tick();
  assert.deepEqual(ended, ['auth']);
  assert.equal(member.store.user, null);
  assert.equal(member.told.includes('user'), false);
  await refused(member.store.listSongs(), 'auth');
});

test('after a conflict the editor can tell what became of the song', async () => {
  const { admin, member, id } = await pair(ALL_PERMS);
  assert.equal(await whatBecame(member.store, id), null);
  await member.store.deleteSong(id);
  assert.equal(await whatBecame(member.store, id), 'either');
  assert.equal(await whatBecame(admin.store, id), 'waiting');
  await admin.store.purgeSong(id);
  assert.equal(await whatBecame(admin.store, id), 'deleted');
  const offline = { capabilities: {}, listSongs: async () => { throw new StoreError('network'); } };
  assert.equal(await whatBecame(offline, id), null);
  assert.equal(await whatBecame({ capabilities: { review: false }, listSongs: async () => [] }, id), 'deleted');
});

test('a tick followed at once by a removal does not put the person back', async () => {
  const { admin } = await pair(ALL_PERMS);
  const changes = memberChanges(admin.store, () => {}), later = memberChanges(admin.store, () => {}); // the page opened again
  const tickBox = changes.save({ email: MEMBER, role: 'member', perms: ['week'] });
  const removal = later.remove(MEMBER);
  assert.equal(changes.isLeaving(MEMBER), true);
  assert.equal(await changes.save({ email: MEMBER, role: 'member', perms: ['edit'] }), false);
  assert.equal(await tickBox, true);
  await removal;
  assert.deepEqual((await admin.store.listMembers({ fresh: true })).map(m => m.email), [OWNER]);
  // and can be added again later
  assert.equal(await changes.save({ email: MEMBER, role: 'member' }), true);
});

test('an older backend: everything as it was, without deletion or review', async () => {
  const w = world({ old: true }), { store } = await w.device(OWNER);
  assert.deepEqual([store.capabilities.shared, store.capabilities.review], [true, false]);
  assert.equal(store.user.perms, undefined);
  assert.equal(canDelete(store), false);
  assert.equal(canReview(store), false);
  for (const perm of ALL_PERMS) assert.equal(can(store.user, perm), true);
  await store.saveMember({ email: MEMBER, role: 'member' });
  const member = await w.device(MEMBER);
  for (const perm of ALL_PERMS) assert.equal(can(member.store.user, perm), true);
  assert.equal(canDelete(member.store), false);
  assert.equal((await store.listMembers()).find(m => m.email === MEMBER).perms, undefined);
});
