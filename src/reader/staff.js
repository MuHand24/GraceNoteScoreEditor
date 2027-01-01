// Pure-code reader for printed treble-staff lead sheets. Runs in the browser; no dependencies.
import { components, readSharper, clearlyBetter } from './image.js';
import { SP, MID, HEIGHT, findStaves, solidPage, joined, extractStrip, measureLines, removeLines } from './staff-lines.js';
import { findHeads, findBeams, beamsAt, dotsAt, accidental, blockRests, voiceRests, joinPieces, isSlash, restType, digit, verticals } from './staff-symbols.js';
import { traceCurves } from './staff-curves.js';
import { findTriplets } from './staff-tuplets.js';

const TOP = MID - 2 * SP, BOTTOM = MID + 2 * SP;
const SHARP_KEYS = ['C', 'G', 'D', 'A', 'E', 'B', 'F#', 'C#'], FLAT_KEYS = ['C', 'F', 'Bb', 'Eb', 'Ab', 'Db', 'Gb', 'Cb'];
const STEP_SEMI = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 }, ACC_VAL = { '#': 1, b: -1, n: 0 };
const BEATS = { w: 4, h: 2, q: 1, e: .5, s: .25, t: .125 };
const cx = b => (b.x0 + b.x1) / 2, cy = b => (b.y0 + b.y1) / 2;

const stepOf = y => Math.round((BOTTOM - y) / (SP / 2));
const pitchName = step => { const n = 4 * 7 + 2 + step; return 'CDEFGAB'[((n % 7) + 7) % 7] + Math.floor(n / 7); };
const sigAlter = (key, step) => {
  const s = SHARP_KEYS.indexOf(key);
  if (s > 0) return 'FCGDAEB'.slice(0, s).includes(step) ? 1 : 0;
  const f = FLAT_KEYS.indexOf(key);
  if (f > 0) return 'BEADGCF'.slice(0, f).includes(step) ? -1 : 0;
  return 0;
};

const valid = (top, bottom) => (bottom === 4 || bottom === 2) && top >= 2 && top <= 6 && top !== 5 || bottom === 8 && (top === 6 || top === 3);

/** Time signature starting in the given components, or null. */
function readTime(clean, w, blobs, x0, x1, allowC) {
  const inside = blobs.filter(b => b.x0 >= x0 && b.x0 < x1 && b.y0 > TOP - SP * .5 && b.y1 < BOTTOM + SP * .5 && b.x1 - b.x0 > SP * .6 && b.x1 - b.x0 < SP * 2.3).sort((a, b) => a.x0 - b.x0);
  for (const b of inside) {
    const bw = b.x1 - b.x0, bh = b.y1 - b.y0;
    if (bh > SP * 3.4 && Math.abs(b.y0 - TOP) < SP * .4 && Math.abs(b.y1 - BOTTOM) < SP * .4) {
      const top = digit(clean, w, { x0: b.x0, x1: b.x1, y0: b.y0, y1: MID }), bottom = digit(clean, w, { x0: b.x0, x1: b.x1, y0: MID, y1: b.y1 });
      if (valid(top, bottom)) return { time: `${top}/${bottom}`, x0: b.x0, x1: b.x1 };
    }
    if (bh > SP * 1.5 && bh < SP * 2.4 && Math.abs(b.y1 - MID) < SP * .4) {
      const low = inside.find(o => Math.abs(o.y0 - MID) < SP * .4 && Math.abs(cx(o) - cx(b)) < SP * .6 && o.y1 - o.y0 > SP * 1.5);
      const top = low && digit(clean, w, b), bottom = low && digit(clean, w, low);
      if (low && valid(top, bottom)) return { time: `${top}/${bottom}`, x0: b.x0, x1: Math.max(b.x1, low.x1) };
    }
    if (allowC && bh > SP * 1.55 && bh < SP * 2.65 && Math.abs(cy(b) - MID) < SP * .4 && !accidental(clean, w, b)) {
      // "C": a solid left side in the middle, nothing on its right side in the middle (stay inside b so a close barline cannot interfere)
      const ink = (xa, xb) => {
        const xStart = Math.round(b.x0 + xa * bw), xEnd = Math.round(b.x0 + xb * bw);
        if (xEnd <= xStart) return 0;
        let n = 0;
        for (let y = MID - 1; y <= MID + 1; y++) for (let x = xStart; x < xEnd; x++) n += clean[y * w + x];
        return n / (3 * (xEnd - xStart));
      };
      // a flat also has a solid left side, but that side is one straight stroke
      const straight = verticals(clean, w, SP * 2.15).some(v => v.x >= b.x0 && v.x < b.x1);
      if (!straight && ink(0, .45) > .35 && ink(.65, 1) < .15 && b.area > bw * bh * .2) return { time: '4/4', x0: b.x0, x1: b.x1 };
    }
  }
  return null;
}

/** Accidentals in a key signature; touching sharps are counted by their vertical strokes. */
function keyAccidentals(clean, w, blobs, from, limit) {
  const list = []; let end = from;
  // line removal can split a flat's bowl from its stem: rejoin pieces that overlap sideways
  const pieces = [];
  for (const b of blobs.filter(b => b.x0 >= from - 2 && b.x0 < limit + SP && b.y1 - b.y0 > SP * .5 && b.y1 > TOP - SP && b.y0 < BOTTOM).sort((a, b) => a.x0 - b.x0)) {
    const l = pieces[pieces.length - 1];
    if (l && b.x0 < l.x1 && Math.max(l.x1, b.x1) - l.x0 < SP * 1.35 && Math.max(l.y1, b.y1) - Math.min(l.y0, b.y0) < SP * 3.4 && b.y0 < l.y1 + 4 && l.y0 < b.y1 + 4) {
      pieces[pieces.length - 1] = { x0: l.x0, x1: Math.max(l.x1, b.x1), y0: Math.min(l.y0, b.y0), y1: Math.max(l.y1, b.y1), area: l.area + b.area };
    } else pieces.push(b);
  }
  for (const b of pieces.filter(b => b.x0 < limit && b.y1 - b.y0 > SP * 1.4)) {
    if (b.x0 - end > (list.length ? SP * 1.1 : SP * 2.2)) break;
    const one = accidental(clean, w, b);
    if (one) list.push({ ...one, x0: b.x0, x1: b.x1 });
    else if (b.x1 - b.x0 > SP * 1.2 && b.x1 - b.x0 < SP * 8 && b.y1 - b.y0 < SP * 5.5) {
      const strokes = verticals(clean, w, SP * 1.5).filter(s => s.x > b.x0 && s.x < b.x1).length;
      if (strokes < 3 || b.x1 - b.x0 > strokes * .65 * SP + SP * .4) break;
      for (let i = 0; i < Math.round(strokes / 2); i++) list.push({ type: '#', x0: b.x0, x1: b.x1 });
    } else break;
    end = b.x1;
  }
  return { list, end };
}

const keyName = list => {
  const sharps = list.filter(a => a.type === '#').length, flats = list.filter(a => a.type === 'b').length;
  return sharps > flats ? SHARP_KEYS[Math.min(7, sharps)] : FLAT_KEYS[Math.min(7, flats)];
};

