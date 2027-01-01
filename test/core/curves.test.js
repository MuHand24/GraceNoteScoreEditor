import test from 'node:test';
import assert from 'node:assert/strict';
import { newNote, newMeasure, blankScore, tupletSpans } from '../../src/core/score.js';
import { midi } from '../../src/core/pitch.js';
import { tidyCurves, slurAt, toggleSlur, stretchSlur, toggleTie, toggleTriplet } from '../../src/core/curves.js';
import { fromReader } from '../../src/core/convert.js';
import { fromMscx } from '../../src/core/mscz.js';

const p = (step, alter = 0, oct = 4) => ({ step, alter, oct });
const q = (step, extra = {}) => newNote({ p: p(step), d: 'q', ...extra });
const rest = (d = 'q', extra = {}) => newNote({ p: null, d, ...extra });
const slash = (d = 'q', extra = {}) => newNote({ p: null, slash: true, d, ...extra });
const mkScore = (...bars) => ({ ...blankScore({ measures: 0 }), measures: bars.map(notes => newMeasure({ notes })) });
const isPitched = n => Boolean(n?.p && !n.slash);

/** Independent verifier of rules 1-5 on any Score. */
function assertValidCurves(score, label = '') {
  const flat = score.measures.flatMap(m => m.notes);
  let open = -1;
  for (let i = 0; i < flat.length; i++) {
    const n = flat[i], next = flat[i + 1];
    // Rule 1
    if (n.tie) {
      assert.ok(isPitched(n) && isPitched(next) && midi(n.p) === midi(next.p), `${label}: invalid tie at ${i}`);
    }
    // Rules 2 & 3: strictly alternating, no note has both
    assert.ok(!(n.slurStart && n.slurEnd), `${label}: note ${i} both starts and ends a slur`);
    if (n.slurStart) {
      assert.equal(open, -1, `${label}: overlapping slurStart at ${i}`);
      assert.ok(isPitched(n), `${label}: slurStart on non-pitched note at ${i}`);
      open = i;
    }
    if (n.slurEnd) {
      assert.ok(open >= 0, `${label}: unpaired slurEnd at ${i}`);
      assert.ok(isPitched(n), `${label}: slurEnd on non-pitched note at ${i}`);
      assert.ok(i > open, `${label}: slur too short at ${i}`);
      // Rule 5: not all notes in span joined by ties
      let allTied = true;
      for (let k = open; k < i; k++) if (!flat[k].tie) { allTied = false; break; }
      assert.ok(!allTied, `${label}: redundant slur over tie chain [${open}..${i}]`);
      open = -1;
    }
  }
  assert.equal(open, -1, `${label}: unclosed slur at end of score`);
}

test('rule 1: ties only between immediately adjacent same-midi pitched notes, including across barlines', () => {
  const s = mkScore(
    [
      newNote({ p: p('C', 1, 4), tie: true }),
      newNote({ p: p('D', -1, 4), tie: true }), // C#4 == Db4, then D4 != Db4 -> tie removed
      q('D', { tie: true }),                     // tied across barline to D4 -> kept
    ],
    [
      q('D', { tie: true }),                     // followed by D5 -> removed
      newNote({ p: p('D', 0, 5), tie: true }),   // followed by rest -> removed
      rest('q', { tie: true }),                  // rest -> removed
      slash('q', { tie: true }),                 // slash -> removed
      q('G', { tie: true }),                     // last note -> removed
    ],
  );
  const out = tidyCurves(s);
  assertValidCurves(out);
  assert.deepEqual(out.measures[0].notes.map(n => n.tie), [true, false, true]);
  assert.deepEqual(out.measures[1].notes.map(n => n.tie), [false, false, false, false, false]);
});

