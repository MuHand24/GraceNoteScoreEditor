// Full-screen MuseScore Studio modal editor, isolated in a sandboxed iframe.
import { h, replace } from './dom.js';
import { button, primary, confirmDialog, errorText } from './widgets.js';
import { toMscz, fromMscz, mergeEdited } from '../core/mscz.js';
import { downloadBlob } from '../view/pdf.js';

export const IFRAME_SANDBOX = 'allow-scripts allow-downloads';
export const MAX_BYTES = 20 * 1024 * 1024;
export const LOAD_TIMEOUT_MS = 90_000;
export const SAVE_TIMEOUT_MS = 15_000;

let ids = 0;

/** Validate an untrusted message from the sandboxed frame. -> normalised message, or null. */
export function parseFrameMessage(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const { type } = raw;
  if (type === 'ready') return { type: 'ready' };
  if (type === 'unchanged') return { type: 'unchanged' };
  if (type === 'saved') {
    if (!(raw.data instanceof Uint8Array) || raw.data.byteLength > MAX_BYTES) return null;
    if (typeof raw.asked !== 'boolean') return null;
    return { type: 'saved', data: raw.data, asked: raw.asked };
  }
  if (type === 'exported') {
    if (!(raw.data instanceof Uint8Array) || raw.data.byteLength > MAX_BYTES) return null;
    if (typeof raw.name !== 'string') return null;
    return { type: 'exported', name: raw.name, data: raw.data };
  }
  if (type === 'failed') {
    if (typeof raw.message !== 'string') return null;
    return { type: 'failed', message: raw.message };
  }
  return null;
}

/** Clean an exported file name from the frame (keeping a short extension when present). */
export function safeExportName(name) {
  const clean = String(name ?? '').replace(/[\\/:*?"<>|\x00-\x1f]/g, ' ').trim().replace(/^\.+/, '').trim();
  if (!clean) return '樂譜';
  const dot = clean.lastIndexOf('.');
  if (dot > 0 && clean.length - dot <= 12) {
    const ext = clean.slice(dot);
    const base = clean.slice(0, dot).trim().slice(0, Math.max(1, 80 - ext.length)) || '樂譜';
    return base + ext;
  }
  return clean.slice(0, 80) || '樂譜';
}

/** Order-independent deep equality for Score objects. */
export function deepEqual(a, b) {
  if (a === b) return true;
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a)) return a.length === b.length && a.every((v, i) => deepEqual(v, b[i]));
  const ka = Object.keys(a), kb = Object.keys(b);
  return ka.length === kb.length && ka.every(k => Object.hasOwn(b, k) && deepEqual(a[k], b[k]));
}

/**
 * Pure protocol/timer state for one frame instance. Tested in Node with a fake frame.
 * `onMessage(raw, fromFrame)` accepts messages only when `fromFrame` is true.
 */
export function createSession({
  post,
  onReady,
  onFailed,
  onNoteSaved,
  onExported,
  loadTimeoutMs = LOAD_TIMEOUT_MS,
  saveTimeoutMs = SAVE_TIMEOUT_MS,
} = {}) {
  let loaded = false, closed = false, latestBytes = null, loadTimer = null, pendingSave = null;

  function clearLoadTimer() {
    if (loadTimer !== null) {
      clearTimeout(loadTimer);
      loadTimer = null;
    }
  }

  function clearPendingSave(err) {
    if (!pendingSave) return;
    const p = pendingSave;
    pendingSave = null;
    clearTimeout(p.timer);
    if (err) p.reject(err);
  }

  return {
    start() {
      if (closed) return;
      clearLoadTimer();
      if (loadTimeoutMs > 0) {
        loadTimer = setTimeout(() => {
          loadTimer = null;
          if (!closed && !loaded) onFailed?.('timeout');
        }, loadTimeoutMs);
      }
    },
    onMessage(raw, fromFrame) {
      if (closed || !fromFrame) return false;
      const msg = parseFrameMessage(raw);
      if (!msg) return false;
      if (msg.type === 'ready') {
        if (loaded) return true;
        clearLoadTimer();
        try {
          onReady?.();
          if (!closed) loaded = true;
        } catch (err) {
          loaded = false;
          onFailed?.(err?.message || 'error');
        }
        return true;
      }
      if (msg.type === 'failed') {
        clearLoadTimer();
        loaded = false;
        clearPendingSave(new Error('failed'));
        onFailed?.(msg.message);
        return true;
      }
      if (!loaded) return false;
      if (msg.type === 'saved') {
        latestBytes = msg.data;
        if (msg.asked && pendingSave) {
          const p = pendingSave;
          pendingSave = null;
          clearTimeout(p.timer);
          p.resolve({ status: 'saved', data: msg.data });
        } else if (!msg.asked) {
          onNoteSaved?.(msg.data);
        }
      } else if (msg.type === 'unchanged') {
        if (pendingSave) {
          const p = pendingSave;
          pendingSave = null;
          clearTimeout(p.timer);
          p.resolve({ status: 'unchanged', data: latestBytes });
        }
      } else if (msg.type === 'exported') {
        onExported?.(msg.name, msg.data);
      }
      return true;
    },
    requestSave() {
      if (closed || !loaded) return Promise.reject(new Error('not ready'));
      if (pendingSave) return pendingSave.promise;
      let resolve, reject;
      const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
      const timer = setTimeout(() => {
        if (pendingSave?.promise === promise) {
          pendingSave = null;
          reject(new Error('timeout'));
        }
      }, saveTimeoutMs);
      pendingSave = { promise, resolve, reject, timer };
      post?.({ type: 'save' });
      return promise;
    },
    isLoaded: () => loaded,
    latestBytes: () => latestBytes,
    destroy() {
      if (closed) return;
      closed = true;
      clearLoadTimer();
      clearPendingSave(new Error('closed'));
    },
  };
}