/** Barlines: strokes spanning exactly the staff, with no note head on them. */
function findBars(ink, w, from, heads) {
  const cols = [];
  for (let x = Math.max(1, from | 0); x < w - 1; x++) {
    let miss = 0;
    for (let y = TOP + 2; y < BOTTOM - 1 && miss < 4; y++) if (!ink[y * w + x]) miss++;
    if (miss >= 4) continue;
    let a = MID, b = MID;
    while (a > 0 && (ink[(a - 1) * w + x] || ink[(a - 2) * w + x])) a--;
    while (b < HEIGHT - 2 && (ink[(b + 1) * w + x] || ink[(b + 2) * w + x])) b++;
    if (a < TOP - SP * .7 || b > BOTTOM + SP * .7) continue;
    cols.push(x);
  }
  const bars = [];
  for (const x of cols) { const l = bars[bars.length - 1]; if (l && x - l.xb <= 2) l.xb = x; else bars.push({ xa: x, xb: x }); }
  return bars.filter(bar => bar.xb - bar.xa < SP * 1.1 && !heads.some(h => h.stem && h.stem.xb >= bar.xa - 1 && h.stem.xa <= bar.xb + 1));
}

/** Follow a thin curve from column xa to xb inside a vertical band. */
function curve(clean, w, xa, xb, lo, hi, ya, yb, onLine) {
  xa = Math.round(Math.max(1, xa)); xb = Math.round(Math.min(w - 1, xb));
  lo = Math.max(1, Math.round(lo)); hi = Math.min(HEIGHT - 2, Math.round(hi));
  if (xb - xa < SP * .6) return false;
  const maxThick = SP * .47, maxGap = SP * .45;
  let live = new Map(); // row -> columns bridged without ink
  let covered = 0, offLine = 0;
  const thin = x => {
    const rows = [];
    for (let y = lo; y <= hi; y++) {
      if (!clean[y * w + x]) continue;
      let a = y, b = y;
      while (a > 0 && clean[(a - 1) * w + x]) a--;
      while (b < HEIGHT - 1 && clean[(b + 1) * w + x]) b++;
      if (b - a + 1 <= maxThick) rows.push(y);
      y = b;
    }
    return rows;
  };
  for (let x = xa; x <= xb; x++) {
    const rows = thin(x), next = new Map();
    for (const y of rows) {
      let ok = x - xa < SP * .8 && (ya === null || Math.abs(y - ya) < SP * 1.5);
      if (!ok) for (const [py, gap] of live) if (Math.abs(py - y) <= 2 + gap * .6) { ok = true; break; }
      if (ok) next.set(y, 0);
    }
    if (next.size) { covered++; if ([...next.keys()].some(y => !onLine[y])) offLine++; }
    for (const [py, gap] of live) if (gap < maxGap && ![...next.keys()].some(y => Math.abs(y - py) <= 2)) next.set(py, gap + 1);
    live = next;
    if (x - xa >= SP * .8 && !live.size) return false;
  }
  // something that stays on a staff line all the way is what is left of the line, not a curve
  return offLine > covered * .3 && covered > (xb - xa) * .7 && [...live].some(([y, gap]) => gap < maxGap && (yb === null || Math.abs(y - yb) < SP * 1.5));
}

/**
 * Look for an arc from note a to note b by trying parabolas. Columns where the arc runs along a staff line say
 * nothing either way, so curves lying on or crossing the lines are still found.
 */
function arcFit(st, a, b, left = .65, right = .65, skipSide = 0) {
  const { w, lines } = st, ink = st.curveInk ?? st.ink;
  const xa = Math.round(a.x + SP * (left + (a.dur === 'w' ? .35 : 0))), xb = Math.round(b.x - SP * (right + (b.dur === 'w' ? .35 : 0))), len = xb - xa;
  if (len < SP * .6) return false;
  const onLine = st.onLine;
  const at = (x, y) => y >= 0 && y < HEIGHT && ink[y * w + x];
  for (const side of [1, -1]) {
    if (side === skipSide) continue;
    for (let da = .3; da <= 1.3; da += .1) for (let db = .3; db <= 1.3; db += .1) {
      const ya = a.y + side * da * SP, yb = b.y + side * db * SP;
      for (let depth = .3; depth <= 1.4; depth += .1) {
        let seen = 0, hit = 0, miss = 0;
        const allowed = len * .1 + 1;
        for (let x = xa; x <= xb && miss <= allowed; x++) {
          const u = (x - xa) / len, y = Math.round(ya + (yb - ya) * u + side * depth * SP * 4 * u * (1 - u));
          if (onLine[y]) continue;
          seen++;
          // ink on the arc, clear paper a little to both sides of it (unless a staff line runs there)
          const thin = [-7, 7].every(d => onLine[y + d] || !at(x, y + d));
          if (thin && (at(x, y) || at(x, y - 1) || at(x, y + 1))) hit++; else miss++;
        }
        if (seen >= len * .35 && seen >= SP * .4 && miss <= allowed && hit >= seen * .9) return { side, ya, yb, depth: depth * SP };
      }
    }
  }
  return false;
}

function tied(st, a, b) {
  const lo = Math.min(a.y, b.y), hi = Math.max(a.y, b.y);
  const xa = a.x + SP * (a.dur === 'w' ? .95 : .55), xb = b.x - SP * (b.dur === 'w' ? .95 : .55);
  return curve(st.arcs, st.w, xa, xb, lo + SP * .15, hi + SP * 2.3, a.y + SP * .6, b.y + SP * .6, st.onLine) ||
    curve(st.arcs, st.w, xa, xb, lo - SP * 2.3, hi - SP * .15, a.y - SP * .6, b.y - SP * .6, st.onLine);
}
const leaves = (st, a) => st.end - a.x > SP * 1.6 && [[SP * .15, SP * 2.3, .6], [-SP * 2.3, -SP * .15, -.6]].some(([p, q, o]) =>
  curve(st.arcs, st.w, a.x + SP * .6, Math.min(st.end - SP * .3, a.x + SP * 6), a.y + p, a.y + q, a.y + o * SP, null, st.onLine));
const arrives = (st, b) => [[SP * .15, SP * 2, .6], [-SP * 2, -SP * .15, -.6]].some(([p, q, o]) =>
  curve(st.arcs, st.w, b.x - SP * 1.9, b.x - SP * .55, b.y + p, b.y + q, null, b.y + o * SP, st.onLine));

/** Thin curved strokes in the strip, at least minWidth wide: components with `up`, whether their middle is the higher part. */
function curvedStrokes(st, minWidth, minBulge = SP * .2) {
  return components({ width: st.w, height: HEIGHT, data: st.arcs }).filter(b => {
    const bw = b.x1 - b.x0, bh = b.y1 - b.y0;
    if (b.x0 < st.from || bw < minWidth || bh < SP * .3 || bh > SP * 1.8 || b.area > bw * SP * .4 || b.y0 < TOP - SP * 2 || b.y1 > BOTTOM + SP * 3) return false;
    // curved: the middle lies clearly above or below both ends
    const mean = (xa, xb) => { let n = 0, sum = 0; for (const p of b.pixels) { const x = p % st.w; if (x >= xa && x < xb) { sum += (p - x) / st.w; n++; } } return n ? sum / n : null; };
    const l = mean(b.x0, b.x0 + bw * .2), m = mean(b.x0 + bw * .4, b.x0 + bw * .6), r = mean(b.x1 - bw * .2, b.x1);
    b.up = m < l;
    return l !== null && m !== null && r !== null && (m - l) * (m - r) > 0 && Math.abs(m - (l + r) / 2) >= minBulge;
  });
}

/**
 * The tie of two close notes of one pitch can be a short cap between them that reaches neither head: a
 * small curve over them bulging up, or under them bulging down.
 */
