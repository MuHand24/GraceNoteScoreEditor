import test from 'node:test';
import assert from 'node:assert/strict';
import { inTurns, memberChanges } from '../../src/ui/turns.js';

const tick = () => new Promise(go => setTimeout(go));
const later = () => { let go, fail; const promise = new Promise((ok, no) => { go = ok; fail = no; }); return { promise, go, fail }; };

test('one after another, and idle only after the last, also when one fails', async () => {
  const log = [], a = later(), b = later();
  const turns = inTurns(() => { log.push(`idle ${turns.busy}`); });
  const first = turns.run(() => { log.push('a'); return a.promise; }), second = turns.run(() => { log.push('b'); return b.promise; });
  await tick();
  assert.deepEqual(log, ['a']);
  assert.equal(turns.busy, true);
  a.fail(new Error('no'));
  await assert.rejects(first, /no/);
  await tick();
  assert.deepEqual(log, ['a', 'b']);
  b.go(5);
  assert.equal(await second, 5);
  assert.deepEqual(log, ['a', 'b', 'idle false']);
});

test('what comes while idle runs waits for it, and idle knows that it is not the last', async () => {
  const log = [], list = later();
  let times = 0;
  const turns = inTurns(async () => { if (!times++) await list.promise; log.push(`idle ${turns.busy}`); });
  const first = turns.run(async () => log.push('a'));
  await tick();
  const second = turns.run(async () => log.push('b'));
  await tick();
  assert.deepEqual(log, ['a']);
  list.go();
  await Promise.all([first, second]);
  assert.deepEqual(log, ['a', 'idle true', 'b', 'idle false']);
});

test('a removal that failed leaves the person to be changed again', async () => {
  const sent = [];
  const store = { saveMember: async m => sent.push(m.email), removeMember: async () => { throw new Error('offline'); } };
  const changes = memberChanges(store, () => {});
  await assert.rejects(changes.remove('a@example.com'), /offline/);
  assert.equal(changes.isLeaving('a@example.com'), false);
  assert.equal(await changes.save({ email: 'a@example.com', role: 'member' }), true);
  assert.deepEqual(sent, ['a@example.com']);
});
