// Staff detection and extraction of flattened, size-normalised staff strips.

export const SP = 20;            // staff spacing inside a strip
export const MID = 160;          // row of the middle line inside a strip
export const HEIGHT = 320;
export const LINE_Y = [120, 140, 160, 180, 200];

const median = a => { const s = [...a].sort((p, q) => p - q); return s[s.length >> 1]; };

/** Rows that are mostly dark within a vertical slice of the page. */
function linesInSlice(img, xa, xb, threshold) {
  const { width: W, height: H, data } = img, rows = [];
  const frac = new Float32Array(H);
  for (let y = 0; y < H; y++) { let n = 0; for (let x = xa; x < xb; x++) if (data[y * W + x] < threshold) n++; frac[y] = n / (xb - xa); }
  for (let y = 0; y < H; y++) {
    if (frac[y] < .65) continue;
    let e = y, sum = 0, weight = 0;
    while (e < H && frac[e] >= .65) { sum += e * frac[e]; weight += frac[e]; e++; }
    if (e - y <= 9) rows.push(sum / weight);
    y = e;
  }
  return rows;
}

function fivesInSlice(rows) {
  const out = [];
  for (let i = 0; i < rows.length; i++) for (let j = i + 1; j < rows.length; j++) {
    const d = rows[j] - rows[i];
    if (d < 4) continue;
    if (d > 45) break;
    const tol = Math.max(1.3, d * .2), found = [rows[i], rows[j]];
    for (let k = 2; k < 5; k++) {
      const want = found[k - 1] + d;
      const hit = rows.find(r => Math.abs(r - want) <= tol);
      if (hit === undefined) break;
      found.push(hit);
    }
    if (found.length === 5) {
      const sp = (found[4] - found[0]) / 4, c = found.reduce((s, v) => s + v, 0) / 5;
      if (!out.some(o => Math.abs(o.c - c) < sp * 2)) out.push({ c, sp });
      break;
    }
  }
  return out;
}

export function findStaves(img) {
  const { width: W, height: H, data } = img;
  const threshold = 180, slice = Math.max(24, Math.floor(W / 28));
  const clusters = [];
  for (let xa = 0, i = 0; xa + slice <= W; xa += slice, i++) {
    for (const f of fivesInSlice(linesInSlice(img, xa, xa + slice, threshold))) {
      const x = xa + slice / 2;
      let best = null;
      for (const cl of clusters) {
        const last = cl.pts[cl.pts.length - 1];
        const reach = f.sp * (.8 + (x - last.x) / slice * .25);
        if (Math.abs(last.c - f.c) < reach && Math.abs(last.sp - f.sp) < f.sp * .2 && last.x !== x) { best = cl; break; }
      }
      if (best) best.pts.push({ x, ...f }); else clusters.push({ pts: [{ x, ...f }] });
    }
  }
  let staves = clusters.filter(cl => cl.pts.length >= 6).map(cl => ({ pts: cl.pts, sp: median(cl.pts.map(p => p.sp)), c: median(cl.pts.map(p => p.c)) }));
  if (!staves.length) return [];
  const sp = median(staves.map(s => s.sp));
  // a long staff of another size (cue notes, say) is not read, and the reader has to say so
  const long = s => s.pts[s.pts.length - 1].x - s.pts[0].x > W * .4;
  const skipped = staves.filter(s => Math.abs(s.sp - sp) >= sp * .25 && long(s)).length;
  staves = staves.filter(s => Math.abs(s.sp - sp) < sp * .25).sort((a, b) => a.c - b.c);

  const dark = (x, y) => x >= 0 && x < W && y >= 0 && y < H && data[y * W + x] < 200;
  for (const s of staves) {
    // a box or bracket line one space away can stand in for a staff line in one slice: drop such jumps
    const cs = s.pts.map(p => p.c);
    s.pts.forEach((p, i) => { const m = median(cs.slice(Math.max(0, i - 3), i + 4)); if (Math.abs(p.c - m) > s.sp * .6) p.c = m; });
    s.centre = x => {
      const p = s.pts;
      if (x <= p[0].x) return p[0].c;
      for (let i = 1; i < p.length; i++) if (x <= p[i].x) return p[i - 1].c + (p[i].c - p[i - 1].c) * (x - p[i - 1].x) / (p[i].x - p[i - 1].x);
      return p[p.length - 1].c;
    };
    const linesAt = x => {
      const c = Math.round(s.centre(x)); let n = 0;
      for (let k = -2; k <= 2; k++) { const y = Math.round(c + k * s.sp); if (dark(x, y) || dark(x, y - 1) || dark(x, y + 1)) n++; }
      return n;
    };
    const walk = (from, dir) => {
      let x = from, last = from, miss = 0;
      while (x > 0 && x < W - 1 && miss < s.sp * 1.5) { x += dir; if (linesAt(x) >= 4) { last = x; miss = 0; } else miss++; }
      return last;
    };
    s.x0 = walk(Math.round(s.pts[0].x), -1);
    s.x1 = walk(Math.round(s.pts[s.pts.length - 1].x), 1);
    refine(img, s);
  }
  // one staff can be found twice, in two stretches: each is then walked out to the whole of it
  const twice = (a, b) => Math.min(a.x1, b.x1) > Math.max(a.x0, b.x0) && Math.abs(a.centre((a.x0 + a.x1) / 2) - b.centre((a.x0 + a.x1) / 2)) < sp * 2;
  staves = staves.filter((s, i) => !staves.some((o, j) => j !== i && twice(s, o) && (o.pts.length > s.pts.length || o.pts.length === s.pts.length && j < i)));
  staves.skipped = skipped;
  return staves;
}

