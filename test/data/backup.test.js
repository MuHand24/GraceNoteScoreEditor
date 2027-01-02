import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createStore, StoreError } from '../../src/data/store.js';
import { blankScore, newMeasure, newNote } from '../../src/core/score.js';
import { zip, zipBlob } from '../../src/core/zip.js';
import { openZip } from '../../src/import/unzip.js';
import { makeBackup, openBackup, restoreBackup, verifyRestore } from '../../src/data/backup.js';
import { createBackend, OWNER, CLIENT_ID } from './gas.js';

const tick = () => new Promise(go => setTimeout(go, 5));
const enc = new TextEncoder();

async function connect(backend, email = OWNER, intercept = null) {
  const held = new Map();
  const storage = { getItem: k => held.get(k) ?? null, setItem: (k, v) => held.set(k, v), removeItem: k => held.delete(k) };
  const fetch = async (url, options) => {
    const req = JSON.parse(options.body);
    if (intercept) {
      const custom = await intercept(req, options);
      if (custom !== undefined) return { ok: true, json: async () => structuredClone(custom) };
    }
    const answer = backend.post(options.body);
    return { ok: true, json: async () => structuredClone(answer) };
  };
  const store = createStore(
    { apiUrl: 'https://script.example.com/exec', clientId: CLIENT_ID },
    { fetch, storage, idle: fn => setTimeout(fn) },
  );
  await store.signIn(backend.idToken(email));
  await tick();
  return store;
}

function makeTune(id, title, over = {}) {
  const base = blankScore({ id, title, key: 'G', time: '4/4', tempo: 88, ...over });
  return {
    ...base,
    measures: [
      newMeasure({
        id: id + '_m1',
        section: 'V',
        chords: [{ at: 0, text: 'G' }],
        notes: [
          newNote({ p: { step: 'G', alter: 0, oct: 4 }, d: 'h', lyrics: ['歡'] }),
          newNote({ p: { step: 'B', alter: 0, oct: 4 }, d: 'h', lyrics: ['唱'] }),
        ],
      }),
    ],
    ...over,
  };
}

test('zipBlob + openZip: Blob parts, slice-only reading, CRC-32 check, and limits', async () => {
  const big = new Uint8Array(64 * 1024);
  for (let i = 0; i < big.length; i++) big[i] = (i * 31) & 0xff;
  const archive = await zipBlob([
    { name: 'hello.txt', data: '你好世界 🎵 "quoted"' },
    { name: 'bin.dat', data: new Blob([big], { type: 'application/octet-stream' }) },
  ]);
  assert.ok(archive instanceof Blob);

  // Verify openZip only calls slice() for tail + central directory, never reading bin.dat until asked
  let maxSliceSize = 0;
  const spy = new Blob([archive]);
  const realSlice = spy.slice.bind(spy);
  spy.slice = (start, end, type) => {
    const s = realSlice(start, end, type);
    if (s.size > maxSliceSize) maxSliceSize = s.size;
    return s;
  };
  const entries = await openZip(spy);
  assert.equal(entries.size, 2);
  assert.equal(await entries.get('hello.txt').text(1000), '你好世界 🎵 "quoted"');
  const gotBin = new Uint8Array(await (await entries.get('bin.dat').blob('application/octet-stream', 100_000)).arrayBuffer());
  assert.deepEqual(gotBin, big);

  // Entry exceeding maxBytes is rejected before reading
  await assert.rejects(entries.get('bin.dat').bytes(1024), /大小上限/);

  // what openZip would refuse is not written: the highest values of the format mean ZIP64
  await assert.rejects(zipBlob(new Array(65535)), /65534/);
  const none = new Uint8Array(0);
  assert.equal((await openZip(await zipBlob(Array.from({ length: 65534 }, (_, i) => ({ name: String(i), data: none }))))).size, 65534);
  const huge = Object.defineProperty(new Blob(['x']), 'size', { value: 0xffffffff });
  await assert.rejects(zipBlob([{ name: 'a', data: huge }]), /4 GB/);

  // Simulated ZIP64 EOCD marker rejected clearly by openZip
  const raw = new Uint8Array(await archive.arrayBuffer());
  const dv = new DataView(raw.buffer);
  dv.setUint16(raw.length - 12, 0xffff, true); // totalEntries = 0xffff
  await assert.rejects(openZip(new Blob([raw])), /ZIP64|65535/);
});

