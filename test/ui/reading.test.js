import test from 'node:test';
import assert from 'node:assert/strict';
import { linesOf, turnScroll, canTurn, turnAction, sectionTop, weekPlace, isBlank, isGone, shapeKey, capoOptions, capoScore, capoRead, capoWrite } from '../../src/ui/reading.js';
import { newMeasure } from '../../src/core/score.js';
import { blankScore } from '../../src/core/score.js';
import { notes } from '../view/fixtures.js';

test('measure boxes are gathered into lines', () => {
  const box = (m, y, h = 100) => ({ m, x: 0, y, w: 10, h });
  assert.deepEqual(linesOf([box(0, 16), box(1, 16), box(2, 132, 80)]), [{ top: 16, bottom: 116, m: 0 }, { top: 132, bottom: 212, m: 2 }]);
});

// ten lines of 100 px under a header of 120 px, in a window 500 px high
const lines = Array.from({ length: 10 }, (_, i) => ({ top: 120 + i * 100, bottom: 220 + i * 100 }));
const view = scroll => ({ scroll, top: 120, bottom: 500, max: 700 });

test('forward: the last line seen comes to the top, until the end has been seen', () => {
  // lines 0-2 are whole; line 2 (at 320) goes to the top
  const first = turnScroll(lines, view(0), 1);
  assert.equal(first, 320 - 120 - 6);
  const second = turnScroll(lines, view(first), 1);
  assert.equal(second, 520 - 120 - 6);
  assert.equal(turnScroll(lines, view(second), 1), 594);
  assert.equal(turnScroll(lines, view(594), 1), 700); // as far as the page goes
  assert.equal(turnScroll(lines, view(700), 1), null);
});

test('back: the first line seen goes to the bottom; null at the top', () => {
  // at 594 the first whole line is line 6: it becomes the last one of the screen before
  assert.equal(turnScroll(lines, view(594), -1), 520 - 120 - 6);
  assert.equal(turnScroll(lines, view(194), -1), 0);
  assert.equal(turnScroll(lines, view(0), -1), null);
});

test('a line taller than the window is gone through by the screenful', () => {
  const tall = [{ top: 100, bottom: 900 }, { top: 920, bottom: 1000 }];
  const at = scroll => ({ scroll, top: 100, bottom: 400, max: 600 });
  assert.equal(turnScroll(tall, at(0), 1), 255);
  assert.ok(turnScroll(tall, at(255), 1) > 255);
  assert.ok(turnScroll(tall, at(600), -1) < 600);
  assert.equal(turnScroll([], at(0), 1), null);
});

test('one whole line at a time still moves on', () => {
  const at = { scroll: 0, top: 120, bottom: 260, max: 1000 };
  assert.equal(turnScroll(lines, at, 1), 220 - 126);
});

test('place in the week, skipping songs deleted from the library', () => {
  const week = { date: '2027-01-03', items: ['a', 'gone', 'b', 'c'].map(songId => ({ songId })) };
  const songs = ['a', 'b', 'c', 'x'].map(id => ({ id }));
  const b = weekPlace(week, songs, 'b');
  assert.deepEqual([b.at, b.count, b.previous, b.next], [1, 3, { songId: 'a', place: null }, { songId: 'c', place: null }]);
  assert.equal(weekPlace(week, songs, 'a').previous, null);
  assert.equal(weekPlace(week, songs, 'x'), null);
  assert.equal(weekPlace(undefined, songs, 'a'), null);
});

