// Random musical page challenge for the staff and jianpu readers.
// Usage: node tools/challenge.js staff|jianpu [--seed n] [--pages n] [--worst n] [--save dir] [--json file] [--against file] [--no-distractors] [--stacks]
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { KEYS, STEPS, keyAlter, midi } from '../src/core/pitch.js';
import { prepare } from '../src/reader/prepare.js';
import { readStaff } from '../src/reader/staff.js';
import { readJianpu } from '../src/reader/jianpu.js';
import { createRng, spoilPage, writePgm, drawStaffPage, drawJianpuPage } from './challenge-draw.js';

export const DEFAULT_PAGES = 16;
const BEATS = { w: 4, h: 2, q: 1, e: .5, s: .25, t: .125 };
const STAFF_KEYS = ['C', 'G', 'D', 'A', 'E', 'F', 'Bb', 'Eb', 'Ab'];
const JIANPU_KEYS = ['C', 'G', 'D', 'A', 'E', 'F', 'Bb', 'Eb', 'Ab', 'B'];
const TIMES = ['4/4', '3/4', '6/8'];
const CHORD_POOL = ['C', 'G', 'Am', 'F', 'Dm7', 'Em', 'G/B', 'Csus4', 'Bb', 'Eb', 'F#m', 'D7', 'G7', 'Cmaj7', 'Em7', 'C/E', 'F/A', 'Ab', 'Dm', 'Am7'];
const SECTION_LABELS = ['V1', 'V2', 'PC', 'C', 'B', 'A', 'O'];

const pick = (rng, list) => list[Math.floor(rng() * list.length)];
const range = (rng, a, b) => a + rng() * (b - a);
const fullBeatsOf = time => { const [n, d] = time.split('/').map(Number); return n * 4 / d; };
const noteBeats = n => BEATS[n.d] * [1, 1.5, 1.75][n.dots || 0] * (n.tuplet === 3 ? 2 / 3 : 1);

