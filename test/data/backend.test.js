import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { createBackend, OWNER, CLIENT_ID } from './gas.js';

const code = r => r.ok ? 'ok' : r.error.code;
const score = (id = 'song1', over = {}) => ({ id, title: 'Test Tune', key: 'C', time: '4/4', tempo: 80, source: 'blank', measures: [], ...over });
const save = (session, s = score(), rev) => ({ action: 'saveSong', session, score: s, musicxml: '<score-partwise/>', rev });

function world() {
  const b = createBackend();
  const admin = b.login(OWNER);
  for (const [email, role] of [['member@example.com', 'member']]) {
    assert.equal(code(b.post({ action: 'saveMember', session: admin, email, role })), 'ok');
  }
  return { ...b, admin, member: b.login('member@example.com') };
}

test('setup is idempotent and makes the owner admin', () => {
  const b = createBackend();
  const before = [...b.properties];
  const folders = b.folders.size;
  b.context.setup();
  assert.deepEqual([...b.properties], before);
  assert.equal(b.folders.size, folders);
  assert.equal(b.sheet('members').getLastRow(), 2);
  assert.ok(b.properties.get('HMAC_SECRET').length >= 64);
});

test('login verifies the Google token', () => {
  const b = createBackend();
  const bad = [
    { aud: 'someone-else' }, { iss: 'https://evil.example.com' }, { exp: '1000' },
    { email_verified: 'false' }, { email_verified: undefined }, { email: undefined },
  ];
  for (const over of bad) {
    assert.equal(code(b.post({ action: 'login', credential: b.idToken(OWNER, over) })), 'auth', JSON.stringify(over));
  }
  for (const credential of ['a.b.c', 'not a token', '', null, 5, 'x'.repeat(9000)]) {
    assert.equal(code(b.post({ action: 'login', credential })), 'auth');
  }
  assert.equal(code(b.post({ action: 'login', credential: b.idToken('stranger@example.com') })), 'forbidden');
  const r = b.post({ action: 'login', credential: b.idToken('  ' + OWNER.toUpperCase()) });
  assert.equal(r.data.user.email, OWNER);
  assert.equal(r.data.user.role, 'admin');
});

test('without a client id nobody can sign in', () => {
  const b = createBackend();
  b.properties.delete('CLIENT_ID');
  assert.equal(code(b.post({ action: 'login', credential: b.idToken(OWNER, { aud: undefined }) })), 'bad');
  assert.ok(CLIENT_ID);
});

test('forged, tampered and expired sessions are refused', () => {
  const b = createBackend();
  const good = b.login(OWNER);
  const [payload, mac] = good.split('.');
  const claims = JSON.parse(Buffer.from(payload, 'base64url'));
  const encode = c => Buffer.from(JSON.stringify(c)).toString('base64url');
  const sign = (p, secret) => p + '.' + createHmac('sha256', secret).update(p).digest('base64').replaceAll('+', '-').replaceAll('/', '_');
  const forged = [
    undefined, '', 'abc', payload, payload + '.', `${payload}.${mac.slice(0, -2)}`, good + 'x',
    `${encode({ ...claims, e: 'other@example.com' })}.${mac}`,
    sign(payload, 'guessed secret'),
    sign(encode({ ...claims, x: 1000 }), b.properties.get('HMAC_SECRET')),
  ];
  for (const session of forged) assert.equal(code(b.post({ action: 'listSongs', session })), 'auth', String(session));
  assert.equal(code(b.post({ action: 'listSongs', session: good })), 'ok');
});

test('unknown actions and malformed requests', () => {
  const b = createBackend();
  const session = b.login(OWNER);
  for (const action of ['nope', '__proto__', 'constructor', 'toString', 'setup']) assert.equal(code(b.post({ action, session })), 'bad');
  for (const body of ['not json', '[]', 'null', '{}', 'x'.repeat(20e6 + 1)]) assert.equal(code(b.post(body)), 'bad');
});