function shortTie(st, a, b) {
  if (b.x - a.x > SP * 5 || Math.abs(a.y - b.y) > SP * .2) return false;
  st.strokes ??= curvedStrokes(st, SP * .7, SP * .1);
  return st.strokes.some(c => c.x0 > a.x + SP * .4 && c.x1 < b.x + SP * .4 && (c.up ? c.y1 < a.y && a.y - c.y1 < SP : c.y0 > a.y && c.y0 - a.y < SP));
}

/** Thin curved strokes that no tie or slur accounts for: also those that could not be placed. */
function looseArcs(st) {
  return [...curvedStrokes(st, SP * 1.5), ...st.unplaced].filter(b => {
    const covered = Math.max(0, ...st.explained.map(([xa, xb]) => Math.min(xb, b.x1) - Math.max(xa, b.x0)));
    return covered < (b.x1 - b.x0) * .5;
  });
}

/**
 * Do the events a..b all sound the same pitch? Printed signs count (F, F#, F natural are three pitches);
 * a note without one keeps the sign in force in its measure, or held over the barline, or the key's.
 */
function onePitch(flat, a, b) {
  const step = i => stepOf(flat[i].e.y);
  const alter = i => {
    for (let k = i; k >= 0 && flat[k].m === flat[i].m; k--) {
      if (flat[k].e.kind === 'note' && flat[k].e.acc && step(k) === step(i)) return ACC_VAL[flat[k].e.acc];
    }
    return sigAlter(flat[i].m.keyInForce, pitchName(step(i))[0]);
  };
  for (let i = a; i <= b; i++) {
    if (flat[i].e.kind !== 'note' || step(i) !== step(a)) return false;
    const held = !flat[i].e.acc && flat[i].m !== flat[a].m;
    if (!held && alter(i) !== alter(a)) return false;
  }
  return true;
}

/**
 * Take a curve that has been read out of the pictures the pairs of notes are searched in, or the part of it
 * that passes two neighbours of one pitch would tie them as well. A separate tie is another stroke and stays.
 */
function eraseStroke(st, c) {
  const { w } = st;
  st.curveInk ??= Uint8Array.from(st.ink);
  for (let x = c.x0; x <= c.x1; x++) {
    // steep parts are taller
    const y = c.at(x), reach = SP * .17 + Math.min(SP * .2, Math.abs(c.at(x + 1) - y) * 3);
    for (let v = Math.max(0, Math.round(y - reach)); v <= Math.min(HEIGHT - 1, y + reach); v++) { st.arcs[v * w + x] = 0; st.curveInk[v * w + x] = 0; }
  }
}

/**
 * A curve over several notes, or one too deep to be found between two: its two ends name the first and the
 * last note. Taken only where both ends are at a note and it crosses no slur already read.
 * flat: every event of the page, in order; line: the number of this staff; fewest: how many notes on from
 * the first the last must be. The events under a slur are marked (e.slurred) for the pairs looked at later.
 */
function longSlurs(st, flat, line, fewest) {
  // widest first: what a long curve covers is not read again from its parts
  for (const c of traceCurves(st)) {
    if (st.explained.some(([xa, xb]) => Math.min(xb, c.x1) - Math.max(xa, c.x0) > (c.x1 - c.x0) * .5)) continue;
    // the note at one end (dir -1 or 1): level with it, on the side the curve bulges away from, not far from its
    // head or from the tip of its stem (anything further off is lettering)
    const noteAt = (x, y, dir) => {
      let best = -1, off = SP * 1.6;
      flat.forEach(({ e }, i) => {
        if (e.line !== line || e.kind !== 'note' || Math.abs(e.x - x) >= SP * 1.6) return;
        // a curve stops short of its last note sooner than it goes on past it
        const past = (x - e.x) * dir, far = past > 0 ? past * 1.3 : -past * .8;
        const gap = c.up ? e.y - y : y - e.y;
        // how far outside the tip; at a beam or flag clearly so, or it is the edge of the beam
        const tip = e.stem && e.dir === (c.up ? 'up' : 'down') ? (c.up ? e.stem.y0 - y : y - e.stem.y1) : Infinity;
        const atTip = tip < SP * 1.2 && tip > SP * (e.dur === 'q' || e.dur === 'h' ? -.3 : .25);
        if (far < off && (gap > -SP * .2 && gap < SP * 3.2 || atTip)) { best = i; off = far; }
      });
      return best;
    };
    let a = noteAt(c.tip0, c.at(c.x0), -1), b = noteAt(c.tip1, c.at(c.x1), 1);
    if (a < 0 && c.near0 > c.x0 && (a = noteAt(c.near0, c.at(c.near0), -1)) >= 0) c.x0 = c.near0;
    if (b < 0 && c.near1 < c.x1 && (b = noteAt(c.near1, c.at(c.near1), 1)) >= 0) c.x1 = c.near1;
    if (a < 0 !== b < 0) {
      // one end at no note: where the curve goes on past the next note it is reported, and no part of it read
      // (one that stops before that may be half of a tie over the line break)
      const past = st.events.some(e => a < 0 ? e.x > c.x0 + SP * .3 && e.x < flat[b].e.x - SP : e.x > flat[a].e.x + SP && e.x < c.x1 - SP * .3);
      if (past) { st.unplaced.push(c); eraseStroke(st, c); }
      continue;
    }
    if (a < 0 || b <= a) continue;
    // whatever joins two notes and is in no tie or slur in the end is reported
    st.unplaced.push(c);
    // a curve over one pitch only is a tie or a chain of them, which the pairs settle
    if (b - a < fewest || onePitch(flat, a, b)) continue;
    let from = -1, crosses = false;
    for (let i = 0; i <= b; i++) {
      const { e } = flat[i];
      if (e.open) from = i;
      if ((e.close || e.open) && i >= a) crosses = true;
      if (e.close) from = -1;
    }
    if (crosses || from >= 0) continue;
    flat[a].e.open = true;
    flat[b].e.close = true;
    for (let i = a; i <= b; i++) flat[i].e.slurred = flat[a].e;
    st.explained.push([c.x0, c.x1]);
    eraseStroke(st, c);
  }
}

/** Is there a first/second ending bracket starting above strip column u? (Searched on the page: it can sit high up.) */
function bracketAt(img, st, u, tupletBrackets = []) {
  const { width: W, data } = img, sp = st.staff.sp;
  const at = st.strip.toPage(u, TOP), x = Math.round(at.x), top = Math.round(at.y);
  const dark = (px, py) => px >= 0 && px < W && py >= 0 && data[py * W + px] < 170;
  const skip = tupletBrackets.filter(b => b.above).map(b => {
    const p0 = st.strip.toPage(b.xL, b.yMin), p1 = st.strip.toPage(b.xR, b.yMax);
    return { x0: p0.x - sp, x1: p1.x + sp, y0: p0.y - sp * .6, y1: p1.y + sp * .6 };
  });
  for (let y = Math.max(0, Math.round(top - sp * 11)); y < top - sp; y++) {
    let run = 0;
    for (let px = Math.max(0, Math.round(x - sp * 1.5)); px < x + sp * 9; px++) {
      if (dark(px, y) || dark(px, y + 1)) run++; else run = 0;
      if (run < sp * 6) continue;
      const start = px - run + 1;
      if (Math.abs(start - x) > sp * 1.5) break;
      if (skip.some(b => start >= b.x0 && start <= b.x1 && y >= b.y0 && y <= b.y1)) break;
      // a bracket has a hook going down at its start and open space below the line (unlike a box or chord diagram)
      let tick = 0, below = 0;
      for (let t = y; t < y + sp * 1.6; t++) if (dark(start, t) || dark(start + 1, t) || dark(start + 2, t)) tick++;
      for (let i = start; i <= px; i++) if (dark(i, Math.round(y + sp * .5))) below++;
      if (tick > sp && below < run * .25) return true;
      break;
    }
  }
  return false;
}