/** Parse a single reader token into structured fields. */
export function parseToken(raw) {
  const m = /^([^/]+)\/([whqest])(\.{0,2})(\*3)?([~()]*)$/.exec(raw);
  if (!m) return null;
  const [, pitch, d, dots, triplet, marks] = m;
  let acc = '', basePitch = pitch;
  const sm = /^([A-G])([#bn]?)(-?\d)$/.exec(pitch);
  if (sm) { acc = sm[2]; basePitch = sm[1] + sm[3]; }
  else {
    const jm = /^([#bn]?)([0-7])([',]*)$/.exec(pitch);
    if (jm) { acc = jm[1]; basePitch = jm[2] + jm[3]; }
  }
  return {
    raw, pitch, basePitch, acc, d, dots: dots.length, triplet: Boolean(triplet),
    beats: BEATS[d] * [1, 1.5, 1.75][dots.length] * (triplet ? 2 / 3 : 1),
    tie: marks.includes('~'), slurStart: marks.includes('('), slurEnd: marks.includes(')'),
  };
}

export const parseNotes = s => String(s ?? '').trim().split(/\s+/).filter(Boolean).map(parseToken).filter(Boolean);

/* ---------- musical rhythm & melody generator ---------- */

function buildRhythm(rng, beats, time, kind, { allowTriplet = true, allowWhole = true } = {}) {
  const events = [];
  let left = beats;
  let tripletId = 1;

  const pushTriplet = (items, bracket) => {
    const id = tripletId++;
    for (const it of items) events.push({ ...it, tuplet: 3, tripletGroup: id, tripletBracket: bracket });
  };

  if (time === '6/8') {
    while (left > 1e-6) {
      if (left >= 3 - 1e-6 && rng() < .14) {
        events.push({ d: 'h', dots: 1 });
        left -= 3;
      } else if (left >= 1.5 - 1e-6) {
        const pat = pick(rng, [
          [{ d: 'q', dots: 1 }],
          [{ d: 'q', dots: 0 }, { d: 'e', dots: 0 }],
          [{ d: 'e', dots: 0 }, { d: 'q', dots: 0 }],
          [{ d: 'e', dots: 0 }, { d: 'e', dots: 0 }, { d: 'e', dots: 0 }],
          [{ d: 'e', dots: 1 }, { d: 's', dots: 0 }, { d: 'e', dots: 0 }],
          [{ d: 'e', dots: 0 }, { d: 's', dots: 0 }, { d: 's', dots: 0 }, { d: 'e', dots: 0 }],
        ]);
        for (const it of pat) events.push({ ...it });
        left -= 1.5;
      } else if (left >= 1 - 1e-6) {
        events.push({ d: 'q', dots: 0 });
        left -= 1;
      } else {
        events.push({ d: 'e', dots: 0 });
        left -= .5;
      }
    }
    return events;
  }

  // 4/4 and 3/4
  if (allowWhole && Math.abs(left - 4) < 1e-6 && rng() < .12) {
    return [{ d: 'w', dots: 0 }];
  }
  if (allowWhole && Math.abs(left - 3) < 1e-6 && rng() < .14) {
    return [{ d: 'h', dots: 1 }];
  }

  let hasTriplet = false;
  while (left > 1e-6) {
    if (left >= 3 - 1e-6 && rng() < .14) {
      events.push({ d: 'h', dots: 1 });
      left -= 3;
    } else if (left >= 2 - 1e-6 && rng() < .34) {
      const r = rng();
      if (allowTriplet && !hasTriplet && r < .18) {
        hasTriplet = true;
        const withRest = rng() < .35;
        const items = [{ d: 'q', dots: 0 }, { d: 'q', dots: 0, rest: withRest }, { d: 'q', dots: 0 }];
        pushTriplet(items, true);
      } else if (r < .52) {
        events.push({ d: 'h', dots: 0 });
      } else if (r < .78) {
        events.push({ d: 'q', dots: 1 }, { d: 'e', dots: 0 });
      } else {
        events.push({ d: 'e', dots: 0 }, { d: 'q', dots: 0 }, { d: 'e', dots: 0 });
      }
      left -= 2;
    } else if (left >= 1 - 1e-6) {
      const r = rng();
      if (allowTriplet && !hasTriplet && r < .22) {
        hasTriplet = true;
        const withRest = rng() < .32;
        if (kind === 'staff' && !withRest && rng() < .25) {
          pushTriplet([{ d: 'q', dots: 0 }, { d: 'e', dots: 0 }], true);
        } else {
          const restPos = withRest ? pick(rng, [0, 1, 2]) : -1;
          const items = [0, 1, 2].map(i => ({ d: 'e', dots: 0, rest: i === restPos }));
          // with rest on staff: always bracketed; without rest: mix of bracketed and bare
          const bracket = kind === 'staff' ? (withRest || rng() < .5) : (rng() < .55);
          pushTriplet(items, bracket);
        }
      } else if (r < .48) {
        events.push({ d: 'q', dots: 0 });
      } else if (r < .72) {
        events.push({ d: 'e', dots: 0 }, { d: 'e', dots: 0 });
      } else if (r < .85) {
        events.push({ d: 'e', dots: 1 }, { d: 's', dots: 0 });
      } else if (r < .93) {
        events.push({ d: 'e', dots: 0 }, { d: 's', dots: 0 }, { d: 's', dots: 0 });
      } else {
        events.push({ d: 's', dots: 0 }, { d: 's', dots: 0 }, { d: 's', dots: 0 }, { d: 's', dots: 0 });
      }
      left -= 1;
    } else {
      events.push({ d: 'e', dots: 0 });
      left -= .5;
    }
  }
  return events;
}

/** Generate a musical random page for 'staff' or 'jianpu'. */
export function generatePage(kind, rngOrSeed, pageIndex = 0, { distractors = true } = {}) {
  const rng = typeof rngOrSeed === 'function' ? rngOrSeed : createRng(rngOrSeed);
  const key = pick(rng, kind === 'staff' ? STAFF_KEYS : JIANPU_KEYS);
  const time = pick(rng, TIMES);
  const full = fullBeatsOf(time);

  // Visual variation required by the brief: stroke weight, size (sp 9..18 px), spacing, two styles of 3
  const sp = +(range(rng, 9, 18)).toFixed(2);
  const dh = Math.round(sp * 2.4);
  const weight = +(range(rng, .88, 1.22)).toFixed(2);
  const spacing = +(range(rng, .88, 1.22)).toFixed(2);
  const threeStyle = rng() < .5 ? 'serif' : 'sans';
  const threeSlant = threeStyle === 'serif' ? +(range(rng, .14, .28)).toFixed(2) : +(range(rng, 0, .14)).toFixed(2);
  const lineLevel = kind === 'staff'
    ? Math.round(sp < 12 ? range(rng, 0, 40) : range(rng, 0, 80))
    : 0;
  const commonC = kind === 'staff' && time === '4/4' && rng() < .3;
  const fontIdx = Math.floor(rng() * 3);
  const digitFace = kind === 'jianpu' && rng() < .5 ? 'procedural' : 'template';
  const slant = kind === 'jianpu' && rng() < .35 ? +(range(rng, .02, .12)).toFixed(2) : 0;
  const keyRight = kind === 'jianpu' && rng() < .35;

  const numSystems = rng() < .55 ? 3 : 4;
  const perLine = sp > 15 ? 3 : (rng() < .5 ? 3 : 4);
  const totalMeasures = numSystems * perLine;
  const hasPickup = rng() < .45;
  const pickupBeats = !hasPickup ? 0 : time === '6/8' ? pick(rng, [.5, 1.5]) : pick(rng, [.5, 1]);

  // Repeat span (optional, on ~75% of pages; with 1st/2nd ending brackets when space allows)
  let repStart = -1, repEnd = -1, ending1 = -1, ending2 = -1;
  if (rng() < .75 && totalMeasures >= 6) {
    repStart = hasPickup ? 1 : (rng() < .5 ? 0 : perLine);
    const len = Math.min(totalMeasures - 2 - repStart, pick(rng, [2, 3, 4]));
    if (len >= 2) {
      repEnd = repStart + len - 1;
      if (distractors && repEnd + 1 < totalMeasures) {
        ending1 = repEnd;
        ending2 = repEnd + 1;
      }
    }
  }

  // Melody pitch walk
  const tonicIdx = STEPS.indexOf(key[0]);
  let staffStep = 30 + Math.floor(rng() * 7); // E4..D5
  let jianpuDeg = Math.floor(rng() * 7);      // 0..6 = 1..7, range -3..10 (5, .. 4')

  const flatNotes = [];
  const rawMeasures = [];

  for (let mi = 0; mi < totalMeasures; mi++) {
    const isPickup = hasPickup && mi === 0;
    const isLast = mi === totalMeasures - 1;
    const targetBeats = isPickup ? pickupBeats : (hasPickup && isLast ? full - pickupBeats : full);
    const rEvs = buildRhythm(rng, targetBeats, time, kind, {
      allowTriplet: !isPickup && !(hasPickup && isLast),
      allowWhole: !isPickup && !(hasPickup && isLast),
    });

    const notes = [];
    const triplets = [];
    const accMap = new Map(); // staff only: "F4" -> alter in force

    for (let i = 0; i < rEvs.length; i++) {
      const ev = rEvs[i];
      const canRest = !isPickup && !(isLast && i === rEvs.length - 1) && ev.tuplet !== 3 && !(ev.d === 'w' && kind === 'jianpu');
      const isRest = ev.rest || (canRest && rng() < .12);

      if (kind === 'staff') {
        if (isRest) {
          notes.push({ p: null, d: ev.d, dots: ev.dots, tuplet: ev.tuplet ?? null, tripletGroup: ev.tripletGroup ?? null, tripletBracket: ev.tripletBracket, printedAcc: '', tie: false, slurStart: false, slurEnd: false });
          continue;
        }
        // Stepwise musical motion in C4 (28) .. A5 (40)
        const jump = rng() < .75 ? pick(rng, [-2, -1, 0, 1, 2]) : pick(rng, [-4, -3, 3, 4]);
        staffStep = Math.max(28, Math.min(39, staffStep + jump));
        const step = STEPS[staffStep % 7], oct = Math.floor(staffStep / 7);
        const keyAl = keyAlter(key, step);
        const inForce = accMap.get(step + oct) ?? keyAl;
        let alter = inForce;
        let printedAcc = '';
        if (rng() < .14) {
          const choices = [-1, 0, 1].filter(a => a !== inForce);
          alter = pick(rng, choices);
          printedAcc = alter === 1 ? '#' : alter === -1 ? 'b' : 'n';
          accMap.set(step + oct, alter);
        }
        notes.push({
          p: { step, alter, oct }, d: ev.d, dots: ev.dots,
          tuplet: ev.tuplet ?? null, tripletGroup: ev.tripletGroup ?? null, tripletBracket: ev.tripletBracket,
          printedAcc, tie: false, slurStart: false, slurEnd: false,
        });
      } else {
        // Jianpu: long rests repeat as 0/q per beat instead of dashes
        if (isRest) {
          if (ev.d === 'h' || ev.d === 'w') {
            const count = ev.d === 'w' ? 4 : (ev.dots ? 3 : 2);
            for (let c = 0; c < count; c++) {
              notes.push({ digit: '0', up: 0, down: 0, acc: '', d: 'q', dots: 0, dashes: 0, tuplet: null, tie: false, slurStart: false, slurEnd: false });
            }
          } else {
            notes.push({ digit: '0', up: 0, down: 0, acc: '', d: ev.d, dots: ev.dots, dashes: 0, tuplet: ev.tuplet ?? null, tripletGroup: ev.tripletGroup ?? null, tripletBracket: ev.tripletBracket, tie: false, slurStart: false, slurEnd: false });
          }
          continue;
        }
        const jump = rng() < .75 ? pick(rng, [-2, -1, 0, 1, 2]) : pick(rng, [-4, -3, 3, 4]);
        jianpuDeg = Math.max(-3, Math.min(9, jianpuDeg + jump));
        const digit = String(((jianpuDeg % 7) + 7) % 7 + 1);
        const oct = Math.floor(jianpuDeg / 7);
        const up = oct > 0 ? oct : 0, down = oct < 0 ? -oct : 0;
        let acc = '';
        if (rng() < .11) acc = rng() < .55 ? '#' : 'b';
        const dashes = ev.d === 'w' ? 3 : ev.d === 'h' ? (ev.dots ? 2 : 1) : 0;
        const drawnDots = ev.d === 'h' ? 0 : ev.dots; // h. uses 2 dashes in jianpu, not a dot
        notes.push({
          digit, up, down, acc, d: ev.d, dots: drawnDots, dashes,
          tuplet: ev.tuplet ?? null, tripletGroup: ev.tripletGroup ?? null, tripletBracket: ev.tripletBracket,
          tie: false, slurStart: false, slurEnd: false,
        });
      }
    }

    // Collect triplet spans for drawing
    for (let i = 0; i < notes.length; i++) {
      if (notes[i].tuplet !== 3) continue;
      const g = notes[i].tripletGroup;
      let j = i;
      while (j + 1 < notes.length && notes[j + 1].tripletGroup === g) j++;
      triplets.push({ from: i, to: j, bracket: Boolean(notes[i].tripletBracket) });
      i = j;
    }

    const chords = [];
    if (distractors && !isPickup && rng() < .82) {
      chords.push({ ni: 0, text: pick(rng, CHORD_POOL) });
      if (notes.length >= 3 && rng() < .42) {
        chords.push({ ni: Math.floor(notes.length / 2), text: pick(rng, CHORD_POOL) });
      }
    }
    const sysIdx = Math.floor(mi / perLine);
    const isSysStart = mi % perLine === 0;
    const section = distractors && isSysStart && (sysIdx === 0 || sysIdx === 2 || rng() < .35)
      ? pick(rng, SECTION_LABELS) : null;

    const mObj = {
      index: mi, system: sysIdx + 1,
      start: mi === repStart ? 'repeat' : null,
      end: mi === repEnd ? 'repeat' : (isLast ? 'final' : null),
      ending: mi === ending1 ? 1 : mi === ending2 ? 2 : null,
      section, chords,
      notes, triplets, targetBeats,
    };
    rawMeasures.push(mObj);
    notes.forEach((n, ni) => flatNotes.push({ m: mObj, mi, ni, n }));
  }

  // Add ties (within measures and over barlines, never across repeats or on rests/triplet-mixed boundaries)
  for (let i = 0; i < flatNotes.length - 1; i++) {
    const A = flatNotes[i], B = flatNotes[i + 1];
    const acrossBar = A.mi !== B.mi;
    const acrossSys = A.m.system !== B.m.system;
    if (acrossBar && (A.m.end === 'repeat' || B.m.start === 'repeat')) continue;
    if (kind === 'staff' && (!A.n.p || !B.n.p)) continue;
    if (kind === 'jianpu' && (A.n.digit === '0' || B.n.digit === '0')) continue;
    if (A.n.tuplet === 3 || B.n.tuplet === 3) continue;
    if (A.n.d === 's' || B.n.d === 's') continue; // avoid tiny cramped tie arcs on 16ths
    // On jianpu, avoid tying a note with dashes to the next note in the same measure (it would just be written with dashes)
    if (kind === 'jianpu' && !acrossBar && A.n.dashes > 0) continue;
    // Don't tie from a measure where B already had an accidental printed earlier on that pitch in staff
    const prob = acrossBar ? (acrossSys ? .22 : .35) : .10;
    if (rng() >= prob) continue;

    if (kind === 'staff') {
      // Force B to have the exact same sounding pitch as A!
      B.n.p = { ...A.n.p };
      if (acrossBar) {
        // Tie carries the accidental over the barline: no printed accidental on B
        B.n.printedAcc = '';
        // If any LATER note in B's measure shares the same step+oct and relied on key sig without printed acc, keep it consistent
        const keyAl = keyAlter(key, B.n.p.step);
        for (let k = B.ni + 1; k < B.m.notes.length; k++) {
          const later = B.m.notes[k];
          if (!later.p || later.p.step !== B.n.p.step || later.p.oct !== B.n.p.oct) continue;
          if (later.printedAcc) break;
          if (B.n.p.alter !== keyAl) later.p.alter = B.n.p.alter;
        }
      } else {
        B.n.printedAcc = '';
      }
      A.n.tie = true;
    } else {
      B.n.digit = A.n.digit;
      B.n.up = A.n.up;
      B.n.down = A.n.down;
      B.n.acc = acrossBar ? '' : A.n.acc;
      A.n.tie = true;
    }
    i++; // don't chain too aggressively on every note
  }

  // Add slurs over 2-4 notes (within a system, no rests inside, no triplets, no overlaps, not all tied)
  const slurs = [];
  const usedInSlur = new Set();
  for (let i = 0; i < flatNotes.length - 1; i++) {
    if (usedInSlur.has(i) || rng() >= .15) continue;
    const len = pick(rng, [2, 2, 3, 4]);
    const end = i + len - 1;
    if (end >= flatNotes.length) continue;
    const span = flatNotes.slice(i, end + 1);
    if (span.some(x => x.m.system !== span[0].m.system)) continue;
    if (span.some((x, k) => usedInSlur.has(i + k))) continue;
    if (span.some(x => x.n.tuplet === 3)) continue;
    if (kind === 'staff' && span.some(x => !x.n.p)) continue;
    if (kind === 'jianpu' && span.some(x => x.n.digit === '0' || x.n.dashes > 0)) continue;
    // Don't cross repeat signs
    let badBar = false;
    for (let k = 0; k < span.length - 1; k++) {
      if (span[k].mi !== span[k + 1].mi && (span[k].m.end === 'repeat' || span[k + 1].m.start === 'repeat')) badBar = true;
    }
    if (badBar) continue;
    // Don't collide with ties inside or touching the slur endpoints
    if (span.some(x => x.n.tie) || (i > 0 && flatNotes[i - 1].n.tie)) continue;
    // Must contain at least two distinct pitches (otherwise it would be a tie!)
    const pitchKey = x => kind === 'staff' ? midi(x.n.p) : `${x.n.acc}${x.n.digit}${x.n.up}${x.n.down}`;
    if (new Set(span.map(pitchKey)).size < 2) continue;

    span[0].n.slurStart = true;
    span.at(-1).n.slurEnd = true;
    for (let k = i; k <= end; k++) usedInSlur.add(k);
    slurs.push({ from: [span[0].mi, span[0].ni], to: [span.at(-1).mi, span.at(-1).ni] });
    i = end;
  }

  // Format ground-truth token strings (matching reader output conventions)
  const formatNote = n => {
    const dur = n.d === 'h' && n.dashes === 2 ? 'h.' : `${n.d}${'.'.repeat(n.dots || 0)}`;
    const trip = n.tuplet === 3 ? '*3' : '';
    const mark = (n.tie ? '~' : '') + (n.slurStart ? '(' : '') + (n.slurEnd ? ')' : '');
    if (kind === 'staff') {
      const pitch = n.p ? `${n.p.step}${n.printedAcc}${n.p.oct}` : '0';
      return `${pitch}/${dur}${trip}${mark}`;
    }
    const pitch = n.digit === '0' ? '0' : `${n.acc}${n.digit}${"'".repeat(n.up || 0)}${','.repeat(n.down || 0)}`;
    return `${pitch}/${dur}${trip}${mark}`;
  };

  const measures = rawMeasures.map(m => {
    const tokens = m.notes.map(formatNote);
    const beats = m.notes.reduce((s, n) => s + (n.d === 'h' && n.dashes === 2 ? 3 : noteBeats(n)), 0);
    return { ...m, truth: tokens.join(' '), beats: Math.round(beats * 1e6) / 1e6 };
  });

  const systems = [];
  for (let s = 0; s < numSystems; s++) systems.push(measures.slice(s * perLine, (s + 1) * perLine));

  return {
    pageIndex, kind, key, time, full, hasPickup, pickupBeats, distractors,
    sp, dh, weight, spacing, lineLevel, threeStyle, threeSlant, commonC, fontIdx, digitFace, slant, keyRight,
    systems, measures, slurs,
  };
}

/** Notes stacked under about a third of the notes of a staff page: one to three, seconds and signs among them. */
export function addStacks(page, rng) {
  let before = null;
  for (const m of page.measures) {
    const inForce = new Map();
    m.notes.forEach((n, i) => {
      const sign = (p, acc) => { if (acc) inForce.set(p.step + p.oct, p.alter); };
      if (n.p) sign(n.p, n.printedAcc);
      if (before?.tie) { // held: the same notes, without signs
        if (before.lower) n.lower = before.lower.map(h => ({ p: h.p, printedAcc: '' }));
      } else if (n.p && rng() < .35) {
        let at = n.p.oct * 7 + STEPS.indexOf(n.p.step);
        const lower = [];
        for (let k = pick(rng, [1, 1, 1, 2, 2, 3]); k > 0; k--) {
          at -= pick(rng, [1, 2, 2, 3, 4, 5]);
          if (at < 26) break; // A3
          const step = STEPS[at % 7], oct = Math.floor(at / 7), now = inForce.get(step + oct) ?? keyAlter(page.key, step);
          const alter = rng() < .1 ? pick(rng, [-1, 0, 1].filter(a => a !== now)) : now;
          const h = { p: { step, oct, alter }, printedAcc: alter === now ? '' : alter === 1 ? '#' : alter === -1 ? 'b' : 'n' };
          sign(h.p, h.printedAcc);
          lower.push(h);
        }
        if (lower.length) n.lower = lower;
      }
      before = n;
    });
    if (m.notes.some(n => n.lower)) m.lower = m.notes.map(n => n.lower?.map(h => h.p.step + h.printedAcc + h.p.oct) ?? null);
  }
  return page;
}

export function generatePages(kind, { seed = Date.now() >>> 0, pages = DEFAULT_PAGES, distractors = true, stacks = false } = {}) {
  const rng = createRng(seed), own = createRng((seed ^ 0x51ac5) >>> 0); // the pages themselves stay what the seed makes them
  const list = [];
  for (let i = 0; i < pages; i++) {
    const page = generatePage(kind, rng, i, { distractors });
    list.push(stacks && kind === 'staff' ? addStacks(page, own) : page);
  }
  return { seed: seed >>> 0, pages: list };
}

/* ---------- alignment & scoring ---------- */

function alignTokens(a, b) {
  const n = a.length, m = b.length;
  const dp = Array.from({ length: n + 1 }, () => new Float64Array(m + 1));
  const sub = (x, y) => (x.pitch !== y.pitch ? 1 : 0) + (Math.abs(x.beats - y.beats) > 1e-6 ? .5 : 0) + (x.acc !== y.acc ? .25 : 0);
  for (let i = 0; i <= n; i++) for (let j = 0; j <= m; j++) {
    dp[i][j] = !i || !j ? i + j : Math.min(dp[i - 1][j - 1] + sub(a[i - 1], b[j - 1]), dp[i - 1][j] + 1, dp[i][j - 1] + 1);
  }
  const pairs = [];
  let i = n, j = m;
  while (i && j) {
    if (dp[i][j] === dp[i - 1][j - 1] + sub(a[i - 1], b[j - 1])) pairs.push([--i, --j]);
    else if (dp[i][j] === dp[i - 1][j] + 1) i--;
    else j--;
  }
  pairs.reverse();
  return { cost: dp[n][m], pairs };
}

function alignMeasureLists(wanted, got) {
  const n = wanted.length, m = got.length;
  const wToks = wanted.map(x => parseNotes(x.truth));
  const gToks = got.map(x => parseNotes(x.notes));
  const simCost = (i, j) => {
    const a = wToks[i], b = gToks[j];
    const maxLen = Math.max(1, a.length, b.length);
    return alignTokens(a, b).cost / maxLen;
  };
  const dp = Array.from({ length: n + 1 }, () => new Float64Array(m + 1));
  for (let i = 0; i <= n; i++) for (let j = 0; j <= m; j++) {
    dp[i][j] = !i || !j ? (i + j) * 1.15 : Math.min(dp[i - 1][j - 1] + simCost(i - 1, j - 1), dp[i - 1][j] + 1.15, dp[i][j - 1] + 1.15);
  }
  const out = [];
  let i = n, j = m;
  while (i || j) {
    if (i && j && Math.abs(dp[i][j] - (dp[i - 1][j - 1] + simCost(i - 1, j - 1))) < 1e-9) {
      out.push({ wi: --i, gi: --j, wToks: wToks[i], gToks: gToks[j] });
    } else if (i && Math.abs(dp[i][j] - (dp[i - 1][j] + 1.15)) < 1e-9) {
      out.push({ wi: --i, gi: -1, wToks: wToks[i], gToks: [] });
    } else {
      out.push({ wi: -1, gi: --j, wToks: [], gToks: gToks[j] });
    }
  }
  out.reverse();
  return out;
}

function sameToken(x, y) {
  return x.pitch === y.pitch
    && Math.abs(x.beats - y.beats) < 1e-6
    && x.triplet === y.triplet
    && x.tie === y.tie
    && x.slurStart === y.slurStart
    && x.slurEnd === y.slurEnd;
}

function extractSlurSpans(tokens) {
  const spans = [];
  let open = -1;
  tokens.forEach((t, i) => {
    if (t.slurStart) open = i;
    if (t.slurEnd && open >= 0) { spans.push([open, i]); open = -1; }
  });
  return spans;
}

function emptyStats() {
  return {
    pages: 0, keyOk: 0, timeOk: 0,
    notes: 0, pitch: 0, duration: 0, both: 0, extra: 0,
    ties: { found: 0, wanted: 0, falsePos: 0 },
    slurs: { found: 0, wanted: 0, falsePos: 0 },
    triplets: { found: 0, wanted: 0, falsePos: 0 },
    accidentals: { found: 0, wanted: 0, falsePos: 0 },
    lower: { found: 0, wanted: 0, falsePos: 0 },
    measures: 0, rightMeasures: 0, wrongMeasures: 0,
    warnRight: 0, silentWrong: 0,
  };
}

function mergeStats(dst, src) {
  for (const k of ['pages', 'keyOk', 'timeOk', 'notes', 'pitch', 'duration', 'both', 'extra', 'measures', 'rightMeasures', 'wrongMeasures', 'warnRight', 'silentWrong']) {
    dst[k] += src[k];
  }
  for (const k of ['ties', 'slurs', 'triplets', 'accidentals', 'lower']) {
    dst[k].found += src[k].found;
    dst[k].wanted += src[k].wanted;
    dst[k].falsePos += src[k].falsePos;
  }
}

function scoreReading(page, reading, mode) {
  const st = emptyStats();
  st.pages = 1;
  if (reading.key === page.key) st.keyOk = 1;
  if (reading.time === page.time) st.timeOk = 1;

  const aligned = alignMeasureLists(page.measures, reading.measures ?? []);
  const wFlat = [], gFlat = [], wToG = new Map();
  const measureReports = [];

  for (const entry of aligned) {
    const wBase = wFlat.length, gBase = gFlat.length;
    for (const t of entry.wToks) wFlat.push(t);
    for (const t of entry.gToks) gFlat.push(t);

    const { cost, pairs } = alignTokens(entry.wToks, entry.gToks);
    for (const [wi, gi] of pairs) wToG.set(wBase + wi, gBase + gi);

    const matchedW = new Set(pairs.map(([wi]) => wi));
    const matchedG = new Set(pairs.map(([, gi]) => gi));

    st.notes += entry.wToks.length;
    st.extra += entry.gToks.length - pairs.length;

    let tieFound = 0, tieFalse = 0, tripFound = 0, tripFalse = 0, accFound = 0, accFalse = 0;
    for (const [wi, gi] of pairs) {
      const x = entry.wToks[wi], y = entry.gToks[gi];
      const pOk = x.pitch === y.pitch, dOk = Math.abs(x.beats - y.beats) < 1e-6;
      if (pOk) st.pitch++;
      if (dOk) st.duration++;
      if (pOk && dOk) st.both++;
      if (x.tie && y.tie) tieFound++;
      else if (!x.tie && y.tie) tieFalse++;
      if (x.triplet && y.triplet) tripFound++;
      else if (!x.triplet && y.triplet) tripFalse++;
      if (x.acc && x.acc === y.acc) accFound++;
      else if (y.acc) accFalse++;
    }
    for (let gi = 0; gi < entry.gToks.length; gi++) {
      if (matchedG.has(gi)) continue;
      const y = entry.gToks[gi];
      if (y.tie) tieFalse++;
      if (y.triplet) tripFalse++;
      if (y.acc) accFalse++;
    }

    // notes stacked under the others, each by its written pitch
    const wLow = entry.wi >= 0 ? page.measures[entry.wi].lower ?? [] : [], gLow = entry.gi >= 0 ? reading.measures[entry.gi].lower ?? [] : [];
    const pairOf = new Map(pairs.map(([wi, gi]) => [gi, wi]));
    st.lower.wanted += wLow.reduce((s, l) => s + (l?.length ?? 0), 0);
    gLow.forEach((l, gi) => { for (const p of l ?? []) if (wLow[pairOf.get(gi)]?.includes(p)) st.lower.found++; else st.lower.falsePos++; });

    st.ties.wanted += entry.wToks.filter(x => x.tie).length;
    st.ties.found += tieFound;
    st.ties.falsePos += tieFalse;

    st.triplets.wanted += entry.wToks.filter(x => x.triplet).length;
    st.triplets.found += tripFound;
    st.triplets.falsePos += tripFalse;

    st.accidentals.wanted += entry.wToks.filter(x => x.acc).length;
    st.accidentals.found += accFound;
    st.accidentals.falsePos += accFalse;

    if (entry.wi >= 0) {
      st.measures++;
      const gM = entry.gi >= 0 ? reading.measures[entry.gi] : null;
      const warnings = gM?.warnings ?? [];
      const exact = entry.wToks.length === entry.gToks.length && entry.wToks.every((x, k) => sameToken(x, entry.gToks[k]));
      if (exact) {
        st.rightMeasures++;
        if (warnings.length) st.warnRight++;
      } else {
        st.wrongMeasures++;
        if (!warnings.length) st.silentWrong++;
        const markErr = pairs.reduce((s, [wi, gi]) => {
          const x = entry.wToks[wi], y = entry.gToks[gi];
          return s + (x.tie !== y.tie ? .5 : 0) + (x.slurStart !== y.slurStart ? .5 : 0) + (x.slurEnd !== y.slurEnd ? .5 : 0) + (x.triplet !== y.triplet ? .5 : 0);
        }, 0);
        const err = +(cost + markErr + (warnings.length ? 0 : .25)).toFixed(2);
        measureReports.push({
          mode, page: page.pageIndex + 1, measure: entry.wi + 1,
          key: page.key, time: page.time, sp: page.sp, err,
          wanted: page.measures[entry.wi].truth,
          got: gM ? gM.notes : '(missing)',
          warnings,
        });
      }
    }
  }

  // Slurs scored by whole span across the page
  const wSlurs = extractSlurSpans(wFlat);
  const gSlurs = extractSlurSpans(gFlat);
  const gSet = new Set(gSlurs.map(([a, b]) => `${a}:${b}`));
  let slurFound = 0;
  for (const [a, b] of wSlurs) {
    const ga = wToG.get(a), gb = wToG.get(b);
    if (ga !== undefined && gb !== undefined && gSet.has(`${ga}:${gb}`)) slurFound++;
  }
  st.slurs.wanted = wSlurs.length;
  st.slurs.found = slurFound;
  st.slurs.falsePos = Math.max(0, gSlurs.length - slurFound);

  return { stats: st, wrongList: measureReports };
}

export function evaluatePage(kind, page, { saveDir = null, spoilRng } = {}) {
  const read = kind === 'jianpu' ? readJianpu : readStaff;
  const plainImg = kind === 'jianpu' ? drawJianpuPage(page) : drawStaffPage(page);
  const spoiltImg = spoilPage(plainImg, spoilRng);
  if (saveDir) {
    const tag = `${kind}-p${String(page.pageIndex + 1).padStart(2, '0')}`;
    writePgm(join(saveDir, `${tag}-plain.pgm`), plainImg);
    writePgm(join(saveDir, `${tag}-spoilt.pgm`), spoiltImg);
  }
  const runOne = (img, mode) => {
    let reading;
    try { reading = read(prepare(img).image); }
    catch (e) { reading = { key: null, time: null, measures: [], warnings: [`ERROR: ${e.message}`] }; }
    return scoreReading(page, reading, mode);
  };
  return { plain: runOne(plainImg, 'plain'), spoilt: runOne(spoiltImg, 'spoilt') };
}

/** Run the full challenge for `kind` ('staff'|'jianpu') and return structured metrics + worst measures. */
export function runChallenge(kind, { seed = Date.now() >>> 0, pages = DEFAULT_PAGES, worst = 10, saveDir = null, distractors = true, stacks = false } = {}) {
  if (kind !== 'staff' && kind !== 'jianpu') throw new Error(`unknown kind: ${kind}`);
  if (saveDir) mkdirSync(saveDir, { recursive: true });
  const t0 = performance.now();
  const { seed: actualSeed, pages: specList } = generatePages(kind, { seed, pages, distractors, stacks });
  const spoilRng = createRng((actualSeed ^ 0x9e3779b9) >>> 0);

  const plain = emptyStats(), spoilt = emptyStats();
  const wrongs = [];
  for (const page of specList) {
    const res = evaluatePage(kind, page, { saveDir, spoilRng });
    mergeStats(plain, res.plain.stats);
    mergeStats(spoilt, res.spoilt.stats);
    wrongs.push(...res.plain.wrongList, ...res.spoilt.wrongList);
  }
  wrongs.sort((a, b) => b.err - a.err || (a.mode === 'plain' ? -1 : 1) - (b.mode === 'plain' ? -1 : 1) || a.page - b.page || a.measure - b.measure);
  return {
    kind, seed: actualSeed, pages: specList.length, distractors,
    plain, spoilt, worst: wrongs.slice(0, worst),
    elapsedMs: Math.round(performance.now() - t0),
  };
}

/** Totals summary object written by `--json` and read by `--against`. */
export function toSummary(res) {
  return {
    kind: res.kind,
    seed: res.seed,
    pages: res.pages,
    distractors: res.distractors ?? true,
    plain: res.plain,
    spoilt: res.spoilt,
  };
}

const pct = (a, b) => b ? `${a}/${b} (${(100 * a / b).toFixed(1)}%)` : '0/0';
const fwf = ({ found, wanted, falsePos }) => `${pct(found, wanted)}  false ${falsePos}`;
const intDelta = (v, bv) => `${v - bv >= 0 ? '+' : ''}${v - bv}`;
const ppDelta = (a, b, ba, bb) => {
  if (!b || !bb) return 'n/a';
  const d = 100 * a / b - 100 * ba / bb;
  return `${d >= 0 ? '+' : ''}${d.toFixed(1)} pp`;
};

function formatBlock(label, s, base = null) {
  const headDelta = base ? `  [key ${intDelta(s.keyOk, base.keyOk)}, time ${intDelta(s.timeOk, base.timeOk)}, extra ${intDelta(s.extra, base.extra)}]` : '';
  const rateDelta = (a, b, ba, bb) => base ? `  [${ppDelta(a, b, ba, bb)}]` : '';
  const markDelta = (cur, prev) => base ? `  [${ppDelta(cur.found, cur.wanted, prev.found, prev.wanted)}, false ${intDelta(cur.falsePos, prev.falsePos)}]` : '';
  const tailDelta = base
    ? `  [warn ${ppDelta(s.warnRight, s.rightMeasures, base.warnRight, base.rightMeasures)}, silent ${ppDelta(s.silentWrong, s.wrongMeasures, base.silentWrong, base.wrongMeasures)}, right ${ppDelta(s.rightMeasures, s.measures, base.rightMeasures, base.measures)}]`
    : '';
  return [
    `  ${label} (key ${s.keyOk}/${s.pages}, time ${s.timeOk}/${s.pages}, extra notes ${s.extra})${headDelta}`,
    `    pitch        ${pct(s.pitch, s.notes)}${rateDelta(s.pitch, s.notes, base?.pitch, base?.notes)}`,
    `    duration     ${pct(s.duration, s.notes)}${rateDelta(s.duration, s.notes, base?.duration, base?.notes)}`,
    `    both         ${pct(s.both, s.notes)}${rateDelta(s.both, s.notes, base?.both, base?.notes)}`,
    `    ties         ${fwf(s.ties)}${markDelta(s.ties, base?.ties)}`,
    `    slurs        ${fwf(s.slurs)}${markDelta(s.slurs, base?.slurs)}`,
    `    triplets     ${fwf(s.triplets)}${markDelta(s.triplets, base?.triplets)}`,
    `    accidentals  ${fwf(s.accidentals)}${markDelta(s.accidentals, base?.accidentals)}`,
    ...(s.lower?.wanted || s.lower?.falsePos ? [`    lower notes  ${fwf(s.lower)}${base?.lower ? markDelta(s.lower, base.lower) : ''}`] : []),
    `    right w/warn ${pct(s.warnRight, s.rightMeasures)}   wrong w/o warn ${pct(s.silentWrong, s.wrongMeasures)}   (measures right ${pct(s.rightMeasures, s.measures)})${tailDelta}`,
  ].join('\n');
}

export function formatReport(res, { against = null } = {}) {
  const lines = [
    `=== challenge ${res.kind} | seed ${res.seed} | pages ${res.pages} | ${(res.elapsedMs / 1000).toFixed(1)}s ===`,
    formatBlock('plain', res.plain, against?.plain ?? null),
    formatBlock('spoilt', res.spoilt, against?.spoilt ?? null),
  ];
  if (res.worst.length) {
    lines.push(`  worst ${res.worst.length} measures:`);
    res.worst.forEach((w, i) => {
      lines.push(`    #${i + 1} [${w.mode} p${w.page} m${w.measure}] key=${w.key} ${w.time} sp=${w.sp} err=${w.err}`);
      lines.push(`      wanted:   ${w.wanted}`);
      lines.push(`      got:      ${w.got}`);
      lines.push(`      warnings: ${w.warnings.length ? w.warnings.join('; ') : '(none)'}`);
    });
  }
  return lines.join('\n');
}

/* ---------- CLI ---------- */

export function parseArgs(argv) {
  const kind = argv[0];
  let seed = Date.now() >>> 0, pages = DEFAULT_PAGES, worst = 10, saveDir = null;
  let jsonFile = null, againstFile = null, distractors = true, stacks = false;
  for (let i = 1; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--seed') seed = Number(argv[++i]) >>> 0;
    else if (a === '--pages') pages = Math.max(1, Number(argv[++i]) | 0);
    else if (a === '--worst') worst = Math.max(0, Number(argv[++i]) | 0);
    else if (a === '--save') saveDir = argv[++i];
    else if (a === '--json') jsonFile = argv[++i];
    else if (a === '--against') againstFile = argv[++i];
    else if (a === '--no-distractors') distractors = false;
    else if (a === '--stacks') stacks = true;
    else throw new Error(`unknown option: ${a}`);
  }
  return { kind, seed, pages, worst, saveDir, jsonFile, againstFile, distractors, ...(stacks && { stacks }) };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const opts = parseArgs(process.argv.slice(2));
    if (opts.kind !== 'staff' && opts.kind !== 'jianpu') {
      console.error('usage: node tools/challenge.js staff|jianpu [--seed n] [--pages n] [--worst n] [--save dir] [--json file] [--against file] [--no-distractors] [--stacks]');
      process.exit(1);
    }
    const against = opts.againstFile ? JSON.parse(readFileSync(opts.againstFile, 'utf8')) : null;
    const res = runChallenge(opts.kind, opts);
    if (opts.jsonFile) writeFileSync(opts.jsonFile, JSON.stringify(toSummary(res), null, 2) + '\n');
    console.log(formatReport(res, { against }));
  } catch (e) {
    console.error(e.message);
    process.exit(1);
  }
}
