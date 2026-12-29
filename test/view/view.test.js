import test from 'node:test';
import assert from 'node:assert/strict';
import { newMeasure } from '../../src/core/score.js';
import { playOrder, sectionRanges, findSection, endingSpans, buildEvents } from '../../src/view/playback.js';
import { buildPdf } from '../../src/view/pdf.js';
import { notes } from './fixtures.js';

const score = (...measures) => ({ key: 'C', time: '4/4', tempo: null, measures: measures.map(x => newMeasure(x)) });

test('repeat with first and second endings', () => {
  const s = score({}, { start: 'repeat' }, { ending: 1 }, { end: 'repeat' }, { ending: 2 }, {});
  assert.deepEqual(endingSpans(s.measures), [{ n: 1, from: 2, to: 3 }, { n: 2, from: 4, to: 4 }]);
  assert.deepEqual(playOrder(s), [0, 1, 2, 3, 1, 4, 5]);
});

test('repeat without a start sign goes back to the top', () => {
  assert.deepEqual(playOrder(score({}, { end: 'repeat' }, {})), [0, 1, 0, 1, 2]);
});

test('D.C. al Fine', () => {
  assert.deepEqual(playOrder(score({}, { marks: ['Fine'] }, { marks: ['D.C. al Fine'] })), [0, 1, 2, 0, 1]);
});

test('order tags match exactly, else by kind', () => {
  const s = score({ section: 'V' }, {}, { section: 'C1' }, { section: 'C2' });
  const r = sectionRanges(s);
  assert.deepEqual(r.map(x => [x.tag, x.from, x.to]), [['V', 0, 1], ['C1', 2, 2], ['C2', 3, 3]]);
  assert.equal(findSection(r, 'V2').tag, 'V');
  assert.equal(findSection(r, 'C2').tag, 'C2');
  assert.equal(findSection(r, 'C').tag, 'C1');
  assert.equal(findSection(r, 'B'), null);
  assert.deepEqual(playOrder(s, ['C2', 'V2', 'B']), [3, 0, 1]);
});

test('ties are joined and rests keep time', () => {
  const s = score({ notes: notes('h:C4 h:D4~') }, { notes: notes('q:D4 q:r h:E4') });
  const { events, starts, length } = buildEvents(s);
  assert.deepEqual(events.map(e => [e.at, e.dur, e.midi]), [[0, 2, 60], [2, 3, 62], [6, 2, 64]]);
  assert.deepEqual(starts.map(x => x.at), [0, 4]);
  assert.equal(length, 8);
});

test('PDF has a correct xref table and a UTF-16 title', () => {
  const page = { width: 2, height: 2, filter: 'FlateDecode', data: new Uint8Array([1, 2, 3]) };
  const text = Buffer.from(buildPdf([page, page], { title: '歌單' })).toString('latin1');
  const xref = +/startxref\n(\d+)/.exec(text)[1];
  assert.equal(text.slice(xref, xref + 4), 'xref');
  const rows = [...text.slice(xref).matchAll(/(\d{10}) 00000 n /g)];
  assert.equal(rows.length, 9);
  rows.forEach((row, i) => assert.ok(text.slice(+row[1]).startsWith(`${i + 1} 0 obj`)));
  assert.match(text, /\/Title <FEFF6B4C55AE>/);
  assert.match(text, /\/Count 2 /);
});
