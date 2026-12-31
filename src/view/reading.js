// 看譜: one song on screen, large, for reading at arm's length while playing. It is drawn by the same
// engravers as the printed sheet, but the lines are chosen for the screen and the signs keep a readable
// size: a crowded bar gets a line to itself, one too long even for that is shrunk alone, and only a bar
// that would become unreadable widens the sheet.
import { engrave, el, place } from './engrave.js';
import { endingSpans } from './playback.js';
import { engraveJianpu } from './jianpu.js';
import { noteBeats, expectedBeats } from '../core/score.js';

const NARROW = 600;   // below this width it is a phone
const MARGIN = 15;    // around the music, in engraving units (staff space = 10); a tie carried over a line needs 13
const LINE_GAP = 16;  // between lines
const TAG_GAP = 8;    // air around the section tags
const KEEP = .6;      // the least stretch of the note spacing at which bars share a line
const ALONE = .4;     // and for a bar with a line to itself, before the sheet is widened (nothing overlaps at any stretch)

/*
 * Screen px per engraving unit. A phone reads at `size` (lyrics and chords 16 px) and only a tall song goes
 * down, at most to `min` (14 px). 簡譜, whose signs are small for their lines, then grows on a phone to as much
 * as `max` (digits 33 px, lyrics 24, chords 22) where the lines stay the same. Wider screens take from
 * `min` (20 px, jianpu digits 26, staff 36) to `max`. `floor` (11 px) is how small a single line that is
 * too long may get.
 */
export const SCALES = {
  staff: { narrow: { size: .85, min: .74 }, wide: { min: 1.06, max: 1.3 }, floor: .58 },
  jianpu: { narrow: { size: .77, min: .67, max: 1.05 }, wide: { min: .96, max: 1.25 }, floor: .53 },
};
const TALL = 640;     // a phone song taller than this (px) may be set smaller ...
const SAVES = .85;    // ... if that leaves at most this much of its height

/**
 * Lines on a wide screen: at most `perLine` bars (a pickup bar comes free), fewer when they would not fit
 * uncrowded. The score's own line breaks also end a line.
 */
function wideLines(pms, { fits, perLine, bars }) {
  const segments = [];
  for (const pm of pms) {
    if (!segments.length || pm.measure.newSystem) segments.push([]);
    segments.at(-1).push(pm);
  }
  return segments.flatMap(segment => {
    const greedy = cap => {
      const lines = [];
      for (const pm of segment) {
        const next = [...(lines.at(-1) ?? []), pm];
        if (next.length > 1 && bars(next) <= cap && fits(next)) lines[lines.length - 1] = next;
        else lines.push([pm]);
      }
      return lines;
    };
    const full = greedy(perLine);
    // 3+2 rather than 4+1, when that takes no extra line.
    const even = greedy(Math.min(perLine, Math.ceil(segment.length / full.length)));
    return even.length === full.length ? even : full;
  });
}

/*
 * Lines on a phone, which ignores the printed breaks. Of all ways to cut the bars, the best by, in turn:
 * the pickup not left by itself, first and second endings together, the fewest lines, and the most sections
 * starting a line (so a section starts mid-line only where a new line would leave a bar by itself).
 */
function narrowLines(pms, { fits, perLine, bars, pickup, spans }) {
  const tags = new Set(); // bars that should start a line: sections of more than one bar
  pms.forEach((pm, i) => {
    if (pm.tag && i > (pickup ? 1 : 0) && i + 1 < pms.length && !pms[i + 1].tag) tags.add(i);
  });
  const together = new Set(); // bars that should not: they would part an ending from the one before
  spans.forEach((s, k) => {
    const before = spans[k - 1];
    if (s.n > 1 && before?.to === s.from - 1) for (let i = before.from + 1; i <= s.from; i++) together.add(i);
  });
  const less = (a, b) => {
    const k = a.findIndex((v, n) => v !== b[n]);
    return k >= 0 && a[k] < b[k];
  };
  const best = [];
  best[pms.length] = { score: [0, 0, 0, 0], lines: [] };
  for (let i = pms.length - 1; i >= 0; i--) {
    for (let j = i + 1; j <= pms.length; j++) {
      const line = pms.slice(i, j);
      if (j > i + 1 && (bars(line) > perLine || !fits(line))) break;
      const rest = best[j];
      const score = [
        rest.score[0] + (pickup && i === 0 && j === 1 ? 1 : 0),
        rest.score[1] + (together.has(i) ? 1 : 0),
        rest.score[2] + 1,
        rest.score[3] - (tags.has(i) ? 1 : 0),
      ];
      // on a tie the longer line comes first
      if (!best[i] || !less(best[i].score, score)) best[i] = { score, lines: [line, ...rest.lines] };
    }
  }
  return best[0].lines;
}