/**
 * Pure coordination between 帶回編輯頁 and 不帶回 / Escape / leaving.
 * Prevents races between saving and closing, and handles unchanged-save prompts.
 */
export function createFlow({
  session = null,
  getSession = () => session,
  parseAndMerge,
  confirmUseKept,
  confirmDiscard,
  onNoBytes,
  onError,
  onFinish,
}) {
  let closed = false, bringing = null, confirming = null;

  function finish(value) {
    if (closed) return;
    closed = true;
    onFinish(value);
  }

  function applyBack() {
    const active = getSession();
    if (closed || !active?.isLoaded() || bringing || confirming) return null;
    const run = (async () => {
      let res;
      try {
        res = await active.requestSave();
      } catch (e) {
        if (closed) return;
        if (e?.message === 'timeout') onError('MuseScore 沒有回應，請再試一次，或先按 Ctrl+S 儲存');
        else if (e?.message !== 'closed') onError(errorText(e));
        return;
      }
      if (closed) return;
      if (res.status === 'unchanged') {
        if (!res.data) {
          onNoBytes();
          return;
        }
        const ok = await confirmUseKept();
        if (!ok || closed) return;
      }
      try {
        const merged = await parseAndMerge(res.data);
        if (!closed) finish(merged);
      } catch (e) {
        if (!closed) onError(errorText(e));
      }
    })();
    const tracked = run.finally(() => { if (bringing === tracked) bringing = null; });
    bringing = tracked;
    return tracked;
  }

  async function requestClose() {
    if (closed) return true;
    if (bringing) {
      await bringing;
      if (closed) return true;
    }
    if (!getSession()?.isLoaded()) {
      finish(null);
      return true;
    }
    if (confirming) return confirming;
    const ask = Promise.resolve(confirmDiscard()).finally(() => { if (confirming === ask) confirming = null; });
    confirming = ask;
    const ok = await ask;
    if (ok && !closed) finish(null);
    return ok;
  }

  return {
    applyBack,
    requestClose,
    closeNow() { finish(null); },
    isClosed: () => closed,
    isBringing: () => !!bringing,
    isConfirming: () => !!confirming,
  };
}

/**
 * Open the score in a full-screen modal MuseScore Studio editor.
 * Resolves to the merged Score, or null if dismissed / unchanged.
 */