/** Erase a triplet's bracket, arc and "3" from st.arcs so they are never taken for a tie, slur or loose arc. */
function eraseTripletMarks(st, t) {
  const { arcs, w } = st;
  const clear = (x, y) => { if (x >= 0 && x < w && y >= 0 && y < HEIGHT) arcs[y * w + x] = 0; };
  if (t.blob?.pixels) for (let i = 0; i < t.blob.pixels.length; i++) arcs[t.blob.pixels[i]] = 0;
  if (t.bracket) {
    const br = t.bracket;
    const slope = (br.yR - br.yL) / Math.max(1, br.xR - br.xL);
    const eraseLine = (xa, xb) => {
      for (let x = Math.max(0, Math.round(xa)); x <= Math.min(w - 1, Math.round(xb)); x++) {
        const y = Math.round(br.yL + slope * (x - br.xL));
        for (let dy = -5; dy <= 5; dy++) clear(x, y + dy);
      }
    };
    eraseLine(br.xL - 3, t.blob.x0 + 2);
    eraseLine(t.blob.x1 - 2, br.xR + 3);
    for (const h of [br.hookL, br.hookR]) {
      const ya = Math.min(h.y, h.tipY) - 2, yb = Math.max(h.y, h.tipY) + 2;
      for (let y = Math.round(ya); y <= Math.round(yb); y++) for (let dx = -4; dx <= 4; dx++) clear(Math.round(h.x) + dx, y);
    }
  }
  if (t.arc) {
    for (const part of t.arc.parts) {
      for (let i = 0; i < part.pixels.length; i++) {
        const p = part.pixels[i], px = (p % part.cw) + part.ox, py = ((p - (p % part.cw)) / part.cw) + part.oy;
        for (let dy = -1; dy <= 1; dy++) clear(px, py + dy);
      }
    }
  }
}

/** Erase the thin borders of rehearsal boxes near the clef, which would otherwise merge with a high sharp. */
function dropRules(clean, w, limit) {
  for (let y = 4; y < TOP - SP * .4; y++) {
    let start = 0;
    for (let x = 0; x <= Math.min(w, limit); x++) {
      if (x < Math.min(w, limit) && clean[y * w + x]) continue;
      if (x - start > SP * 2) for (let u = start; u < x; u++) {
        let a = y, b = y;
        while (a > 0 && clean[(a - 1) * w + u]) a--;
        while (clean[(b + 1) * w + u]) b++;
        if (b - a < 6) for (let v = a; v <= b; v++) clean[v * w + u] = 0;
      }
      start = x + 1;
    }
  }
}

/** The head kept of two heads of a chord: the top one, with the value the chord is printed with. */
export function chordTop(a, b) {
  const kept = b.y < a.y ? b : a;
  // the value is told at the end of the stem, not by a head met along it
  const ending = [a, b].find(o => o.dir);
  // (the end's direction is kept too, for a third head). A dot on the kept head alone counts where the stem
  // carries no flag or beam: beside a flagged one, what looks like a dot there is the tip of the flag
  const plain = ending && (ending.dur === 'q' || ending.dur === 'h');
  if (ending && !kept.dir) Object.assign(kept, { dur: ending.dur, dir: ending.dir, dots: Math.max(plain ? kept.dots : 0, ending.dots) });
  return kept;
}

const LOWER_DOUBT = 'a lower note here is uncertain, check it';

/** Do two heads belong to one place in the music: on one stem, one above the other, or a second side by side? */
function together(a, b) {
  if (a.kind !== 'note' || b.kind !== 'note') return false;
  const dx = Math.abs(a.x - b.x), second = Math.abs(Math.abs(a.y - b.y) - SP / 2) < SP * .2;
  if (a.stem && a.stem === b.stem || dx < SP * .7) return true;
  if (!second || a.dur !== b.dur || a.dots !== b.dots) return false;
  return a.dur === 'w' ? dx < SP * 1.7 : !!a.dir && !!b.dir && a.dir !== b.dir && dx < SP * 1.2;
}

/**
 * The heads of one place as one note: the top one, with the others that share its value as `lower` (high to low).
 * A head on another stem with another value is a second voice. `warn(text)` takes what is to be warned about.
 */
export function stackOf(heads, warn) {
  const kept = heads.reduce(chordTop);
  if (heads.length < 2) return kept;
  const value = list => { const o = list.find(o => o.dir) ?? list[0]; return o.dur + Math.max(...list.map(h => h.dots)); };
  const stems = [...new Set(heads.map(h => h.stem ?? null))].map(stem => heads.filter(h => (h.stem ?? null) === stem));
  const own = stems.find(list => list.includes(kept)), lower = [];
  for (const list of stems) {
    if (list !== own) {
      // (one stem traced as two strokes is still one)
      const p = list[0].stem, q = own[0].stem;
      if (p && q && Math.abs(p.x - q.x) < SP * .25 && p.y0 < q.y1 && q.y0 < p.y1) { lower.push(...list); continue; }
      if (value(list) !== value(own)) { warn('second voice ignored'); continue; }
      const dir = l => l.find(h => h.dir)?.dir;
      if (!dir(list) || !dir(own) || dir(list) === dir(own)) { warn(LOWER_DOUBT); continue; }
    }
    lower.push(...list.filter(h => h !== kept));
  }
  const steps = new Set([stepOf(kept.y)]);
  kept.lower = lower.sort((a, b) => a.y - b.y).filter(h => {
    const step = (BOTTOM - h.y) / (SP / 2);
    if (steps.has(Math.round(step))) return false;
    if (Math.abs(step - Math.round(step)) > .38) { warn(LOWER_DOUBT); return false; }
    return steps.add(Math.round(step));
  });
  return kept;
}

/** Signs before a stack stand in several columns: each goes to the head at its own height. */
function stackSigns(clean, w, blobs, heads, used, small, inBar) {
  for (const h of heads) {
    const stack = heads.filter(o => o === h || h.stem && o.stem === h.stem || h.whole && o.whole && Math.abs(o.x - h.x) < SP * 1.7);
    if (stack.length < 2) continue;
    h.left = Math.min(...stack.map(o => o.x));
    h.stack = stack;
    if (stack[0] !== h) continue;
    let edge = h.left - SP * .45;
    const near = blobs.filter(b => b.x1 <= edge && b.x1 > edge - SP * 4 && stack.some(o => Math.abs(cy(b) - o.y) < SP * 1.1));
    for (const b of near.sort((p, q) => q.x1 - p.x1)) {
      if (used.has(b) || inBar(cx(b)) || b.x1 < edge - SP * 1.65) continue;
      const a = accidental(clean, w, b) || (small && accidental(clean, w, b, .7));
      if (!a) continue;
      const to = stack.filter(o => !o.acc && Math.abs(a.y - o.y) < SP * .45).sort((p, q) => Math.abs(a.y - p.y) - Math.abs(a.y - q.y))[0];
      if (to) { to.acc = a.type; used.add(b); edge = Math.min(edge, b.x0); }
    }
  }
}

