// Evens out the light of a page photo or scan and straightens it, before any reader looks at it.
// Runs in the browser and in Node; no dependencies. The ideas (judge ink against the paper around it,
// measure the page's slope first, work on a corrected page) are those of established OMR work.
//
// prepare(gray) -> { image, changed, angle, bend, lit, toPage(x, y) }
// A page that needs nothing is returned as the very same object, and weak evidence means "needs nothing".

const MAX_PIXELS = 16e6, SAMPLE = 60000, GREY_PRINT = 1.8;
// What a bend may be, as shares of the page width: less is not worth a resampling, more is no sheet of paper.
const LEAST_BEND = .006, MOST_BEND = .025;
const clamp = (v, lo, hi) => v < lo ? lo : v > hi ? hi : v;
const quantile = (values, q) => { const s = [...values].sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.floor(q * s.length))]; };

// ---- light ----

/** The paper level of every tile (a high percentile of its grey values) and which tiles are paper at all. */
function paperTiles({ width: W, height: H, data }) {
  const size = Math.max(16, Math.round(W / 48));
  const nx = Math.max(1, Math.round(W / size)), ny = Math.max(1, Math.round(H / size));
  const raw = new Float64Array(nx * ny), hist = new Int32Array(256);
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
    const x0 = Math.floor(i * W / nx), x1 = Math.floor((i + 1) * W / nx), y0 = Math.floor(j * H / ny), y1 = Math.floor((j + 1) * H / ny);
    hist.fill(0);
    for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) hist[data[y * W + x]]++;
    let left = (x1 - x0) * (y1 - y0) * .15, v = 255;
    while (v > 0 && (left -= hist[v]) > 0) v--;
    raw[j * nx + i] = v;
  }
  // Light changes gently across a page; the edge of the page against a table does not. So paper is what can
  // be reached from the brightest tiles without a sudden drop.
  const ref = quantile(raw, .9), paper = new Uint8Array(nx * ny), queue = [];
  for (let k = 0; k < raw.length; k++) if (raw[k] >= ref * .92) { paper[k] = 1; queue.push(k); }
  const around = (k, fn) => {
    const i = k % nx, j = (k - i) / nx;
    if (i) fn(k - 1); if (i < nx - 1) fn(k + 1); if (j) fn(k - nx); if (j < ny - 1) fn(k + nx);
  };
  while (queue.length) {
    const k = queue.pop();
    around(k, q => { if (!paper[q] && raw[q] > raw[k] * .8 && raw[q] > ref * .2) { paper[q] = 1; queue.push(q); } });
  }
  // a hard shadow drops suddenly too, but stays far lighter than a table: never give that up as surroundings
  raw.forEach((v, k) => { if (v > ref * .45) paper[k] = 1; });
  // what is not paper counts as surroundings only when it reaches the edge of the picture; a dark patch
  // inside the page (a solid title box, a picture) is left as it is
  const outside = new Uint8Array(nx * ny);
  for (let k = 0; k < raw.length; k++) {
    const i = k % nx, j = (k - i) / nx;
    if (!paper[k] && (!i || !j || i === nx - 1 || j === ny - 1)) { outside[k] = 1; queue.push(k); }
  }
  while (queue.length) around(queue.pop(), q => { if (!paper[q] && !outside[q]) { outside[q] = 1; queue.push(q); } });

  // fill in the other tiles from their neighbours, then close small holes (tiles that are mostly ink)
  const level = Float64Array.from(raw, (v, k) => paper[k] ? v : NaN);
  for (let pass = 0; pass < nx + ny && level.some(Number.isNaN); pass++) {
    const next = Float64Array.from(level);
    level.forEach((v, k) => {
      if (!Number.isNaN(v)) return;
      let sum = 0, n = 0;
      around(k, q => { if (!Number.isNaN(level[q])) { sum += level[q]; n++; } });
      if (n) next[k] = sum / n;
    });
    level.set(next);
  }
  const filter = (src, pick) => Float64Array.from(src, (_, k) => {
    const i = k % nx, j = (k - i) / nx, near = [];
    for (let b = Math.max(0, j - 1); b <= Math.min(ny - 1, j + 1); b++) for (let a = Math.max(0, i - 1); a <= Math.min(nx - 1, i + 1); a++) near.push(src[b * nx + a]);
    return pick(near);
  });
  const closed = filter(filter(level, n => Math.max(...n)), n => Math.min(...n));
  return { nx, ny, outside, level: closed, papers: [...raw].filter((_, k) => paper[k]) };
}

