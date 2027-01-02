import test from 'node:test';
import assert from 'node:assert/strict';
import { weeksWith, whenText } from '../../src/ui/review.js';

test('the weeks from today on that list a song, in order', () => {
  const week = (date, ...ids) => ({ date, items: ids.map(songId => ({ songId })) });
  const weeks = [week('2027-01-17', 'a'), week('2027-01-03', 'a', 'b'), week('2026-12-27', 'a'), week('2027-01-10', 'b')];
  assert.deepEqual(weeksWith(weeks, 'a', '2027-01-03'), ['2027-01-03', '2027-01-17']);
  assert.deepEqual(weeksWith(weeks, 'c', '2027-01-03'), []);
});

test('when a song was sent, on this device\'s clock', () => {
  assert.equal(whenText(new Date(2027, 0, 2, 9, 5).toISOString()), '2027/1/2 09:05');
  assert.equal(whenText(''), '');
  assert.equal(whenText(undefined), '');
});
