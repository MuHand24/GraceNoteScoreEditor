// Symbol recognition on one flattened staff strip (staff spacing = SP).
import { SP, MID, HEIGHT } from './staff-lines.js';
import { components } from './image.js';

const BOTTOM = MID + 2 * SP, TOP = MID - 2 * SP;

/* ---------- basic primitives ---------- */

function ellipse(a, b, deg) {
  const t = deg * Math.PI / 180, off = [];
  for (let dy = -SP; dy <= SP; dy++) for (let dx = -SP; dx <= SP; dx++) {
    const u = dx * Math.cos(t) + dy * Math.sin(t), v = -dx * Math.sin(t) + dy * Math.cos(t);
    if ((u / (a * SP)) ** 2 + (v / (b * SP)) ** 2 <= 1) off.push([dx, dy]);
  }
  off.sort((p, q) => (q[0] ** 2 + q[1] ** 2) - (p[0] ** 2 + p[1] ** 2)); // rim first: fails fast
  return off;
}

function erode(mask, w, off, miss = 0) {
  const out = new Uint8Array(w * HEIGHT);
  for (let y = SP; y < HEIGHT - SP; y++) for (let x = SP; x < w - SP; x++) {
    if (!mask[y * w + x]) continue;
    let bad = 0;
    for (const [dx, dy] of off) if (!mask[(y + dy) * w + x + dx] && ++bad > miss) break;
    if (bad <= miss) out[y * w + x] = 1;
  }
  return out;
}

/** Fill small enclosed white regions (note head holes), including holes cut in two by a staff line. */
function fillHoles(ink, w) {
  const inv = new Uint8Array(w * HEIGHT);
  for (let y = 0; y < HEIGHT; y++) for (let x = 0; x < w; x++) inv[y * w + x] = ink[y * w + x] ? 0 : 1;
  const filled = Uint8Array.from(ink), holes = [];
  const seen = Uint8Array.from(inv), stack = [];
  for (let i = 0; i < seen.length; i++) {
    if (!seen[i]) continue;
    stack.length = 0; stack.push(i); seen[i] = 0;
    const px = []; let x0 = w, x1 = 0, y0 = HEIGHT, y1 = 0, open = false;
    while (stack.length) {
      const p = stack.pop(), x = p % w, y = (p - x) / w; px.push(p);
      if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
      if (x === 0 || y === 0 || x === w - 1 || y === HEIGHT - 1) open = true;
      for (const q of [x > 0 ? p - 1 : -1, x < w - 1 ? p + 1 : -1, p - w, p + w]) if (q >= 0 && q < seen.length && seen[q]) { seen[q] = 0; stack.push(q); }
    }
    if (open || px.length > (x1 - x0 + 1) * (y1 - y0 + 1) * .92 || x1 - x0 + 1 > SP * 1.15 || y1 - y0 + 1 > SP * 1.0 || px.length < 6 || x1 - x0 < 3) continue;
    // paper shut in between two staff lines (by an accidental and the note after it) has a line above and below
    // and the accidental's upright stroke as one straight side, which the oval hole of a note head does not
    const lineAt = y => [.2, .5, .8].some(f => {
      const x = Math.round(x0 + (x1 - x0) * f);
      let a = x, b = x;
      if (!ink[y * w + x]) return false;
      while (a > 0 && ink[y * w + a - 1]) a--;
      while (b < w - 1 && ink[y * w + b + 1]) b++;
      return b - a > SP * 4;
    });
    const upright = x => px.reduce((n, p) => n + (p % w === x), 0) > (y1 - y0 + 1) * .7;
    if ((upright(x0) || upright(x1)) && lineAt(y0 - 1) && lineAt(y1 + 1)) continue;
    // the hole of a note head ends in a curve on both sides
    const straight = x => px.reduce((n, p) => n + (p % w === x || p % w === x + 1), 0) > (y1 - y0 + 1) * 1.3;
    holes.push({ x0, x1: x1 + 1, y0, y1: y1 + 1, px, oval: !straight(x0) && !straight(x1 - 1) });
    for (const p of px) filled[p] = 1;
  }
  // close the staff line that separates two halves of a hole
  for (const a of holes) for (const b of holes) {
    const gap = b.y0 - a.y1;
    if (gap < 0 || gap > SP * .3 || Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0) < 3) continue;
    for (let x = Math.max(a.x0, b.x0); x < Math.min(a.x1, b.x1); x++) for (let y = a.y1; y < b.y0; y++) filled[y * w + x] = 1;
  }
  // the same with the oval holes only: paper shut in against an accidental cannot then join it to its note
  const ovals = Uint8Array.from(ink);
  for (const h of holes) if (h.oval) for (const p of h.px) ovals[p] = 1;
  return { filled, ovals, holes };
}

