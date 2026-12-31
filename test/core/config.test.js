import test from 'node:test';
import assert from 'node:assert/strict';

async function configAt(address) {
  globalThis.location = new URL(address);
  try { return (await import(`../../src/config.js?${encodeURIComponent(address)}`)).default; } finally { delete globalThis.location; }
}

test('a local test server runs without an account, the live site and port 8123 with one', async () => {
  for (const address of ['http://localhost:8471/', 'http://127.0.0.1:8471/']) assert.equal((await configAt(address)).apiUrl, '', address);
  for (const address of ['http://localhost:8123/', 'http://127.0.0.1:8123/', 'https://example.com/']) assert.notEqual((await configAt(address)).apiUrl, '', address);
});