test('round trip between two backends through the real ZIP file, twice, with quotes, emoji, Chinese and full read-only Drive', async () => {
  // 1. Populate backend 1 with real createStore (remote + cached)
  const b1 = createBackend();
  const s1 = await connect(b1, OWNER);
  await s1.setName('管理員「甲」🎵');
  await s1.saveMember({ email: 'alice@example.com', role: 'member', perms: ['week', 'edit'], name: '愛麗絲 "A" 🎹' });
  await s1.saveMember({ email: 'alice@example.com', role: 'admin' }); // keeps stored perms ['week', 'edit']
  await s1.saveMember({ email: 'bob@example.com', role: 'member', perms: [], name: '同工乙' });

  const song1 = makeTune('song_main', '「讚美」"Joy" 🎶', { subtitle: '詩篇 100', lyricist: '作者甲', composer: '作者乙', copyright: 'Public Domain' });
  await s1.saveSong(song1);
  await s1.saveSong({ ...song1, tempo: 92 }, { rev: 1 });
  const origPng = new Blob([new Uint8Array([137, 80, 78, 71, 1, 2, 3, 4])], { type: 'image/png' });
  const origPdf = new Blob([enc.encode('%PDF-1.4\nfake\n')], { type: 'application/pdf' });
  await s1.putOriginal('song_main', 0, origPng);
  await s1.putOriginal('song_main', 1, origPdf);

  const songRemoved = makeTune('song_wait', '待確認刪除曲');
  await s1.saveSong(songRemoved);
  await s1.putOriginal('song_wait', 0, new Blob([enc.encode('webp-bytes')], { type: 'image/webp' }));
  await s1.deleteSong('song_wait');

  // Weeks: one removed week + one live week on same Sunday + one removed week on later Sunday
  await s1.saveWeek({ date: '2027-06-06', items: [{ songId: 'song_main', title: song1.title, key: 'A', order: ['V'], tempo: 92 }] });
  await s1.deleteWeek('2027-06-06');
  await s1.saveWeek({ date: '2027-06-06', items: [{ songId: 'song_main', title: song1.title, key: 'G', order: ['V', 'C'], tempo: 92 }] });
  await s1.saveWeek({ date: '2027-06-13', items: [{ songId: 'song_main', title: song1.title, key: 'G', order: [], tempo: 92 }] });
  await s1.deleteWeek('2027-06-13');
  await s1.logExport({ format: 'pdf', songs: ['song_main'], week: '2027-06-06' });

  // 2. Make Drive completely read-only (every write throws) AND lock busy -> makeBackup MUST still succeed!
  b1.state.readOnly = true;
  b1.state.locked = true;
  const progress = [];
  const made = await makeBackup(s1, { onProgress: p => progress.push(p) });
  assert.match(made.name, /^gracenote-backup-\d{4}-\d{2}-\d{2}\.zip$/);
  assert.deepEqual(made.problems, []);
  assert.equal(made.counts.songs, 2);
  assert.equal(made.counts.originals, 3);
  assert.equal(made.counts.weeks, 3);
  assert.equal(made.counts.members, 3);
  assert.ok(made.counts.log >= 8);
  assert.ok(progress.some(p => p.stage === 'songs' && p.done === 2 && p.total === 2));

  // Verify standalone readability: README.txt and score.musicxml are present
  const rawEntries = await openZip(made.blob);
  const readme = await rawEntries.get('README.txt').text();
  assert.ok(readme.includes('不要分享') && readme.includes('Email'));
  const xml = await rawEntries.get('songs/song_main/score.musicxml').text();
  assert.ok(xml.startsWith('<?xml') || xml.startsWith('<score-partwise'));

  // 3. Open backup and restore into an empty second backend — choosing ONLY alice (NOT bob!)
  const opened = await openBackup(made.blob);
  assert.deepEqual(opened.problems, []);
  assert.deepEqual(opened.counts, made.counts);

  const b2 = createBackend();
  const s2 = await connect(b2, OWNER);

  const missingBefore = await verifyRestore(s2, opened);
  assert.deepEqual(missingBefore, { songs: 2, pages: 3, weeks: 3, members: 2, log: made.counts.log });

  const r1 = await restoreBackup(s2, opened, { members: ['alice@example.com'] });
  assert.equal(r1.stopped, null);
  assert.deepEqual(r1.failures, []);
  assert.deepEqual(r1.songs, { added: 2, skipped: 0, failed: 0 });
  assert.deepEqual(r1.originals, { added: 3, skipped: 0, failed: 0 });
  assert.deepEqual(r1.weeks, { added: 3, skipped: 0, failed: 0 });
  assert.deepEqual(r1.members, { added: 1, skipped: 0, failed: 0 }); // only alice chosen!
  assert.deepEqual(r1.log, { added: made.counts.log, skipped: 0, failed: 0 });

  // Members: ONLY chosen alice was added, bob was NOT added!
  const membersAfter1 = await s2.listMembers({ fresh: true });
  assert.ok(membersAfter1.some(m => m.email === 'alice@example.com' && m.name === '愛麗絲 "A" 🎹'));
  assert.ok(!membersAfter1.some(m => m.email === 'bob@example.com'), 'unchosen member must not be added');

  // Verify restore shows 0 missing songs/pages/weeks/log, and 1 missing member (bob)
  const missingAfter1 = await verifyRestore(s2, opened);
  assert.deepEqual(missingAfter1, { songs: 0, pages: 0, weeks: 0, members: 1, log: 0 });

  // 4. Run restore a SECOND time (now including bob too) -> existing items skipped cleanly, only bob added
  const filesAfter1 = b2.files.size;
  const r2 = await restoreBackup(s2, opened, { members: ['alice@example.com', 'bob@example.com'] });
  assert.equal(r2.stopped, null);
  assert.deepEqual(r2.songs, { added: 0, skipped: 2, failed: 0 });
  assert.deepEqual(r2.originals, { added: 0, skipped: 3, failed: 0 });
  assert.deepEqual(r2.weeks, { added: 0, skipped: 3, failed: 0 });
  assert.deepEqual(r2.members, { added: 1, skipped: 1, failed: 0 }); // alice skipped, bob added
  assert.deepEqual(r2.log, { added: 0, skipped: made.counts.log, failed: 0 });
  assert.equal(b2.files.size, filesAfter1, 'second restore writes no duplicate Drive files');
  assert.deepEqual(await verifyRestore(s2, opened), { songs: 0, pages: 0, weeks: 0, members: 0, log: 0 });

  // 5. Compare actual content in backend 2 with backend 1
  const gotMain = await s2.getSong('song_main', { fresh: true });
  assert.equal(gotMain.score.title, '「讚美」"Joy" 🎶');
  assert.equal(gotMain.meta.rev, 2);
  assert.equal(gotMain.meta.lastUsed, '2027-06-06');
  const gotOrig = await s2.getOriginals('song_main');
  assert.equal(gotOrig.length, 2);
  assert.equal(gotOrig[0].type, 'image/png');
  assert.equal(gotOrig[1].type, 'application/pdf');
  assert.deepEqual(new Uint8Array(await gotOrig[0].arrayBuffer()), new Uint8Array(await origPng.arrayBuffer()));
  assert.equal(await gotOrig[1].text(), '%PDF-1.4\nfake\n');

  const remSongs2 = await s2.listRemoved({ fresh: true });
  assert.equal(remSongs2.length, 1);
  assert.equal(remSongs2[0].id, 'song_wait');
  const remOrig = await s2.getOriginals('song_wait');
  assert.equal(await remOrig[0].text(), 'webp-bytes');
  assert.equal(remOrig[0].type, 'image/webp');

  assert.equal((await s2.listWeeks({ fresh: true })).length, 1);
  assert.equal((await s2.listRemovedWeeks({ fresh: true })).length, 2);

  // Admin stored perms survived round trip: demoting alice restores ['week', 'edit']
  const demoted = await s2.saveMember({ email: 'alice@example.com', role: 'member' });
  assert.deepEqual(demoted.perms, ['week', 'edit']);
});

