// Small stored-only ZIP writer with UTF-8 filenames and CRC-32; works in browsers and Node.

const CRC_TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
  let c = i;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  CRC_TABLE[i] = c >>> 0;
}

export function crc32Update(crc, bytes) {
  let c = (crc ^ 0xffffffff) >>> 0;
  for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

export const crc32 = bytes => crc32Update(0, bytes);

export async function crc32Blob(blob) {
  let crc = 0;
  const reader = blob.stream().getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    crc = crc32Update(crc, value);
  }
  return crc >>> 0;
}

const enc = new TextEncoder();
// the highest values themselves mean ZIP64
const MAX_ENTRIES = 0xfffe;
const MAX_ZIP_BYTES = 0xfffffffe;

function localHeader(nameLen, crc, size) {
  const local = new Uint8Array(30);
  const lv = new DataView(local.buffer);
  lv.setUint32(0, 0x04034b50, true);
  lv.setUint16(4, 20, true);         // version needed
  lv.setUint16(6, 0x0800, true);     // UTF-8 filename flag
  lv.setUint16(8, 0, true);          // stored
  lv.setUint16(12, 0x0021, true);    // 1980-01-01
  lv.setUint32(14, crc, true);
  lv.setUint32(18, size, true);
  lv.setUint32(22, size, true);
  lv.setUint16(26, nameLen, true);
  return local;
}

function centralHeader(nameLen, crc, size, offset) {
  const head = new Uint8Array(46);
  const hv = new DataView(head.buffer);
  hv.setUint32(0, 0x02014b50, true);
  hv.setUint16(4, 20, true);         // version made by
  hv.setUint16(6, 20, true);         // version needed
  hv.setUint16(8, 0x0800, true);     // UTF-8 filename flag
  hv.setUint16(10, 0, true);         // stored
  hv.setUint16(14, 0x0021, true);    // 1980-01-01
  hv.setUint32(16, crc, true);
  hv.setUint32(20, size, true);
  hv.setUint32(24, size, true);
  hv.setUint16(28, nameLen, true);
  hv.setUint32(42, offset, true);
  return head;
}

function endHeader(count, cdSize, offset) {
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, count, true);
  ev.setUint16(10, count, true);
  ev.setUint32(12, cdSize, true);
  ev.setUint32(16, offset, true);
  return eocd;
}

/** Pack [{ name, data: Uint8Array }] into an uncompressed ZIP archive. */
export function zip(entries) {
  const parts = [], central = [];
  let offset = 0;
  for (const entry of entries) {
    const name = enc.encode(entry.name);
    const data = entry.data instanceof Uint8Array ? entry.data : new Uint8Array(entry.data);
    const crc = crc32(data), size = data.length;
    parts.push(localHeader(name.length, crc, size), name, data);
    central.push(centralHeader(name.length, crc, size, offset), name);
    offset += 30 + name.length + size;
  }

  const cdSize = central.reduce((s, b) => s + b.length, 0);
  const eocd = endHeader(entries.length, cdSize, offset);

  const out = new Uint8Array(offset + cdSize + 22);
  let at = 0;
  for (const b of [...parts, ...central, eocd]) { out.set(b, at); at += b.length; }
  return out;
}

/**
 * Pack [{ name, data: Blob | Uint8Array | string }] into a ZIP Blob without concatenating every part
 * into one contiguous buffer. No ZIP64: rejects > 65534 entries or 4 GB.
 */
export async function zipBlob(entries) {
  if (entries.length > MAX_ENTRIES) throw new Error('壓縮檔裡的項目超過 65534 個，無法建立備份');
  const parts = [], central = [];
  let offset = 0;
  for (const entry of entries) {
    const name = enc.encode(entry.name);
    if (name.length > 0xffff) throw new Error('壓縮檔裡的檔名太長');
    let payload, size, crc;
    if (entry.data instanceof Blob) {
      payload = entry.data;
      size = payload.size;
      if (size > MAX_ZIP_BYTES) throw new Error('單一檔案超過 4 GB 上限，無法建立備份');
      crc = await crc32Blob(payload);
    } else {
      const bytes = typeof entry.data === 'string'
        ? enc.encode(entry.data)
        : (entry.data instanceof Uint8Array ? entry.data : new Uint8Array(entry.data));
      payload = bytes;
      size = bytes.length;
      if (size > MAX_ZIP_BYTES) throw new Error('單一檔案超過 4 GB 上限，無法建立備份');
      crc = crc32(bytes);
    }
    if (offset + 30 + name.length + size > MAX_ZIP_BYTES) throw new Error('備份檔超過 4 GB 上限，無法建立');
    parts.push(localHeader(name.length, crc, size), name, payload);
    central.push(centralHeader(name.length, crc, size, offset), name);
    offset += 30 + name.length + size;
  }
  const cdSize = central.reduce((s, b) => s + b.length, 0);
  if (offset + cdSize + 22 > MAX_ZIP_BYTES) throw new Error('備份檔超過 4 GB 上限，無法建立');
  const eocd = endHeader(entries.length, cdSize, offset);
  return new Blob([...parts, ...central, eocd], { type: 'application/zip' });
}
