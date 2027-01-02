// Memory cache over the remote store: pages show what is here at once and are told when the server differs.
// Nothing is written to the device (access is limited to the member list); it all goes on sign-out and on a refusal.
import { StoreError } from './errors.js';
import { upgradeScore } from '../core/credits.js';
import { tidyCurves } from '../core/curves.js';

const TTL = 20_000, SONGS = 60, ORIGINALS = 4, PREFETCH = 2;
const LISTS = { songs: 'listSongs', weeks: 'listWeeks', members: 'listMembers', removed: 'listRemoved', removedWeeks: 'listRemovedWeeks' };
const copy = v => structuredClone(v);
const noop = () => {};
const pad = n => String(n).padStart(2, '0');

/** `deps` ({ now, idle }) replace the clock and the browser's idle callback in tests. */
export function createCachedStore(remote, deps = {}) {
  const now = deps.now ?? Date.now;
  const idle = deps.idle ?? (fn => globalThis.requestIdleCallback ? requestIdleCallback(fn, { timeout: 2000 }) : setTimeout(fn, 200));
  const changed = new Set(), expired = new Set(), weekWrites = new Set();
  let epoch = 0, owner = null, checking = false, userRequests = 0, waiting = [];
  let lists, scores, originals;

  // version: raised by every write, so that an answer asked for before it is not stored
  const entry = () => ({ data: undefined, at: -Infinity, stale: false, pending: null, version: 0 });
  function clear() {
    epoch++;
    lists = Object.fromEntries(Object.keys(LISTS).map(name => [name, entry()]));
    scores = new Map(); // id -> { value?: {score, meta}, pending? }
    originals = new Map();
  }
  clear();

  const notify = (...names) => { for (const fn of [...changed]) try { fn(names); } catch (e) { console.error(e); } };

  /** Every request goes through here. mode: 'user' | 'refresh' (in the background) | 'prefetch' (may fail unheard) */
  async function send(work, mode = 'user') {
    const at = epoch;
    if (mode === 'user') userRequests++;
    try {
      return await work();
    } catch (e) {
      if ((e?.code === 'auth' || e?.code === 'forbidden') && at === epoch) {
        clear();
        if (mode === 'refresh' && e.code === 'auth') for (const fn of [...expired]) fn(e);
        if (e.code === 'forbidden') recheck();
      }
      throw e;
    } finally {
      if (mode === 'user' && !--userRequests) for (const go of waiting.splice(0)) go();
    }
  }

  const rights = user => JSON.stringify([user?.role, user?.perms]);

  /** Refused although it was offered: an admin has changed what this person may do. Ask, and tell the screens. */
  async function recheck() {
    if (!owner || checking) return;
    checking = true;
    const who = owner, before = remote.user;
    try {
      const user = await remote.restore();
      if (owner !== who) return;
      if (!user) { // off the list, or the session is over
        clear();
        owner = null;
        const e = new StoreError('auth', '這個帳號目前不能使用，請重新登入');
        for (const fn of [...expired]) fn(e);
      } else {
        if (rights(user) !== rights(before)) notify('user');
        if (user.name !== before?.name || user.named !== before?.named) notify('name');
      }
    } catch { /* the next refusal asks again */ } finally { checking = false; }
  }

  /* ---------- lists ---------- */

  function fetchList(name, mode) {
    const list = lists[name];
    if (list.pending) return list.pending;
    const at = epoch, version = list.version;
    const pending = send(() => remote[LISTS[name]](), mode).then(data => {
      if (at !== epoch) return data;
      if (list.version !== version) return list.data !== undefined && !list.stale ? list.data : fetchList(name, mode);
      const differs = list.data !== undefined && JSON.stringify(list.data) !== JSON.stringify(data);
      Object.assign(list, { data, at: now(), stale: false });
      if (differs) notify(name);
      return data;
    }).finally(() => { if (list.pending === pending) list.pending = null; });
    return list.pending = pending;
  }

  const refreshIfOld = name => {
    const list = lists[name];
    if (list.data !== undefined && !list.stale && now() - list.at > TTL) fetchList(name, 'refresh').catch(noop);
  };

  /** Forget that a request is under way: it began before what we know now. */
  const overtake = list => { list.version++; list.pending = null; };

  async function read(name, { fresh } = {}, mode = 'user') {
    // a week list asked for while a week is being saved would be out of date the moment it is shown
    while (name === 'weeks' && weekWrites.size) {
      await Promise.allSettled([...weekWrites]);
      await new Promise(go => setTimeout(go)); // lets a queued next save begin
    }
    const list = lists[name];
    if (fresh) { overtake(list); list.stale = true; }
    if (list.data === undefined || list.stale) return copy(await fetchList(name, mode));
    refreshIfOld(name);
    return copy(list.data);
  }

  /** The server has surely or possibly changed it: the next read waits for the server. */
  function invalidate(name) {
    overtake(lists[name]);
    lists[name].stale = true;
  }
  /** Changed in small ways (lastUsed): show what we have and fetch again. */
  function age(name) {
    const list = lists[name];
    overtake(list);
    list.at = -Infinity;
    if (list.data !== undefined && !list.stale) fetchList(name, 'refresh').catch(noop);
  }

  /** Put the answer of a write into a list. */
  function apply(name, edit) {
    const list = lists[name];
    overtake(list);
    if (list.data === undefined) return;
    list.data = edit(list.data);
    notify(name);
  }
  const upsert = (field, value) => data => data.some(x => x[field] === value[field])
    ? data.map(x => x[field] === value[field] ? value : x)
    : [...data, value];
  const without = (field, value) => data => data.filter(x => x[field] !== value);

  /* ---------- songs ---------- */

  /** Least recently used first in a Map: move to the end, drop from the front. */
  function touch(map, key, value, max) {
    map.delete(key);
    map.set(key, value);
    while (map.size > max) map.delete(map.keys().next().value);
    return value;
  }

  const listed = id => lists.songs.data?.find(s => s.id === id);

  async function song(id, { fresh } = {}, mode = 'user') {
    const slot = scores.get(id);
    const meta = listed(id);
    if (!fresh && slot?.value && meta && slot.value.meta.rev === meta.rev) {
      touch(scores, id, slot, SONGS);
      refreshIfOld('songs');
      return copy({ score: slot.value.score, meta });
    }
    if (!fresh && slot?.pending) return copy(await slot.pending);
    const at = epoch, mine = touch(scores, id, { value: slot?.value }, SONGS);
    mine.pending = send(() => remote.getSong(id), mode).then(value => {
      if (at !== epoch) return value;
      // saved, renamed or deleted while we were asking
      if (scores.get(id) !== mine) return scores.get(id)?.value ?? song(id, {}, mode);
      mine.value = value;
      const known = listed(id);
      if (known && value.meta.rev > known.rev) apply('songs', upsert('id', value.meta));
      // one in the removal area is never in that list
      else if (!known && lists.songs.data && !lists.removed.data?.some(s => s.id === id)) age('songs');
      return value;
    }).finally(() => { mine.pending = null; });
    return copy(await mine.pending);
  }

  const dropSong = id => { scores.delete(id); originals.delete(id); };

  /** Send a write; `done` puts the answer into the cache, `failed` marks what may no longer be true. */
  async function write(work, done, failed) {
    const at = epoch;
    let answer;
    try {
      answer = await send(work);
    } catch (e) {
      if (at === epoch) failed();
      throw e;
    }
    if (at === epoch) done(answer);
    return answer;
  }

  const songFailed = id => () => { dropSong(id); invalidate('songs'); invalidate('removed'); };

  const itemsOf = date => lists.weeks.data?.find(w => w.date === date)?.items ?? [];

  /** lastUsed as the server works it out: the latest week that lists the song. */
  function used(items) {
    const weeks = lists.weeks.data;
    // without the weeks only the server knows
    if (!weeks) return invalidate('songs');
    const ids = new Set(items.map(i => i.songId));
    apply('songs', songs => songs.map(s => ids.has(s.id)
      ? { ...s, lastUsed: weeks.filter(w => w.items.some(i => i.songId === s.id)).map(w => w.date).sort().pop() ?? null }
      : s));
    age('songs'); // and check it
  }

  function weekWrite(date, work, done) {
    let before = [];
    const p = write(work, answer => {
      before = itemsOf(date);
      done(answer);
      used([...before, ...itemsOf(date)]);
    }, () => { invalidate('weeks'); invalidate('removedWeeks'); age('songs'); });
    weekWrites.add(p);
    const over = () => weekWrites.delete(p);
    p.then(over, over);
    return p;
  }

  const withoutWeek = (date, removedAt) => data => data.filter(w => w.date !== date || w.removedAt !== removedAt);

  /** What a restore adds may be in any list; done or failed, the next read asks the server. */
  async function bringIn(work) {
    const at = epoch;
    try { return await send(work); } finally { if (at === epoch) for (const name of Object.keys(LISTS)) invalidate(name); }
  }

  /* ---------- prefetch ---------- */

  const prefetchLists = () => { for (const name of ['songs', 'weeks']) read(name, {}, 'prefetch').catch(noop); };

  const quiet = () => new Promise(go => {
    const wait = () => userRequests ? waiting.push(wait) : idle(() => userRequests ? wait() : go());
    wait();
  });

  /** Quietly load the scores of this or the next week, so that they open at once. */
  async function warm() {
    const at = epoch;
    try {
      const [, weeks] = await Promise.all([read('songs', {}, 'prefetch'), read('weeks', {}, 'prefetch')]);
      const d = new Date(now()), today = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
      const sorted = weeks.filter(w => w.items.length).sort((a, b) => a.date.localeCompare(b.date));
      const week = sorted.find(w => w.date >= today) ?? sorted.at(-1);
      const ids = [...new Set(week?.items.map(i => i.songId))].filter(listed);
      const worker = async () => {
        while (ids.length) {
          await quiet();
          if (at !== epoch || !ids.length) return;
          await song(ids.shift(), {}, 'prefetch').catch(noop);
        }
      };
      await Promise.all(Array.from({ length: PREFETCH }, worker));
    } catch { /* the pages ask again themselves */ }
  }

  return {
    get user() { return remote.user; },
    get capabilities() { return remote.capabilities; },

    /**
     * fn(names) when 'songs', 'weeks', 'members', 'removed' or 'removedWeeks' differ from what was given out, 'user' may do
     * other things, or the person's 'name' is another. -> unsubscribe
     */
    onChange(fn) { changed.add(fn); return () => changed.delete(fn); },
    /** fn(error) when a request of the store's own finds the session gone. -> unsubscribe */
    onExpired(fn) { expired.add(fn); return () => expired.delete(fn); },
    warm,

    async signIn(credential) {
      clear();
      const user = await send(() => remote.signIn(credential));
      owner = user.email;
      prefetchLists();
      return user;
    },
    async restore() {
      // ask for the lists alongside `me`; nothing is shown before `me` has answered
      if (remote.hasSession) prefetchLists();
      let user = null;
      try {
        user = await remote.restore();
      } finally {
        if (!user || owner && owner !== user.email) clear();
        owner = user?.email ?? null;
      }
      return user;
    },
    async signOut() {
      clear();
      owner = null;
      await remote.signOut();
    },

    setName: name => write(() => remote.setName(name), user => {
      apply('members', data => data.map(m => m.email === user.email ? { ...m, name: user.name } : m));
      notify('name');
    }, () => {}),

    listSongs: options => read('songs', options),
    listWeeks: options => read('weeks', options),
    listMembers: options => read('members', options),
    listRemoved: options => read('removed', options),
    listRemovedWeeks: options => read('removedWeeks', options),
    getSong: (id, options) => song(id, options),

    saveSong(score, options) {
      const sent = copy(score); // the server answers with the meta only
      return write(() => remote.saveSong(score, options), meta => {
        scores.delete(meta.id);
        touch(scores, meta.id, { value: { score: tidyCurves(upgradeScore(sent)), meta } }, SONGS);
        apply('songs', upsert('id', meta));
      }, songFailed(score.id));
    },
    renameSong: (id, title) => write(() => remote.renameSong(id, title), meta => {
      scores.delete(id);
      apply('songs', upsert('id', meta));
    }, songFailed(id)),
    deleteSong: id => write(() => remote.deleteSong(id), () => {
      dropSong(id);
      apply('songs', without('id', id));
      // who asked and when is the server's to say
      invalidate('removed');
      notify('removed');
    }, songFailed(id)),
    restoreSong: id => write(() => remote.restoreSong(id), meta => {
      dropSong(id);
      apply('removed', without('id', id));
      apply('songs', upsert('id', copy(meta)));
    }, songFailed(id)),
    purgeSong: id => write(() => remote.purgeSong(id), () => {
      dropSong(id);
      apply('removed', without('id', id));
    }, songFailed(id)),

    async putOriginal(id, page, blob, options) {
      originals.delete(id);
      try { await send(() => remote.putOriginal(id, page, blob, options)); }
      finally { originals.delete(id); }
    },
    /** `fresh`: as they are on the server now */
    async getOriginals(id, { fresh } = {}) {
      let pages = fresh ? null : originals.get(id);
      if (!pages) {
        pages = send(() => remote.getOriginals(id));
        touch(originals, id, pages, ORIGINALS);
        const drop = () => { if (originals.get(id) === pages) originals.delete(id); };
        // none yet may mean another device is still uploading them
        pages.then(blobs => { if (!blobs.length) drop(); }, drop);
      } else touch(originals, id, pages, ORIGINALS);
      return [...await pages];
    },

    saveWeek: week => weekWrite(week.date, () => remote.saveWeek(week), saved => apply('weeks', upsert('date', copy(saved)))),
    deleteWeek: date => weekWrite(date, () => remote.deleteWeek(date), () => {
      apply('weeks', without('date', date));
      // who asked and when is the server's to say
      invalidate('removedWeeks');
      notify('removedWeeks');
    }),
    restoreWeek: (date, removedAt) => weekWrite(date, () => remote.restoreWeek(date, removedAt), week => {
      apply('removedWeeks', withoutWeek(date, removedAt));
      apply('weeks', upsert('date', copy(week)));
    }),
    purgeWeek: (date, removedAt) => write(() => remote.purgeWeek(date, removedAt), () => apply('removedWeeks', withoutWeek(date, removedAt)), () => invalidate('removedWeeks')),

    saveMember: member => write(() => remote.saveMember(member), saved => {
      apply('members', upsert('email', copy(saved)));
      // one's own: without it the name from Google counts, which only the server knows
      if (member.name !== undefined && saved.email === owner) recheck();
    }, () => invalidate('members')),
    removeMember: email => write(() => remote.removeMember(email), () => apply('members', without('email', email)), () => invalidate('members')),

    // not kept: it is long, and only admins may see it
    listLog: options => send(() => remote.listLog(options)),
    logExport: entry => send(() => remote.logExport(entry), 'prefetch'),
    logBackup: entry => send(() => remote.logBackup(entry)),
    exportData: () => send(() => remote.exportData()),
    importSong: song => bringIn(() => remote.importSong(song)),
    importWeeks: weeks => bringIn(() => remote.importWeeks(weeks)),
    importMembers: members => bringIn(() => remote.importMembers(members)),
    importLog: entries => send(() => remote.importLog(entries)),

    ask: (images, prompt, options) => send(() => remote.ask(images, prompt, options), 'ask'),
  };
}
