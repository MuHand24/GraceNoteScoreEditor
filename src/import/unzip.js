// Just enough ZIP reading for .mxl files (compressed MusicXML); inflating is the platform's job.

const MAX_SIZE = 20e6; // far above any real score; stops zip bombs

async function inflate(bytes) {
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
  const reader = stream.getReader(), chunks = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if ((size += value.length) > MAX_SIZE) { await reader.cancel(); throw new Error('檔案太大'); }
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
    const name = new TextDecoder().decode(bytes.subarray(at + 46, at + 46 + nameLength));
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
