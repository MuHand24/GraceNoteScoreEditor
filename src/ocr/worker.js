// Runs readText off the page's thread. Stays alive for a batch, so the model is loaded once.
import { readText } from './index.js';

onmessage = async ({ data: { id, pages, readings } }) => {
  try {
    const result = await readText(pages, readings, {
      onProgress: progress => postMessage({ id, progress }),
      onDownload: download => postMessage({ id, progress: { download } }),
    });
    postMessage({ id, result });
  } catch (e) {
    postMessage({ id, error: e?.message || String(e) });
  }
};
