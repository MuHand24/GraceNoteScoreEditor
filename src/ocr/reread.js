// 重新讀取文字 for a song already in the library: read its stored originals again. Browser only.
import { loadFile } from '../import/load.js';
import { readPages } from '../import/read.js';
import { readTextInWorker, closeText, isStored, DOWNLOAD_MB } from './client.js';

export const firstUseNote = async () => await isStored() ? '' : `第一次使用要下載約 ${DOWNLOAD_MB} MB，之後就不用`;

/** blobs: the original page images; kind: 'jianpu' | 'staff' | 'auto'. -> what readText returns. */
export async function readOriginals(blobs, kind) {
  const pages = [];
  // the song's measures point into these pictures as they are: no scaling and no second correction
  for (const blob of blobs) pages.push(...(await loadFile(new File([blob], 'page.jpg', { type: blob.type || 'image/jpeg' }), { asStored: true })).pages);
  const { readings } = await readPages(pages, { kind, prepare: false });
  try {
    return await readTextInWorker(pages, readings);
  } finally {
    closeText();
  }
}
