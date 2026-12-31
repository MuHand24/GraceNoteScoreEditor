import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import {
  IFRAME_SANDBOX,
  MAX_BYTES,
  parseFrameMessage,
  safeExportName,
  deepEqual,
  createSession,
  createFlow,
} from '../../src/ui/musescore.js';

const MUSESCORE_HTML = readFileSync(new URL('../../musescore.html', import.meta.url), 'utf8');
const MUSESCORE_JS = readFileSync(new URL('../../src/ui/musescore.js', import.meta.url), 'utf8');

test('parseFrameMessage: accepts valid messages and strips extra fields', () => {
  const bytes = new Uint8Array([1, 2, 3]);
  assert.deepEqual(parseFrameMessage({ type: 'ready', extra: 1 }), { type: 'ready' });
  assert.deepEqual(parseFrameMessage({ type: 'unchanged', extra: 1 }), { type: 'unchanged' });
  assert.deepEqual(parseFrameMessage({ type: 'saved', data: bytes, asked: true, extra: 1 }), { type: 'saved', data: bytes, asked: true });
  assert.deepEqual(parseFrameMessage({ type: 'saved', data: bytes, asked: false }), { type: 'saved', data: bytes, asked: false });
  assert.deepEqual(parseFrameMessage({ type: 'exported', name: 'song.pdf', data: bytes, extra: 1 }), { type: 'exported', name: 'song.pdf', data: bytes });
  assert.deepEqual(parseFrameMessage({ type: 'failed', message: 'boom', extra: 1 }), { type: 'failed', message: 'boom' });
});

test('parseFrameMessage: rejects malformed, unknown, wrong-type and oversized messages', () => {
  for (const bad of [null, undefined, 'ready', 42, {}, { type: 'unknown' }]) {
    assert.equal(parseFrameMessage(bad), null);
  }
  const bytes = new Uint8Array([1, 2]);
  assert.equal(parseFrameMessage({ type: 'saved', data: [1, 2], asked: true }), null);
  assert.equal(parseFrameMessage({ type: 'saved', data: bytes.buffer, asked: true }), null);
  assert.equal(parseFrameMessage({ type: 'saved', data: new Int8Array(2), asked: true }), null);
  assert.equal(parseFrameMessage({ type: 'saved', data: bytes, asked: 'yes' }), null);
  assert.equal(parseFrameMessage({ type: 'saved', data: new Uint8Array(MAX_BYTES + 1), asked: true }), null);
  assert.equal(parseFrameMessage({ type: 'exported', name: 123, data: bytes }), null);
  assert.equal(parseFrameMessage({ type: 'exported', name: 'a.pdf', data: 'nope' }), null);
  assert.equal(parseFrameMessage({ type: 'exported', name: 'a.pdf', data: new Uint8Array(MAX_BYTES + 1) }), null);
  assert.equal(parseFrameMessage({ type: 'failed', message: 123 }), null);
});

test('safeExportName: cleans unsafe characters, leading dots and overly long names', () => {
  assert.equal(safeExportName('奇異恩典.pdf'), '奇異恩典.pdf');
  assert.equal(safeExportName('../a/b:c*?.musicxml'), 'a b c.musicxml');
  assert.equal(safeExportName('...'), '樂譜');
  assert.equal(safeExportName(''), '樂譜');
  const long = safeExportName(`${'x'.repeat(120)}.pdf`);
  assert.ok(long.length <= 80);
  assert.ok(long.endsWith('.pdf'));
});

test('deepEqual: compares Score-like objects regardless of key order', () => {
  assert.equal(deepEqual({ a: 1, b: [2, { x: 3, y: 4 }] }, { b: [2, { y: 4, x: 3 }], a: 1 }), true);
  assert.equal(deepEqual({ a: 1, b: 2 }, { a: 1, b: 3 }), false);
  assert.equal(deepEqual({ a: 1 }, { a: 1, b: undefined }), false);
});