/** Follow the lines column by column (scans can be bent): best path of the centre around the coarse estimate. */
function refine(img, s) {
  const { width: W, height: H, data } = img, coarse = s.centre, sp = s.sp;
  const R = Math.round(sp * 1.4), N = 2 * R + 1;
  const xa = Math.max(0, Math.round(s.x0 - sp * 2)), xb = Math.min(W - 1, Math.round(s.x1 + sp));
  const dark = (x, y) => y >= 0 && y < H && data[(y | 0) * W + x] < 170 ? 1 : 0;
  let prev = new Float64Array(N);
  const back = [];
  for (let x = xa; x <= xb; x++) {
    const c = coarse(x), next = new Float64Array(N), from = new Int16Array(N);
    for (let i = 0; i < N; i++) {
      const y = c + i - R + .5;
      let score = -Math.abs(i - R) / sp * 1.2;
      // a line position is never white; line-like ink counts most, so beams and heads cannot pull the path a line up or down
      for (let k = -2; k <= 2; k++) {
        const v = y + k * sp;
        if (!dark(x, v) && !dark(x, v - 1) && !dark(x, v + 1)) score -= 1;
        else if (!dark(x, v - sp * .35) && !dark(x, v + sp * .35)) score += 1;
        else score += .3;
      }
      let best = -Infinity, bj = i;
      for (let j = Math.max(0, i - 2); j <= Math.min(N - 1, i + 2); j++) {
        const v = prev[j] - Math.abs(i - j) * 1;
        if (v > best) { best = v; bj = j; }
      }
      next[i] = best + score; from[i] = bj;
    }
    prev = next; back.push(from);
  }
  const path = new Float64Array(back.length);
  let i = prev.indexOf(Math.max(...prev));
  for (let k = back.length - 1; k >= 0; k--) { path[k] = coarse(xa + k) + i - R; i = back[k][i]; }
  // smooth out single-column jitter
  const h = Math.round(sp * .6), sum = new Float64Array(path.length + 1);
  for (let k = 0; k < path.length; k++) sum[k + 1] = sum[k] + path[k];
  for (let k = 0; k < path.length; k++) { const r = Math.min(h, k, path.length - 1 - k); path[k] = (sum[k + r + 1] - sum[k - r]) / (2 * r + 1); }
  // a straight staff keeps the smooth coarse estimate; the traced path is only for bent scans
  if (path.every((y, k) => Math.abs(y - coarse(xa + k)) < sp * .4)) return;
  s.centre = x => {
    const k = Math.max(0, Math.min(path.length - 1, x - xa)), a = Math.floor(k), b = Math.min(path.length - 1, a + 1);
    return path[a] + (path[b] - path[a]) * (k - a);
  };
}

// Printed hairlines are often grey, and fainter than the fixed levels used here and by the reader.
const BLACK = 60, FAINT = 140, DARKEN = 4, PAPER = 225, TINY = 8;

/**
 * The page with its hairlines made dark: grey pixels with paper a little way to both sides, above and below,
 * left and right, or corner to corner. Solid shapes and their soft edges are left as they are, so nothing else grows fatter.
 */
const curveOf = power => Uint8Array.from({ length: 256 }, (_, v) => Math.round(255 * (v / 255) ** power));

function darkenHairlines({ width: W, height: H, data }) {
  const curve = curveOf(DARKEN);
  const out = Uint8Array.from(data), side = 2 * W;
  for (let y = 2; y < H - 2; y++) for (let x = 2, k = y * W + 2; x < W - 2; x++, k++) {
    const v = data[k];
    // diagonally too: where a barline crosses a staff line, only the corners are paper
    if (v <= PAPER && [side, 2, side + 2, side - 2].some(d => data[k - d] > PAPER && data[k + d] > PAPER)) out[k] = curve[v];
  }
  return { width: W, height: H, data: out };
}

/** The usual darkness of the staff lines in `img` where `staves` say they run. */
function lineLevel(img, staves) {
  const { width: W, height: H, data } = img, found = [];
  for (const s of staves) for (let x = Math.ceil(s.x0); x < s.x1; x += 7) {
    const c = s.centre(x);
    for (let k = -2; k <= 2; k++) {
      const y = Math.round(c + k * s.sp);
      let darkest = 255;
      for (let v = Math.max(0, y - 1); v <= Math.min(H - 1, y + 1); v++) darkest = Math.min(darkest, data[v * W + x]);
      found.push(darkest);
    }
  }
  return found.length ? median(found) : 0;
}