/**
 * Paper level anywhere on the page (bilinear between tile centres), worked out when asked for: one row at a
 * time, or one pixel, rather than a map as large as the page.
 */
function paperLevel(W, H, { nx, ny, level }) {
  const rowAt = y => {
    const fy = clamp((y + .5) * ny / H - .5, 0, ny - 1), j = Math.floor(fy);
    return [j * nx, Math.min(ny - 1, j + 1) * nx, fy - j];
  };
  const left = new Int32Array(W), right = new Int32Array(W), share = new Float64Array(W);
  for (let x = 0; x < W; x++) {
    const fx = clamp((x + .5) * nx / W - .5, 0, nx - 1);
    left[x] = Math.floor(fx); right[x] = Math.min(nx - 1, left[x] + 1); share[x] = fx - left[x];
  }
  const column = new Float32Array(nx), line = new Float32Array(W);
  return {
    /** The same buffer every time. */
    row(y) {
      const [j, j1, b] = rowAt(y);
      for (let i = 0; i < nx; i++) column[i] = level[j + i] * (1 - b) + level[j1 + i] * b;
      for (let x = 0; x < W; x++) line[x] = column[left[x]] * (1 - share[x]) + column[right[x]] * share[x];
      return line;
    },
    at(x, y) {
      const [j, j1, b] = rowAt(y), i = left[x], i1 = right[x], a = share[x];
      return (level[j + i] * (1 - b) + level[j1 + i] * b) * (1 - a) + (level[j + i1] * (1 - b) + level[j1 + i1] * b) * a;
    },
  };
}

/** Turns the dark surroundings of a photographed page white: from the tiles outside, along dark pixels. */
function clearSurroundings({ width: W, height: H, data }, out, paper, { nx, ny, outside }) {
  const tileX = Int32Array.from({ length: W }, (_, x) => Math.min(nx - 1, Math.floor(x * nx / W)));
  const tileRow = y => Math.min(ny - 1, Math.floor(y * ny / H)) * nx;
  // the zone reaches one tile into the paper, where the edge of the page runs
  const zone = new Uint8Array(nx * ny);
  outside.forEach((v, k) => {
    if (!v) return;
    const i = k % nx, j = (k - i) / nx;
    for (let b = Math.max(0, j - 1); b <= Math.min(ny - 1, j + 1); b++) for (let a = Math.max(0, i - 1); a <= Math.min(nx - 1, i + 1); a++) zone[b * nx + a] = 1;
  });
  const seen = new Uint8Array(W * H);
  for (let y = 0, k = 0; y < H; y++) for (let x = 0, row = tileRow(y); x < W; x++, k++) if (outside[row + tileX[x]]) { seen[k] = 1; out[k] = 255; }
  // only pixels that may spread further are ever waiting, so the list stays short
  const stack = [];
  const spread = (x, y) => {
    const q = y * W + x, t = tileRow(y) + tileX[x];
    if (seen[q] || !zone[t] || !(data[q] < Math.fround(paper.at(x, y)) * .72)) return;
    seen[q] = 1; out[q] = 255; stack.push(q);
  };
  const around = (x, y) => {
    if (x) spread(x - 1, y); if (x < W - 1) spread(x + 1, y);
    if (y) spread(x, y - 1); if (y < H - 1) spread(x, y + 1);
  };
  const drain = () => { while (stack.length) { const k = stack.pop(), x = k % W; around(x, (k - x) / W); } };
  for (let y = 0; y < H; y++) for (let x = 0, row = tileRow(y); x < W; x++) if (outside[row + tileX[x]]) { around(x, y); drain(); }
}

