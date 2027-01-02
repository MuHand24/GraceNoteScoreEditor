import test from 'node:test';
import assert from 'node:assert/strict';
import { createStore, StoreError } from '../../src/data/store.js';
import { canDeleteWeek, canReview } from '../../src/data/permissions.js';
import { blankScore } from '../../src/core/score.js';
import { memberChanges } from '../../src/ui/turns.js';
import { createBackend, OWNER, CLIENT_ID } from './gas.js';
import { oldBackend } from './old-backend.js';

const MEMBER = 'member@example.com', DATE = '2027-01-03';
const tick = () => new Promise(go => setTimeout(go, 5));
const refused = (promise, code) => assert.rejects(promise, e => e instanceof StoreError && e.code === code);
const tune = (title = '自編一首') => blankScore({ title, key: 'C', time: '4/4' });

async function world(backend = createBackend()) {
  const options = [];
  async function device(email) {
    const held = new Map(), sent = [], told = [];
    const storage = { getItem: k => held.get(k) ?? null, setItem: (k, v) => held.set(k, v), removeItem: k => held.delete(k) };
    const fetch = async (url, o) => {
      options.push(o);
      sent.push(JSON.parse(o.body));
      const answer = backend.post(o.body);
      return { ok: true, json: async () => structuredClone(answer) };
    };
    const store = createStore({ apiUrl: 'https://script.example.com/exec', clientId: CLIENT_ID }, { fetch, storage, idle: fn => setTimeout(fn) });
    await store.signIn(backend.idToken(email));
    await tick();
    store.onChange(names => told.push(...names));
    return { store, sent, told };
  }
  const admin = await device(OWNER);
  await admin.store.saveMember({ email: MEMBER, role: 'member' });
  return { admin, member: await device(MEMBER), device, options };
}

test('one\'s own name: shown at once, kept when an admin changes the permissions, and not taken for a change of those', async () => {
  const { admin, member } = await world();
  assert.deepEqual([member.store.capabilities.log, member.store.user.name, member.store.user.named], [true, 'Test Person', false]);
  await admin.store.listMembers();
  assert.equal((await member.store.setName('  小明 ')).name, '小明');
  assert.deepEqual([member.store.user.name, member.store.user.named], ['小明', true]);
  assert.ok(member.told.includes('name') && !member.told.includes('user'));
  const row = async () => (await admin.store.listMembers({ fresh: true })).find(m => m.email === MEMBER);
  assert.equal((await row()).name, '小明');
  await admin.store.saveMember({ email: MEMBER, role: 'member', perms: ['edit'] });
  assert.equal((await row()).name, '小明');
  assert.equal((await member.store.restore()).name, '小明');
  for (const bad of ['', '   ', '長'.repeat(41)]) await refused(member.store.setName(bad), 'bad');
});

test('an admin changes a name, also their own, and takes it away again', async () => {
  const { admin, member } = await world();
  await refused(member.store.saveMember({ email: OWNER, role: 'admin', name: '別人' }), 'forbidden');
  assert.equal((await admin.store.saveMember({ email: MEMBER, role: 'member', name: '小華' })).name, '小華');
  assert.equal((await member.store.restore()).name, '小華');
  admin.told.length = 0;
  await admin.store.saveMember({ email: OWNER, role: 'admin', name: '管理' });
  await tick();
  assert.equal(admin.store.user.name, '管理');
  assert.ok(admin.told.includes('name') && !admin.told.includes('user'));
  await admin.store.saveMember({ email: OWNER, role: 'admin', name: '' });
  await tick();
  assert.deepEqual([admin.store.user.name, admin.store.user.named], ['Test Person', false]);
});

test('a page that is behind does not put a removed person back', async () => {
  const { admin, device } = await world(), second = await device(OWNER);
  await admin.store.listMembers();
  await second.store.removeMember(MEMBER);
  let drawn = null;
  const changes = memberChanges(admin.store, async () => { drawn = (await admin.store.listMembers()).map(m => m.email); });
  const person = { email: MEMBER, role: 'member', existing: true };
  for (const change of [{ perms: ['edit'] }, { role: 'admin' }, { name: '小華' }]) {
    await assert.rejects(changes.save({ ...person, ...change }), e => e.code === 'conflict' && /名單/.test(e.message));
    assert.deepEqual(drawn, [OWNER]);
  }
  assert.deepEqual((await second.store.listMembers({ fresh: true })).map(m => m.email), [OWNER]);
  // someone who is there is changed, and adding still adds
  assert.equal((await admin.store.saveMember({ email: OWNER, role: 'admin', name: '管理', existing: true })).name, '管理');
  assert.equal((await admin.store.saveMember({ email: MEMBER, role: 'member' })).email, MEMBER);
});