/** Thin vertical strokes (stems, barlines): { x, y0, y1, width }. */
export function verticals(ink, w, minLen) {
  const runs = [];
  for (let x = 1; x < w - 1; x++) {
    let start = -1, last = -1;
    for (let y = 0; y <= HEIGHT; y++) {
      const on = y < HEIGHT && ink[y * w + x];
      if (on) { if (start < 0) start = y; last = y; } else if (start >= 0 && y - last > 1) {
        if (last - start + 1 >= minLen) runs.push({ x, y0: start, y1: last + 1 });
        start = -1;
      }
    }
  }
  const out = [];
  for (const r of runs) {
    const g = out.find(o => r.x - o.xb <= 1 && r.x > o.xb - 1 && Math.min(o.y1, r.y1) - Math.max(o.y0, r.y0) > (r.y1 - r.y0) * .6);
    if (g) { g.xb = r.x; g.y0 = Math.min(g.y0, r.y0); g.y1 = Math.max(g.y1, r.y1); } else out.push({ xa: r.x, xb: r.x, y0: r.y0, y1: r.y1 });
  }
  return out.map(o => ({ x: (o.xa + o.xb) / 2, xa: o.xa, xb: o.xb, y0: o.y0, y1: o.y1, width: o.xb - o.xa + 1 }));
}

const count = (ink, w, x0, x1, y0, y1) => {
  let n = 0, t = 0;
  for (let y = Math.max(0, y0 | 0); y < Math.min(HEIGHT, y1); y++) for (let x = Math.max(0, x0 | 0); x < Math.min(w, x1); x++) { n += ink[y * w + x]; t++; }
  return t ? n / t : 0;
};

/* ---------- beams ---------- */

// Two beamed stems stand at least this far apart. A flag's own outline, nearly upright about a head's
// width from its stem, must not count as a second one: the head between them would pass for a beam.
const APART = SP * 1.2;

/** Beams: pairs of stem tips joined by a thick bar. Returns { a, b } tip points, left to right. */
export function findBeams(clean, w, stems) {
  const tips = stems.flatMap(s => [{ x: s.x, y: s.y0, stem: s, into: 1 }, { x: s.x, y: s.y1 - 1, stem: s, into: -1 }]).sort((p, q) => p.x - q.x);
  const beams = [];
  const thick = (x, y) => {
    if (y < 0 || y >= HEIGHT || !clean[y * w + x]) return 0;
    let a = y, b = y;
    while (a > 0 && clean[(a - 1) * w + x]) a--;
    while (b < HEIGHT - 1 && clean[(b + 1) * w + x]) b++;
    return b - a + 1;
  };
  for (const a of tips) for (const b of tips) {
    if (b.into !== a.into || b.x - a.x < APART || b.x - a.x > SP * 5 || Math.abs(b.y - a.y) > SP * 2) continue;
    let solid = true;
    for (let x = Math.ceil(a.x) + 3; solid && x <= b.x - 3; x++) {
      const y = a.y + (b.y - a.y) * (x - a.x) / (b.x - a.x);
      solid = [.15, .3].some(d => thick(x, Math.round(y + a.into * d * SP)) >= SP * .32);
    }
    if (solid) beams.push({ a, b, into: a.into });
  }
  return beams;
}

/** Is this point inside (or touching) a beam, including the stubs of partial beams? */
const inBeams = (beams, h) => beams.some(({ a, b, into }) => {
  if (h.x < a.x - SP * .3 || h.x > b.x + SP * .3) return false;
  const depth = (h.y - (a.y + (b.y - a.y) * (h.x - a.x) / (b.x - a.x))) * into;
  return depth > -SP * .6 && depth < SP * 1.35;
});

/* ---------- note heads ---------- */

function headBlobs(eroded, w, maxW, maxH, stems = []) {
  const out = [];
  for (const c of components({ width: w, height: HEIGHT, data: eroded })) {
    const bw = c.x1 - c.x0, bh = c.y1 - c.y0;
    if (bw > maxW * SP || bw > SP * .9 && bh < SP * 1.3) {
      // two heads a second apart, one on each side of their stem, run into each other
      const s = bw < SP * 2.2 && stems.find(s => Math.abs(s.x - (c.x0 + c.x1) / 2) < SP * .3 && s.y0 < c.y1 && s.y1 > c.y0);
      const halves = s ? [p => p % w < s.x, p => p % w >= s.x].map(side => {
        const part = c.pixels.filter(side), sum = part.reduce((t, p) => [t[0] + p % w, t[1] + (p - p % w) / w], [0, 0]);
        return { x: sum[0] / part.length, y: sum[1] / part.length };
      }) : null;
      if (halves && halves[1].x - halves[0].x > SP * .6 && Math.abs(Math.abs(halves[0].y - halves[1].y) - SP / 2) < SP * .2) { out.push(...halves); continue; }
    }
    if (bw > maxW * SP) continue;
    let sx = 0; for (const p of c.pixels) sx += p % w;
    const cx = sx / c.pixels.length;
    const parts = bh > maxH * SP ? 1 + Math.round((bh - .35 * SP) / SP) : 1;
    if (parts > 3) continue;
    for (let i = 0; i < parts; i++) {
      const ya = c.y0 + i * bh / parts, yb = ya + bh / parts;
      let sy = 0, n = 0;
      for (const p of c.pixels) { const y = (p - p % w) / w; if (y >= ya && y < yb) { sy += y; n++; } }
      if (n) out.push({ x: cx, y: sy / n });
    }
  }
  return out;
}

