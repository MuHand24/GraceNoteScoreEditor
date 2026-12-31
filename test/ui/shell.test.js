import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { lastSong } from '../../src/ui/logic.js';

test('lastSong: id with its week, and the bare id stored before', () => {
  assert.deepEqual(lastSong(JSON.stringify({ id: 'a1', week: '2027-01-03' })), { id: 'a1', week: '2027-01-03' });
  assert.deepEqual(lastSong(JSON.stringify({ id: 'a1', week: null })), { id: 'a1', week: null });
  assert.deepEqual(lastSong('mc2abc9xyz'), { id: 'mc2abc9xyz', week: null });
  assert.deepEqual(lastSong('123'), { id: '123', week: null });
  assert.equal(lastSong(null), null);
});

const THEME = readFileSync(new URL('../../src/theme.js', import.meta.url), 'utf8');

function load(storage) {
  const root = { dataset: {} }, meta = {};
  const context = {
    document: { documentElement: root, querySelector: () => meta },
    getComputedStyle: () => ({ getPropertyValue: () => root.dataset.tone ?? 'day' }),
    localStorage: storage,
  };
  vm.createContext(context);
  vm.runInContext(THEME, context);
  return { root, meta, tone: context.tone };
}

test('tone: light without a saved choice, toggled and remembered', () => {
  const saved = new Map();
  const storage = { getItem: k => saved.get(k) ?? null, setItem: (k, v) => saved.set(k, v) };
  const { root, meta, tone } = load(storage);
  assert.equal(root.dataset.tone, undefined);
  tone.toggle();
  assert.equal(root.dataset.tone, 'night');
  assert.equal(meta.content, 'night');
  assert.equal(load(storage).root.dataset.tone, 'night');
  tone.toggle();
  assert.equal(load(storage).root.dataset.tone, undefined);
});

test('tone: works when storage is blocked', () => {
  const blocked = () => { throw new Error('blocked'); };
  const { root, tone } = load({ getItem: blocked, setItem: blocked });
  tone.toggle();
  assert.equal(root.dataset.tone, 'night');
  assert.equal(tone.night, true);
});
