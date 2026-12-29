import { test } from 'node:test';
import assert from 'node:assert/strict';
import { deflateRawSync } from 'node:zlib';
import { readMxl, decodeText, zipEntries } from '../../src/import/unzip.js';
import { detectNotation, readImages } from '../../src/import/read.js';

function zip(files) {
  const locals = [], central = [];
  let offset = 0;
  for (const [name, text, method = 8] of files) {
    const n = Buffer.from(name), raw = Buffer.from(text), data = method === 8 ? deflateRawSync(raw) : raw;
    const local = Buffer.alloc(30), entry = Buffer.alloc(46);
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(method, 8); local.writeUInt32LE(data.length, 18); local.writeUInt16LE(n.length, 26);
    entry.writeUInt32LE(0x02014b50, 0); entry.writeUInt16LE(method, 10); entry.writeUInt32LE(data.length, 20); entry.writeUInt16LE(n.length, 28); entry.writeUInt32LE(offset, 42);
    locals.push(local, n, data); central.push(entry, n);
    offset += 30 + n.length + data.length;
  }
  const dir = Buffer.concat(central), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(files.length, 10); end.writeUInt32LE(dir.length, 12); end.writeUInt32LE(offset, 16);
  return Uint8Array.from(Buffer.concat([...locals, dir, end])).buffer;
}

test('mxl: the root file named by the container', async () => {
  const container = '<container><rootfiles><rootfile full-path="music/a.xml"/></rootfiles></container>';
  const file = zip([['META-INF/container.xml', container], ['other.xml', '<no/>'], ['music/a.xml', '<score-partwise/>']]);
  assert.equal(await readMxl(file), '<score-partwise/>');
});

test('mxl: without a container, stored entries, and errors', async () => {
  assert.equal(await readMxl(zip([['a.musicxml', '<x/>', 0]])), '<x/>');
  await assert.rejects(readMxl(zip([['readme.txt', 'no']])));
  await assert.rejects(readMxl(new ArrayBuffer(40)));
  await assert.rejects(zipEntries(zip([['big.xml', 'a'.repeat(21e6)]])).get('big.xml')(), /太大/);
});

test('text files with a byte order mark', () => {
  assert.equal(decodeText(Uint8Array.from([0xff, 0xfe, 60, 0])), '<');
  assert.equal(decodeText(Uint8Array.from([0xef, 0xbb, 0xbf, 60])), '<');
});

function page(staves) {
  const width = 1000, height = 700, data = new Uint8Array(width * height).fill(255);
  for (let s = 0; s < staves; s++) for (let line = 0; line < 5; line++) {
    for (let t = 0; t < 2; t++) data.fill(0, (100 + s * 200 + line * 16 + t) * width + 60, (100 + s * 200 + line * 16 + t) * width + 940);
  }
  return { width, height, data };
}

test('notation is told apart by the staves', () => {
  assert.equal(detectNotation(page(2)), 'staff');
  assert.equal(detectNotation(page(0)), 'jianpu');
});

test('blank pages give an editable empty score', () => {
  const steps = [];
  const out = readImages([page(0), page(0)], { onProgress: p => steps.push(p.done) });
  assert.equal(out.notation, 'jianpu');
  assert.equal(out.score.measures.length, 1);
  assert.deepEqual(steps, [0, 1, 2]);
  assert.throws(() => readImages([]));
});
