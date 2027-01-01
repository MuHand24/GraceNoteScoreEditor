import test from 'node:test';
import assert from 'node:assert/strict';
import { SECTIONS, TAGS, kindOf, colorOf, fromPrinted, nameOf, MUSIC_TAGS } from '../../src/core/sections.js';

test('SECTIONS and TAGS', () => {
  assert.deepEqual(
    SECTIONS.map(s => [s.kind, s.color]),
    [
      ['V', '#b7c9ea'],
      ['C', '#ffe66b'],
      ['PC', '#ffcf9e'],
      ['B', '#f8bfd2'],
      ['Tag', '#c9e8a6'],
      ['I', '#d9dce3'],
      ['Int', '#d9dce3'],
      ['O', '#d9dce3'],
    ],
  );
  assert.deepEqual(TAGS, ['I', 'V', 'V1', 'V2', 'V3', 'PC', 'C', 'C1', 'C2', 'B', 'Int', 'Tag', 'O']);
  assert.deepEqual(MUSIC_TAGS, ['I', 'V', 'PC', 'C', 'C1', 'C2', 'B', 'Int', 'Tag', 'O']);
  for (const tag of TAGS) {
    assert.ok(kindOf(tag), `kindOf(${tag})`);
    assert.ok(colorOf(tag), `colorOf(${tag})`);
  }
});

test('kindOf and colorOf', () => {
  assert.equal(kindOf('V'), 'V');
  assert.equal(kindOf('V1'), 'V');
  assert.equal(kindOf('C2'), 'C');
  assert.equal(kindOf('PC'), 'PC');
  assert.equal(kindOf('B'), 'B');
  assert.equal(kindOf('Tag'), 'Tag');
  assert.equal(kindOf('I'), 'I');
  assert.equal(kindOf('O'), 'O');
  for (const bad of ['', null, undefined, 'Verse', 'v1', 'X1', '主歌']) {
    assert.equal(kindOf(bad), null, `kindOf(${bad})`);
  }

  assert.equal(colorOf('V1'), '#b7c9ea');
  assert.equal(colorOf('C2'), '#ffe66b');
  assert.equal(colorOf('PC'), '#ffcf9e');
  assert.equal(colorOf('B'), '#f8bfd2');
  assert.equal(colorOf('Tag'), '#c9e8a6');
  assert.equal(colorOf('I'), '#d9dce3');
  assert.equal(colorOf('O'), '#d9dce3');
  assert.equal(colorOf('unknown'), null);
  assert.equal(colorOf(null), null);
});

test('nameOf: full names, no number on a verse', () => {
  const cases = { V: 'Verse', V2: 'Verse', C: 'Chorus', C2: 'Chorus 2', PC: 'Pre-Chorus', B: 'Bridge', I: 'Intro', Int: 'Interlude', Tag: 'Tag', O: 'Outro', Solo: 'Solo' };
  for (const [tag, name] of Object.entries(cases)) assert.equal(nameOf(tag), name, tag);
  assert.equal(nameOf(null), '');
});

test('fromPrinted maps English, Chinese, and numbered section names', () => {
  const cases = [
    ['Verse 1', 'V1'], ['Verse 2', 'V2'], ['Chorus', 'C'], ['CHORUS 2', 'C2'],
    ['Bridge', 'B'], ['Pre-Chorus', 'PC'], ['Pre-Chorus 1', 'PC1'],
    ['Intro', 'I'], ['Interlude', 'Int'], ['Outro', 'O'], ['Ending', 'O'], ['Tag', 'Tag'],
    ['主歌', 'V'], ['主歌一', 'V1'], ['主歌二', 'V2'], ['主歌 3', 'V3'],
    ['副歌', 'C'], ['副歌三', 'C3'], ['橋段', 'B'], ['前奏', 'I'], ['間奏', 'Int'], ['尾奏', 'O'],
    ['[Verse 1]', 'V1'], ['【副歌】', 'C'], ['V3', 'V3'],
  ];
  for (const [input, expected] of cases) {
    assert.equal(fromPrinted(input), expected, input);
  }
});

test('fromPrinted returns null for non-section text', () => {
  for (const text of ['', null, undefined, 'Amen', 'Fine', 'Cm7', 'Verse of the day', '讚美主', '123']) {
    assert.equal(fromPrinted(text), null, String(text));
  }
});

test('fromPrinted: short and simplified forms', () => {
  assert.deepEqual(['Pre-C', 'Pre Ch.', 'Chor.', 'Vs 2', 'Instrumental', 'Inter.', '导歌', '前副歌', '桥段', '间奏', '過門', '尾声'].map(fromPrinted),
    ['PC', 'PC', 'C', 'V2', 'Int', 'Int', 'PC', 'PC', 'B', 'Int', 'Int', 'O']);
  for (const word of ['Choral', 'Interest', 'Brother', 'Versus', 'Present', '橋上']) assert.equal(fromPrinted(word), null, word);
});
