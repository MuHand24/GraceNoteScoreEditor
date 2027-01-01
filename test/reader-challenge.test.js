import test from 'node:test';
import assert from 'node:assert/strict';
import { generatePages, runChallenge, formatReport, parseNotes, parseArgs, toSummary } from '../tools/challenge.js';
import { fromReader } from '../src/core/convert.js';
import { checkBeats } from '../src/core/score.js';

const same = (a, b) => Math.abs(a - b) < 1e-6;
const pct = (a, b) => b ? 100 * a / b : 100;

test('same seed produces identical pages for staff and jianpu', () => {
  for (const kind of ['staff', 'jianpu']) {
    const a = generatePages(kind, { seed: 20270101, pages: 4 });
    const b = generatePages(kind, { seed: 20270101, pages: 4 });
    assert.deepEqual(a, b);
    const c = generatePages(kind, { seed: 20270102, pages: 4 });
    assert.notDeepEqual(a.pages.map(p => p.measures.map(m => m.truth)), c.pages.map(p => p.measures.map(m => m.truth)));
  }
});

test('all invented measures add up and distractors + second jianpu face are on by default', () => {
  for (const kind of ['staff', 'jianpu']) {
    const { pages } = generatePages(kind, { seed: 424242, pages: 18 });
    let sawPickup = false, sawTriplet = false, sawTie = false, sawSlur = false, sawAcc = false, sawRepeat = false;
    let sawChords = false, sawEnding = false, sawSection = false;
    const faces = new Set();
    const times = new Set(), keys = new Set();

    for (const p of pages) {
      assert.equal(p.distractors, true);
      times.add(p.time);
      keys.add(p.key);
      if (kind === 'jianpu') faces.add(p.digitFace);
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
        if (m.chords?.length) sawChords = true;
        if (m.ending) sawEnding = true;
        if (m.section) sawSection = true;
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
    assert.ok(sawChords && sawEnding && sawSection,
      `${kind}: missing distractor (${JSON.stringify({ sawChords, sawEnding, sawSection })})`);
    if (kind === 'jianpu') {
      assert.ok(faces.has('template') && faces.has('procedural'), `expected both jianpu faces, got ${[...faces]}`);
    }
  }
});

test('--stacks puts notes under those of the same pages, and the staff reader finds nearly all and invents none', () => {
  const plain = generatePages('staff', { seed: 5, pages: 2 }).pages, stacked = generatePages('staff', { seed: 5, pages: 2, stacks: true }).pages;
  assert.deepEqual(stacked.map(p => p.measures.map(m => m.truth)), plain.map(p => p.measures.map(m => m.truth)));
  assert.ok(plain.every(p => p.measures.every(m => !('lower' in m))));
  assert.equal(parseArgs(['staff', '--stacks']).stacks, true);
  const { lower } = runChallenge('staff', { seed: 11, pages: 1, stacks: true, distractors: false }).plain;
  assert.ok(lower.wanted >= 10 && lower.found >= lower.wanted * .9 && lower.falsePos === 0, JSON.stringify(lower));
});

test('CLI flags --json and --against parse and format per-line deltas', () => {
  const opts = parseArgs(['staff', '--seed', '7', '--pages', '3', '--json', 'out.json', '--against', 'base.json']);
  assert.deepEqual(
    { kind: opts.kind, seed: opts.seed, pages: opts.pages, jsonFile: opts.jsonFile, againstFile: opts.againstFile, distractors: opts.distractors },
    { kind: 'staff', seed: 7, pages: 3, jsonFile: 'out.json', againstFile: 'base.json', distractors: true },
  );
  const makeStats = (pitch, dur, tieF, tieFP, tripF) => ({
    pages: 4, keyOk: 4, timeOk: 4, notes: 100, pitch, duration: dur, both: Math.min(pitch, dur), extra: 1,
    ties: { found: tieF, wanted: 10, falsePos: tieFP },
    slurs: { found: 4, wanted: 10, falsePos: 0 },
    triplets: { found: tripF, wanted: 10, falsePos: 0 },
    accidentals: { found: 8, wanted: 10, falsePos: 0 },
    measures: 40, rightMeasures: 30, wrongMeasures: 10, warnRight: 1, silentWrong: 2,
  });
  const base = toSummary({ kind: 'staff', seed: 7, pages: 4, distractors: true, plain: makeStats(90, 90, 8, 2, 7), spoilt: makeStats(88, 85, 7, 3, 6) });
  const cur = { kind: 'staff', seed: 7, pages: 4, distractors: true, plain: makeStats(95, 92, 9, 1, 9), spoilt: makeStats(90, 84, 8, 1, 8), worst: [], elapsedMs: 1200 };
  const report = formatReport(cur, { against: base });
  assert.match(report, /pitch\s+95\/100 \(95\.0%\)\s+\[\+5\.0 pp\]/);
  assert.match(report, /duration\s+92\/100 \(92\.0%\)\s+\[\+2\.0 pp\]/);
  assert.match(report, /ties\s+9\/10 \(90\.0%\)\s+false 1\s+\[\+10\.0 pp, false -1\]/);
  assert.match(report, /triplets\s+9\/10 \(90\.0%\)\s+false 0\s+\[\+20\.0 pp, false \+0\]/);
  assert.match(report, /duration\s+84\/100 \(84\.0%\)\s+\[-1\.0 pp\]/);
});

test('fixed-seed challenge meets accuracy floors for staff and jianpu', () => {
  // Floors are 3 percentage points below the measured baseline on the current readers
  // (with distractors and the procedural jianpu digit face enabled by default).
  const runs = [
    {
      kind: 'staff', seed: 13579, pages: 3,
      floors: {
        plain: { pitch: 93.4, duration: 91.7, ties: 97.0, triplets: 80.3 },
        spoilt: { pitch: 91.7, duration: 88.1, ties: 82.7, triplets: 80.3 },
      },
    },
    {
      kind: 'jianpu', seed: 24680, pages: 4,
      floors: {
        plain: { pitch: 75.1, duration: 71.4, ties: 78.8, triplets: 47.0 },
        spoilt: { pitch: 76.0, duration: 74.6, ties: 78.8, triplets: 80.3 },
      },
    },
  ];
  for (const { kind, seed, pages, floors } of runs) {
    const res = runChallenge(kind, { seed, pages, worst: 10 });
    assert.equal(res.seed, seed);
    assert.equal(res.pages, pages);
    for (const mode of ['plain', 'spoilt']) {
      const s = res[mode], min = floors[mode];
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
      const pitchPct = pct(s.pitch, s.notes);
      const durPct = pct(s.duration, s.notes);
      const tiePct = pct(s.ties.found, s.ties.wanted);
      const tripPct = pct(s.triplets.found, s.triplets.wanted);
      const falseTripPct = pct(s.triplets.falsePos, Math.max(1, s.notes - s.triplets.wanted));
      assert.ok(pitchPct >= min.pitch, `${kind} ${mode} pitch ${pitchPct.toFixed(1)}% < ${min.pitch}%`);
      assert.ok(durPct >= min.duration, `${kind} ${mode} duration ${durPct.toFixed(1)}% < ${min.duration}%`);
      assert.ok(tiePct >= min.ties, `${kind} ${mode} ties ${tiePct.toFixed(1)}% < ${min.ties}%`);
      assert.ok(tripPct >= min.triplets, `${kind} ${mode} triplets ${tripPct.toFixed(1)}% < ${min.triplets}%`);
      assert.ok(falseTripPct <= 1.0, `${kind} ${mode} false triplets ${falseTripPct.toFixed(2)}% > 1.0%`);
    }
  }
});
