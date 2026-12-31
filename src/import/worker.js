import { readImages } from './read.js';

self.onmessage = ({ data: { images, texts, kind, prepare } }) => {
  try {
    const result = readImages(images, { kind, texts, prepare, onProgress: progress => self.postMessage({ progress }) });
    // pages left as they were are already on the other side: only the corrected ones travel back
    const pages = result.pages.map(p => p.changed ? p : { changed: false });
    self.postMessage({ result: { ...result, pages } }, pages.flatMap(p => p.changed ? [p.image.data.buffer] : []));
  } catch (e) {
    self.postMessage({ error: '辨識失敗：' + e.message });
  }
};
