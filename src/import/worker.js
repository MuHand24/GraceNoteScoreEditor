import { readImages } from './read.js';

self.onmessage = ({ data: { images, kind } }) => {
  try {
    const result = readImages(images, { kind, onProgress: progress => self.postMessage({ progress }) });
    self.postMessage({ result });
  } catch (e) {
    self.postMessage({ error: '辨識失敗：' + e.message });
  }
};