test('rules 2 and 3: unpaired slurs removed, note-sharing and overlapping slurs merge across barlines', () => {
  // a( b)( c) across barline
  const touching = mkScore(
    [q('C', { slurStart: true }), q('D', { slurEnd: true, slurStart: true })],
    [q('E', { slurEnd: true })],
  );
  const tOut = tidyCurves(touching);
  assertValidCurves(tOut);
  assert.deepEqual(tOut.measures[0].notes.map(n => [n.slurStart, n.slurEnd]), [[true, false], [false, false]]);
  assert.deepEqual(tOut.measures[1].notes.map(n => [n.slurStart, n.slurEnd]), [[false, true]]);

  // a( b( c) d)
  const nested = mkScore([
    q('C', { slurStart: true }),
    q('D', { slurStart: true }),
    q('E', { slurEnd: true }),
    q('F', { slurEnd: true }),
  ]);
  const nOut = tidyCurves(nested);
  assertValidCurves(nOut);
  assert.deepEqual(nOut.measures[0].notes.map(n => [n.slurStart, n.slurEnd]), [
    [true, false], [false, false], [false, false], [false, true],
  ]);

  // Unpaired start, unpaired end, single-note ()
  const broken = mkScore([
    q('C', { slurEnd: true }),
    q('D', { slurStart: true, slurEnd: true }),
    q('E', { slurStart: true }),
    q('F', { slurEnd: true }),
    q('G', { slurStart: true }),
  ]);
  const bOut = tidyCurves(broken);
  assertValidCurves(bOut);
  assert.deepEqual(bOut.measures[0].notes.map(n => [n.slurStart, n.slurEnd]), [
    [false, false], [false, false], [true, false], [false, true], [false, false],
  ]);
});

test('rule 4: slur ends pull in from rests/slashes and drop if fewer than two pitched notes', () => {
  const pull = mkScore([
    rest('q', { slurStart: true }),
    q('C'),
    rest('q'),
    q('D'),
    slash('q', { slurEnd: true }),
  ]);
  const pOut = tidyCurves(pull);
  assertValidCurves(pOut);
  assert.deepEqual(pOut.measures[0].notes.map(n => [n.slurStart, n.slurEnd]), [
    [false, false], [true, false], [false, false], [false, true], [false, false],
  ]);

  const tooShort = mkScore([
    q('C', { slurStart: true }), rest('q', { slurEnd: true }),
    slash('q', { slurStart: true }), rest('q', { slurEnd: true }),
  ]);
  const sOut = tidyCurves(tooShort);
  assertValidCurves(sOut);
  assert.ok(sOut.measures[0].notes.every(n => !n.slurStart && !n.slurEnd));
});

test('rule 5: slur over only a tie chain is removed while ties stay; ties plus other pitches stay', () => {
  const s = mkScore(
    [
      q('C', { tie: true, slurStart: true }),
      q('C', { tie: true }),
    ],
    [
      q('C', { slurEnd: true }),                  // slur over C~ C~ C -> dropped, ties kept
      q('D', { tie: true, slurStart: true }),
      q('D'),
      q('E', { slurEnd: true }),                  // slur over D~ D E -> kept
      q('F', { slurStart: true }),
      q('F', { slurEnd: true }),                  // repeated pitch WITHOUT tie -> slur kept
    ],
  );
  const out = tidyCurves(s);
  assertValidCurves(out);
  assert.deepEqual(out.measures[0].notes.map(n => [n.tie, n.slurStart, n.slurEnd]), [
    [true, false, false], [true, false, false],
  ]);
  assert.deepEqual(out.measures[1].notes.map(n => [n.tie, n.slurStart, n.slurEnd]), [
    [false, false, false], [true, true, false], [false, false, false], [false, false, true],
    [false, true, false], [false, false, true],
  ]);
});

test('rule 6 and structural sharing: incomplete triplet untouched, unchanged measures and notes shared (===)', () => {
  const valid = mkScore(
    [q('C', { slurStart: true }), rest('q'), q('D', { slurEnd: true })],
    [q('E', { d: 'e', tuplet: 3 }), q('F', { d: 'e', tuplet: 3 })], // incomplete triplet left alone
  );
  assert.equal(tidyCurves(valid), valid);

  const partial = mkScore(
    [q('C'), q('D')],
    [q('E'), q('F', { tie: true })], // invalid tie on last note
    [q('G'), q('A')],
  );
  const fixed = tidyCurves(partial);
  assert.notEqual(fixed, partial);
  assert.equal(fixed.measures[0], partial.measures[0]);
  assert.equal(fixed.measures[2], partial.measures[2]);
  assert.notEqual(fixed.measures[1], partial.measures[1]);
  assert.equal(fixed.measures[1].notes[0], partial.measures[1].notes[0]);
  assert.equal(fixed.measures[1].notes[1].tie, false);
});

