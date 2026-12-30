import test from 'node:test';
import assert from 'node:assert/strict';
import { parseCredits, splitCredits, upgradeScore } from '../../src/core/credits.js';

const parts = (lyricist, composer, rest = '') => ({ lyricist, composer, rest });

test('obvious forms are split', () => {
  assert.deepEqual(parseCredits('詞：王測試 曲：李範例'), parts('王測試', '李範例'));
  assert.deepEqual(parseCredits('詞曲：王測試'), parts('王測試', '王測試'));
  assert.deepEqual(parseCredits('詞/曲: 王測試'), parts('王測試', '王測試'));
  assert.deepEqual(parseCredits('作詞：甲 / 作曲：乙'), parts('甲', '乙'));
  assert.deepEqual(parseCredits('Words: Ann Sample\nMusic: Bo Example'), parts('Ann Sample', 'Bo Example'));
  assert.deepEqual(parseCredits('Words and Music by Ann Sample'), parts('Ann Sample', 'Ann Sample'));
  assert.deepEqual(parseCredits('Lyrics by Ann Sample, Music by Bo Example'), parts('Ann Sample', 'Bo Example'));
});

test('what is not understood stays', () => {
  assert.deepEqual(parseCredits('Ann Sample'), parts('', '', 'Ann Sample'));
  assert.deepEqual(parseCredits('詞曲：王測試  編曲：陳假名'), parts('王測試', '王測試', '編曲：陳假名'));
  assert.deepEqual(parseCredits('測試詩班 詞：甲'), parts('甲', '', '測試詩班'));
  assert.deepEqual(parseCredits('Arranged by Cy Demo'), parts('', '', 'Arranged by Cy Demo'));
});

test('splitting keeps credits and never overwrites', () => {
  const old = { credits: '詞：甲 曲：乙' };
  assert.deepEqual(splitCredits(old), { credits: old.credits, lyricist: '甲', composer: '乙' });
  const set = { credits: old.credits, lyricist: '丙', composer: '' };
  assert.equal(splitCredits(set), set);
  const emptied = { credits: old.credits, lyricist: '', composer: '' };
  assert.equal(upgradeScore(emptied), emptied);
  assert.equal(upgradeScore(old).composer, '乙');
});
