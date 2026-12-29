// Printable A4 pages (595 x 842 pt) as self-contained SVG.
import { engrave, el, addText, swipe, textWidth, SVGNS, TEXT_FONT, LATIN_FONT } from './engrave.js';
import { sectionRanges } from './playback.js';
import { colorOf } from '../core/sections.js';

export const PAGE = { w: 595, h: 842 };
const MARGIN = 34;
const SCALE = .56;          // VexFlow units -> points: staff height about 8 mm
const GAP = 10;             // between systems, points
const ORDER = { size: 12.5, weight: 700, font: LATIN_FONT };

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

function header(svg, score, { order, pageText, first }) {
  const right = PAGE.w - MARGIN, width = right - MARGIN;
  const info = [`Key ${score.key}`];
  if (score.originalKey && score.originalKey !== score.key) info.push(`原調 ${score.originalKey}`);
  if (score.tempo) info.push(`♩= ${score.tempo}`);
  const infoStyle = { size: 11, weight: 700, font: `Arial,${TEXT_FONT}` };
  const infoText = info.join('   ');
  addText(svg, right, 36, infoText, infoStyle, { 'text-anchor': 'end' });
  let y = orderLine(svg, MARGIN, 36, order, width - textWidth(infoText, infoStyle) - 18);

  y += 27;
  const title = [score.title || '未命名', pageText].filter(Boolean).join('  ');
  fitted(svg, PAGE.w / 2, y, title, { size: 19, weight: 700 }, width, { 'text-anchor': 'middle' });
  if (first) {
    if (score.subtitle) fitted(svg, PAGE.w / 2, y += 15, score.subtitle, { size: 10.5 }, width, { 'text-anchor': 'middle' });
    const credits = Array.isArray(score.credits) ? score.credits.join('  ') : score.credits;
    if (credits) fitted(svg, right, y += 13, credits, { size: 9 }, width, { 'text-anchor': 'end' });
  }
  return y + 10;
}

export function renderSheet(score, { order, dateLabel, pageLabel, originalKey } = {}) {
  const VF = globalThis.Vex.Flow;
  const line = order?.length ? order : defaultOrder(score);
  const info = originalKey ? { ...score, originalKey } : score;
  const width = PAGE.w - MARGIN * 2;
  const systems = engrave(score, { width: width / SCALE });
  const bottom = PAGE.h - (dateLabel ? 40 : 28);

  // Paginate with a scratch page to learn the header height.
  const top = first => header(newPage(), info, { order: line, first, pageText: '9/9' });
  const pages = [[]];
  let y = top(true);
  for (const system of systems) {
    const h = system.height * SCALE;
    if (pages.at(-1).length && y + h > bottom) { pages.push([]); y = top(false); }
    pages.at(-1).push(system);
    y += h + GAP;
  }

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
    let cy = header(svg, info, { order: line, first: i === 0, pageText });
    const body = ctx.openGroup();
    body.setAttribute('transform', `scale(${SCALE})`);
    for (const system of list) {
      system.draw(ctx, MARGIN / SCALE, cy / SCALE);
      cy += system.height * SCALE + GAP;
    }
    ctx.closeGroup();
    if (dateLabel) addText(svg, PAGE.w - MARGIN, PAGE.h - 20, dateLabel, { size: 9 }, { 'text-anchor': 'end' });
    svg.remove();
    return svg;
  });
}
