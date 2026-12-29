// Local static server for development: node tools/serve.js [port]
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize, sep } from 'node:path';
const root = process.cwd(), port = +(process.argv[2] || 8123);
const mime = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.json': 'application/json', '.wasm': 'application/wasm', '.png': 'image/png', '.pdf': 'application/pdf' };
createServer(async (q, r) => {
  try {
    const path = normalize(decodeURIComponent(new URL(q.url, 'http://x').pathname));
    const file = join(root, path.endsWith(sep) ? path + 'index.html' : path);
    if (!file.startsWith(root)) throw 0;
    const body = await readFile(file);
    r.writeHead(200, { 'content-type': mime[extname(file).toLowerCase()] || 'application/octet-stream', 'cache-control': 'no-store' }).end(body);
  } catch { r.writeHead(404).end('not found'); }
}).listen(port, '127.0.0.1', () => console.log(`http://localhost:${port}/`));