test('createSession: ignores messages from other sources or before ready', () => {
  const events = [];
  const session = createSession({
    post: m => events.push(['post', m]),
    onReady: () => events.push(['ready']),
    onNoteSaved: () => events.push(['noteSaved']),
    onExported: () => events.push(['exported']),
    loadTimeoutMs: 0,
  });
  assert.equal(session.onMessage({ type: 'ready' }, false), false);
  assert.equal(session.isLoaded(), false);
  assert.equal(session.onMessage({ type: 'saved', data: new Uint8Array([1]), asked: false }, true), false);
  assert.equal(session.onMessage({ type: 'exported', name: 'a.pdf', data: new Uint8Array([1]) }, true), false);
  assert.equal(session.latestBytes(), null);
  assert.deepEqual(events, []);
  session.destroy();
});

test('createSession: save flow returns saved bytes directly', async () => {
  const posted = [];
  const session = createSession({
    post: m => posted.push(m),
    loadTimeoutMs: 0,
    saveTimeoutMs: 1000,
  });
  session.onMessage({ type: 'ready' }, true);
  const promise = session.requestSave();
  // a second request while waiting reuses the same promise and does not post twice
  assert.equal(session.requestSave(), promise);
  assert.deepEqual(posted, [{ type: 'save' }]);

  const bytes = new Uint8Array([9, 8, 7]);
  session.onMessage({ type: 'saved', data: bytes, asked: true }, true);
  assert.deepEqual(await promise, { status: 'saved', data: bytes });
  session.destroy();
});

test('createSession: unchanged without kept bytes resolves unchanged with null data', async () => {
  const session = createSession({ post: () => {}, loadTimeoutMs: 0, saveTimeoutMs: 1000 });
  session.onMessage({ type: 'ready' }, true);
  const promise = session.requestSave();
  session.onMessage({ type: 'unchanged' }, true);
  assert.deepEqual(await promise, { status: 'unchanged', data: null });
  session.destroy();
});

test('createSession: unchanged with kept Ctrl+S bytes returns unchanged with the latest kept bytes', async () => {
  const notes = [];
  const session = createSession({
    post: () => {},
    onNoteSaved: data => notes.push(data),
    loadTimeoutMs: 0,
    saveTimeoutMs: 1000,
  });
  session.onMessage({ type: 'ready' }, true);
  const first = new Uint8Array([1, 2]);
  const second = new Uint8Array([3, 4]);
  session.onMessage({ type: 'saved', data: first, asked: false }, true);
  session.onMessage({ type: 'saved', data: second, asked: false }, true);
  assert.deepEqual(notes, [first, second]);

  const promise = session.requestSave();
  session.onMessage({ type: 'unchanged' }, true);
  assert.deepEqual(await promise, { status: 'unchanged', data: second });

  const nextPromise = session.requestSave();
  const third = new Uint8Array([5, 6]);
  session.onMessage({ type: 'saved', data: third, asked: true }, true);
  assert.deepEqual(await nextPromise, { status: 'saved', data: third });
  session.destroy();
});

test('createSession: destroy rejects pending save and ignores subsequent messages', async () => {
  const session = createSession({ post: () => {}, loadTimeoutMs: 0, saveTimeoutMs: 1000 });
  session.onMessage({ type: 'ready' }, true);
  const pending = session.requestSave();
  session.destroy();
  await assert.rejects(() => pending, /closed/);
  assert.equal(session.onMessage({ type: 'unchanged' }, true), false);
});

test('createSession: save timeout rejects when the frame does not answer, and allows retry', async () => {
  const posted = [];
  const session = createSession({
    post: m => posted.push(m),
    loadTimeoutMs: 0,
    saveTimeoutMs: 25,
  });
  session.onMessage({ type: 'ready' }, true);
  await assert.rejects(() => session.requestSave(), /timeout/);

  const retry = session.requestSave();
  const bytes = new Uint8Array([5]);
  session.onMessage({ type: 'saved', data: bytes, asked: true }, true);
  assert.deepEqual(await retry, { status: 'saved', data: bytes });
  assert.equal(posted.length, 2);
  session.destroy();
});

test('createSession: onReady throw leaves session unloaded and reports failure', () => {
  const failures = [];
  const session = createSession({
    onReady() { throw new Error('encode failed'); },
    onFailed: m => failures.push(m),
    loadTimeoutMs: 0,
  });
  session.onMessage({ type: 'ready' }, true);
  assert.equal(session.isLoaded(), false);
  assert.deepEqual(failures, ['encode failed']);
  session.destroy();
});

