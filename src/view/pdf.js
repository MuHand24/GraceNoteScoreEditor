// PDF export: pages are rasterised at about 200 dpi and wrapped by a small PDF writer.
import { renderSheet, orderLine, newPage, fitted, defaultOrder, PAGE } from './sheet.js';
import { addText, el, textWidth, SVGNS } from './engrave.js';

const A4 = { w: 595.28, h: 841.89 };
const DPI = 200;

const utf16Hex = text => '<FEFF' + Array.from({ length: text.length }, (_, i) => text.charCodeAt(i).toString(16).padStart(4, '0')).join('').toUpperCase() + '>';

/** pages: [{width, height, data, filter:'FlateDecode'|'DCTDecode'}] (RGB, 8 bit) -> Uint8Array */
export function buildPdf(pages, { title = '' } = {}) {
  const enc = new TextEncoder();
  const chunks = [], offsets = [];
  let length = 0;
  const push = part => { const b = typeof part === 'string' ? enc.encode(part) : part; chunks.push(b); length += b.length; };
  const obj = (id, dict, stream) => {
    offsets[id] = length;
    push(`${id} 0 obj\n${dict}\n`);
    if (stream) { push('stream\n'); push(stream); push('\nendstream\n'); }
    push('endobj\n');
  };
  push('%PDF-1.6\n');
  push(new Uint8Array([37, 226, 227, 207, 211, 10]));
  // 1 catalog, 2 page tree, 3 info, then page / content / image for every page.
  obj(1, '<< /Type /Catalog /Pages 2 0 R /ViewerPreferences << /DisplayDocTitle true >> >>');
  obj(2, `<< /Type /Pages /Count ${pages.length} /Kids [${pages.map((_, i) => `${4 + i * 3} 0 R`).join(' ')}] >>`);
  obj(3, `<< /Title ${utf16Hex(title)} /Producer (GraceNoteScoreEditor) >>`);
  pages.forEach((p, i) => {
    const page = 4 + i * 3, content = page + 1, image = page + 2;
    obj(page, `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${A4.w} ${A4.h}] /Resources << /XObject << /Im0 ${image} 0 R >> >> /Contents ${content} 0 R >>`);
    const draw = enc.encode(`q ${A4.w} 0 0 ${A4.h} 0 0 cm /Im0 Do Q`);
    obj(content, `<< /Length ${draw.length} >>`, draw);
    obj(image, `<< /Type /XObject /Subtype /Image /Width ${p.width} /Height ${p.height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /${p.filter} /Length ${p.data.length} >>`, p.data);
  });
  const count = 4 + pages.length * 3;
  const xref = length;
  push(`xref\n0 ${count}\n0000000000 65535 f \n`);
  for (let id = 1; id < count; id++) push(`${String(offsets[id]).padStart(10, '0')} 00000 n \n`);
  push(`trailer\n<< /Size ${count} /Root 1 0 R /Info 3 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
  const out = new Uint8Array(length);
  let at = 0;
  for (const c of chunks) { out.set(c, at); at += c.length; }
  return out;
}

async function rasterise(svg) {
  const width = Math.round(A4.w / 72 * DPI), height = Math.round(A4.h / 72 * DPI);
  const copy = svg.cloneNode(true);
  copy.setAttribute('xmlns', SVGNS);
  copy.setAttribute('width', width);
  copy.setAttribute('height', height);
  copy.removeAttribute('style');
  const url = URL.createObjectURL(new Blob([new XMLSerializer().serializeToString(copy)], { type: 'image/svg+xml' }));
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const g = canvas.getContext('2d', { willReadFrequently: true });
    g.fillStyle = '#fff';
    g.fillRect(0, 0, width, height);
    g.drawImage(img, 0, 0, width, height);
    if (typeof CompressionStream === 'undefined') {
      const jpeg = await new Promise(done => canvas.toBlob(done, 'image/jpeg', .9));
      return { width, height, filter: 'DCTDecode', data: new Uint8Array(await jpeg.arrayBuffer()) };
    }
    const rgba = g.getImageData(0, 0, width, height).data;
    const rgb = new Uint8Array(width * height * 3);
    for (let i = 0, j = 0; i < rgba.length; i += 4) { rgb[j++] = rgba[i]; rgb[j++] = rgba[i + 1]; rgb[j++] = rgba[i + 2]; }
    const packed = new Blob([rgb]).stream().pipeThrough(new CompressionStream('deflate'));
    return { width, height, filter: 'FlateDecode', data: new Uint8Array(await new Response(packed).arrayBuffer()) };
  } finally {
    URL.revokeObjectURL(url);
  }
}

// Week overview: one row per song with number, title, key and the 歌序 line.
export function renderOverview({ title = '', items = [] }) {
  const pages = [];
  const margin = 44, width = PAGE.w - margin * 2;
  let svg, y;
  const start = () => {
    svg = newPage();
    pages.push(svg);
    fitted(svg, margin, 62, title, { size: 22, weight: 700 }, width);
    el(svg, 'path', { d: `M${margin} 76 H${margin + width}`, stroke: '#000', 'stroke-width': 1.2, fill: 'none' });
    y = 108;
  };
  start();
  items.forEach((item, i) => {
    if (y > PAGE.h - 70) start();
    addText(svg, margin, y, `${i + 1}.`, { size: 15, weight: 700 });
    const heading = { size: 15, weight: 700 };
    fitted(svg, margin + 26, y, item.title || '', heading, width - 150);
    const after = Math.min(textWidth(item.title || '', heading), width - 150) + 8;
    if (item.titleEn && width - 150 - after > 40) fitted(svg, margin + 26 + after, y, item.titleEn, { size: 10.5 }, width - 150 - after);
    const changed = item.originalKey && item.originalKey !== item.key;
    if (item.key) addText(svg, margin + width, y, `Key ${item.key}${changed ? `  原調 ${item.originalKey}` : ''}`, { size: 12, weight: 700 }, { 'text-anchor': 'end' });
    const last = item.order?.length ? orderLine(svg, margin + 26, y + 21, item.order, width - 26) : y;
    y = last + 20;
    el(svg, 'path', { d: `M${margin} ${y - 6} H${margin + width}`, stroke: '#bbb', 'stroke-width': .6, fill: 'none' });
    y += 22;
  });
  return pages;
}

/** Resolve a song's printed 歌序: explicit non-empty order, else the score's own, else its printed sections. */
export function sheetOrder(order, score) {
  if (order?.length) return order;
  if (score?.order?.length) return score.order;
  return score ? defaultOrder(score) : [];
}

/** Rasterise finished page SVGs into one PDF Blob without modifying `svgs`. */
export async function exportPages(svgs, { title = '', raster = rasterise } = {}) {
  const pages = [];
  for (const svg of svgs) pages.push(await raster(svg));
  return new Blob([buildPdf(pages, { title })], { type: 'application/pdf' });
}

export async function exportPdf(songs, { fileName = '', overview = null } = {}) {
  const svgs = [];
  if (overview) {
    const items = (overview.items?.length ? overview.items : songs).map((item, i) => {
      const song = songs[i];
      return {
        title: item.title ?? song?.score.title,
        titleEn: item.titleEn ?? song?.score.titleEn,
        key: item.key ?? song?.score.key,
        originalKey: item.originalKey ?? song?.originalKey ?? song?.score.originalKey,
        order: sheetOrder(item.order?.length ? item.order : song?.order, song?.score),
      };
    });
    svgs.push(...renderOverview({ title: overview.title, items }));
  }
  for (const { score, ...options } of songs) svgs.push(...renderSheet(score, { ...options, order: sheetOrder(options.order, score) }));
  const title = overview?.title || fileName.replace(/\.pdf$/i, '') || songs.map(s => s.score.title).join('、');
  return exportPages(svgs, { title });
}

export function downloadBlob(blob, name) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 10000);
}

// Vector printing through the browser's print dialog.
export function printPages(svgs, title = document.title) {
  const frame = document.createElement('iframe');
  frame.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0';
  document.body.appendChild(frame);
  const doc = frame.contentDocument;
  doc.title = title;
  const style = doc.createElement('style');
  style.textContent = '@page{size:A4;margin:0}html,body{margin:0;padding:0}svg{display:block;width:210mm;height:296.5mm;break-after:page;-webkit-print-color-adjust:exact;print-color-adjust:exact}svg:last-child{break-after:auto}';
  doc.head.appendChild(style);
  for (const svg of svgs) {
    const copy = doc.importNode(svg, true);
    copy.removeAttribute('style');
    doc.body.appendChild(copy);
  }
  const win = frame.contentWindow;
  win.addEventListener('afterprint', () => frame.remove());
  setTimeout(() => { win.focus(); win.print(); }, 200);
}
