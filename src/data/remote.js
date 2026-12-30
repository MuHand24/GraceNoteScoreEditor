// Store backed by the Apps Script web app (backend/Code.gs).
import { StoreError } from './errors.js';
import { blobToBase64, base64ToBlob } from './base64.js';
import { toMusicXML } from '../core/musicxml.js';
import { upgradeScore } from '../core/credits.js';

const TOKEN = 'gnse.session';
// a backend or sheet from the three-role version may still say 'leader'
const current = person => person?.role === 'leader' ? { ...person, role: 'member' } : person;

export function createRemoteStore(config, deps = {}) {
  const doFetch = deps.fetch ?? ((...a) => fetch(...a));
  const storage = deps.storage ?? localStorage;
  let user = null, ai = false;

  const forget = () => { storage.removeItem(TOKEN); user = null; ai = false; };
  const accept = data => { user = current(data.user); ai = !!data.ai; return user; };

  async function call(action, body = {}) {
    const session = storage.getItem(TOKEN);
    if (action !== 'login' && !session) throw new StoreError('auth', '請先登入');
    let answer;
    try {
      // text/plain keeps this a "simple" request: Apps Script cannot answer a CORS preflight
      const res = await doFetch(config.apiUrl, {
        method: 'POST', redirect: 'follow', headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        body: JSON.stringify({ ...body, action, session: session ?? undefined }),
      });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      answer = await res.json();
    } catch {
      throw new StoreError('network', '無法連線到伺服器');
    }
    if (answer?.ok) return answer.data;
    const error = new StoreError(answer?.error?.code, answer?.error?.message);
    if (error.code === 'auth') forget();
    throw error;
  }

  const saveSong = (score, { rev } = {}) => call('saveSong', { score, musicxml: toMusicXML(score), rev });
  const getSong = async id => {
    const song = await call('getSong', { id });
    return { ...song, score: upgradeScore(song.score) };
  };

  return {
    get user() { return user; },
    get capabilities() { return { ai, shared: true }; },
    async signIn(googleCredential) {
      forget();
      const data = await call('login', { credential: googleCredential });
      storage.setItem(TOKEN, data.session);
      return accept(data);
    },
    async restore() {
      if (!storage.getItem(TOKEN)) return null;
      try {
        return accept(await call('me'));
      } catch (e) {
        if (e.code === 'auth') return null;
        throw e;
      }
    },
    async signOut() { forget(); },
    listSongs: () => call('listSongs'),
    getSong,
    saveSong,
    async renameSong(id, title) {
      const { score, meta } = await getSong(id);
      return saveSong({ ...score, title }, { rev: meta.rev });
    },
    async deleteSong(id) { await call('deleteSong', { id }); },
    async putOriginal(id, page, blob) {
      await call('putOriginal', { id, page, mime: blob.type || 'application/octet-stream', data: await blobToBase64(blob) });
    },
    async getOriginals(id) {
      return (await call('getOriginals', { id })).map(o => base64ToBlob(o.data, o.mime));
    },
    listWeeks: () => call('listWeeks'),
    saveWeek: week => call('saveWeek', { week }),
    async deleteWeek(date) { await call('deleteWeek', { date }); },
    listMembers: async () => (await call('listMembers')).map(current),
    saveMember: ({ email, role }) => call('saveMember', { email, role }),
    async removeMember(email) { await call('removeMember', { email }); },
    /** images: [{ mimeType, data: base64 }] */
    async ask(images, prompt) { return (await call('ask', { images, prompt })).text; },
  };
}