/** Nearest stem that attaches to a head the way engraving does it: up on the right, down on the left. */
function stemFor(head, stems, size, slack = .55) {
  let best = null;
  for (const s of stems) {
    const dx = s.x - head.x;
    if (Math.abs(dx) > SP * .95 * size || Math.abs(dx) < SP * .25 * size) continue;
    let len, dir;
    if (dx > 0) { if (!(s.y1 > head.y - SP * .5 && s.y1 < head.y + SP * slack)) continue; dir = 'up'; len = head.y - s.y0; }
    else { if (!(s.y0 < head.y + SP * .5 && s.y0 > head.y - SP * slack)) continue; dir = 'down'; len = s.y1 - head.y; }
    if (len < SP * 2.1 * size) continue;
    // a stroke running exactly from the top line to the bottom line is probably a barline: take it only if nothing else fits
    const rank = len - (Math.abs(s.y0 - TOP) < SP * .2 && Math.abs(s.y1 - BOTTOM) < SP * .25 ? 1000 : 0);
    if (!best || rank > best.rank) best = { stem: s, dir, len, rank };
  }
  return best;
}

/** Stem that passes through a head of a chord (the head is not at the stem end). */
function chordStem(head, stems) {
  return stems.find(s => { const dx = Math.abs(s.x - head.x); return dx >= SP * .3 && dx < SP * .9 && s.y0 < head.y - SP * .3 && s.y1 > head.y + SP * .3 && s.y1 - s.y0 > SP * 2.5; });
}

function ledgersOk(ink, w, head) {
  const step = (BOTTOM - head.y) / (SP / 2);
  const need = [];
  if (step >= 9.6) for (let s = 10; s <= step + .4; s += 2) need.push(s);
  if (step <= -1.6) for (let s = -2; s >= step - .4; s -= 2) need.push(s);
  return need.every(s => {
    const y = Math.round(BOTTOM - s * SP / 2);
    let best = 0;
    for (let d = -3; d <= 3; d++) best = Math.max(best, count(ink, w, head.x - SP * .6, head.x + SP * .6, y + d, y + d + 1));
    // a ledger line is short; a longer line belongs to a box or a chord diagram
    let shortest = Infinity;
    for (let d = -1; d <= 1; d++) {
      const row = (y + d) * w, x = Math.round(head.x);
      if (!ink[row + x]) continue;
      let a = x, b = x;
      while (a > 0 && ink[row + a - 1]) a--;
      while (b < w - 1 && ink[row + b + 1]) b++;
      shortest = Math.min(shortest, b - a);
    }
    // a ledger line through a head above the staff sticks out to its left: without that, what stands there is
    // the small note of a tempo mark (to its right comes the "=") or other print
    const through = s > 8 && Math.abs(step - s) < .6;
    const beside = [-.7, -.75, -.8].some(dx => [-3, -2, -1, 0, 1, 2, 3].some(d => ink[(y + d) * w + Math.round(head.x + dx * SP)]));
    return best > .75 && shortest < SP * 2.8 && (!through || beside);
  });
}

