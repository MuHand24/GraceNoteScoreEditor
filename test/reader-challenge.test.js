import test from 'node:test';
import assert from 'node:assert/strict';
import { generatePages, runChallenge, formatReport, parseNotes } from '../tools/challenge.js';
import { fromReader } from '../src/core/convert.js';
import { checkBeats } from '../src/core/score.js';

const same = (a, b) => Math.abs(a - b) < 1e-6;

test('same seed produces identical pages for staff and jianpu', () => {
  for (const kind of ['staff', 'jianpu']) {
    const a = generatePages(kind, { seed: 20270101, pages: 4 });
    const b = generatePages(kind, { seed: 20270101, pages: 4 });
    assert.deepEqual(a, b);
    const c = generatePages(kind, { seed: 20270102, pages: 4 });
    assert.notDeepEqual(a.pages.map(p => p.measures.map(m => m.truth)), c.pages.map(p => p.measures.map(m => m.truth)));
  }
});

test('all invented measures add up (including pickups and completing last measures)', () => {
  for (const kind of ['staff', 'jianpu']) {
    const { pages } = generatePages(kind, { seed: 424242, pages: 18 });
    let sawPickup = false, sawTriplet = false, sawTie = false, sawSlur = false, sawAcc = false, sawRepeat = false;
    const times = new Set(), keys = new Set();

    for (const p of pages) {
      times.add(p.time);
      keys.add(p.key);
      if (p.hasPickup) {
        sawPickup = true;
        const first = p.measures[0].beats, last = p.measures.at(-1).beats;
        assert.ok(first > 0 && first < p.full, `pickup out of range: ${first} vs ${p.full}`);
        assert.ok(same(first + last, p.full), `pickup ${first} + last ${last} !== ${p.full}`);
      }
      p.measures.forEach((m, i) => {
        const toks = parseNotes(m.truth);
        const sum = toks.reduce((s, t) => s + t.beats, 0);
        assert.ok(same(sum, m.beats), `parsed beats ${sum} !== recorded ${m.beats} in ${m.truth}`);
        if (!p.hasPickup || (i !== 0 && i !== p.measures.length - 1)) {
          assert.ok(same(sum, p.full), `${kind} p${p.pageIndex} m${i}: ${sum} !== ${p.full} (${m.truth})`);
        }
        if (toks.some(t => t.triplet)) sawTriplet = true;
        if (toks.some(t => t.tie)) sawTie = true;
        if (toks.some(t => t.slurStart)) sawSlur = true;
        if (toks.some(t => t.acc)) sawAcc = true;
        if (m.start === 'repeat' || m.end === 'repeat') sawRepeat = true;
      });
      // Also check via fromReader + checkBeats
      const score = fromReader([{
        notation: kind, key: p.key, time: p.time,
        measures: p.measures.map(m => ({ system: m.system, start: m.start, end: m.end, notes: m.truth, warnings: [] })),
      }]);
      assert.deepEqual(checkBeats(score), [], `${kind} p${p.pageIndex} failed checkBeats`);
    }

    assert.ok(times.has('4/4') && times.has('3/4') && times.has('6/8'), `${kind}: missing a meter`);
    assert.ok(keys.size >= 4, `${kind}: too few keys`);
    assert.ok(sawPickup && sawTriplet && sawTie && sawSlur && sawAcc && sawRepeat,
      `${kind}: missing feature (${JSON.stringify({ sawPickup, sawTriplet, sawTie, sawSlur, sawAcc, sawRepeat })})`);
  }
});

test('small challenge run finishes with sane counts for staff and jianpu', () => {
  for (const [kind, seed] of [['staff', 13579], ['jianpu', 24680]]) {
    const res = runChallenge(kind, { seed, pages: 4, worst: 10 });
    console.log('\n' + formatReport(res));
    assert.equal(res.seed, seed);
    assert.equal(res.pages, 4);
    for (const s of [res.plain, res.spoilt]) {
      assert.ok(s.notes > 0);
      assert.ok(s.measures > 0);
      assert.equal(s.rightMeasures + s.wrongMeasures, s.measures);
      assert.ok(s.pitch >= 0 && s.pitch <= s.notes);
      assert.ok(s.duration >= 0 && s.duration <= s.notes);
      assert.ok(s.both >= 0 && s.both <= Math.min(s.pitch, s.duration));
      assert.ok(s.warnRight >= 0 && s.warnRight <= s.rightMeasures);
      assert.ok(s.silentWrong >= 0 && s.silentWrong <= s.wrongMeasures);
      for (const k of ['ties', 'slurs', 'triplets', 'accidentals']) {
        assert.ok(s[k].found >= 0 && s[k].found <= s[k].wanted);
        assert.ok(s[k].falsePos >= 0);
      }
    }
  }
});