test('slurAt finds covering slur across barlines including inner notes and rests', () => {
  const s = mkScore(
    [q('C'), q('D', { slurStart: true }), rest('q')],
    [q('E'), q('F', { slurEnd: true }), q('G')],
  );
  assert.equal(slurAt(s, 0, 0), null);
  assert.deepEqual(slurAt(s, 0, 1), { from: [0, 1], to: [1, 1] });
  assert.deepEqual(slurAt(s, 0, 2), { from: [0, 1], to: [1, 1] });
  assert.deepEqual(slurAt(s, 1, 0), { from: [0, 1], to: [1, 1] });
  assert.deepEqual(slurAt(s, 1, 1), { from: [0, 1], to: [1, 1] });
  assert.equal(slurAt(s, 1, 2), null);
  assert.equal(slurAt(s, 0, null), null);
});

test('toggleSlur adds, removes, extends preceding slur, crosses barlines, and refuses invalid targets', () => {
  const base = mkScore(
    [q('C'), rest('q'), q('D')],
    [q('E'), q('E', { tie: true }), q('E')],
  );
  // Add across rest to next pitched note
  const r1 = toggleSlur(base, 0, 0);
  assert.equal(r1.error, null);
  assert.deepEqual(slurAt(r1.score, 0, 0), { from: [0, 0], to: [0, 2] });
  assert.equal(r1.score.measures[1], base.measures[1]);

  // Remove by toggling an inner note (even the rest inside)
  const r2 = toggleSlur(r1.score, 0, 1);
  assert.equal(r2.error, null);
  assert.equal(slurAt(r2.score, 0, 0), null);

  // Add across barline from [0, 2] to [1, 0]
  const r3 = toggleSlur(base, 0, 2);
  assert.equal(r3.error, null);
  assert.deepEqual(slurAt(r3.score, 1, 0), { from: [0, 2], to: [1, 0] });

  // Starting before an existing slur extends it leftward (from [0, 0] into [0, 2]..[1, 0])
  const r4 = toggleSlur(r3.score, 0, 0);
  assert.equal(r4.error, null);
  assert.deepEqual(slurAt(r4.score, 0, 0), { from: [0, 0], to: [1, 0] });
  assert.equal(r4.score.measures[0].notes[2].slurStart, false);

  // Refuses when next note is tied to same pitch (and not starting a slur)
  const tiedErr = toggleSlur(base, 1, 1);
  assert.ok(tiedErr.error);
  assert.equal(tiedErr.score, base);

  // Refuses on last pitched note and on rest outside slur
  const lastErr = toggleSlur(base, 1, 2);
  assert.ok(lastErr.error);
  assert.equal(lastErr.score, base);
  const restErr = toggleSlur(base, 0, 1);
  assert.ok(restErr.error);
  assert.equal(restErr.score, base);

  // Extending into a slur that starts on the tied note IS allowed (slur has tie + another pitch)
  const tiedBeforeSlur = mkScore([q('C', { tie: true }), q('C', { slurStart: true }), q('D', { slurEnd: true })]);
  const r5 = toggleSlur(tiedBeforeSlur, 0, 0);
  assert.equal(r5.error, null);
  assert.deepEqual(slurAt(r5.score, 0, 0), { from: [0, 0], to: [0, 2] });
  assertValidCurves(r5.score);
});

