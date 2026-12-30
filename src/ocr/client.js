// The page's side of the text worker.
export { isStored, DOWNLOAD_MB } from './engine.js';

let worker = null, next = 0;

/** pages: from loadFile; readings: from readPages. -> what readText returns. */
export function readTextInWorker(pages, readings, { onProgress } = {}) {
  worker ??= new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
  const id = ++next, mine = worker;
  const done = new Promise((resolve, reject) => {
    mine.onmessage = ({ data }) => {
      if (data.id !== id) return;
      if (data.progress) onProgress?.(data.progress);
      else if (data.error) reject(new Error(data.error));
      else resolve(data.result);
    };
    mine.onerror = e => { e.preventDefault(); closeText(); reject(new Error(e.message || '無法啟動')); };
  });
  mine.postMessage({ id, readings, pages: pages.map(p => ({ ...(p.image ?? p), text: p.text })) });
  return done;
}

/** Free the model's memory. */
export function closeText() {
  worker?.terminate();
  worker = null;
}
