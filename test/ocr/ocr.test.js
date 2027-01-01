import test from 'node:test';
import assert from 'node:assert/strict';
import { combine, sungNotes, alignRow } from '../../src/ocr/lyrics.js';
import { readHeader, sectionTag, sectionIn } from '../../src/ocr/header.js';
import { rowsOf, phrasesOf, charactersOf, rowsFromText, cropLine, wordsOf } from '../../src/ocr/layout.js';
import { readText, usableText } from '../../src/ocr/index.js';
import { applyText } from '../../src/ocr/apply.js';
import { isTraditional, toTraditional, usual } from '../../src/ocr/chars.js';
import { loadEngine } from '../../src/ocr/engine.js';
import { fromReader } from '../../src/core/convert.js';

const box = (x0, y0, x1, y1) => ({ x0, y0, x1, y1 });
const at = (c, x, conf = 1) => ({ c, x, conf });

test('tokens that carry a syllable: no rests, no tie continuations, slurred ones marked', () => {
  const notes = sungNotes([{ index: 3, notes: '1/q~ 1/q 0/q 2/e( 3/e) X/q 5/q', xs: [10, 20, 30, 40, 50, 60, 70] }]);
  assert.deepEqual(notes.map(n => [n.m, n.n, n.later]), [[3, 0, false], [3, 3, false], [3, 4, true], [3, 6, false]]);
});

test('characters go to notes in order, skipping the rest of a slur', () => {
  const notes = [{ x: 100 }, { x: 160 }, { x: 200, later: true }, { x: 240 }];
  const out = alignRow([at('甲', 105), at('乙', 190), at('丙', 236)], notes, 40);
  assert.deepEqual(out.map(o => notes.indexOf(o.note)), [0, 1, 3]);
});

test('never two characters on one note; one with no note says so', () => {
  const out = alignRow([at('甲', 100), at('乙', 110), at('丙', 900)], [{ x: 104 }], 40);
  assert.equal(out.filter(o => o.note).length, 1);
  assert.equal(out[2].note, null);
});

test('line and single readings cover for each other, punctuation follows its character', () => {
  const line = [at('甲', 20), at('乙', 60, .4), at('，', 80), at('丙', 100)];
  const single = (x, c, conf) => ({ x0: x - 15, x1: x + 15, read: c ? [{ c, conf }] : [] });
  const out = combine(line, [single(20), single(60, '丁', .99), single(100, 'H', .5)], 30);
  assert.deepEqual(out.map(o => o.c), ['甲', '丁，', '丙']);
  assert.equal(out.some(o => o.doubt), false);
});

test('a doubtful character is marked, a narrow bracket is not a character', () => {
  const out = combine([at('甲', 20, .5)], [{ x0: 5, x1: 35, read: [{ c: '乙', conf: .55 }] }, { x0: 60, x1: 68, read: [{ c: '丙', conf: .9 }] }], 30);
  assert.equal(out.length, 1);
  assert.equal(out[0].doubt, true);
});

const phrase = (text, x0, y0, h, x1 = x0 + text.length * h * .6, conf = .99) => ({ text, x0, y0, x1, y1: y0 + h, h, conf, page: 0 });

test('header phrases become score fields', () => {
  const head = [
    phrase('測試歌名', 400, 100, 60, 640), phrase('A Made Up Title', 420, 175, 40, 620), phrase('〔詩 1:2,3:4〕', 450, 230, 30),
    phrase('English Translation: Someone', 100, 270, 25), phrase('♩=80 標記', 100, 310, 25), phrase('詞：王甲', 700, 270, 28), phrase('曲：李乙 Li Yi', 700, 310, 28),
  ];
  const foot = [phrase('Copyright 2000 Nobody Music / XYZ.', 200, 900, 20), phrase('All rights reserved.', 250, 924, 20), phrase('版權所有', 300, 950, 20)];
  assert.deepEqual(readHeader(head, [...head, ...foot]).fields, {
    title: '測試歌名', titleEn: 'A Made Up Title', subtitle: '詩 1:2, 3:4', translator: 'Someone', tempo: 80,
    lyricist: '王甲', composer: '李乙 Li Yi', copyright: 'Copyright 2000 Nobody Music / XYZ. All rights reserved.',
  });
});