/** Read every symbol on one staff. */
/** `hinted`: the time signature is known from elsewhere, so a page that prints none is to be expected. */
function readStaffLine(img, staff, first, hinted) {
  const strip = extractStrip(img, staff), { w, ink } = strip;
  const lines = measureLines(strip), clean = removeLines(strip, lines);
  dropRules(clean, w, strip.start + SP * 14);
  const blobs = components({ width: w, height: HEIGHT, data: clean }).filter(b => b.area > 6);

  const clef = blobs.filter(b => b.x0 < strip.start + SP * 6 && b.y1 - b.y0 > SP * 4.5 && b.x1 - b.x0 > SP * 1.8
    && b.y1 < HEIGHT - 10).sort((a, b) => a.x0 - b.x0)[0]; // a thick straight bar is the system bracket, not the clef
  let from = clef ? clef.x1 : strip.start + SP * 3.5;
  // the time signature (first staff only) is located first: its digits must not be counted as accidentals
  const time = first ? readTime(clean, w, blobs, from - 2, from + SP * 10, true) : null;
  const key = keyAccidentals(clean, w, blobs, from, time ? time.x0 - 2 : from + SP * 10);
  if (key.list.length) from = key.end;
  if (time) from = time.x1;

  const found = findHeads(ink, w, from + 2, lines, clean, strip.gray), stems = found.stems;
  // the lower hook of a quarter rest is as solid as a note head
  const hooks = blobs.filter(b => b.y1 - b.y0 > SP * 2.5 && restType(clean, w, b) === 'q' && !verticals(clean, w, SP * 2.8).some(s => s.x >= b.x0 && s.x < b.x1));
  const heads = found.heads.filter(h => !hooks.some(b => h.x > b.x0 - 2 && h.x < b.x1 + 2 && h.y > b.y0 && h.y < b.y1));
  const bars = findBars(ink, w, time ? from + 2 : from + SP, heads);
  const inBar = x => bars.some(b => x > b.xa - SP * .3 && x < b.xb + SP * .3);

  // accidentals printed next to notes
  const used = new Set();
  stackSigns(clean, w, blobs, heads, used, first, inBar);
  for (const h of heads) {
    if (h.left !== undefined) continue;
    const cands = blobs.filter(b => !used.has(b) && b.x1 <= h.x - SP * .45 && b.x1 > h.x - SP * 2.1 && Math.abs(cy(b) - h.y) < SP * 1.1);
    for (const b of cands.sort((p, q) => q.x1 - p.x1)) {
      // introductions are often printed small
      const a = accidental(clean, w, b) || (first && accidental(clean, w, b, .7));
      if (a && Math.abs(a.y - h.y) < SP * .45 && !inBar(cx(b))) { h.acc = a.type; used.add(b); break; }
    }
  }

  // a ledger line joins the sign of a stacked note to its head: look at the sign without the line
  for (const h of heads) {
    if (!h.stack || h.acc || h.y > TOP - SP * .8 && h.y < BOTTOM + SP * .8) continue;
    const x0 = Math.max(0, Math.round(h.left - SP * 2.6)), cw = Math.round(h.left - SP * .62) - x0, crop = new Uint8Array(cw * HEIGHT);
    for (let y = Math.max(0, Math.round(h.y - SP * 2.2)); y < Math.min(HEIGHT, h.y + SP * 2); y++) for (let x = 0; x < cw; x++) crop[y * cw + x] = clean[y * w + x0 + x];
    for (let line = h.y < MID ? TOP - SP : BOTTOM + SP; line > SP && line < HEIGHT - SP; line += h.y < MID ? -SP : SP) for (let x = 0; x < cw; x++) {
      // only the line itself: what crosses it goes on above or below
      const from = Math.round(line - SP * .25), to = Math.round(line + SP * .25);
      if (crop[(from - 1) * cw + x] || crop[(to + 1) * cw + x]) continue;
      for (let y = from; y <= to; y++) crop[y * cw + x] = 0;
    }
    for (const b of components({ width: cw, height: HEIGHT, data: crop }).sort((p, q) => q.x1 - p.x1)) {
      const a = b.area > 6 && accidental(crop, cw, b);
      if (!a || Math.abs(a.y - h.y) > SP * .4 || h.stack.some(o => Math.abs(a.y - o.y) < Math.abs(a.y - h.y))) continue;
      if ([...used].some(u => u.x0 < x0 + b.x1 && u.x1 > x0 + b.x0 && u.y0 < b.y1 && u.y1 > b.y0)) continue;
      h.acc = a.type;
      break;
    }
  }

  // an accidental can touch its note or a neighbouring stem, or be small: look for its two upright strokes
  const odd = [];
  // small thin signs in an introduction break up at the normal threshold
  const faint = first ? removeLines({ w, ink: Uint8Array.from(strip.gray, g => g < 190 ? 1 : 0) }, { ...lines, thick: lines.thick + 1 }) : null;
  for (const h of heads) {
    const at = h.left ?? h.x; // before the whole stack
    if (h.acc || at - SP * 2 < from) continue;
    const x0 = Math.round(at - SP * 2), y0 = Math.round(h.y - SP * 1.7), cw = Math.round(SP * 1.3), crop = new Uint8Array(cw * HEIGHT);
    for (let y = Math.max(0, y0); y < Math.min(HEIGHT, y0 + SP * 3.4); y++) for (let x = 0; x < cw; x++) crop[y * cw + x] = clean[y * w + x0 + x];
    const v = verticals(crop, cw, SP * (h.size < 1 || first ? 1 : 1.2)).filter(s => s.y1 - s.y0 < SP * 3.1);
    for (let i = v.length - 2; i >= 0 && !h.acc; i--) { // the pair nearest the head first
      const l = v[i], r = v[i + 1], gap = r.xa - l.xb, mid = (Math.min(l.y0, r.y0) + Math.max(l.y1, r.y1)) / 2;
      const top = Math.max(l.y0, r.y0), bottom = Math.min(l.y1, r.y1);
      let ink = 0;
      for (let y = top; y < bottom; y++) for (let x = l.xb + 1; x < r.xa; x++) ink += crop[y * cw + x];
      const share = ink / (Math.max(1, gap - 1) * Math.max(1, bottom - top));
      if (gap < 3 || gap > SP * .6 || bottom - top < SP * .7 || Math.abs(mid - h.y) > SP * .4 || share < .15 || share > .8) continue;
      // (not the sign of another head of the stack)
      if (h.stack && (h.stack.some(o => Math.abs(mid - o.y) < Math.abs(mid - h.y)) || [...used].some(b => b.x0 < x0 + r.xb && b.x1 > x0 + l.xa && b.y0 < bottom && b.y1 > top))) continue;
      h.acc = r.y1 - l.y1 > SP * .25 ? 'n' : '#';
    }
    if (h.acc || !faint) continue;
    // a small natural: two strokes about half a space apart, the right one hanging lower, joined by two bars
    for (let y = 0; y < HEIGHT; y++) for (let x = 0; x < cw; x++) crop[y * cw + x] = y >= y0 && y < y0 + SP * 3.4 ? faint[y * w + x0 + x] : 0;
    const f = verticals(crop, cw, SP * .9).filter(s => s.y1 - s.y0 < SP * 2.4 && s.width < SP * .3);
    for (let i = f.length - 2; i >= 0; i--) {
      const l = f[i], r = f[i + 1], gap = r.xa - l.xb;
      if (gap >= 4 && gap <= SP * .6 && Math.abs((l.y0 + r.y1) / 2 - h.y) < SP * .25 && r.y0 - l.y0 > SP * .2 && r.y1 - l.y1 > SP * .2 && r.y1 - l.y0 < SP * 2.6) { h.acc = 'n'; break; }
    }
  }
  for (const h of heads) {
    if (h.acc) continue;
    const at = h.left ?? h.x;
    const thing = blobs.find(b => !used.has(b) && b.x1 <= at - SP * .55 && b.x1 > at - SP * 1.5 && b.y1 - b.y0 > SP * 1.3 && b.y1 - b.y0 < SP * 3.4 &&
      b.x1 - b.x0 > SP * .3 && b.x1 - b.x0 < SP * 1.3 && Math.abs(cy(b) - h.y) < SP * .8 && !restType(clean, w, b) && !inBar(cx(b)) &&
      !heads.some(o => o.x > b.x0 - SP * .5 && o.x < b.x1 + SP * .5) && !stems.some(s => s.x >= b.x0 - 2 && s.x <= b.x1 + 1 && heads.some(o => o.stem === s)));
    if (thing) odd.push(h.x);
  }

  const events = [];
  for (const h of heads) {
    if (inBar(h.x)) continue;
    let dur = 'q';
    if (h.whole) dur = 'w';
    else if (!h.filled) dur = 'h';
    else if (h.dir) dur = ['q', 'e', 's', 't'][beamsAt(clean, w, h, heads)];
    events.push({ kind: 'note', x: h.x, y: h.y, dur, stem: h.stem, dir: h.dir, size: h.size, acc: h.acc ?? '', dots: dotsAt(blobs, h.x, h.y) });
  }
  // notes without their own stem end take the value of the chord's other head
  for (const e of events) if (e.stem) {
    const mate = events.find(o => o !== e && o.stem === e.stem && o.dur !== 'q');
    if (mate && e.dur === 'q') e.dur = mate.dur;
  }

  const taken = b => heads.some(h => (h.x > b.x0 - SP * .3 && h.x < b.x1 + SP * .3 && h.y > b.y0 - SP * .3 && h.y < b.y1 + SP * .3) ||
    (h.stem && h.stem.x > b.x0 - 2 && h.stem.x < b.x1 + 2 && h.stem.y0 < b.y1 && h.stem.y1 > b.y0)) || used.has(b);
  for (const b of blobs) {
    if (b.x0 < from || taken(b) || inBar(cx(b))) continue;
    if (isSlash(clean, w, b) && Math.abs(cy(b) - MID) < SP * .6) { events.push({ kind: 'slash', x: cx(b), y: MID, dur: 'q', dots: 0 }); continue; }
    const r = restType(clean, w, b);
    if (r) events.push({ kind: 'rest', x: cx(b), y: cy(b), dur: r, dots: dotsAt(blobs, b.x1 - SP * .5, MID - SP * .3) });
  }
  // an eighth rest with a faint tail comes apart where the staff lines were taken out
  for (const b of joinPieces(blobs.filter(b => b.x0 >= from && !taken(b) && !inBar(cx(b)) && b.y0 > TOP - SP * .3 && b.y1 < BOTTOM + SP * .3))) {
    // (the broken stem of an unread note is no rest)
    if (b.pieces < 2 || events.some(e => Math.abs(e.x - cx(b)) < SP) || stems.some(s => s.x > b.x0 - 3 && s.x < b.x1 + 3 && s.y1 - s.y0 > SP * 2.5)
      || restType(clean, w, b) !== 'e') continue;
    events.push({ kind: 'rest', x: cx(b), y: cy(b), dur: 'e', dots: dotsAt(blobs, b.x1 - SP * .5, MID - SP * .3) });
  }
  for (const r of blockRests(ink, w, lines, from)) {
    if (inBar(r.x) || heads.some(h => Math.abs(h.x - r.x) < SP * 1.2)) continue;
    events.push({ kind: 'rest', x: r.x, y: r.y, dur: r.type, dots: dotsAt(blobs, r.x, r.y) });
  }
  events.sort((a, b) => a.x - b.x || a.y - b.y);
  const doubts = found.headless.filter(d => d.x > from).map(d => ({ x: d.x, text: 'a beamed stem has no note head, check this measure' }))
    .concat(odd.map(x => ({ x, text: 'unidentified sign before a note (accidental?), check it' })), found.unclear.map(({ x }) => ({ x, text: LOWER_DOUBT })));

  // "C" closed up by a small scan looks like a whole note, but nothing can follow a whole note in its measure,
  // and nothing else stands between the key signature and an immediate bar or repeat sign
  let common = null;
  const e0 = events[0], e1 = events[1];
  if (first && !time && !hinted && e0 && e0.kind === 'note' && e0.dur === 'w' && e0.x < from + SP * 3.5) {
    const firstBar = bars.find(b => b.xa > e0.x);
    const followed = e1 && !bars.some(b => b.xa > e0.x && b.xa < e1.x);
    let repeatAfter = false;
    if (firstBar) {
      let end = firstBar.xb;
      for (const b of bars) if (b.xa > end && b.xa - end < SP * 1.1) end = b.xb;
      repeatAfter = dotsBeside({ blobs }, end + SP * .6);
    }
    const aloneBeforeBar = firstBar && (!e1 || e1.x > firstBar.xa) && Math.abs(e0.y - MID) < SP * .6 && (firstBar.xa - from < SP * 6 || repeatAfter);
    if (followed || aloneBeforeBar) {
      events.shift();
      common = { time: '4/4' };
      from = Math.max(from, e0.x + SP * .8);
    }
  }

  // beam edges are thin enough to pass for curves: erase the beams before looking for ties and slurs
  const arcs = Uint8Array.from(clean);
  const beams = findBeams(clean, w, stems);
  for (const { a, b, into } of beams) for (let x = Math.round(a.x); x <= b.x; x++) {
    const tip = a.y + (b.y - a.y) * (x - a.x) / Math.max(1, b.x - a.x);
    for (let d = -SP * .2; d < SP * 1.1; d++) { const y = Math.round(tip + into * d); if (y >= 0 && y < HEIGHT) arcs[y * w + x] = 0; }
  }

  const onLine = new Uint8Array(HEIGHT);
  for (const r of lines.rows) for (let y = Math.floor(r - lines.thick / 2 - 1); y <= Math.ceil(r + lines.thick / 2 + 1); y++) onLine[y] = 1;

  return { explained: [], unplaced: [], spans: [], tupletBrackets: [], tupletArcs: [], onLine, arcs, strip, staff, w, ink, clean, blobs, lines, beams, voiceRests: voiceRests(clean, w, blobs, from), start: strip.start, end: strip.end, from, clef, key: key.list, time: time ?? common, events, bars, stems, doubts };
}

