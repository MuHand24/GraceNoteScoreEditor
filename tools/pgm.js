import { readFileSync } from 'node:fs';
/** Read a binary 8-bit PGM into { width, height, data }. */
export function readPgm(path) {
  const b = readFileSync(path); let p = 0; const tok = [];
  while (tok.length < 4) {
    while (b[p] <= 32) p++;
    if (b[p] === 35) { while (b[p] !== 10) p++; continue; }
    let s = ''; while (b[p] > 32) s += String.fromCharCode(b[p++]); tok.push(s);
  }
  p++;
  return { width: +tok[1], height: +tok[2], data: new Uint8Array(b.buffer, b.byteOffset + p, tok[1] * tok[2]) };
}