test('a deleted week waits for an admin, and its Sunday is free for a new list', async () => {
  const { admin, member } = await world();
  const song = await admin.store.saveSong(tune());
  const items = [{ songId: song.id, title: song.title, key: 'D', order: ['V'], tempo: null }];
  await member.store.saveWeek({ date: DATE, items });
  assert.deepEqual(await admin.store.listRemovedWeeks(), []);
  await member.store.deleteWeek(DATE);
  assert.deepEqual(await member.store.listWeeks({ fresh: true }), []);
  assert.equal((await member.store.listSongs({ fresh: true }))[0].lastUsed, null);
  await refused(member.store.listRemovedWeeks(), 'forbidden');
  const [list] = await admin.store.listRemovedWeeks({ fresh: true });
  assert.deepEqual([list.date, list.items.length, list.removedBy], [DATE, 1, MEMBER]);

  // a new list on that day: the old one cannot come back beside it
  await admin.store.saveWeek({ date: DATE, items: [], rev: 0 });
  await refused(admin.store.restoreWeek(DATE, list.removedAt), 'conflict');
  await admin.store.deleteWeek(DATE);
  assert.ok(admin.told.includes('removedWeeks'));
  const both = await admin.store.listRemovedWeeks(); // no need to ask for it fresh
  assert.deepEqual(both.map(w => w.items.length), [0, 1]);
  await admin.store.purgeWeek(DATE, both[0].removedAt);
  await refused(admin.store.purgeWeek(DATE, both[0].removedAt), 'bad');

  await admin.store.listWeeks();
  const back = await admin.store.restoreWeek(DATE, list.removedAt);
  assert.deepEqual(back.items.map(i => i.songId), [song.id]);
  assert.deepEqual((await admin.store.listWeeks()).map(w => w.date), [DATE]);
  assert.deepEqual(await admin.store.listRemovedWeeks(), []);
  assert.equal((await admin.store.listSongs({ fresh: true }))[0].lastUsed, DATE);
});

test('the log: newest first, in pages, for admins; an export outlives its page', async () => {
  const { admin, member, options } = await world();
  const song = await member.store.saveSong(tune());
  await member.store.logExport({ format: 'pdf', songs: [song.id] });
  assert.equal(options.at(-1).keepalive, true);
  assert.equal(options.at(-2).keepalive, false);
  await refused(member.store.listLog(), 'forbidden');
  const all = (await admin.store.listLog()).entries;
  assert.deepEqual(all.slice(0, 2).map(e => [e.action, e.email]), [['export', MEMBER], ['song.add', MEMBER]]);
  const pages = [];
  let next;
  do {
    const page = await admin.store.listLog({ before: next, limit: 1 });
    pages.push(...page.entries);
    next = page.next;
  } while (next);
  assert.deepEqual(pages, all);
  // never from memory
  await admin.store.logBackup({ kind: 'backup', counts: { songs: 1, weeks: 0, members: 2 } });
  assert.equal((await admin.store.listLog({ limit: 1 })).entries[0].action, 'backup.make');
});

test('what a restore brings is in the next lists', async () => {
  const { admin } = await world(), { store } = admin;
  const lists = () => Promise.all([store.listSongs(), store.listWeeks(), store.listMembers()]);
  await lists();
  const score = tune('搬來的歌'), meta = { rev: 4, updatedAt: '2027-01-01T00:00:00.000Z', removedAt: '', removedBy: '' };
  assert.equal((await store.importSong({ score, meta })).added, true);
  assert.ok(admin.sent.at(-1).musicxml.startsWith('<'));
  assert.equal((await store.importSong({ score, meta })).added, false);
  await store.importWeeks([{ date: DATE, items: [], rev: 2, removedAt: '', removedBy: '' }]);
  await store.importMembers([{ email: 'moved@example.com', role: 'member', perms: [], name: '搬來的人' }]);
  const [songs, weeks, members] = await lists();
  assert.deepEqual([songs.map(s => s.title), weeks.map(w => w.date), members.find(m => m.email === 'moved@example.com')?.name], [['搬來的歌'], [DATE], '搬來的人']);
  const data = await store.exportData();
  assert.deepEqual([data.songs.length, data.weeks.length, data.members.length], [1, 1, 3]);
});

test('with the backend before this: no names or log, and a week is not deleted for real', async () => {
  const { admin, member } = await world(oldBackend(createBackend(), 2));
  assert.deepEqual([admin.store.capabilities.review, admin.store.capabilities.log], [true, false]);
  assert.equal(member.store.user.named, undefined);
  assert.equal(canReview(admin.store), true);
  assert.equal(canDeleteWeek(admin.store), false);
  await admin.store.saveWeek({ date: DATE, items: [] });
  await admin.store.deleteWeek(DATE);
  assert.deepEqual(await admin.store.listWeeks({ fresh: true }), []);
  await refused(admin.store.listRemovedWeeks(), 'bad');
  // the flag and the name are not known there
  assert.equal((await admin.store.saveMember({ email: 'x@example.com', role: 'member', name: '甲', existing: true })).email, 'x@example.com');
  const store = (shared, log, perms) => ({ capabilities: { shared, log }, user: { role: 'member', perms } });
  assert.deepEqual([canDeleteWeek(store(false, false)), canDeleteWeek(store(true, true, ['week'])), canDeleteWeek(store(true, true, ['edit']))], [true, true, false]);
});
