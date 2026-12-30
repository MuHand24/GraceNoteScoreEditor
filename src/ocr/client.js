// The page's side of the text workers.
import { isStored } from './engine.js';
import { createPool } from './pool.js';
import { deviceReadSize } from '../import/queue.js';

export { isStored, DOWNLOAD_MB } from './engine.js';

const pool = createPool({
  size: deviceReadSize,
  spawn: () => new Worker(new URL('./worker.js', import.meta.url), { type: 'module' }),
  isStored,
});

/** pages: from loadFile; readings: from readPages. -> what readText returns. */
export function readTextInWorker(pages, readings, { onProgress, signal } = {}) {
  return pool.run({ readings, pages: pages.map(p => ({ ...(p.image ?? p), text: p.text })) }, { onProgress, signal });
}

/** Free the models' memory, once nobody is reading text. */
export function closeText() {
  pool.close();
}