test('a song listed twice is told apart by its place in the week', () => {
  const week = { items: [['a', 'C'], ['gone', 'C'], ['b', 'D'], ['a', 'G']].map(([songId, key]) => ({ songId, key })) };
  const songs = [{ id: 'a' }, { id: 'b' }];
  const first = weekPlace(week, songs, 'a'), b = weekPlace(week, songs, 'b');
  assert.deepEqual([first.at, first.item.key], [0, 'C']);
  assert.deepEqual(b.next, { songId: 'a', place: 4 });
  const second = weekPlace(week, songs, 'a', 4);
  assert.deepEqual([second.at, second.count, second.item.key, second.next], [2, 3, 'G', null]);
  assert.deepEqual(b.previous, { songId: 'a', place: 1 });
  assert.equal(weekPlace(week, songs, 'a', 3).at, 0, 'a number that is not this song falls back to the first');
});

test('only a real "no such song" answer says it is gone', () => {
  assert.equal(isGone({ code: 'bad' }, undefined), true);
  for (const code of ['network', 'timeout', 'auth', 'forbidden', 'quota']) assert.equal(isGone({ code }, undefined), false, code);
  assert.equal(isGone({ code: 'bad' }, { id: 'a' }), false);
});

test('a score of rests only is blank', () => {
  assert.equal(isBlank(blankScore()), true);
  const s = blankScore();
  s.measures[0].notes = notes('w:C5', 0);
  assert.equal(isBlank(s), false);
});

test('a jump puts the line holding the section where a page turn would', () => {
  const at = { top: 120, max: 700 };
  const two = lines.map((l, i) => ({ ...l, m: i * 2 }));
  assert.equal(sectionTop(two, at, 0), 0);
  assert.equal(sectionTop(two, at, 1), 0);
  assert.equal(sectionTop(two, at, 4), 320 - 120 - 6);
  assert.equal(sectionTop(two, at, 5), 320 - 120 - 6); // a section starting mid-line
  assert.equal(sectionTop(two, at, 18), 700);          // as far as the page goes
});

const barsOf = (chords, extra = []) => chords.map((line, i) => newMeasure({
  notes: notes('h:C5 h:D5', 0), chords: line.split(' ').map((text, at) => ({ at: at * 2, text })), ...extra[i],
}));
const symbols = score => score.measures.map(m => m.chords.map(c => c.text).join(' '));

test('a capo turns the chords into shapes and nothing else', () => {
  const cases = [
    ['Bb', 3, 'G', ['Bb F/A', 'Gm7 Eb D7/F#'], ['G D/F#', 'Em7 C B7/D#']],
    ['Ab', 1, 'G', ['Ab Eb/G', 'Fm7 Db'], ['G D/F#', 'Em7 C']],
  ];
  for (const [key, capo, shape, sounding, shapes] of cases) {
    const score = { key, time: '4/4', measures: barsOf(sounding) };
    const before = structuredClone(score);
    assert.equal(shapeKey(key, capo), shape);
    const out = capoScore(score, capo);
    assert.deepEqual(symbols(out), shapes);
    assert.equal(out.key, key);
    assert.deepEqual(out.measures.map(m => m.notes), before.measures.map(m => m.notes));
    assert.deepEqual(score, before, 'the song itself is not touched');
    assert.equal(capoScore(score, 0), score);
  }
});

test('with a capo a key change stays a change by the same interval', () => {
  const score = { key: 'Eb', time: '4/4', measures: barsOf(['Eb Bb/D', 'F C/E'], [{}, { key: 'F' }]) };
  const out = capoScore(score, 3);
  assert.deepEqual(symbols(out), ['C G/B', 'D A/C#']);
  assert.deepEqual(out.measures.map(m => m.key), score.measures.map(m => m.key));
});

test('capo choices name the shape key and mark the easy ones', () => {
  const options = capoOptions('Bb');
  assert.equal(options.length, 8);
  assert.deepEqual(options[0], ['0', '不用']);
  assert.deepEqual(options[1], ['1', 'Capo 1，彈 A（好按）']);
  assert.deepEqual(options[2], ['2', 'Capo 2，彈 Ab']);
  assert.deepEqual(options[3], ['3', 'Capo 3，彈 G（好按）']);
  assert.equal(shapeKey('C', 1), 'B');
  assert.equal(shapeKey('F#', 2), 'E');
});