/** -> a re-lit copy, or null when the page is already white paper with black ink. */
function relight(image) {
  const { width: W, height: H, data } = image;
  const tiles = paperTiles(image);
  if (!tiles.papers.length) return null;
  const low = quantile(tiles.papers, .03), high = quantile(tiles.papers, .97), middle = quantile(tiles.papers, .5);
  const surrounded = tiles.outside.reduce((s, v) => s + v, 0) > tiles.outside.length * .01;
  const paper = paperLevel(W, H, tiles);
  // how dark the ink is, as a share of the paper around it; a table around the page is no ink
  const hist = new Int32Array(100), { nx, ny, outside } = tiles;
  let ink = 0, sampled = 0;
  for (let y = 0, k = 0; y < H; y++) {
    const line = paper.row(y), row = Math.min(ny - 1, Math.floor(y * ny / H)) * nx;
    for (; k < (y + 1) * W; k += 3) {
      const x = k - y * W;
      if (outside[row + Math.min(nx - 1, Math.floor(x * nx / W))]) continue;
      sampled++;
      const r = data[k] / line[x];
      if (r < .75) { hist[Math.floor(r * 100)]++; ink++; }
    }
  }
  if (ink < sampled * .003 || middle < 60) return null; // blank, or too dark to make anything of
  let black = 0;
  for (let left = ink * .2; black < 74 && (left -= hist[black]) > 0;) black++;
  black /= 100;
  const uneven = high - low > 30 || middle < 228 || black > .36;
  if (!uneven && !surrounded) return null;
  const out = new Uint8Array(W * H), white = .93, k0 = Math.min(.55, black);
  for (let y = 0, k = 0; y < H; y++) {
    const line = paper.row(y);
    for (let x = 0; x < W; x++, k++) out[k] = clamp((data[k] / line[x] - k0) / (white - k0), 0, 1) * 255 + .5;
  }
  if (surrounded) clearSurroundings(image, out, paper, tiles);
  return { width: W, height: H, data: out };
}

// ---- shape ----

/**
 * Ink of a reduced copy (about 1100 px wide) as points [x, y, weight] in page pixels. Hairline grey staff
 * lines are the straightest thing on a page and must not be missed: where counting every clearly grey place
 * finds far more than counting the dark ones, the print itself is grey, and all of it counts.
 */
function inkPoints({ width: W, height: H, data }) {
  const f = Math.max(1, Math.round(W / 1100)), w = Math.floor(W / f), h = Math.floor(H / f);
  // [level below which a pixel is ink, least share of it in a point]
  const levels = [[200, .12], [235, .07]].map(([paper, least]) => ({ paper, least, xs: [], ys: [], ws: [] }));
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) for (const { paper, least, xs, ys, ws } of levels) {
    let sum = 0;
    for (let j = 0; j < f; j++) for (let i = 0; i < f; i++) sum += Math.max(0, paper - data[(y * f + j) * W + x * f + i]);
    const v = sum / (f * f * paper);
    if (v > least) { xs.push((x + .5) * f); ys.push((y + .5) * f); ws.push(v); }
  }
  const [dark, grey] = levels, { xs, ys, ws } = grey.xs.length > dark.xs.length * GREY_PRINT ? grey : dark;
  // a dense page says no more about its shape than every third or fourth point of it does
  const every = Math.max(1, Math.ceil(xs.length / SAMPLE)), some = list => Float32Array.from({ length: Math.ceil(list.length / every) }, (_, i) => list[i * every]);
  return { f, n: Math.ceil(xs.length / every), x: some(xs), y: some(ys), w: some(ws), dense: xs.length / (w * h) };
}

/** How sharp the row profile of the points is when each is moved to row(x, y): the sum of squared row weights. */
function sharpness(y, w, unit, bins) {
  bins.fill(0);
  const off = bins.length >> 2;
  for (let i = 0; i < y.length; i++) {
    const p = y[i] / unit + off, b = Math.floor(p), a = p - b;
    bins[b] += w[i] * (1 - a); bins[b + 1] += w[i] * a;
  }
  // smoothed, so that where a line falls between two rows makes no difference
  let s = 0;
  for (let i = 1; i < bins.length - 1; i++) { const v = bins[i - 1] * .25 + bins[i] * .5 + bins[i + 1] * .25; s += v * v; }
  return s;
}

/** The rotation that makes the rows sharpest, in radians, searched within 7 degrees. */
function findAngle(pts, W, H) {
  const bins = new Float64Array(Math.ceil((H + W * .25) / pts.f) * 2), ys = new Float32Array(pts.n);
  const at = deg => {
    const c = Math.cos(deg * Math.PI / 180), s = Math.sin(deg * Math.PI / 180);
    for (let i = 0; i < pts.n; i++) ys[i] = (pts.y[i] - H / 2) * c - (pts.x[i] - W / 2) * s + H / 2;
    return sharpness(ys, pts.w, pts.f, bins);
  };
  let best = 0, top = at(0);
  const level = top;
  const search = (from, to, step) => { for (let a = from; a <= to + 1e-9; a += step) { const v = at(a); if (v > top) { top = v; best = a; } } };
  search(-7, 7, .2);
  search(best - .2, best + .2, .025);
  return { angle: best * Math.PI / 180, gain: top / level };
}

