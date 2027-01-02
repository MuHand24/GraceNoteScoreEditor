import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { createBackend, OWNER, CLIENT_ID } from './gas.js';

const ALL_PERMS = ['week', 'import', 'edit', 'remove'];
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
  assert.equal(r.data.api, 2);
  assert.equal(r.data.user.email, OWNER);
  assert.equal(r.data.user.role, 'admin');
  assert.deepEqual(r.data.user.perms, ALL_PERMS);
  const info = JSON.parse(b.context.doGet().text);
  assert.equal(info.ok, true);
  assert.equal(info.data.api, 2);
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
  const me = w.post({ action: 'me', session: w.member });
  assert.equal(me.data.api, 2);
  assert.equal(me.data.ai, true);
  assert.deepEqual(me.data.user.perms, ALL_PERMS);
  const administering = [
    { action: 'listMembers' }, { action: 'saveMember', email: 'x@example.com', role: 'admin' },
    { action: 'saveMember', email: 'member@example.com', role: 'admin' }, { action: 'removeMember', email: OWNER },
    { action: 'listRemoved' }, { action: 'restoreSong', id: 'song1' }, { action: 'purgeSong', id: 'song1' },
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

test('songs: save, conflict, read, remove and purge to trash', () => {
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
  assert.ok(mine.every(f => !f.trashed), 'files stay intact until purged');
  assert.deepEqual(w.post({ action: 'listSongs', session: w.member }).data, []);
  assert.equal(code(w.post({ action: 'purgeSong', session: w.admin, id: 'song1' })), 'ok');
  assert.ok(mine.every(f => f.trashed), 'purge moves files to Drive trash');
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
    for (const action of ['restoreSong', 'purgeSong']) {
      assert.equal(code(w.post({ action, session: w.admin, id })), 'bad', `${action} ${id}`);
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

test('permissions: each perm alone, absent, and none against every action', () => {
  const w = world();
  w.properties.set('GEMINI_API_KEY', 'k');
  assert.equal(code(w.post(save(w.admin, score('existing')))), 'ok');
  assert.equal(code(w.post({ action: 'putOriginal', session: w.admin, id: 'existing', page: 0, mime: 'image/png', data: 'AAAA' })), 'ok');
  assert.equal(code(w.post({ action: 'saveWeek', session: w.admin, week: { date: '2027-01-03', items: [{ songId: 'existing', title: 'Test', key: 'C', order: [] }] } })), 'ok');

  let seq = 0;
  const setPerms = perms => {
    const res = w.post({ action: 'saveMember', session: w.admin, email: 'member@example.com', role: 'member', perms });
    assert.equal(code(res), 'ok');
    assert.deepEqual(res.data.perms, ALL_PERMS.filter(p => perms.includes(p)));
  };

  // Helper that checks every action for a member with a given permission set
  const check = (perms, expected) => {
    setPerms(perms);
    const curSong = w.post({ action: 'getSong', session: w.admin, id: 'existing' }).data.meta;
    const curWeek = w.post({ action: 'listWeeks', session: w.admin }).data.find(x => x.date === '2027-01-03');
    const newId = 'new_' + (++seq);
    const cases = [
      ['me', { action: 'me' }, 'ok'],
      ['listSongs', { action: 'listSongs' }, 'ok'],
      ['getSong', { action: 'getSong', id: 'existing' }, 'ok'],
      ['getOriginals', { action: 'getOriginals', id: 'existing' }, 'ok'],
      ['listWeeks', { action: 'listWeeks' }, 'ok'],
      ['saveWeek', { action: 'saveWeek', week: { date: '2027-01-03', items: curWeek.items, rev: curWeek.rev } }, expected.week ? 'ok' : 'forbidden'],
      ['deleteWeek', { action: 'deleteWeek', date: '2027-01-10' }, expected.week ? 'ok' : 'forbidden'],
      ['saveSong:new', save(w.member, score(newId)), expected.import ? 'ok' : 'forbidden'],
      ['saveSong:edit', save(w.member, score('existing', { title: 'Edited ' + seq }), curSong.rev), expected.edit ? 'ok' : 'forbidden'],
      ['putOriginal', { action: 'putOriginal', id: 'existing', page: 0, mime: 'image/png', data: 'AAAA' }, (expected.import || expected.edit) ? 'ok' : 'forbidden'],
      ['ask', { action: 'ask', prompt: 'p', images: [{ mimeType: 'image/png', data: 'AAAA' }] }, (expected.import || expected.edit) ? 'ok' : 'forbidden'],
      ['deleteSong', { action: 'deleteSong', id: 'existing' }, expected.remove ? 'ok' : 'forbidden'],
      ['listMembers', { action: 'listMembers' }, 'forbidden'],
      ['saveMember', { action: 'saveMember', email: 'x@example.com', role: 'member' }, 'forbidden'],
      ['removeMember', { action: 'removeMember', email: OWNER }, 'forbidden'],
      ['listRemoved', { action: 'listRemoved' }, 'forbidden'],
      ['restoreSong', { action: 'restoreSong', id: 'existing' }, 'forbidden'],
      ['purgeSong', { action: 'purgeSong', id: 'existing' }, 'forbidden'],
    ];
    for (const [label, req, want] of cases) {
      const res = w.post({ ...req, session: w.member });
      assert.equal(code(res), want, `perms=${JSON.stringify(perms)} action=${label}`);
      if (want === 'forbidden' && !['listMembers', 'saveMember', 'removeMember', 'listRemoved', 'restoreSong', 'purgeSong'].includes(label)) {
        assert.match(res.error.message, /你沒有.*的權限，請找管理員開啟/, `${label}: ${res.error.message}`);
      }
      if (label === 'deleteSong' && want === 'ok') {
        assert.equal(code(w.post({ action: 'restoreSong', session: w.admin, id: 'existing' })), 'ok');
      }
    }
  };

  // None
  check([], {});
  // Verify exact label in forbidden messages
  assert.match(w.post({ action: 'saveWeek', session: w.member, week: { date: '2027-01-17', items: [] } }).error.message, /排歌單/);
  assert.match(w.post(save(w.member, score('no_import'))).error.message, /匯入和新增樂譜/);
  assert.match(w.post(save(w.member, score('existing'), 1)).error.message, /編輯樂譜/);
  assert.match(w.post({ action: 'deleteSong', session: w.member, id: 'existing' }).error.message, /刪除樂譜/);

  // Each perm alone
  for (const p of ALL_PERMS) check([p], { [p]: true });
  // Each perm absent (all other three present)
  for (const p of ALL_PERMS) {
    const rest = ALL_PERMS.filter(x => x !== p);
    check(rest, Object.fromEntries(rest.map(x => [x, true])));
  }

  // A first save whose answer was lost is sent again: a conflict for whoever may add or edit, and nothing is written
  const before = JSON.stringify([w.sheet('songs').getDataRange().getValues(), [...w.files.values()].map(f => f.blob?.getDataAsString())]);
  for (const [perms, want] of [[['import'], 'conflict'], [['edit'], 'conflict'], [['week', 'remove'], 'forbidden']]) {
    setPerms(perms);
    for (const rev of [0, undefined]) assert.equal(code(w.post(save(w.member, score('existing', { title: 'Again' }), rev))), want, `${perms} ${rev}`);
  }
  setPerms(['import']);
  assert.equal(code(w.post(save(w.member, score('existing', { title: 'Again' }), 1))), 'forbidden');
  assert.equal(JSON.stringify([w.sheet('songs').getDataRange().getValues(), [...w.files.values()].map(f => f.blob?.getDataAsString())]), before);

  // Editor without import saving a nonexistent song with rev != 0 still gets conflict (not forbidden)
  setPerms(['edit']);
  assert.equal(code(w.post(save(w.member, score('purged_earlier'), 2))), 'conflict');
});

test('permissions: live session updates, none storage, deduplication, admin preservation and validation', () => {
  const w = world();
  const saveM = (email, role, perms) => w.post({ action: 'saveMember', session: w.admin, email, role, ...(perms !== undefined ? { perms } : {}) });

  // Duplicates dropped and stored in table order
  const r1 = saveM('member@example.com', 'member', ['remove', 'week', 'remove']);
  assert.equal(code(r1), 'ok');
  assert.deepEqual(r1.data.perms, ['week', 'remove']);
  const rawCell = () => w.sheet('members').getDataRange().getValues().find(r => r[0] === 'member@example.com')[2];
  assert.equal(rawCell(), 'week,remove');

  // Live session sees the change immediately
  assert.deepEqual(w.post({ action: 'me', session: w.member }).data.user.perms, ['week', 'remove']);
  assert.equal(code(w.post(save(w.member, score('blocked')))), 'forbidden');

  // Omitting perms keeps existing perms
  const r2 = saveM('member@example.com', 'member');
  assert.deepEqual(r2.data.perms, ['week', 'remove']);

  // Promoting to admin reports all four, but keeps stored set for later demotion
  const promoted = saveM('member@example.com', 'admin');
  assert.deepEqual(promoted.data.perms, ALL_PERMS);
  assert.equal(rawCell(), 'week,remove');
  assert.deepEqual(w.post({ action: 'listMembers', session: w.admin }).data.find(m => m.email === 'member@example.com').perms, ALL_PERMS);
  assert.deepEqual(w.post({ action: 'me', session: w.member }).data.user.perms, ALL_PERMS);
  assert.equal(code(w.post({ action: 'listMembers', session: w.member })), 'ok');

  // Demoting back with perms omitted restores the kept set at once
  const demoted = saveM('member@example.com', 'member');
  assert.deepEqual(demoted.data.perms, ['week', 'remove']);
  assert.deepEqual(w.post({ action: 'me', session: w.member }).data.user.perms, ['week', 'remove']);
  assert.equal(code(w.post({ action: 'listMembers', session: w.member })), 'forbidden');

  // Empty array is stored as 'none' and grants no permissions
  const rNone = saveM('member@example.com', 'member', []);
  assert.deepEqual(rNone.data.perms, []);
  assert.equal(rawCell(), 'none');
  assert.deepEqual(w.post({ action: 'me', session: w.member }).data.user.perms, []);

  // New member without perms gets all four
  const fresh = saveM('new@example.com', 'member');
  assert.deepEqual(fresh.data.perms, ALL_PERMS);

  // Invalid perms values rejected with bad
  for (const bad of [null, 'week', 42, {}, ['unknown'], ['none'], ['week', 'bad'], ['week', 'import', 'edit', 'remove', 'week'], [123]]) {
    assert.equal(code(saveM('member@example.com', 'member', bad)), 'bad', JSON.stringify(bad));
  }

  // Unknown words in the sheet cell are ignored
  const rows = w.sheet('members').rows;
  const idx = rows.findIndex(r => r[0].value === 'member@example.com');
  rows[idx][2] = { value: 'bogus,edit,unknown,week', formula: false };
  assert.deepEqual(w.post({ action: 'me', session: w.member }).data.user.perms, ['week', 'edit']);
});

test('missing or unknown permission setting in ACTIONS refuses even an admin', () => {
  const b = createBackend();
  const admin = b.login(OWNER);
  for (const badNeed of [undefined, null, '', 'unknown', [], ['week', 'unknown'], 123]) {
    b.context.ACTIONS._probe = { need: badNeed, run: () => 'oops' };
    assert.equal(code(b.post({ action: '_probe', session: admin })), 'forbidden', String(badNeed));
  }
  delete b.context.ACTIONS._probe;
});

test('old-layout sheet works without migration and setup fills missing header cells idempotently', () => {
  const b = createBackend();
  const admin = b.login(OWNER);
  assert.equal(code(b.post(save(admin, score('legacy')))), 'ok');

  // Trim headers and rows to the pre-v2 column layout
  const membersSheet = b.sheet('members');
  membersSheet.rows[0].length = 2;
  membersSheet.rows[1].length = 2;
  membersSheet.appendRow(['oldmember@example.com', 'member']);
  const songsSheet = b.sheet('songs');
  songsSheet.rows[0].length = 13;
  songsSheet.rows[1].length = 13;

  // Works without running setup() first
  const oldSession = b.login('oldmember@example.com');
  assert.deepEqual(b.post({ action: 'me', session: oldSession }).data.user.perms, ALL_PERMS);
  assert.equal(b.post({ action: 'listSongs', session: oldSession }).data.length, 1);
  assert.deepEqual(b.post({ action: 'listRemoved', session: admin }).data, []);
  assert.equal(code(b.post(save(oldSession, score('legacy', { title: 'Updated' }), 1))), 'ok');

  // setup() fills in the missing header cells and is idempotent
  b.context.setup();
  assert.deepEqual([...membersSheet.rows[0]].map(c => c.value), ['email', 'role', 'perms']);
  assert.deepEqual([...songsSheet.rows[0]].map(c => c.value).slice(-2), ['removedAt', 'removedBy']);
  const beforeMembers = membersSheet.rows.length;
  b.context.setup();
  assert.equal(membersSheet.rows.length, beforeMembers);
  assert.deepEqual([...membersSheet.rows[0]].map(c => c.value), ['email', 'role', 'perms']);
});

test('removal area lifecycle: request, hidden, admin inspect, weeks, restore, purge and guards', () => {
  const w = world();
  const admin2Email = 'admin2@example.com';
  assert.equal(code(w.post({ action: 'saveMember', session: w.admin, email: admin2Email, role: 'admin' })), 'ok');
  const admin2 = w.login(admin2Email);

  assert.equal(code(w.post(save(w.member, score('s1', { title: 'Song One' })))), 'ok');
  assert.equal(code(w.post(save(w.member, score('s2', { title: 'Song Two' })))), 'ok');
  assert.equal(code(w.post({ action: 'putOriginal', session: w.member, id: 's1', page: 0, mime: 'image/png', data: btoa('orig') })), 'ok');
  assert.equal(code(w.post({
    action: 'saveWeek', session: w.member,
    week: { date: '2027-01-03', items: [{ songId: 's1', title: 'Song One', key: 'C', order: ['V1'] }] },
  })), 'ok');

  // Purge of an active song (not in removal area) is refused
  assert.equal(code(w.post({ action: 'purgeSong', session: w.admin, id: 's1' })), 'bad');

  // Member requests deletion (spoofed removedBy in request is ignored)
  const del1 = w.post({ action: 'deleteSong', session: w.member, id: 's1', removedBy: 'spoof@example.com' });
  assert.equal(code(del1), 'ok');
  assert.equal(del1.data, null);

  // Calling deleteSong again on an already-removed song returns null and keeps first requester
  const firstRemoved = w.post({ action: 'listRemoved', session: w.admin }).data[0];
  assert.equal(firstRemoved.id, 's1');
  assert.equal(firstRemoved.removedBy, 'member@example.com');
  assert.match(firstRemoved.removedAt, /^\d{4}-\d{2}-\d{2}T/);
  const delAgain = w.post({ action: 'deleteSong', session: admin2, id: 's1' });
  assert.equal(code(delAgain), 'ok');
  assert.equal(delAgain.data, null);
  const stillFirst = w.post({ action: 'listRemoved', session: w.admin }).data[0];
  assert.equal(stillFirst.removedBy, 'member@example.com');
  assert.equal(stillFirst.removedAt, firstRemoved.removedAt);

  // Admin deleteSong ALSO moves to removal area, not immediate purge
  const s2Files = [...w.files.values()].filter(f => f.blob?.getName().startsWith('s2'));
  assert.equal(code(w.post({ action: 'deleteSong', session: w.admin, id: 's2' })), 'ok');
  assert.ok(s2Files.every(f => !f.trashed));

  // listRemoved returns newest first
  const songsRows = w.sheet('songs').rows;
  const r1 = songsRows.find(r => r[0].value === 's1');
  const r2 = songsRows.find(r => r[0].value === 's2');
  r1[13] = { value: '2027-01-01T00:00:00.000Z', formula: false };
  r2[13] = { value: '2027-01-02T00:00:00.000Z', formula: false };
  const removedList = w.post({ action: 'listRemoved', session: w.admin }).data;
  assert.deepEqual(removedList.map(x => x.id), ['s2', 's1']);
  assert.equal(removedList[0].removedBy, OWNER);
  assert.equal(removedList[1].removedBy, 'member@example.com');

  // Hidden from listSongs
  assert.deepEqual(w.post({ action: 'listSongs', session: w.member }).data, []);
  assert.deepEqual(w.post({ action: 'listSongs', session: w.admin }).data, []);

  // getSong and getOriginals: admin gets them, member gets bad 找不到這首歌
  assert.equal(code(w.post({ action: 'getSong', session: w.admin, id: 's1' })), 'ok');
  assert.equal(code(w.post({ action: 'getOriginals', session: w.admin, id: 's1' })), 'ok');
  const mGet = w.post({ action: 'getSong', session: w.member, id: 's1' });
  assert.equal(code(mGet), 'bad');
  assert.equal(mGet.error.message, '找不到這首歌');
  const mOrig = w.post({ action: 'getOriginals', session: w.member, id: 's1' });
  assert.equal(code(mOrig), 'bad');
  assert.equal(mOrig.error.message, '找不到這首歌');

  // saveSong and putOriginal on removed song -> conflict for both member and admin
  for (const sess of [w.member, w.admin]) {
    const sRes = w.post(save(sess, score('s1', { title: 'Changed' }), 1));
    assert.equal(code(sRes), 'conflict');
    assert.equal(sRes.error.message, '這首歌正在等待管理員確認刪除');
    const pRes = w.post({ action: 'putOriginal', session: sess, id: 's1', page: 0, mime: 'image/png', data: 'AAAA' });
    assert.equal(code(pRes), 'conflict');
    assert.equal(pRes.error.message, '這首歌正在等待管理員確認刪除');
  }

  // also a first save sent again by someone who may only import
  w.post({ action: 'saveMember', session: w.admin, email: 'member@example.com', role: 'member', perms: ['import'] });
  const again = w.post(save(w.member, score('s1')));
  assert.deepEqual([again.error.code, again.error.message], ['conflict', '這首歌正在等待管理員確認刪除']);
  w.post({ action: 'saveMember', session: w.admin, email: 'member@example.com', role: 'member', perms: ['week', 'import', 'edit', 'remove'] });

  // Cannot be newly added to a week, but a week already listing it keeps it and still saves
  assert.equal(code(w.post({
    action: 'saveWeek', session: w.member,
    week: { date: '2027-01-10', items: [{ songId: 's1', title: 'Song One', key: 'C', order: [] }] },
  })), 'bad');
  assert.equal(code(w.post({
    action: 'saveWeek', session: w.member,
    week: { date: '2027-01-03', items: [{ songId: 's1', title: 'Song One', key: 'D', order: ['V1', 'C'] }], rev: 1 },
  })), 'ok');

  // refreshLastUsed rewriting a removed song's row preserves removedAt and removedBy
  assert.equal(code(w.post({
    action: 'saveWeek', session: w.member,
    week: { date: '2027-01-03', items: [], rev: 2 },
  })), 'ok');
  const afterRefresh = w.post({ action: 'listRemoved', session: w.admin }).data.find(x => x.id === 's1');
  assert.equal(afterRefresh.removedBy, 'member@example.com');
  assert.equal(afterRefresh.removedAt, '2027-01-01T00:00:00.000Z');
  assert.equal(afterRefresh.lastUsed, null);

  // Restore brings s1 back as it was, visible in listSongs and usable in weeks again
  const restored = w.post({ action: 'restoreSong', session: w.admin, id: 's1' });
  assert.equal(code(restored), 'ok');
  assert.equal(restored.data.id, 's1');
  assert.equal(restored.data.rev, 1);
  assert.deepEqual(w.post({ action: 'listSongs', session: w.member }).data.map(s => s.id), ['s1']);
  assert.equal(code(w.post({
    action: 'saveWeek', session: w.member,
    week: { date: '2027-01-10', items: [{ songId: 's1', title: 'Song One', key: 'C', order: [] }] },
  })), 'ok');
  assert.equal(code(w.post(save(w.member, score('s1', { title: 'Back Again' }), 1))), 'ok');

  // Files are trashed only on purgeSong (including originals), and row is gone
  assert.equal(code(w.post({ action: 'deleteSong', session: w.member, id: 's1' })), 'ok');
  const s1Files = [...w.files.values()].filter(f => f.blob?.getName().startsWith('s1'));
  assert.equal(s1Files.length, 3, 'xml, json, and original');
  assert.ok(s1Files.every(f => !f.trashed));
  const purged = w.post({ action: 'purgeSong', session: w.admin, id: 's1' });
  assert.equal(code(purged), 'ok');
  assert.equal(purged.data, null);
  assert.ok(s1Files.every(f => f.trashed));
  assert.equal(code(w.post({ action: 'getSong', session: w.admin, id: 's1' })), 'bad');
  assert.equal(code(w.post({ action: 'purgeSong', session: w.admin, id: 's1' })), 'bad');
});