export function findHeads(ink, w, from, lines, clean, gray) {
  // faint scans break thin stems at the normal threshold, so stems are traced on a lighter mask
  const light = new Uint8Array(ink.length);
  for (let i = 0; i < light.length; i++) light[i] = gray[i] < 190 ? 1 : 0;
  const stems = verticals(ink, w, SP * 1.6);
  for (const s of verticals(light, w, SP * 1.6)) {
    if (s.width > SP * .45) continue;
    const o = stems.find(o => Math.abs(o.x - s.x) < SP * .35 && o.y0 < s.y1 && s.y0 < o.y1);
    if (!o) stems.push(s);
  }
  const heads = [];
  const near = (h, r = .75) => heads.some(o => Math.abs(o.x - h.x) < SP * r && Math.abs(o.y - h.y) < SP * .55);
  const span = (x, y, mask = ink) => {
    let a = x, b = x; y = Math.round(y); x = Math.round(x);
    if (!mask[y * w + x]) return 0;
    a = b = x;
    while (a > 0 && mask[y * w + a - 1]) a--;
    while (b < w - 1 && mask[y * w + b + 1]) b++;
    return b - a;
  };
  const run = (x, y) => {
    x = Math.round(x); let a = Math.round(y), b = a;
    if (!ink[a * w + x]) return 0;
    while (a > 0 && ink[(a - 1) * w + x]) a--;
    while (b < HEIGHT - 1 && ink[(b + 1) * w + x]) b++;
    return b - a + 1;
  };
  /** A blob that is solid ink all the way from one stem tip to another is a piece of beam. */
  const joinsStems = h => {
    const tips = stems.map(s => ({ x: s.x, y: Math.abs(s.y0 - h.y) < Math.abs(s.y1 - h.y) ? s.y0 : s.y1 }))
      .filter(t => Math.abs(t.y - h.y) < SP * .75 && Math.abs(t.x - h.x) < SP * 3);
    return tips.some(a => tips.some(b => {
      if (!(a.x < h.x && b.x > h.x) || b.x - a.x < APART) return false;
      for (let x = Math.ceil(a.x); x <= b.x; x++) {
        const y = Math.round(h.y + (b.y - a.y) * (x - h.x) / (b.x - a.x));
        if ([-3, 0, 3].filter(d => clean[(y + d) * w + x]).length < 2) return false;
      }
      return true;
    }));
  };
  const inBeam = h => Math.min(span(h.x, h.y - 4), span(h.x, h.y + 4)) > SP * 1.8;
  const beams = findBeams(clean, w, stems);
  const inRange = h => !inBeam(h) && !inBeams(beams, h) && h.x > from && h.y > TOP - SP * 3.6 && h.y < BOTTOM + SP * 3.6 && ledgersOk(ink, w, h);
  const add = (h, props) => heads.push({ x: h.x, y: h.y, size: 1, ...props });

  /**
   * Can a head met along a stem be one of its chord? It stands over or under the others, or, a second from one of
   * them, as far on the other side of the stem. A printed sign has an upright stroke of its own.
   */
  const belongs = (h, s) => {
    const others = heads.filter(o => o.stem === s), end = others.find(o => o.dir);
    if (!end || Math.abs(h.x - end.x) < SP * .35) return true;
    if (stems.some(o => Math.abs(o.x - s.x) > SP * .25 && Math.abs(o.x - h.x) < SP * .5 && o.y0 < h.y - SP * .3 && o.y1 > h.y + SP * .3)) return false;
    return Math.abs(Math.abs(h.x - s.x) - Math.abs(end.x - s.x)) < SP * .25
      && others.some(o => Math.abs(o.x - end.x) < SP * .35 && Math.abs(Math.abs(o.y - h.y) - SP / 2) < SP * .2);
  };
  const members = [], hollow = []; // heads met along a stem: taken after every head that ends one
  const solidMask = erode(ink, w, ellipse(.43, .29, -22), 2);
  for (const h of headBlobs(solidMask, w, 1.15, .8, stems)) {
    if (!inRange(h) || near(h)) continue;
    // a head is about a space tall; a single beam is only half that
    const height = Math.max(...[-4, -2, 0, 2, 4].map(dx => run(h.x + dx, h.y)));
    if (joinsStems(h)) continue;
    const a = stemFor(h, stems, 1, .72);
    // (beside a head along a stem, a thick staff line is not counted as its width)
    const wide = d => span(h.x, h.y + d, !a && lines.rows.some(r => Math.abs(r - h.y - d) < lines.thick / 2 + 1.5) && chordStem(h, stems) ? clean : ink);
    if (height < SP * .5 || height < SP * .75 && Math.max(wide(-3), wide(3)) > SP * 1.5) continue;
    if (a) add(h, { ...a, filled: true });
    else { const s = chordStem(h, stems); if (s) members.push([h, { stem: s, dir: null, filled: true }]); }
  }
  for (const [h, props] of members) if (!near(h) && belongs(h, props.stem)) add(h, props);

  // thin outlines of hollow heads fade out on small scans too: close them with the lighter mask
  const { filled, ovals, holes } = fillHoles(light, w);
  /** Centre x of the hole(s) inside a blob, or null if it has none. `least`: their area, in squares of a space. */
  const holeAt = (h, least = .07) => {
    const hs = holes.filter(o => Math.abs((o.x0 + o.x1) / 2 - h.x) < SP * .5 && Math.abs((o.y0 + o.y1) / 2 - h.y) < SP * .55);
    const area = hs.reduce((s, o) => s + o.px.length, 0);
    return area > SP * SP * least ? hs.reduce((s, o) => s + (o.x0 + o.x1) / 2 * o.px.length, 0) / area : null;
  };
  const hollowMask = erode(filled, w, ellipse(.43, .29, -22), 3), broad = [];
  for (const h of headBlobs(hollowMask, w, 1.5, .85, stems)) {
    const centre = holeAt(h);
    if (!inRange(h) || near(h, 1)) continue;
    if (centre === null) {
      // a ledger line through a head of a chord leaves two slivers of its hole
      const s = holes.filter(o => Math.abs((o.x0 + o.x1) / 2 - h.x) < SP * .5 && Math.abs((o.y0 + o.y1) / 2 - h.y) < SP * .55).length > 1 && holeAt(h, .05) !== null && chordStem(h, stems);
      if (s) hollow.push([h, s]);
      continue;
    }
    const a = stemFor(h, stems, 1);
    if (a) { add(h, { ...a, filled: false }); continue; }
    const s = chordStem(h, stems);
    if (s) { hollow.push([h, s]); continue; }
    // whole note: no stem anywhere near, thick left and right walls
    if (stems.some(s => Math.abs(s.x - h.x) < SP * 1.1 && s.y1 - s.y0 > SP * 2.3 && s.y0 < h.y + SP && s.y1 > h.y - SP)) continue;
    const wall = (a, b) => count(clean, w, centre + a * SP, centre + b * SP, h.y - SP * .15, h.y + SP * .15);
    // (a printed accidental, seen as an upright stroke, may stand close on the left)
    const signed = stems.some(s => s.x < centre - SP * .8 && s.x > centre - SP * 2.2 && s.y1 - s.y0 > SP * 1.6 && s.y1 - s.y0 < SP * 3.2 && s.y0 < h.y && s.y1 > h.y);
    if (wall(-.75, -.4) > .5 && wall(.4, .75) > .5 && (signed || wall(-1.3, -1.05) < .3) && wall(1.05, 1.3) < .3) add(h, { filled: false, whole: true });
    else if (wall(-.75, -.4) > .5 && wall(.4, .75) > .5) broad.push(h);
  }
  // two whole notes a second apart stand side by side: each is the other's neighbour
  for (const a of broad) for (const b of broad) {
    if (b.x - a.x < SP * .9 || b.x - a.x > SP * 1.7 || Math.abs(Math.abs(a.y - b.y) - SP / 2) > SP * .2) continue;
    for (const h of [a, b]) if (!heads.some(o => Math.hypot(o.x - h.x, o.y - h.y) < SP * .5)) add(h, { filled: false, whole: true });
  }

  // a chord member only if that stem ends in a hollow head; otherwise the "stem" may be a barline
  for (const [h, s] of hollow) if (!near(h, 1) && heads.some(o => !o.filled && o.dir && o.stem === s) && belongs(h, s)) add(h, { stem: s, dir: null, filled: false });

  // half notes hidden in a blob with what stands before them: look again with the oval holes alone filled
  // (also on the normal mask: in a very small picture the lighter one closes the holes up)
  const firm = fillHoles(ink, w);
  const inside = (list, h) => list.some(o => Math.abs((o.x0 + o.x1) / 2 - h.x) < SP * .5 && Math.abs((o.y0 + o.y1) / 2 - h.y) < SP * .55 && o.px.length > SP * SP * .07);
  for (const h of [ovals, firm.ovals].flatMap(mask => headBlobs(erode(mask, w, ellipse(.43, .29, -22), 3), w, 1.5, .85))) {
    if (!inRange(h) || near(h, 1) || !inside(holes, h) && !inside(firm.holes, h)) continue;
    const a = stemFor(h, stems, 1);
    if (a) add(h, { ...a, filled: false });
  }

  // cue-size heads (introductions printed small)
  for (const h of headBlobs(erode(ink, w, ellipse(.29, .2, -22), 1), w, .9, .65)) {
    if (!inRange(h) || near(h, .9)) continue;
    const a = stemFor(h, stems, .68);
    if (!a || a.len > SP * 5) continue;
    // a cue head is compact: little ink beside it on the free side and above/below
    const side = a.dir === 'up' ? -1 : 1;
    if (count(clean, w, h.x + side * SP * .65 - 2, h.x + side * SP * .65 + 2, h.y - 3, h.y + 3) > .4) continue;
    if (count(clean, w, h.x - 2, h.x + 3, h.y + side * SP * .62 - 1, h.y + side * SP * .62 + 2) > .4) continue;
    add(h, { ...a, filled: true, size: .68 });
  }
  // every beamed stem has a head at its free end: look there again, and report it if there is none
  const headless = [];
  for (const { a, b } of beams) for (const t of [a, b]) {
    const s = t.stem, up = t.into === 1, end = up ? s.y1 : s.y0;
    if (Math.abs(end - t.y) < SP * 2.1) continue;
    const x = s.x + (up ? -.55 : .55) * SP, y = end + (up ? -.1 : .1) * SP;
    if (heads.some(h => Math.abs(h.x - s.x) < SP && Math.abs(h.y - end) < SP * .9) || headless.some(o => o.stem === s)) continue;
    const h = { x, y };
    if (count(ink, w, x - SP * .3, x + SP * .3, y - SP * .25, y + SP * .25) > .8 && inRange(h) && !near(h)) add(h, { stem: s, dir: up ? 'up' : 'down', len: Math.abs(end - t.y), filled: true });
    else headless.push({ x: s.x, stem: s });
  }
  // seconds: a head on the other side of the stem, half a space from one on the usual side
  for (const h of heads.filter(h => h.stem && h.size === 1)) for (const d of [-SP / 2, SP / 2]) {
    const s = h.stem, x = 2 * s.x - h.x, y = h.y + d, mask = h.filled ? solidMask : hollowMask;
    if (y < s.y0 - SP * .3 || y > s.y1 + SP * .6 || heads.some(o => Math.abs(o.x - x) < SP * .5 && Math.abs(o.y - y) < SP * .35)) continue;
    let n = 0, sx = 0, sy = 0;
    for (let v = Math.round(y - SP * .2); v <= y + SP * .2; v++) for (let u = Math.round(x - SP * .25); u <= x + SP * .25; u++) if (mask[v * w + u]) { n++; sx += u; sy += v; }
    if (!n) continue;
    const second = { x: sx / n, y: sy / n };
    if (inRange(second) && belongs(second, s) && (h.filled || holeAt(second) !== null)) add(second, { stem: s, dir: null, filled: h.filled });
  }
  // what may be one more head along the stem of a note, too unclear to be taken for one
  const unclear = [];
  for (const h of heads) {
    if (!h.dir || h.size < 1) continue;
    const s = h.stem, tip = h.dir === 'up' ? s.y0 : s.y1, way = Math.sign(tip - h.y);
    for (let y = h.y + way * SP; (tip - y) * way > SP * 1.9; y += way * SP / 2) {
      if (heads.some(o => Math.abs(o.x - h.x) < SP * 1.4 && Math.abs(o.y - y) < SP * .8)) continue;
      let on = 0, all = 0;
      for (const [u, v] of ellipse(.43, .29, -22)) { all++; on += clean[Math.round(y + v) * w + Math.round(h.x + u)]; }
      if (h.filled ? on > all * .8 : holeAt({ x: h.x, y }) !== null && on > all * .35) { unclear.push({ x: h.x }); break; }
    }
  }
  // only a bar that really carries notes is a beam worth reporting (lyrics and chord diagrams have bars too)
  const owns = s => heads.some(h => h.stem && Math.abs(h.stem.x - s.x) < 4);
  const reported = headless.filter(d => beams.some(({ a, b }) => (a.stem === d.stem && owns(b.stem)) || (b.stem === d.stem && owns(a.stem))));
  // A stem carries heads at one end only. What looks like a head at the other end is a flag or the beam.
  // (a head met along a stem, not at its end, is a chord member: it rules nothing out)
  const solid = heads.filter(h => h.filled && h.size === 1 && h.stem && h.dir);
  const width = h => Math.min(span(h.x, h.y - 4), span(h.x, h.y + 4));
  const real = heads.filter(h => {
    if (!h.stem) return true;
    const others = solid.filter(o => o !== h && Math.abs(o.stem.x - h.stem.x) < 4 && Math.abs(o.y - h.y) > SP * (h.filled ? 1.1 : .6) && o.stem.y0 < h.stem.y1 && h.stem.y0 < o.stem.y1);
    if (!others.length) return true;
    // a head along the stem, well short of its tip, is a note of the chord and no flag or beam
    if (!h.dir && h.filled && others.every(o => Math.abs(h.y - (o.dir === 'up' ? h.stem.y0 : h.stem.y1)) > SP * 1.7)) return true;
    if (!h.filled || h.size < 1) return false;
    return others.every(o => width(h) <= width(o));
  });
  return { heads: real, stems, holes, headless: reported, unclear };
}