test('a member may work on songs and weeks but not manage members', () => {
  const w = world();
  w.properties.set('GEMINI_API_KEY', 'k');
  const working = [
    save(w.member), { action: 'putOriginal', id: 'song1', page: 0, mime: 'image/png', data: 'AAAA' },
    { action: 'getSong', id: 'song1' }, { action: 'getOriginals', id: 'song1' },
    { action: 'saveWeek', week: { date: '2027-01-03', items: [] } }, { action: 'deleteWeek', date: '2027-01-03' },
    { action: 'ask', prompt: 'p', images: [{ mimeType: 'image/png', data: 'AAAA' }] },
    { action: 'deleteSong', id: 'song1' }, { action: 'listSongs' }, { action: 'listWeeks' },
  ];
  for (const r of working) assert.equal(code(w.post({ ...r, session: w.member })), 'ok', r.action);
  assert.equal(w.post({ action: 'me', session: w.member }).data.ai, true);
  const administering = [
    { action: 'listMembers' }, { action: 'saveMember', email: 'x@example.com', role: 'admin' },
    { action: 'saveMember', email: 'member@example.com', role: 'admin' }, { action: 'removeMember', email: OWNER },
  ];
  for (const r of administering) assert.equal(code(w.post({ ...r, session: w.member })), 'forbidden', r.action);
});

test('an old leader row counts as a member; other unknown roles get nothing', () => {
  const w = world();
  const sheet = w.sheet('members');
  sheet.appendRow(['leader@example.com', 'leader']);
  sheet.appendRow(['guest@example.com', 'guest']);
  const session = w.login('leader@example.com');
  assert.equal(w.post({ action: 'me', session }).data.user.role, 'member');
  assert.equal(code(w.post(save(session))), 'ok');
  assert.equal(code(w.post({ action: 'listMembers', session })), 'forbidden');
  const listed = w.post({ action: 'listMembers', session: w.admin }).data;
  assert.equal(listed.find(m => m.email === 'leader@example.com').role, 'member');
  assert.equal(code(w.post({ action: 'login', credential: w.idToken('guest@example.com') })), 'forbidden');
  for (const role of ['leader', 'guest']) {
    assert.equal(code(w.post({ action: 'saveMember', session: w.admin, email: 'leader@example.com', role })), 'bad', role);
  }
  assert.equal(code(w.post({ action: 'saveMember', session: w.admin, email: 'leader@example.com', role: 'member' })), 'ok');
  assert.ok(sheet.getDataRange().getValues().some(r => r[0] === 'leader@example.com' && r[1] === 'member'));
});

test('removal and role changes apply to live sessions at once', () => {
  const w = world();
  const setRole = role => w.post({ action: 'saveMember', session: w.admin, email: 'member@example.com', role });
  const list = () => code(w.post({ action: 'listMembers', session: w.member }));
  setRole('admin');
  assert.equal(list(), 'ok');
  setRole('member');
  assert.equal(list(), 'forbidden');
  w.post({ action: 'removeMember', session: w.admin, email: 'MEMBER@example.com ' });
  assert.equal(code(w.post({ action: 'listSongs', session: w.member })), 'auth');
});

test('the last admin cannot be removed or demoted', () => {
  const w = world();
  const change = r => code(w.post({ ...r, session: w.admin }));
  assert.equal(change({ action: 'removeMember', email: OWNER }), 'bad');
  assert.equal(change({ action: 'saveMember', email: OWNER.toUpperCase(), role: 'member' }), 'bad');
  assert.equal(change({ action: 'saveMember', email: 'member@example.com', role: 'admin' }), 'ok');
  assert.equal(change({ action: 'removeMember', email: OWNER }), 'ok');
  assert.equal(code(w.post({ action: 'removeMember', session: w.member, email: 'member@example.com' })), 'bad');
});

