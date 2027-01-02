// ZIP reading: in-memory helper for .mxl/.mscz plus slice-based random access with CRC-32 for large backups.
import { crc32, crc32Blob } from '../core/zip.js';

const MAX_SIZE = 20e6; // far above any real score; stops zip bombs
const MAX_ZIP_BYTES = 0xffffffff;
const MAX_EOCD_TAIL = 22 + 65535;
const UTF8 = new TextDecoder('utf-8');

async function inflate(source, maxBytes = MAX_SIZE) {
  const blob = source instanceof Blob ? source : new Blob([source]);
  const stream = blob.stream().pipeThrough(new DecompressionStream('deflate-raw'));
  const reader = stream.getReader(), chunks = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if ((size += value.length) > maxBytes) { await reader.cancel(); throw new Error('檔案太大'); }
    chunks.push(value);
  }
  return new Uint8Array(await new Blob(chunks).arrayBuffer());
}

/** name -> () => Promise<Uint8Array> */
export function zipEntries(buffer) {
  const bytes = new Uint8Array(buffer), view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let end = bytes.length - 22;
  while (end >= 0 && view.getUint32(end, true) !== 0x06054b50) end--;
  if (end < 0) throw new Error('不是有效的壓縮檔');
  const entries = new Map();
  let at = view.getUint32(end + 16, true);
  for (let n = view.getUint16(end + 10, true); n > 0; n--) {
    if (view.getUint32(at, true) !== 0x02014b50) throw new Error('壓縮檔損壞');
    const method = view.getUint16(at + 10, true), size = view.getUint32(at + 20, true), local = view.getUint32(at + 42, true);
    const nameLength = view.getUint16(at + 28, true);
    const name = UTF8.decode(bytes.subarray(at + 46, at + 46 + nameLength));
    entries.set(name, async () => {
      const data = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true);
      const raw = bytes.subarray(data, data + size);
      if (method === 0) return raw;
      if (method === 8) return inflate(raw);
      throw new Error('不支援的壓縮方式');
    });
    at += 46 + nameLength + view.getUint16(at + 30, true) + view.getUint16(at + 32, true);
  }
  return entries;
}

/**
 * Open a Blob/File ZIP by reading only the end-of-central-directory and central directory with `file.slice()`.
 * No ZIP64 (> 4 GB or >= 65535 entries fails clearly). Every entry checks size limits and CRC-32 when read.
 * Returns Map<name, { name, size, compressedSize, crc, method, bytes(maxBytes), text(maxBytes), blob(mime, maxBytes) }>.
 */
