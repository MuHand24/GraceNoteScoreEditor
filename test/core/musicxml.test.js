import test from 'node:test';
import assert from 'node:assert/strict';
import { toMusicXML, fromMusicXML } from '../../src/core/musicxml.js';
import { newNote, newMeasure, blankScore, fillRests } from '../../src/core/score.js';

const n = (step, d = 'q', extra = {}) => newNote({ p: { step, alter: 0, oct: 4 }, d, ...extra });
const strip = s => ({ ...s, measures: s.measures.map(({ id, src, warnings, ...m }) => ({ ...m, notes: m.notes.map(({ id, ...x }) => x) })) });
const triplet = step => n(step, 'e', { tuplet: 3 });

const sample = {
  ...blankScore({ title: 'A <Test> & "Song"', subtitle: 'sub', credits: 'Words: nobody\nMusic: nobody', key: 'Bb', time: '4/4', tempo: 72 }),
  source: 'jianpu',
  measures: [
    newMeasure({ notes: [n('F', 'q', { lyrics: ['la', 'lo'] })], section: 'V1', chords: [{ at: 0, text: 'N.C.' }] }),
    newMeasure({
      start: 'repeat', chords: [{ at: 0, text: 'Bbmaj7' }, { at: 0.5, text: '(F/A)' }, { at: 2, text: 'C#m7b5' }, { at: 3, text: '/G#' }, { at: 3.5, text: 'G+/A' }],
      notes: [triplet('B'), triplet('C'), triplet('D'), n('E', 'e', { dots: 1, slurStart: true }), n('F', 's'), n('G', 't'), n('A', 't'), n('B', 's', { slurEnd: true }), n('B', 'e', { slash: false }), n('C', 'q', { tie: true })],
      marks: ['Fine'],
    }),
    newMeasure({ ending: 1, end: 'repeat', notes: [n('C', 'h'), newNote({ slash: true, d: 'q' }), newNote({ d: 'q' })] }),
    newMeasure({ ending: 2, end: 'double', key: 'D', time: '3/4', newSystem: true, notes: [newNote({ p: { step: 'F', alter: 1, oct: 5 }, d: 'h', dots: 1 })], chords: [{ at: 1, text: 'D♯sus4' }] }),
    newMeasure({ end: 'final', notes: fillRests(3), section: 'C' }),
  ],
};

test('a score survives writing and reading', () => {
  const xml = toMusicXML(sample);
  assert.deepEqual(strip(fromMusicXML(xml)), strip(sample));
  assert.match(xml, /implicit="yes"/);
  assert.match(xml, /<beam number="1">begin<\/beam>/);
  assert.match(xml, /<tuplet type="start"\/>/);
  assert.match(xml, /A &lt;Test&gt; &amp; &quot;Song&quot;/);
});

test('files from other programs', () => {
  const s = fromMusicXML(`<?xml version="1.0"?>
<!DOCTYPE score-partwise PUBLIC "-//Recordare//DTD MusicXML 3.1 Partwise//EN" "http://www.musicxml.org/dtds/partwise.dtd">
<score-partwise><movement-title>Made &#x26; up</movement-title><part-list/>
<part id="P1"><measure number="1">
  <attributes><divisions>2</divisions><key><fifths>1</fifths><mode>minor</mode></key><time><beats>4</beats><beat-type>4</beat-type></time></attributes>
  <unknown><thing/></unknown><!-- note -->
  <harmony><root><root-step>A</root-step></root><kind>minor-seventh</kind><bass><bass-step>G</bass-step></bass></harmony>
  <note><grace/><pitch><step>C</step><octave>5</octave></pitch><voice>1</voice></note>
  <note><pitch><step>C</step><octave>4</octave></pitch><duration>2</duration><voice>1</voice><type>quarter</type></note>
  <note><chord/><pitch><step>E</step><octave>4</octave></pitch><duration>2</duration><voice>1</voice><type>quarter</type></note>
  <forward><duration>2</duration></forward>
  <note><pitch><step>D</step><octave>4</octave></pitch><duration>4</duration><voice>1</voice></note>
  <backup><duration>8</duration></backup>
  <note><pitch><step>G</step><octave>2</octave></pitch><duration>8</duration><voice>2</voice><type>whole</type></note>
</measure></part><part id="P2"><measure number="1"/></part></score-partwise>`);
  assert.equal(s.title, 'Made & up');
  assert.equal(s.key, 'G');
  assert.equal(s.source, 'musicxml');
  assert.deepEqual(s.measures[0].chords, [{ at: 0, text: 'Am7/G' }]);
  assert.deepEqual(s.measures[0].notes.map(x => [x.p?.step ?? '-', x.d]), [['E', 'q'], ['-', 'q'], ['D', 'h']]);
  assert.ok(s.measures[0].warnings.length >= 3);
});