test('member input is validated', () => {
  const w = world();
  for (const [email, role] of [['=1+1@example.com', 'member'], ['+a@example.com', 'member'], ['no-at', 'member'], ['a@b', 'member'], ['ok@example.com', 'owner']]) {
    assert.equal(code(w.post({ action: 'saveMember', session: w.admin, email, role })), 'bad', email);
  }
});

test('songs: save, conflict, read, delete to trash', () => {
  const w = world();
  const first = w.post(save(w.member));
  assert.equal(first.data.rev, 1);
  assert.equal(first.data.chars, 8);
  assert.equal(code(w.post(save(w.member))), 'conflict', 'saving again as new');
  assert.equal(code(w.post(save(w.member, score(), 7))), 'conflict');
  assert.equal(code(w.post(save(w.member, score('ghost'), 3))), 'conflict', 'deleted meanwhile');
  assert.equal(w.post(save(w.member, score('song1', { title: '新歌，名稱！' }), 1)).data.chars, 4);
  const got = w.post({ action: 'getSong', session: w.member, id: 'song1' }).data;
  assert.equal(got.score.title, '新歌，名稱！');
  assert.equal(got.meta.rev, 2);
  const mine = [...w.files.values()].filter(f => f.blob?.getName().startsWith('song1'));
  assert.equal(mine.length, 2);
  assert.equal(code(w.post({ action: 'deleteSong', session: w.member, id: 'song1' })), 'ok');
  assert.ok(mine.every(f => f.trashed));
  assert.deepEqual(w.post({ action: 'listSongs', session: w.member }).data, []);
});

test('text never becomes a spreadsheet formula', () => {
  const w = world();
  const title = '=IMPORTXML("https://example.com","//a")';
  w.post(save(w.member, score('song1', { title, time: '6/8' })));
  w.post({ action: 'saveWeek', session: w.member, week: { date: '2027-01-03', items: [{ songId: 'song1', title: '+cmd', order: ['V1'] }] } });
  for (const name of ['songs', 'weeks', 'members']) {
    assert.ok(w.sheet(name).rows.flat().every(c => !c.formula), name);
  }
  assert.equal(w.post({ action: 'listSongs', session: w.member }).data[0].title, title);
  assert.equal(w.post({ action: 'listSongs', session: w.member }).data[0].time, '6/8');
});

test('ids and other inputs are checked', () => {
  const w = world();
  w.post(save(w.member));
  const fileId = [...w.files.keys()].pop();
  for (const id of ['../x', 'a/b', '', 'x'.repeat(65), null, 7, fileId, 'unknown']) {
    for (const action of ['getSong', 'getOriginals', 'deleteSong']) {
      assert.equal(code(w.post({ action, session: w.member, id })), 'bad', `${action} ${id}`);
    }
  }
  assert.equal(code(w.post(save(w.member, score('../etc')))), 'bad');
  assert.equal(code(w.post({ ...save(w.member, score('s3')), musicxml: 'plain' })), 'bad');
  assert.equal(code(w.post({ ...save(w.member, score('s3')), musicxml: '<' + 'a'.repeat(3e6) })), 'bad');
  assert.equal(code(w.post(save(w.member, score('s3', { credits: 'x'.repeat(2e6) })))), 'bad');
  const original = over => ({ action: 'putOriginal', session: w.member, id: 'song1', page: 0, mime: 'image/png', data: 'AAAA', ...over });
  for (const over of [{ page: -1 }, { page: 1.5 }, { page: '__proto__' }, { page: 100 }, { mime: 'text/html' }, { data: '<x>' }, { data: 'A'.repeat(14e6) }]) {
    assert.equal(code(w.post(original(over))), 'bad', Object.keys(over)[0]);
  }
});