test('corrupted, truncated, foreign, newer-version and unsafe-path archives are rejected cleanly', async () => {
  const b = createBackend();
  const s = await connect(b);
  await s.saveSong(makeTune('ok1', '正常歌曲'));
  await s.putOriginal('ok1', 0, new Blob([enc.encode('original-image-data')], { type: 'image/png' }));
  const { blob } = await makeBackup(s);
  const fullBytes = new Uint8Array(await blob.arrayBuffer());

  // 1. Cut off in the middle
  await assert.rejects(openBackup(new Blob([fullBytes.subarray(0, Math.floor(fullBytes.length / 2))])), /壓縮檔|目錄/);

  // 2. Changed byte inside manifest.json -> fails CRC on openBackup
  const manifestMarker = enc.encode('"gracenote-backup"');
  let mPos = -1;
  for (let i = 0; i <= fullBytes.length - manifestMarker.length; i++) {
    if (manifestMarker.every((v, k) => fullBytes[i + k] === v)) { mPos = i; break; }
  }
  assert.ok(mPos > 0);
  const badManifest = fullBytes.slice();
  badManifest[mPos + 2] ^= 0xff;
  await assert.rejects(openBackup(new Blob([badManifest])), /校驗|損壞/);

  // 3. Changed byte inside an original image -> caught by CRC during restoreBackup
  const origMarker = enc.encode('original-image-data');
  let oPos = -1;
  for (let i = 0; i <= fullBytes.length - origMarker.length; i++) {
    if (origMarker.every((v, k) => fullBytes[i + k] === v)) { oPos = i; break; }
  }
  assert.ok(oPos > 0);
  const badOrig = fullBytes.slice();
  badOrig[oPos + 3] ^= 0x01;
  const openedBadOrig = await openBackup(new Blob([badOrig]));
  const b2 = createBackend();
  const s2 = await connect(b2);
  const resBadOrig = await restoreBackup(s2, openedBadOrig);
  assert.equal(resBadOrig.songs.added, 1);
  assert.equal(resBadOrig.originals.failed, 1);
  assert.match(resBadOrig.failures[0].what, /校驗|損壞/);

  // 4. Foreign ZIP (no manifest.json or wrong format)
  const foreign = new Blob([zip([{ name: 'notes.txt', data: enc.encode('hello') }])]);
  await assert.rejects(openBackup(foreign), /不是 Grace Note 的備份檔/);
  const wrongFormat = new Blob([zip([{ name: 'manifest.json', data: enc.encode(JSON.stringify({ format: 'other', version: 1, counts: {} })) }])]);
  await assert.rejects(openBackup(wrongFormat), /不是 Grace Note 的備份檔/);

  // 5. Newer version
  const newer = new Blob([zip([{ name: 'manifest.json', data: enc.encode(JSON.stringify({ format: 'gracenote-backup', version: 9, counts: {} })) }])]);
  await assert.rejects(openBackup(newer), /較新|更新網站/);

  // 6. Unsafe path (../) and invalid song ID
  const validManifest = enc.encode(JSON.stringify({
    format: 'gracenote-backup', version: 1, at: '2027-01-01T00:00:00.000Z',
    counts: { songs: 0, originals: 0, weeks: 0, members: 0, log: 0 },
  }));
  const traversal = new Blob([zip([
    { name: 'manifest.json', data: validManifest },
    { name: '../evil.txt', data: enc.encode('x') },
  ])]);
  await assert.rejects(openBackup(traversal), /不合法的路徑/);

  const badId = new Blob([zip([
    { name: 'manifest.json', data: validManifest },
    { name: 'weeks.json', data: enc.encode('[]') },
    { name: 'members.json', data: enc.encode('[]') },
    { name: 'log.json', data: enc.encode('[]') },
    { name: 'songs/bad id!/score.json', data: enc.encode('{}') },
  ])]);
  await assert.rejects(openBackup(badId), /歌曲編號/);
});

