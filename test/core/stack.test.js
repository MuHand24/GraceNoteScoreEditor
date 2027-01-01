// Notes stacked on one stem, through everything that uses a note. All music is made up.
import test from 'node:test';
import assert from 'node:assert/strict';
import { pitchesOf, withPitches, mapPitches, heldPitches } from '../../src/core/stack.js';
import { newNote, newMeasure, blankScore, transposeScore } from '../../src/core/score.js';
import { tidyCurves } from '../../src/core/curves.js';
import { toMusicXML, fromMusicXML } from '../../src/core/musicxml.js';
import { toMscx, fromMscx, mergeEdited } from '../../src/core/mscz.js';
import { buildEvents } from '../../src/view/playback.js';
import { jianpuNotes } from '../../src/view/jianpu.js';
import { sameMusic } from '../../src/ai/check.js';
import { noteText, diffLabels, adoptAI, attachReview, reviewItems, transposeReview, layoutSignature, warningText } from '../../src/ui/logic.js';

const P = t => { const [, step, sign, oct] = /^([A-G])([#b]?)(\d)$/.exec(t); return { step, alter: { '#': 1, b: -1 }[sign] ?? 0, oct: +oct }; };
const name = p => p.step + (p.alter > 0 ? '#' : p.alter < 0 ? 'b' : '') + p.oct;
const names = n => pitchesOf(n).map(name).join('+') || 'r';
/** "q:G4+E4~ h:r": a stack is written from the top. */
const notes = text => text.split(' ').map(t => {
  const [d, body] = t.split(':'), base = newNote({ d: d[0], dots: d.length - 1, tie: body.includes('~') });
  return body === 'r' ? base : withPitches(base, body.replace('~', '').split('+').map(P));
});
const song = (key, ...bars) => ({ ...blankScore({ title: 't', key, time: '4/4' }), measures: bars.map(b => newMeasure({ notes: notes(b) })) });
const read = s => s.measures.map(m => m.notes.map(n => names(n) + (n.tie ? '~' : '')).join(' '));

test('pitches are sorted, counted once, and a single one leaves no trace of a stack', () => {
  const n = withPitches(newNote({ d: 'h', lyrics: ['a'] }), ['E4', 'G4', 'C4', 'E4'].map(P));
  assert.equal(names(n), 'G4+E4+C4');
  assert.deepEqual([n.p, n.lower.length, n.d, n.lyrics], [P('G4'), 2, 'h', ['a']]);
  assert.ok(!('lower' in withPitches(n, [P('E4')])));
  assert.deepEqual([withPitches(n, []).p, 'lower' in withPitches(n, [])], [null, false]);
  assert.deepEqual(pitchesOf(newNote({ slash: true, p: P('B4') })), []);
  const plain = newNote({ p: P('E4') });
  // stored exactly as before: the same fields in the same order
  assert.equal(JSON.stringify(mapPitches(plain, p => ({ ...p }))), JSON.stringify(plain));
});

test('transposing moves every pitch; the melody alone chooses the octave', () => {
  const s = song('C', 'q:G4+E4+C3 q:A4+F4 h:G4');
  assert.deepEqual(read(transposeScore(s, 'D')), ['A4+F#4+D3 B4+G4 A4']);
  const top = { ...s, measures: s.measures.map(m => ({ ...m, notes: m.notes.map(n => withPitches(n, [n.p])) })) };
  for (const key of ['Eb', 'Gb', 'A', 'B']) assert.deepEqual(transposeScore(s, key).measures[0].notes.map(n => n.p), transposeScore(top, key).measures[0].notes.map(n => n.p));
});

test('a tie follows the melody and holds only what both stacks have', () => {
  const [a, b] = notes('h:B4+G4+E4~ h:B4+G4+D4');
  assert.deepEqual([...heldPitches(a, b)], [71, 67]);
  assert.deepEqual(read(tidyCurves(song('C', 'h:B4+G4~ h:B4+E4'))), ['B4+G4~ B4+E4']);
  assert.deepEqual(read(tidyCurves(song('C', 'h:B4+G4~ h:C5+G4'))), ['B4+G4 C5+G4']);
});

test('playback sounds every pitch, holds the tied ones, and is no louder than one note', () => {
  const { events } = buildEvents(song('C', 'h:B4+G4+E4~ h:B4+G4+D4', 'w:C4'));
  assert.deepEqual(events.map(e => [e.at, e.dur, e.midi]), [[0, 4, 71], [0, 4, 67], [0, 2, 64], [2, 2, 62], [4, 4, 60]]);
  assert.ok(Math.abs(events.slice(0, 3).reduce((s, e) => s + e.level ** 2, 0) - 1) < 1e-9);
  assert.ok(!('level' in events.at(-1)));
});

const wide = song('G', 'q:B4+G4 q:G4+D4+B3~ h:G4+E4+B3', 'h:C5+B4~ h:C5+B4', 'q:F#5+F4 h:r q:D4');

test('stacks survive MusicXML, with one lyric and a tie for each common pitch', () => {
  wide.measures[0].notes[0].lyrics = ['la'];
  const xml = toMusicXML(wide), back = fromMusicXML(xml);
  assert.deepEqual(read(back), read(wide));
  assert.ok(back.measures.every(m => !m.warnings.length));
  assert.equal(xml.match(/<chord\/>/g).length, 8);
  assert.equal(xml.match(/<lyric /g).length, 1);
  assert.equal(xml.match(/<tie type="start"\/>/g).length, 4);
  assert.equal(xml.match(/<tie type="stop"\/>/g).length, 4);
});

test('MusicXML chord notes may come in any order', () => {
  const note = (step, oct, more = '') => `<note>${more}<pitch><step>${step}</step><octave>${oct}</octave></pitch><duration>4</duration><voice>1</voice><type>whole</type></note>`;
  const xml = `<score-partwise><part-list><score-part id="P1"/></part-list><part id="P1"><measure number="1"><attributes><divisions>1</divisions></attributes>${note('C', 4)}${note('G', 4, '<chord/>')}${note('E', 4, '<chord/>')}</measure></part></score-partwise>`;
  assert.deepEqual(read(fromMusicXML(xml)), ['G4+E4+C4']);
});

test('a tie that only a lower note has cannot be kept, and the import says so', () => {
  const said = s => s.measures.map(m => m.warnings.filter(w => /only a lower note/.test(w)).length);
  const before = song('C', 'h:A4+E4 h:G4+E4', 'h:C5+G4~ h:C5+G4');
  const [e1, e2] = [/(<step>E<\/step><octave>4<\/octave><\/pitch><duration>\d+<\/duration>)/, '$1<tie type="start"/>'];
  const xml = fromMusicXML(toMusicXML(before).replace(e1, e2));
  assert.deepEqual([said(xml), read(xml)], [[1, 0], ['A4+E4 G4+E4', 'C5+G4~ C5+G4']]);
  // MuseScore's older and newer way of writing a tie
  const old = toMscx(before).replace('<Note><pitch>64</pitch>', '<Note><Spanner type="Tie"><Tie></Tie><next><location><fractions>1/2</fractions></location></next></Spanner><pitch>64</pitch>');
  assert.deepEqual(said(fromMscx(old)), [1, 0]);
  let k = 0;
  const newer = toMscx(before).replace(/<Note><pitch>64<\/pitch>/g, () => `<Note><eid>e${++k}</eid>${k === 1 ? '<Tie><startElement>e1</startElement><endElement>e2</endElement></Tie>' : ''}<pitch>64</pitch>`);
  assert.deepEqual(said(fromMscx(newer)), [1, 0]);
  assert.deepEqual(said(fromMscx(toMscx(before))), [0, 0]);
  assert.match(warningText(xml.measures[0].warnings[0]), /^有一條連結線/);
  assert.match(warningText('a lower note here is uncertain, check it'), /疊在下面的音/);
});

test('stacks survive a MuseScore file; a tie says which note of the next chord it goes to', () => {
  const xml = toMscx(wide), back = fromMscx(xml);
  assert.deepEqual(read(back), read(wide));
  assert.equal(xml.match(/<Spanner type="Tie"><Tie>/g).length, 4);
  assert.ok(!xml.includes('<notes>'));
  // G is the second note from below in the first chord, the third in the next
  const moved = toMscx(song('C', 'h:B4+G4~ h:B4+G4+E4'));
  assert.match(moved, /<next><location><fractions>1\/2<\/fractions><notes>1<\/notes><\/location><\/next>/);
  assert.match(moved, /<prev><location><fractions>-1\/2<\/fractions><notes>-1<\/notes><\/location><\/prev>/);
  // in the file the lowest comes first
  assert.match(moved, /<pitch>67<\/pitch>.*<pitch>71<\/pitch>.*<pitch>64<\/pitch>/);
});

test('a stack changed in MuseScore counts as a change', () => {
  const before = song('C', 'w:G4+E4', 'w:C5'), after = song('C', 'w:G4+D4', 'w:C5');
  const merged = mergeEdited(before, after);
  assert.deepEqual(read(merged), ['G4+D4', 'C5']);
  assert.notEqual(merged.measures[0].notes[0].id, before.measures[0].notes[0].id);
  assert.equal(merged.measures[1].notes[0].id, before.measures[1].notes[0].id);
});

test('jianpu: the lower digits with their own octave and sign, nothing extra without a stack', () => {
  const [[a, b, c]] = jianpuNotes(song('C', 'q:G4+E4+G3 q:A4+F#4 h:C5'));
  assert.deepEqual([a.digit, a.octave, a.lower.map(l => [l.digit, l.octave])], ['5', 0, [['3', 0], ['5', -1]]]);
  assert.deepEqual([b.digit, b.accidental, b.lower], ['6', null, [{ digit: '4', octave: 0, accidental: '#' }]]);
  assert.ok(!('lower' in c));
});

test('the AI gives the melody only: stacks are no difference and stay under notes that stay', () => {
  const stacked = song('C', 'q:G4+E4 q:A4+F4 h:B4+G4'), plain = song('C', 'q:G4 q:A4 h:B4');
  assert.ok(sameMusic(stacked.measures[0], plain.measures[0]));
  const ai = song('C', 'q:G4 e:C5 e:A4 h:C5').measures[0].notes, program = stacked.measures[0].notes;
  assert.deepEqual(diffLabels(program, notes('q:G4 q:A4 h:C5')), { program: 'B4+G4 二分', ai: 'C5 二分' });
  const reviewed = attachReview(stacked, [{ m: 0, why: 'x', program, ai }]);
  assert.deepEqual(read(adoptAI(reviewed, reviewItems(reviewed)[0])), ['G4+E4 C5 A4+F4 C5']);
  const up = transposeReview(reviewed, transposeScore(reviewed, 'D'));
  assert.equal(names(up.review[0].program[0]), 'A4+F#4');
});

test('a note is named by all its pitches, and its stack takes part in the choice of lines', () => {
  assert.equal(noteText(notes('q.:G4+Eb4')[0]), 'G4+E♭4 附點四分');
  const at = text => JSON.parse(layoutSignature(song('C', text)))[2][0][1];
  assert.notDeepEqual(at('w:G4+E4'), at('w:G4+Eb4'));
  assert.notDeepEqual(at('w:G4+E4'), at('w:G4+F4'));
  assert.deepEqual(at('w:G4+E4'), at('w:A4+F4'));
});
