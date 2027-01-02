// Small DOM helpers. All text goes in through text nodes; nothing is parsed as HTML.

const PROPS = new Set(['value', 'checked', 'disabled', 'selected', 'indeterminate', 'hidden']);

export function h(tag, props, ...children) {
  const e = document.createElement(tag);
  const later = [];
  for (const [k, v] of Object.entries(props ?? {})) {
    if (v === undefined || v === null) continue;
    if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else if (k === 'class') e.className = v;
    else if (PROPS.has(k)) later.push([k, v]);
    else if (k.startsWith('aria-')) e.setAttribute(k, String(v));
    else if (v !== false) e.setAttribute(k, v === true ? '' : v);
  }
  add(e, children);
  for (const [k, v] of later) e[k] = v; // after the options of a select exist
  return e;
}

export function add(parent, children) {
  for (const c of children.flat(Infinity)) if (c !== false && c !== null && c !== undefined && c !== '') parent.append(c);
  return parent;
}

export function replace(parent, ...children) {
  parent.textContent = '';
  return add(parent, children);
}

export function svg(tag, attrs = {}, ...children) {
  const e = document.createElementNS('http://www.w3.org/2000/svg', tag);
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
  return add(e, children);
}

const ICONS = {
  upload: 'M12 16V4M7 9l5-5 5 5M4 15v5h16v-5',
  music: 'M9 18V5l10-2v12M9 18a2.5 2.5 0 1 1-5 0 2.5 2.5 0 0 1 5 0M19 15a2.5 2.5 0 1 1-5 0 2.5 2.5 0 0 1 5 0',
  calendar: 'M4 6h16v14H4zM4 10h16M8 3v4M16 3v4',
  pdf: 'M6 3h8l4 4v14H6zM14 3v4h4M12 10v7M9 14l3 3 3-3',
  library: 'M5 4v16M10 4v16M14 5l5 15',
  people: 'M12.5 8a3.5 3.5 0 1 1-7 0 3.5 3.5 0 0 1 7 0M3 20c0-4 2-6 6-6s6 2 6 6M16 5c3 0 4 5 1 7M18 14c2 1 3 3 3 6',
  logout: 'M14 4h6v16h-6M4 12h11M11 8l4 4-4 4',
  plus: 'M12 5v14M5 12h14',
  chevron: 'M6 9l6 6 6-6',
  back: 'M19 12H5M11 6l-6 6 6 6',
  pencil: 'M4 20l1-4L16 5l3 3L8 19zM14 7l3 3',
  check: 'M5 12l5 5L20 7',
  down: 'M12 4v12M7 11l5 5 5-5M4 17v3h16v-3',
  arrowUp: 'M12 19V5M6 11l6-6 6 6',
  arrowDown: 'M12 5v14M6 13l6 6 6-6',
  arrowRight: 'M5 12h14M13 6l6 6-6 6',
  undo: 'M9 14 4 9l5-5M4 9h10a6 6 0 0 1 0 12h-3',
  redo: 'm15 14 5-5-5-5M20 9H10a6 6 0 0 0 0 12h3',
  rest: 'M9 3l6 6-4 4 5 5c-4-2-6 0-4 3',
  sharp: 'M9 4v18M15 2v18M5 10l14-4M5 18l14-4',
  flat: 'M8 2v18c8-3 9-11 0-8',
  natural: 'M8 2v16l9-3M17 22V6l-9 3',
  tie: 'M3 9c4 8 14 8 18 0',
  slur: 'M4 13c4-7 12-9 16-4M7.5 18a2 1.6 0 1 1-4 0 2 1.6 0 0 1 4 0M20.5 14.5a2 1.6 0 1 1-4 0 2 1.6 0 0 1 4 0',
  triplet: 'M3 16v-4h4.5M16.5 12h4.5v4M9.8 8.5c.8-1.2 4.2-1.2 4.4.8 .2 1.4-1.2 2.4-2.6 2.6 1.6.2 3 1.1 2.8 2.7-.2 2.1-3.8 2.1-4.8.8',
  trash: 'M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13',
  addNote: 'M9 17V4l6 3M9 17a3 2.5 0 1 1-6 0 3 2.5 0 0 1 6 0M17 13v8M13 17h8',
  addMeasure: 'M3 6v12M12 6v12M18 9v6M15 12h6',
};

export function icon(name, size = 22) {
  return svg('svg', { class: 'icon', 'aria-hidden': 'true', width: size, height: size, viewBox: '0 0 24 24', fill: 'none', stroke: 'currentColor', 'stroke-width': 1.8, 'stroke-linecap': 'square' },
    svg('path', { d: ICONS[name] }));
}

/** Note value pictures for the toolbar. */
export function noteIcon(d, dotted = false) {
  const open = d === 'w' || d === 'h';
  const s = svg('svg', { class: 'icon', 'aria-hidden': 'true', width: dotted ? 22 : 18, height: 26, viewBox: `0 0 ${dotted ? 22 : 18} 26`, fill: 'none', stroke: 'currentColor', 'stroke-width': 1.6 },
    svg('ellipse', { cx: 6.5, cy: 21, rx: 5, ry: 3.6, transform: 'rotate(-20 6.5 21)', fill: open ? 'none' : 'currentColor' }));
  if (d !== 'w') s.append(svg('path', { d: 'M11.3 20V3' }));
  if (d === 'e' || d === 's') s.append(svg('path', { d: 'M11.3 3c1 4 5 4 4.5 9', 'stroke-width': 1.8 }));
  if (d === 's') s.append(svg('path', { d: 'M11.3 8c1 4 5 4 4.5 9', 'stroke-width': 1.8 }));
  if (dotted) s.append(svg('circle', { cx: 18, cy: 20, r: 1.6, fill: 'currentColor' }));
  return s;
}