test('stretchSlur extends, joins another slur, shrinks, removes at one note, and respects tie rule', () => {
  const s = mkScore(
    [q('C', { slurStart: true }), q('D', { slurEnd: true }), rest('q')],
    [q('E'), q('F', { slurStart: true }), q('G', { slurEnd: true })],
  );
  // Extend across barline & rest to [1, 0]
  const e1 = stretchSlur(s, 0, 0, 1);
  assert.deepEqual(slurAt(e1, 0, 0), { from: [0, 0], to: [1, 0] });
  assertValidCurves(e1);

  // Extend again: runs into [1, 1]..[1, 2] and joins them
  const e2 = stretchSlur(e1, 0, 1, 1);
  assert.deepEqual(slurAt(e2, 0, 0), { from: [0, 0], to: [1, 2] });
  assert.equal(e2.measures[1].notes[1].slurStart, false);
  assertValidCurves(e2);

  // Extend past end: unchanged object
  assert.equal(stretchSlur(e2, 0, 0, 1), e2);

  // Shrink back step by step
  const s1 = stretchSlur(e2, 0, 0, -1);
  assert.deepEqual(slurAt(s1, 0, 0), { from: [0, 0], to: [1, 1] });
  const s2 = stretchSlur(s, 0, 1, -1); // 2-note slur shrunk to 1 -> removed
  assert.equal(slurAt(s2, 0, 0), null);
  assertValidCurves(s2);

  // Not under a slur: unchanged
  assert.equal(stretchSlur(s, 1, 0, 1), s);

  // Shrinking C~( C D) leaves only the tied pair -> redundant slur removed, tie kept
  const withTie = mkScore([q('C', { tie: true, slurStart: true }), q('C'), q('D', { slurEnd: true })]);
  const shrunk = stretchSlur(withTie, 0, 0, -1);
  assert.equal(slurAt(shrunk, 0, 0), null);
  assert.equal(shrunk.measures[0].notes[0].tie, true);
  assertValidCurves(shrunk);
});

test('toggleTie allows same midi across barlines, removes redundant slur, and refuses invalid ties with exact text', () => {
  const ERR = '連結線只能連到下一個同音高的音，不同音高請用圓滑線';
  const s = mkScore(
    [newNote({ p: p('C', 1, 4) }), newNote({ p: p('D', -1, 4) })],
    [newNote({ p: p('D', -1, 4) }), q('E'), rest('q')],
  );
  // Enharmonic C#4 -> Db4
  const r1 = toggleTie(s, 0, 0);
  assert.equal(r1.error, null);
  assert.equal(r1.score.measures[0].notes[0].tie, true);
  assert.equal(r1.score.measures[1], s.measures[1]);

  // Across barline Db4 -> Db4
  const r2 = toggleTie(r1.score, 0, 1);
  assert.equal(r2.error, null);
  assert.equal(r2.score.measures[0].notes[1].tie, true);

  // Toggle off
  const r3 = toggleTie(r2.score, 0, 0);
  assert.equal(r3.error, null);
  assert.equal(r3.score.measures[0].notes[0].tie, false);

  // Refusals: different pitch, before rest, rest itself, last note
  for (const [mi, ni] of [[1, 0], [1, 1], [1, 2]]) {
    const bad = toggleTie(s, mi, ni);
    assert.equal(bad.error, ERR);
    assert.equal(bad.score, s);
  }

  // Adding a tie over a 2-note slur drops the redundant slur
  const slurred = mkScore([q('C', { slurStart: true }), q('C', { slurEnd: true })]);
  const r4 = toggleTie(slurred, 0, 0);
  assert.equal(r4.error, null);
  assert.equal(r4.score.measures[0].notes[0].tie, true);
  assert.equal(slurAt(r4.score, 0, 0), null);
  assertValidCurves(r4.score);
});

