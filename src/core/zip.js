// Small stored-only ZIP writer with UTF-8 filenames and CRC-32; works in browsers and Node.

const CRC_TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
  let c = i;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  CRC_TABLE[i] = c >>> 0;
}

export function crc32(bytes) {
  let c = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) c = CRC_TABLE[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

const enc = new TextEncoder();

/** Pack [{ name, data: Uint8Array }] into an uncompressed ZIP archive. */
export function zip(entries) {
  const parts = [], central = [];
  let offset = 0;
  for (const entry of entries) {
    const name = enc.encode(entry.name);
    const data = entry.data instanceof Uint8Array ? entry.data : new Uint8Array(entry.data);
    const crc = crc32(data), size = data.length;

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
    lv.setUint16(26, name.length, true);
    parts.push(local, name, data);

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
    hv.setUint16(28, name.length, true);
    hv.setUint32(42, offset, true);
    central.push(head, name);

    offset += 30 + name.length + size;
  }

  const cdSize = central.reduce((s, b) => s + b.length, 0);
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, entries.length, true);
  ev.setUint16(10, entries.length, true);
  ev.setUint32(12, cdSize, true);
  ev.setUint32(16, offset, true);

  const out = new Uint8Array(offset + cdSize + 22);
  let at = 0;
  for (const b of [...parts, ...central, eocd]) { out.set(b, at); at += b.length; }
  return out;
}
