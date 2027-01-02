// A stand-in for what backend/Code.gs gets with api 3 (names, log, backup, weeks in the removal area), for tests and
// tools/serve-shared.js. Where Code.gs itself is at 3 it is used as it is: then this file can go.
const ok = data => ({ ok: true, data }), no = (code, message) => ({ ok: false, error: { code, message } });
const ADMIN = ['listLog', 'logBackup', 'exportData', 'importSong', 'importWeeks', 'importMembers', 'importLog', 'listRemovedWeeks', 'restoreWeek', 'purgeWeek'];
const NO_ADMIN = '你的權限不能做這個動作';

/** `backend`: what createBackend() gives. */
export function logBackend(backend) {
  if (backend.context.API_VERSION >= 3) return backend;
  const names = new Map(), lists = [], log = [];
  let tick = 0;
  // no two at the same moment, or `before` would skip one
  const stamp = () => new Date(Date.now() + tick++).toISOString();
  const nameOf = email => names.get(email) ?? '';
  const person = user => ({ ...user, name: nameOf(user.email) || user.name, named: names.has(user.email) });
  const clean = raw => {
    const name = typeof raw === 'string' ? raw.replace(/[\u0000-\u001f\u007f]/g, '').trim() : '';
    return [...name].length <= 40 ? name : '';
  };

  function post(body) {
    const req = typeof body === 'string' ? JSON.parse(body) : body, { action, session } = req;
    const real = more => backend.post({ session, ...more });
    if (action === 'login' || action === 'me') {
      const answer = backend.post(req);
      return answer.ok ? ok({ ...answer.data, api: 3, user: person(answer.data.user) }) : answer;
    }
    const me = real({ action: 'me' });
    if (!me.ok) return me;
    const user = person(me.data.user), admin = user.role === 'admin';
    if (ADMIN.includes(action) && !admin) return no('forbidden', NO_ADMIN);
    const data = more => { const a = real(more); if (!a.ok) throw a; return a.data; };
    const write = (what, target, title, detail = '') => log.unshift({ at: stamp(), email: user.email, name: user.name, action: what, target, title, detail });
    const titleOf = id => [...data({ action: 'listSongs' }), ...admin ? data({ action: 'listRemoved' }) : []].find(s => s.id === id)?.title ?? '';
    const weekOf = date => data({ action: 'listWeeks' }).find(w => w.date === date);
    const roleText = role => role === 'admin' ? '管理員' : '成員';

    switch (action) {
      case 'setName': {
        const name = clean(req.name);
        if (!name) return no('bad', '名字要有 1 到 40 個字');
        write('member.name', user.email, user.email, `${nameOf(user.email) || '（沒有）'} → ${name}`);
        names.set(user.email, name);
        return ok(person(me.data.user));
      }
      case 'listMembers': return ok(data(req).map(m => ({ ...m, name: nameOf(m.email) })));
      case 'saveMember': {
        if (admin && req.name !== undefined && req.name !== '' && !clean(req.name)) return no('bad', '名字要有 1 到 40 個字');
        const there = admin && data({ action: 'listMembers' }).some(m => m.email === req.email);
        if (admin && req.existing === true && !there) return no('conflict', '這個人已經不在名單上');
        const saved = data(req), old = nameOf(saved.email);
        if (req.name === '') names.delete(saved.email);
        else if (req.name !== undefined) names.set(saved.email, clean(req.name));
        if (nameOf(saved.email) !== old) write('member.name', saved.email, saved.email, `${old || '（沒有）'} → ${nameOf(saved.email) || '（沒有）'}`);
        else write(there ? 'member.edit' : 'member.add', saved.email, nameOf(saved.email) || saved.email, roleText(saved.role));
        return ok({ ...saved, name: nameOf(saved.email) });
      }
      case 'removeMember': data(req); write('member.remove', req.email, nameOf(req.email) || req.email); names.delete(req.email); return ok(null);
      case 'listRemoved': return ok(data(req).map(s => ({ ...s, removedByName: nameOf(s.removedBy) })));
      case 'saveSong': {
        const old = data({ action: 'listSongs' }).find(s => s.id === req.score?.id), meta = data(req);
        write(old ? 'song.edit' : 'song.add', meta.id, meta.title, old && old.title !== meta.title ? `改名：${old.title} → ${meta.title}` : old ? '改了樂譜' : req.score.source === 'blank' ? '新增空白譜' : '新的樂譜');
        return ok(meta);
      }
      case 'deleteSong': { const title = titleOf(req.id); data(req); write('song.remove', req.id, title); return ok(null); }
      case 'restoreSong': { const meta = data(req); write('song.restore', meta.id, meta.title); return ok(meta); }
      case 'purgeSong': { const title = titleOf(req.id); data(req); write('song.purge', req.id, title); return ok(null); }
      case 'saveWeek': { const week = data(req); write('week.save', week.date, week.date, `${week.items.length} 首歌`); return ok(week); }
      case 'deleteWeek': {
        const week = weekOf(req.date);
        data(req);
        if (!week) return ok(null);
        lists.unshift({ ...week, removedAt: stamp(), removedBy: user.email });
        write('week.remove', week.date, week.date, `共 ${week.items.length} 首`);
        return ok(null);
      }
      case 'listRemovedWeeks': return ok(lists.map(w => ({ ...w, removedByName: nameOf(w.removedBy) })));
      case 'restoreWeek': case 'purgeWeek': {
        const i = lists.findIndex(w => w.date === req.date && w.removedAt === req.removedAt);
        if (i < 0) return no('bad', '這份歌單不在刪除待確認清單裡');
        const { date, items } = lists[i];
        if (action === 'restoreWeek' && weekOf(date)) return no('conflict', '這一天已經有新的歌單');
        // written by hand first: a song of the list may be gone by now, and one that was in it may stay
        if (action === 'restoreWeek') backend.sheet('weeks').appendRow([`'${date}`, `'${JSON.stringify(items)}`, 1]);
        const week = action === 'restoreWeek' ? data({ action: 'saveWeek', week: { date, items, rev: 1 } }) : null;
        lists.splice(i, 1);
        write(action === 'restoreWeek' ? 'week.restore' : 'week.purge', date, date, `共 ${items.length} 首`);
        return ok(week);
      }
      case 'listLog': {
        const from = req.before ? log.findIndex(e => e.at < req.before) : 0, size = Math.min(req.limit || 200, 200);
        const entries = from < 0 ? [] : log.slice(from, from + size);
        return ok({ entries, next: from >= 0 && from + size < log.length ? entries.at(-1).at : null });
      }
      case 'logExport': {
        const titles = req.songs.map(titleOf).filter(Boolean);
        write('export', req.week || (req.songs.length === 1 ? req.songs[0] : ''), req.week || (titles.length === 1 ? titles[0] : `${titles.length} 首歌`), `${req.format}：${titles.join('、')}`.slice(0, 500));
        return ok(null);
      }
      case 'logBackup': write(req.kind === 'backup' ? 'backup.make' : 'backup.restore', '', req.kind === 'backup' ? '備份' : '還原', `${req.counts.songs} 首歌、${req.counts.weeks} 份歌單、${req.counts.members} 位成員`); return ok(null);
      case 'exportData': {
        const live = data({ action: 'listSongs' }).map(s => ({ ...s, removedAt: '', removedBy: '', pages: [] }));
        const gone = data({ action: 'listRemoved' }).map(s => ({ ...s, pages: [] }));
        const weeks = [...data({ action: 'listWeeks' }).map(w => ({ ...w, removedAt: '', removedBy: '' })), ...lists];
        return ok({ at: stamp(), songs: [...live, ...gone], weeks, members: data({ action: 'listMembers' }).map(m => ({ ...m, name: nameOf(m.email) })), storage: null });
      }
      case 'importSong': {
        if (titleOf(req.score.id)) return ok({ added: false });
        data({ action: 'saveSong', score: req.score, musicxml: req.musicxml });
        return ok({ added: true });
      }
      case 'importWeeks': {
        const fresh = req.weeks.filter(w => !w.removedAt && !weekOf(w.date));
        for (const w of fresh) data({ action: 'saveWeek', week: { date: w.date, items: w.items, rev: 0 } });
        return ok({ added: fresh.length, skipped: req.weeks.length - fresh.length });
      }
      case 'importMembers': {
        const there = new Set(data({ action: 'listMembers' }).map(m => m.email)), fresh = req.members.filter(m => !there.has(m.email));
        for (const { email, role, perms, name } of fresh) { data({ action: 'saveMember', email, role, perms }); if (name) names.set(email, name); }
        return ok({ added: fresh.length, skipped: req.members.length - fresh.length });
      }
      case 'importLog': {
        const have = new Set(log.map(e => JSON.stringify(e))), fresh = req.entries.filter(e => !have.has(JSON.stringify(e)));
        log.push(...fresh);
        log.sort((a, b) => b.at.localeCompare(a.at));
        return ok({ added: fresh.length, skipped: req.entries.length - fresh.length });
      }
      case 'putOriginal': { const { restoring, ...rest } = req; return ok(data(rest)); }
      default: return backend.post(req);
    }
  }
  return { ...backend, post: body => { try { return post(body); } catch (e) { if (e?.ok === false) return e; throw e; } } };
}
