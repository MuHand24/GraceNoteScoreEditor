// Store for use without a backend: everything stays in this browser's IndexedDB.
// Behaves like the remote store, including revision conflicts.
import { StoreError } from './errors.js';
import { upgradeScore } from '../core/credits.js';
import { tidyCurves } from '../core/curves.js';

const DB = 'grace-note', STORES = ['songs', 'weeks', 'originals'];

/** Tiny key/value layer: get, all, and update(key, fn) as one transaction (fn: old -> new | null to delete). */
export function idbAdapter(factory = indexedDB) {
  let opening;
  const open = () => opening ??= new Promise((ok, no) => {
    const req = factory.open(DB, 1);
    req.onupgradeneeded = () => STORES.forEach(s => req.result.createObjectStore(s));
    req.onsuccess = () => ok(req.result);
    req.onerror = () => { opening = null; no(new StoreError('bad', '無法開啟本機資料庫')); };
  });
  async function run(store, mode, work) {
    const db = await open();
    return new Promise((ok, no) => {
      const tx = db.transaction(store, mode);
      let result, failure;
      tx.oncomplete = () => ok(result);
      tx.onabort = tx.onerror = () => no(failure ?? new StoreError(
        tx.error?.name === 'QuotaExceededError' ? 'quota' : 'bad', '本機儲存失敗'));
      work(tx.objectStore(store), v => { result = v; }, e => { failure = e; tx.abort(); });
    });
  }
  return {
    get: (store, key) => run(store, 'readonly', (s, done) => { s.get(key).onsuccess = e => done(e.target.result); }),
    all: store => run(store, 'readonly', (s, done) => { s.getAll().onsuccess = e => done(e.target.result); }),
    update: (store, key, fn) => run(store, 'readwrite', (s, done, abort) => {
      s.get(key).onsuccess = e => {
        try {
          const next = fn(e.target.result);
          if (next === null) s.delete(key); else s.put(next, key);
          done(next);
        } catch (err) { abort(err); }
      };
    }),
  };
}

const charCount = title => [...title.replace(/[\s\p{P}\p{S}]/gu, '')].length;
const copy = v => structuredClone(v);

export function createLocalStore(deps = {}) {
  const db = deps.db ?? idbAdapter();
  const user = { email: '', name: '本機使用者', role: 'admin' };
  const noMembers = () => { throw new StoreError('bad', '單機模式沒有成員管理'); };
  const noReview = () => { throw new StoreError('bad', '單機模式沒有刪除審核'); };
  const noLog = () => { throw new StoreError('bad', '單機模式沒有名字、使用紀錄和備份'); };

  async function record(id) {
    const r = await db.get('songs', id);
    if (!r) throw new StoreError('bad', '找不到這首歌');
    return r;
  }

  async function saveSong(score, { rev } = {}) {
    if (!score?.id) throw new StoreError('bad', '樂譜沒有編號');
    const saved = await db.update('songs', score.id, old => {
      if (old ? (rev || 0) !== old.meta.rev : (rev || 0) !== 0) {
        throw new StoreError('conflict', old ? '這首歌已經被修改過' : '這首歌已被刪除');
      }
      const title = String(score.title ?? '').slice(0, 200);
      return {
        score: copy(score),
        meta: {
          id: score.id, title, chars: charCount(title), key: score.originalKey ?? score.key, time: score.time, tempo: score.tempo ?? null,
          source: score.source, lastUsed: old?.meta.lastUsed ?? null, updatedAt: new Date().toISOString(), rev: (old?.meta.rev ?? 0) + 1,
        },
      };
    });
    return saved.meta;
  }

  async function refreshLastUsed(items) {
    const weeks = await db.all('weeks');
    for (const id of new Set(items.map(i => i.songId))) {
      if (!await db.get('songs', id)) continue;
      const last = weeks.filter(w => w.items.some(i => i.songId === id)).map(w => w.date).sort().pop() ?? null;
      await db.update('songs', id, r => ({ ...r, meta: { ...r.meta, lastUsed: last } }));
    }
  }

  return {
    get user() { return user; },
    get capabilities() { return { ai: false, shared: false, review: false, log: false }; },
    // nothing changes behind this device's back
    onChange() { return () => {}; },
    onExpired() { return () => {}; },
    async signIn() { return user; },
    async restore() { return user; },
    async signOut() {},
    async listSongs() { return (await db.all('songs')).map(r => r.meta); },
    async getSong(id) { const r = await record(id); return { score: tidyCurves(upgradeScore(r.score)), meta: r.meta }; },
    saveSong,
    async renameSong(id, title) {
      const { score, meta } = await record(id);
      return saveSong({ ...score, title }, { rev: meta.rev });
    },
    // one person and no admin to ask: gone at once
    async deleteSong(id) {
      await record(id);
      await db.update('songs', id, () => null);
      await db.update('originals', id, () => null);
    },
    async putOriginal(id, page, blob) {
      await record(id);
      await db.update('originals', id, old => ({ ...old, [page]: blob }));
    },
    async getOriginals(id) {
      await record(id);
      const pages = await db.get('originals', id) ?? {};
      return Object.keys(pages).sort((a, b) => a - b).map(p => pages[p]);
    },
    async listWeeks() { return db.all('weeks'); },
    async saveWeek(week) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(week?.date) || !Array.isArray(week.items)) throw new StoreError('bad', '歌單格式不正確');
      let before = [];
      const saved = await db.update('weeks', week.date, old => {
        if (old ? (week.rev || 0) !== old.rev : (week.rev || 0) !== 0) {
          throw new StoreError('conflict', old ? '這週的歌單已經被修改過' : '這週的歌單已被刪除');
        }
        before = old?.items ?? [];
        return { date: week.date, items: copy(week.items), rev: (old?.rev ?? 0) + 1 };
      });
      await refreshLastUsed([...before, ...saved.items]);
      return saved;
    },
    async deleteWeek(date) {
      const old = await db.get('weeks', date);
      if (!old) return;
      await db.update('weeks', date, () => null);
      await refreshLastUsed(old.items);
    },
    async listMembers() { return []; },
    async saveMember() { noMembers(); },
    async removeMember() { noMembers(); },
    async listRemoved() { return []; },
    async restoreSong() { noReview(); },
    async purgeSong() { noReview(); },
    async listRemovedWeeks() { return []; },
    async restoreWeek() { noReview(); },
    async purgeWeek() { noReview(); },
    async setName() { noLog(); },
    async listLog() { noLog(); },
    async logExport() {}, // nobody to tell
    async logBackup() { noLog(); },
    async exportData() { noLog(); },
    async importSong() { noLog(); },
    async importWeeks() { noLog(); },
    async importMembers() { noLog(); },
    async importLog() { noLog(); },
    async ask() { throw new StoreError('bad', '單機模式沒有 AI 檢查'); },
  };
}
