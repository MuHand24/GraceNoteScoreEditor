// An older backend, for tests and tools/serve-shared.js: backend/Code.gs without what it has since.
// api 2 is the one before names, log and backup; 0 the one before the permissions. What these delete is gone at once.
import { OWNER } from './gas.js';

const ok = data => ({ ok: true, data });
const V3 = ['setName', 'listLog', 'logExport', 'logBackup', 'exportData', 'importSong', 'importWeeks', 'importMembers', 'importLog', 'listRemovedWeeks', 'restoreWeek', 'purgeWeek'];
const V2 = ['listRemoved', 'restoreSong', 'purgeSong'];
const bare = ({ perms, ...person }) => person;
const nameless = ({ name, ...member }) => member;

/** `backend`: what createBackend() gives. */
export function oldBackend(backend, api = 0) {
  const missing = api < 2 ? [...V3, ...V2] : V3, person = api < 2 ? bare : p => p;
  const post = body => {
    // they know nothing of a person's name, nor of asking whether somebody is still on the list
    const { name, existing, ...req } = typeof body === 'string' ? JSON.parse(body) : body;
    if (missing.includes(req.action)) return { ok: false, error: { code: 'bad', message: '不支援的動作' } };
    const answer = backend.post(req);
    if (answer.ok && (req.action === 'deleteWeek' || req.action === 'deleteSong' && api < 2)) {
      const session = backend.login(OWNER), act = more => backend.post({ session, ...more });
      if (req.action === 'deleteSong') act({ action: 'purgeSong', id: req.id });
      else for (const w of act({ action: 'listRemovedWeeks' }).data) if (w.date === req.date) act({ action: 'purgeWeek', date: w.date, removedAt: w.removedAt });
    }
    if (!answer.ok || !answer.data) return answer;
    if (answer.data.user) {
      const { api: now, ...data } = answer.data, { named, ...user } = data.user;
      return ok({ ...data, ...(api && { api }), user: person(user) });
    }
    return req.action === 'listMembers' ? ok(answer.data.map(nameless).map(person)) : req.action === 'saveMember' ? ok(person(nameless(answer.data))) : answer;
  };
  return { ...backend, post };
}