test('broken input is refused', () => {
  // what the user reads is Chinese; what was wrong is kept for the console
  for (const [text, why] of [
    ['<score-partwise><part>', /invalid XML/],
    ['<score-partwise></part>', /invalid XML/],
    ['<html></html>', /partwise/],
    ['<score-partwise></score-partwise>', /no part/],
  ]) assert.throws(() => fromMusicXML(text), e => e.message === '這個 MusicXML 檔案不完整或已損壞，請重新匯出後再試' && why.test(e.cause.message));
});

test('title, names and copyright survive writing and reading', () => {
  const full = {
    ...sample, titleEn: 'A Made-up Song', lyricist: '王測試', composer: 'Bo & <Example>', translator: 'Cy Demo',
    copyright: 'Copyright 2012 Example Music / BMI. CCLI #0000000', credits: '詞：王測試  編曲：陳假名',
  };
  assert.deepEqual(strip(fromMusicXML(toMusicXML(full))), strip(full));
  const emptied = { ...full, lyricist: '', composer: '' };
  assert.deepEqual(strip(fromMusicXML(toMusicXML(emptied))), strip(emptied));
});

test('creators and rights from other programs', () => {
  const read = identification => fromMusicXML(`<score-partwise><identification>${identification}</identification>
    <part-list/><part id="P1"><measure number="1"/></part></score-partwise>`);
  const s = read('<creator type="poet">Ann Sample</creator><creator type="composer">Bo Example</creator><creator type="arranger">Cy Demo</creator><rights>Copyright 2000 Example</rights>');
  assert.deepEqual([s.lyricist, s.composer, s.credits, s.copyright], ['Ann Sample', 'Bo Example', 'Cy Demo', 'Copyright 2000 Example']);
  const old = read('<creator type="composer">詞：王測試 曲：李範例</creator>');
  assert.deepEqual([old.lyricist, old.composer, old.credits], ['王測試', '李範例', '詞：王測試 曲：李範例']);
});

test('crossing slurs and bad ties in MusicXML come in valid', () => {
  const s = fromMusicXML(`<?xml version="1.0"?>
<score-partwise><part-list/><part id="P1"><measure number="1">
  <attributes><divisions>1</divisions><key><fifths>0</fifths></key><time><beats>4</beats><beat-type>4</beat-type></time></attributes>
  <note><pitch><step>C</step><octave>4</octave></pitch><duration>1</duration><tie type="start"/><voice>1</voice><type>quarter</type><notations><slur type="start" number="1"/></notations></note>
  <note><pitch><step>D</step><octave>4</octave></pitch><duration>1</duration><voice>1</voice><type>quarter</type><notations><slur type="start" number="2"/></notations></note>
  <note><pitch><step>E</step><octave>4</octave></pitch><duration>1</duration><voice>1</voice><type>quarter</type><notations><slur type="stop" number="1"/></notations></note>
  <note><pitch><step>F</step><octave>4</octave></pitch><duration>1</duration><voice>1</voice><type>quarter</type><notations><slur type="stop" number="2"/></notations></note>
</measure></part></score-partwise>`);
  assert.deepEqual(s.measures[0].notes.map(x => [x.tie, x.slurStart, x.slurEnd]), [
    [false, true, false], [false, false, false], [false, false, false], [false, false, true],
  ]);
});
