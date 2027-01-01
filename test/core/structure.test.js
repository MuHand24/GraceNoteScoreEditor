import test from 'node:test';
import assert from 'node:assert/strict';
import { guessSections, withSections, missingSections, addSections, sectionsOf, fillSections, GUESSED, COMPLETED } from '../../src/core/structure.js';
import { blankScore, newMeasure, newNote, transposeScore } from '../../src/core/score.js';
import { applyText } from '../../src/ocr/apply.js';
import { fillFromAnswer } from '../../src/ai/check.js';

// invented music: 'C4 G4:h r' with one syllable a note and line
function bar(notes, ...lines) {
  let k = 0;
  return newMeasure({
    notes: notes.split(' ').map(token => {
      const [pitch, d = 'q'] = token.split(':');
      if (pitch === 'r') return newNote({ d });
      const i = k++;
      return newNote({ p: { step: pitch[0], alter: 0, oct: +pitch[1] }, d, lyrics: lines.map(l => l[i] ?? '') });
    }),
  });
}
const song = (bars, more = {}) => ({ ...blankScore({ title: '', key: 'C', time: '4/4' }), ...more, measures: bars.flat() });
const tags = score => guessSections(score).map(s => `${s.tag}${s.m}`).join(' ');
const end = (bars, sign) => { bars.at(-1).end = sign; return bars; };

const intro = () => [bar('C4 G4 E4 G4'), bar('C4 G4 E4 G4'), bar('F4 A4 G4 E4'), bar('D4:w')];
const verse = (...w) => [bar('E4 E4 F4 G4', ...w), bar('G4 F4 E4 D4', ...w), bar('C4 C4 D4 E4', ...w), bar('D4:h D4:h', ...w)];
const chorus = (...w) => [bar('A4 A4 C5 B4', ...w), bar('A4:h G4:h', ...w), bar('F4 A4 G4 E4', ...w), bar('D4:h C4:h', ...w)];
const bridge = (...w) => [bar('F4:h E4:h', ...w), bar('F4:h G4:h', ...w), bar('A4:h G4:h', ...w), bar('F4:h D4:h', ...w)];
const one = '山高水長', two = '日升月落', three = '風吹草動', four = '花開滿園';

test('two lines of words, then one: verse and chorus, after what is only played', () => {
  assert.equal(tags(song([intro(), verse(one, two), verse(one, two), chorus(three), chorus(three)])), 'I0 V4 C12');
});

test('a verse sung to the same music again, and new music that comes back itself', () => {
  assert.equal(tags(song([verse(one), verse(two), chorus(three), chorus(four)], { title: four })), 'V0 C8');
});

test('the same in another key and with repeat signs', () => {
  const s = song([end(verse(one, two), null), end(verse(one, two), 'repeat'), chorus(three), chorus(three)]);
  assert.equal(tags(s), 'V0 C8');
  assert.equal(tags(transposeScore(s, 'A')), 'V0 C8');
});

test('a part begins at its first full beat, not at the pickup', () => {
  const v = [...verse(one, two), ...verse(one, two)];
  v[7] = bar('D4:h r A4:e G4:e', '長清清', '落清清');
  const s = song([bar('G4', '啊', '啊'), v, chorus(three), chorus(three)]);
  assert.equal(tags(s), 'V1 C9');
});

test('a bridge: new music and words behind a double bar, once the chorus has been heard', () => {
  const c = () => end([...chorus(three), ...chorus(three)], 'double');
  assert.equal(tags(song([verse(one, two), verse(one, two), c(), bridge(four), bridge(four)])), 'V0 C8 B16');
  // without a sign it may as well be the chorus going on
  assert.equal(tags(song([verse(one, two), verse(one, two), chorus(three), chorus(three), bridge(four)])), 'V0 C8');
});

test('the chorus again after the bridge', () => {
  const c = () => end([...chorus('來吧來吧'), ...chorus('唱吧唱吧')], 'double');
  assert.equal(tags(song([verse(one, two), verse(one, two), c(), end([...bridge(four), ...bridge(one)], 'double'), c()])), 'V0 C8 B16 C24');
});

test('a piece that ends in its first part: that one is the chorus when it has the title', () => {
  const s = song([end([...chorus('唱新的歌'), ...chorus('唱新的歌')], 'final'), verse(one), verse(two)], { title: '唱新的歌' });
  assert.equal(tags(s), 'C0 V8');
  assert.ok(!guessSections({ ...s, title: '' }).some(x => x.tag === 'C'));
});

test('no contrast, no more than a verse; no words, nothing', () => {
  assert.equal(tags(song([verse(one, two, three), verse(one, two, three)])), 'V0');
  assert.equal(tags(song([verse(one), verse(two), verse(three), verse(four)])), 'V0');
  assert.equal(tags(song([intro(), verse(), chorus(), chorus()])), '');
  assert.equal(tags(blankScore()), '');
  assert.equal(tags(song([bar('C4:w', '啊')])), '');
});