/** Is there a pair of repeat dots at column x? */
function dotsBeside(st, x) {
  return [MID - SP / 2, MID + SP / 2].every(y => st.blobs.some(b => Math.abs(cx(b) - x) < SP * .4 && Math.abs(cy(b) - y) < SP * .3 && b.x1 - b.x0 < SP * .65 && b.y1 - b.y0 < SP * .65 && b.x1 - b.x0 > SP * .2));
}

/**
 * Two voices on one staff, told by a rest printed both above and below it: the upper voice (stems up, and
 * the rests above), if that alone fills the measure; else null.
 */
function upperVoice(st, xa, xb, inside, beats) {
  const rests = st.voiceRests.filter(r => r.x > xa && r.x < xb);
  if (!rests.some(a => a.above && rests.some(b => !b.above && b.dur === a.dur && Math.abs(a.x - b.x) < SP))) return null;
  const up = e => e.kind !== 'note' || e.dur === 'w' || !!e.stem && inside.some(o => o.stem === e.stem && o.dir === 'up');
  const upper = [...inside.filter(up), ...rests.filter(r => r.above)].sort((a, b) => a.x - b.x);
  let sum = 0, stem = null;
  for (const e of upper) {
    if (!e.stem || e.stem !== stem) sum += BEATS[e.dur] * [1, 1.5, 1.75][e.dots];
    stem = e.stem ?? null;
  }
  return Math.abs(sum - beats) < 1e-6 ? upper : null;
}

