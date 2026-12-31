// Printable A4 pages (595 x 842 pt) as self-contained SVG.
import { engrave, el, addText, swipe, textWidth, SVGNS, TEXT_FONT, LATIN_FONT } from './engrave.js';
import { engraveJianpu } from './jianpu.js';
import { sectionRanges } from './playback.js';
import { colorOf } from '../core/sections.js';
import { parseCredits, upgradeScore } from '../core/credits.js';
import { keyAt } from '../core/score.js';

export const PAGE = { w: 595, h: 842 };
const MARGIN = 34;
// Engraving units -> points (staff height about 8 mm, jianpu digits about 4.4 mm high). The first
// is the normal size; a smaller one is only used when it saves a page.
const SCALES = { staff: [.56], jianpu: [.56, .52] };
// Between systems, points: the usual gap, then tighter ones used only when they save a page.
const GAPS = { staff: [7, 5, 3], jianpu: [13, 10, 7, 5] };
const ORDER = { size: 12.5, weight: 700, font: LATIN_FONT };
const TITLE_EN = { size: 13, weight: 700, font: `Arial,${TEXT_FONT}` };
const SMALL = { size: 9.5 };
const COPYRIGHT = { size: 8.5 };
const ENGRAVED = 'Re-engraved by GraceNoteScoreEditor';
const BASE = PAGE.h - 16;   // baseline of the lowest footer line and the date
const LEADING = 10.5;

export const defaultOrder = score => sectionRanges(score).map(r => r.tag).filter(Boolean);

/**
 * The compact 歌序 line: letters with a highlighter swipe of the section colour.
 * Wraps within maxWidth; returns the baseline of the last line used.
 */
export function orderLine(svg, x, y, order, maxWidth, style = ORDER) {
  const pad = style.size * .22, space = style.size * .55, leading = style.size * 1.45;
  let cx = x;
  for (const tag of order) {
    const w = textWidth(tag, style);
    if (cx > x && cx + w + pad * 2 > x + maxWidth) { cx = x; y += leading; }
    swipe(svg, cx, y - style.size * .78, w + pad * 2, style.size * .98, colorOf(tag));
    addText(svg, cx + pad, y, tag, style);
    cx += w + pad * 2 + space;
  }
  return y;
}

export function newPage() {
  const svg = document.createElementNS(SVGNS, 'svg');
  svg.setAttribute('xmlns', SVGNS);
  svg.setAttribute('viewBox', `0 0 ${PAGE.w} ${PAGE.h}`);
  svg.setAttribute('width', PAGE.w);
  svg.setAttribute('height', PAGE.h);
  el(svg, 'rect', { x: 0, y: 0, width: PAGE.w, height: PAGE.h, fill: '#fff', stroke: 'none' });
  return svg;
}

// Shrink text that would not fit.
export function fitted(svg, x, y, text, style, maxWidth, extra) {
  const w = textWidth(text, style);
  return addText(svg, x, y, text, w > maxWidth ? { ...style, size: style.size * maxWidth / w } : style, extra);
}

// Break text into lines no wider than max: at spaces, between Chinese characters, or inside an overlong word.
function wrap(text, style, max) {
  const lines = [];
  let line = '';
  for (const word of String(text).match(/[\u2e80-\u9fff\uff00-\uffef]|\s+|[^\s\u2e80-\u9fff\uff00-\uffef]+/g) ?? []) {
    if (line.trim() && textWidth((line + word).trimEnd(), style) > max) { lines.push(line.trim()); line = ''; }
    line += word;
    while (textWidth(line, style) > max && line.length > 1) {
      let n = line.length - 1;
      while (n > 1 && textWidth(line.slice(0, n), style) > max) n--;
      lines.push(line.slice(0, n));
      line = line.slice(n);
    }
  }
  if (line.trim()) lines.push(line.trim());
  return lines;
}

