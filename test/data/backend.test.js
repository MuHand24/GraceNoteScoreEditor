import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { createBackend, OWNER, CLIENT_ID } from './gas.js';
import { barNumbers, blankScore, newMeasure, newNote, transposeScore } from '../../src/core/score.js';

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
  assert.equal(r.data.api, 3);
  assert.equal(r.data.user.email, OWNER);
  assert.equal(r.data.user.role, 'admin');
  assert.equal(r.data.user.named, false);
  assert.deepEqual(r.data.user.perms, ALL_PERMS);
  const info = JSON.parse(b.context.doGet().text);
  assert.equal(info.ok, true);
  assert.equal(info.data.api, 3);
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
  assert.equal(me.data.api, 3);
  assert.equal(me.data.ai, true);
  assert.deepEqual(me.data.user.perms, ALL_PERMS);
  const administering = [
    { action: 'listMembers' }, { action: 'saveMember', email: 'x@example.com', role: 'admin' },
    { action: 'saveMember', email: 'member@example.com', role: 'admin' }, { action: 'removeMember', email: OWNER },
    { action: 'listRemoved' }, { action: 'restoreSong', id: 'song1' }, { action: 'purgeSong', id: 'song1' },
    { action: 'listRemovedWeeks' }, { action: 'restoreWeek', date: '2027-01-03', removedAt: '2027-01-04T00:00:00.000Z' },
    { action: 'purgeWeek', date: '2027-01-03', removedAt: '2027-01-04T00:00:00.000Z' },
    { action: 'listLog' }, { action: 'logBackup', kind: 'backup', counts: { songs: 0, weeks: 0, members: 0 } },
    { action: 'exportData' },
    { action: 'importSong', score: score('imp1'), musicxml: '<score-partwise/>', meta: { rev: 1, updatedAt: '2027-01-01T00:00:00.000Z' } },
    { action: 'importWeeks', weeks: [] }, { action: 'importMembers', members: [] }, { action: 'importLog', entries: [] },
    { action: 'putOriginal', id: 'song1', page: 0, mime: 'image/png', data: 'AAAA', restoring: true },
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
      ['setName', { action: 'setName', name: '成員' + seq }, 'ok'],
      ['logExport', { action: 'logExport', format: 'pdf', songs: ['existing'] }, 'ok'],
      ['listSongs', { action: 'listSongs' }, 'ok'],
      ['getSong', { action: 'getSong', id: 'existing' }, 'ok'],
      ['getOriginals', { action: 'getOriginals', id: 'existing' }, 'ok'],
      ['listWeeks', { action: 'listWeeks' }, 'ok'],
      ['saveWeek', { action: 'saveWeek', week: { date: '2027-01-03', items: curWeek.items, rev: curWeek.rev } }, expected.week ? 'ok' : 'forbidden'],
      ['deleteWeek', { action: 'deleteWeek', date: '2027-01-10' }, expected.week ? 'ok' : 'forbidden'],
      ['saveSong:new', save(w.member, score(newId)), expected.import ? 'ok' : 'forbidden'],
      ['saveSong:edit', save(w.member, score('existing', { title: 'Edited ' + seq }), curSong.rev), expected.edit ? 'ok' : 'forbidden'],
      ['putOriginal', { action: 'putOriginal', id: 'existing', page: 0, mime: 'image/png', data: 'AAAA' }, (expected.import || expected.edit) ? 'ok' : 'forbidden'],
      ['putOriginal:restoring', { action: 'putOriginal', id: 'existing', page: 0, mime: 'image/png', data: 'AAAA', restoring: true }, 'forbidden'],
      ['ask', { action: 'ask', prompt: 'p', images: [{ mimeType: 'image/png', data: 'AAAA' }] }, (expected.import || expected.edit) ? 'ok' : 'forbidden'],
      ['deleteSong', { action: 'deleteSong', id: 'existing' }, expected.remove ? 'ok' : 'forbidden'],
      ['listMembers', { action: 'listMembers' }, 'forbidden'],
      ['saveMember', { action: 'saveMember', email: 'x@example.com', role: 'member' }, 'forbidden'],
      ['removeMember', { action: 'removeMember', email: OWNER }, 'forbidden'],
      ['listRemoved', { action: 'listRemoved' }, 'forbidden'],
      ['restoreSong', { action: 'restoreSong', id: 'existing' }, 'forbidden'],
      ['purgeSong', { action: 'purgeSong', id: 'existing' }, 'forbidden'],
      ['listRemovedWeeks', { action: 'listRemovedWeeks' }, 'forbidden'],
      ['restoreWeek', { action: 'restoreWeek', date: '2027-01-03', removedAt: '2027-01-04T00:00:00.000Z' }, 'forbidden'],
      ['purgeWeek', { action: 'purgeWeek', date: '2027-01-03', removedAt: '2027-01-04T00:00:00.000Z' }, 'forbidden'],
      ['setName:other', { action: 'setName', email: OWNER, name: 'Nope' }, 'forbidden'],
      ['listLog', { action: 'listLog' }, 'forbidden'],
      ['logBackup', { action: 'logBackup', kind: 'backup', counts: { songs: 0, weeks: 0, members: 0 } }, 'forbidden'],
      ['exportData', { action: 'exportData' }, 'forbidden'],
      ['importSong', { action: 'importSong', score: score('imp_' + seq), musicxml: '<score-partwise/>', meta: { rev: 1, updatedAt: '2027-01-01T00:00:00.000Z' } }, 'forbidden'],
      ['importWeeks', { action: 'importWeeks', weeks: [] }, 'forbidden'],
      ['importMembers', { action: 'importMembers', members: [] }, 'forbidden'],
      ['importLog', { action: 'importLog', entries: [] }, 'forbidden'],
    ];
    const adminOnlyLabels = new Set([
      'listMembers', 'saveMember', 'removeMember', 'listRemoved', 'restoreSong', 'purgeSong',
      'listRemovedWeeks', 'restoreWeek', 'purgeWeek', 'setName:other',
      'listLog', 'logBackup', 'exportData', 'importSong', 'importWeeks', 'importMembers', 'importLog', 'putOriginal:restoring',
    ]);
    for (const [label, req, want] of cases) {
      const res = w.post({ ...req, session: w.member });
      assert.equal(code(res), want, `perms=${JSON.stringify(perms)} action=${label}`);
      if (want === 'forbidden' && !adminOnlyLabels.has(label)) {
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
  assert.deepEqual([...membersSheet.rows[0]].map(c => c.value), ['email', 'role', 'perms', 'name']);
  assert.deepEqual([...songsSheet.rows[0]].map(c => c.value).slice(-2), ['removedAt', 'removedBy']);
  const beforeMembers = membersSheet.rows.length;
  b.context.setup();
  assert.equal(membersSheet.rows.length, beforeMembers);
  assert.deepEqual([...membersSheet.rows[0]].map(c => c.value), ['email', 'role', 'perms', 'name']);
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


/* ---------- api 3: names, log, moving ---------- */

test('names: setName, user.named, listMembers, saveMember preserves name, listRemoved.removedByName, lock', () => {
  const w = world();
  const me0 = w.post({ action: 'me', session: w.member }).data.user;
  assert.equal(me0.name, 'Test Person');
  assert.equal(me0.named, false);
  assert.equal(w.post({ action: 'listMembers', session: w.admin }).data.find(m => m.email === 'member@example.com').name, '');

  // Validation: empty, whitespace, control-only, > 40 chars, non-string
  for (const bad of ['', '   ', '\u0000\t\n ', '字'.repeat(41), null, undefined, 123, {}]) {
    assert.equal(code(w.post({ action: 'setName', session: w.member, name: bad })), 'bad', JSON.stringify(bad));
  }

  // Control characters stripped and trimmed; passing someone else's email is forbidden
  assert.equal(code(w.post({ action: 'setName', session: w.member, email: OWNER, name: '冒充' })), 'forbidden');
  assert.equal(w.post({ action: 'me', session: w.admin }).data.user.named, false);
  const set1 = w.post({ action: 'setName', session: w.member, name: '  \u0007樂手\u001f甲  ' });
  assert.equal(code(set1), 'ok');
  assert.deepEqual(set1.data, { email: 'member@example.com', name: '樂手甲', named: true, role: 'member', perms: ALL_PERMS });
  assert.equal(w.post({ action: 'me', session: w.member }).data.user.name, '樂手甲');
  assert.equal(w.post({ action: 'me', session: w.member }).data.user.named, true);

  // Exactly 40 characters is allowed, and formula-like names stay plain text
  assert.equal(code(w.post({ action: 'setName', session: w.member, name: '字'.repeat(40) })), 'ok');
  assert.equal(code(w.post({ action: 'setName', session: w.member, name: '=1+1' })), 'ok');
  assert.ok(w.sheet('members').rows.flat().every(c => !c.formula));
  assert.equal(code(w.post({ action: 'setName', session: w.member, name: '樂手甲' })), 'ok');

  // New login also sees filled-in name and named: true
  const relog = w.post({ action: 'login', credential: w.idToken('member@example.com', { name: 'Google Name' }) }).data;
  assert.equal(relog.user.name, '樂手甲');
  assert.equal(relog.user.named, true);

  // saveMember keeps the filled-in name
  const saved = w.post({ action: 'saveMember', session: w.admin, email: 'member@example.com', role: 'member', perms: ['week', 'remove'] });
  assert.equal(code(saved), 'ok');
  assert.equal(saved.data.name, '樂手甲');
  assert.equal(w.post({ action: 'listMembers', session: w.admin }).data.find(m => m.email === 'member@example.com').name, '樂手甲');

  // listRemoved includes removedByName (known vs unknown)
  assert.equal(code(w.post(save(w.admin, score('s1', { title: '第一首' })))), 'ok');
  assert.equal(code(w.post(save(w.admin, score('s2', { title: '第二首' })))), 'ok');
  assert.equal(code(w.post({ action: 'deleteSong', session: w.member, id: 's1' })), 'ok');
  assert.equal(code(w.post({ action: 'deleteSong', session: w.admin, id: 's2' })), 'ok');
  const removed = w.post({ action: 'listRemoved', session: w.admin }).data;
  assert.equal(removed.find(s => s.id === 's1').removedByName, '樂手甲');
  assert.equal(removed.find(s => s.id === 's2').removedByName, '', 'unnamed owner has empty removedByName');

  // If the member is removed later, removedByName becomes ''
  assert.equal(code(w.post({ action: 'removeMember', session: w.admin, email: 'member@example.com' })), 'ok');
  assert.equal(w.post({ action: 'listRemoved', session: w.admin }).data.find(s => s.id === 's1').removedByName, '');

  // setName runs under the script lock
  w.state.locked = true;
  assert.equal(code(w.post({ action: 'setName', session: w.admin, name: '管理員' })), 'conflict');
  w.state.locked = false;
});

test('barNumbers port in Code.gs matches src/core/score.js on pickup, split bars, key and time changes', () => {
  const b = createBackend();
  const n = (d = 'q', over = {}) => newNote({ p: { step: 'C', alter: 0, oct: 4 }, d, ...over });
  const m = (notes, over = {}) => newMeasure({ notes, ...over });
  const cases = [
    ['plain 4/4', blankScore({ time: '4/4', measures: 5 })],
    ['single short bar is not a pickup', { key: 'C', time: '4/4', measures: [m([n('q')])] }],
    ['pickup + full bars + completing last', {
      key: 'C', time: '4/4',
      measures: [
        m([n('q')]),
        m([n('w')]),
        m([n('h'), n('h')]),
        m([n('h', { dots: 1 })]),
      ],
    }],
    ['split bars by newSystem, end repeat, start repeat', {
      key: 'G', time: '4/4',
      measures: [
        m([n('w')]),
        m([n('h')], { end: 'double' }),
        m([n('h')]),
        m([n('q')]),
        m([n('h', { dots: 1 })], { newSystem: true }),
        m([n('h')]),
        m([n('h')], { start: 'repeat' }),
        m([n('w')]),
      ],
    }],
    ['pickup + key and time changes + triplets + 6/8', {
      key: 'F', time: '3/4',
      measures: [
        m([n('e')]),
        m([n('q'), n('q'), n('q')]),
        m([n('q', { tuplet: 3 }), n('q', { tuplet: 3 }), n('q', { tuplet: 3 }), n('h')], { time: '4/4', key: 'G' }),
        m([n('q'), n('q')], { end: 'repeat' }),
        m([n('q'), n('q')]),
        m([n('q', { dots: 1 }), n('q', { dots: 1 })], { time: '6/8', key: 'Bb' }),
        m([n('q')], { time: '2/4' }),
        m([n('q')], { newSystem: true }),
      ],
    }],
  ];
  for (const [label, sc] of cases) {
    assert.deepEqual(b.context.barNumbers(sc), barNumbers(sc), label);
  }
});

test('log: song add/edit diffs, transposition, internal-only, unreadable old file, no lyrics leaked', () => {
  const w = world();
  const pitch = (step, oct = 4, alter = 0) => ({ step, alter, oct });
  const bar = (id, step, over = {}) => newMeasure({
    id,
    notes: [
      newNote({ id: id + 'n1', p: pitch(step), d: 'h', lyrics: ['字'] }),
      newNote({ id: id + 'n2', p: pitch(step), d: 'h', lyrics: ['詞'] }),
    ],
    chords: [{ at: 0, text: 'C' }],
    ...over,
  });

  // song.add for all 4 sources
  for (const [src, want] of [['jianpu', '匯入簡譜'], ['staff', '匯入五線譜'], ['musicxml', '匯入 MusicXML'], ['blank', '新增空白譜']]) {
    assert.equal(code(w.post(save(w.admin, score('src_' + src, { title: '譜' + src, source: src })))), 'ok');
    const latest = w.post({ action: 'listLog', session: w.admin, limit: 1 }).data.entries[0];
    assert.equal(latest.action, 'song.add');
    assert.equal(latest.target, 'src_' + src);
    assert.equal(latest.detail, want);
  }

  // Create a song with pickup (bar 0) + 10 full bars (bars 1..10) + split bar (bar 11 in two halves)
  const baseMeasures = [
    newMeasure({ id: 'm0', notes: [newNote({ id: 'm0n1', p: pitch('G'), d: 'q', lyrics: ['起'] })] }),
    ...Array.from({ length: 10 }, (_, idx) => bar('m' + (idx + 1), 'C')),
    newMeasure({ id: 'm11a', notes: [newNote({ id: 'm11an1', p: pitch('E'), d: 'h' })], end: 'double' }),
    newMeasure({ id: 'm11b', notes: [newNote({ id: 'm11bn1', p: pitch('G'), d: 'h' })] }),
  ];
  let cur = score('edit1', {
    title: '原歌名', key: 'C', time: '4/4', tempo: 72, source: 'blank', measures: baseMeasures,
  });
  assert.equal(code(w.post(save(w.admin, cur))), 'ok');
  let rev = 1;
  const editAndLog = next => {
    const res = w.post(save(w.admin, next, rev));
    assert.equal(code(res), 'ok');
    rev = res.data.rev;
    cur = next;
    return w.post({ action: 'listLog', session: w.admin, limit: 1 }).data.entries[0];
  };

  // Field edits
  const eFields = editAndLog({
    ...cur, title: '新歌名', tempo: 80, time: '3/4', titleEn: 'New Title',
    lyricist: '甲', composer: '乙', translator: '丙', copyright: 'Public Domain', order: ['V', 'C'],
  });
  assert.equal(eFields.action, 'song.edit');
  for (const piece of ['歌名「原歌名」→「新歌名」', '拍速 72→80', '拍號 4/4→3/4', '英文歌名', '作詞', '作曲', '譯詞', '版權', '歌序 預設 → V C']) {
    assert.ok(eFields.detail.includes(piece), `missing "${piece}" in "${eFields.detail}"`);
  }

  // Restore time 4/4 so bar numbers are clean again (0, 1..10, 11, 11)
  editAndLog({ ...cur, time: '4/4' });

  // Bar edits by kind: chords in bars 3 & 5, lyrics in bar 8 (never leak lyric words!), section in bar 1, other in split bar 11, note in pickup
  const secretLyric = '秘密歌詞不可出現';
  const editedBars = {
    ...cur,
    measures: cur.measures.map(m => {
      if (m.id === 'm0') return { ...m, notes: [{ ...m.notes[0], p: pitch('A') }] };
      if (m.id === 'm1') return { ...m, section: 'V' };
      if (m.id === 'm3' || m.id === 'm5') return { ...m, chords: [{ at: 0, text: 'G' }] };
      if (m.id === 'm8') return { ...m, notes: m.notes.map((n, i) => i === 0 ? { ...n, lyrics: [secretLyric] } : n) };
      if (m.id === 'm11b') return { ...m, marks: ['Fine'] };
      return m;
    }),
  };
  const eBars = editAndLog(editedBars);
  assert.ok(eBars.detail.includes('音符：弱起小節'), eBars.detail);
  assert.ok(eBars.detail.includes('和弦：第 3、5 小節'), eBars.detail);
  assert.ok(eBars.detail.includes('歌詞：第 8 小節'), eBars.detail);
  assert.ok(eBars.detail.includes('段落：第 1 小節'), eBars.detail);
  assert.ok(eBars.detail.includes('其他：第 11 小節'), eBars.detail);
  assert.ok(!eBars.detail.includes(secretLyric), 'lyrics must never appear in log');

  // Added and deleted bars counted; > 8 bars of one kind -> 共 N 小節
  const manyChords = {
    ...cur,
    measures: [
      ...cur.measures.slice(0, -1).map((m, i) => i >= 1 && i <= 9 ? { ...m, chords: [{ at: 0, text: 'F' }] } : m),
      bar('added1', 'D'),
      bar('added2', 'E'),
    ],
  };
  const eMany = editAndLog(manyChords);
  assert.ok(eMany.detail.includes('新增 2 小節'), eMany.detail);
  assert.ok(eMany.detail.includes('刪除 1 小節'), eMany.detail);
  assert.ok(eMany.detail.includes('和弦：共 9 小節'), eMany.detail);

  // Transposition: pitches and chords that only moved with key change are NOT listed, while a real chord/lyric edit IS listed
  const transposed = transposeScore(cur, 'D');
  const eTrans = editAndLog({ ...transposed, originalKey: 'C' });
  assert.equal(eTrans.detail, '調性 C→D');

  const transposedPlusEdit = transposeScore(cur, 'F');
  const withOneChordEdit = {
    ...transposedPlusEdit,
    originalKey: 'C',
    measures: transposedPlusEdit.measures.map(m => m.id === 'm4' ? { ...m, chords: [{ at: 0, text: 'Dm7' }] } : m),
  };
  const eTransEdit = editAndLog(withOneChordEdit);
  assert.ok(eTransEdit.detail.includes('調性 D→F'), eTransEdit.detail);
  assert.ok(eTransEdit.detail.includes('和弦：第 4 小節'), eTransEdit.detail);
  assert.ok(!eTransEdit.detail.includes('音符'), eTransEdit.detail);

  // Only internal fields changed -> 校對標記
  const eInternal1 = editAndLog({ ...cur, okBeats: ['m1:4'], review: [{ id: 'r1', mid: 'm1', why: 'beats' }] });
  assert.equal(eInternal1.detail, '校對標記');
  const eInternal2 = editAndLog({
    ...cur,
    measures: cur.measures.map(m => m.id === 'm1' ? { ...m, warnings: ['check'], src: { page: 0, x0: 1, y0: 2, x1: 3, y1: 4 } } : m),
  });
  assert.equal(eInternal2.detail, '校對標記');

  // Unreadable old JSON file -> empty detail, save still succeeds
  const songRow = w.sheet('songs').getDataRange().getValues().find(r => r[0] === 'edit1');
  const jsonFileId = songRow[11];
  w.files.get(jsonFileId).setContent('corrupted {{{ json');
  const eCorrupt = editAndLog({ ...cur, title: '修復後' });
  assert.equal(eCorrupt.action, 'song.edit');
  assert.equal(eCorrupt.detail, '');
  assert.equal(w.post({ action: 'getSong', session: w.admin, id: 'edit1' }).data.score.title, '修復後');
});

test('log: week, member, song lifecycle, export, backup, pagination without full scan, and log write failure', () => {
  const w = world();
  assert.equal(code(w.post({ action: 'setName', session: w.admin, name: '管理甲' })), 'ok');
  assert.equal(code(w.post({ action: 'setName', session: w.member, name: '同工乙' })), 'ok');
  for (let i = 1; i <= 7; i++) {
    assert.equal(code(w.post(save(w.admin, score('s' + i, { title: '詩歌' + i })))), 'ok');
  }

  // Week save diffs & no-op produces no entry
  assert.equal(code(w.post({
    action: 'saveWeek', session: w.member,
    week: { date: '2027-02-07', items: [{ songId: 's1', title: '詩歌1', key: 'C', order: ['V', 'C'] }, { songId: 's2', title: '詩歌2', key: 'G', order: [] }] },
  })), 'ok');
  let log = w.post({ action: 'listLog', session: w.admin, limit: 1 }).data.entries[0];
  assert.equal(log.action, 'week.save');
  assert.equal(log.name, '同工乙');
  assert.ok(log.detail.includes('新增歌單') && log.detail.includes('加入「詩歌1」'), log.detail);

  // Nothing changed in week -> no log entry
  const countBefore = w.sheet('log').getLastRow();
  assert.equal(code(w.post({
    action: 'saveWeek', session: w.member,
    week: { date: '2027-02-07', rev: 1, items: [{ songId: 's1', title: '詩歌1', key: 'C', order: ['V', 'C'] }, { songId: 's2', title: '詩歌2', key: 'G', order: [] }] },
  })), 'ok');
  assert.equal(w.sheet('log').getLastRow(), countBefore, 'unchanged week save writes no log entry');

  // Reorder + add + remove + key change + order change
  assert.equal(code(w.post({
    action: 'saveWeek', session: w.member,
    week: {
      date: '2027-02-07', rev: 2,
      items: [
        { songId: 's3', title: '詩歌3', key: 'D', order: [] },
        { songId: 's1', title: '詩歌1', key: 'D', order: ['V', 'C', 'B'] },
      ],
    },
  })), 'ok');
  log = w.post({ action: 'listLog', session: w.admin, limit: 1 }).data.entries[0];
  for (const part of ['加入「詩歌3」', '移除「詩歌2」', '「詩歌1」調 C→D', '「詩歌1」歌序 V C → V C B']) {
    assert.ok(log.detail.includes(part), `missing "${part}" in "${log.detail}"`);
  }

  // Reorder only
  assert.equal(code(w.post({
    action: 'saveWeek', session: w.member,
    week: {
      date: '2027-02-07', rev: 3,
      items: [
        { songId: 's1', title: '詩歌1', key: 'D', order: ['V', 'C', 'B'] },
        { songId: 's3', title: '詩歌3', key: 'D', order: [] },
      ],
    },
  })), 'ok');
  log = w.post({ action: 'listLog', session: w.admin, limit: 1 }).data.entries[0];
  assert.equal(log.detail, '調整順序');

  // Week remove / restore / purge
  assert.equal(code(w.post({ action: 'deleteWeek', session: w.member, date: '2027-02-07' })), 'ok');
  log = w.post({ action: 'listLog', session: w.admin, limit: 1 }).data.entries[0];
  assert.equal(log.action, 'week.remove');
  assert.ok(log.detail.includes('2 首'), log.detail);
  const remWeek = w.post({ action: 'listRemovedWeeks', session: w.admin }).data[0];
  assert.equal(code(w.post({ action: 'restoreWeek', session: w.admin, date: remWeek.date, removedAt: remWeek.removedAt })), 'ok');
  log = w.post({ action: 'listLog', session: w.admin, limit: 1 }).data.entries[0];
  assert.equal(log.action, 'week.restore');
  assert.ok(log.detail.includes('2 首'), log.detail);
  assert.equal(code(w.post({ action: 'deleteWeek', session: w.member, date: '2027-02-07' })), 'ok');
  const remWeek2 = w.post({ action: 'listRemovedWeeks', session: w.admin }).data[0];
  assert.equal(code(w.post({ action: 'purgeWeek', session: w.admin, date: remWeek2.date, removedAt: remWeek2.removedAt })), 'ok');
  log = w.post({ action: 'listLog', session: w.admin, limit: 1 }).data.entries[0];
  assert.equal(log.action, 'week.purge');
  assert.ok(log.detail.includes('2 首'), log.detail);

  // Song remove / restore / purge
  assert.equal(code(w.post({ action: 'deleteSong', session: w.member, id: 's7' })), 'ok');
  assert.equal(w.post({ action: 'listLog', session: w.admin, limit: 1 }).data.entries[0].action, 'song.remove');
  assert.equal(code(w.post({ action: 'restoreSong', session: w.admin, id: 's7' })), 'ok');
  assert.equal(w.post({ action: 'listLog', session: w.admin, limit: 1 }).data.entries[0].action, 'song.restore');
  assert.equal(code(w.post({ action: 'deleteSong', session: w.admin, id: 's7' })), 'ok');
  assert.equal(code(w.post({ action: 'purgeSong', session: w.admin, id: 's7' })), 'ok');
  assert.equal(w.post({ action: 'listLog', session: w.admin, limit: 1 }).data.entries[0].action, 'song.purge');

  // Member add / edit / remove
  assert.equal(code(w.post({ action: 'saveMember', session: w.admin, email: 'm2@example.com', role: 'member', perms: ['week'] })), 'ok');
  log = w.post({ action: 'listLog', session: w.admin, limit: 1 }).data.entries[0];
  assert.equal(log.action, 'member.add');
  assert.ok(log.detail.includes('排歌單'), log.detail);
  assert.equal(code(w.post({ action: 'saveMember', session: w.admin, email: 'm2@example.com', role: 'admin', perms: ['week', 'edit'] })), 'ok');
  log = w.post({ action: 'listLog', session: w.admin, limit: 1 }).data.entries[0];
  assert.equal(log.action, 'member.edit');
  assert.ok(log.detail.includes('敬拜團成員→管理員') && log.detail.includes('開啟編輯樂譜'), log.detail);
  assert.equal(code(w.post({ action: 'removeMember', session: w.admin, email: 'm2@example.com' })), 'ok');
  log = w.post({ action: 'listLog', session: w.admin, limit: 1 }).data.entries[0];
  assert.deepEqual([log.action, log.detail], ['member.remove', '']);

  // logExport: formats, server titles, unknown skipped, long list shortened, validation
  assert.equal(code(w.post({ action: 'logExport', session: w.member, format: 'pdf', songs: ['s1', 'unknown_id', 's2'] })), 'ok');
  log = w.post({ action: 'listLog', session: w.admin, limit: 1 }).data.entries[0];
  assert.equal(log.action, 'export');
  assert.equal(log.detail, 'PDF：詩歌1、詩歌2');
  assert.equal(log.target, '');

  assert.equal(code(w.post({ action: 'logExport', session: w.member, format: 'musicxml', songs: ['s1'] })), 'ok');
  log = w.post({ action: 'listLog', session: w.admin, limit: 1 }).data.entries[0];
  assert.equal(log.target, 's1');
  assert.deepEqual([log.title, log.detail], ['詩歌1', 'MusicXML']);

  // one song of a week is still that song; the week stands in the detail, with its year when that is not this one
  const year = new Date().getFullYear();
  for (const [week, want] of [[`${year}-02-07`, '2 月 7 日的歌單'], [`${year - 1}-02-08`, `${year - 1} 年 2 月 8 日的歌單`]]) {
    assert.equal(code(w.post({ action: 'logExport', session: w.member, format: 'pdf', songs: ['s1'], week })), 'ok');
    log = w.post({ action: 'listLog', session: w.admin, limit: 1 }).data.entries[0];
    assert.deepEqual([log.target, log.title, log.detail], ['s1', '詩歌1', `PDF，${want}`]);
  }

  assert.equal(code(w.post({ action: 'logExport', session: w.member, format: 'share', songs: ['s1', 's2', 's3', 's4', 's5', 's6'], week: '2027-02-14' })), 'ok');
  log = w.post({ action: 'listLog', session: w.admin, limit: 1 }).data.entries[0];
  assert.equal(log.target, '2027-02-14');
  assert.ok(log.detail.startsWith('分享 PDF：') && log.detail.includes('等 6 首'), log.detail);

  for (const fmt of ['print', 'mscz']) {
    assert.equal(code(w.post({ action: 'logExport', session: w.member, format: fmt, songs: ['s1'] })), 'ok');
  }
  assert.equal(code(w.post({ action: 'logExport', session: w.member, format: 'docx', songs: ['s1'] })), 'bad');
  assert.equal(code(w.post({ action: 'logExport', session: w.member, format: 'pdf', songs: Array(101).fill('s1') })), 'bad');
  assert.equal(code(w.post({ action: 'logExport', session: w.member, format: 'pdf', songs: ['s1'], week: 'bad-date' })), 'bad');

  // logBackup
  assert.equal(code(w.post({ action: 'logBackup', session: w.admin, kind: 'backup', counts: { songs: 6, weeks: 1, members: 2 } })), 'ok');
  assert.equal(w.post({ action: 'listLog', session: w.admin, limit: 1 }).data.entries[0].detail, '6 首歌、1 份歌單、2 位成員');
  assert.equal(code(w.post({ action: 'logBackup', session: w.admin, kind: 'restore', counts: { songs: 6, weeks: 1, members: 2 } })), 'ok');
  assert.equal(w.post({ action: 'listLog', session: w.admin, limit: 1 }).data.entries[0].action, 'backup.restore');
  assert.equal(code(w.post({ action: 'logBackup', session: w.admin, kind: 'other', counts: { songs: 0, weeks: 0, members: 0 } })), 'bad');
  assert.equal(code(w.post({ action: 'logBackup', session: w.admin, kind: 'backup', counts: { songs: -1, weeks: 0, members: 0 } })), 'bad');

  // All log cells are never formulas
  assert.ok(w.sheet('log').rows.flat().every(c => !c.formula));

  // listLog pagination never calls getDataRange and walks all entries newest first
  const logSheet = w.sheet('log');
  const totalExpected = logSheet.getLastRow() - 1;
  const origGetDataRange = logSheet.getDataRange;
  logSheet.getDataRange = () => { throw new Error('listLog must not call getDataRange'); };
  try {
    const collected = [];
    let before = null;
    while (true) {
      const page = w.post({ action: 'listLog', session: w.admin, limit: 5, ...(before ? { before } : {}) });
      assert.equal(code(page), 'ok');
      assert.ok(page.data.entries.length <= 5);
      collected.push(...page.data.entries);
      if (!page.data.next) break;
      before = page.data.next;
    }
    assert.equal(collected.length, totalExpected);
    assert.equal(collected[0].action, 'backup.restore');
    assert.equal(collected.at(-1).action, 'member.add');
  } finally {
    logSheet.getDataRange = origGetDataRange;
  }

  // listLog validation
  assert.equal(code(w.post({ action: 'listLog', session: w.admin, limit: 0 })), 'bad');
  assert.equal(code(w.post({ action: 'listLog', session: w.admin, before: 'abc' })), 'bad');
  assert.equal(code(w.post({ action: 'listLog', session: w.admin, before: '0' })), 'bad');

  // Log tab throws while saving -> actions still succeed and console.error leaks no personal data
  w.logs.length = 0;
  logSheet.appendRow = () => { throw new Error('sheet full'); };
  const savedOk = w.post(save(w.admin, score('s_during_log_err', { title: '機密標題' })));
  assert.equal(code(savedOk), 'ok');
  assert.equal(w.post({ action: 'getSong', session: w.admin, id: 's_during_log_err' }).data.score.title, '機密標題');
  assert.equal(code(w.post({ action: 'setName', session: w.member, name: '新名稱' })), 'ok');
  assert.equal(code(w.post({ action: 'logExport', session: w.member, format: 'pdf', songs: ['s1'] })), 'ok');
  assert.ok(w.logs.length >= 3);
  for (const line of w.logs) {
    assert.ok(!line.includes(OWNER) && !line.includes('member@example.com') && !line.includes('機密標題') && !line.includes('新名稱'), line);
  }
});

test('a full Drive is told as such, and a daily limit is not', () => {
  const w = world();
  assert.equal(code(w.post(save(w.admin, score('s1', { title: '詩歌1' })))), 'ok');
  const again = () => w.post(save(w.admin, score('s1', { title: '改過' }), 1));
  w.state.readOnly = true;
  assert.deepEqual(again().error, { code: 'quota', message: '雲端硬碟空間已滿，沒有存檔' });
  assert.equal(code(w.post({ action: 'saveWeek', session: w.admin, week: { date: '2027-01-03', items: [] } })), 'quota');
  assert.equal(code(w.post({ action: 'getSong', session: w.admin, id: 's1' })), 'ok');
  // in another language: by the room that is left
  w.state.refusal = 'Limite de stockage atteinte';
  assert.equal(code(again()), 'bad');
  w.state.storageUsed = () => 15 * 1024 ** 3 - 20;
  assert.equal(code(again()), 'quota');
  w.state.storageLimit = () => { throw new Error('not now'); };
  assert.equal(code(again()), 'bad');
  w.state.refusal = 'Service invoked too many times for one day: drive';
  assert.equal(code(again()), 'bad');
});

test('a save cut off half way leaves no song without its files, no stray files and the old score', () => {
  const w = world();
  assert.equal(code(w.post(save(w.admin, score('s1', { title: '舊的' })))), 'ok');
  const kept = () => [...w.files.values()].filter(f => f.blob && !f.trashed).length, files = kept();
  const get = () => w.post({ action: 'getSong', session: w.admin, id: 's1' }).data;
  const image = { action: 'putOriginal', session: w.admin, id: 's1', page: 0, mime: 'image/png', data: 'AAAA' };
  const moved = { action: 'importSong', session: w.admin, score: score('s2'), musicxml: '<a/>', meta: { rev: 1, updatedAt: '2027-01-01T00:00:00.000Z', removedAt: '', removedBy: '' } };
  for (const [request, writes] of [[save(w.admin, score('s2')), 3], [moved, 3], [image, 2]]) {
    for (let n = 0; n < writes; n++) {
      w.state.writesLeft = n;
      assert.equal(code(w.post(request)), 'quota', `${request.action} after ${n}`);
      w.state.writesLeft = null;
      assert.deepEqual([kept(), w.post({ action: 'listSongs', session: w.admin }).data.map(s => s.id)], [files, ['s1']], `${request.action} after ${n}`);
    }
  }
  assert.deepEqual(w.post({ action: 'getOriginals', session: w.admin, id: 's1' }).data, []);
  // an edit: the third write is the one that puts the score back
  w.state.writesLeft = 0;
  assert.equal(code(w.post(save(w.admin, score('s1', { title: '新的' }), 1))), 'quota');
  w.state.writesLeft = null;
  assert.deepEqual([get().score.title, get().meta.rev], ['舊的', 1]);
  const xml = [...w.files.values()].find(f => f.blob?.getName() === 's1.musicxml'), set = xml.setContent;
  xml.setContent = () => { throw new Error('Drive storage quota exceeded'); };
  assert.equal(code(w.post(save(w.admin, score('s1', { title: '新的' }), 1))), 'quota');
  xml.setContent = set;
  assert.deepEqual([get().score.title, get().meta.rev], ['舊的', 1]);
  assert.equal(code(w.post(save(w.admin, score('s1', { title: '新的' }), 1))), 'ok');
});

test('old sheet without name column and log tab works without running setup()', () => {
  const b = createBackend();
  const admin = b.login(OWNER);
  assert.equal(code(b.post(save(admin, score('old1', { title: '舊歌' })))), 'ok');

  // Remove log tab and trim members sheet to 3 columns (api 2 layout)
  const book = b.books.get(b.properties.get('SHEET_ID'));
  book.sheets.delete('log');
  const membersSheet = b.sheet('members');
  membersSheet.rows.forEach(r => { r.length = 3; });

  // Read actions do NOT create the log tab
  assert.deepEqual(b.post({ action: 'listLog', session: admin }).data, { entries: [], next: null });
  assert.equal(b.sheet('log'), undefined);
  assert.equal(code(b.post({ action: 'exportData', session: admin })), 'ok');
  assert.equal(b.sheet('log'), undefined);

  // Write actions work without setup() and lazily create log tab and write column 4 of members
  const named = b.post({ action: 'setName', session: admin, name: '擁有者' });
  assert.equal(code(named), 'ok');
  assert.equal(named.data.name, '擁有者');
  assert.equal(named.data.named, true);
  assert.ok(b.sheet('log'), 'log tab created on first write');
  assert.equal(b.post({ action: 'listLog', session: admin }).data.entries[0].action, 'member.name');
  assert.equal(b.post({ action: 'listMembers', session: admin }).data[0].name, '擁有者');
});

test('exportData works when Drive is full (every write throws) and lock is busy, and reports storage', () => {
  const w = world();
  assert.equal(code(w.post({ action: 'saveMember', session: w.admin, email: 'member@example.com', role: 'member', perms: ['week', 'edit'] })), 'ok');
  assert.equal(code(w.post({ action: 'saveMember', session: w.admin, email: 'member@example.com', role: 'admin' })), 'ok');
  assert.equal(code(w.post(save(w.admin, score('a1', { title: '曲一' })))), 'ok');
  assert.equal(code(w.post({ action: 'putOriginal', session: w.admin, id: 'a1', page: 0, mime: 'image/png', data: btoa('img0') })), 'ok');

  // Lock busy AND every write throws
  w.state.locked = true;
  w.state.readOnly = true;

  const exp = w.post({ action: 'exportData', session: w.admin });
  assert.equal(code(exp), 'ok');
  assert.equal(exp.data.songs.length, 1);
  assert.deepEqual(exp.data.songs[0].pages, [0]);
  // Stored perms preserved even for an admin
  assert.deepEqual(exp.data.members.find(m => m.email === 'member@example.com').perms, ['week', 'edit']);
  assert.deepEqual(exp.data.storage, { used: 1024 * 1024, limit: 15 * 1024 * 1024 * 1024 });

  // Reading songs, originals and log also works read-only
  assert.equal(code(w.post({ action: 'getSong', session: w.admin, id: 'a1' })), 'ok');
  assert.equal(code(w.post({ action: 'getOriginals', session: w.admin, id: 'a1' })), 'ok');
  assert.equal(code(w.post({ action: 'listLog', session: w.admin })), 'ok');

  // Unknown storage limit -> limit: null; storageUsed throws -> storage: null
  w.state.storageLimit = () => -1;
  assert.deepEqual(w.post({ action: 'exportData', session: w.admin }).data.storage, { used: 1024 * 1024, limit: null });
  w.state.storageLimit = () => { throw new Error('unknown'); };
  assert.deepEqual(w.post({ action: 'exportData', session: w.admin }).data.storage, { used: 1024 * 1024, limit: null });
  w.state.storageUsed = () => { throw new Error('unavailable'); };
  assert.equal(w.post({ action: 'exportData', session: w.admin }).data.storage, null);
});

test('import actions validate inputs strictly and respect limits', () => {
  const w = world();
  const goodMeta = { rev: 2, updatedAt: '2027-01-01T00:00:00.000Z', removedAt: '', removedBy: '' };

  // importSong shares saveSong validation + checks meta
  assert.equal(code(w.post({ action: 'importSong', session: w.admin, score: score('../bad'), musicxml: '<s/>', meta: goodMeta })), 'bad');
  assert.equal(code(w.post({ action: 'importSong', session: w.admin, score: score('ok1'), musicxml: 'notxml', meta: goodMeta })), 'bad');
  assert.equal(code(w.post({ action: 'importSong', session: w.admin, score: score('ok1'), musicxml: '<s/>', meta: null })), 'bad');
  assert.equal(code(w.post({ action: 'importSong', session: w.admin, score: score('ok1'), musicxml: '<s/>', meta: { ...goodMeta, rev: 0 } })), 'bad');
  assert.equal(code(w.post({ action: 'importSong', session: w.admin, score: score('ok1'), musicxml: '<s/>', meta: { ...goodMeta, updatedAt: 'nope' } })), 'bad');
  assert.equal(code(w.post({ action: 'importSong', session: w.admin, score: score('ok1'), musicxml: '<s/>', meta: { ...goodMeta, removedBy: 'member@example.com' } })), 'bad');
  assert.equal(code(w.post({ action: 'importSong', session: w.admin, score: score('ok1'), musicxml: '<s/>', meta: { ...goodMeta, removedAt: '2027-01-02T00:00:00.000Z', removedBy: '=bad@x.com' } })), 'bad');

  // importWeeks allows nonexistent songId, validates strictly and caps at 500
  assert.equal(code(w.post({ action: 'importWeeks', session: w.admin, weeks: Array(501).fill({ date: '2027-01-03', items: [] }) })), 'bad');
  assert.equal(code(w.post({ action: 'importWeeks', session: w.admin, weeks: [{ date: 'bad', items: [] }] })), 'bad');
  assert.equal(code(w.post({ action: 'importWeeks', session: w.admin, weeks: [{ date: '2027-01-03', items: [{ songId: '../x', order: [] }] }] })), 'bad');
  assert.deepEqual(w.post({
    action: 'importWeeks', session: w.admin,
    weeks: [{ date: '2027-01-03', rev: 3, items: [{ songId: 'deleted_long_ago', title: '舊歌', key: 'G', order: ['V1'] }] }],
  }).data, { added: 1, skipped: 0 });

  // importMembers validates strictly, enforces LIMITS.members, logs added emails
  assert.equal(code(w.post({ action: 'importMembers', session: w.admin, members: [{ email: '=1+1@x.com', role: 'member' }] })), 'bad');
  assert.equal(code(w.post({ action: 'importMembers', session: w.admin, members: [{ email: 'x@example.com', role: 'leader' }] })), 'bad');
  assert.equal(code(w.post({ action: 'importMembers', session: w.admin, members: [{ email: 'x@example.com', role: 'member', perms: ['bogus'] }] })), 'bad');
  assert.equal(code(w.post({ action: 'importMembers', session: w.admin, members: [{ email: 'x@example.com', role: 'member', name: 'a'.repeat(41) }] })), 'bad');
  const tooMany = Array.from({ length: 499 }, (_, i) => ({ email: `u${i}@example.com`, role: 'member', perms: [] }));
  assert.equal(code(w.post({ action: 'importMembers', session: w.admin, members: tooMany })), 'bad', '2 existing + 499 > 500 limit');
  const impM = w.post({
    action: 'importMembers', session: w.admin,
    members: [
      { email: OWNER, role: 'member', perms: [], name: 'Should Skip' },
      { email: 'new1@example.com', role: 'member', perms: ['week'], name: '新同工' },
      { email: 'new2@example.com', role: 'admin', perms: ['edit'], name: '' },
    ],
  });
  assert.deepEqual(impM.data, { added: 2, skipped: 1 });
  const recentLogs = w.post({ action: 'listLog', session: w.admin, limit: 2 }).data.entries;
  assert.deepEqual(recentLogs.map(e => e.action), ['member.add', 'member.add']);
  assert.deepEqual(recentLogs.map(e => e.target).sort(), ['new1@example.com', 'new2@example.com']);

  // importLog validates strictly, deduplicates, and sorts by time
  assert.equal(code(w.post({ action: 'importLog', session: w.admin, entries: Array(501).fill({}) })), 'bad');
  assert.equal(code(w.post({
    action: 'importLog', session: w.admin,
    entries: [{ at: '2027-01-01T00:00:00.000Z', email: OWNER, name: 'A', action: 'evil.action', target: '', title: '', detail: '' }],
  })), 'bad');
  assert.equal(code(w.post({
    action: 'importLog', session: w.admin,
    entries: [{ at: 'not-a-date', email: OWNER, name: 'A', action: 'export', target: '', title: '', detail: '' }],
  })), 'bad');
});

test('full round trip: export from full read-only backend, restore twice into empty backend, verify everything', () => {
  // 1. Fill backend 1
  const b1 = createBackend();
  const admin1 = b1.login(OWNER);
  assert.equal(code(b1.post({ action: 'setName', session: admin1, name: '主管理' })), 'ok');
  assert.equal(code(b1.post({ action: 'saveMember', session: admin1, email: 'alice@example.com', role: 'member', perms: ['week', 'edit'] })), 'ok');
  const alice1 = b1.login('alice@example.com');
  assert.equal(code(b1.post({ action: 'setName', session: alice1, name: '愛麗絲' })), 'ok');
  // Promote alice to admin (keeping her stored perms ['week', 'edit'])
  assert.equal(code(b1.post({ action: 'saveMember', session: admin1, email: 'alice@example.com', role: 'admin' })), 'ok');
  assert.equal(code(b1.post({ action: 'saveMember', session: admin1, email: 'bob@example.com', role: 'member', perms: [] })), 'ok');

  // Songs: active song with 2 revisions and 2 original pages, removed song with 1 original page, plus a song later purged
  const sActive = score('song_a', { title: '讚美曲', key: 'G', tempo: 84, source: 'staff', measures: [newMeasure({ id: 'ma1', notes: [newNote({ p: { step: 'G', alter: 0, oct: 4 }, d: 'w' })] })] });
  assert.equal(code(b1.post(save(admin1, sActive))), 'ok');
  const sActiveV2 = { ...sActive, title: '讚美曲修訂', tempo: 88 };
  assert.equal(code(b1.post(save(admin1, sActiveV2, 1))), 'ok');
  assert.equal(code(b1.post({ action: 'putOriginal', session: admin1, id: 'song_a', page: 0, mime: 'image/png', data: btoa('page-zero-bytes') })), 'ok');
  assert.equal(code(b1.post({ action: 'putOriginal', session: admin1, id: 'song_a', page: 1, mime: 'image/jpeg', data: btoa('page-one-bytes') })), 'ok');

  const sRemoved = score('song_r', { title: '待刪曲', key: 'D', source: 'jianpu' });
  assert.equal(code(b1.post(save(alice1, sRemoved))), 'ok');
  assert.equal(code(b1.post({ action: 'putOriginal', session: alice1, id: 'song_r', page: 0, mime: 'application/pdf', data: btoa('removed-orig-pdf') })), 'ok');
  assert.equal(code(b1.post({ action: 'deleteSong', session: alice1, id: 'song_r' })), 'ok');

  const sGone = score('song_gone', { title: '已永刪' });
  assert.equal(code(b1.post(save(admin1, sGone))), 'ok');
  assert.equal(code(b1.post({
    action: 'saveWeek', session: admin1,
    week: {
      date: '2027-03-07',
      items: [{ songId: 'song_a', title: '讚美曲修訂', key: 'A', order: ['V', 'C'], tempo: 88 }],
    },
  })), 'ok');
  // Remove that week once, then recreate a live week on the same date, and also remove a later week so lastUsed must ignore it
  assert.equal(code(b1.post({ action: 'deleteWeek', session: alice1, date: '2027-03-07' })), 'ok');
  assert.equal(code(b1.post({
    action: 'saveWeek', session: admin1,
    week: {
      date: '2027-03-07',
      items: [
        { songId: 'song_a', title: '讚美曲修訂', key: 'G', order: ['V', 'C'], tempo: 88 },
        { songId: 'song_gone', title: '已永刪', key: 'C', order: [] },
      ],
    },
  })), 'ok');
  assert.equal(code(b1.post({
    action: 'saveWeek', session: admin1,
    week: { date: '2027-03-14', items: [{ songId: 'song_a', title: '讚美曲修訂', key: 'G', order: [] }] },
  })), 'ok');
  assert.equal(code(b1.post({ action: 'deleteWeek', session: alice1, date: '2027-03-14' })), 'ok');
  assert.equal(code(b1.post({ action: 'deleteSong', session: admin1, id: 'song_gone' })), 'ok');
  assert.equal(code(b1.post({ action: 'purgeSong', session: admin1, id: 'song_gone' })), 'ok');
  assert.equal(code(b1.post({ action: 'logExport', session: alice1, format: 'pdf', songs: ['song_a'], week: '2027-03-07' })), 'ok');

  // 2. Freeze backend 1 (Drive completely full, write lock busy) and read everything out with admin read actions
  b1.state.readOnly = true;
  b1.state.locked = true;
  const dump = b1.post({ action: 'exportData', session: admin1 }).data;
  const songPayloads = dump.songs.map(meta => ({
    meta,
    song: b1.post({ action: 'getSong', session: admin1, id: meta.id }).data,
    originals: b1.post({ action: 'getOriginals', session: admin1, id: meta.id }).data,
  }));
  const logPages = [];
  let cursor = null;
  while (true) {
    const p = b1.post({ action: 'listLog', session: admin1, limit: 4, ...(cursor ? { before: cursor } : {}) }).data;
    logPages.push(p.entries);
    if (!p.next) break;
    cursor = p.next;
  }
  const allLog1 = logPages.flat();
  assert.ok(allLog1.length >= 10);

  // 3. Restore into an empty second backend — TWICE (simulating an interrupted restore re-run)
  const b2 = createBackend();
  const admin2 = b2.login(OWNER);

  const runRestore = () => {
    const songResults = [];
    for (const item of songPayloads) {
      const r = b2.post({
        action: 'importSong', session: admin2,
        score: item.song.score,
        musicxml: '<score-partwise><id>' + item.meta.id + '</id></score-partwise>',
        meta: {
          rev: item.meta.rev,
          updatedAt: item.meta.updatedAt,
          removedAt: item.meta.removedAt,
          removedBy: item.meta.removedBy,
        },
      });
      assert.equal(code(r), 'ok');
      songResults.push(r.data.added);
      for (const orig of item.originals) {
        const pr = b2.post({
          action: 'putOriginal', session: admin2,
          id: item.meta.id, page: orig.page, mime: orig.mime, data: orig.data, restoring: true,
        });
        assert.equal(code(pr), 'ok');
      }
    }
    const wRes = b2.post({ action: 'importWeeks', session: admin2, weeks: dump.weeks }).data;
    const mRes = b2.post({ action: 'importMembers', session: admin2, members: dump.members }).data;
    let logAdded = 0, logSkipped = 0;
    // Import pages in newest-first order to prove importLog sorts by time
    for (const page of logPages) {
      const lr = b2.post({ action: 'importLog', session: admin2, entries: page }).data;
      logAdded += lr.added;
      logSkipped += lr.skipped;
    }
    return { songResults, wRes, mRes, logAdded, logSkipped };
  };

  const first = runRestore();
  assert.deepEqual(first.songResults, [true, true]);
  assert.deepEqual(first.wRes, { added: 3, skipped: 0 }); // 1 live + 2 removed weeks
  assert.deepEqual(first.mRes, { added: 2, skipped: 1 }); // OWNER already exists in b2
  assert.equal(first.logAdded, allLog1.length);
  assert.equal(first.logSkipped, 0);
  const filesAfterFirst = b2.files.size;

  // Second run adds nothing and creates no new files
  const second = runRestore();
  assert.deepEqual(second.songResults, [false, false]);
  assert.deepEqual(second.wRes, { added: 0, skipped: 3 });
  assert.deepEqual(second.mRes, { added: 0, skipped: 3 });
  assert.equal(second.logAdded, 0);
  assert.equal(second.logSkipped, allLog1.length);
  assert.equal(b2.files.size, filesAfterFirst, 'second restore writes no extra files');

  assert.equal(code(b2.post({
    action: 'logBackup', session: admin2, kind: 'restore',
    counts: { songs: dump.songs.length, weeks: dump.weeks.length, members: dump.members.length },
  })), 'ok');

  // 4. Compare everything between backend 1 and backend 2
  assert.deepEqual(b2.post({ action: 'listSongs', session: admin2 }).data, b1.post({ action: 'listSongs', session: admin1 }).data);
  assert.deepEqual(b2.post({ action: 'listWeeks', session: admin2 }).data, b1.post({ action: 'listWeeks', session: admin1 }).data);
  assert.deepEqual(b2.post({ action: 'listRemoved', session: admin2 }).data, b1.post({ action: 'listRemoved', session: admin1 }).data);
  assert.deepEqual(b2.post({ action: 'listRemovedWeeks', session: admin2 }).data, b1.post({ action: 'listRemovedWeeks', session: admin1 }).data);
  assert.equal(b2.post({ action: 'listSongs', session: admin2 }).data[0].lastUsed, '2027-03-07', 'lastUsed ignores removed 2027-03-14 week');
  for (const item of songPayloads) {
    assert.deepEqual(b2.post({ action: 'getSong', session: admin2, id: item.meta.id }).data.score, item.song.score);
    assert.deepEqual(b2.post({ action: 'getOriginals', session: admin2, id: item.meta.id }).data, item.originals);
  }

  // Members: alice & bob preserved with names and stored perms (demoting alice restores ['week', 'edit'])
  const b2Members = b2.post({ action: 'listMembers', session: admin2 }).data;
  assert.equal(b2Members.find(m => m.email === 'alice@example.com').name, '愛麗絲');
  assert.deepEqual(b2Members.find(m => m.email === 'bob@example.com').perms, []);
  const demoted = b2.post({ action: 'saveMember', session: admin2, email: 'alice@example.com', role: 'member' }).data;
  assert.deepEqual(demoted.perms, ['week', 'edit'], 'admin stored perms survived the move');

  // Log in b2 is in newest-first chronological order and contains every entry from b1
  const log2 = b2.post({ action: 'listLog', session: admin2, limit: 200 }).data.entries;
  for (let i = 1; i < log2.length; i++) {
    assert.ok(Date.parse(log2[i - 1].at) >= Date.parse(log2[i].at), 'log2 stays in newest-first order');
  }
  const key = e => JSON.stringify([e.at, e.email, e.name, e.action, e.target, e.title, e.detail]);
  const set2 = new Set(log2.map(key));
  for (const e of allLog1) assert.ok(set2.has(key(e)), `missing log entry ${e.action} ${e.at}`);
});


test('week removal area: lifecycle, same-date new list, restore conflict, second removal, lastUsed, permissions and old sheet', () => {
  const w = world();
  assert.equal(code(w.post({ action: 'setName', session: w.member, name: '同工甲' })), 'ok');
  assert.equal(code(w.post(save(w.admin, score('s1', { title: '第一首' })))), 'ok');
  assert.equal(code(w.post(save(w.admin, score('s2', { title: '第二首' })))), 'ok');

  // Create two weeks so we can verify lastUsed transitions
  assert.equal(code(w.post({
    action: 'saveWeek', session: w.member,
    week: { date: '2027-04-04', items: [{ songId: 's1', title: '第一首', key: 'C', order: ['V'] }] },
  })), 'ok');
  assert.equal(code(w.post({
    action: 'saveWeek', session: w.member,
    week: {
      date: '2027-04-11',
      items: [
        { songId: 's1', title: '第一首', key: 'D', order: ['V', 'C'] },
        { songId: 's2', title: '第二首', key: 'G', order: [] },
      ],
    },
  })), 'ok');
  assert.equal(w.post({ action: 'listSongs', session: w.member }).data.find(s => s.id === 's1').lastUsed, '2027-04-11');
  assert.equal(w.post({ action: 'listSongs', session: w.member }).data.find(s => s.id === 's2').lastUsed, '2027-04-11');

  // Member without week perm cannot deleteWeek
  assert.equal(code(w.post({ action: 'saveMember', session: w.admin, email: 'member@example.com', role: 'member', perms: ['edit'] })), 'ok');
  assert.equal(code(w.post({ action: 'deleteWeek', session: w.member, date: '2027-04-11' })), 'forbidden');
  assert.equal(code(w.post({ action: 'saveMember', session: w.admin, email: 'member@example.com', role: 'member', perms: ALL_PERMS })), 'ok');

  // Deleting 2027-04-11 moves it to the removal area, hides it from listWeeks, updates lastUsed, logs week.remove with count
  assert.equal(w.post({ action: 'deleteWeek', session: w.member, date: '2027-04-11' }).data, null);
  assert.deepEqual(w.post({ action: 'listWeeks', session: w.member }).data.map(x => x.date), ['2027-04-04']);
  assert.equal(w.post({ action: 'listSongs', session: w.member }).data.find(s => s.id === 's1').lastUsed, '2027-04-04');
  assert.equal(w.post({ action: 'listSongs', session: w.member }).data.find(s => s.id === 's2').lastUsed, null);
  let log = w.post({ action: 'listLog', session: w.admin, limit: 1 }).data.entries[0];
  assert.equal(log.action, 'week.remove');
  assert.equal(log.target, '2027-04-11');
  assert.ok(log.detail.includes('2 首'), log.detail);

  // Deleting again when no live list exists returns null and logs nothing
  const rowsBefore = w.sheet('log').getLastRow();
  assert.equal(w.post({ action: 'deleteWeek', session: w.member, date: '2027-04-11' }).data, null);
  assert.equal(w.sheet('log').getLastRow(), rowsBefore);

  // listRemovedWeeks shows it with removedByName; non-admin is forbidden
  assert.equal(code(w.post({ action: 'listRemovedWeeks', session: w.member })), 'forbidden');
  const rem1List = w.post({ action: 'listRemovedWeeks', session: w.admin }).data;
  assert.equal(rem1List.length, 1);
  assert.equal(rem1List[0].date, '2027-04-11');
  assert.equal(rem1List[0].removedBy, 'member@example.com');
  assert.equal(rem1List[0].removedByName, '同工甲');
  assert.equal(rem1List[0].items.length, 2);
  const firstRemovedAt = rem1List[0].removedAt;

  // Removed list does NOT block creating a new live list on the same Sunday (rev 0), and its rev continues above removed rows
  const createdNew = w.post({
    action: 'saveWeek', session: w.member,
    week: { date: '2027-04-11', items: [{ songId: 's2', title: '第二首', key: 'A', order: [] }] },
  });
  assert.equal(code(createdNew), 'ok');
  assert.equal(createdNew.data.rev, 2);
  assert.equal(w.post({ action: 'listSongs', session: w.member }).data.find(s => s.id === 's1').lastUsed, '2027-04-04');
  assert.equal(w.post({ action: 'listSongs', session: w.member }).data.find(s => s.id === 's2').lastUsed, '2027-04-11');

  // Restoring the removed week while a live list exists on that date fails with conflict + exact message
  const conflictRes = w.post({ action: 'restoreWeek', session: w.admin, date: '2027-04-11', removedAt: firstRemovedAt });
  assert.equal(code(conflictRes), 'conflict');
  assert.equal(conflictRes.error.message, '這一天已經有新的歌單');

  // Purging a live week (not in removal area) fails with bad
  assert.equal(code(w.post({ action: 'purgeWeek', session: w.admin, date: '2027-04-04', removedAt: firstRemovedAt })), 'bad');

  // Admin deleting the new live list on 2027-04-11 ALSO moves it to the removal area -> second removal of same date
  assert.equal(code(w.post({ action: 'deleteWeek', session: w.admin, date: '2027-04-11' })), 'ok');
  const rem2List = w.post({ action: 'listRemovedWeeks', session: w.admin }).data;
  assert.equal(rem2List.length, 2);
  assert.equal(rem2List[0].date, '2027-04-11');
  assert.equal(rem2List[1].date, '2027-04-11');
  assert.notEqual(rem2List[0].removedAt, rem2List[1].removedAt);
  assert.ok(rem2List[0].removedAt > rem2List[1].removedAt, 'newest first');
  assert.equal(rem2List[0].removedBy, OWNER);
  assert.equal(rem2List[0].removedByName, '');
  assert.equal(rem2List[0].items.length, 1);
  assert.equal(rem2List[1].items.length, 2);
  const secondRemovedAt = rem2List[0].removedAt;

  // Restore the first removed list (2 songs); the second stays in removal area and lastUsed updates
  const restored = w.post({ action: 'restoreWeek', session: w.admin, date: '2027-04-11', removedAt: firstRemovedAt });
  assert.equal(code(restored), 'ok');
  assert.equal(restored.data.date, '2027-04-11');
  assert.equal(restored.data.items.length, 2);
  assert.equal(w.post({ action: 'listSongs', session: w.member }).data.find(s => s.id === 's1').lastUsed, '2027-04-11');
  assert.equal(w.post({ action: 'listSongs', session: w.member }).data.find(s => s.id === 's2').lastUsed, '2027-04-11');
  log = w.post({ action: 'listLog', session: w.admin, limit: 1 }).data.entries[0];
  assert.equal(log.action, 'week.restore');
  assert.ok(log.detail.includes('2 首'), log.detail);

  // Trying to restore the second removed list now fails with conflict
  assert.equal(code(w.post({ action: 'restoreWeek', session: w.admin, date: '2027-04-11', removedAt: secondRemovedAt })), 'conflict');

  // Purge the second removed list -> gone for good, logs week.purge with count, live list untouched
  assert.equal(code(w.post({ action: 'purgeWeek', session: w.admin, date: '2027-04-11', removedAt: secondRemovedAt })), 'ok');
  log = w.post({ action: 'listLog', session: w.admin, limit: 1 }).data.entries[0];
  assert.equal(log.action, 'week.purge');
  assert.ok(log.detail.includes('1 首'), log.detail);
  assert.deepEqual(w.post({ action: 'listRemovedWeeks', session: w.admin }).data, []);
  assert.equal(code(w.post({ action: 'purgeWeek', session: w.admin, date: '2027-04-11', removedAt: secondRemovedAt })), 'bad');
  assert.equal(w.post({ action: 'listWeeks', session: w.member }).data.length, 2);

  // Old weeks sheet without removedAt/removedBy columns keeps working without setup()
  const weeksSheet = w.sheet('weeks');
  weeksSheet.rows.forEach(r => { r.length = 3; });
  assert.equal(w.post({ action: 'listWeeks', session: w.member }).data.length, 2);
  assert.equal(code(w.post({ action: 'deleteWeek', session: w.member, date: '2027-04-04' })), 'ok');
  assert.equal(w.post({ action: 'listRemovedWeeks', session: w.admin }).data.length, 1);
  assert.equal(code(w.post({ action: 'restoreWeek', session: w.admin, date: '2027-04-04', removedAt: w.post({ action: 'listRemovedWeeks', session: w.admin }).data[0].removedAt })), 'ok');
  w.context.setup();
  assert.deepEqual([...weeksSheet.rows[0]].map(c => c.value), ['date', 'items', 'rev', 'removedAt', 'removedBy']);
});

test('admin may change or clear anyone\'s name via saveMember; live sessions update at once and old logs keep past names', () => {
  const w = world();
  assert.equal(code(w.post({ action: 'saveMember', session: w.admin, email: 'admin2@example.com', role: 'admin' })), 'ok');
  const admin2 = w.login('admin2@example.com');

  // Member sets initial name and performs an action so an older log entry exists
  assert.equal(code(w.post({ action: 'setName', session: w.member, name: '舊名甲' })), 'ok');
  assert.equal(code(w.post(save(w.member, score('n1', { title: '記錄用歌' })))), 'ok');

  // Member cannot change someone else's name via saveMember or setName
  assert.equal(code(w.post({ action: 'saveMember', session: w.member, email: OWNER, role: 'admin', name: '亂改' })), 'forbidden');
  assert.equal(code(w.post({ action: 'setName', session: w.member, email: OWNER, name: '亂改' })), 'forbidden');
  assert.equal(code(w.post({ action: 'setName', session: w.member, email: 'admin2@example.com', name: '亂改' })), 'forbidden');

  // Validation on saveMember.name matches setName (except '' clears)
  for (const bad of [null, 123, {}, '   ', '\u0000\t', '字'.repeat(41)]) {
    assert.equal(code(w.post({ action: 'saveMember', session: w.admin, email: 'member@example.com', role: 'member', name: bad })), 'bad', JSON.stringify(bad));
  }

  // Omitting name keeps it
  const kept = w.post({ action: 'saveMember', session: w.admin, email: 'member@example.com', role: 'member', perms: ['week'] });
  assert.equal(code(kept), 'ok');
  assert.equal(kept.data.name, '舊名甲');

  // Admin changes member's name (trimmed & control chars stripped) -> applies at once to live session & logs member.name
  const renamed = w.post({ action: 'saveMember', session: w.admin, email: 'member@example.com', role: 'member', name: '  \u0007新名乙\u001f  ' });
  assert.equal(code(renamed), 'ok');
  assert.equal(renamed.data.name, '新名乙');
  const memberMe = w.post({ action: 'me', session: w.member }).data.user;
  assert.equal(memberMe.name, '新名乙');
  assert.equal(memberMe.named, true);
  let latest = w.post({ action: 'listLog', session: w.admin, limit: 1 }).data.entries[0];
  assert.equal(latest.action, 'member.name');
  assert.equal(latest.email, OWNER);
  assert.equal(latest.target, 'member@example.com');
  assert.equal(latest.detail, '舊名甲 → 新名乙');

  // Admin changes another admin's name and their own name -> applies at once to live sessions
  const renameOtherAdmin = w.post({ action: 'saveMember', session: w.admin, email: 'admin2@example.com', role: 'admin', name: '副管理' });
  assert.equal(code(renameOtherAdmin), 'ok');
  assert.equal(renameOtherAdmin.data.name, '副管理');
  assert.equal(w.post({ action: 'me', session: admin2 }).data.user.name, '副管理');
  assert.equal(w.post({ action: 'me', session: admin2 }).data.user.named, true);

  const renameSelf = w.post({ action: 'saveMember', session: w.admin, email: OWNER, role: 'admin', name: '主管理' });
  assert.equal(code(renameSelf), 'ok');
  assert.equal(renameSelf.data.name, '主管理');
  assert.equal(w.post({ action: 'me', session: w.admin }).data.user.name, '主管理');
  assert.equal(w.post({ action: 'me', session: w.admin }).data.user.named, true);

  // Admin clears member's name with '' -> Google name counts again & named is false immediately
  const cleared = w.post({ action: 'saveMember', session: w.admin, email: 'member@example.com', role: 'member', name: '' });
  assert.equal(code(cleared), 'ok');
  assert.equal(cleared.data.name, '');
  const memberAfterClear = w.post({ action: 'me', session: w.member }).data.user;
  assert.equal(memberAfterClear.name, 'Test Person');
  assert.equal(memberAfterClear.named, false);
  latest = w.post({ action: 'listLog', session: w.admin, limit: 1 }).data.entries[0];
  assert.equal(latest.action, 'member.name');
  assert.equal(latest.email, OWNER);
  assert.equal(latest.target, 'member@example.com');
  assert.ok(latest.detail.startsWith('新名乙 → '), latest.detail);

  // Older log entries keep the name as it was then ('舊名甲')
  const allLogs = w.post({ action: 'listLog', session: w.admin, limit: 200 }).data.entries;
  const oldSongAdd = allLogs.find(e => e.action === 'song.add' && e.target === 'n1');
  assert.equal(oldSongAdd.name, '舊名甲');

  // Every member.* log entry has target === email of the person concerned
  assert.equal(code(w.post({ action: 'removeMember', session: w.admin, email: 'member@example.com' })), 'ok');
  const memberLogs = w.post({ action: 'listLog', session: w.admin, limit: 200 }).data.entries
    .filter(e => e.action.startsWith('member.'));
  assert.ok(memberLogs.length >= 5);
  for (const e of memberLogs) {
    assert.match(e.target, /^[^@\s]+@[^@\s]+\.[^@\s]+$/, `${e.action} target=${e.target}`);
  }
});


test('saveMember existing:true refuses missing member with conflict and writes nothing', () => {
  const w = world();
  assert.equal(code(w.post({ action: 'removeMember', session: w.admin, email: 'member@example.com' })), 'ok');
  const beforeRows = w.sheet('members').getLastRow();
  const res = w.post({ action: 'saveMember', session: w.admin, email: 'member@example.com', role: 'member', perms: ['week'], existing: true });
  assert.equal(code(res), 'conflict');
  assert.equal(res.error.message, '這個人已經不在名單上');
  assert.equal(w.sheet('members').getLastRow(), beforeRows, 'nothing written');
  // Without existing:true it adds as usual; with existing:true on a present person it updates
  assert.equal(code(w.post({ action: 'saveMember', session: w.admin, email: 'member@example.com', role: 'member' })), 'ok');
  assert.equal(code(w.post({ action: 'saveMember', session: w.admin, email: 'member@example.com', role: 'member', name: '還在', existing: true })), 'ok');
  assert.equal(w.post({ action: 'listMembers', session: w.admin }).data.find(m => m.email === 'member@example.com').name, '還在');
});

test('saveMember existing:true without a role keeps the stored one, whatever a page that is behind shows', () => {
  const w = world(), member = (extra, on = 'member@example.com') => w.post({ action: 'saveMember', session: w.admin, email: on, ...extra });
  assert.equal(code(member({ role: 'admin' })), 'ok');
  assert.equal(code(member({ role: 'member', perms: ['edit'], existing: true })), 'ok'); // the other admin takes it away
  assert.deepEqual(member({ name: '小明', existing: true }).data, { email: 'member@example.com', role: 'member', perms: ['edit'], name: '小明' });
  assert.deepEqual(member({ perms: ['week'], existing: true }).data, { email: 'member@example.com', role: 'member', perms: ['week'], name: '小明' });
  assert.equal(member({ name: '管理', existing: true }, OWNER).data.role, 'admin');
  assert.equal(code(member({ name: '小明' })), 'bad', 'only with existing');
  assert.equal(code(member({ role: 'boss', existing: true })), 'bad');
  assert.equal(code(member({ name: '某人', existing: true }, 'nobody@example.com')), 'conflict');
});

test('a long import takes as many Sheet writes as a short one, and grows the sheet', () => {
  const songs = 60, day = n => new Date(Date.UTC(2020, 0, 5 + 7 * n)).toISOString().slice(0, 10);
  const counts = [2, 500].map(n => {
    const w = world();
    for (let i = 0; i < songs; i++) assert.equal(code(w.post(save(w.admin, score('s' + i)))), 'ok');
    const weeks = Array.from({ length: n }, (_, i) => ({ date: day(i), items: [{ songId: 's' + i % 50, title: '', key: 'C', order: [] }] }));
    const members = Array.from({ length: Math.min(n, 400) }, (_, i) => ({ email: `u${i}@example.com`, role: 'member', perms: ['edit'], name: '' }));
    const entries = weeks.map((x, i) => ({ at: `${x.date}T00:00:00.000Z`, email: OWNER, name: 'A', action: 'song.add', target: 's' + i, title: '', detail: '' }));
    return [['importWeeks', { weeks }], ['importMembers', { members }], ['importLog', { entries }]].map(([action, body]) => {
      const before = w.state.writes, res = w.post({ action, session: w.admin, ...body });
      assert.equal(res.data.added, Object.values(body)[0].length, action);
      if (action === 'importWeeks') {
        // only the songs listed have changed, and the others kept theirs
        const used = Object.fromEntries(w.post({ action: 'listSongs', session: w.admin }).data.map(s => [s.id, s.lastUsed]));
        assert.deepEqual([used.s1, used.s55], [day(n === 2 ? 1 : 451), null]);
        assert.ok(w.sheet('songs').rows.flat().every(c => !c.formula));
      }
      return w.state.writes - before;
    });
  });
  assert.ok(counts.flat().every(n => n <= 4), JSON.stringify(counts));
  // the sheet starts with 1000 rows
  const w = world();
  for (const from of [0, 500, 1000]) {
    const weeks = Array.from({ length: 500 }, (_, i) => ({ date: day(from + i), items: [] }));
    assert.equal(w.post({ action: 'importWeeks', session: w.admin, weeks }).data.added, 500);
  }
  assert.equal(w.post({ action: 'listWeeks', session: w.admin }).data.length, 1500);
});

test('lastUsed comes right for a song that was imported after its week', () => {
  const w = world();
  const weeks = [['2027-01-03', 'late'], ['2027-01-10', 'late'], ['2027-01-17', 'other']].map(([date, songId]) => ({ date, items: [{ songId, title: '', key: 'C', order: [] }] }));
  weeks.push({ date: '2027-01-24', items: weeks[0].items, removedAt: '2027-01-01T00:00:00.000Z', removedBy: OWNER });
  const bring = () => w.post({ action: 'importWeeks', session: w.admin, weeks }).data;
  assert.deepEqual(bring(), { added: 4, skipped: 0 });
  const meta = { rev: 1, updatedAt: '2027-01-01T00:00:00.000Z', removedAt: '', removedBy: '' };
  assert.equal(code(w.post({ action: 'importSong', session: w.admin, score: score('late'), musicxml: '<a/>', meta })), 'ok');
  assert.deepEqual(bring(), { added: 0, skipped: 4 });
  assert.equal(w.post({ action: 'listSongs', session: w.admin }).data[0].lastUsed, '2027-01-10');
});

test('restoreWeek keeps removed/purged songs unchanged, and week rev stays above every row of that date', () => {
  const w = world();
  assert.equal(code(w.post(save(w.admin, score('s_keep', { title: '保留歌' })))), 'ok');
  assert.equal(code(w.post(save(w.admin, score('s_wait', { title: '待刪歌' })))), 'ok');
  assert.equal(code(w.post(save(w.admin, score('s_gone', { title: '已刪歌' })))), 'ok');

  const items = [
    { songId: 's_keep', title: '保留歌', key: 'C', order: ['V', 'C'], tempo: 80 },
    { songId: 's_wait', title: '待刪歌', key: 'D', order: ['V'], tempo: null },
    { songId: 's_gone', title: '已刪歌', key: 'G', order: [], tempo: 92 },
  ];
  // Build up to rev 3 on 2027-05-02, then remove it
  assert.equal(w.post({ action: 'saveWeek', session: w.member, week: { date: '2027-05-02', items: items.slice(0, 1) } }).data.rev, 1);
  assert.equal(w.post({ action: 'saveWeek', session: w.member, week: { date: '2027-05-02', items: items.slice(0, 2), rev: 1 } }).data.rev, 2);
  assert.equal(w.post({ action: 'saveWeek', session: w.member, week: { date: '2027-05-02', items, rev: 2 } }).data.rev, 3);
  assert.equal(code(w.post({ action: 'deleteWeek', session: w.member, date: '2027-05-02' })), 'ok');
  const firstRemovedAt = w.post({ action: 'listRemovedWeeks', session: w.admin }).data[0].removedAt;

  // Remove one song and purge another while the week is in the removal area
  assert.equal(code(w.post({ action: 'deleteSong', session: w.admin, id: 's_wait' })), 'ok');
  assert.equal(code(w.post({ action: 'deleteSong', session: w.admin, id: 's_gone' })), 'ok');
  assert.equal(code(w.post({ action: 'purgeSong', session: w.admin, id: 's_gone' })), 'ok');

  // New week on the same date starts at rev 4 (above removed rev 3), so a stale screen with rev 3 gets conflict
  const fresh = w.post({ action: 'saveWeek', session: w.member, week: { date: '2027-05-02', items: [] } });
  assert.equal(code(fresh), 'ok');
  assert.equal(fresh.data.rev, 4);
  assert.equal(code(w.post({ action: 'saveWeek', session: w.member, week: { date: '2027-05-02', items: [], rev: 3 } })), 'conflict');
  assert.equal(code(w.post({ action: 'saveWeek', session: w.member, week: { date: '2027-05-02', items: [], rev: 1 } })), 'conflict');

  // Remove the rev-4 week, then restore the first removed week -> rev must be 5 (above every other row of that date) and all 3 items unchanged
  assert.equal(code(w.post({ action: 'deleteWeek', session: w.member, date: '2027-05-02' })), 'ok');
  const restored = w.post({ action: 'restoreWeek', session: w.admin, date: '2027-05-02', removedAt: firstRemovedAt });
  assert.equal(code(restored), 'ok');
  assert.equal(restored.data.rev, 5);
  assert.deepEqual(restored.data.items, items);
  assert.equal(w.post({ action: 'listSongs', session: w.member }).data.find(s => s.id === 's_keep').lastUsed, '2027-05-02');
});