test('createFlow: unchanged with no kept bytes stays open and warns; unchanged with kept bytes asks before applying', async () => {
  const session = createSession({ post: () => {}, loadTimeoutMs: 0, saveTimeoutMs: 1000 });
  session.onMessage({ type: 'ready' }, true);

  let noBytesCount = 0, useKeptCalls = 0, finishedWith = 'unset', keepAnswer = false;
  const flow = createFlow({
    session,
    parseAndMerge: async bytes => ({ bytes }),
    confirmUseKept: async () => { useKeptCalls++; return keepAnswer; },
    confirmDiscard: async () => true,
    onNoBytes: () => { noBytesCount++; },
    onError: () => { assert.fail('unexpected error'); },
    onFinish: v => { finishedWith = v; },
  });

  // 1) unchanged with no kept bytes: never closes, calls onNoBytes
  const run1 = flow.applyBack();
  session.onMessage({ type: 'unchanged' }, true);
  await run1;
  assert.equal(noBytesCount, 1);
  assert.equal(useKeptCalls, 0);
  assert.equal(flow.isClosed(), false);
  assert.equal(finishedWith, 'unset');

  // 2) Ctrl+S kept bytes, then unchanged -> asks confirmUseKept; user cancels -> stays open
  const kept = new Uint8Array([7, 8]);
  session.onMessage({ type: 'saved', data: kept, asked: false }, true);
  const run2 = flow.applyBack();
  session.onMessage({ type: 'unchanged' }, true);
  await run2;
  assert.equal(useKeptCalls, 1);
  assert.equal(flow.isClosed(), false);
  assert.equal(finishedWith, 'unset');

  // 3) user confirms -> merges and closes with kept bytes
  keepAnswer = true;
  const run3 = flow.applyBack();
  session.onMessage({ type: 'unchanged' }, true);
  await run3;
  assert.equal(useKeptCalls, 2);
  assert.equal(flow.isClosed(), true);
  assert.deepEqual(finishedWith, { bytes: kept });
  session.destroy();
});

test('createFlow: requestClose waits for bring-back and resolves true on success without asking discard', async () => {
  const session = createSession({ post: () => {}, loadTimeoutMs: 0, saveTimeoutMs: 1000 });
  session.onMessage({ type: 'ready' }, true);

  let discardAsked = 0, applied = null;
  let resolveDone;
  const editPromise = new Promise(r => { resolveDone = r; });

  const flow = createFlow({
    session,
    parseAndMerge: async bytes => ({ edited: bytes[0] }),
    confirmUseKept: async () => true,
    confirmDiscard: async () => { discardAsked++; return true; },
    onNoBytes: () => {},
    onError: () => {},
    onFinish: v => resolveDone(v),
  });

  // Mimic editor.js: openMuseScore stores state.done and leave() awaits requestClose() then state.done
  const state = { leaving: false, done: null };
  state.done = (async () => {
    const next = await editPromise;
    if (next) applied = next;
  })();

  const bring = flow.applyBack();
  assert.equal(flow.isBringing(), true);

  // User hits Back/Escape while bring-back is in flight
  state.leaving = true;
  const closePromise = flow.requestClose();
  assert.equal(discardAsked, 0);

  // Frame returns saved bytes
  session.onMessage({ type: 'saved', data: new Uint8Array([42]), asked: true }, true);
  await bring;
  const ok = await closePromise;
  assert.equal(ok, true);
  assert.equal(discardAsked, 0);

  // Waiting for state.done ensures leave() sees the applied edit
  await state.done;
  assert.deepEqual(applied, { edited: 42 });
  session.destroy();
});