/*
 * Under the title of page 1: English title and subtitle centred, the translator at the left, lyricist and
 * composer at the right. The sides share the centred rows if nothing would touch, else they go below.
 * `y` is the title baseline; returns the last baseline used.
 */
function creditRows(svg, score, y) {
  const left = MARGIN, right = PAGE.w - MARGIN, width = right - left, mid = PAGE.w / 2;
  const centre = [];
  if (score.titleEn) centre.push({ text: score.titleEn, style: TITLE_EN, step: 17 });
  for (const text of score.subtitle ? wrap(score.subtitle, SMALL, width) : []) centre.push({ text, style: SMALL, step: 13 });

  const { lyricist, composer, translator, credits } = score;
  const names = lyricist && lyricist === composer ? [`詞曲：${lyricist}`]
    : [lyricist && `詞：${lyricist}`, composer && `曲：${composer}`];
  names.push(credits && parseCredits(credits).rest);
  const side = width * .47;
  const rightLines = names.filter(Boolean).flatMap(t => wrap(t, SMALL, side));
  const leftLines = translator ? wrap(`English Translation: ${translator}`, SMALL, side) : [];

  let cy = y;
  const rows = centre.map(c => ({ ...c, y: cy += c.step, w: Math.min(textWidth(c.text, c.style), width) }));
  const count = Math.max(leftLines.length, rightLines.length);
  // bottom-aligned with each other, next to the music
  const place = (lines, ys) => lines.map((text, k) => ({ text, y: ys[ys.length - lines.length + k], w: textWidth(text, SMALL) }));
  let ys = rows.map(r => r.y);
  while (ys.length < count) ys.push((ys.at(-1) ?? y + 4) + 13);
  let l = place(leftLines, ys), r = place(rightLines, ys);
  const touches = s => rows.some(c => Math.abs(c.y - s.y) < 11 && s.w + c.w / 2 + 10 > width / 2);
  if ([...l, ...r].some(touches)) {
    ys = Array.from({ length: count }, (_, k) => cy + 13 * (k + 1));
    l = place(leftLines, ys);
    r = place(rightLines, ys);
  }
  for (const c of rows) fitted(svg, mid, c.y, c.text, c.style, width, { 'text-anchor': 'middle' });
  for (const s of l) addText(svg, left, s.y, s.text, SMALL);
  for (const s of r) addText(svg, right, s.y, s.text, SMALL, { 'text-anchor': 'end' });
  return Math.max(cy, ...l.map(s => s.y), ...r.map(s => s.y));
}

// The copyright lines as entered, wrapped clear of the date.
const copyrightLines = score => score.copyright ? wrap(score.copyright, COPYRIGHT, PAGE.w - MARGIN * 2 - 130) : [];

function footer(svg, lines, dateLabel) {
  const centred = { 'text-anchor': 'middle' };
  lines.forEach((text, i) => addText(svg, PAGE.w / 2, BASE - LEADING * (lines.length - i), text, COPYRIGHT, { ...centred, 'font-style': 'italic' }));
  addText(svg, PAGE.w / 2, BASE, ENGRAVED, { size: 8 }, centred);
  if (dateLabel) addText(svg, PAGE.w - MARGIN, BASE, dateLabel, { size: 9 }, { 'text-anchor': 'end' });
}

