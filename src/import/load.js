// A chosen file -> page images for the reader, or MusicXML text. Browser only.
import { readMxl, decodeText } from './unzip.js';
import { pageText } from './pdftext.js';

const MAX_WIDTH = 2500, MAX_PIXELS = 16e6, MAX_PAGES = 20, DPI = 200;
const vendor = path => new URL(`../../vendor/pdfjs/${path}`, import.meta.url).href;

function makeCanvas(width, height) {
  const canvas = document.createElement('canvas');
  canvas.width = width; canvas.height = height;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, width, height);
  return { canvas, ctx };
}

/** Gray values with the same weights as the development tools (ITU-R 601). */
function toPage(canvas) {
  const { width, height } = canvas;
  const rgba = canvas.getContext('2d').getImageData(0, 0, width, height).data;
  const data = new Uint8Array(width * height);
  for (let i = 0, j = 0; i < data.length; i++, j += 4) {
    data[i] = (rgba[j] * 19595 + rgba[j + 1] * 38470 + rgba[j + 2] * 7471 + 0x8000) >> 16;
  }
  return { image: { width, height, data }, canvas };
}

/** Puts a corrected page (gray image, text positions) in the place of a loaded one, picture included. */
export function repaint(page, { image, text }) {
  const { width, height, data } = image;
  // the same canvas, resized: a long PDF on a phone must not hold two for every page
  const { canvas } = page;
  canvas.width = width; canvas.height = height;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  const pixels = ctx.createImageData(width, height);
  for (let i = 0, j = 0; i < data.length; i++, j += 4) {
    pixels.data[j] = pixels.data[j + 1] = pixels.data[j + 2] = data[i];
    pixels.data[j + 3] = 255;
  }
  ctx.putImageData(pixels, 0, 0);
  Object.assign(page, { image, canvas });
  if (text) page.text = text;
}

const fit = (width, height) => Math.min(1, MAX_WIDTH / width, Math.sqrt(MAX_PIXELS / (width * height)));

async function loadImage(file, asStored) {
  let bitmap;
  try { bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' }); } catch { throw new Error('無法開啟這張圖片'); }
  const scale = asStored ? 1 : fit(bitmap.width, bitmap.height);
  const { canvas, ctx } = makeCanvas(Math.round(bitmap.width * scale), Math.round(bitmap.height * scale));
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  return [toPage(canvas)];
}

async function loadPdf(buffer) {
  const pdfjs = await import(vendor('pdf.min.mjs'));
  pdfjs.GlobalWorkerOptions.workerSrc = vendor('pdf.worker.min.mjs');
  const task = pdfjs.getDocument({
    data: new Uint8Array(buffer), isEvalSupported: false,
    cMapUrl: vendor('cmaps/'), cMapPacked: true, standardFontDataUrl: vendor('standard_fonts/'), wasmUrl: vendor('wasm/'),
  });
  try {
    const doc = await task.promise;
    if (doc.numPages > MAX_PAGES) throw new Error(`PDF 超過 ${MAX_PAGES} 頁`);
    const pages = [];
    for (let n = 1; n <= doc.numPages; n++) {
      const page = await doc.getPage(n);
      const full = page.getViewport({ scale: DPI / 72 });
      const viewport = page.getViewport({ scale: DPI / 72 * fit(full.width, full.height) });
      const { canvas } = makeCanvas(Math.ceil(viewport.width - .01), Math.ceil(viewport.height - .01));
      await page.render({ canvas, viewport, background: '#fff' }).promise;
      // a text layer spares the text recognition
      const text = await pageText(page, viewport).catch(() => []);
      pages.push({ ...toPage(canvas), text });
    }
    return pages;
  } finally {
    await task.destroy();
  }
}

/**
 * asStored: the file is a page this app stored, which positions in a song point into: never scale it.
 * -> { kind:'pages', pages:[{ image:{width,height,data}, canvas, text? }] } | { kind:'musicxml', text } */
export async function loadFile(file, { asStored = false } = {}) {
  const name = (file.name ?? '').toLowerCase(), type = file.type ?? '';
  if (name.endsWith('.mxl') || type === 'application/vnd.recordare.musicxml') {
    return { kind: 'musicxml', text: await readMxl(await file.arrayBuffer()) };
  }
  if (/\.(musicxml|xml)$/.test(name) || /xml$/.test(type) && !type.startsWith('image/')) {
    return { kind: 'musicxml', text: decodeText(await file.arrayBuffer()) };
  }
  if (name.endsWith('.pdf') || type === 'application/pdf') return { kind: 'pages', pages: await loadPdf(await file.arrayBuffer()) };
  if (type.startsWith('image/') || /\.(png|jpe?g|webp|gif|bmp)$/.test(name)) return { kind: 'pages', pages: await loadImage(file, asStored) };
  throw new Error('不支援的檔案格式，請選 PDF、圖片或 MusicXML');
}