/* ---------- beams, flags, dots ---------- */

/** Number of beams or flags at the far end of a stem. */
export function beamsAt(clean, w, head, heads) {
  const s = head.stem, up = head.dir === 'up', tip = up ? s.y0 : s.y1, dir = up ? 1 : -1;
  const reach = Math.min(Math.abs(tip - head.y) - SP * .75 * head.size, SP * 2.1);
  const minT = SP * .27 * head.size;
  const counts = [];
  for (const side of [-1, 1]) {
    const found = [];
    for (const off of [3, 5, 7]) {
      const x = Math.round(side < 0 ? s.xa - off : s.xb + off);
      let run = 0, n = 0, gapped = 0, past = 0;
      // the tip is the outer edge of a flag or beam: ink lying mostly past it is print under or over the note
      const within = () => past <= run / 2;
      for (let k = -5; k <= reach; k++) {
        const y = Math.round(tip + dir * k);
        const on = y >= 0 && y < HEIGHT && clean[y * w + x];
        if (on) { run++; gapped = 0; if (k < -1) past++; } else {
          if (run >= minT && within()) n += run > SP * 1.45 * head.size ? 3 : run > SP * .88 * head.size ? 2 : 1;
          run = 0; gapped++; past = 0;
        }
      }
      if (run >= minT && run < SP * .9 && within()) n++;
      found.push(n);
    }
    // a flag or beam starts at the stem: nothing right beside it means lettering a little further off
    const beside = found[0];
    found.sort((a, b) => a - b);
    counts.push(beside ? found[1] : 0);
  }
  return Math.min(3, Math.max(...counts));
}