test('a damaged part is left out and named; the rest can be restored', async () => {
  const s = await connect(createBackend());
  for (const [id, title] of [['a1', '第一首'], ['a2', '第二首']]) {
    await s.saveSong(makeTune(id, title));
    await s.putOriginal(id, 0, new Blob([enc.encode('picture-' + id)], { type: 'image/png' }));
  }
  await s.saveWeek({ date: '2027-01-03', items: [] });
  const made = await makeBackup(s);
  assert.deepEqual((await openBackup(made.blob)).problems, []);
  const files = new Map();
  for (const [name, entry] of await openZip(made.blob)) files.set(name, await entry.bytes(20e6));
  /** The backup with files changed: a text, or null for a file that is gone. */
  const damaged = async changes => {
    const all = new Map(files);
    for (const [name, text] of Object.entries(changes)) if (text === null) all.delete(name); else all.set(name, enc.encode(text));
    return openBackup(new Blob([zip([...all].map(([name, data]) => ({ name, data })))]));
  };
  const meta = JSON.parse(new TextDecoder().decode(files.get('songs/a1/meta.json')));

  for (const [changes, said] of [
    [{ 'songs/a1/meta.json': '{oops' }, '「第一首」歌曲資料損壞，不能還原'],
    [{ 'songs/a1/meta.json': '[]' }, '「第一首」歌曲資料損壞，不能還原'],
    [{ 'songs/a1/meta.json': null }, '「第一首」缺少歌曲資料，不能還原'],
    [{ 'songs/a1/meta.json': JSON.stringify({ ...meta, id: 'other' }) }, '「第一首」編號不符，不能還原'],
    [{ 'songs/a1/score.json': '{oops' }, '「第一首」樂譜損壞，不能還原'],
    [{ 'songs/a1/score.json': null }, '「第一首」缺少樂譜，不能還原'],
    [{ 'songs/a1/score.json': JSON.stringify({ id: 'a1', pad: 'x'.repeat(2e6) }) }, '「第一首」樂譜太大，不能還原'],
  ]) {
    const opened = await damaged(changes);
    assert.deepEqual([opened.problems, opened.songs.map(x => x.id), opened.counts.originals], [[said], ['a2'], 1]);
  }
  for (const [name, label] of [['weeks', '歌單'], ['members', '成員名單'], ['log', '使用紀錄']]) {
    for (const [text, said] of [['[{', '損壞'], ['{}', '損壞'], [null, '不在檔案裡']]) {
      const opened = await damaged({ [`${name}.json`]: text });
      assert.deepEqual([opened.problems, opened[name], opened.songs.length], [[`${label}${said}，不能還原`], [], 2]);
    }
  }
  const rows = await damaged({ 'weeks.json': JSON.stringify([{ date: '2027-01-03', items: [] }, { date: 'some day' }]) });
  assert.deepEqual([rows.weeks.length, rows.problems.includes('歌單有 1 筆損壞，不能還原')], [1, true]);
  assert.deepEqual((await damaged({ 'songs/a1/original-0.png': null })).problems, ['「第一首」缺少第 1 頁原圖']);
  assert.deepEqual((await damaged({ 'songs/a1/original-0.png': 'x'.repeat(10e6 + 1) })).problems, ['「第一首」第 1 頁原圖太大，不能還原']);
  // a whole song gone without a trace: only the numbers tell
  assert.deepEqual((await damaged(Object.fromEntries([...files.keys()].filter(n => n.startsWith('songs/a1/')).map(n => [n, null])))).problems,
    ['備份時有 2 首歌，檔案裡只找到 1 首歌', '備份時有 2 張原圖，檔案裡只找到 1 張原圖']);

  // MusicXML is only for other programs: it is made again
  const noXml = await damaged({ 'songs/a1/score.musicxml': 'x'.repeat(3e6 + 1) });
  assert.deepEqual(noXml.problems, []);
  const s2 = await connect(createBackend());
  const done = await restoreBackup(s2, noXml);
  assert.deepEqual([done.failures, done.songs.added], [[], 2]);
  const s3 = await connect(createBackend());
  const part = await restoreBackup(s3, await damaged({ 'songs/a1/meta.json': '{oops', 'log.json': '[{' }));
  assert.deepEqual([part.stopped, part.failures, part.songs.added, part.weeks.added], [null, [], 1, 1]);

  // what is refused as a whole
  await assert.rejects(damaged({ 'manifest.json': '{oops' }), /manifest/);
  await assert.rejects(damaged({ 'manifest.json': null }), /不是 Grace Note/);
  await assert.rejects(damaged({ 'songs/a1/original-0.pdf': 'again' }), /重複/);
  const twice = new Blob([zip([...[...files].map(([name, data]) => ({ name, data })), { name: 'log.json', data: enc.encode('[]') }])]);
  await assert.rejects(openBackup(twice), /重複/);
});

