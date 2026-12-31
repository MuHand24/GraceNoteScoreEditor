// Line breaking and sizes of 看譜. Text is measured by estimate here (no canvas); the drawing itself
// needs a browser.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { readingLayout, SCALES } from '../../src/view/reading.js';
import { place } from '../../src/view/engrave.js';
import { newMeasure } from '../../src/core/score.js';
import { song, compound, tags, stress, notes } from './fixtures.js';
import { crowded, huge, oneBar, empty } from './reading-fixtures.js';

// the vendored script, loaded as a page loads it
vm.runInThisContext(`(function (self) { var exports, module, define; ${readFileSync(new URL('../../vendor/vexflow.js', import.meta.url), 'utf8')}\n }).call(globalThis, globalThis)`);

const WIDTHS = [288, 343, 366, 720, 780, 1100];
const all = { song, compound, tags, stress, crowded, huge, oneBar, empty };
const lines = layout => layout.systems.map(s => s.measures);
const each = fn => {
  for (const notation of ['staff', 'jianpu']) for (const width of WIDTHS) for (const [name, score] of Object.entries(all)) {
    fn(readingLayout(score, { width, notation }), { notation, width, name, score });
  }
};

const sizes = notation => SCALES[notation];

test('signs keep their readable sizes', () => {
  // units of engrave.js: lyrics 19 and chords 21 (簡譜 23 and 21), digits 31, staff 40
  for (const [notation, text] of [['staff', 19], ['jianpu', 21]]) {
    const { narrow, wide, floor } = sizes(notation);
    assert.ok(narrow.size * text >= 16 && narrow.min * text >= 14 && wide.min * text >= 20 && floor * text >= 11);
  }
  assert.ok(SCALES.staff.wide.min * 40 >= 36 && SCALES.jianpu.wide.min * 31 >= 26 && SCALES.jianpu.narrow.min * 31 >= 20);
  assert.equal(SCALES.jianpu.narrow.max, 1.05); // digits 33 px, lyrics 24, chords 22
  each((layout, { notation, width }) => {
    const { narrow, wide } = sizes(notation);
    if (width >= 600) assert.ok(layout.scale >= wide.min);
    else assert.ok(layout.scale >= narrow.min && layout.scale <= (narrow.max ?? narrow.size));
  });
});

test('a phone reads at 16 px unless a tall song gets much shorter smaller', () => {
  for (const notation of ['staff', 'jianpu']) for (const [name, score] of Object.entries(all)) {
    const layout = readingLayout(score, { width: 343, notation }), { size } = sizes(notation).narrow;
    if (layout.scale < size) assert.ok(layout.height * layout.scale > 500, name);
  }
  assert.equal(readingLayout(oneBar, { width: 343 }).scale, SCALES.staff.narrow.size);
});

test('簡譜 grows on a phone while the lines stay the same', () => {
  const bar = () => newMeasure({ notes: notes('q:C5 q:D5 q:E5 q:F5', 1) });
  const short = { key: 'C', time: '4/4', measures: [bar(), bar(), bar(), bar()] };
  const jianpu = readingLayout(short, { width: 375, notation: 'jianpu' });
  assert.ok(jianpu.scale >= 1 && jianpu.scale <= 1.05, String(jianpu.scale));
  assert.deepEqual(lines(jianpu), [[0, 1], [2, 3]]);
  assert.equal(readingLayout(short, { width: 375 }).scale, SCALES.staff.narrow.size);
  // never at the price of a line: the same cuts as at 16 px
  for (const [name, score] of Object.entries(all)) for (const width of [320, 375]) {
    const grown = readingLayout(score, { width, notation: 'jianpu' });
    if (grown.scale <= SCALES.jianpu.narrow.size) continue;
    const { size } = SCALES.jianpu.narrow;
    SCALES.jianpu.narrow.max = size;
    try {
      assert.deepEqual(lines(grown), lines(readingLayout(score, { width, notation: 'jianpu' })), name);
    } finally { SCALES.jianpu.narrow.max = 1.05; }
  }
});