/** Augmentation dots right of a symbol. */
export function dotsAt(blobs, x, y) {
  return Math.min(2, blobs.filter(b => {
    const bw = b.x1 - b.x0, bh = b.y1 - b.y0, cx = (b.x0 + b.x1) / 2, cy = (b.y0 + b.y1) / 2;
    return bw >= SP * .18 && bw <= SP * .55 && bh >= SP * .18 && bh <= SP * .55 && b.area > bw * bh * .6 &&
      cx - x > SP * .8 && cx - x < SP * 2 && cy - y < SP * .3 && cy - y > -SP * .75;
  }).length);
}

/* ---------- accidentals ---------- */

/** Classify a component as sharp, flat or natural; null if it is none of them. */
export function accidental(clean, w, b, scale = 1) {
  const S = SP * scale;
  const bw = b.x1 - b.x0, bh = b.y1 - b.y0;
  if (bh < S * 1.6 || bh > S * 3.4 || bw < S * .4 || bw > S * 1.35) return null;
  const cols = [];
  for (let x = b.x0; x < b.x1; x++) {
    let run = 0, best = 0, bestEnd = 0, gap = 0;
    for (let y = b.y0; y < b.y1; y++) {
      if (clean[y * w + x]) { run += 1 + gap; gap = 0; if (run > best) { best = run; bestEnd = y + 1; } } else if (run && gap < 3) gap++; else { run = 0; gap = 0; }
    }
    if (best > Math.max(S * 1.25, bh * .6)) cols.push({ x, top: bestEnd - best, bottom: bestEnd, len: best });
  }
  const strokes = [];
  for (const c of cols) {
    const s = strokes[strokes.length - 1];
    if (s && c.x - s.xb <= 1) { s.xb = c.x; s.top = Math.min(s.top, c.top); s.bottom = Math.max(s.bottom, c.bottom); } else strokes.push({ xa: c.x, xb: c.x, top: c.top, bottom: c.bottom });
  }
  const fill = b.area / (bw * bh);
  if (strokes.length === 1) {
    const s = strokes[0];
    if (s.xa - b.x0 > bw * .3 || bh < S * 1.9) return null;
    // flat: bowl in the lower half, nothing right of the stem near the top
    const lower = count(clean, w, s.xb + 2, b.x1, b.y0 + bh * .5, b.y1), upper = count(clean, w, s.xb + 2, b.x1, b.y0, b.y0 + bh * .3);
    return lower > .2 && upper < .15 ? { type: 'b', y: b.y1 - S * .55 } : null;
  }
  if (strokes.length === 2 && bh >= S * 2) {
    const [l, r] = strokes, y = (b.y0 + b.y1) / 2;
    if (fill < .25 || fill > .75) return null;
    if (r.top - l.top > S * .35 && r.bottom - l.bottom > S * .35) return { type: 'n', y };
    if (l.xa - b.x0 >= 2 && b.x1 - 1 - r.xb >= 2) return { type: '#', y };
    return { type: 'n', y };
  }
  return null;
}