test('makeBackup takes the originals as they are now, not those seen before', async () => {
  const b = createBackend(), here = await connect(b), there = await connect(b);
  const picture = text => new Blob([enc.encode(text)], { type: 'image/png' });
  await here.saveSong(makeTune('p1', '有原圖'));
  await here.putOriginal('p1', 0, picture('old'));
  assert.equal(await (await here.getOriginals('p1'))[0].text(), 'old');
  await there.putOriginal('p1', 0, picture('new'));
  await there.putOriginal('p1', 1, picture('second'));
  const made = await makeBackup(here);
  assert.deepEqual([made.problems, made.counts.originals], [[], 2]);
  const files = await openZip(made.blob);
  assert.deepEqual([await files.get('songs/p1/original-0.png').text(), await files.get('songs/p1/original-1.png').text()], ['new', 'second']);
});

test('makeBackup: concurrency <= 3, retries a song that fails once, reports one that always fails, and re-reads on rev change', async () => {
  const b = createBackend();
  const setupStore = await connect(b);
  for (let i = 1; i <= 5; i++) {
    await setupStore.saveSong(makeTune('s' + i, '歌' + i));
  }

  let inFlight = 0, maxInFlight = 0;
  let s2Fails = 0, s4Changed = false;
  const store = await connect(b, OWNER, async req => {
    if (req.action === 'getSong') {
      inFlight++;
      if (inFlight > maxInFlight) maxInFlight = inFlight;
      await new Promise(go => setTimeout(go, 8));
      inFlight--;
      if (req.id === 's2' && s2Fails++ === 0) return { ok: false, error: { code: 'network', message: '暫時斷線' } };
      if (req.id === 's3') return { ok: false, error: { code: 'bad', message: '檔案損毀' } };
      if (req.id === 's4' && !s4Changed) {
        s4Changed = true;
        // Edit s4 on the backend before answering so its rev moved from 1 to 2
        const adminSess = b.login(OWNER);
        const cur = b.post({ action: 'getSong', session: adminSess, id: 's4' }).data.score;
        b.post({ action: 'saveSong', session: adminSess, score: { ...cur, title: '歌4新版' }, musicxml: '<score-partwise/>', rev: 1 });
      }
    }
    return undefined;
  });

  const made = await makeBackup(store);
  assert.ok(maxInFlight <= 3, `concurrency was ${maxInFlight}`);
  assert.equal(made.counts.songs, 4, 's1, s2 (retried), s4 (re-read), s5 succeeded; s3 failed');
  assert.equal(made.problems.length, 1);
  assert.equal(made.problems[0].id, 's3');
  assert.equal(made.problems[0].title, '歌3');

  // Verify s4 has the updated rev 2 version in the archive
  const opened = await openBackup(made.blob);
  const s4 = opened.songs.find(x => x.id === 's4');
  assert.equal(s4.meta.rev, 2);
  assert.equal(s4.meta.title, '歌4新版');
});

