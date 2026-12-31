import test from 'node:test';
import assert from 'node:assert/strict';
import { linesOf, turnScroll, weekPlace, isBlank, isGone } from '../../src/ui/reading.js';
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
