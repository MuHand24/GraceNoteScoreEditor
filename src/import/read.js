// Page images -> Score. The recognition itself runs in a Web Worker so the page stays responsive.
import { findStaves } from '../reader/staff-lines.js';
import { readJianpu } from '../reader/jianpu.js';
import { readStaff } from '../reader/staff.js';
import { fromReader } from '../core/convert.js';

/** 'staff' when the page has five-line staves running over a good part of its width. */
export function detectNotation(image) {
  return findStaves(image).some(s => s.x1 - s.x0 > image.width * .4) ? 'staff' : 'jianpu';
}

/** The reading itself (synchronous; the worker calls this, and so can Node tests). */
export function readImages(images, { kind = 'auto', onProgress } = {}) {
  if (!images.length) throw new Error('沒有可以辨識的頁面');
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
  return { score: fromReader(results), notation, readings: results };
}

/** pages: from loadFile (or bare gray images). -> { score, notation, readings } */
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
      else finish(resolve, data.result);
    };
    worker.onerror = e => { e.preventDefault(); finish(reject, new Error('辨識程式發生錯誤：' + (e.message || '無法啟動'))); };
    worker.postMessage({ images, kind });
  });
}
