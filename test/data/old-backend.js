// A backend from before the permissions, for tests and tools/serve-shared.js: backend/Code.gs without what it has since.
const NEW = ['listRemoved', 'restoreSong', 'purgeSong'];
const ok = data => ({ ok: true, data });
const bare = ({ perms, ...person }) => person;

/** `backend`: what createBackend() gives. */
export function oldBackend(backend) {
  const post = body => {
    const req = typeof body === 'string' ? JSON.parse(body) : body;
    if (NEW.includes(req.action)) return { ok: false, error: { code: 'bad', message: '不支援的動作' } };
    const answer = backend.post(req);
    if (!answer.ok || !answer.data) return answer;
    if (answer.data.user) {
      const { api, ...data } = answer.data;
      return ok({ ...data, user: bare(data.user) });
    }
    return req.action === 'listMembers' ? ok(answer.data.map(bare)) : req.action === 'saveMember' ? ok(bare(answer.data)) : answer;
  };
  return { ...backend, post };
}
