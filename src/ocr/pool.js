// A pool of text workers, one request per worker at a time. No DOM, so Node can test it.
import { limit } from '../import/queue.js';

/**
 * spawn() -> a Worker. isStored() -> is the model kept on this device? Until it is, only one request
 * runs, so that it is downloaded once; where it cannot be kept, that stays so (one worker).
 */
export function createPool({ size, spawn, isStored }) {
  const free = [];
  let stored = false, next = 0;
  const slots = limit(() => stored ? size() : 1);
  const look = async () => {
    if (stored || !await isStored()) return;
    stored = true;
    slots.poke();
  };

  const ask = (message, { onProgress, signal }) => new Promise((resolve, reject) => {
    signal?.throwIfAborted();
    const worker = free.pop() ?? spawn(), id = ++next;
    const finish = (settle, value, keep) => {
      signal?.removeEventListener('abort', abort);
      worker.onmessage = worker.onerror = null;
      if (keep) free.push(worker); else worker.terminate(); // a failed one may be left in a bad state
      settle(value);
    };
    const abort = () => finish(reject, signal.reason, false);
    signal?.addEventListener('abort', abort, { once: true });
    worker.onmessage = ({ data }) => {
      if (data.id !== id) return;
      if (data.progress) { onProgress?.(data.progress); look(); }
      else if (data.error) finish(reject, new Error(data.error), false);
      else finish(resolve, data.result, true);
    };
    worker.onerror = e => { e.preventDefault?.(); finish(reject, new Error(e.message || '無法啟動'), false); };
    worker.postMessage({ ...message, id });
  });

  return {
    async run(message, { onProgress, signal } = {}) {
      await look();
      try {
        return await slots.run(() => ask(message, { onProgress, signal }), { signal });
      } finally {
        await look();
      }
    },
    /** Terminate the workers, unless something still needs them. */
    close() {
      if (slots.idle) free.splice(0).forEach(w => w.terminate());
    },
  };
}