/* ---------- rests ---------- */

export function blockRests(ink, w, lines, from) {
  const out = [], [, l2, l3] = lines.rows.map(Math.round);
  const scan = (ya, yb, beyond, type, y, min, max) => {
    let start = -1;
    for (let x = Math.max(0, from | 0); x <= w; x++) {
      const on = x < w && count(ink, w, x, x + 1, ya, yb + 1) === 1;
      if (on && start < 0) start = x;
      if (!on && start >= 0) {
        const len = x - start;
        const mid = (start + x) / 2;
        if (len > SP * min && len < SP * max && count(ink, w, start, x, beyond, beyond + 2) < .25 &&
          count(ink, w, start - 5, start - 2, ya + 1, yb) < .5 && count(ink, w, x + 2, x + 5, ya + 1, yb) < .5 &&
          // a rest of full size passes for a cue-size one too: count it once
          !out.some(o => o.type === type && Math.abs(o.x - mid) < SP)) out.push({ x: mid, y, type });
        start = -1;
      }
    }
  };
  const t = Math.ceil(lines.thick / 2) + 1;
  // full-size rests first, then the narrower, lower blocks of cue-size print
  for (const [height, min, max] of [[.35, .85, 1.7], [.22, .55, 1.2]]) {
    const h = Math.round(SP * height);
    scan(l2 + t, l2 + t + h - 2, l2 + Math.round(SP * .72), 'w', l2 + SP / 2, min, max);
    scan(l3 - t - h + 2, l3 - t, l3 - Math.round(SP * .72), 'h', l3 - SP / 2, min, max);
  }
  return out;
}

/** Rhythm slash: a thick rising stroke. */
export function isSlash(clean, w, b) {
  const bw = b.x1 - b.x0, bh = b.y1 - b.y0;
  if (bh < SP * 1.5 || bh > SP * 2.6 || bw < SP * 1.1 || bw > SP * 2.6) return false;
  const centres = [];
  for (let y = b.y0; y < b.y1; y++) {
    let n = 0, s = 0;
    for (let x = b.x0; x < b.x1; x++) if (clean[y * w + x]) { n++; s += x; }
    if (!n) continue;
    if (n > bw * .7) return false;
    centres.push(s / n);
  }
  const k = centres.length >> 2;
  return centres.length > SP && centres[k] - centres[centres.length - 1 - k] > bw * .25 && centres[centres.length >> 1] > centres[centres.length - 1 - k] && b.area > bw * bh * .2 && b.area < bw * bh * .55;
}

const widestRun = (clean, w, b, y) => { let run = 0, best = 0; for (let x = b.x0; x < b.x1; x++) { run = clean[y * w + x] ? run + 1 : 0; best = Math.max(best, run); } return best; };

/** How many thick knobs stand one above another: the two hooks of a sixteenth rest. */
function heavyParts(clean, w, b) {
  let parts = 0, rows = 0;
  for (let y = b.y0; y <= b.y1; y++) {
    if (y < b.y1 && widestRun(clean, w, b, y) >= SP * .45) rows++; else { if (rows >= SP * .2) parts++; rows = 0; }
  }
  return parts;
}

/** Quarter, eighth or sixteenth rest from a component's shape, standing about height `mid`. */
export function restType(clean, w, b, mid = MID) {
  const bw = b.x1 - b.x0, bh = b.y1 - b.y0, cy = (b.y0 + b.y1) / 2;
  if (bw < SP * .5 || bw > SP * 1.5 || bh < SP * 1.25 || bh > SP * 3.5 || Math.abs(cy - mid) > SP * 1.1) return null;
  const fill = b.area / (bw * bh);
  if (fill < .18 || fill > .65) return null;
  const at = (xa, xb, ya, yb) => count(clean, w, b.x0 + xa * bw, b.x0 + xb * bw, b.y0 + ya * bh, b.y0 + yb * bh);
  if (bh < SP * 2.2) {
    // eighth rest: blob top-left, thin tail going down-left
    if (at(0, .45, 0, .35) > .4 && at(.7, 1, .65, 1) < .2 && at(0, 1, .65, 1) > .08 && b.y0 > mid - SP * 1.4) return 'e';
    // quarter rest printed cue size: narrow zigzag, centred, with ink along its whole height
    return bh > SP * 1.75 && bw < SP * .95 && Math.abs(cy - mid) < SP * .4 && at(0, 1, .4, .6) > .25 && at(0, 1, .8, 1) > .15 ? 'q' : null;
  }
  // sixteenth rest: two separate dots on the left, then only the thin tail
  const dots = heavyParts(clean, w, b), widest = y => widestRun(clean, w, b, y);
  let tail = 0;
  for (let y = Math.round(b.y1 - bh * .22); y < b.y1; y++) tail = Math.max(tail, widest(y));
  if (dots === 2 && tail < SP * .35) return 's';
  // an eighth rest of a face with a long tail: as tall as a sixteenth, with a single dot
  if (dots === 1 && tail < SP * .35 && bh < SP * 2.6 && fill < .32 && b.y0 > mid - SP * 1.4 && at(0, .45, 0, .35) > .3 && at(.7, 1, .65, 1) < .2) return 'e';
  if (bh > SP * 2.5 && at(.0, 1, .4, .6) > .25 && at(0, 1, .8, 1) > .12) return 'q';
  return null;
}