test('names before their labels, over two lines, and speed in Chinese', () => {
  const head = [phrase('测 试', 400, 100, 60, 520), phrase('（速度 90）', 100, 110, 25), phrase('王甲、李乙、', 700, 170, 25), phrase('张丙 词曲', 700, 200, 25)];
  const { fields } = readHeader(head, head);
  assert.deepEqual([fields.title, fields.tempo, fields.lyricist, fields.composer], ['测试', 90, '王甲、李乙、张丙', '王甲、李乙、张丙']);
});

test('section names, not chords', () => {
  assert.deepEqual(['Verse', '【Pre-Chorus】', '副歌', 'C', 'Bm', 'Fine'].map(sectionTag), ['V', 'PC', 'C', null, null, null]);
});

test('traditional print is recognised and only then repaired', () => {
  assert.equal(isTraditional('這愛謝们'), true);
  assert.equal(isTraditional('这爱們'), false);
  assert.equal(toTraditional('爱满謝'), '愛滿謝');
  assert.equal(usual('⽤'), '用');
});

test('rows, phrases and characters from ink boxes', () => {
  const glyph = x => [box(x, 100, x + 14, 130), box(x + 16, 100, x + 30, 130)]; // two halves
  const comps = [...glyph(100), ...glyph(150), ...glyph(400), box(182, 124, 188, 132), box(100, 200, 130, 230)];
  const rows = rowsOf(comps, 30);
  assert.equal(rows.length, 2);
  const phrases = phrasesOf(rows[0]);
  assert.equal(phrases.length, 2);
  assert.deepEqual(charactersOf(phrases[0], rows[0].h).map(b => [b.x0, b.x1]), [[100, 130], [150, 180]]);
});

test('a line is cut to its box with a white margin and scaled to the model height', () => {
  const image = { width: 100, height: 60, data: new Uint8Array(6000).fill(0) };
  const crop = cropLine(image, box(20, 10, 60, 42));
  assert.equal(crop.width, Math.ceil(56 / 1));
  assert.equal(crop.data[0], 255);
  assert.equal(crop.data[24 * crop.width + 28], 0);
  assert.equal(Math.round(crop.toPage(.5)), 40);
});

const items = [
  { str: '測試用的歌', ...box(300, 40, 500, 80) },
  ...[...'甲乙丙丁'].map((str, i) => ({ str, ...box(90 + i * 100, 260, 110 + i * 100, 284) })),
  ...[...'戊己庚辛'].map((str, i) => ({ str, ...box(90 + i * 100, 295, 110 + i * 100, 319) })),
  { str: 'Verse', ...box(60, 140, 120, 160) },
];
const reading = {
  notation: 'staff', key: 'C', time: '4/4',
  measures: [{ system: 1, box: box(50, 165, 500, 235), notes: 'C4/q D4/q E4/q F4/q', xs: [100, 200, 300, 400], start: null, end: null, ending: null, key_change: null, warnings: [] }],
};

test('a PDF text layer gives lyrics, verses, sections and title without the model', async () => {
  assert.equal(usableText(items), true);
  assert.equal(usableText([{ str: 'only latin text \ue0a4' }]), false);
  assert.equal(rowsFromText(items).length, 4);
  const text = await readText([{ width: 600, height: 800, data: null, text: items }], [reading]);
  assert.deepEqual(text.lyrics.map(l => `${l.verse}:${l.n}${l.text}`), ['0:0甲', '0:1乙', '0:2丙', '0:3丁', '1:0戊', '1:1己', '1:2庚', '1:3辛']);
  assert.deepEqual(text.sections, [{ m: 0, tag: 'V' }]);
  assert.equal(text.fields.title, '測試用的歌');
});