test('toggleTriplet marks valid 2..6 note groups, clears whole group, and refuses invalid starts with exact text', () => {
  const ERR = '從這個音開始湊不成一組三連音';
  const e = (step, extra) => q(step, { d: 'e', ...extra });
  const s16 = (step, extra) => q(step, { d: 's', ...extra });

  // Normal case: 3 equal eighths, plus a second measure that stays shared
  const m0 = [e('C'), e('D'), e('E'), q('F')];
  const m1 = [q('G'), q('A')];
  const s = mkScore(m0, m1);
  const r1 = toggleTriplet(s, 0, 0);
  assert.equal(r1.error, null);
  assert.deepEqual(r1.score.measures[0].notes.map(n => n.tuplet), [3, 3, 3, null]);
  assert.equal(r1.score.measures[1], s.measures[1]);

  // Toggling any note inside the group clears the whole group
  const r2 = toggleTriplet(r1.score, 0, 1);
  assert.equal(r2.error, null);
  assert.deepEqual(r2.score.measures[0].notes.map(n => n.tuplet), [null, null, null, null]);

  // Quarter + eighth (2 notes, written 1.5) and with a rest [e, rest(e), e]
  const mixed = mkScore([q('C'), e('D'), e('E'), rest('e'), e('F')]);
  const r3 = toggleTriplet(mixed, 0, 0);
  assert.equal(r3.error, null);
  assert.deepEqual(r3.score.measures[0].notes.map(n => n.tuplet), [3, 3, null, null, null]);
  const r4 = toggleTriplet(r3.score, 0, 2);
  assert.equal(r4.error, null);
  assert.deepEqual(r4.score.measures[0].notes.map(n => n.tuplet), [3, 3, 3, 3, 3]);
  // Clearing the second group leaves the first intact
  const r5 = toggleTriplet(r4.score, 0, 4);
  assert.equal(r5.error, null);
  assert.deepEqual(r5.score.measures[0].notes.map(n => n.tuplet), [3, 3, null, null, null]);

  // 6 notes totaling 3 beats: [q, q, s, s, s, s]
  const six = mkScore([q('C'), q('D'), s16('E'), s16('F'), s16('G'), s16('A')]);
  const r6 = toggleTriplet(six, 0, 0);
  assert.equal(r6.error, null);
  assert.deepEqual(r6.score.measures[0].notes.map(n => n.tuplet), [3, 3, 3, 3, 3, 3]);

  // Refusals: only 2 quarters, hits existing triplet, needs >6 notes, does not cross barline
  const bad1 = toggleTriplet(mkScore([q('C'), q('D')], [q('E')]), 0, 0);
  assert.equal(bad1.error, ERR);
  const hitExisting = mkScore([e('C'), e('D'), e('E', { tuplet: 3 }), e('F', { tuplet: 3 }), e('G', { tuplet: 3 })]);
  const bad2 = toggleTriplet(hitExisting, 0, 0);
  assert.equal(bad2.error, ERR);
  assert.equal(bad2.score, hitExisting);
  // 7 notes needed: q + q + s + s + s + t + t (written 1+1+0.75+0.25 = 3, 7 notes)
  const seven = mkScore([q('C'), q('D'), s16('E'), s16('F'), s16('G'), q('A', { d: 't' }), q('B', { d: 't' })]);
  const bad3 = toggleTriplet(seven, 0, 0);
  assert.equal(bad3.error, ERR);
  assert.equal(bad3.score, seven);

  // Refuses right after an incomplete triplet group so it cannot merge with it
  const afterIncomplete = mkScore([e('C', { tuplet: 3 }), e('D', { tuplet: 3 }), e('E'), e('F'), e('G')]);
  const bad4 = toggleTriplet(afterIncomplete, 0, 2);
  assert.equal(bad4.error, ERR);
  assert.equal(bad4.score, afterIncomplete);

  // Refuses when the new group would split or merge wrongly with a following triplet group
  const joinNext = mkScore([e('C', { dots: 1 }), q('D'), q('E'), s16('F'), e('G', { tuplet: 3 })]);
  const bad5 = toggleTriplet(joinNext, 0, 0);
  assert.equal(bad5.error, ERR);
  assert.equal(bad5.score, joinNext);
  const dottedPair = mkScore([q('C', { dots: 1 }), q('D', { dots: 1 })]);
  const bad6 = toggleTriplet(dottedPair, 0, 0);
  assert.equal(bad6.error, ERR);
  assert.equal(bad6.score, dottedPair);

  // Succeeds right before an incomplete triplet group when tupletSpans gives the exact intended group
  const beforeIncomplete = mkScore([e('C'), e('D'), e('E'), e('F', { tuplet: 3 }), e('G', { tuplet: 3 })]);
  const okBefore = toggleTriplet(beforeIncomplete, 0, 0);
  assert.equal(okBefore.error, null);
  assert.deepEqual(tupletSpans(okBefore.score.measures[0].notes).map(sp => [sp.first, sp.last]), [[0, 2], [3, 4]]);
});