export async function openZip(file) {
  if (!(file instanceof Blob)) throw new Error('不是有效的檔案');
  if (file.size > MAX_ZIP_BYTES) throw new Error('檔案超過 4 GB，不支援這個格式');
  if (file.size < 22) throw new Error('不是有效的壓縮檔');

  const tailSize = Math.min(file.size, MAX_EOCD_TAIL);
  const tailStart = file.size - tailSize;
  const tail = new Uint8Array(await file.slice(tailStart, file.size).arrayBuffer());
  const tv = new DataView(tail.buffer, tail.byteOffset, tail.byteLength);

  let end = -1;
  for (let i = tail.length - 22; i >= 0; i--) {
    if (tv.getUint32(i, true) === 0x06054b50 && tv.getUint16(i + 20, true) === tail.length - i - 22) {
      end = i;
      break;
    }
  }
  if (end < 0) throw new Error('不是有效的壓縮檔（找不到目錄或檔案未下載完整）');

  const disk = tv.getUint16(end + 4, true), cdDisk = tv.getUint16(end + 6, true);
  const diskEntries = tv.getUint16(end + 8, true), totalEntries = tv.getUint16(end + 10, true);
  const cdSize = tv.getUint32(end + 12, true), cdOffset = tv.getUint32(end + 16, true);
  if (totalEntries === 0xffff || diskEntries === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) {
    throw new Error('檔案太大或項目超過 65535 個，不支援 ZIP64 格式');
  }
  if (disk !== 0 || cdDisk !== 0 || diskEntries !== totalEntries) throw new Error('不支援分割壓縮檔');
  if (cdOffset + cdSize > tailStart + end) throw new Error('壓縮檔損壞（目錄範圍不正確）');
  if (cdSize > 50e6) throw new Error('壓縮檔目錄太大');

  const cd = new Uint8Array(await file.slice(cdOffset, cdOffset + cdSize).arrayBuffer());
  const cv = new DataView(cd.buffer, cd.byteOffset, cd.byteLength);
  const entries = new Map();
  let at = 0;

  for (let i = 0; i < totalEntries; i++) {
    if (at + 46 > cd.length || cv.getUint32(at, true) !== 0x02014b50) throw new Error('壓縮檔損壞（目錄項目錯誤）');
    const method = cv.getUint16(at + 10, true);
    const crc = cv.getUint32(at + 16, true);
    const compSize = cv.getUint32(at + 20, true);
    const uncompSize = cv.getUint32(at + 24, true);
    const nameLen = cv.getUint16(at + 28, true);
    const extraLen = cv.getUint16(at + 30, true);
    const commentLen = cv.getUint16(at + 32, true);
    const localOffset = cv.getUint32(at + 42, true);
    if (compSize === 0xffffffff || uncompSize === 0xffffffff || localOffset === 0xffffffff) {
      throw new Error('檔案太大或項目過多，不支援 ZIP64 格式');
    }
    if (at + 46 + nameLen + extraLen + commentLen > cd.length) throw new Error('壓縮檔損壞（目錄截斷）');
    const name = UTF8.decode(cd.subarray(at + 46, at + 46 + nameLen));
    if (entries.has(name)) throw new Error('壓縮檔裡有重複的項目');

    const sliceRaw = async maxBytes => {
      if (uncompSize > maxBytes || compSize > maxBytes) throw new Error(`「${name}」超過大小上限`);
      if (localOffset + 30 > file.size) throw new Error('壓縮檔損壞（檔案不完整）');
      const lh = new Uint8Array(await file.slice(localOffset, localOffset + 30).arrayBuffer());
      const lv = new DataView(lh.buffer, lh.byteOffset, lh.byteLength);
      if (lv.getUint32(0, true) !== 0x04034b50) throw new Error('壓縮檔損壞（標頭錯誤）');
      const dataStart = localOffset + 30 + lv.getUint16(26, true) + lv.getUint16(28, true);
      const dataEnd = dataStart + compSize;
      if (dataEnd > file.size) throw new Error('壓縮檔損壞（檔案不完整）');
      return file.slice(dataStart, dataEnd);
    };

    const readBytes = async (maxBytes = MAX_SIZE) => {
      const raw = await sliceRaw(maxBytes);
      let out;
      if (method === 0) out = new Uint8Array(await raw.arrayBuffer());
      else if (method === 8) out = await inflate(raw, maxBytes);
      else throw new Error('不支援的壓縮方式');
      if (out.length !== uncompSize) throw new Error('壓縮檔損壞（大小不符）');
      if (crc32(out) !== crc) throw new Error('壓縮檔損壞（資料校驗不符）');
      return out;
    };

    const readBlob = async (mime = 'application/octet-stream', maxBytes = MAX_SIZE) => {
      if (method === 0) {
        const raw = await sliceRaw(maxBytes);
        if (raw.size !== uncompSize) throw new Error('壓縮檔損壞（大小不符）');
        if (await crc32Blob(raw) !== crc) throw new Error('壓縮檔損壞（資料校驗不符）');
        return raw.slice(0, raw.size, mime);
      }
      const out = await readBytes(maxBytes);
      return new Blob([out], { type: mime });
    };

    entries.set(name, {
      name, size: uncompSize, compressedSize: compSize, crc, method,
      bytes: readBytes,
      text: async (maxBytes = MAX_SIZE) => UTF8.decode(await readBytes(maxBytes)),
      blob: readBlob,
    });
    at += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}

export function decodeText(bytes) {
  const b = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  const encoding = b[0] === 0xff && b[1] === 0xfe ? 'utf-16le' : b[0] === 0xfe && b[1] === 0xff ? 'utf-16be' : 'utf-8';
  return new TextDecoder(encoding).decode(b);
}

/** The score inside an .mxl file, as text. */
export async function readMxl(buffer) {
  const entries = zipEntries(buffer);
  const container = entries.get('META-INF/container.xml');
  let path = container && /<rootfile\b[^>]*\bfull-path\s*=\s*(["'])(.*?)\1/.exec(decodeText(await container()))?.[2];
  path ??= [...entries.keys()].find(n => !n.startsWith('META-INF/') && /\.(xml|musicxml)$/i.test(n));
  const entry = path && entries.get(path);
  if (!entry) throw new Error('壓縮檔裡找不到樂譜');
  return decodeText(await entry());
}
