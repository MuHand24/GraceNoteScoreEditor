// Shared image helpers. Runs in the browser and in Node; no dependencies.
// A gray image is { width, height, data: Uint8Array } with 0 = black.
// A mask is { width, height, data: Uint8Array } with 1 = ink.

/** Box-filter / bilinear resize to a target width. */
export function resizeToWidth(img, width) {
  const s = img.width / width, height = Math.max(1, Math.round(img.height / s));
  const data = new Uint8Array(width * height);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    if (s > 1) {
      const x0 = Math.floor(x * s), x1 = Math.min(img.width, Math.max(x0 + 1, Math.ceil((x + 1) * s)));
      const y0 = Math.floor(y * s), y1 = Math.min(img.height, Math.max(y0 + 1, Math.ceil((y + 1) * s)));
      let sum = 0, n = 0;
      for (let j = y0; j < y1; j++) for (let i = x0; i < x1; i++) { sum += img.data[j * img.width + i]; n++; }
      data[y * width + x] = n ? sum / n : 255;
    } else {
      const fx = Math.max(0, (x + .5) * s - .5), fy = Math.max(0, (y + .5) * s - .5);
      const x0 = Math.floor(fx), y0 = Math.floor(fy), x1 = Math.min(img.width - 1, x0 + 1), y1 = Math.min(img.height - 1, y0 + 1);
      const a = fx - x0, b = fy - y0, d = img.data, w = img.width;
      data[y * width + x] = (d[y0 * w + x0] * (1 - a) + d[y0 * w + x1] * a) * (1 - b) + (d[y1 * w + x0] * (1 - a) + d[y1 * w + x1] * a) * b;
    }
  }
  return { width, height, data };
}

/** Unsharp mask: pushes every pixel away from its near neighbours, to make soft thin strokes solid again. */
export function sharpen({ width, height, data }, amount) {
  const out = Uint8ClampedArray.from(data);
  for (let y = 1; y < height - 1; y++) for (let x = 1; x < width - 1; x++) {
    const k = y * width + x;
    const near = (data[k - 1] + data[k + 1] + data[k - width] + data[k + width] + 4 * data[k]) / 8;
    out[k] = data[k] + amount * (data[k] - near);
  }
  return { width, height, data: new Uint8Array(out.buffer) };
}

const offBeat = m => m.warnings.some(w => w.startsWith('beats '));
/** Measures that add up, less those that do not. */
const score = r => r.measures.length - 2 * r.measures.filter(offBeat).length;
/** Better by at least two, so that a reading is not swapped for one odd measure. */
export const clearlyBetter = (second, first) => score(second) >= score(first) + 2;

/**
 * The thin strokes of a soft or small picture can be too faint for a reader's fixed levels. Where measures
 * do not add up, the page is read once more sharpened, and that reading is taken only if it is clearly
 * better (by at least two on "measures that add up, less measures that do not"), so sound pages keep theirs.
 */
export function readSharper(img, read, better = clearlyBetter) {
  const first = read(img), bad = first.measures.filter(offBeat).length;
  if (first.measures.length && bad < 2) return first;
  const second = read(sharpen(img, 1.5));
  return better(second, first) ? second : first;
}

export function binarize(img, threshold = 128) {
  const data = new Uint8Array(img.data.length);
  for (let i = 0; i < data.length; i++) data[i] = img.data[i] < threshold ? 1 : 0;
  return { width: img.width, height: img.height, data };
}

/** 8-connected ink components: { x0, y0, x1, y1 (exclusive), area, pixels: Int32Array of y*width+x }. */
export function components(mask) {
  const { width: W, height: H } = mask, seen = Uint8Array.from(mask.data), out = [];
  const stack = new Int32Array(W * H);
  for (let i = 0; i < seen.length; i++) {
    if (!seen[i]) continue;
    let top = 0, n = 0, x0 = W, y0 = H, x1 = 0, y1 = 0; const px = [];
    stack[top++] = i; seen[i] = 0;
    while (top) {
      const p = stack[--top], x = p % W, y = (p - x) / W; px.push(p); n++;
      if (x < x0) x0 = x; if (x >= x1) x1 = x + 1; if (y < y0) y0 = y; if (y >= y1) y1 = y + 1;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const X = x + dx, Y = y + dy;
        if (X < 0 || Y < 0 || X >= W || Y >= H) continue;
        const q = Y * W + X; if (seen[q]) { seen[q] = 0; stack[top++] = q; }
      }
    }
    out.push({ x0, y0, x1, y1, area: n, pixels: Int32Array.from(px) });
  }
  return out;
}
