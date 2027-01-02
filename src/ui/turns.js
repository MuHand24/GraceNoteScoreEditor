// Changes of a list that go to the server one after another. No DOM, so Node can test it.

/**
 * `idle()` runs after the last of them, done or failed, and is waited for. `run(work)` -> what work gives.
 * Work that comes while `idle` runs waits for it, and `idle` runs again after that: it should draw only when not `busy`.
 * Two with the same `line` wait for one another too.
 */
export function inTurns(idle, line = {}) {
  let waiting = 0;
  return {
    get busy() { return waiting > 0; },
    run(work) {
      waiting++;
      const done = (line.last ?? Promise.resolve()).then(work).finally(() => { if (!--waiting) return idle(); });
      line.last = done.catch(() => {});
      return done;
    },
  };
}

const lines = new WeakMap(); // store -> what is under way there: it outlasts the page that began it

/**
 * Saving and removing members. What was asked before a removal is done before it; nothing for that person goes out
 * after it, because saving someone who is not on the list puts them on it.
 */
export function memberChanges(store, idle) {
  if (!lines.has(store)) lines.set(store, { leaving: new Set() });
  const line = lines.get(store), { leaving } = line, turns = inTurns(idle, line);
  return {
    get busy() { return turns.busy; },
    isLeaving: email => leaving.has(email),
    /** -> false when the person is being removed: nothing was sent */
    async save(member) {
      if (leaving.has(member.email)) return false;
      await turns.run(() => store.saveMember(member));
      return true;
    },
    async remove(email) {
      if (leaving.has(email)) return;
      leaving.add(email);
      // after a failure the person is still there and can be changed again
      await turns.run(async () => { try { await store.removeMember(email); } finally { leaving.delete(email); } });
    },
  };
}