test('played bars at the end: the way to the next verse, or the close', () => {
  assert.equal(tags(song([verse(one, two), verse(one, two), chorus(three), chorus(three), intro()])), 'V0 C8 Int16');
  assert.equal(tags(song([verse(one), end(verse(two), 'double'), chorus(three), chorus(three), intro()], { title: three })), 'V0 C8 O16');
});

test('withSections replaces every mark and keeps what does not change', () => {
  const s = song([verse(one), verse(two)]);
  s.measures[0].section = 'V1';
  s.measures[1] = { ...s.measures[1], section: 'C', warnings: ['a', GUESSED, COMPLETED] };
  const out = withSections(s, [{ m: 0, tag: 'V1' }, { m: 4, tag: 'B' }]);
  assert.deepEqual(out.measures.map(m => m.section), ['V1', null, null, null, 'B', null, null, null]);
  assert.deepEqual(out.measures[1].warnings, ['a']);
  assert.equal(out.measures[0], s.measures[0]);
  assert.equal(s.measures[1].section, 'C');
});

const plain = () => song([intro(), verse(one, two), verse(one, two), chorus(three), chorus(three)], { source: 'jianpu' });
const asked = score => score.measures.flatMap((m, i) => m.warnings.includes(GUESSED) || m.warnings.includes(COMPLETED) ? [i] : []);
const marks = score => score.measures.flatMap((m, i) => m.section ? [`${m.section}${i}`] : []).join(' ');

test('an import without printed names gets guessed ones and one request to check them', () => {
  const before = plain(), out = fillSections(before);
  assert.equal(marks(out), 'I0 V4 C12');
  assert.deepEqual(asked(out), [0]);
  assert.deepEqual(asked(before), []);
  const nothing = song([verse(), verse()]);
  assert.equal(fillSections(nothing), nothing);
});

test('printed names win: the program first, then the AI, then a guess for the rest', () => {
  const text = { fields: {}, conf: {}, lyrics: [], doubts: [], chords: [], boxes: plain().measures.map(() => null), sections: [{ m: 5, tag: 'C' }] };
  const answer = { measures: plain().measures.map((_, i) => ({ section: i === 5 ? 'Bridge' : i === 9 ? 'Verse' : null, chords: [], lyrics: [] })) };
  const pairs = answer.measures.map((_, i) => [i, i]);
  const byProgram = applyText(plain(), text), both = fillFromAnswer(byProgram, answer, [], pairs), byAi = fillFromAnswer(plain(), answer, [], pairs);
  assert.equal(marks(fillSections(byProgram)), 'I0 C5');
  assert.equal(marks(fillSections(both)), 'I0 C5 V9');
  assert.equal(marks(fillSections(byAi)), 'I0 B5 V9');
});

const printed = (score, names) => { for (const [i, tag] of Object.entries(names)) score.measures[i].section = tag; return score; };
const completed = names => marks(fillSections(printed(plain(), names)));

test('the guess completes the printed names, which stay as they are', () => {
  const s = printed(plain(), { 12: 'C' }), out = fillSections(s);
  assert.equal(marks(out), 'I0 V4 C12');
  assert.deepEqual(out.measures[0].warnings, [COMPLETED]);
  assert.deepEqual(asked(out), [0]);
  assert.equal(out.measures[12], s.measures[12]);
  assert.equal(marks(s), 'C12');
  // printed over the pickup, a bar before the guess
  assert.equal(completed({ 11: 'C2' }), 'I0 V4 C211');
  assert.equal(completed({ 3: 'V1' }), 'V13 C12');
  // where the guess would have been another bar
  assert.equal(completed({ 16: 'C' }), 'I0 V4 C16');
});

test('nothing is added twice, close to a printed name or where it makes no sense', () => {
  const full = printed(plain(), { 0: 'I', 4: 'V', 12: 'C' });
  assert.equal(fillSections(full), full);
  assert.equal(completed({ 0: 'C' }), 'C0');
  assert.equal(completed({ 14: 'B' }), 'I0 V4 B14');
  assert.equal(completed({ 6: 'Tag' }), 'I0 Tag6');
  const end = song([verse(one, two), verse(one, two), chorus(three), chorus(three), intro()]);
  assert.equal(marks(fillSections(printed(end, { 12: 'O' }))), 'V0 C8 O12');
});

test('a bridge printed alone gets its verse and chorus; a printed chorus its bridge', () => {
  const s = () => song([verse(one, two), verse(one, two), end([...chorus(three), ...chorus(three)], 'double'), bridge(four), bridge(four)]);
  assert.equal(marks(fillSections(printed(s(), { 16: 'B' }))), 'V0 C8 B16');
  assert.equal(marks(fillSections(printed(s(), { 8: 'C' }))), 'V0 C8 B16');
  assert.deepEqual(missingSections(printed(s(), { 0: 'V', 8: 'C', 16: 'B' })), []);
});

test('addSections never changes a mark', () => {
  const s = printed(plain(), { 4: 'V2' });
  assert.deepEqual(sectionsOf(addSections(s, [{ m: 4, tag: 'C' }, { m: 12, tag: 'C' }])), [{ m: 4, tag: 'V2' }, { m: 12, tag: 'C' }]);
  assert.equal(addSections(s, []), s);
});
