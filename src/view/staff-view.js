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

  const measureBoxes = [], noteBoxes = [], tagBoxes = [];
  let y = gap;
  for (const system of systems) {
    const boxes = system.draw(ctx, margin, y, { issues });
    measureBoxes.push(...boxes.measureBoxes);
    noteBoxes.push(...boxes.noteBoxes);
    tagBoxes.push(...boxes.tagBoxes);
    y += system.height + gap;
  }

  if (selected) {
    const b = selected.n == null
      ? measureBoxes.find(o => o.m === selected.m)
      : noteBoxes.find(o => o.m === selected.m && o.n === selected.n);
    if (b) el(svg, 'rect', { x: b.x, y: b.y, width: b.w, height: b.h, fill: 'none', stroke: '#000', 'stroke-width': 2, class: 'selection' });
    const head = b?.heads?.[selected.h ?? 0];
    if (head) el(svg, 'rect', { x: head.x - 3, y: head.y - 1, width: head.w + 6, height: head.h + 2, rx: 6, fill: 'none', stroke: '#000', 'stroke-width': 1.5, class: 'selection-head' });
  }

  if (onPick) {
    const hit = (b, target) => {
      const r = el(svg, 'rect', { x: b.x, y: b.y, width: b.w, height: b.h, fill: 'transparent', stroke: 'none', 'data-m': target.m, 'data-n': target.n ?? '', ...(target.tag && { 'data-tag': '1' }) });
      r.style.cursor = 'pointer';
      // in a stack, the head nearest to the click: `h` counts from the top one
      r.pick = ({ clientX, clientY }) => {
        if (!b.heads) return target;
        const at = svg.getBoundingClientRect(), x = (clientX - at.left) / scale, y = (clientY - at.top) / scale;
        const far = o => Math.hypot(Math.max(0, Math.abs(x - o.x - o.w / 2) - o.w / 2), y - o.y - o.h / 2);
        return { ...target, h: b.heads.reduce((best, o, h) => far(o) < far(b.heads[best]) ? h : best, 0) };
      };
      r.addEventListener('click', e => onPick(r.pick(e)));
    };
    for (const b of measureBoxes) hit(b, { m: b.m, n: null });
    for (const b of noteBoxes) hit(b, { m: b.m, n: b.n });
    for (const b of tagBoxes) hit(b, { m: b.m, n: null, tag: true });
  }

  const px = b => ({ ...b, x: b.x * scale, y: b.y * scale, w: b.w * scale, h: b.h * scale, ...(b.heads && { heads: b.heads.map(px) }) });
  return { measureBoxes: measureBoxes.map(px), noteBoxes: noteBoxes.map(px), tagBoxes: tagBoxes.map(px) };
}