function header(svg, score, { order, pageText, first, key = score.key, jianpu }) {
  const right = PAGE.w - MARGIN, width = right - MARGIN;
  const firstKey = keyAt(score, 0);
  const info = [jianpu ? `1=${key}` : `Key ${key}`];
  if (key === firstKey && score.originalKey && score.originalKey !== key) info.push(`原調 ${score.originalKey}`);
  if (score.tempo) info.push(`♩= ${score.tempo}`);
  const infoStyle = { size: 11, weight: 700, font: `Arial,${TEXT_FONT}` };
  const infoText = info.join('   ');
  addText(svg, right, 36, infoText, infoStyle, { 'text-anchor': 'end' });
  let y = orderLine(svg, MARGIN, 36, order, width - textWidth(infoText, infoStyle) - 18);

  y += 27;
  const title = [score.title || '未命名', pageText].filter(Boolean).join('  ');
  const titleStyle = { size: 19, weight: 700 };
  const titleW = textWidth(title, titleStyle), enW = score.titleEn ? textWidth(score.titleEn, SMALL) : 0;
  // later pages: the English title follows in small type if there is room
  if (!first && enW && titleW + 10 + enW <= width) {
    const x = (PAGE.w - titleW - 10 - enW) / 2;
    addText(svg, x, y, title, titleStyle);
    addText(svg, x + titleW + 10, y, score.titleEn, SMALL);
  } else fitted(svg, PAGE.w / 2, y, title, titleStyle, width, { 'text-anchor': 'middle' });
  if (first) y = creditRows(svg, score, y);
  return y + 10;
}

/** notation: 'staff' (五線譜) or 'jianpu' (簡譜). */
export function renderSheet(score, { order, dateLabel, pageLabel, originalKey, notation = 'staff' } = {}) {
  const jianpu = notation === 'jianpu';
  const VF = globalThis.Vex.Flow;
  const line = order?.length ? order : defaultOrder(score);
  const known = upgradeScore(score);
  const info = originalKey ? { ...known, originalKey } : known;
  const width = PAGE.w - MARGIN * 2;
  const legal = copyrightLines(info);
  const bottom = BASE - LEADING * legal.length - 9; // above the footer

  const pageKey = system => keyAt(score, system?.measures[0] ?? 0);
  // Paginate with a scratch page to learn the header height.
  const top = (first, key) => header(newPage(), info, { order: line, first, key, pageText: '9/9', jianpu });
  const paginate = (systems, scale, gap) => {
    const pages = [[]];
    let y = top(true, pageKey(systems[0]));
    for (const system of systems) {
      const h = system.height * scale;
      if (pages.at(-1).length && y + h > bottom) { pages.push([]); y = top(false, pageKey(system)); }
      pages.at(-1).push(system);
      y += h + gap;
    }
    return pages;
  };
  // Lines move a little closer, then get smaller, only when that saves a page.
  const kind = jianpu ? 'jianpu' : 'staff';
  let best;
  for (const scale of SCALES[kind]) {
    const systems = (jianpu ? engraveJianpu : engrave)(score, { width: width / scale });
    for (const gap of GAPS[kind]) {
      const pages = paginate(systems, scale, gap);
      if (!best || pages.length < best.pages.length) best = { pages, scale, gap };
    }
  }
  const { pages, scale, gap } = best;

  return pages.map((list, i) => {
    const holder = document.createElement('div');
    const renderer = new VF.Renderer(holder, VF.Renderer.Backends.SVG);
    renderer.resize(PAGE.w, PAGE.h);
    const ctx = renderer.getContext();
    const svg = ctx.svg;
    svg.setAttribute('xmlns', SVGNS);
    svg.setAttribute('viewBox', `0 0 ${PAGE.w} ${PAGE.h}`);
    el(svg, 'rect', { x: 0, y: 0, width: PAGE.w, height: PAGE.h, fill: '#fff', stroke: 'none' });
    const pageText = pages.length > 1 ? (pageLabel ? pageLabel(i + 1, pages.length) : `${i + 1}/${pages.length}`) : '';
    let cy = header(svg, info, { order: line, first: i === 0, key: pageKey(list[0]), pageText, jianpu });
    const body = ctx.openGroup();
    body.setAttribute('transform', `scale(${scale})`);
    for (const system of list) {
      system.draw(ctx, MARGIN / scale, cy / scale);
      cy += system.height * scale + gap;
    }
    ctx.closeGroup();
    footer(svg, legal, dateLabel);
    svg.remove();
    return svg;
  });
}