/** Split a staff into measure segments. */
function segments(st) {
  const groups = [];
  for (const b of st.bars) {
    const l = groups[groups.length - 1];
    const thick = b.xb - b.xa + 1 > SP * .33;
    if (l && b.xa - l.xb < SP * 1.1) { l.xb = b.xb; l.n++; l.thick ||= thick; } else groups.push({ xa: b.xa, xb: b.xb, n: 1, thick });
  }
  for (const g of groups) {
    g.repeatEnd = dotsBeside(st, g.xa - SP * .6);
    g.repeatStart = dotsBeside(st, g.xb + SP * .6);
  }
  const segs = []; let x = st.from, open = null;
  for (const g of groups) {
    if (g.xa - x < SP * 2) { open = g; x = g.xb; continue; }
    segs.push({ xa: x, xb: g.xa, open, close: g });
    x = g.xb; open = g;
  }
  if (st.end - x > SP * 2) segs.push({ xa: x, xb: st.end, open, close: null });
  return segs;
}

/** When no time signature is read: 3/4 if far more measures last three beats than four, else 4/4. */
function commonLength(read) {
  const count = { 3: 0, 4: 0 };
  for (const st of read) for (const seg of segments(st)) {
    let sum = 0, last = null;
    for (const e of st.events) {
      if (e.x <= seg.xa || e.x >= seg.xb) continue;
      if (!e.stem || e.stem !== last) sum += BEATS[e.dur] * [1, 1.5, 1.75][e.dots];
      last = e.stem ?? null;
    }
    if (sum in count) count[sum]++;
  }
  return count[3] >= 4 && count[3] > count[4] * 2 ? '3/4' : '4/4';
}

/** Which of two readings of a page to keep. A staff that one of them lost altogether outweighs measures that do not add up. */
function better(second, first) {
  const size = r => ({ staves: new Set(r.measures.map(m => m.system)).size, notes: r.measures.reduce((n, m) => n + m.notes.split(' ').length, 0) });
  const a = size(second), b = size(first);
  if (a.staves !== b.staves && (a.staves - b.staves) * (a.notes - b.notes) > 0) return a.staves > b.staves;
  return clearlyBetter(second, first);
}

/** `hints` ({ time, key }) apply when the page prints none, e.g. the second page of a song. */
export function readStaff(img, hints = {}) {
  const read = page => readSharper(page, p => readPage(p, hints), better);
  const first = read(img), solid = solidPage(img).image;
  if (solid === img) return first;
  // faint lines: the darkened page too, and whichever reading has more that adds up
  const second = read(solid);
  return better(second, first) ? second : first;
}

