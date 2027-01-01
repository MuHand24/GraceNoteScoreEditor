// Usage: node tools/evaluate.js jianpu|staff [name filter] [--show]
// Scores a reader (on prepared pages, as the import does) against recognition-test/truth and reports beat sums for every sample of that kind.
import { readFileSync, readdirSync } from 'node:fs';
import { readPgm } from './pgm.js';
import { prepare } from '../src/reader/prepare.js';
const root = new URL('..', import.meta.url), U = p => new URL(encodeURI(p).replaceAll('#', '%23'), root);
const [kind, ...rest] = process.argv.slice(2), show = rest.includes('--show'), filter = rest.find(a => a !== '--show') ?? '';
const read = kind === 'jianpu' ? (await import('../src/reader/jianpu.js')).readJianpu : (await import('../src/reader/staff.js')).readStaff;
const BEATS = { w: 4, h: 2, q: 1, e: .5, s: .25, t: .125 };
export const parse = s => s.trim().split(/\s+/).filter(Boolean).map(t => {
  const m = /^(.+)\/([whqest])(\.{0,2})(\*3)?([~()]*)$/.exec(t); if (!m) throw new Error('bad token ' + t);
  return { pitch: m[1], beats: BEATS[m[2]] * [1, 1.5, 1.75][m[3].length] * (m[4] ? 2 / 3 : 1), tie: m[5].includes('~'), raw: t };
});
function align(a, b) { // minimum edit distance; returns matched pairs
  const n = a.length, m = b.length, c = Array.from({ length: n + 1 }, () => new Float64Array(m + 1));
  const sub = (x, y) => (x.pitch !== y.pitch ? 1 : 0) + (Math.abs(x.beats - y.beats) > 1e-6 ? .5 : 0);
  for (let i = 0; i <= n; i++) for (let j = 0; j <= m; j++) c[i][j] = !i || !j ? i + j : Math.min(c[i - 1][j - 1] + sub(a[i - 1], b[j - 1]), c[i - 1][j] + 1, c[i][j - 1] + 1);
  const out = []; let i = n, j = m;
  while (i && j) { if (c[i][j] === c[i - 1][j - 1] + sub(a[i - 1], b[j - 1])) out.push([a[--i], b[--j]]); else if (c[i][j] === c[i - 1][j] + 1) i--; else j--; }
  return out;
}
const JIANPU = n => n.includes('second_sample_simple') || ['above all', '只為你國你名', '神真是我的力量', '宇宙歡唱'].includes(n);
const all = readdirSync(U('.cache/pgm/')).map(f => f.replace(/\.pgm$/, '')).filter(n => JIANPU(n) === (kind === 'jianpu') && n.includes(filter));
const truths = JSON.parse(readFileSync(U('recognition-test/truth/index.json'), 'utf8'));
for (const name of all) {
  const t0 = performance.now(); let r;
  try { r = read(prepare(readPgm(U(`.cache/pgm/${name}.pgm`))).image); } catch (e) { console.log(`${name}: ERROR ${e.stack.split('\n').slice(0, 3).join(' ')}`); continue; }
  const ms = Math.round(performance.now() - t0), M = r.measures.map(m => parse(m.notes));
  const [num, den] = (r.time ?? '4/4').split('/').map(Number), full = num * 4 / den;
  const good = M.filter(m => Math.abs(m.reduce((s, t) => s + t.beats, 0) - full) < 1e-6).length;
  let line = `${name}: key ${r.key} time ${r.time}, ${M.length} measures, ${M.flat().length} notes, beats ok ${good}/${M.length}, ${ms}ms`;
  const t = truths.find(t => t.sample === name);
  if (t) {
    const T = readFileSync(U('recognition-test/truth/' + t.file), 'utf8').split('\n').filter(l => l.trim()).map(l => parse(l.slice(l.indexOf(':') + 1)));
    const a = T.flat(), b = M.flat(), p = align(a, b), pct = n => `${n}/${a.length}`;
    line += `\n   TRUTH pitch ${pct(p.filter(([x, y]) => x.pitch === y.pitch).length)}, duration ${pct(p.filter(([x, y]) => Math.abs(x.beats - y.beats) < 1e-6).length)}, both ${pct(p.filter(([x, y]) => x.pitch === y.pitch && Math.abs(x.beats - y.beats) < 1e-6).length)}, extra ${b.length - p.length}, ties ${p.filter(([x, y]) => x.tie && y.tie).length}/${a.filter(x => x.tie).length} (false ${p.filter(([x, y]) => !x.tie && y.tie).length}), measures ${M.length}/${T.length}`;
  }
  console.log(line);
  if (show) r.measures.forEach((m, i) => { const s = M[i].reduce((s, t) => s + t.beats, 0); console.log(`   ${String(i + 1).padStart(3)} s${m.system} ${Math.abs(s - full) < 1e-6 ? ' ' : '!' + +s.toFixed(3)}  ${m.notes}`); });
}
