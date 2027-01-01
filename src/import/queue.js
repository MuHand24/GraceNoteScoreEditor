// Scheduling of imports: how many of each stage may run at once. No DOM, so Node can test it.

/**
 * At most n at once, first come first served. n may be a function; call poke() when its value grows.
 * run(fn, {signal}): aborting while still in line rejects at once; a running fn has to watch the signal itself.
 */
export function limit(n) {
  const size = typeof n === 'function' ? n : () => n;
  const line = [];
  let active = 0;
  const poke = () => { while (line.length && active < size()) line.shift()(); };
  return {
    poke,
    get idle() { return !active && !line.length; },
    run(fn, { signal } = {}) {
      return new Promise((resolve, reject) => {
        if (signal?.aborted) return reject(signal.reason);
        const leave = () => { line.splice(line.indexOf(enter), 1); reject(signal.reason); };
        const enter = () => {
          signal?.removeEventListener('abort', leave);
          active++;
          // the slot is free again before the caller hears of the result
          new Promise(done => done(fn())).finally(() => { active--; poke(); }).then(resolve, reject);
        };
        signal?.addEventListener('abort', leave, { once: true });
        line.push(enter);
        poke();
      });
    },
  };
}

/**
 * load(id, wanted) over fetch(id), at most n at once. Callers for an id still waiting in line share one
 * fetch; when its turn comes and no caller's wanted() is true any more it is not fetched and all are rejected.
 */
export function sharedLoader(fetch, n) {
  const slots = limit(n), queued = new Map();
  return (id, wanted = () => true) => {
    let job = queued.get(id);
    if (job) {
      job.wanted.push(wanted);
      return job.promise;
    }
    // complete before run(): with a free slot it calls its function at once
    job = { wanted: [wanted] };
    queued.set(id, job);
    return job.promise = slots.run(() => {
      queued.delete(id);
      if (!job.wanted.some(w => w())) throw new Error('no longer wanted');
      return fetch(id);
    });
  };
}

/** How many files may be read at once: each needs its own copy of the text model. */
export function readSize({ cores, memory, phone } = {}) {
  if (phone || memory !== undefined && memory <= 4) return 1;
  return Math.min(3, Math.max(1, Math.floor((cores || 2) / 2)));
}

/** readSize for this browser. */
export const deviceReadSize = () => readSize({
  cores: navigator.hardwareConcurrency,
  memory: navigator.deviceMemory,
  phone: matchMedia('(pointer: coarse)').matches && Math.min(screen.width, screen.height) < 600,
});

/** Whether dropping an import job loses work: still under way, failed after reading, or has originals left to upload. */
export const atRisk = job => job.state === 'waiting' || job.state === 'working'
  || job.state === 'failed' && !!job.score
  || !!job.originals?.length;

/**
 * Save a song that was never in the library (its id is new and random). A conflict then means that an
 * earlier try did arrive although we heard nothing of it: that song is ours, and it is not written again.
 */
export async function saveNew(store, score) {
  try {
    return await store.saveSong(score, {});
  } catch (e) {
    if (e?.code !== 'conflict') throw e;
    const found = await store.getSong(score.id).catch(() => null);
    if (!found) throw e;
    return found.meta;
  }
}

/**
 * Upload missing original pages in order, stopping at the first failure or abort.
 * `send(item)` uploads one entry of `pages`. Returns `{ left, error, aborted }`, where `left` is the
 * entries not yet uploaded (never mutating `pages`).
 */
export async function uploadOriginals(pages, send, { signal } = {}) {
  for (let i = 0; i < pages.length; i++) {
    if (signal?.aborted) return { left: pages.slice(i), error: null, aborted: true };
    try {
      await send(pages[i]);
    } catch (e) {
      if (signal?.aborted) return { left: pages.slice(i), error: null, aborted: true };
      return { left: pages.slice(i), error: e, aborted: false };
    }
  }
  return { left: [], error: null, aborted: false };
}