// What a flat page photographed bent or at a slant still shows after rotation: rows that sag or rise across
// the page (Legendre polynomials of u, which a coordinate search can tune one by one) and rows whose slope or
// sag changes down the page (times v). u, v run from -1 to 1 over the page and stay there beyond it (a turned
// page reaches further, where the polynomials would run away).
const p2 = u => (3 * u * u - 1) / 2, p3 = u => (5 * u * u - 3) * u / 2, p4 = u => (35 * u ** 4 - 30 * u * u + 3) / 8, p5 = u => (63 * u ** 4 - 70 * u * u + 15) * u / 8;
const TERMS = [u => u, p2, p3, p4, p5, (u, v) => u * v, (u, v) => p2(u) * v];
const shiftAt = (c, u, v) => TERMS.reduce((s, term, k) => s + c[k] * term(u, v), 0);
const along = (at, size) => clamp((at - size / 2) / (size / 2), -1, 1);
/** The terms that change down the page; they are limited by the height too, so that rows never fold over. */
const DOWN = 5;

/** The vertical displacement field that makes the rows of the rotated points sharpest (coordinate search). */
function findBend(x, y, weights, W, H, unit) {
  const n = x.length, bins = new Float64Array(Math.ceil((H + W * .25) / unit) * 2), moved = new Float32Array(n);
  const basis = TERMS.map(t => Float32Array.from({ length: n }, (_, i) => t(along(x[i], W), along(y[i], H))));
  const c = TERMS.map(() => 0), shift = new Float32Array(n);
  const score = (k, d) => {
    for (let i = 0; i < n; i++) moved[i] = y[i] - shift[i] - (k < 0 ? 0 : basis[k][i] * d);
    return sharpness(moved, weights, unit, bins);
  };
  const level = score(-1);
  let top = level;
  for (let step = W * .006; step > unit * .2; step /= 2) {
    for (let round = 0, better = true; better && round < 6; round++) {
      better = false;
      for (let k = 0; k < c.length; k++) for (const d of [step, -step]) {
        if (Math.abs(c[k] + d) > (k < DOWN ? W * .02 : Math.min(W * .02, H * .1))) continue;
        const v = score(k, d);
        if (v <= top * 1.0005) continue;
        top = v; c[k] += d; better = true;
        for (let i = 0; i < n; i++) shift[i] += basis[k][i] * d;
        break;
      }
    }
  }
  return { c, gain: top / level };
}

/**
 * How much of a field is more than a straight slope: a turned page fitted by a field is nearly all slope,
 * and only rotation may deal with that (it brings the upright strokes upright too).
 * -> the field with the farthest it moves a point (most) and the same without its slope (left).
 */
function measure({ c, gain }, W) {
  const farthest = field => {
    let far = 0;
    for (let u = -1; u <= 1; u += .1) for (const v of [-1, 0, 1]) far = Math.max(far, Math.abs(shiftAt(field, u, v)));
    return far;
  };
  return { c, gain, most: farthest(c), left: farthest([0, ...c.slice(1)]) };
}

/** Slope of the rows and how they bend, or null when the page is level and flat (or says too little). */
function findShape(image) {
  const { width: W, height: H } = image, pts = inkPoints(image);
  // too little ink to tell, or a picture rather than print
  if (pts.n < 1500 || pts.dense > .4) return null;
  const turn = findAngle(pts, W, H);
  const slanted = Math.abs(turn.angle) >= .35 * Math.PI / 180 && turn.gain >= 1.05;
  const search = angle => {
    const c = Math.cos(angle), s = Math.sin(angle);
    const x = Float32Array.from({ length: pts.n }, (_, i) => (pts.x[i] - W / 2) * c + (pts.y[i] - H / 2) * s + W / 2);
    const y = Float32Array.from({ length: pts.n }, (_, i) => (pts.y[i] - H / 2) * c - (pts.x[i] - W / 2) * s + H / 2);
    const found = measure(findBend(x, y, pts.w, W, H, pts.f), W);
    // on a page already known to be out of true, less is enough to believe it is bent as well; a slight bend
    // the readers follow by themselves, and resampling would only soften the page
    const believed = found.gain >= (slanted ? 1.05 : 1.12) && found.most >= W * LEAST_BEND && found.most <= W * MOST_BEND
      // from level, a field that is nearly all slope is just a turned page
      && (angle !== 0 || found.left >= W * LEAST_BEND / 2 && found.left >= found.most * .3);
    return believed ? { angle, bend: found, pts, total: (angle ? turn.gain : 1) * found.gain } : null;
  };
  // Rows that bend can pull the best single angle well away from level, and from there the search for the
  // bend may not find its way back: try it from level too, and keep what ends up sharpest. A slope alone is
  // always the rotation that was measured, never a field.
  const rotation = slanted ? { angle: turn.angle, bend: null, pts, total: turn.gain } : null;
  const found = [rotation, search(0), slanted ? search(turn.angle) : null].filter(Boolean);
  return found.length ? found.reduce((a, b) => b.total > a.total ? b : a) : null;
}