/** Pieces standing one over another, put together again: a thin symbol comes apart where lines are taken out. */
export function joinPieces(blobs) {
  const out = [];
  for (const b of [...blobs].sort((a, b) => a.y0 - b.y0)) {
    const a = out.find(a => b.y0 - a.y1 >= 0 && b.y0 - a.y1 <= SP * .5 && b.x0 < a.x1 && a.x0 < b.x1 && Math.max(a.x1, b.x1) - Math.min(a.x0, b.x0) < SP * 1.5);
    if (a) Object.assign(a, { x0: Math.min(a.x0, b.x0), x1: Math.max(a.x1, b.x1), y1: b.y1, area: a.area + b.area, pieces: a.pieces + 1 });
    else out.push({ x0: b.x0, x1: b.x1, y0: b.y0, y1: b.y1, area: b.area, pieces: 1 });
  }
  return out;
}

/**
 * Rests moved off the staff, as the two voices of one staff have them: [{ x, dur, dots, above }]. Half and
 * whole rests sit on or hang from a ledger line of their own.
 */
export function voiceRests(clean, w, blobs, from) {
  return joinPieces(blobs.filter(b => b.x0 >= from)).flatMap(b => {
    const y = (b.y0 + b.y1) / 2, bw = b.x1 - b.x0, bh = b.y1 - b.y0;
    if (y > TOP && y < BOTTOM || y < TOP - SP * 3.5 || y > BOTTOM + SP * 3.5) return [];
    let dur = restType(clean, w, b, y);
    // (small print: shorter than a sixteenth rest of full size)
    if (!dur && bh > SP * 1.6 && bh < SP * 2.6 && bw < SP * 1.2 && heavyParts(clean, w, b) === 2) dur = 's';
    if (!dur && bw >= SP * .9 && bw <= SP * 2.4 && bh >= SP * .3 && bh <= SP * .8 && b.area > bw * bh * .55) {
      const rows = (ya, yb) => count(clean, w, b.x0, b.x1, ya, yb);
      dur = rows(b.y1 - 2, b.y1) > rows(b.y0, b.y0 + 2) ? 'h' : 'w';
    }
    return dur ? [{ kind: 'rest', x: (b.x0 + b.x1) / 2, y, dur, dots: dotsAt(blobs, b.x1 - SP * .5, y - SP * .3), above: y < MID }] : [];
  });
}

/** Digit of a time signature. */
export function digit(clean, w, b) {
  const bw = b.x1 - b.x0, bh = b.y1 - b.y0;
  const at = (xa, xb, ya, yb) => count(clean, w, b.x0 + xa * bw, b.x0 + xb * bw, b.y0 + ya * bh, b.y0 + yb * bh);
  // holes
  const W = bw + 2, H = bh + 2, seen = new Uint8Array(W * H), holes = [];
  const ink = (x, y) => x > 0 && y > 0 && x <= bw && y <= bh && clean[(b.y0 + y - 1) * w + b.x0 + x - 1];
  for (let i = 0; i < W * H; i++) {
    if (seen[i] || ink(i % W, (i / W) | 0)) continue;
    const st = [i]; seen[i] = 1; let n = 0, sy = 0, open = false;
    while (st.length) {
      const p = st.pop(), x = p % W, y = (p / W) | 0; n++; sy += y;
      if (!x || !y || x === W - 1 || y === H - 1) open = true;
      for (const [X, Y] of [[x + 1, y], [x - 1, y], [x, y + 1], [x, y - 1]]) if (X >= 0 && Y >= 0 && X < W && Y < H && !seen[Y * W + X] && !ink(X, Y)) { seen[Y * W + X] = 1; st.push(Y * W + X); }
    }
    if (!open && n > 6) holes.push(sy / n / H);
  }
  // 4: one upright stroke over the whole height and nothing at the bottom left
  let upright = 0;
  for (let x = Math.round(b.x0 + bw * .45); x < b.x0 + bw * .9; x++) upright = Math.max(upright, count(clean, w, x, x + 1, b.y0, b.y1));
  if (holes.length >= 2) return 8; // a 4 has at most one hole
  if (upright > .85 && at(0, .3, .85, 1) < .2) return 4;
  let bottomBar = 0;
  for (let y = Math.round(b.y1 - bh * .22); y < b.y1; y++) bottomBar = Math.max(bottomBar, count(clean, w, b.x0, b.x1, y, y + 1));
  if (holes.length === 1 && holes[0] > .55) return 6;
  // a 6 whose loop is opened by line removal still has its solid left side; a 3 is open there
  if (at(0, .35, .28, .46) > .45 && at(0, .35, .6, .8) > .5) return 6;
  if (bottomBar > .75 && at(.72, 1, .62, .76) < .35) return 2;
  return 3;
}
