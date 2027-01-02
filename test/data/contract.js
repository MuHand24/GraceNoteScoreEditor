// A backend with permissions and a removal area for tests and tools/serve-shared.js: the real backend/Code.gs when it
// has them, else the contract's rules put in front of it. `oldBackend` is the other way round: one that has neither.
import { createBackend } from './gas.js';

const PERMS = ['week', 'import', 'edit', 'remove'];
const LABELS = { week: '排歌單', import: '匯入和新增樂譜', edit: '編輯樂譜', remove: '刪除樂譜' };
const ADMIN = ['listMembers', 'saveMember', 'removeMember', 'listRemoved', 'restoreSong', 'purgeSong'];
const NEEDS = { saveWeek: ['week'], deleteWeek: ['week'], putOriginal: ['import', 'edit'], ask: ['import', 'edit'], deleteSong: ['remove'] };

const ok = data => ({ ok: true, data });
const no = (code, message) => ({ ok: false, error: { code, message } });
const parsed = body => typeof body === 'string' ? JSON.parse(body) : body;

export const hasPermissions = backend => JSON.parse(backend.context.doGet({}).text).data.api >= 2;

export function createContractBackend(options) {
  const backend = createBackend(options);
  return hasPermissions(backend) ? backend : withContract(backend);
}

/** Answers like a backend from before the permissions. */
export function oldBackend(backend) {
  const post = body => {
    const req = parsed(body);
    if (['listRemoved', 'restoreSong', 'purgeSong'].includes(req.action)) return no('bad', '不支援的動作');
    const answer = backend.post(req);
    if (!answer.ok || !answer.data) return answer;
    const bare = ({ perms, ...person }) => person;
    if (answer.data.user) { const { api, ...data } = answer.data; return ok({ ...data, user: bare(data.user) }); }
    return req.action === 'listMembers' ? ok(answer.data.map(bare)) : req.action === 'saveMember' ? ok(bare(answer.data)) : answer;
  };
  return { ...backend, post };
}

function withContract(backend) {
  const sets = new Map(), removed = new Map(); // email -> perms; song id -> {removedAt, removedBy}
  const person = p => ({ ...p, perms: p.role === 'admin' ? [...PERMS] : [...sets.get(p.email) ?? PERMS] });
  const deny = perm => no('forbidden', `你沒有「${LABELS[perm]}」的權限，請找管理員開啟`);

  function post(body) {
    const req = parsed(body), { action, session, id } = req;
    const real = () => backend.post(req);
    if (action === 'login' || action === 'me') {
      const answer = real();
      return answer.ok ? ok({ ...answer.data, user: person(answer.data.user), api: 2 }) : answer;
    }
    const me = backend.post({ action: 'me', session });
    if (!me.ok) return me;
    const user = person(me.data.user), admin = user.role === 'admin', may = perm => user.perms.includes(perm);
    if (ADMIN.includes(action) && !admin) return no('forbidden', '你的權限不能做這個動作');
    const need = NEEDS[action];
    if (need && !need.some(may)) return deny(need[0]);
    const songs = () => backend.post({ action: 'listSongs', session }).data;
    const waiting = () => no('conflict', '這首歌正在等待管理員確認刪除');

    switch (action) {
      case 'listSongs': return ok(songs().filter(s => !removed.has(s.id)));
      case 'getSong': case 'getOriginals': return removed.has(id) && !admin ? no('bad', '找不到這首歌') : real();
      case 'saveSong': {
        const key = req.score?.id, perm = songs().some(s => s.id === key) ? 'edit' : 'import';
        return !may(perm) ? deny(perm) : removed.has(key) ? waiting() : real();
      }
      case 'putOriginal': return removed.has(id) ? waiting() : real();
      case 'saveWeek': {
        const held = backend.post({ action: 'listWeeks', session }).data.find(w => w.date === req.week?.date)?.items ?? [];
        const added = (req.week?.items ?? []).some(i => removed.has(i.songId) && !held.some(x => x.songId === i.songId));
        return added ? no('bad', '找不到這首歌') : real();
      }
      case 'deleteSong':
        if (!songs().some(s => s.id === id)) return no('bad', '找不到這首歌');
        if (!removed.has(id)) removed.set(id, { removedAt: new Date().toISOString(), removedBy: user.email });
        return ok(null);
      case 'listRemoved': {
        const all = songs();
        return ok([...removed].map(([key, at]) => ({ ...all.find(s => s.id === key), ...at })).reverse());
      }
      case 'restoreSong':
        return removed.delete(id) ? ok(songs().find(s => s.id === id)) : no('bad', '這首歌不在刪除審核裡');
      case 'purgeSong': {
        if (!removed.has(id)) return no('bad', '這首歌不在刪除審核裡');
        const answer = backend.post({ action: 'deleteSong', session, id });
        if (answer.ok) removed.delete(id);
        return answer.ok ? ok(null) : answer;
      }
      case 'listMembers': { const answer = real(); return answer.ok ? ok(answer.data.map(person)) : answer; }
      case 'saveMember': {
        const { perms } = req;
        if (perms !== undefined && (!Array.isArray(perms) || perms.some(p => !PERMS.includes(p)))) return no('bad', '權限不正確');
        const answer = real();
        if (!answer.ok) return answer;
        if (perms) sets.set(answer.data.email, PERMS.filter(p => perms.includes(p)));
        return ok(person(answer.data));
      }
      case 'removeMember': { const answer = real(); if (answer.ok) sets.delete(req.email); return answer; }
      default: return real();
    }
  }
  const login = email => {
    const answer = post({ action: 'login', credential: backend.idToken(email) });
    if (!answer.ok) throw new Error('login failed: ' + answer.error.code);
    return answer.data.session;
  };
  return { ...backend, post, login, standIn: true };
}