test('random flags always come out valid and tidyCurves is idempotent (fixed seed)', () => {
  let state = 0x5eeda11;
  const rand = () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const pick = list => list[Math.floor(rand() * list.length)];
  const pitches = [p('C', 0, 4), p('C', 1, 4), p('D', -1, 4), p('D', 0, 4), p('E', 0, 4)];

  for (let trial = 0; trial < 200; trial++) {
    const numMeasures = 1 + Math.floor(rand() * 4);
    const bars = [];
    for (let m = 0; m < numMeasures; m++) {
      const count = Math.floor(rand() * 7);
      const notes = [];
      for (let i = 0; i < count; i++) {
        const kind = rand();
        const note = kind < 0.15 ? rest('q') : kind < 0.25 ? slash('q') : newNote({ p: pick(pitches), d: 'q' });
        note.tie = rand() < 0.35;
        note.slurStart = rand() < 0.35;
        note.slurEnd = rand() < 0.35;
        note.tuplet = rand() < 0.2 ? 3 : null;
        notes.push(note);
      }
      bars.push(notes);
    }
    const raw = mkScore(...bars);
    const clean = tidyCurves(raw);
    assertValidCurves(clean, `trial ${trial}`);
    assert.equal(tidyCurves(clean), clean, `trial ${trial} not idempotent`);
  }
});

test('importers (fromReader and fromMscx) always return valid curves', () => {
  const fromR = fromReader([{
    notation: 'staff', key: 'C', time: '4/4',
    measures: [{
      system: 1, warnings: [],
      notes: 'C4/q~( D4/q( E4/q) F4/q) G4/q~',
    }],
  }]);
  assertValidCurves(fromR, 'fromReader');
  assert.equal(fromR.measures[0].notes[0].tie, false);
  assert.equal(fromR.measures[0].notes[4].tie, false);
  assert.deepEqual(slurAt(fromR, 0, 0), { from: [0, 0], to: [0, 3] });

  const mscx = `<?xml version="1.0" encoding="UTF-8"?>
<museScore version="4.80"><Score><Staff id="1"><Measure><voice>
  <KeySig><concertKey>0</concertKey></KeySig><TimeSig><sigN>4</sigN><sigD>4</sigD></TimeSig>
  <Chord><eid>c0</eid><durationType>quarter</durationType><Note><eid>n0</eid><pitch>60</pitch><tpc>14</tpc></Note></Chord>
  <Chord><eid>c1</eid><durationType>quarter</durationType><Note><eid>n1</eid><pitch>62</pitch><tpc>16</tpc></Note></Chord>
  <Chord><eid>c2</eid><durationType>quarter</durationType><Note><eid>n2</eid><pitch>64</pitch><tpc>18</tpc></Note></Chord>
  <Chord><eid>c3</eid><durationType>quarter</durationType><Note><eid>n3</eid><pitch>65</pitch><tpc>13</tpc></Note></Chord>
</voice></Measure></Staff>
<SpannerMap>
  <Slur><startElement>c0</startElement><endElement>c2</endElement><track>0</track></Slur>
  <Slur><startElement>c1</startElement><endElement>c3</endElement><track>0</track></Slur>
  <Tie><startElement>n0</startElement><endElement>n1</endElement><track>0</track></Tie>
</SpannerMap></Score></museScore>`;
  const fromM = fromMscx(mscx);
  assertValidCurves(fromM, 'fromMscx');
  assert.equal(fromM.measures[0].notes[0].tie, false);
  assert.deepEqual(slurAt(fromM, 0, 0), { from: [0, 0], to: [0, 3] });
});
