// Page images -> Score. The recognition itself runs in a Web Worker so the page stays responsive.
import { prepare } from '../reader/prepare.js';
import { findStaves } from '../reader/staff-lines.js';
import { sharpen } from '../reader/image.js';
import { readJianpu } from '../reader/jianpu.js';
import { readStaff } from '../reader/staff.js';
import { fromReader } from '../core/convert.js';
import { repaint } from './load.js';

/** 'staff' when the page has five-line staves running over a good part of its width. */
export function detectNotation(image) {
  const wide = img => findStaves(img).some(s => s.x1 - s.x0 > img.width * .4);
  // the thin lines of a small, soft picture only show once it is sharpened
  return wide(image) || wide(sharpen(image, 1.5)) ? 'staff' : 'jianpu';
}

/** The boxes of a PDF text layer, carried over to the corrected page. */
function moveText(text, toPage) {
  return text?.map(t => {
    const corners = [[t.x0, t.y0], [t.x1, t.y0], [t.x0, t.y1], [t.x1, t.y1]].map(([x, y]) => toPage(x, y));
    const xs = corners.map(c => c.x), ys = corners.map(c => c.y);
    return { ...t, x0: Math.min(...xs), y0: Math.min(...ys), x1: Math.max(...xs), y1: Math.max(...ys) };
  });
}

/** Evens out the light and straightens each page that needs it: [{ image, text?, changed }]. */
export function preparePages(images, texts = []) {
  return images.map((image, i) => {
    const page = prepare(image);
    return { image: page.image, changed: page.changed, text: page.changed ? moveText(texts[i], page.toPage) : texts[i] };
  });
}

/**
 * The reading itself (synchronous; the worker calls this, and so can Node tests). `pages` in the result are
 * the pages as read: everything that points into a page (boxes, xs, text) refers to these.
 */
export function readImages(images, { kind = 'auto', onProgress, texts } = {}) {
  if (!images.length) throw new Error('沒有可以辨識的頁面');
  const pages = preparePages(images, texts);
  images = pages.map(p => p.image);
  const notation = kind === 'auto' ? detectNotation(images[0]) : kind;
  const hints = {}, results = [];
  images.forEach((image, i) => {
    onProgress?.({ stage: 'read', done: i, total: images.length });
    const result = notation === 'staff' ? readStaff(image, { ...hints }) : readJianpu(image);
    if (notation === 'staff' && result.measures.length) {
      // what is in force at the end of this page carries over to the next one
      hints.time = result.measures.findLast(m => m.time_change)?.time_change ?? result.time;
      hints.key = result.measures.findLast(m => m.key_change)?.key_change ?? result.key;
    }
    results.push(result);
  });
  onProgress?.({ stage: 'read', done: images.length, total: images.length });
  return { score: fromReader(results), notation, readings: results, pages };
}

/**
 * pages: from loadFile (or bare gray images). -> { score, notation, readings }
 * A page from loadFile that had to be corrected is replaced in place (image, canvas, text), so that text
 * recognition, the AI check and the picture kept for proofreading all see what the notes were read from.
 */
export function readPages(pages, { kind = 'auto', onProgress, signal } = {}) {
  const images = pages.map(p => p.image ?? p);
  return new Promise((resolve, reject) => {
    signal?.throwIfAborted();
    const worker = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
    const abort = () => finish(reject, signal.reason);
    const finish = (fn, value) => { signal?.removeEventListener('abort', abort); worker.terminate(); fn(value); };
    signal?.addEventListener('abort', abort, { once: true });
    worker.onmessage = ({ data }) => {
      if (data.progress) onProgress?.(data.progress);
      else if (data.error) finish(reject, new Error(data.error));
      else {
        const { pages: read, ...result } = data.result;
        try {
          read.forEach((page, i) => { if (page.changed && pages[i].image) repaint(pages[i], page); });
        } catch (e) {
          return finish(reject, e);
        }
        finish(resolve, result);
      }
    };
    worker.onerror = e => { e.preventDefault(); finish(reject, new Error('辨識程式發生錯誤：' + (e.message || '無法啟動'))); };
    worker.postMessage({ images, texts: pages.map(p => p.text), kind });
  });
}