test('a capo is remembered by song and sounding key, a bounded number of them', () => {
  let raw = capoWrite(null, 'a', 'Bb', 3);
  assert.equal(capoRead(raw, 'a', 'Bb'), 3);
  assert.equal(capoRead(raw, 'a', 'C'), 0);
  assert.equal(capoRead(raw, 'b', 'Bb'), 0);
  raw = capoWrite(raw, 'a', 'C', 5);
  assert.deepEqual([capoRead(raw, 'a', 'Bb'), capoRead(raw, 'a', 'C')], [3, 5]);
  assert.equal(capoRead(capoWrite(raw, 'a', 'Bb', 0), 'a', 'Bb'), 0);
  for (let i = 0; i < 250; i++) raw = capoWrite(raw, `s${i}`, 'C', 1);
  assert.equal(JSON.parse(raw).length, 200);
  assert.equal(capoRead(raw, 's249', 'C'), 1);
  for (const damaged of ['{', '{"a":1}', 'null', '3', '[1,null,["a"],["a","Bb",9],["a","Bb","3"]]']) {
    assert.equal(capoRead(damaged, 'a', 'Bb'), 0, damaged);
    assert.equal(capoRead(capoWrite(damaged, 'a', 'Bb', 2), 'a', 'Bb'), 2, damaged);
  }
});

test('turnAction and canTurn: blank song in a week moves to neighbours or reports week ends', () => {
  const prev = { id: 'a', place: null, title: '第一首' };
  const next = { id: 'c', place: null, title: '第三首' };
  const mid = { score: blankScore(), place: { at: 1, count: 3, previous: prev, next } };
  const first = { score: blankScore(), place: { at: 0, count: 2, previous: null, next } };
  const last = { score: blankScore(), place: { at: 1, count: 2, previous: prev, next: null } };
  const alone = { score: blankScore(), place: null };

  // loading / load error / missing / blank without week: keys do nothing
  assert.equal(canTurn(null, false), false);
  assert.equal(canTurn({ missing: true }, false), false);
  assert.equal(canTurn({ missing: true, place: mid.place }, false), false);
  assert.equal(canTurn(alone, false), false);
  assert.equal(turnAction(null, null, 1), null);
  assert.equal(turnAction({ missing: true }, null, 1), null);
  assert.equal(turnAction({ missing: true, place: mid.place }, null, 1), null);
  assert.equal(turnAction(alone, null, 1), null);
  assert.equal(turnAction(alone, null, -1), null);

  // blank song in a week (host is null -> view is null)
  assert.equal(canTurn(mid, false), true);
  assert.deepEqual(turnAction(mid, null, 1), { kind: 'open', to: next });
  assert.deepEqual(turnAction(mid, null, -1), { kind: 'open', to: prev });
  assert.deepEqual(turnAction(first, null, -1), { kind: 'end', text: '已經是第一首' });
  assert.deepEqual(turnAction(first, null, 1), { kind: 'open', to: next });
  assert.deepEqual(turnAction(last, null, 1), { kind: 'end', text: '已經是最後一首' });
  assert.deepEqual(turnAction(last, null, -1), { kind: 'open', to: prev });

  // normal song with music: scrolls first, then steps in the week
  assert.equal(canTurn(alone, true), true);
  assert.deepEqual(turnAction(mid, { lines, ...view(0) }, 1), { kind: 'scroll', y: 320 - 120 - 6 });
  assert.deepEqual(turnAction(mid, { lines, ...view(700) }, 1), { kind: 'open', to: next });
  assert.deepEqual(turnAction(last, { lines, ...view(700) }, 1), { kind: 'end', text: '已經是最後一首' });
  assert.deepEqual(turnAction(first, { lines, ...view(0) }, -1), { kind: 'end', text: '已經是第一首' });
  assert.equal(turnAction(alone, { lines, ...view(700) }, 1), null);
});
