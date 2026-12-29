// Editable, clickable score view.
import { engrave, el } from './engrave.js';

export function renderScore(host, score, { width = host.clientWidth || 900, scale = 1, selected = null, issues = new Set(), onPick, measuresPerLine } = {}) {
  const VF = globalThis.Vex.Flow;
  const margin = 16, gap = 18;
  const full = width / scale;
  const systems = engrave(score, { width: full - margin * 2, measuresPerLine });
  const height = systems.reduce((h, s) => h + s.height + gap, gap);

  host.textContent = '';
  const renderer = new VF.Renderer(host, VF.Renderer.Backends.SVG);
  renderer.resize(width, height * scale);
  const ctx = renderer.getContext();
  const svg = ctx.svg;
  svg.setAttribute('viewBox', `0 0 ${full} ${height}`);
  svg.style.background = '#fff';
  svg.style.display = 'block';
  el(svg, 'rect', { x: 0, y: 0, width: full, height, fill: '#fff', stroke: 'none' });

  const measureBoxes = [], noteBoxes = [];
  let y = gap;
  for (const system of systems) {
    const boxes = system.draw(ctx, margin, y, { issues });
    measureBoxes.push(...boxes.measureBoxes);
    noteBoxes.push(...boxes.noteBoxes);
    y += system.height + gap;
  }

  if (selected) {
    const b = selected.n == null
      ? measureBoxes.find(o => o.m === selected.m)
      : noteBoxes.find(o => o.m === selected.m && o.n === selected.n);
    if (b) el(svg, 'rect', { x: b.x, y: b.y, width: b.w, height: b.h, fill: 'none', stroke: '#000', 'stroke-width': 2, class: 'selection' });
  }

  if (onPick) {
    const hit = (b, pick) => {
      const r = el(svg, 'rect', { x: b.x, y: b.y, width: b.w, height: b.h, fill: 'transparent', stroke: 'none', 'data-m': pick.m, 'data-n': pick.n ?? '' });
      r.style.cursor = 'pointer';
      r.addEventListener('click', () => onPick(pick));
    };
    for (const b of measureBoxes) hit(b, { m: b.m, n: null });
    for (const b of noteBoxes) hit(b, { m: b.m, n: b.n });
  }

  const px = b => ({ ...b, x: b.x * scale, y: b.y * scale, w: b.w * scale, h: b.h * scale });
  return { measureBoxes: measureBoxes.map(px), noteBoxes: noteBoxes.map(px) };
}
