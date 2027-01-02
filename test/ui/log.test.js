import test from 'node:test';
import assert from 'node:assert/strict';
import { groupEntries, filterEntries, peopleIn, dayText, actionText, entryText, KINDS } from '../../src/ui/log.js';
import { recordExport, museFormat } from '../../src/ui/record.js';
import { cleanName } from '../../src/ui/name.js';

const A = 'a@example.com', B = 'b@example.com';
const at = (h, m = 0, day = 2) => new Date(2027, 0, day, h, m).toISOString();
const entry = (time, over = {}) => ({ at: time, email: A, name: '甲', action: 'song.edit', target: 's1', title: '自編一首', detail: '', ...over });
const sizes = entries => groupEntries(entries).map(d => [d.day, d.groups.map(g => g.length)]);

test('the log by day; the same person, action and thing within half an hour stand together', () => {
  assert.deepEqual(sizes([entry(at(10, 40)), entry(at(10, 20)), entry(at(10, 10)), entry(at(10, 9))]), [['2027-01-02', [3, 1]]]);
  // others lie between: the group stays where its newest is
  const mixed = [entry(at(10, 5)), entry(at(10, 4), { target: 's2' }), entry(at(10, 3), { email: B }), entry(at(10, 2), { action: 'export' }), entry(at(10, 1))];
  assert.deepEqual(sizes(mixed), [['2027-01-02', [2, 1, 1, 1]]]);
  assert.deepEqual(groupEntries(mixed)[0].groups[0].map(e => e.at), [at(10, 5), at(10, 1)]);
  assert.deepEqual(sizes([entry(at(0, 5)), entry(at(23, 55, 1))]), [['2027-01-02', [1]], ['2027-01-01', [1]]]);
  // a deletion is never hidden behind a restore
  assert.deepEqual(sizes([entry(at(9, 2), { action: 'song.restore' }), entry(at(9, 1), { action: 'song.remove' })]), [['2027-01-02', [1, 1]]]);
  assert.deepEqual(sizes([entry('nonsense')]), [['', [1]]]);
  assert.deepEqual(groupEntries([]), []);
});

test('the log filtered by person and kind', () => {
  const entries = ['song.add', 'song.edit', 'export', 'week.save', 'week.remove', 'song.purge', 'member.name', 'backup.make', 'new.thing'].map((action, i) => entry(at(9), { action, email: i % 2 ? B : A }));
  const of = kind => filterEntries(entries, { kind }).map(e => e.action);
  assert.deepEqual(KINDS.map(([kind]) => of(kind)), [['song.add'], ['song.edit'], ['export'], ['week.save', 'week.remove'], ['week.remove', 'song.purge'], ['member.name'], ['backup.make']]);
  assert.equal(of('').length, 9);
  assert.deepEqual(filterEntries(entries, { email: B, kind: 'week' }).map(e => e.action), ['week.save']);
  assert.equal(actionText('new.thing'), 'new.thing');
});

test('entries in words: dates as elsewhere, and nothing said twice', () => {
  const now = new Date(2027, 5, 1);
  const text = (action, title, detail = '', target = title) => Object.values(entryText({ action, target, title, detail }, now));
  assert.deepEqual(text('week.save', '2027-01-03', '加了一首'), ['改歌單', '1 月 3 日', '加了一首']);
  assert.deepEqual(text('week.remove', '2026-12-27', '共 3 首'), ['送出刪除歌單', '2026 年 12 月 27 日', '共 3 首']);
  assert.deepEqual(text('export', '2027-01-03', 'PDF：甲、乙'), ['匯出', '1 月 3 日的歌單', 'PDF：甲、乙']);
  assert.deepEqual(text('export', '自編一首', 'PDF：自編一首', 's1'), ['匯出', '自編一首', 'PDF：自編一首']);
  // a song may be called like a date
  assert.deepEqual(text('export', '2027-01-03', '', 's1'), ['匯出', '2027-01-03', '']);
  assert.deepEqual(text('song.edit', '2027-01-03', '', 's1'), ['修改', '2027-01-03', '']);
  assert.deepEqual(text('song.add', '自編一首', '新增空白譜', 's1'), ['新增', '自編一首', '']);
  assert.deepEqual(text('song.add', '自編一首', '匯入簡譜', 's1'), ['匯入', '自編一首', '匯入簡譜']);
  assert.deepEqual(text('backup.make', '備份', '3 首歌', ''), ['備份', '', '3 首歌']);
  assert.equal(filterEntries([entry(at(9), { action: 'song.add', detail: '新增空白譜' })], { kind: 'import' }).length, 1);
});

test('people by their latest name, with the email where two are alike', () => {
  const entries = [entry(at(9), { name: '新名' }), entry(at(8), { name: '舊名' }), entry(at(7), { email: B, name: '' })];
  assert.deepEqual(peopleIn(entries), [[A, '新名'], [B, B]]);
  assert.deepEqual(peopleIn([entry(at(9)), entry(at(8), { email: B })]), [[A, `甲（${A}）`], [B, `甲（${B}）`]]);
});

test('days in words', () => {
  const now = new Date(2027, 0, 1, 12);
  assert.deepEqual(['2027-01-01', '2026-12-31', '2026-12-27', ''].map(d => dayText(d, now)), ['今天', '昨天', '2026/12/27（日）', '時間不明']);
});

test('an export is told once, in calls of a hundred songs, and a failure stays unheard', async () => {
  const told = [], store = { capabilities: { log: true }, logExport: async e => { told.push(e); throw new Error('offline'); } };
  recordExport(store, { format: 'pdf', songs: ['a', 'b', 'a'], week: '2027-01-03' });
  assert.deepEqual(told.splice(0), [{ format: 'pdf', songs: ['a', 'b'], week: '2027-01-03' }]);
  recordExport(store, { format: 'print', songs: Array.from({ length: 130 }, (_, i) => `s${i}`) });
  assert.deepEqual(told.map(e => [e.songs.length, 'week' in e]), [[100, false], [30, false]]);
  recordExport({ capabilities: { log: false }, logExport() { throw new Error('not with an older backend'); } }, { format: 'pdf', songs: ['a'] });
  recordExport({ capabilities: { log: true }, logExport() { throw new Error('at once'); } }, { format: 'pdf', songs: ['a'] });
  await new Promise(go => setTimeout(go));
  assert.deepEqual(['a.pdf', 'a.musicxml', 'a.MXL', 'a.mscz', 'a.mid', 'a'].map(museFormat), ['pdf', 'musicxml', 'musicxml', 'mscz', 'mscz', 'mscz']);
});

test('a typed name without control characters and outer spaces', () => {
  assert.equal(cleanName('  小\u0007明 \n'), '小明');
  assert.equal(cleanName(' \t '), '');
});