test('a chord starts after the 1=X of an untagged key change', () => {
  // what 簡譜 gives place() for such a bar: room for the mark in tagW, and no section tag
  const column = { chord: 'D', chordW: 20, nat: 30, left: 0, right: 19, lyrics: [] };
  const line = [{ pm: { measure: {}, tag: null, tagW: 60, columns: [column] }, head: 7 }];
  assert.ok(place(line, 1).xs[0][0] >= 69);
});

test('every bar is kept once, in order, at most 2 a line on a phone and 4 on wide screens, plus a pickup', () => {
  each((layout, { width, name, score }) => {
    assert.deepEqual(lines(layout).flat(), score.measures.map((m, i) => i), name);
    for (const line of lines(layout)) assert.ok(line.length - (line[0] === 0 && ['compound', 'crowded'].includes(name) ? 1 : 0) <= (width < 600 ? 2 : 4), `${name} ${width}: ${line}`);
  });
});

test('a line too long is shrunk alone, and only an unreadable one widens the sheet', () => {
  each((layout, { width, name }) => {
    const inner = width / layout.scale;
    for (const s of layout.systems) {
      assert.ok(s.width <= layout.width + .01, `${name} ${width}`);
      if (s.width > inner) assert.equal(s.measures.length, 1, `${name} ${width}: ${s.measures}`);
    }
  });
  const phone = readingLayout(huge, { width: 343 });
  assert.deepEqual(lines(phone), [[0], [1], [2]]);
  assert.ok(phone.width * phone.scale > 343, 'a bar of sixteen long chords cannot be read without scrolling');
  // one dense bar of the song fixture is a little too long for a small phone: shrunk, no scrolling
  const small = readingLayout(song, { width: 288 });
  assert.ok(small.width * small.scale <= 288.5);
});

test('a phone starts a line at each section unless that leaves a bar by itself', () => {
  const bar = (section, extra = {}) => newMeasure({ notes: notes('w:C5', 0), section, ...extra });
  const cut = (measures, pickup) => lines(readingLayout({ key: 'C', time: '4/4', measures: pickup ? [newMeasure({ notes: notes('q:C5', 0) }), ...measures] : measures }, { width: 343 }));
  // odd and then even: the bar by itself may as well be at the end of the first section
  assert.deepEqual(cut([bar('V1'), bar(), bar(), bar('C'), bar(), bar(), bar()]), [[0, 1], [2], [3, 4], [5, 6]]);
  // two odd sections: a new line would cost a line
  assert.deepEqual(cut([bar('V1'), bar(), bar(), bar('C'), bar(), bar()]), [[0, 1], [2, 3], [4, 5]]);
  // a section of one bar does not ask for a line of its own
  assert.deepEqual(cut([bar('V1'), bar('Tag'), bar('C'), bar()]), [[0, 1], [2, 3]]);
  // the pickup stays with the first section
  assert.deepEqual(cut([bar('V1'), bar()], true), [[0, 1, 2]]);
});

test('first and second endings share a line when they fit', () => {
  const bar = extra => newMeasure({ notes: notes('w:C5', 0), ...extra });
  const score = { key: 'C', time: '4/4', measures: [bar(), bar(), bar({ ending: 1, end: 'repeat' }), bar({ ending: 2 })] };
  assert.deepEqual(lines(readingLayout(score, { width: 343 })), [[0, 1], [2, 3]]);
  assert.deepEqual(lines(readingLayout({ ...score, measures: score.measures.slice(1) }, { width: 343 })), [[0], [1, 2]]);
});

test('a phone ignores the printed line breaks; a wide screen keeps them', () => {
  const plain = { ...tags, measures: tags.measures.map(m => ({ ...m, newSystem: false })) };
  for (const notation of ['staff', 'jianpu']) {
    assert.deepEqual(lines(readingLayout(tags, { width: 343, notation })), lines(readingLayout(plain, { width: 343, notation })));
    assert.ok(lines(readingLayout(tags, { width: 1100, notation })).some(line => line[0] === 4));
  }
});

test('one bar and no notes', () => {
  assert.deepEqual(lines(readingLayout(oneBar, { width: 288 })), [[0]]);
  assert.deepEqual(lines(readingLayout(empty, { width: 1100, notation: 'jianpu' })), [[0, 1, 2, 3]]);
  assert.deepEqual(lines(readingLayout({ ...empty, measures: [] }, { width: 343 })), []);
});