test('text fills only what is empty, and finds measures by their place', () => {
  const score = fromReader([reading]);
  score.composer = 'kept';
  score.measures[0].notes[1].lyrics = ['own'];
  const text = {
    fields: { title: '新', composer: 'other', tempo: 90 }, conf: { title: .7 }, boxes: [{ page: 0, ...reading.measures[0].box }],
    lyrics: [{ m: 0, n: 0, verse: 1, text: '甲' }, { m: 0, n: 1, verse: 0, text: '乙' }],
    doubts: [{ m: 0, text: '歌詞「甲」不太確定' }], sections: [{ m: 0, tag: 'C' }],
  };
  const out = applyText(score, text, {});
  assert.deepEqual([out.title, out.composer, out.tempo, out.measures[0].section], ['新', 'kept', 90, 'C']);
  assert.deepEqual(out.measures[0].notes[0].lyrics, ['', '甲']);
  assert.deepEqual(out.measures[0].notes[1].lyrics, ['own']);
  assert.deepEqual(out.measures[0].warnings, ['歌名不太確定，請對照原圖', '歌詞「甲」不太確定']);
  assert.equal(score.measures[0].notes[0].lyrics.length, 0);
});

test('the recogniser reads a drawn character', async () => {
  // 中: a box with a stroke through it
  const width = 48, gray = new Uint8Array(width * 48).fill(255);
  const bar = (x0, y0, x1, y1) => { for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) gray[y * width + x] = 0; };
  bar(8, 14, 40, 17); bar(8, 30, 40, 33); bar(8, 14, 11, 33); bar(37, 14, 40, 33); bar(22, 6, 26, 43);
  const engine = await loadEngine();
  assert.equal((await engine.read(gray, width)).map(o => o.c).join(''), '中');
});

test('a small English line under the title is its English title; a key label in brackets is not', () => {
  const small = phrase('Made Up Words Here', 420, 180, 24, 620);
  assert.equal(readHeader([phrase('測試歌名', 400, 100, 70, 640), small], []).fields.titleEn, 'Made Up Words Here');
  const keyed = readHeader([phrase('測試歌名（G調）', 400, 100, 60, 700)], []).fields;
  assert.deepEqual([keyed.title, keyed.titleEn], ['測試歌名', undefined]);
});

test('chord symbols under the title are no English title', () => {
  assert.equal(readHeader([phrase('測試歌名', 400, 100, 70, 640), phrase('D/A Dm7/A', 420, 180, 24, 620)], []).fields.titleEn, undefined);
});

test('full-width semicolons in a reference stay as printed', () => {
  assert.equal(readHeader([phrase('詩1:2，3:4；約5:6', 400, 200, 30)], []).fields.subtitle, '詩1:2，3:4；約5:6');
});

test('a space between words is one that is wide next to the letter gaps of the line', () => {
  const parts = [];
  let x = 0;
  for (const gap of [0, 6, 6, 6, 13, 6, 6, 6]) { x += gap; parts.push(box(x, 0, x + 10, 26)); x += 10; }
  assert.equal(wordsOf({ parts, h: 26 }).length, 2);
});

test('a doubtful name is listed to be checked', () => {
  const score = { title: '', measures: [{ notes: [] }] };
  const out = applyText(score, { fields: { lyricist: 'Ann A.' }, conf: { lyricist: .7 }, lyrics: [], doubts: [], sections: [], boxes: [null] });
  assert.deepEqual(out.measures[0].warnings, ['作詞者不太確定，請對照原圖']);
});

test('a section name beside chords is found, a chord or a direction is none', () => {
  const at = text => { const r = sectionIn([...text].map((c, x) => ({ c, x }))); return r && `${r.tag}@${r.x0}-${r.x1}`; };
  assert.equal(at('【Chorus】'), 'C@1-6');
  assert.equal(at('A 【Chorus】'), 'C@3-8');
  assert.equal(at('Intro|Bb/D'), 'I@0-4');
  assert.equal(at('F Bb/C |Verse 1'), 'V1@8-14');
  assert.equal(at('G 間奏'), 'Int@2-3');
  assert.equal(at('Pre Chorus'), 'PC@0-9');
  for (const text of ['C11', 'B7', 'F Bb/C', 'To Chorus', 'A To Chorus or End', 'Chorus A Verse', '副歌升調', '', 'Fine']) assert.equal(at(text), null, text);
});