/**
 * The page with its hairlines darkened, where the staff lines are so faint that staves would be missed or
 * read without their barlines; otherwise the page itself. `staves` are those found on the returned picture.
 */
export function solidPage(img) {
  const plain = findStaves(img);
  // lines printed black need no second look
  if (plain.length && lineLevel(img, plain) < BLACK) return { image: img, staves: plain };
  const dark = darkenHairlines(img);
  const staves = findStaves(dark);
  if (!(staves.length > plain.length || staves.length && lineLevel(img, staves) > FAINT)) return { image: img, staves: plain };
  if (staves[0].sp >= TINY) return { image: dark, staves };
  // in a very small picture the notes are as faint as the lines: darken everything a little first
  const curve = curveOf(2);
  const heavy = darkenHairlines({ width: img.width, height: img.height, data: img.data.map(v => curve[v]) });
  const found = findStaves(heavy);
  return found.length >= staves.length ? { image: heavy, staves: found } : { image: dark, staves };
}

/** Is there a continuous vertical stroke joining the left edges of two staves (brace / grand staff)? */
export function joined(img, a, b) {
  const { width: W, data } = img;
  const x0 = Math.round(Math.min(a.x0, b.x0));
  for (let x = Math.max(0, x0 - Math.round(a.sp * 2.5)); x < Math.min(W, x0 + Math.round(a.sp)); x++) {
    const y0 = Math.round(a.centre(a.x0) + 2 * a.sp), y1 = Math.round(b.centre(b.x0) - 2 * b.sp);
    let n = 0;
    for (let y = y0; y < y1; y++) {
      if (data[y * W + x] < 160 || data[y * W + x + 1] < 160 || data[y * W + x - 1] < 160) n++;
    }
    if (y1 > y0 && n / (y1 - y0) > .97) return true;
  }
  return false;
}

/** Resample one staff to a flat strip with spacing SP. Returns ink mask (1 = ink) plus mapping back to the page. */
export function extractStrip(img, staff) {
  const { width: W, height: H, data } = img, k = staff.sp / SP;
  const left = Math.max(0, staff.x0 - staff.sp * 2), right = Math.min(W - 1, staff.x1 + staff.sp);
  const w = Math.max(1, Math.floor((right - left) / k));
  const gray = new Uint8Array(w * HEIGHT).fill(255);
  for (let u = 0; u < w; u++) {
    const x = left + u * k, ix = Math.min(W - 2, Math.floor(x)), a = x - ix, c = staff.centre(x);
    for (let v = 0; v < HEIGHT; v++) {
      const y = c + (v - MID) * k, iy = Math.floor(y), b = y - iy;
      if (iy < 0 || iy >= H - 1) continue;
      const o = iy * W + ix;
      gray[v * w + u] = (data[o] * (1 - a) + data[o + 1] * a) * (1 - b) + (data[o + W] * (1 - a) + data[o + W + 1] * a) * b;
    }
  }
  const ink = new Uint8Array(w * HEIGHT);
  for (let i = 0; i < ink.length; i++) ink[i] = gray[i] < 155 ? 1 : 0;
  return {
    w, h: HEIGHT, ink, gray,
    start: (staff.x0 - left) / k, end: (staff.x1 - left) / k,
    toPage: (u, v) => ({ x: left + u * k, y: staff.centre(left + u * k) + (v - MID) * k }),
  };
}

/** Exact line rows in the strip (they may be off by a pixel or two from the ideal ones) and line thickness. */
export function measureLines(strip) {
  const { w, ink } = strip;
  const rows = LINE_Y.map(ly => {
    const cnt = [];
    for (let v = ly - 6; v <= ly + 6; v++) { let n = 0; for (let u = 0; u < w; u++) n += ink[v * w + u]; cnt.push(n); }
    const max = Math.max(...cnt); let s = 0, t = 0;
    cnt.forEach((n, i) => { if (n > max * .7) { s += (ly - 6 + i) * n; t += n; } });
    return t ? s / t : ly;
  });
  const runs = [];
  for (let u = 0; u < w; u += 3) for (const r of rows) {
    let v = Math.round(r);
    if (!ink[v * w + u]) continue;
    let a = v, b = v;
    while (ink[(a - 1) * w + u]) a--;
    while (ink[(b + 1) * w + u]) b++;
    if (b - a < 8) runs.push(b - a + 1);
  }
  return { rows, thick: runs.length ? median(runs) : 2 };
}

export function removeLines(strip, lines) {
  const { w, ink } = strip, out = Uint8Array.from(ink);
  for (let u = 0; u < w; u++) for (const r of lines.rows) {
    const c = Math.round(r);
    let v = [c, c - 1, c + 1].find(y => ink[y * w + u]);
    if (v === undefined) continue;
    let a = v, b = v;
    while (ink[(a - 1) * w + u]) a--;
    while (ink[(b + 1) * w + u]) b++;
    if (b - a + 1 <= lines.thick + 2) for (let y = a; y <= b; y++) out[y * w + u] = 0;
  }
  return out;
}
