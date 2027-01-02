// The shared mode without Google, for development: node tools/serve-shared.js [port] [--old | --api2] [--full]
// Serves this folder with the real backend/Code.gs run in memory (test/data/gas.js). Open http://localhost:<port>/ and
// choose who to be, or go to /as/<email>. Everything is made up and forgotten when the server stops.
// --old answers like a backend from before the permissions, --api2 like one from before names, log and backup; --full refuses every write, like a full Drive. Only the answers of this server differ: no file is changed.
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize, sep, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createBackend, OWNER, CLIENT_ID } from '../test/data/gas.js';
import { oldBackend } from '../test/data/old-backend.js';
import { blankScore, newMeasure, newNote } from '../src/core/score.js';
import { toMusicXML } from '../src/core/musicxml.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2), old = args.includes('--old') ? 0 : args.includes('--api2') ? 2 : null, port = Number(args.find(a => /^\d+$/.test(a))) || 8124;
const mime = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.json': 'application/json', '.wasm': 'application/wasm', '.png': 'image/png', '.pdf': 'application/pdf' };

const ALL = ['week', 'import', 'edit', 'remove'];
const PEOPLE = [
  [OWNER, 'admin', undefined, '管理員'],
  ['second-admin@example.com', 'admin', undefined, '另一位管理員'],
  ['member@example.com', 'member', ALL, '成員，四項都有'],
  ['no-week@example.com', 'member', ALL.filter(p => p !== 'week'), '成員，不能排歌單'],
  ['no-import@example.com', 'member', ALL.filter(p => p !== 'import'), '成員，不能匯入'],
  ['no-edit@example.com', 'member', ALL.filter(p => p !== 'edit'), '成員，不能編輯'],
  ['no-remove@example.com', 'member', ALL.filter(p => p !== 'remove'), '成員，不能刪除'],
  ['reader@example.com', 'member', [], '成員，只能看'],
];
const SONGS = [['山邊的早晨', 'C', 76], ['小河慢慢流', 'G', 92], ['晴天的風', 'D', 120], ['一盞燈', 'F', 68], ['田野之歌', 'E', 104]];

/* ---------- made-up data ---------- */

const real = createBackend();
const backend = old === null ? real : oldBackend(real, old);

const day = 86400_000, pad = n => String(n).padStart(2, '0');
const iso = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const sunday = weeks => { const d = new Date(); d.setHours(12); return iso(new Date(d.getTime() + ((7 - d.getDay()) % 7 + 7 * weeks) * day)); };

function song([title, key, tempo], n) {
  const line = ['C4 E4 G4 E4', 'D4 F4 A4 F4', 'E4 G4 C5 G4', 'D4 D4 C4 C4'];
  const score = blankScore({ title, key: 'C', time: '4/4', tempo });
  const measures = [...line, ...line].map((bar, i) => newMeasure({
    notes: bar.split(' ').map((p, k) => newNote({ p: { step: p[0], alter: 0, oct: Number(p[1]) }, lyrics: [[...'風吹雲走花開草長山高水深'][(i * 4 + k + n) % 12]] })),
    section: i === 0 ? 'V' : i === 4 ? 'C' : null, newSystem: i === 4,
  }));
  return { ...score, key, measures, source: 'blank' };
}

function fill() {
  const must = body => { const a = real.post(body); if (!a.ok) throw new Error(`${body.action}: ${a.error.message}`); return a.data; };
  const session = real.login(OWNER);
  for (const [email, role, perms] of PEOPLE.slice(1)) must({ action: 'saveMember', session, email, role, perms });
  const songs = SONGS.map(song);
  for (const score of songs) must({ action: 'saveSong', session, score, musicxml: toMusicXML(score) });
  const item = (i, key) => ({ songId: songs[i].id, title: songs[i].title, key, order: ['V', 'C', 'C'], tempo: songs[i].tempo });
  must({ action: 'saveWeek', session, week: { date: sunday(-1), items: [item(0, 'D'), item(3, 'F')], rev: 0 } });
  must({ action: 'saveWeek', session, week: { date: sunday(0), items: [item(0, 'C'), item(1, 'A'), item(2, 'D')], rev: 0 } });
}
fill();
if (args.includes('--full')) Object.assign(real.state, { readOnly: true, storageUsed: () => 14.9 * 1024 ** 3 });

/* ---------- what this server answers differently from the files ---------- */

// the id is only there to switch the shared mode on; Google is never asked
const CONFIG = `export default ${JSON.stringify({ clientId: CLIENT_ID, apiUrl: '/api' })};`;
const LOGIN = `import { h, replace } from './dom.js';
export function show(root, ctx, { message } = {}) {
  replace(root, h('main', { class: 'view container' }, h('h1', null, '用誰的身分？'), h('p', { class: 'warn', role: 'alert' }, message),
    h('ul', null, ${JSON.stringify(PEOPLE.map(([email, , , about]) => [email, about]))}.map(([email, about]) => h('li', null, h('a', { class: 'link', href: '/as/' + email }, email + '（' + about + '）'))))));
}`;
const KEY = 'gnse.session'; // where src/data/remote.js keeps it
const enter = session => `try { localStorage.setItem(${JSON.stringify(KEY)}, ${JSON.stringify(session)}); } catch {}\nlocation.replace('/');`;

async function bodyOf(request) {
  const parts = [];
  for await (const part of request) parts.push(part);
  return Buffer.concat(parts).toString('utf8');
}

createServer(async (q, r) => {
  const send = (type, body, status = 200) => r.writeHead(status, { 'content-type': mime[type], 'cache-control': 'no-store' }).end(body);
  try {
    const path = decodeURIComponent(new URL(q.url, 'http://x').pathname);
    if (path === '/api' && q.method === 'POST') return send('.json', JSON.stringify(backend.post(await bodyOf(q))));
    if (path === '/src/config.js') return send('.js', CONFIG);
    if (path === '/src/ui/login.js') return send('.js', LOGIN);
    if (path.startsWith('/as/')) {
      const email = path.slice(4);
      if (!PEOPLE.some(p => p[0] === email)) return send('.html', 'nobody by that address', 404);
      return send('.html', `<!doctype html><meta charset="utf-8"><title>…</title><script>${enter(real.login(email))}</script>`);
    }
    const file = join(root, normalize(path.endsWith('/') ? path + 'index.html' : path));
    if (!file.startsWith(join(root, sep)) && file !== root || /[\\/]\./.test(file.slice(root.length))) throw 0;
    send(extname(file).toLowerCase() in mime ? extname(file).toLowerCase() : '.json', await readFile(file));
  } catch { r.writeHead(404).end('not found'); }
}).listen(port, '127.0.0.1', () => {
  console.log(`http://localhost:${port}/  ${old === null ? 'backend/Code.gs' : `an old backend, api ${old}`}`);
  for (const [email, , , about] of PEOPLE) console.log(`  /as/${email}  ${about}`);
});
