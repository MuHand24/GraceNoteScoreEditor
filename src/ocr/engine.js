// The text recogniser: PP-OCRv5 mobile (vendor/ocr) on onnxruntime-web (vendor/ort), one thread.
// Loaded lazily; runs in a module Web Worker and in Node (tests, tools/evaluate-text.js).

// A simplified shape the model also returns for 祢: which of the traditional ones does it see more of?
const ALIKE = { 称: ['祢', '稱'] };

const url = path => new URL(`../../vendor/${path}`, import.meta.url);
const FILES = { model: url('ocr/pp-ocrv5-mobile-rec.onnx'), wasm: url('ort/ort-wasm-simd-threaded.wasm'), dict: url('ocr/dict.json') };
export const CACHE = 'gn-ocr-v1';
export const DOWNLOAD_MB = 31;
export const HEIGHT = 48; // rows of the model input

/** Has the model been downloaded before? (browser) */
export async function isStored() {
  try {
    const cache = await caches.open(CACHE);
    return (await Promise.all(Object.values(FILES).map(f => cache.match(f)))).every(Boolean);
  } catch { return false; }
}

async function fetchStored(file, onBytes) {
  if (file.protocol === 'file:') {
    const { readFile } = await import('node:fs/promises');
    return new Uint8Array(await readFile(file));
  }
  let cache = null;
  try { cache = await caches.open(CACHE); } catch { /* private mode: download every time */ }
  const hit = await cache?.match(file);
  if (hit) return new Uint8Array(await hit.arrayBuffer());
  const response = await fetch(file);
  if (!response.ok) throw new Error(`下載失敗（${response.status}）`);
  const parts = [], reader = response.body.getReader();
  for (let chunk; !(chunk = await reader.read()).done;) { parts.push(chunk.value); onBytes(chunk.value.length); }
  const data = new Uint8Array(await new Blob(parts).arrayBuffer());
  try { await cache?.put(file, new Response(data, { headers: { 'content-type': 'application/octet-stream' } })); } catch { /* no room */ }
  return data;
}

let loading = null;

/** -> { read(gray, width) → [{ c, conf, at, seen? }] }  gray: HEIGHT × width, dark on white; at: 0..1 along the width. */
export function loadEngine({ onDownload } = {}) {
  loading ??= load(onDownload).catch(e => { loading = null; throw e; });
  return loading;
}

async function load(onDownload) {
  let bytes = 0;
  const count = n => { bytes += n; onDownload?.(Math.min(bytes / (DOWNLOAD_MB * 1048576), 1)); };
  const [model, wasm, dictBytes] = await Promise.all(Object.values(FILES).map(f => fetchStored(f, count)));
  const ort = await import(url('ort/ort.wasm.min.mjs').href);
  ort.env.wasm.numThreads = 1;
  ort.env.wasm.wasmPaths = url('ort/').href;
  ort.env.wasm.wasmBinary = wasm;
  ort.env.logLevel = 'error';
  const session = await ort.InferenceSession.create(model, { logSeverityLevel: 3 });
  const dict = ['', ...JSON.parse(new TextDecoder().decode(dictBytes)), ' '];

  return {
    async read(gray, width) {
      const n = width * HEIGHT, x = new Float32Array(n * 3);
      for (let i = 0; i < n; i++) x[i] = x[i + n] = x[i + 2 * n] = gray[i] / 127.5 - 1;
      const out = await session.run({ [session.inputNames[0]]: new ort.Tensor('float32', x, [1, 3, HEIGHT, width]) });
      const y = out[session.outputNames[0]], [, steps, classes] = y.dims, chars = [];
      let previous = 0;
      for (let t = 0; t < steps; t++) {
        const row = t * classes;
        let best = 0;
        for (let k = 1; k < classes; k++) if (y.data[row + k] > y.data[row + best]) best = k;
        if (best && best !== previous) {
          const seen = ALIKE[dict[best]]?.map(c => [c, y.data[row + dict.indexOf(c)]]).sort((a, b) => b[1] - a[1])[0][0];
          chars.push({ c: dict[best], conf: y.data[row + best], at: (t + .5) / steps, ...seen && { seen } });
        }
        previous = best;
      }
      return chars;
    },
  };
}