/** One resampling for rotation and bend together. The page grows when turned ink would fall off it. */
function straighten(image, { angle, bend, pts }) {
  const { width: W, height: H, data } = image, c = Math.cos(angle), s = Math.sin(angle), k = bend?.c;
  const shift = (x, y) => k ? shiftAt(k, along(x, W), along(y, H)) : 0;
  const toPage = (px, py) => {
    const x = (px - W / 2) * c + (py - H / 2) * s + W / 2, y = (py - H / 2) * c - (px - W / 2) * s + H / 2;
    return { x, y: y - shift(x, y) };
  };
  let x0 = 0, y0 = 0, x1 = W, y1 = H;
  for (let i = 0; i < pts.n; i++) {
    const p = toPage(pts.x[i], pts.y[i]);
    if (p.x - 4 < x0) x0 = p.x - 4; if (p.x + 4 > x1) x1 = p.x + 4;
    if (p.y - 4 < y0) y0 = p.y - 4; if (p.y + 4 > y1) y1 = p.y + 4;
  }
  x0 = Math.floor(x0); y0 = Math.floor(y0);
  let w = Math.ceil(x1) - x0, h = Math.ceil(y1) - y0;
  // a phone's canvas has a limit: rather lose the corners than grow past it
  if (w * h > MAX_PIXELS && w * h > W * H) { x0 = y0 = 0; w = W; h = H; }
  const out = new Uint8Array(w * h);
  // the shift is linear down each column of the page (and constant beyond it), so two values per column give
  // all of it, and the way back is exact
  const mid = Float64Array.from({ length: w }, (_, i) => shift(i + x0, H / 2));
  const slope = Float64Array.from({ length: w }, (_, i) => (shift(i + x0, H) - mid[i]) / (H / 2));
  for (let j = 0; j < h; j++) {
    const oy = j + y0;
    for (let i = 0; i < w; i++) {
      const ox = i + x0, level = H / 2 + (oy - H / 2 + mid[i]) / (1 - slope[i]);
      const y = level < 0 ? oy + mid[i] - slope[i] * H / 2 : level > H ? oy + mid[i] + slope[i] * H / 2 : level;
      const sx = (ox - W / 2) * c - (y - H / 2) * s + W / 2, sy = (ox - W / 2) * s + (y - H / 2) * c + H / 2;
      const X = Math.floor(sx), Y = Math.floor(sy);
      if (X < -1 || Y < -1 || X >= W || Y >= H) { out[j * w + i] = 255; continue; }
      const a = sx - X, b = sy - Y;
      const at = (p, q) => p < 0 || q < 0 || p >= W || q >= H ? 255 : data[q * W + p];
      const inside = X >= 0 && Y >= 0 && X < W - 1 && Y < H - 1, q = Y * W + X;
      const v = inside ? (data[q] * (1 - a) + data[q + 1] * a) * (1 - b) + (data[q + W] * (1 - a) + data[q + W + 1] * a) * b
        : (at(X, Y) * (1 - a) + at(X + 1, Y) * a) * (1 - b) + (at(X, Y + 1) * (1 - a) + at(X + 1, Y + 1) * a) * b;
      out[j * w + i] = v + .5;
    }
  }
  return { image: { width: w, height: h, data: out }, toPage: (px, py) => { const p = toPage(px, py); return { x: p.x - x0, y: p.y - y0 }; } };
}

export function prepare(image) {
  const same = { image, changed: false, lit: false, angle: 0, bend: 0, toPage: (x, y) => ({ x, y }) };
  if (image.width < 200 || image.height < 200) return same;
  const lit = relight(image), flat = lit ?? image;
  const shape = findShape(flat);
  if (!shape) return lit ? { ...same, image: lit, changed: true, lit: true } : same;
  const out = straighten(flat, shape);
  return { image: out.image, changed: true, lit: !!lit, angle: shape.angle * 180 / Math.PI, bend: shape.bend?.most ?? 0, toPage: out.toPage };
}
