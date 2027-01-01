import test from 'node:test';
import assert from 'node:assert/strict';
import { newMeasure } from '../../src/core/score.js';
import { playOrder, sectionRanges, findSection, endingSpans, buildEvents } from '../../src/view/playback.js';
import { buildPdf, sheetOrder, exportPages } from '../../src/view/pdf.js';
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

test('pickup before the first section plays once with a 歌序 when the order starts there', () => {
  const full = () => notes('w:C4');
  const pickup = () => notes('q:G4');
  const s = score(
    { notes: pickup() },
    { section: 'V1', notes: full() },
    { notes: full() },
    { section: 'C', notes: full() },
  );
  // plays once at the very start
  assert.deepEqual(playOrder(s, ['V1', 'C']), [0, 1, 2, 3]);
  assert.deepEqual(playOrder(s, ['V1', 'C', 'V1', 'C']), [0, 1, 2, 3, 1, 2, 3]);
  // order starting at a later section skips the pickup
  assert.deepEqual(playOrder(s, ['C', 'V1']), [3, 1, 2]);
  // first entry resolving by kind counts
  const kind = score({ notes: pickup() }, { section: 'V', notes: full() }, { section: 'C', notes: full() });
  assert.deepEqual(playOrder(kind, ['V2', 'C']), [0, 1, 2]);
  // unknown first entry does not trigger the pickup
  assert.deepEqual(playOrder(s, ['I', 'V1', 'C']), [1, 2, 3]);
  // full or empty unmarked bar stays skipped
  const fullUnmarked = score({ notes: full() }, { section: 'V1', notes: full() }, { section: 'C', notes: full() });
  assert.deepEqual(playOrder(fullUnmarked, ['V1', 'C']), [1, 2]);
  const emptyUnmarked = score({}, { section: 'V1', notes: full() }, { section: 'C', notes: full() });
  assert.deepEqual(playOrder(emptyUnmarked, ['V1', 'C']), [1, 2]);
  // two unmarked bars before the first mark stay skipped even if bar 0 is short
  const twoUnmarked = score({ notes: pickup() }, { notes: full() }, { section: 'V1', notes: full() }, { section: 'C', notes: full() });
  assert.deepEqual(playOrder(twoUnmarked, ['V1', 'C']), [2, 3]);
  // pickup bar that is itself marked is not played twice
  const markedPickup = score({ section: 'V1', notes: pickup() }, { notes: full() }, { section: 'C', notes: full() });
  assert.deepEqual(playOrder(markedPickup, ['V1', 'C']), [0, 1, 2]);
  // compound time signature (6/8 = 3 quarter beats)
  const sixEight = {
    key: 'C', time: '6/8', tempo: null,
    measures: [
      newMeasure({ notes: notes('e:G4') }),
      newMeasure({ section: 'V1', notes: notes('q.:C5 q.:D5') }),
    ],
  };
  assert.deepEqual(playOrder(sixEight, ['V1']), [0, 1]);
  const fullSixEight = { ...sixEight, measures: [newMeasure({ notes: notes('q.:C5 q.:D5') }), sixEight.measures[1]] };
  assert.deepEqual(playOrder(fullSixEight, ['V1']), [1]);
  // buildEvents keeps pickup timing and ties across the barline
  const tied = score({ notes: notes('q:C4~') }, { section: 'V1', notes: notes('h:C4 h:D4') });
  const { events, starts, length } = buildEvents(tied, { order: ['V1'] });
  assert.deepEqual(events.map(e => [e.at, e.dur, e.midi]), [[0, 3, 60], [3, 2, 62]]);
  assert.deepEqual(starts.map(x => [x.measure, x.at]), [[0, 0], [1, 1]]);
  assert.equal(length, 5);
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

test('sheetOrder: non-empty explicit order wins; empty/missing falls back to score.order then printed sections', () => {
  const withSections = score({ section: 'V1' }, { section: 'C' });
  const withOwn = { ...withSections, order: ['C', 'V1'] };
  const withEmptyOwn = { ...withSections, order: [] };
  const plain = score({}, {});

  assert.deepEqual(sheetOrder(['B', 'C'], withOwn), ['B', 'C']);
  assert.deepEqual(sheetOrder([], withOwn), ['C', 'V1']);
  assert.deepEqual(sheetOrder(null, withOwn), ['C', 'V1']);
  assert.deepEqual(sheetOrder(undefined, withOwn), ['C', 'V1']);
  assert.deepEqual(sheetOrder([], withEmptyOwn), ['V1', 'C']);
  assert.deepEqual(sheetOrder(null, withEmptyOwn), ['V1', 'C']);
  assert.deepEqual(sheetOrder([], withSections), ['V1', 'C']);
  assert.deepEqual(sheetOrder([], plain), []);
});

test('exportPages rasterises finished SVGs in order with title and does not mutate svgs', async () => {
  const svgs = [
    Object.freeze({ id: 'p1', attrs: Object.freeze({ width: '595' }) }),
    Object.freeze({ id: 'p2', attrs: Object.freeze({ width: '595' }) }),
  ];
  const snapshot = [...svgs];
  const seen = [];
  const blob = await exportPages(svgs, {
    title: '主日歌單',
    raster: async svg => {
      seen.push(svg);
      return { width: 2, height: 2, filter: 'FlateDecode', data: new Uint8Array([1, 2, 3]) };
    },
  });
  assert.deepEqual(seen, svgs);
  assert.deepEqual(svgs, snapshot);
  assert.equal(blob.type, 'application/pdf');
  const text = Buffer.from(await blob.arrayBuffer()).toString('latin1');
  assert.match(text, /\/Title <FEFF4E3B65E56B4C55AE>/);
  assert.match(text, /\/Count 2 /);
});