test('originals: stored in page order and replaced pages trashed', () => {
  const w = world();
  w.post(save(w.member));
  const put = (page, text) => w.post({ action: 'putOriginal', session: w.member, id: 'song1', page, mime: 'image/png', data: btoa(text) });
  put(1, 'two'); put(0, 'old'); put(0, 'one');
  const got = w.post({ action: 'getOriginals', session: w.member, id: 'song1' }).data;
  assert.deepEqual(got.map(o => atob(o.data)), ['one', 'two']);
  assert.equal([...w.files.values()].filter(f => f.trashed).length, 1);
});

test('weeks: conflict, lastUsed, unknown songs', () => {
  const w = world();
  w.post(save(w.member));
  const week = (rev, items = [{ songId: 'song1', title: 'Test Tune', key: 'D', order: ['V1', 'C'], tempo: 72 }]) =>
    w.post({ action: 'saveWeek', session: w.member, week: { date: '2027-01-03', items, rev } });
  assert.equal(week().data.rev, 1);
  assert.equal(code(week()), 'conflict');
  assert.equal(code(week(9)), 'conflict');
  assert.equal(code(week(1, [{ songId: 'nothing' }])), 'bad');
  assert.equal(code(week(1, [{ songId: 'song1', order: ['<b>'] }])), 'bad');
  assert.equal(w.post({ action: 'listSongs', session: w.member }).data[0].lastUsed, '2027-01-03');
  assert.equal(w.post({ action: 'listWeeks', session: w.member }).data[0].items[0].key, 'D');
  w.post({ action: 'deleteSong', session: w.member, id: 'song1' });
  assert.equal(code(week(1)), 'ok', 'a deleted song may stay in its week');
  w.post({ action: 'deleteWeek', session: w.member, date: '2027-01-03' });
  assert.deepEqual(w.post({ action: 'listWeeks', session: w.member }).data, []);
});

test('writes give up when the lock is busy', () => {
  const w = world();
  w.state.locked = true;
  assert.equal(code(w.post(save(w.member))), 'conflict');
});

test('AI: key in a header only, limits, quota, no leaks', () => {
  const w = world();
  const ask = over => w.post({ action: 'ask', session: w.member, prompt: 'read', images: [{ mimeType: 'image/png', data: 'AAAA' }], ...over });
  assert.equal(code(ask()), 'bad', 'no key yet');
  w.properties.set('GEMINI_API_KEY', 'test-key-value');
  assert.equal(ask().data.text, '{"ok":1}');
  const call = w.geminiCalls[0];
  assert.ok(!call.url.includes('test-key-value'));
  assert.ok(call.url.includes('/gemini-3.8-flash:'));
  assert.equal(call.options.headers['x-goog-api-key'], 'test-key-value');
  assert.equal(JSON.parse(call.options.payload).generationConfig.temperature, 0);
  assert.equal(code(ask({ images: [] })), 'bad');
  assert.equal(code(ask({ images: Array(13).fill({ mimeType: 'image/png', data: 'AAAA' }) })), 'bad');
  assert.equal(code(ask({ images: [{ mimeType: 'text/html', data: 'AAAA' }] })), 'bad');
  assert.equal(code(ask({ prompt: 'x'.repeat(20001) })), 'bad');
  w.state.gemini = () => ({ code: 429, body: {} });
  assert.equal(code(ask()), 'quota');
  w.state.gemini = () => ({ code: 500, body: { error: 'secret detail test-key-value' } });
  assert.ok(!JSON.stringify(ask()).includes('secret detail'));
  w.state.gemini = () => { throw new Error('boom test-key-value'); };
  const r = ask();
  assert.equal(code(r), 'bad');
  assert.ok(!JSON.stringify(r).includes('boom'));
  assert.ok(!/at |\.gs/.test(r.error.message));
});

test('the song list shows the original key of a transposed master', () => {
  const w = world();
  assert.equal(w.post(save(w.member, score('moved', { key: 'B', originalKey: 'A' }))).data.key, 'A');
  assert.equal(w.post(save(w.member, score('plain', { key: 'B' }))).data.key, 'B');
});