test('createFlow: requestClose asks discard if bring-back fails; applyBack is a no-op while discard dialog is open', async () => {
  const posted = [];
  const session = createSession({ post: m => posted.push(m), loadTimeoutMs: 0, saveTimeoutMs: 1000 });
  session.onMessage({ type: 'ready' }, true);

  let resolveDiscard, discardAsked = 0, finishedWith = 'unset';
  const flow = createFlow({
    session,
    parseAndMerge: async () => { throw new Error('unreadable'); },
    confirmUseKept: async () => true,
    confirmDiscard: () => { discardAsked++; return new Promise(r => { resolveDiscard = r; }); },
    onNoBytes: () => {},
    onError: () => {},
    onFinish: v => { finishedWith = v; },
  });

  // Bring-back starts, requestClose waits; bring-back fails -> requestClose proceeds to ask discard
  const bring = flow.applyBack();
  const closePromise = flow.requestClose();
  assert.equal(discardAsked, 0);

  session.onMessage({ type: 'unchanged' }, true);
  await bring;
  // Let requestClose resume into confirmDiscard
  await Promise.resolve();
  assert.equal(discardAsked, 1);
  assert.equal(flow.isConfirming(), true);

  // While discard question is open, applyBack does nothing
  const postedBefore = posted.length;
  assert.equal(flow.applyBack(), null);
  assert.equal(posted.length, postedBefore);

  // Cancel discard -> stays open
  resolveDiscard(false);
  assert.equal(await closePromise, false);
  assert.equal(flow.isClosed(), false);
  assert.equal(finishedWith, 'unset');
  session.destroy();
});

test('createSession: load timeout and failed message report failure and cancel pending save', async () => {
  const failures = [];
  const s1 = createSession({ onFailed: m => failures.push(m), loadTimeoutMs: 20 });
  s1.start();
  await new Promise(r => setTimeout(r, 45));
  assert.deepEqual(failures, ['timeout']);
  s1.destroy();

  const failures2 = [];
  const exports = [];
  const s2 = createSession({
    post: () => {},
    onFailed: m => failures2.push(m),
    onExported: (name, data) => exports.push([name, data]),
    loadTimeoutMs: 0,
    saveTimeoutMs: 1000,
  });
  s2.onMessage({ type: 'ready' }, true);
  const expBytes = new Uint8Array([42]);
  s2.onMessage({ type: 'exported', name: 'out.pdf', data: expBytes }, true);
  assert.deepEqual(exports, [['out.pdf', expBytes]]);

  const pending = s2.requestSave();
  s2.onMessage({ type: 'failed', message: 'exited' }, true);
  await assert.rejects(() => pending, /failed/);
  assert.equal(s2.isLoaded(), false);
  assert.deepEqual(failures2, ['exited']);
  s2.destroy();
});

test('musescore.html: no script tag with src, origin check comes first, refuses to run unsandboxed', () => {
  assert.equal(/<script\b[^>]*\bsrc\s*=/i.test(MUSESCORE_HTML), false, 'musescore.html must not contain a <script src=...> tag');
  assert.ok(MUSESCORE_HTML.includes('<base href="https://musescore.github.io/mss_web_builds/app/">'));
  assert.ok(MUSESCORE_HTML.includes("http-equiv=\"Content-Security-Policy\""));
  const scripts = [...MUSESCORE_HTML.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)];
  assert.equal(scripts.length, 1);
  const code = scripts[0][1].trim();
  assert.ok(code.startsWith("if (self.origin !== 'null')"), 'first statement of script must check self.origin !== \'null\'');

  let touched = false;
  const body = { textContent: '' };
  const context = {
    self: { origin: 'https://example.com' },
    window: { addEventListener: () => { touched = true; } },
    parent: { postMessage: () => { touched = true; } },
    document: {
      body,
      head: { append: () => { touched = true; } },
      getElementById: () => { touched = true; return null; },
      createElement: () => { touched = true; return {}; },
    },
    fetch: () => { touched = true; },
  };
  vm.createContext(context);
  vm.runInContext(code, context);
  assert.equal(body.textContent, '請從編輯頁開啟');
  assert.equal(touched, false);
});

test('musescore.html: waits 8 s before unchanged and uses metaKey on Mac', () => {
  assert.match(MUSESCORE_HTML, /8000/);
  assert.match(MUSESCORE_HTML, /\/Mac\/\.test\(navigator\.platform\)/);
  assert.match(MUSESCORE_HTML, /metaKey:\s*mac/);
});

test('sandbox attribute never contains allow-same-origin', () => {
  const tokens = IFRAME_SANDBOX.trim().split(/\s+/);
  assert.ok(tokens.includes('allow-scripts'));
  assert.ok(tokens.includes('allow-downloads'));
  assert.equal(tokens.includes('allow-same-origin'), false);
  assert.equal(/allow-same-origin/i.test(MUSESCORE_JS), false);
});