function readPage(img, hints) {
  const warnings = [];
  let staves = findStaves(img);
  if (staves.skipped) warnings.push('a staff of another size on this page was not read');
  // for brace-joined systems (treble + bass) read the upper staff only
  const lower = new Set();
  for (let i = 1; i < staves.length; i++) if (!lower.has(i - 1) && joined(img, staves[i - 1], staves[i])) lower.add(i);
  staves = staves.filter((_, i) => !lower.has(i));
  if (!staves.length) return { notation: 'staff', key: null, time: '4/4', measures: [], warnings: ['no staff found'] };

  const read = staves.map((s, i) => readStaffLine(img, s, i === 0, !!hints.time));
  const printed = read[0].time?.time, time = printed ?? hints.time;
  const guess = time ?? commonLength(read);
  if (!time) warnings.push(`time signature not read, assuming ${guess}`);
  // key: from the first staff, confirmed by the next ones
  const key = read[0].key.length || !hints.key ? keyName(read[0].key) : hints.key;

  const measures = [], flat = [];
  let endings = 0, pendingKey = null, currentKey = key, currentTime = guess;
  read.forEach((st, si) => {
    const lineKey = keyName(st.key);
    // a new signature is only engraved after a double bar; a different count elsewhere is a misreading
    let doubtful = false;
    if (si && lineKey !== currentKey) {
      const prev = read[si - 1].bars, last = prev.slice(-2);
      const double = pendingKey || (last.length === 2 && last[1].xa - last[0].xb < SP * 1.1);
      if (double) { pendingKey = lineKey; currentKey = lineKey; } else doubtful = true;
    }
    for (const seg of segments(st)) {
      let inside = st.events.filter(e => e.x > seg.xa && e.x < seg.xb);
      // key or time change printed at the start of the segment
      const firstX = inside.length ? inside[0].x - SP * .5 : seg.xb;
      let change = null, timeChange = null, skip = seg.xa;
      // a single tall blob with a note head in it is a note, not a time signature
      const bare = st.blobs.filter(b => b.y1 - b.y0 < SP * 2.6 || !st.events.some(e => e.kind === 'note' && (e.dur !== 'h' && e.dur !== 'w') && e.x > b.x0 - 2 && e.x < b.x1 + 2));
      const t = readTime(st.clean, st.w, bare, seg.xa, seg.xa + SP * 2.5, false);
      if (t && seg.open) { timeChange = t.time; skip = t.x1; inside = inside.filter(e => e.x > skip); }
      const acc = keyAccidentals(st.clean, st.w, st.blobs, seg.xa, Math.min(firstX, seg.xa + SP * 2));
      if (seg.open?.n > 1 && acc.list.length > 1 && (!inside.length || inside[0].x - acc.end > SP * .9)) change = keyName(acc.list);
      if (!inside.length) {
        if (change) { pendingKey = change; currentKey = change; }
        if (timeChange) currentTime = timeChange;
        if (seg.xb - seg.xa < SP * 6 || !seg.close) continue;
      }
      if (change) currentKey = change;
      if (timeChange) currentTime = timeChange;
      const close = seg.close;
      const [num, den] = currentTime.split('/').map(Number), expected = num * 4 / den;
      // chords: the heads of one place are one note, the top one, with the others under it
      const out = [], chordWarnings = [];
      const voice = upperVoice(st, seg.xa, seg.xb, inside, expected);
      if (voice) { inside = voice; chordWarnings.push('second voice ignored'); }
      const places = [];
      for (const e of inside) if (places.at(-1)?.some(o => together(o, e))) places.at(-1).push(e); else places.push([e]);
      for (const heads of places) out.push(stackOf(heads, text => chordWarnings.push(text)));
      const triplets = out.length ? findTriplets(st, { from: skip, to: seg.xb, beats: expected, events: out }) : Object.assign([], { doubts: [] });
      for (const t of triplets) {
        for (const e of t.events) e.triplet = true;
        if (t.bracket) st.tupletBrackets.push(t.bracket);
        if (t.arc || t.bracket) st.tupletArcs.push(t);
        eraseTripletMarks(st, t);
      }
      let ending = null;
      if (bracketAt(img, st, seg.open ? seg.open.xb : seg.xa, st.tupletBrackets)) ending = Math.min(2, ++endings);
      const p0 = st.strip.toPage(seg.xa, TOP - SP * 1.5), p1 = st.strip.toPage(seg.xb, BOTTOM + SP * 1.5);
      const measure = {
        n: measures.length + 1, system: si + 1,
        start: seg.open?.repeatStart ? 'repeat' : null,
        end: close?.repeatEnd ? 'repeat' : close?.n > 1 ? (close.thick ? 'final' : 'double') : null,
        ending, key_change: change ?? pendingKey, time_change: timeChange, notes: '', warnings: [],
        box: { x0: Math.round(p0.x), y0: Math.round(p0.y), x1: Math.round(p1.x), y1: Math.round(p1.y) },
      };
      pendingKey = null;
      for (const d of st.doubts) if (d.x > seg.xa && d.x < seg.xb && !measure.warnings.includes(d.text)) measure.warnings.push(d.text);
      for (const d of triplets.doubts) if (!measure.warnings.includes(d.text)) measure.warnings.push(d.text);
      if (doubtful) { measure.warnings.push('key signature on this line reads differently, check it'); doubtful = false; }
      for (const text of chordWarnings) if (!measure.warnings.includes(text)) measure.warnings.push(text);
      if (!out.length) { out.push({ kind: 'rest', x: (seg.xa + seg.xb) / 2, y: MID, dur: 'w', dots: 0 }); measure.warnings.push('empty measure'); }
      for (const e of out) { e.line = si; flat.push({ e, m: measure }); }
      st.spans.push({ m: measure, xa: seg.xa, xb: seg.xb });
      measure.time = currentTime;
      measure.keyInForce = currentKey;
      measures.push(measure);
    }
  });

  // a lone "first ending" with no repeat anywhere is a rehearsal box, not a bracket
  if (endings === 1 && !measures.some(m => m.end === 'repeat')) for (const m of measures) m.ending = null;

  // ties and slurs (track sounding pitch so ties only join identical sounding pitches)
  let accMeasure = null, carriedAcc = null;
  const measAccs = new Map();
  const resolve = (item, carried) => {
    const { e, m } = item;
    if (e.kind !== 'note') return null;
    const name = pitchName(stepOf(e.y)), step = name[0], oct = Number(name.slice(1));
    const alter = e.acc ? ACC_VAL[e.acc]
      : carried && carried.name === name ? carried.alter
      : (m === accMeasure ? measAccs.get(name) : undefined) ?? sigAlter(m.keyInForce, step);
    return { name, alter, midi: 12 * (oct + 1) + STEP_SEMI[step] + alter };
  };
  // curves over three notes and more first: a part of one between two neighbours is no slur of its own
  read.forEach((st, line) => longSlurs(st, flat, line, 2));
  for (let i = 0; i < flat.length; i++) {
    const { e: a, m: mA } = flat[i];
    if (mA !== accMeasure) { accMeasure = mA; measAccs.clear(); }
    const pA = resolve(flat[i], carriedAcc);
    if (pA) for (const h of [a, ...a.lower ?? []]) if (h.acc) measAccs.set(pitchName(stepOf(h.y)), ACC_VAL[h.acc]);
    carriedAcc = null;
    if (i + 1 >= flat.length) break;
    const { e: b, m: mB } = flat[i + 1];
    if (a.kind !== 'note' || b.kind !== 'note') continue;
    const pB = resolve(flat[i + 1], pA);
    const same = pA.midi === pB.midi;
    if (!same && (a.slurred || b.slurred)) continue;
    let joinedUp;
    if (a.line === b.line) {
      const st = read[a.line];
      const skipArc = st.tupletArcs.find(t => t.events.includes(a) && t.events.includes(b));
      const skipSide = skipArc ? (skipArc.above ? -1 : 1) : 0;
      const held = (a, b) => tied(st, a, b) || shortTie(st, a, b) || [[.65, .65], [1.05, 1.05], [1.15, .2]].some(([l, r]) => arcFit(st, a, b, l, r, skipSide));
      joinedUp = same ? held(a, b) : tied(st, a, b);
      // the same stack twice: the curve under its lowest notes ties it as well as the one over the top ones
      const la = a.lower?.at(-1), lb = b.lower?.at(-1);
      if (same && !joinedUp && la && lb && a.lower.length === b.lower.length && a.lower.every((h, k) => stepOf(h.y) === stepOf(b.lower[k].y) && !b.lower[k].acc)) {
        joinedUp = held({ ...a, y: la.y }, { ...b, y: lb.y });
      }
    } else {
      const out = leaves(read[a.line], a), inc = arrives(read[b.line], b);
      joinedUp = same ? out || inc : out && inc;
    }
    if (!joinedUp) continue;
    if (a.line === b.line) read[a.line].explained.push([a.x, b.x]);
    else { read[a.line].explained.push([a.x, read[a.line].end]); read[b.line].explained.push([0, b.x]); }
    if (same) { a.tie = true; carriedAcc = pA; } else { a.open = true; b.close = true; }
  }
  read.forEach((st, line) => longSlurs(st, flat, line, 1));

  // Hard limits on curves: rests/slashes never carry marks; ties only to direct same-pitch neighbour;
  // touching slurs merge ("a( b)( c)" -> "a( b c)"), never overlap or share a note, and are strictly paired.
  for (let i = 0; i < flat.length; i++) {
    const e = flat[i].e;
    if (e.kind !== 'note') { e.tie = false; e.open = false; e.close = false; }
    if (e.tie && (i + 1 >= flat.length || flat[i + 1].e.kind !== 'note')) e.tie = false;
    if (e.open && e.close) { e.open = false; e.close = false; }
  }
  let slurStart = -1;
  for (let i = 0; i < flat.length; i++) {
    const e = flat[i].e;
    if (e.open) {
      if (slurStart >= 0) e.open = false;
      else slurStart = i;
    } else if (e.close) {
      if (slurStart < 0) e.close = false;
      else {
        let allTied = true;
        for (let k = slurStart; k < i; k++) if (!flat[k].e.tie) { allTied = false; break; }
        if (allTied) { flat[slurStart].e.open = false; e.close = false; }
        slurStart = -1;
      }
    }
  }
  if (slurStart >= 0) flat[slurStart].e.open = false;

  // arcs that ended up in no tie or slur (slurs over several notes, curves lost on a staff line) are reported
  for (const st of read) for (const arc of looseArcs(st)) {
    const c = (arc.x0 + arc.x1) / 2;
    const m = measures.find(m => st.spans.some(p => p.m === m && c >= p.xa && c <= p.xb));
    const text = 'a curve here is in no tie or slur, check it';
    if (m && !m.warnings.includes(text)) m.warnings.push(text);
  }

  const written = h => (p => p[0] + h.acc + p.slice(1))(pitchName(stepOf(h.y)));
  for (const m of measures) {
    const list = flat.filter(f => f.m === m).map(f => f.e);
    let beats = 0;
    const tokens = list.map(e => {
      beats += BEATS[e.dur] * [1, 1.5, 1.75][e.dots] * (e.triplet ? 2 / 3 : 1);
      const pitch = e.kind === 'rest' ? '0' : e.kind === 'slash' ? 'X' : written(e);
      const mark = (e.tie ? '~' : '') + (e.open ? '(' : e.close ? ')' : '');
      return `${pitch}/${e.dur}${'.'.repeat(e.dots)}${e.triplet ? '*3' : ''}${mark}`;
    });
    m.notes = tokens.join(' ');
    // notes stacked under those of `notes`, as written, high to low; only where there are any
    if (list.some(e => e.lower?.length)) m.lower = list.map(e => e.lower?.length ? e.lower.map(written) : null);
    m.xs = list.map(e => Math.round(read[e.line].strip.toPage(e.x, MID).x));
    const [num, den] = m.time.split('/').map(Number), full = num * 4 / den;
    if (Math.abs(beats - full) > 1e-6) m.warnings.push(`beats ${+beats.toFixed(3)}, expected ${full}`);
    delete m.time;
    delete m.keyInForce;
  }
  return { notation: 'staff', key, time: guess, measures, warnings };
}
