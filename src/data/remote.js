// Store backed by the Apps Script web app (backend/Code.gs).
import { StoreError } from './errors.js';
import { blobToBase64, base64ToBlob } from './base64.js';
import { toMusicXML } from '../core/musicxml.js';
import { upgradeScore } from '../core/credits.js';
import { tidyCurves } from '../core/curves.js';

const TOKEN = 'gnse.session';
// a backend or sheet from the three-role version may still say 'leader'
const current = person => person?.role === 'leader' ? { ...person, role: 'member' } : person;

export function createRemoteStore(config, deps = {}) {
  const doFetch = deps.fetch ?? ((...a) => fetch(...a));
  const storage = deps.storage ?? localStorage;
  let user = null, ai = false, api = 0; // api: 0 is a backend from before the permissions

  const forget = () => { storage.removeItem(TOKEN); user = null; ai = false; api = 0; };
  const accept = data => { user = current(data.user); ai = !!data.ai; api = Number(data.api) || 0; return user; };

  /** The clock runs from sending until the whole answer is here. An abort by `signal` rejects with its reason. */
  async function call(action, body = {}, { signal, timeout = 60_000, keepalive = false } = {}) {
    signal?.throwIfAborted();
    const session = storage.getItem(TOKEN);
    if (action !== 'login' && !session) throw new StoreError('auth', '請先登入');
    let answer, late = false;
    const request = new AbortController();
    const stop = () => request.abort();
    const timer = setTimeout(() => { late = true; stop(); }, timeout);
    signal?.addEventListener('abort', stop, { once: true });
    try {
      // text/plain keeps this a "simple" request: Apps Script cannot answer a CORS preflight
      const res = await doFetch(config.apiUrl, {
        method: 'POST', redirect: 'follow', signal: request.signal, keepalive, headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        body: JSON.stringify({ ...body, action, session: session ?? undefined }),
      });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      answer = await res.json();
    } catch {
      signal?.throwIfAborted(); // the user's own cancel is not a network failure
      if (late) throw new StoreError('timeout', action === 'ask' ? 'AI 太久沒有回覆' : '伺服器太久沒有回應，請再試一次');
      throw new StoreError('network', '無法連線到伺服器');
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', stop);
    }
    if (answer?.ok) return answer.data;
    const error = new StoreError(answer?.error?.code, answer?.error?.message);
    // a late refusal of an older session must not end the current one
    if (error.code === 'auth' && storage.getItem(TOKEN) === session) forget();
    throw error;
  }

  const saveSong = (score, { rev } = {}) => call('saveSong', { score, musicxml: toMusicXML(score), rev }, { timeout: 120_000 });
  const getSong = async id => {
    const song = await call('getSong', { id });
    return { ...song, score: tidyCurves(upgradeScore(song.score)) };
  };

  return {
    get user() { return user; },
    get hasSession() { return !!storage.getItem(TOKEN); },
    get capabilities() { return { ai, shared: true, review: api >= 2, log: api >= 3 }; },
    async signIn(googleCredential) {
      forget();
      const data = await call('login', { credential: googleCredential });
      storage.setItem(TOKEN, data.session);
      return accept(data);
    },
    async restore() {
      const session = storage.getItem(TOKEN);
      if (!session) return null;
      try {
        const data = await call('me');
        // signed out, or another person in, while it was asked
        return storage.getItem(TOKEN) === session ? accept(data) : user;
      } catch (e) {
        if (e.code === 'auth') return null;
        throw e;
      }
    },
    async signOut() { forget(); },
    /** One's own name. -> user */
    async setName(name) {
      const session = storage.getItem(TOKEN), next = current(await call('setName', { name }));
      // not over another person who came in meanwhile
      if (user && storage.getItem(TOKEN) === session) user = next;
      return next;
    },
    listSongs: () => call('listSongs'),
    getSong,
    saveSong,
    async renameSong(id, title) {
      const { score, meta } = await getSong(id);
      return saveSong({ ...score, title }, { rev: meta.rev });
    },
    /** Into the removal area, where an admin decides. */
    async deleteSong(id) { await call('deleteSong', { id }); },
    listRemoved: () => call('listRemoved'),
    restoreSong: id => call('restoreSong', { id }),
    async purgeSong(id) { await call('purgeSong', { id }); },
    /** `restoring`: also for a song in the removal area, and a page that is there stays as it is (admins). */
    async putOriginal(id, page, blob, { restoring } = {}) {
      const data = await blobToBase64(blob);
      await call('putOriginal', { id, page, mime: blob.type || 'application/octet-stream', data, restoring: restoring || undefined }, { timeout: 120_000 });
    },
    async getOriginals(id) {
      return (await call('getOriginals', { id })).map(o => base64ToBlob(o.data, o.mime));
    },
    listWeeks: () => call('listWeeks'),
    saveWeek: week => call('saveWeek', { week }),
    /** Into the removal area too (a backend with `api` < 3 deletes for real). */
    async deleteWeek(date) { await call('deleteWeek', { date }); },
    listRemovedWeeks: () => call('listRemovedWeeks'),
    restoreWeek: (date, removedAt) => call('restoreWeek', { date, removedAt }),
    async purgeWeek(date, removedAt) { await call('purgeWeek', { date, removedAt }); },
    listMembers: async () => (await call('listMembers')).map(current),
    /** Without `perms` a person keeps theirs, a new one gets all; without `name` they keep that, '' takes it away.
     *  `existing`: 'conflict' when the person is not on the list, instead of putting them on it. */
    saveMember: async ({ email, role, perms, name, existing }) => current(await call('saveMember', { email, role, perms, name, existing })),
    async removeMember(email) { await call('removeMember', { email }); },
    /** -> {entries, next}: newest first; `next` is the `before` of the following page or null */
    listLog: ({ before, limit } = {}) => call('listLog', { before, limit }),
    /** Goes on when the tab is closed right after the export. */
    async logExport({ format, songs, week }) { await call('logExport', { format, songs, week }, { keepalive: true }); },
    async logBackup({ kind, counts }) { await call('logBackup', { kind, counts }); },
    exportData: () => call('exportData', {}, { timeout: 120_000 }),
    /** -> {added} */
    importSong: ({ score, musicxml = toMusicXML(score), meta }) => call('importSong', { score, musicxml, meta }, { timeout: 120_000 }),
    /** These three -> {added, skipped} */
    importWeeks: weeks => call('importWeeks', { weeks }, { timeout: 120_000 }),
    importMembers: members => call('importMembers', { members }, { timeout: 120_000 }),
    importLog: entries => call('importLog', { entries }, { timeout: 120_000 }),
    /** images: [{ mimeType, data: base64 }] */
    async ask(images, prompt, { signal, timeout = 120_000 } = {}) { return (await call('ask', { images, prompt }, { signal, timeout })).text; },
  };
}