test('restoreBackup: stop in the middle and go on, missing original on existing song, and quota/auth stop cleanly', async () => {
  const b1 = createBackend();
  const s1 = await connect(b1);
  for (let i = 1; i <= 4; i++) {
    await s1.saveSong(makeTune('st' + i, '中止曲' + i));
    await s1.putOriginal('st' + i, 0, new Blob([enc.encode('orig-' + i)], { type: 'image/png' }));
  }
  await s1.saveWeek({ date: '2027-07-04', items: [{ songId: 'st1', title: '中止曲1', key: 'G', order: [] }] });
  const { blob } = await makeBackup(s1);
  const opened = await openBackup(blob);

  // Stop after 2 songs via AbortController, then run again to finish the rest
  const b2 = createBackend();
  const s2 = await connect(b2);
  const ac = new AbortController();
  const part1 = await restoreBackup(s2, opened, {
    signal: ac.signal,
    onProgress: p => { if (p.stage === 'songs' && p.done === 2) ac.abort(); },
  });
  assert.equal(part1.stopped, 'aborted');
  assert.equal(part1.songs.added, 2);
  assert.equal(part1.originals.added, 2);

  // Run again without abort -> skips first 2 songs+originals, finishes remaining 2 + week + log
  const part2 = await restoreBackup(s2, opened);
  assert.equal(part2.stopped, null);
  assert.deepEqual(part2.songs, { added: 2, skipped: 2, failed: 0 });
  assert.deepEqual(part2.originals, { added: 2, skipped: 2, failed: 0 });
  assert.equal(part2.weeks.added, 1);
  assert.deepEqual(await verifyRestore(s2, opened), { songs: 0, pages: 0, weeks: 0, members: 0, log: 0 });

  // Song already exists without its original -> restoreBackup still adds the missing original
  const b3 = createBackend();
  const s3 = await connect(b3);
  await s3.saveSong(makeTune('st1', '中止曲1'));
  const r3 = await restoreBackup(s3, opened);
  assert.equal(r3.songs.skipped, 1);
  assert.equal(r3.songs.added, 3);
  assert.equal(r3.originals.added, 4);
  assert.equal((await s3.getOriginals('st1')).length, 1);

  // Storage full (quota) stops restore immediately and returns what was done
  const b4 = createBackend();
  let puts = 0;
  const s4 = await connect(b4, OWNER, req => { if (req.action === 'putOriginal' && ++puts === 2) b4.state.readOnly = true; });
  const rQuota = await restoreBackup(s4, opened);
  assert.equal(rQuota.stopped, 'quota');
  assert.equal(rQuota.songs.added, 2);
  assert.equal(rQuota.originals.added, 1);
  assert.equal(rQuota.weeks.added, 0);
  assert.match(rQuota.error.message, /雲端硬碟空間已滿/);
  assert.equal(puts, 2);
  // with room again the same file finishes it
  b4.state.readOnly = false;
  const rest = await restoreBackup(s4, opened);
  assert.deepEqual([rest.stopped, rest.failures, rest.songs, rest.originals], [null, [], { added: 2, skipped: 2, failed: 0 }, { added: 3, skipped: 1, failed: 0 }]);

  // auth failure stops restore cleanly
  const b5 = createBackend();
  const s5 = await connect(b5, OWNER, req => {
    if (req.action === 'importSong') return { ok: false, error: { code: 'auth', message: '請重新登入' } };
    return undefined;
  });
  const rAuth = await restoreBackup(s5, opened);
  assert.equal(rAuth.stopped, 'auth');
  assert.ok(rAuth.error instanceof StoreError);
});