function isPickup(score) {
  const first = score.measures[0];
  const beats = first?.notes.reduce((sum, note) => sum + (noteBeats(note) || 0), 0);
  return score.measures.length > 1 && beats > 0 && beats < expectedBeats(score, 0) - 1e-6;
}

/**
 * Choose the size and the lines for a sheet `width` px wide, without drawing:
 * {scale, width, height, systems} with `width` and `height` of the drawing in units; `width` is more than
 * `width / scale` only when a single bar cannot be read at any size that fits.
 */
export function readingLayout(score, { width, notation = 'staff' }) {
  const narrow = width < NARROW;
  const sizes = SCALES[notation === 'jianpu' ? 'jianpu' : 'staff'];
  const make = notation === 'jianpu' ? engraveJianpu : engrave;
  const pickup = isPickup(score);
  const spans = endingSpans(score.measures);
  const cut = narrow ? narrowLines : wideLines;
  const at = scale => {
    const inner = width / scale - MARGIN * 2;
    const lines = (pms, lineOf) => cut(pms, {
      pickup, spans, perLine: narrow ? 2 : 4,
      bars: list => list.length - (pickup && list[0].i === 0 ? 1 : 0),
      // a pickup and the bar it leads into may stand closer than two full bars
      fits: list => place(lineOf(list), pickup && list[0].i === 0 && list.length === 2 ? ALONE : KEEP).width <= inner,
    });
    const systems = make(score, { width: inner, fit: { gap: TAG_GAP, keep: ALONE, floor: sizes.floor / scale, lines } });
    const widest = Math.max(inner, ...systems.map(s => s.width));
    const height = systems.reduce((sum, s) => sum + s.height + LINE_GAP, LINE_GAP);
    return { scale, systems, height, width: widest + MARGIN * 2, wider: widest > inner + .5 };
  };

  if (narrow) {
    const { size, min, max = size } = sizes.narrow;
    const usual = at(size);
    const tall = usual.height * size;
    if (tall > TALL) {
      for (let k = 1; size - k * .01 > min - .001; k++) {
        const smaller = at(Math.round((size - k * .01) * 100) / 100);
        if (smaller.height * smaller.scale <= tall * SAVES) return smaller;
      }
    }
    const cuts = layout => JSON.stringify(layout.systems.map(s => s.measures));
    for (let k = 0; max - k * .02 > size + .001; k++) {
      const larger = at(Math.round((max - k * .02) * 100) / 100);
      if (!larger.wider && cuts(larger) === cuts(usual)) return larger;
    }
    return usual;
  }
  const { min, max } = sizes.wide;
  const smallest = at(min);
  if (smallest.wider) return smallest;
  for (let scale = max; scale > min; scale -= .05) {
    const larger = at(scale);
    if (!larger.wider && larger.systems.length <= smallest.systems.length) return larger;
  }
  return smallest;
}

/**
 * Draw the whole score into `host` as one SVG on white, `width` px wide (wider only for a bar that cannot
 * be set in it, and then `host` scrolls sideways). Returns {scale, width, height, measureBoxes} in px.
 */
export function renderReading(host, score, { width = host.clientWidth || 360, notation = 'staff' } = {}) {
  const VF = globalThis.Vex.Flow;
  const layout = readingLayout(score, { width, notation });
  const { scale, systems, height } = layout;
  const px = { width: layout.width * scale, height: height * scale };

  host.textContent = '';
  const renderer = new VF.Renderer(host, VF.Renderer.Backends.SVG);
  renderer.resize(px.width, px.height);
  const ctx = renderer.getContext();
  const svg = ctx.svg;
  svg.setAttribute('viewBox', `0 0 ${layout.width} ${height}`);
  svg.style.display = 'block';
  svg.style.background = '#fff';
  svg.style.maxWidth = 'none'; // a page style must not shrink a widened sheet
  host.style.overflowX = px.width > width + .5 ? 'auto' : '';
  el(svg, 'rect', { x: 0, y: 0, width: layout.width, height, fill: '#fff', stroke: 'none' });

  const measureBoxes = [];
  let y = LINE_GAP;
  for (const system of systems) {
    for (const b of system.draw(ctx, MARGIN, y).measureBoxes) {
      measureBoxes.push({ m: b.m, x: b.x * scale, y: b.y * scale, w: b.w * scale, h: b.h * scale });
    }
    y += system.height + LINE_GAP;
  }
  return { scale, ...px, measureBoxes };
}
