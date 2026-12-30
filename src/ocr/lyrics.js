// Characters → notes. Pure.
import { isHan, toTraditional } from './chars.js';

const SURE = .97;

/** Which character of the line's reading stands in which box: order-keeping, by position. */
export function pairUp(line, boxes, size) {
  const han = line.filter(o => isHan(o.c));
  const n = han.length, m = boxes.length;
  const cost = Array.from({ length: n + 1 }, () => new Float64Array(m + 1));
  const gap = (i, j) => { const d = Math.abs(han[i].x - (boxes[j].x0 + boxes[j].x1) / 2) / size; return d < .9 ? d : Infinity; };
  for (let i = 0; i <= n; i++) for (let j = 0; j <= m; j++) {
    cost[i][j] = !i || !j ? i + j : Math.min(cost[i - 1][j] + 1, cost[i][j - 1] + 1, cost[i - 1][j - 1] + gap(i - 1, j - 1));
  }
  const partner = new Array(m).fill(null);
  for (let i = n, j = m; i && j;) {
    if (cost[i][j] === cost[i - 1][j - 1] + gap(i - 1, j - 1)) partner[--j] = han[--i];
    else if (cost[i][j] === cost[i - 1][j] + 1) i--;
    else j--;
  }
  return partner;
}

/** Is the line's reading of a box good enough to do without reading the character alone? */
export const needsSecondLook = other => !other || other.conf < SURE;

/**
 * One reading of a phrase out of two: the whole line and the single characters.
 * line: [{ c, x, conf }]; singles: [{ x0, x1, read: [{ c, conf }] }]; size: character size.
 * -> [{ c, x, conf, doubt, seen? }] Chinese characters only, punctuation appended to the one before.
 */
export function combine(line, singles, size) {
  const han = line.filter(o => isHan(o.c)), partner = pairUp(line, singles, size), used = new Set(partner);

  const out = [];
  singles.forEach((box, j) => {
    const own = box.read.filter(o => isHan(o.c)), other = partner[j], x = (box.x0 + box.x1) / 2;
    if (own.length > 1) { // two characters that touch
      own.forEach((o, k) => out.push({ c: o.c, x: box.x0 + (box.x1 - box.x0) * (k + .5) / own.length, conf: o.conf, doubt: o.conf < .6 }));
      return;
    }
    const a = own[0];
    // brackets and the like are tall but narrow; no character is, unless the line saw one there
    if (!other && box.x1 - box.x0 < size * .45) return;
    if (!box.read.length && other && !needsSecondLook(other)) { out.push({ c: other.c, x, conf: other.conf, doubt: false }); return; }
    if (!a && !other) {
      if (box.flat) out.push({ c: '一', x, conf: .8, doubt: false });
      return;
    }
    // a box read as something else entirely (a letter, a sign) only counts if the line saw Chinese there
    if (!a && box.read.length && other.conf < .5 && box.read[0].conf > .9) return;
    const agreed = !!a && !!other && toTraditional(a.c) === toTraditional(other.c);
    const best = !a ? other : !other ? a : agreed ? { c: a.conf >= other.conf ? a.c : other.c, conf: Math.max(a.conf, other.conf) } : a.conf >= other.conf ? a : other;
    const seen = [a, other].find(o => o?.c === best.c && o.seen)?.seen;
    out.push({ c: best.c, x, conf: best.conf, ...seen && { seen }, doubt: !agreed && best.conf < (a && other ? .85 : .6) });
  });
  for (const o of han) {
    if (!used.has(o) && o.conf > .8 && !out.some(p => Math.abs(p.x - o.x) < size * .6)) out.push({ c: o.c, x: o.x, conf: o.conf, doubt: false });
  }
  out.sort((a, b) => a.x - b.x);

  for (const o of line) {
    if (!/\p{P}|~|～/u.test(o.c)) continue;
    const before = out.filter(p => p.x < o.x + size * .15).at(-1);
    if (before && o.x - before.x < size * 2 && before.c.length < 3 && !/["'“”‘’()（）\[\]【】《》]/.test(o.c)) before.c += fullWidth(o.c);
  }
  return out;
}

const fullWidth = c => ({ ',': '，', ';': '；', ':': '：', '?': '？', '!': '！', '.': '。', '﹐': '，', '､': '、', '｡': '。' })[c] ?? c;

/** The notes of a system that can carry a syllable: [{ m, n, x, later }] (later: not the first note of a slur). */
export function sungNotes(measures) {
  const out = [];
  let tied = false, slurred = false;
  for (const measure of measures) {
    measure.notes.split(/\s+/).filter(Boolean).forEach((token, n) => {
      const [, pitch, marks] = /^([^/]+)\/[whqest]\.{0,2}(?:\*3)?([~()]*)$/.exec(token) ?? [];
      const continued = tied;
      tied = !!marks?.includes('~');
      const later = slurred;
      if (marks?.includes(')')) slurred = false;
      if (marks?.includes('(')) slurred = true;
      if (!pitch || pitch === '0' || pitch === 'X' || continued || measure.xs[n] === undefined) return;
      out.push({ m: measure.index, n, x: measure.xs[n], later });
    });
  }
  return out;
}

/**
 * Best order-keeping assignment of one row of characters to the notes of its system.
 * -> [{ note, char }] with note null for a character that fits nowhere.
 */
export function alignRow(chars, notes, unit) {
  const n = chars.length, m = notes.length, SKIP_CHAR = 3.5, SKIP_NOTE = .08;
  const price = (i, j) => {
    const d = Math.abs(chars[i].x - notes[j].x) / unit;
    return d > 4 ? Infinity : d + (notes[j].later ? 1.2 : 0);
  };
  const cost = Array.from({ length: n + 1 }, () => new Float64Array(m + 1));
  for (let i = 0; i <= n; i++) for (let j = 0; j <= m; j++) {
    if (!i) cost[i][j] = j * SKIP_NOTE;
    else if (!j) cost[i][j] = i * SKIP_CHAR;
    else cost[i][j] = Math.min(cost[i - 1][j - 1] + price(i - 1, j - 1), cost[i][j - 1] + SKIP_NOTE, cost[i - 1][j] + SKIP_CHAR);
  }
  const out = [];
  for (let i = n, j = m; i;) {
    if (j && cost[i][j] === cost[i - 1][j - 1] + price(i - 1, j - 1)) out.push({ char: chars[--i], note: notes[--j] });
    else if (j && cost[i][j] === cost[i][j - 1] + SKIP_NOTE) j--;
    else out.push({ char: chars[--i], note: null });
  }
  return out.reverse();
}