export function editInMuseScore(score, { note = '', signal = null, control = null, onDownload } = {}) {
  if (signal?.aborted) return Promise.resolve(null);
  return new Promise(resolve => {
    const before = document.activeElement;
    const titleId = `ms-title-${++ids}`;
    let closed = false, iframe = null, session = null;
    const toastTimers = new Set();

    // Toasts live inside the modal dialog so they stay above it in the top layer.
    const toasts = h('div', { class: 'toasts', role: 'status', 'aria-live': 'polite' });
    function showToast(message, kind = '') {
      const t = h('div', { class: `toast ${kind}` }, message);
      toasts.append(t);
      const id = setTimeout(() => { toastTimers.delete(id); t.remove(); }, kind === 'error' ? 7000 : 3000);
      toastTimers.add(id);
    }

    function teardown(value) {
      if (closed) return;
      closed = true;
      session?.destroy();
      session = null;
      window.removeEventListener('message', onWindowMessage);
      signal?.removeEventListener('abort', onAbort);
      for (const id of toastTimers) clearTimeout(id);
      toastTimers.clear();
      iframe?.remove();
      iframe = null;
      if (d.open) d.close();
      d.remove();
      if (before?.isConnected) before.focus({ preventScroll: true });
      resolve(value);
    }

    const flow = createFlow({
      getSession: () => session,
      parseAndMerge: async bytes => mergeEdited(score, await fromMscz(bytes)),
      confirmUseKept: () => confirmDialog(
        '帶回上次儲存的版本？',
        'MuseScore 沒有回報更新的修改，會帶回你上次儲存的版本。',
        { ok: '帶回', cancel: '繼續編輯' },
      ),
      confirmDiscard: () => confirmDialog(
        '不帶回修改？',
        '不帶回在 MuseScore 做的修改？',
        { ok: '不帶回', cancel: '繼續編輯', danger: true },
      ),
      onNoBytes: () => showToast('MuseScore 沒有交出樂譜。請先點一下樂譜，按 Ctrl+S 儲存，再按「帶回編輯頁」', 'error'),
      onError: message => showToast(message, 'error'),
      onFinish: teardown,
    });

    async function onBringBack() {
      if (bringBack.disabled) return;
      const run = flow.applyBack();
      if (!run) return;
      bringBack.disabled = true;
      bringBack.setAttribute('aria-busy', 'true');
      try {
        await run;
      } finally {
        if (!closed) {
          bringBack.disabled = !session?.isLoaded();
          bringBack.removeAttribute('aria-busy');
        }
      }
    }

    const bringBack = primary('帶回編輯頁', null, onBringBack, { disabled: true });
    const bar = h('header', { class: 'ms-bar' },
      button('不帶回', () => flow.requestClose(), { class: 'plain' }),
      h('div', { class: 'ms-name' },
        h('h2', { id: titleId, class: 'ms-title' }, score.title || '未命名'),
        note && h('span', { class: 'ms-note' }, note)),
      h('div', { class: 'ms-end' },
        h('a', { class: 'ms-credit', href: 'https://musescore.org', target: '_blank', rel: 'noopener' }, 'Powered by MuseScore Studio'),
        bringBack));

    const overlay = h('div', { class: 'ms-overlay' });
    const stage = h('div', { class: 'ms-stage' }, overlay);
    const d = h('dialog', { class: 'ms-dialog', 'aria-labelledby': titleId }, bar, stage, toasts);

    function showLoading() {
      overlay.hidden = false;
      replace(overlay, h('p', { role: 'status' }, '正在載入 MuseScore…第一次約需下載 100 MB'));
    }

    function showFailed() {
      bringBack.disabled = true;
      overlay.hidden = false;
      replace(overlay,
        h('p', { role: 'alert' }, 'MuseScore 沒有載入成功，請稍後再試，或用本頁的工具編輯。'),
        h('div', { class: 'ms-overlay-acts' },
          button('重試', startFrame, { class: 'main' }),
          button('關閉', () => flow.closeNow())));
    }

    function onWindowMessage(e) {
      if (!iframe || !session) return;
      session.onMessage(e.data, e.source === iframe.contentWindow);
    }

    function startFrame() {
      if (closed) return;
      session?.destroy();
      iframe?.remove();
      bringBack.disabled = true;
      showLoading();
      iframe = h('iframe', {
        class: 'ms-frame',
        src: 'musescore.html',
        sandbox: IFRAME_SANDBOX,
        allow: 'autoplay; focus-without-user-activation',
        title: 'MuseScore Studio',
      });
      stage.prepend(iframe);
      session = createSession({
        post: msg => iframe?.contentWindow?.postMessage(msg, '*'),
        onReady() {
          try {
            const data = toMscz(score);
            iframe?.contentWindow?.postMessage({ type: 'load', data }, '*');
            overlay.hidden = true;
            bringBack.disabled = false;
          } catch (e) {
            showToast(errorText(e), 'error');
            throw e;
          }
        },
        onFailed() {
          showFailed();
        },
        onNoteSaved() {
          showToast('已記下，按「帶回編輯頁」才會套用');
        },
        onExported(name, data) {
          downloadBlob(new Blob([data]), safeExportName(name));
          onDownload?.(safeExportName(name));
        },
      });
      session.start();
    }

    const onAbort = () => flow.closeNow();
    signal?.addEventListener('abort', onAbort, { once: true });

    d.addEventListener('cancel', e => {
      e.preventDefault();
      flow.requestClose();
    });
    d.addEventListener('close', () => {
      if (!closed) flow.closeNow();
    });

    if (control) {
      control.requestClose = () => flow.requestClose();
      control.isLoaded = () => !!session?.isLoaded();
    }

    window.addEventListener('message', onWindowMessage);
    document.body.append(d);
    d.showModal();
    startFrame();
  });
}
