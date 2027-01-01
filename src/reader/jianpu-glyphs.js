// Shape matching for single printed glyphs (digits, key letters). No dependencies.
// A glyph is normalised to a 20x20 grey square (aspect kept); templates are stored as 400 hex digits.

const N = 20;

/** 20x20 coverage grid (0..1) of a component { x0, y0, x1, y1, pixels } inside an image of width W. */
export function glyphGrid(c, W) {
  const w = c.x1 - c.x0, h = c.y1 - c.y0, s = Math.max(w, h);
  const sq = new Uint8Array(s * s), ox = (s - w) >> 1, oy = (s - h) >> 1;
  for (const p of c.pixels) { const x = p % W, y = (p - x) / W; sq[(y - c.y0 + oy) * s + x - c.x0 + ox] = 1; }
  // area resampling: every target cell averages the source area it covers
  const out = new Float64Array(N * N), k = s / N;
  for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) {
    let sum = 0;
    for (let y = Math.floor(j * k); y < Math.min(s, (j + 1) * k); y++) {
      const fy = Math.min(y + 1, (j + 1) * k) - Math.max(y, j * k);
      for (let x = Math.floor(i * k); x < Math.min(s, (i + 1) * k); x++) {
        if (sq[y * s + x]) sum += fy * (Math.min(x + 1, (i + 1) * k) - Math.max(x, i * k));
      }
    }
    out[j * N + i] = sum / (k * k);
  }
  return out;
}

export const packGrid = g => Array.from(g, v => Math.max(0, Math.min(15, Math.round(v * 15))).toString(16)).join('');

/** A grid as a direction (mean taken out, length 1), so that the dot product of two is their likeness. */
export function unit(a) {
  const v = Float64Array.from(a); let m = 0; for (const x of v) m += x; m /= v.length;
  let n = 0; for (let i = 0; i < v.length; i++) { v[i] -= m; n += v[i] * v[i]; }
  n = Math.sqrt(n) || 1; for (let i = 0; i < v.length; i++) v[i] /= n;
  return v;
}

/** set: { label: [packed, ...] } -> classify(grid) = { label, score } (cosine similarity, best template). */
export function matcher(set) {
  const list = Object.entries(set).flatMap(([label, ps]) => ps.map(p => ({ label, v: unit(Array.from(p, ch => parseInt(ch, 16))) })));
  return grid => {
    const v = unit(grid); let label = null, score = -1;
    for (const t of list) { let d = 0; for (let i = 0; i < v.length; i++) d += v[i] * t.v[i]; if (d > score) { score = d; label = t.label; } }
    return { label, score };
  };
}
