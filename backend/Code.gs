// GraceNoteScoreEditor backend: one Google Apps Script web app running in the owner's account.
// Protocol: POST text/plain JSON { action, session, ... } -> { ok:true, data } | { ok:false, error:{ code, message } }.
// Script Properties set by hand: CLIENT_ID, GEMINI_API_KEY (secret), GEMINI_MODEL (optional).
// Created by setup(): FOLDER_ID, SONGS_ID, ORIGINALS_ID, SHEET_ID, HMAC_SECRET (secret).

var API_VERSION = 3;
var SESSION_SECONDS = 12 * 3600;
var DEFAULT_MODEL = 'gemini-3.8-flash';
var LIMITS = {
  body: 20e6, score: 2e6, musicxml: 3e6, original: 10e6, pages: 100, title: 200, measures: 2000,
  items: 30, order: 60, images: 12, imageChars: 15e6, prompt: 20000, members: 500, songs: 5000,
  name: 40, logDetail: 500, logPage: 200, exportSongs: 100, importBatch: 500
};
var TABS = {
  songs: ['id', 'title', 'chars', 'key', 'time', 'tempo', 'source', 'lastUsed', 'updatedAt', 'rev', 'xmlFileId', 'jsonFileId', 'originals', 'removedAt', 'removedBy'],
  weeks: ['date', 'items', 'rev', 'removedAt', 'removedBy'],
  members: ['email', 'role', 'perms', 'name'],
  log: ['at', 'email', 'name', 'action', 'target', 'title', 'detail']
};
var NUMERIC = { chars: true, tempo: true, rev: true };
var ROLES = ['admin', 'member'];
var ROLE_LABELS = { admin: '管理員', member: '敬拜團成員' };
var PERMS = ['week', 'import', 'edit', 'remove'];
var PERM_LABELS = {
  week: '排歌單',
  import: '匯入和新增樂譜',
  edit: '編輯樂譜',
  remove: '刪除樂譜'
};
var SOURCE_LABELS = {
  jianpu: '匯入簡譜',
  staff: '匯入五線譜',
  musicxml: '匯入 MusicXML',
  blank: '新增空白譜'
};
var EXPORT_LABELS = {
  pdf: 'PDF',
  print: '列印',
  share: '分享 PDF',
  musicxml: 'MusicXML',
  mscz: 'MuseScore'
};
var LOG_ACTIONS = [
  'song.add', 'song.edit', 'song.remove', 'song.restore', 'song.purge',
  'week.save', 'week.remove', 'week.restore', 'week.purge',
  'member.add', 'member.edit', 'member.remove', 'member.name',
  'export', 'backup.make', 'backup.restore'
];
var IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/webp'];
var ORIGINAL_TYPES = IMAGE_TYPES.concat(['image/gif', 'application/pdf', 'application/octet-stream', 'application/xml', 'text/xml',
  'application/zip', 'application/vnd.recordare.musicxml', 'application/vnd.recordare.musicxml+xml']);

var ACTIONS = {
  me: { need: 'any', run: actionMe },
  setName: { need: 'any', write: true, run: actionSetName },
  listSongs: { need: 'any', run: actionListSongs },
  getSong: { need: 'any', run: actionGetSong },
  saveSong: { need: 'any', write: true, run: actionSaveSong }, // checks edit or import under the lock
  deleteSong: { need: 'remove', write: true, run: actionDeleteSong },
  listRemoved: { need: 'admin', run: actionListRemoved },
  restoreSong: { need: 'admin', write: true, run: actionRestoreSong },
  purgeSong: { need: 'admin', write: true, run: actionPurgeSong },
  putOriginal: { need: ['import', 'edit'], write: true, run: actionPutOriginal },
  getOriginals: { need: 'any', run: actionGetOriginals },
  listWeeks: { need: 'any', run: actionListWeeks },
  saveWeek: { need: 'week', write: true, run: actionSaveWeek },
  deleteWeek: { need: 'week', write: true, run: actionDeleteWeek },
  listRemovedWeeks: { need: 'admin', run: actionListRemovedWeeks },
  restoreWeek: { need: 'admin', write: true, run: actionRestoreWeek },
  purgeWeek: { need: 'admin', write: true, run: actionPurgeWeek },
  listMembers: { need: 'admin', run: actionListMembers },
  saveMember: { need: 'admin', write: true, run: actionSaveMember },
  removeMember: { need: 'admin', write: true, run: actionRemoveMember },
  listLog: { need: 'admin', run: actionListLog },
  logExport: { need: 'any', write: true, run: actionLogExport },
  logBackup: { need: 'admin', write: true, run: actionLogBackup },
  exportData: { need: 'admin', run: actionExportData },
  importSong: { need: 'admin', write: true, run: actionImportSong },
  importWeeks: { need: 'admin', write: true, run: actionImportWeeks },
  importMembers: { need: 'admin', write: true, run: actionImportMembers },
  importLog: { need: 'admin', write: true, run: actionImportLog },
  ask: { need: ['import', 'edit'], run: actionAsk }
};

/* ---------- one-time setup (run by the owner from the editor) ---------- */

function setup() {
  var props = PropertiesService.getScriptProperties();
  var lock = LockService.getScriptLock();
  lock.waitLock(30000);
  try {
    var folder = existing(props.getProperty('FOLDER_ID'), function (id) { return DriveApp.getFolderById(id); });
    if (!folder) {
      folder = DriveApp.createFolder('GraceNoteScoreEditor');
      props.setProperty('FOLDER_ID', folder.getId());
    }
    [['SONGS_ID', 'songs'], ['ORIGINALS_ID', 'originals']].forEach(function (pair) {
      if (!existing(props.getProperty(pair[0]), function (id) { return DriveApp.getFolderById(id); })) {
        props.setProperty(pair[0], folder.createFolder(pair[1]).getId());
      }
    });
    var book = existing(props.getProperty('SHEET_ID'), function (id) { return SpreadsheetApp.openById(id); });
    if (!book) {
      book = SpreadsheetApp.create('GraceNoteScoreEditor index');
      DriveApp.getFileById(book.getId()).moveTo(folder);
      props.setProperty('SHEET_ID', book.getId());
    }
    Object.keys(TABS).forEach(function (name) {
      var cols = TABS[name];
      var sheet = book.getSheetByName(name) || book.insertSheet(name);
      if (sheet.getLastRow() === 0) {
        sheet.appendRow(cols.map(cell));
      } else {
        var header = sheet.getDataRange().getValues()[0];
        var next = [];
        var changed = false;
        for (var i = 0; i < cols.length; i++) {
          var h = header[i] === undefined ? '' : String(header[i]);
          if (!h) {
            next.push(cols[i]);
            changed = true;
          } else {
            next.push(h);
          }
        }
        if (changed) sheet.getRange(1, 1, 1, cols.length).setValues([next.map(cell)]);
      }
    });
    if (!props.getProperty('HMAC_SECRET')) {
      props.setProperty('HMAC_SECRET', Utilities.getUuid() + Utilities.getUuid() + Utilities.getUuid());
    }
    var owner = normaliseEmail(Session.getEffectiveUser().getEmail());
    if (owner) {
      var members = readRows('members');
      var mine = members.filter(function (m) { return normaliseEmail(m.email) === owner; })[0];
      if (!mine) appendRecord('members', { email: owner, role: 'admin', perms: '', name: '' });
      else if (!members.some(function (m) { return m.role === 'admin'; })) {
        writeRecord('members', mine._row, { email: owner, role: 'admin', perms: mine.perms, name: mine.name || '' });
      }
    }
  } finally {
    lock.releaseLock();
  }
}

function existing(id, open) {
  if (!id) return null;
  try { return open(id); } catch (e) { return null; }
}

/* ---------- entry points ---------- */

function doGet() {
  return reply({ ok: true, data: { service: 'GraceNoteScoreEditor', api: API_VERSION } });
}

function doPost(e) {
  var text, action = null;
  try {
    text = e && e.postData && e.postData.contents;
    if (typeof text !== 'string' || text.length > LIMITS.body) fail('bad', '要求內容太大或格式錯誤');
    var req;
    try { req = JSON.parse(text); } catch (x) { fail('bad', '要求格式錯誤'); }
    if (!isObject(req) || typeof req.action !== 'string') fail('bad', '要求格式錯誤');
    action = Object.prototype.hasOwnProperty.call(ACTIONS, req.action) ? ACTIONS[req.action] : null;
    return reply({ ok: true, data: handle(req) });
  } catch (err) {
    if (err && err.apiCode) return reply({ ok: false, error: { code: err.apiCode, message: err.message } });
    console.error(String(err && err.stack || err));
    if (driveFull(err, action && action.write ? text.length : 0)) {
      return reply({ ok: false, error: { code: 'quota', message: '雲端硬碟空間已滿，沒有存檔' } });
    }
    return reply({ ok: false, error: { code: 'bad', message: '伺服器發生錯誤' } });
  }
}

/**
 * Did an unexpected error come from a full Drive? Google says so in the owner's language, so for a writing action
 * (`length`: of its request) the free room counts too. A daily limit is not storage. Never throws.
 */
function driveFull(err, length) {
  if (/storage quota|quota.*storage|儲存空間|空間/i.test(String(err && err.message || err))) return true;
  var storage = length ? readStorage() : null;
  return !!storage && storage.limit !== null && storage.limit - storage.used < length;
}

function handle(req) {
  if (req.action === 'login') return actionLogin(req);
  if (!Object.prototype.hasOwnProperty.call(ACTIONS, req.action)) fail('bad', '不支援的動作');
  var action = ACTIONS[req.action];
  var claims = verifySession(req.session); // cheap: no lock or sheet access for strangers
  var run = function () {
    var user = authorise(claims, action.need);
    return action.run(req, user);
  };
  return action.write ? locked(run) : run();
}

function locked(fn) {
  var lock = LockService.getScriptLock();
  if (!lock.tryLock(20000)) fail('conflict', '有人正在儲存，請稍後再試');
  try { return fn(); } finally { lock.releaseLock(); }
}

function reply(body) {
  return ContentService.createTextOutput(JSON.stringify(body)).setMimeType(ContentService.MimeType.JSON);
}

function fail(code, message) {
  var e = new Error(message);
  e.apiCode = code;
  throw e;
}

/* ---------- sign-in and sessions ---------- */

function actionLogin(req) {
  var claims = verifyGoogleToken(req.credential);
  var email = normaliseEmail(claims.email);
  var member = findMember(email);
  if (!member) fail('forbidden', '這個帳號還沒有使用權限，請管理員加入');
  var googleName = String(claims.name || email).slice(0, 100);
  var session = signSession({ e: email, n: googleName, x: now() + SESSION_SECONDS });
  return {
    api: API_VERSION,
    session: session,
    user: userOf(email, googleName, member),
    ai: aiAvailable()
  };
}

function verifyGoogleToken(credential) {
  var clientId = PropertiesService.getScriptProperties().getProperty('CLIENT_ID');
  if (!clientId) fail('bad', '後端尚未設定 CLIENT_ID');
  if (typeof credential !== 'string' || credential.length > 4096 || !/^[\w-]+\.[\w-]+\.[\w-]+$/.test(credential)) {
    fail('auth', '登入失敗');
  }
  var res = UrlFetchApp.fetch('https://oauth2.googleapis.com/tokeninfo?id_token=' + encodeURIComponent(credential),
    { muteHttpExceptions: true });
  if (res.getResponseCode() !== 200) fail('auth', '登入失敗');
  var t;
  try { t = JSON.parse(res.getContentText()); } catch (x) { fail('auth', '登入失敗'); }
  if (!isObject(t) || t.aud !== clientId ||
      (t.iss !== 'accounts.google.com' && t.iss !== 'https://accounts.google.com') ||
      !(Number(t.exp) > now()) ||
      !(t.email_verified === true || t.email_verified === 'true') ||
      typeof t.email !== 'string' || !normaliseEmail(t.email)) {
    fail('auth', '登入失敗');
  }
  return t;
}

function hmac(payload) {
  var secret = PropertiesService.getScriptProperties().getProperty('HMAC_SECRET');
  if (!secret) fail('bad', '後端尚未執行 setup');
  return Utilities.base64EncodeWebSafe(Utilities.computeHmacSha256Signature(payload, secret));
}

function signSession(claims) {
  var payload = Utilities.base64EncodeWebSafe(JSON.stringify(claims), Utilities.Charset.UTF_8);
  return payload + '.' + hmac(payload);
}

function safeEqual(a, b) {
  var diff = a.length ^ b.length;
  for (var i = 0; i < b.length; i++) diff |= (a.charCodeAt(i) || 0) ^ b.charCodeAt(i);
  return diff === 0;
}

function verifySession(session) {
  if (typeof session !== 'string' || session.length > 2048) fail('auth', '請重新登入');
  var parts = session.split('.');
  if (parts.length !== 2 || !safeEqual(parts[1], hmac(parts[0]))) fail('auth', '請重新登入');
  var claims;
  try {
    claims = JSON.parse(Utilities.newBlob(Utilities.base64DecodeWebSafe(parts[0])).getDataAsString('UTF-8'));
  } catch (x) { fail('auth', '請重新登入'); }
  if (!isObject(claims) || typeof claims.e !== 'string' || !(claims.x > now())) fail('auth', '登入已過期，請重新登入');
  return claims;
}

function hasPerm(user, perm) {
  return user.role === 'admin' || user.perms.indexOf(perm) >= 0;
}

function needPermsMessage(list) {
  return '你沒有' + list.map(function (p) { return '「' + PERM_LABELS[p] + '」'; }).join('或') + '的權限，請找管理員開啟';
}

function requirePerm(user, perm) {
  if (PERMS.indexOf(perm) < 0) fail('forbidden', '你的權限不能做這個動作');
  if (!hasPerm(user, perm)) fail('forbidden', needPermsMessage([perm]));
}

function userOf(email, googleName, member) {
  var custom = cleanStoredName(member.name);
  var fallback = String(googleName || email).slice(0, 100);
  return {
    email: email,
    name: custom || fallback,
    named: !!custom,
    role: member.role,
    perms: effectivePerms(member)
  };
}

/** The allow-list is read on every request, so removal, role and permission changes apply at once. */
function authorise(claims, need) {
  var member = findMember(claims.e);
  if (!member) fail('auth', '這個帳號已沒有使用權限');
  var user = userOf(claims.e, claims.n, member);
  if (need === 'any') return user;
  if (need === 'admin') {
    if (user.role !== 'admin') fail('forbidden', '你的權限不能做這個動作');
    return user;
  }
  var list = typeof need === 'string' ? [need] : (Array.isArray(need) ? need : null);
  if (!list || !list.length || !list.every(function (p) { return typeof p === 'string' && PERMS.indexOf(p) >= 0; })) {
    fail('forbidden', '你的權限不能做這個動作');
  }
  if (!list.some(function (p) { return hasPerm(user, p); })) {
    fail('forbidden', needPermsMessage(list));
  }
  return user;
}

function actionMe(req, user) {
  return { api: API_VERSION, user: user, ai: aiAvailable() };
}

function aiAvailable() {
  return !!PropertiesService.getScriptProperties().getProperty('GEMINI_API_KEY');
}

/* ---------- members ---------- */

function findMember(email) {
  var found = readRows('members').filter(function (m) { return normaliseEmail(m.email) === email; })[0];
  if (!found) return null;
  found.role = normaliseRole(found.role);
  return ROLES.indexOf(found.role) >= 0 ? found : null;
}

/** Sheets from the three-role version hold 'leader', which is now a member. */
function normaliseRole(role) {
  return role === 'leader' ? 'member' : role;
}

function normaliseEmail(email) {
  var s = String(email == null ? '' : email).trim().toLowerCase();
  // no leading = + - (formulae), no spaces, quotes or control characters
  return s.length <= 254 && /^[a-z0-9_][a-z0-9._%+-]*@[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(s) ? s : '';
}

function parsePerms(raw) {
  var s = String(raw == null ? '' : raw).trim();
  if (!s) return PERMS.slice();
  if (s === 'none') return [];
  var set = {};
  s.split(',').forEach(function (p) {
    var name = p.trim();
    if (PERMS.indexOf(name) >= 0) set[name] = true;
  });
  return PERMS.filter(function (p) { return !!set[p]; });
}

function formatPerms(list) {
  return list.length ? list.join(',') : 'none';
}

function cleanPerms(perms) {
  if (!Array.isArray(perms) || perms.length > PERMS.length) fail('bad', '權限格式不正確');
  var set = {};
  perms.forEach(function (p) {
    if (typeof p !== 'string' || PERMS.indexOf(p) < 0) fail('bad', '權限不正確');
    set[p] = true;
  });
  return PERMS.filter(function (p) { return !!set[p]; });
}

function effectivePerms(member) {
  return member.role === 'admin' ? PERMS.slice() : parsePerms(member.perms);
}

function cleanStoredName(raw) {
  return String(raw == null ? '' : raw).replace(/[\u0000-\u001f\u007f]/g, '').trim();
}

function cleanMemberName(raw, required) {
  if (raw === undefined || raw === null) {
    if (required) fail('bad', '請輸入姓名');
    return '';
  }
  if (typeof raw !== 'string') fail('bad', '姓名格式不正確');
  var s = raw.replace(/[\u0000-\u001f\u007f]/g, '').trim();
  if (!s) {
    if (required) fail('bad', '姓名長度須為 1 到 40 字');
    return '';
  }
  if (Array.from(s).length > LIMITS.name) fail('bad', '姓名長度須為 1 到 40 字');
  return s;
}

function permsWords(list) {
  if (!list.length) return '無';
  if (list.length === PERMS.length) return '全部權限';
  return list.map(function (p) { return PERM_LABELS[p]; }).join('、');
}

function diffMember(oldRow, newRole, newStored) {
  var parts = [];
  var oldRole = normaliseRole(oldRow.role);
  if (oldRole !== newRole) {
    parts.push('角色 ' + (ROLE_LABELS[oldRole] || oldRole) + '→' + (ROLE_LABELS[newRole] || newRole));
  }
  var oldPerms = parsePerms(oldRow.perms);
  var newPerms = parsePerms(newStored);
  var added = newPerms.filter(function (p) { return oldPerms.indexOf(p) < 0; });
  var removed = oldPerms.filter(function (p) { return newPerms.indexOf(p) < 0; });
  if (added.length) parts.push('開啟' + added.map(function (p) { return PERM_LABELS[p]; }).join('、'));
  if (removed.length) parts.push('關閉' + removed.map(function (p) { return PERM_LABELS[p]; }).join('、'));
  return parts.join('；');
}

function actionSetName(req, user) {
  if (req.email !== undefined && req.email !== null && req.email !== '' && normaliseEmail(req.email) !== user.email) {
    fail('forbidden', '只能修改自己的姓名');
  }
  var name = cleanMemberName(req.name, true);
  var rows = readRows('members');
  var mine = rows.filter(function (m) { return normaliseEmail(m.email) === user.email; })[0];
  if (!mine) fail('auth', '這個帳號已沒有使用權限');
  var oldCustom = cleanStoredName(mine.name);
  var oldDisplay = oldCustom || user.name;
  writeRecord('members', mine._row, { email: mine.email, role: normaliseRole(mine.role), perms: mine.perms, name: name });
  var updated = { email: user.email, name: name, named: true, role: user.role, perms: user.perms };
  if (oldCustom !== name) {
    writeLog(updated, 'member.name', user.email, name, oldDisplay + ' → ' + name);
  }
  return updated;
}

function actionListMembers() {
  return readRows('members').map(function (m) {
    var role = normaliseRole(m.role);
    return {
      email: m.email,
      role: role,
      perms: role === 'admin' ? PERMS.slice() : parsePerms(m.perms),
      name: cleanStoredName(m.name)
    };
  });
}

function actionSaveMember(req, user) {
  var email = normaliseEmail(req.email);
  if (!email) fail('bad', 'Email 格式不正確');
  var keepRole = req.existing === true && req.role === undefined;
  if (!keepRole && ROLES.indexOf(req.role) < 0) fail('bad', '角色不正確');
  var given = req.perms === undefined ? null : cleanPerms(req.perms);
  var hasName = req.name !== undefined;
  var givenName = null;
  if (hasName) {
    if (typeof req.name !== 'string') fail('bad', '姓名格式不正確');
    givenName = req.name === '' ? '' : cleanMemberName(req.name, true);
  }
  var rows = readRows('members');
  var mine = rows.filter(function (m) { return normaliseEmail(m.email) === email; });
  if (req.existing === true && !mine.length) fail('conflict', '這個人已經不在名單上');
  // not given: the one stored now, which another admin may have changed since the page was read
  var role = keepRole ? normaliseRole(mine[0].role) : req.role;
  if (role !== 'admin' && mine.length) keepAnAdmin(rows, email);
  var stored = given !== null ? formatPerms(given) : (mine.length ? mine[0].perms : '');
  var oldName = mine.length ? cleanStoredName(mine[0].name) : '';
  var nextName = hasName ? givenName : oldName;
  if (mine.length) {
    writeRecord('members', mine[0]._row, { email: email, role: role, perms: stored, name: nextName });
    var detail = diffMember(mine[0], role, stored);
    if (detail) writeLog(user, 'member.edit', email, nextName || email, detail);
    if (hasName && oldName !== nextName) {
      writeLog(user, 'member.name', email, nextName || email, (oldName || '（未設定）') + ' → ' + (nextName || '（未設定）'));
    }
  } else {
    if (rows.length >= LIMITS.members) fail('bad', '成員數量已達上限');
    appendRecord('members', { email: email, role: role, perms: stored, name: nextName });
    var addDetail = role === 'admin'
      ? '加入為管理員'
      : '加入為敬拜團成員；權限：' + permsWords(parsePerms(stored));
    writeLog(user, 'member.add', email, nextName || email, addDetail);
    if (nextName) {
      writeLog(user, 'member.name', email, nextName, '（未設定） → ' + nextName);
    }
  }
  return { email: email, role: role, perms: role === 'admin' ? PERMS.slice() : parsePerms(stored), name: nextName };
}

function actionRemoveMember(req, user) {
  var email = normaliseEmail(req.email);
  if (!email) fail('bad', 'Email 格式不正確');
  var rows = readRows('members');
  keepAnAdmin(rows, email);
  var sheet = tab('members');
  // bottom up, so that row numbers stay valid if the sheet was edited by hand and holds duplicates
  var targets = rows.filter(function (m) { return normaliseEmail(m.email) === email; });
  targets.slice().reverse().forEach(function (m) { sheet.deleteRow(m._row); });
  if (targets.length) {
    writeLog(user, 'member.remove', email, cleanStoredName(targets[0].name) || email, '');
  }
  return null;
}

/** Refuse a change that would take the admin role away from the last admin. */
function keepAnAdmin(rows, email) {
  var isAdmin = function (m) { return m.role === 'admin' && normaliseEmail(m.email); };
  var affected = rows.some(function (m) { return isAdmin(m) && normaliseEmail(m.email) === email; });
  var others = rows.some(function (m) { return isAdmin(m) && normaliseEmail(m.email) !== email; });
  if (affected && !others) fail('bad', '至少要保留一位管理員');
}

/* ---------- sheet access ---------- */

function book() {
  var id = PropertiesService.getScriptProperties().getProperty('SHEET_ID');
  if (!id) fail('bad', '後端尚未執行 setup');
  return SpreadsheetApp.openById(id);
}

function tab(name) {
  return book().getSheetByName(name);
}

/** Called only under the script lock. Creates the log tab on first need on sheets that predate it. */
function ensureLogSheet() {
  var b = book();
  var sheet = b.getSheetByName('log');
  if (!sheet) {
    sheet = b.insertSheet('log');
    sheet.appendRow(TABS.log.map(cell));
  } else if (sheet.getLastRow() === 0) {
    sheet.appendRow(TABS.log.map(cell));
  }
  return sheet;
}

/** Every string is stored behind an apostrophe: never a formula, and dates or 6/8 stay text. */
function cell(value) {
  if (value === null || value === undefined || value === '') return '';
  return typeof value === 'number' ? value : "'" + String(value);
}

function readRows(name) {
  var columns = TABS[name];
  var sheet = tab(name);
  if (!sheet) return [];
  var values = sheet.getDataRange().getValues();
  var rows = [];
  for (var r = 1; r < values.length; r++) {
    var row = { _row: r + 1 };
    for (var c = 0; c < columns.length; c++) {
      var v = values[r][c];
      if (v === undefined) v = '';
      row[columns[c]] = NUMERIC[columns[c]] ? (v === '' ? null : Number(v)) : String(v);
    }
    if (row[columns[0]] !== '') rows.push(row);
  }
  return rows;
}

function toValues(name, record) {
  return TABS[name].map(function (column) { return cell(record[column]); });
}

function appendRecord(name, record) {
  tab(name).appendRow(toValues(name, record));
}

/** Many rows in one call: row by row a long import would pass the time limit. */
function appendRecords(name, records) {
  if (!records.length) return;
  var sheet = tab(name);
  var cols = TABS[name].length;
  var start = sheet.getLastRow() + 1;
  var last = start + records.length - 1;
  if (sheet.getMaxRows() < last) sheet.insertRowsAfter(sheet.getMaxRows(), last - sheet.getMaxRows());
  if (sheet.getMaxColumns() < cols) sheet.insertColumnsAfter(sheet.getMaxColumns(), cols - sheet.getMaxColumns());
  sheet.getRange(start, 1, records.length, cols).setValues(records.map(function (r) { return toValues(name, r); }));
}

function writeRecord(name, rowNumber, record) {
  var sheet = tab(name);
  var cols = TABS[name].length;
  if (typeof sheet.getMaxColumns === 'function' && sheet.getMaxColumns() < cols) {
    sheet.insertColumnsAfter(sheet.getMaxColumns(), cols - sheet.getMaxColumns());
  }
  sheet.getRange(rowNumber, 1, 1, cols).setValues([toValues(name, record)]);
}

/* ---------- validation ---------- */

function isObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function now() {
  return Math.floor(Date.now() / 1000);
}

function checkId(id) {
  if (typeof id !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(id)) fail('bad', '編號格式不正確');
  return id;
}

function cleanText(value, max) {
  return String(value == null ? '' : value).replace(/[\u0000-\u001f\u007f]/g, ' ').slice(0, max);
}

function cleanTempo(t) {
  return typeof t === 'number' && t >= 20 && t <= 400 ? Math.round(t) : null;
}

function cleanKey(k) {
  return typeof k === 'string' && /^[A-G][b#]?$/.test(k) ? k : '';
}

function checkIso(value) {
  if (typeof value !== 'string' || value.length < 10 || value.length > 40 ||
      /[\u0000-\u001f\u007f]/.test(value) || isNaN(Date.parse(value))) {
    fail('bad', '時間格式不正確');
  }
  return value;
}

function checkRev(rev) {
  if (typeof rev !== 'number' || rev % 1 !== 0 || rev < 1 || rev > 1e9) fail('bad', '版本號不正確');
  return rev;
}

function findSong(id) {
  checkId(id);
  var row = readRows('songs').filter(function (s) { return s.id === id; })[0];
  if (!row) fail('bad', '找不到這首歌');
  return row;
}

/* ---------- songs ---------- */

function isRemoved(row) {
  return !!row.removedAt;
}

function toMeta(row) {
  return {
    id: row.id, title: row.title, chars: row.chars || 0, key: row.key, time: row.time, tempo: row.tempo,
    source: row.source, lastUsed: row.lastUsed || null, updatedAt: row.updatedAt, rev: row.rev
  };
}

function toRemoved(row, nameByEmail) {
  var meta = toMeta(row);
  meta.removedAt = row.removedAt;
  meta.removedBy = row.removedBy;
  meta.removedByName = (nameByEmail && nameByEmail[normaliseEmail(row.removedBy)]) || '';
  return meta;
}

function validateSongInput(score, musicxml) {
  if (!isObject(score) || !Array.isArray(score.measures) || score.measures.length > LIMITS.measures) {
    fail('bad', '樂譜格式不正確');
  }
  var id = checkId(score.id);
  if (typeof musicxml !== 'string' || musicxml.charAt(0) !== '<' || musicxml.length > LIMITS.musicxml) {
    fail('bad', '樂譜格式不正確');
  }
  var json = JSON.stringify(score);
  if (json.length > LIMITS.score) fail('bad', '樂譜檔案太大');
  return { id: id, json: json };
}

function buildSongRecord(id, score, extra) {
  var title = cleanText(score.title, LIMITS.title);
  return {
    id: id,
    title: title,
    chars: Array.from(title.replace(/[\s\p{P}\p{S}]/gu, '')).length,
    key: cleanKey(score.originalKey) || cleanKey(score.key),
    time: /^\d{1,2}\/\d{1,2}$/.test(score.time) ? score.time : '',
    tempo: cleanTempo(score.tempo),
    source: ['jianpu', 'staff', 'musicxml', 'blank'].indexOf(score.source) >= 0 ? score.source : 'blank',
    lastUsed: extra.lastUsed || '',
    updatedAt: extra.updatedAt,
    rev: extra.rev,
    xmlFileId: extra.xmlFileId || '',
    jsonFileId: extra.jsonFileId || '',
    originals: extra.originals || '',
    removedAt: extra.removedAt || '',
    removedBy: extra.removedBy || ''
  };
}

function actionListSongs() {
  return readRows('songs').filter(function (s) { return !isRemoved(s); }).map(toMeta);
}

function actionGetSong(req, user) {
  var row = findSong(req.id);
  if (isRemoved(row) && user.role !== 'admin') fail('bad', '找不到這首歌');
  var score = JSON.parse(DriveApp.getFileById(row.jsonFileId).getBlob().getDataAsString('UTF-8'));
  return { score: score, meta: toMeta(row) };
}

function actionSaveSong(req, user) {
  var score = req.score;
  var checked = validateSongInput(score, req.musicxml);
  var id = checked.id;
  var json = checked.json;

  var rows = readRows('songs');
  var row = rows.filter(function (s) { return s.id === id; })[0];
  var rev = req.rev || 0;
  if (row) {
    // rev 0 is a first save whose answer was lost: it gets a conflict, never a write, so adding songs is enough
    if (rev !== 0) requirePerm(user, 'edit');
    else if (!hasPerm(user, 'import') && !hasPerm(user, 'edit')) fail('forbidden', needPermsMessage(['import', 'edit']));
    if (isRemoved(row)) fail('conflict', '這首歌正在等待管理員確認刪除');
    if (rev === 0 || rev !== row.rev) fail('conflict', '這首歌已被其他人修改過');
  } else {
    if (rev !== 0) fail('conflict', '這首歌已被刪除');
    requirePerm(user, 'import');
    if (rows.length >= LIMITS.songs) fail('bad', '歌曲數量已達上限');
  }

  var oldScore = null;
  var jsonFile = row ? DriveApp.getFileById(row.jsonFileId) : null;
  var before = null;
  if (row) {
    try {
      before = jsonFile.getBlob().getDataAsString('UTF-8');
      oldScore = JSON.parse(before);
      if (!isObject(oldScore)) oldScore = null;
    } catch (x) {
      oldScore = null;
    }
  }

  var record = buildSongRecord(id, score, {
    lastUsed: row ? row.lastUsed : '',
    updatedAt: new Date().toISOString(),
    rev: row ? row.rev + 1 : 1,
    originals: row ? row.originals : '',
    removedAt: row ? row.removedAt : '',
    removedBy: row ? row.removedBy : ''
  });
  if (row) {
    record.xmlFileId = row.xmlFileId;
    record.jsonFileId = row.jsonFileId;
    jsonFile.setContent(json);
    try {
      DriveApp.getFileById(row.xmlFileId).setContent(req.musicxml);
      writeRecord('songs', row._row, record);
    } catch (x) {
      // said to have failed: then the score is the old one again, as its rev says
      try { if (before !== null) jsonFile.setContent(before); } catch (y) { console.warn('score not put back'); }
      throw x;
    }
    var editDetail = '';
    if (oldScore) {
      try { editDetail = diffScore(oldScore, score); } catch (x) { editDetail = ''; }
    }
    writeLog(user, 'song.edit', id, record.title, editDetail);
  } else {
    addSong(record, req.musicxml, json);
    writeLog(user, 'song.add', id, record.title, SOURCE_LABELS[record.source] || '新增空白譜');
  }
  return toMeta(record);
}

/** Both files and then the row, or nothing: a song is never listed without its files. */
function addSong(record, musicxml, json) {
  var folder = DriveApp.getFolderById(PropertiesService.getScriptProperties().getProperty('SONGS_ID'));
  try {
    // checkId keeps the id to [A-Za-z0-9_-], so it is safe inside a file name
    record.xmlFileId = folder.createFile(record.id + '.musicxml', musicxml, 'application/xml').getId();
    record.jsonFileId = folder.createFile(record.id + '.json', json, 'application/json').getId();
    appendRecord('songs', record);
  } catch (x) {
    trash(record.xmlFileId);
    trash(record.jsonFileId);
    throw x;
  }
}

function originalsOf(row) {
  try {
    var map = JSON.parse(row.originals || '{}');
    return isObject(map) ? map : {};
  } catch (x) { return {}; }
}

function trash(fileId) {
  if (!fileId) return;
  try { DriveApp.getFileById(fileId).setTrashed(true); } catch (x) { console.warn('file already gone'); }
}

function actionDeleteSong(req, user) {
  var row = findSong(req.id);
  if (isRemoved(row)) return null;
  row.removedAt = new Date().toISOString();
  row.removedBy = user.email;
  writeRecord('songs', row._row, row);
  writeLog(user, 'song.remove', row.id, row.title, '');
  return null;
}

function memberNamesByEmail() {
  var map = {};
  readRows('members').forEach(function (m) {
    var e = normaliseEmail(m.email);
    if (e) map[e] = cleanStoredName(m.name);
  });
  return map;
}

function actionListRemoved() {
  var nameByEmail = memberNamesByEmail();
  return readRows('songs')
    .filter(isRemoved)
    .sort(function (a, b) { return a.removedAt < b.removedAt ? 1 : a.removedAt > b.removedAt ? -1 : 0; })
    .map(function (row) { return toRemoved(row, nameByEmail); });
}

function actionRestoreSong(req, user) {
  var row = findSong(req.id);
  if (isRemoved(row)) {
    row.removedAt = '';
    row.removedBy = '';
    writeRecord('songs', row._row, row);
    writeLog(user, 'song.restore', row.id, row.title, '');
  }
  return toMeta(row);
}

function actionPurgeSong(req, user) {
  var row = findSong(req.id);
  if (!isRemoved(row)) fail('bad', '這首歌不在刪除待確認清單裡');
  var originals = originalsOf(row);
  [row.xmlFileId, row.jsonFileId].concat(Object.keys(originals).map(function (p) { return originals[p]; })).forEach(trash);
  tab('songs').deleteRow(row._row);
  writeLog(user, 'song.purge', row.id, row.title, '');
  return null;
}

function actionPutOriginal(req, user) {
  if (req.restoring !== undefined && typeof req.restoring !== 'boolean') fail('bad', '參數格式不正確');
  var restoring = req.restoring === true;
  if (restoring && user.role !== 'admin') fail('forbidden', '你的權限不能做這個動作');
  var row = findSong(req.id);
  if (isRemoved(row) && !restoring) fail('conflict', '這首歌正在等待管理員確認刪除');
  var page = req.page;
  if (typeof page !== 'number' || page % 1 !== 0 || page < 0 || page >= LIMITS.pages) fail('bad', '頁碼不正確');
  if (ORIGINAL_TYPES.indexOf(req.mime) < 0) fail('bad', '不支援的檔案類型');
  if (typeof req.data !== 'string' || !req.data || req.data.length > Math.ceil(LIMITS.original / 3) * 4 ||
      !/^[A-Za-z0-9+/]+={0,2}$/.test(req.data)) fail('bad', '檔案太大或格式錯誤');
  var originals = originalsOf(row);
  if (restoring && originals[page]) return null;
  var folder = DriveApp.getFolderById(PropertiesService.getScriptProperties().getProperty('ORIGINALS_ID'));
  var file = folder.createFile(Utilities.newBlob(Utilities.base64Decode(req.data), req.mime, row.id + '-p' + page));
  var old = originals[page];
  originals[page] = file.getId();
  row.originals = JSON.stringify(originals);
  try { writeRecord('songs', row._row, row); } catch (x) {
    trash(file.getId());
    throw x;
  }
  trash(old);
  return null;
}

function actionGetOriginals(req, user) {
  var row = findSong(req.id);
  if (isRemoved(row) && user.role !== 'admin') fail('bad', '找不到這首歌');
  var originals = originalsOf(row);
  return Object.keys(originals).map(Number).sort(function (a, b) { return a - b; }).map(function (page) {
    var blob = DriveApp.getFileById(originals[page]).getBlob();
    return { page: page, mime: blob.getContentType(), data: Utilities.base64Encode(blob.getBytes()) };
  });
}

/* ---------- weeks ---------- */

function toWeek(row) {
  return { date: row.date, items: JSON.parse(row.items || '[]'), rev: row.rev };
}

function toRemovedWeek(row, nameByEmail) {
  var week = toWeek(row);
  week.removedAt = row.removedAt;
  week.removedBy = row.removedBy;
  week.removedByName = (nameByEmail && nameByEmail[normaliseEmail(row.removedBy)]) || '';
  return week;
}

function checkDate(date) {
  if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date) || isNaN(Date.parse(date))) fail('bad', '日期格式不正確');
  return date;
}

function actionListWeeks() {
  return readRows('weeks').filter(function (w) { return !isRemoved(w); }).map(toWeek);
}

function cleanItem(item, known) {
  if (!isObject(item)) fail('bad', '歌單格式不正確');
  var songId = checkId(item.songId);
  if (known && !known[songId]) fail('bad', '歌單裡有找不到的歌');
  var order = item.order === undefined ? [] : item.order;
  if (!Array.isArray(order) || order.length > LIMITS.order ||
      !order.every(function (t) { return typeof t === 'string' && /^[A-Za-z0-9]{1,8}$/.test(t); })) fail('bad', '歌序格式不正確');
  return { songId: songId, title: cleanText(item.title, LIMITS.title), key: cleanKey(item.key), order: order, tempo: cleanTempo(item.tempo) };
}

function diffWeek(isNew, before, after, titleById) {
  var titleOf = function (item) { return (titleById && titleById[item.songId]) || item.title || item.songId; };
  if (isNew) {
    if (!after.length) return '新增歌單';
    return '新增歌單；' + after.map(function (i) { return '加入「' + titleOf(i) + '」'; }).join('；');
  }
  var keyItems = function (list) {
    var counts = {};
    return list.map(function (item) {
      var n = counts[item.songId] || 0;
      counts[item.songId] = n + 1;
      return { k: item.songId + '#' + n, item: item };
    });
  };
  var bList = keyItems(before);
  var aList = keyItems(after);
  var bMap = {};
  var aMap = {};
  bList.forEach(function (x) { bMap[x.k] = x.item; });
  aList.forEach(function (x) { aMap[x.k] = x.item; });

  var parts = [];
  aList.forEach(function (x) {
    if (!bMap[x.k]) parts.push('加入「' + titleOf(x.item) + '」');
  });
  bList.forEach(function (x) {
    if (!aMap[x.k]) parts.push('移除「' + titleOf(x.item) + '」');
  });

  var commonBefore = bList.filter(function (x) { return !!aMap[x.k]; }).map(function (x) { return x.k; });
  var commonAfter = aList.filter(function (x) { return !!bMap[x.k]; }).map(function (x) { return x.k; });
  if (commonBefore.length > 1 && commonBefore.join(',') !== commonAfter.join(',')) {
    parts.push('調整順序');
  }

  aList.forEach(function (x) {
    var b = bMap[x.k];
    if (!b) return;
    var a = x.item;
    var name = titleOf(a);
    if ((b.key || '') !== (a.key || '')) {
      parts.push('「' + name + '」調 ' + (b.key || '原調') + '→' + (a.key || '原調'));
    }
    var bOrder = Array.isArray(b.order) ? b.order : [];
    var aOrder = Array.isArray(a.order) ? a.order : [];
    if (bOrder.join(' ') !== aOrder.join(' ')) {
      parts.push('「' + name + '」歌序 ' + (bOrder.length ? bOrder.join(' ') : '預設') + ' → ' + (aOrder.length ? aOrder.join(' ') : '預設'));
    }
    if ((b.tempo || null) !== (a.tempo || null)) {
      parts.push('「' + name + '」拍速 ' + (b.tempo || '無') + '→' + (a.tempo || '無'));
    }
  });
  return parts.join('；');
}

function maxWeekRev(all, date) {
  var max = 0;
  all.forEach(function (w) {
    if (w.date === date && typeof w.rev === 'number' && w.rev > max) max = w.rev;
  });
  return max;
}

function actionSaveWeek(req, user) {
  var week = req.week;
  if (!isObject(week) || !Array.isArray(week.items) || week.items.length > LIMITS.items) fail('bad', '歌單格式不正確');
  var date = checkDate(week.date);
  var all = readRows('weeks');
  var row = all.filter(function (w) { return !isRemoved(w) && w.date === date; })[0];
  var rev = week.rev || 0;
  if (row ? rev !== row.rev : rev !== 0) fail('conflict', row ? '這週的歌單已被其他人修改過' : '這週的歌單已被刪除');

  var before = row ? toWeek(row).items : [];
  var known = {};
  var titleById = {};
  readRows('songs').forEach(function (s) {
    titleById[s.id] = s.title;
    if (!isRemoved(s)) known[s.id] = true;
  });
  before.forEach(function (i) { known[i.songId] = true; }); // a song removed or deleted later may stay in its week
  var items = week.items.map(function (i) { return cleanItem(i, known); });
  var nextRev = maxWeekRev(all, date) + 1;
  var record = { date: date, items: JSON.stringify(items), rev: nextRev, removedAt: '', removedBy: '' };
  if (record.items.length > 45000) fail('bad', '歌單太大');
  if (row) writeRecord('weeks', row._row, record);
  else appendRecord('weeks', record);
  refreshLastUsed(before.concat(items));
  var weekDetail = diffWeek(!row, before, items, titleById);
  if (weekDetail) writeLog(user, 'week.save', date, date, weekDetail);
  return { date: date, items: items, rev: record.rev };
}

function actionDeleteWeek(req, user) {
  var date = checkDate(req.date);
  var all = readRows('weeks');
  var row = all.filter(function (w) { return !isRemoved(w) && w.date === date; })[0];
  if (!row) return null;
  var taken = {};
  all.forEach(function (w) { if (w.date === date && w.removedAt) taken[w.removedAt] = true; });
  var ms = Date.now();
  var removedAt = new Date(ms).toISOString();
  while (taken[removedAt]) {
    ms += 1;
    removedAt = new Date(ms).toISOString();
  }
  row.removedAt = removedAt;
  row.removedBy = user.email;
  writeRecord('weeks', row._row, row);
  var items = toWeek(row).items;
  refreshLastUsed(items);
  writeLog(user, 'week.remove', date, date, '共 ' + items.length + ' 首');
  return null;
}

function actionListRemovedWeeks() {
  var nameByEmail = memberNamesByEmail();
  return readRows('weeks')
    .filter(isRemoved)
    .sort(function (a, b) { return a.removedAt < b.removedAt ? 1 : a.removedAt > b.removedAt ? -1 : 0; })
    .map(function (row) { return toRemovedWeek(row, nameByEmail); });
}

function actionRestoreWeek(req, user) {
  var date = checkDate(req.date);
  var removedAt = checkIso(req.removedAt);
  var all = readRows('weeks');
  var row = all.filter(function (w) { return isRemoved(w) && w.date === date && w.removedAt === removedAt; })[0];
  if (!row) fail('bad', '這份歌單不在刪除待確認清單裡');
  if (all.some(function (w) { return !isRemoved(w) && w.date === date; })) {
    fail('conflict', '這一天已經有新的歌單');
  }
  row.rev = maxWeekRev(all, date) + 1;
  row.removedAt = '';
  row.removedBy = '';
  writeRecord('weeks', row._row, row);
  var week = toWeek(row);
  refreshLastUsed(week.items);
  writeLog(user, 'week.restore', date, date, '共 ' + week.items.length + ' 首');
  return week;
}

function actionPurgeWeek(req, user) {
  var date = checkDate(req.date);
  var removedAt = checkIso(req.removedAt);
  var row = readRows('weeks').filter(function (w) { return isRemoved(w) && w.date === date && w.removedAt === removedAt; })[0];
  if (!row) fail('bad', '這份歌單不在刪除待確認清單裡');
  var items = toWeek(row).items;
  tab('weeks').deleteRow(row._row);
  writeLog(user, 'week.purge', date, date, '共 ' + items.length + ' 首');
  return null;
}

/** lastUsed of a song is the latest live week that lists it. Written in one call, however many songs change. */
function refreshLastUsed(items) {
  var touched = Object.create(null);
  items.forEach(function (i) { touched[i.songId] = true; });
  var latest = Object.create(null);
  readRows('weeks').forEach(function (w) {
    if (isRemoved(w)) return;
    toWeek(w).items.forEach(function (i) {
      if (!latest[i.songId] || w.date > latest[i.songId]) latest[i.songId] = w.date;
    });
  });
  var changed = readRows('songs').filter(function (s) { return touched[s.id] && (latest[s.id] || '') !== s.lastUsed; });
  if (!changed.length) return;
  // the stretch of the column from the first to the last of them; what lies between is written back as it is
  var first = changed[0]._row;
  var range = tab('songs').getRange(first, TABS.songs.indexOf('lastUsed') + 1, changed[changed.length - 1]._row - first + 1, 1);
  var values = range.getValues().map(function (r) { return [typeof r[0] === 'string' ? cell(r[0]) : r[0]]; });
  changed.forEach(function (s) { values[s._row - first] = [cell(latest[s.id] || '')]; });
  range.setValues(values);
}

/* ---------- score diff ---------- */

var SCORE_DURATIONS = { w: 4, h: 2, q: 1, e: 0.5, s: 0.25, t: 0.125 };
var SCORE_DOTS = [1, 1.5, 1.75];
var PITCH_KEYS = { Cb: -7, Gb: -6, Db: -5, Ab: -4, Eb: -3, Bb: -2, F: -1, C: 0, G: 1, D: 2, A: 3, E: 4, B: 5, 'F#': 6, 'C#': 7 };
var PITCH_STEPS = 'CDEFGAB';
var PITCH_SEMI = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
var PITCH_ALTERS = { '#': 1, '♯': 1, b: -1, '♭': -1 };
var SIMPLE_KEY = { Cb: 'B', 'C#': 'Db' };
var CHORD_ROOT_RE = /(^|[(\[/\s-])([A-G])([#♯b♭]?)/g;
var CHORD_MINOR_RE = /^(?:m(?!aj)|-(?![A-G]))/;

function scoreTidy(v) {
  return Math.round(v * 1e6) / 1e6;
}

function scoreSame(a, b) {
  return Math.abs(a - b) < 1e-4;
}

function scoreNoteBeats(n) {
  var base = SCORE_DURATIONS[n && n.d] || 0;
  var mult = SCORE_DOTS[(n && n.dots) || 0] || 1;
  return base * mult * (n && n.tuplet === 3 ? 2 / 3 : 1);
}

function scoreMeasureBeats(m) {
  var notes = m && Array.isArray(m.notes) ? m.notes : [];
  var sum = 0;
  for (var i = 0; i < notes.length; i++) sum += scoreNoteBeats(notes[i]);
  return scoreTidy(sum);
}

function scoreBeatsOfTime(time) {
  if (typeof time !== 'string' || !/^\d{1,2}\/\d{1,2}$/.test(time)) return 4;
  var parts = time.split('/');
  var num = Number(parts[0]);
  var den = Number(parts[1]);
  return den > 0 ? num * 4 / den : 4;
}

function scoreInForce(score, i, field) {
  var ms = score && Array.isArray(score.measures) ? score.measures : [];
  for (var k = Math.min(i, ms.length - 1); k >= 0; k--) {
    if (ms[k] && ms[k][field]) return ms[k][field];
  }
  return score ? score[field] : '';
}

function scoreExpectedBeats(score, i) {
  return scoreBeatsOfTime(scoreInForce(score, i, 'time'));
}

/** Port of barNumbers from src/core/score.js: pickup is 0, both halves of a split bar share one number. */
function barNumbers(score) {
  var ms = score && Array.isArray(score.measures) ? score.measures : [];
  var have = ms.map(scoreMeasureBeats);
  var isShort = function (i) { return have[i] > 0 && have[i] < scoreExpectedBeats(score, i) - 1e-4; };
  var number = 0;
  var half = false;
  return ms.map(function (m, i) {
    if (i === 0) {
      number = ms.length > 1 && isShort(0) ? 0 : 1;
      return number;
    }
    half = !half && number > 0 && isShort(i - 1) && isShort(i) &&
      scoreSame(have[i - 1] + have[i], scoreExpectedBeats(score, i)) &&
      !!(m.newSystem || ms[i - 1].end || m.start);
    return half ? number : ++number;
  });
}

function pitchMidi(p) {
  return 12 * (p.oct + 1) + PITCH_SEMI[p.step] + (p.alter || 0);
}

function pitchKeyOfFifths(f) {
  while (f > 7) f -= 12;
  while (f < -7) f += 12;
  var names = Object.keys(PITCH_KEYS);
  for (var i = 0; i < names.length; i++) {
    if (PITCH_KEYS[names[i]] === f) return names[i];
  }
  return 'C';
}

function pitchInterval(fromKey, toKey) {
  var at = function (k) {
    return { i: PITCH_STEPS.indexOf(k.charAt(0)), v: PITCH_SEMI[k.charAt(0)] + (PITCH_ALTERS[k.charAt(1)] || 0) };
  };
  var a = at(fromKey);
  var b = at(toKey);
  return { steps: (b.i - a.i + 7) % 7, semis: b.v - a.v + (b.i < a.i ? 12 : 0) };
}

function pitchMove(step, alter, oct, by) {
  var n = PITCH_STEPS.indexOf(step) + by.steps;
  var next = PITCH_STEPS.charAt(n % 7);
  var nextOct = oct + Math.floor(n / 7);
  return {
    step: next,
    oct: nextOct,
    alter: pitchMidi({ step: step, alter: alter, oct: oct }) + by.semis - pitchMidi({ step: next, alter: 0, oct: nextOct })
  };
}

function transposePitchLite(p, fromKey, toKey, octaveShift) {
  if (!p) return p;
  var q = pitchMove(p.step, p.alter || 0, p.oct, pitchInterval(fromKey, toKey));
  return { step: q.step, alter: q.alter, oct: q.oct + (octaveShift || 0) };
}

function pitchRespell(step, alter, dir) {
  var next = PITCH_STEPS.charAt((PITCH_STEPS.indexOf(step) + dir + 7) % 7);
  var gap = ((PITCH_SEMI[next] - PITCH_SEMI[step]) * dir + 12) % 12;
  return { step: next, alter: alter - dir * gap };
}

function transposeChordLite(text, fromKey, toKey) {
  if (typeof text !== 'string' || !text) return text;
  var by = pitchInterval(fromKey, toKey);
  var pretty = /[♯♭]/.test(text);
  var rootShift = 0;
  var rootEnd = -1;
  return text.replace(CHORD_ROOT_RE, function (match, before, step, acc, offset) {
    var moved = pitchMove(step, PITCH_ALTERS[acc] || 0, 4, by);
    var s = moved.step;
    var alter = moved.alter;
    while (Math.abs(alter) > 1) {
      var sp = pitchRespell(s, alter, alter > 0 ? 1 : -1);
      s = sp.step;
      alter = sp.alter;
    }
    if (before === '/') {
      if (rootShift && !/\s/.test(text.slice(rootEnd, offset)) && alter === rootShift) {
        var sp2 = pitchRespell(s, alter, rootShift);
        s = sp2.step;
        alter = sp2.alter;
      }
      rootShift = 0;
    } else {
      var rest = text.slice(offset + match.length);
      if ((s === 'F' && alter === -1) || (s === 'C' && alter === -1 && CHORD_MINOR_RE.test(rest))) {
        var sp3 = pitchRespell(s, alter, -1);
        s = sp3.step;
        alter = sp3.alter;
        rootShift = -1;
      } else if ((s === 'E' && alter === 1) || (s === 'B' && alter === 1)) {
        var sp4 = pitchRespell(s, alter, 1);
        s = sp4.step;
        alter = sp4.alter;
        rootShift = 1;
      } else {
        rootShift = 0;
      }
      rootEnd = offset + match.length;
    }
    var sign = alter > 0 ? (pretty ? '♯' : '#') : alter < 0 ? (pretty ? '♭' : 'b') : '';
    var signs = '';
    for (var i = 0; i < Math.abs(alter); i++) signs += sign;
    return before + s + signs;
  });
}

function mapPitchesLite(note, fn) {
  if (!note || !note.p) return note;
  var out = {};
  for (var k in note) if (Object.prototype.hasOwnProperty.call(note, k)) out[k] = note[k];
  if (Array.isArray(note.lower) && note.lower.length) {
    var all = [note.p].concat(note.lower).map(fn);
    var seen = {};
    var uniq = all.filter(function (p) {
      var m = pitchMidi(p);
      if (seen[m]) return false;
      seen[m] = true;
      return true;
    }).sort(function (a, b) { return pitchMidi(b) - pitchMidi(a); });
    out.p = uniq[0] || null;
    if (uniq.length > 1) out.lower = uniq.slice(1);
    else delete out.lower;
    return out;
  }
  out.p = fn(note.p);
  return out;
}

function scoreOctaveShift(score, toKey) {
  var semis = pitchInterval(score.key, toKey).semis;
  var shift = semis > 6 ? -1 : 0;
  if (Math.abs(semis) === 6 && (PITCH_KEYS[toKey] > PITCH_KEYS[score.key]) === (semis > 0)) {
    shift = semis > 0 ? -1 : 1;
  }
  var pitches = [];
  (score.measures || []).forEach(function (m) {
    (m.notes || []).forEach(function (n) {
      if (n && n.p) pitches.push(pitchMidi(n.p));
    });
  });
  if (!pitches.length) return shift;
  var sum = 0;
  for (var i = 0; i < pitches.length; i++) sum += pitches[i];
  var mean = sum / pitches.length;
  var inRange = function (v) { return v >= 63 && v <= 74; };
  var near = mean + semis + 12 * shift;
  var otherShift = near > mean ? shift - 1 : shift + 1;
  return inRange(mean) && !inRange(near) && inRange(mean + semis + 12 * otherShift) ? otherShift : shift;
}

function transposeScoreLite(score, toKey, forcedShift) {
  var from = score.key;
  var turn = PITCH_KEYS[toKey] - PITCH_KEYS[from];
  var shift = forcedShift === undefined ? scoreOctaveShift(score, toKey) : forcedShift;
  var delta = pitchInterval(from, toKey).semis + 12 * shift;
  var oldKey = from;
  var newKey = toKey;
  var measures = (score.measures || []).map(function (m) {
    var key = m.key || null;
    if (m.key && Object.prototype.hasOwnProperty.call(PITCH_KEYS, m.key)) {
      var raw = pitchKeyOfFifths(PITCH_KEYS[m.key] + turn);
      key = SIMPLE_KEY[raw] || raw;
      oldKey = m.key;
      newKey = key;
    }
    var localShift = (delta - pitchInterval(oldKey, newKey).semis) / 12;
    var copy = {};
    for (var k in m) if (Object.prototype.hasOwnProperty.call(m, k)) copy[k] = m[k];
    copy.key = key;
    copy.notes = (m.notes || []).map(function (n) {
      return mapPitchesLite(n, function (p) { return transposePitchLite(p, oldKey, newKey, localShift); });
    });
    copy.chords = (m.chords || []).map(function (c) {
      return { at: c.at, text: transposeChordLite(c.text, oldKey, newKey) };
    });
    return copy;
  });
  var out = {};
  for (var k2 in score) if (Object.prototype.hasOwnProperty.call(score, k2)) out[k2] = score[k2];
  out.key = toKey;
  out.measures = measures;
  return out;
}

function noteMusicKey(n) {
  return JSON.stringify({
    p: n && n.p ? { step: n.p.step, alter: n.p.alter || 0, oct: n.p.oct } : null,
    lower: n && Array.isArray(n.lower) && n.lower.length
      ? n.lower.map(function (q) { return { step: q.step, alter: q.alter || 0, oct: q.oct }; })
      : null,
    d: (n && n.d) || 'q',
    dots: (n && n.dots) || 0,
    tuplet: (n && n.tuplet) || null,
    tie: !!(n && n.tie),
    slurStart: !!(n && n.slurStart),
    slurEnd: !!(n && n.slurEnd),
    slash: !!(n && n.slash)
  });
}

function measureNotesKey(m) {
  return JSON.stringify((m && Array.isArray(m.notes) ? m.notes : []).map(noteMusicKey));
}

function measureChordsKey(m) {
  var list = m && Array.isArray(m.chords) ? m.chords : [];
  return JSON.stringify(list.map(function (c) {
    return { at: scoreTidy(Number(c && c.at) || 0), text: String((c && c.text) || '') };
  }));
}

function trimLyrics(n) {
  var arr = n && Array.isArray(n.lyrics) ? n.lyrics.map(function (s) { return String(s || ''); }) : [];
  while (arr.length && !arr[arr.length - 1]) arr.pop();
  return arr;
}

function measureLyricsChanged(oldM, newM) {
  var oldNotes = oldM && Array.isArray(oldM.notes) ? oldM.notes : [];
  var newNotes = newM && Array.isArray(newM.notes) ? newM.notes : [];
  var oldL = oldNotes.map(trimLyrics);
  var newL = newNotes.map(trimLyrics);
  var hasOld = oldL.some(function (a) { return a.length > 0; });
  var hasNew = newL.some(function (a) { return a.length > 0; });
  if (!hasOld && !hasNew) return false;
  if (oldNotes.length === newNotes.length) {
    return JSON.stringify(oldL) !== JSON.stringify(newL);
  }
  var allHaveId = oldNotes.every(function (n) { return n && n.id; }) && newNotes.every(function (n) { return n && n.id; });
  if (!allHaveId) return JSON.stringify(oldL) !== JSON.stringify(newL);
  var oldById = {};
  var newById = {};
  for (var i = 0; i < oldNotes.length; i++) oldById[oldNotes[i].id] = oldL[i];
  for (var j = 0; j < newNotes.length; j++) newById[newNotes[j].id] = newL[j];
  for (var i2 = 0; i2 < oldNotes.length; i2++) {
    var oid = oldNotes[i2].id;
    if (!Object.prototype.hasOwnProperty.call(newById, oid)) {
      if (oldL[i2].length > 0) return true;
    } else if (JSON.stringify(oldL[i2]) !== JSON.stringify(newById[oid])) {
      return true;
    }
  }
  for (var j2 = 0; j2 < newNotes.length; j2++) {
    var nid = newNotes[j2].id;
    if (!Object.prototype.hasOwnProperty.call(oldById, nid) && newL[j2].length > 0) return true;
  }
  return false;
}

function measureOtherKey(m) {
  return JSON.stringify({
    start: (m && m.start) || null,
    end: (m && m.end) || null,
    ending: (m && m.ending) || null,
    key: (m && m.key) || null,
    time: (m && m.time) || null,
    marks: m && Array.isArray(m.marks) ? m.marks : [],
    newSystem: !!(m && m.newSystem)
  });
}

function measureInternalKey(m) {
  return JSON.stringify({
    src: (m && m.src) || null,
    warnings: m && Array.isArray(m.warnings) ? m.warnings : []
  });
}

function formatBarKind(label, nums) {
  var uniq = [];
  var seen = {};
  for (var i = 0; i < nums.length; i++) {
    var k = String(nums[i]);
    if (!seen[k]) {
      seen[k] = true;
      uniq.push(nums[i]);
    }
  }
  if (!uniq.length) return '';
  if (uniq.length > 8) return label + '：共 ' + uniq.length + ' 小節';
  if (uniq.length === 1) return label + '：' + (uniq[0] === 0 ? '弱起小節' : '第 ' + uniq[0] + ' 小節');
  if (uniq[0] === 0) return label + '：弱起、第 ' + uniq.slice(1).join('、') + ' 小節';
  return label + '：第 ' + uniq.join('、') + ' 小節';
}

function diffScore(oldScore, newScore) {
  var parts = [];
  var oldTitle = String(oldScore.title || '');
  var newTitle = String(newScore.title || '');
  if (oldTitle !== newTitle) parts.push('歌名「' + oldTitle + '」→「' + newTitle + '」');

  var oldKey = String(oldScore.key || '');
  var newKey = String(newScore.key || '');
  var keyChanged = oldKey !== newKey;
  if (keyChanged) parts.push('調性 ' + (oldKey || '無') + '→' + (newKey || '無'));

  var oldOrigKey = String(oldScore.originalKey || oldScore.key || '');
  var newOrigKey = String(newScore.originalKey || newScore.key || '');
  if (!keyChanged && oldOrigKey !== newOrigKey) {
    parts.push('原調 ' + (oldOrigKey || '無') + '→' + (newOrigKey || '無'));
  }

  var oldTempo = oldScore.tempo || null;
  var newTempo = newScore.tempo || null;
  if (oldTempo !== newTempo) parts.push('拍速 ' + (oldTempo || '無') + '→' + (newTempo || '無'));

  var oldTime = String(oldScore.time || '');
  var newTime = String(newScore.time || '');
  if (oldTime !== newTime) parts.push('拍號 ' + (oldTime || '無') + '→' + (newTime || '無'));

  if (String(oldScore.titleEn || '') !== String(newScore.titleEn || '')) parts.push('英文歌名');
  if (String(oldScore.subtitle || '') !== String(newScore.subtitle || '')) parts.push('副標題');
  var creditNamed = false;
  if (String(oldScore.lyricist || '') !== String(newScore.lyricist || '')) { parts.push('作詞'); creditNamed = true; }
  if (String(oldScore.composer || '') !== String(newScore.composer || '')) { parts.push('作曲'); creditNamed = true; }
  if (String(oldScore.translator || '') !== String(newScore.translator || '')) { parts.push('譯詞'); creditNamed = true; }
  if (String(oldScore.copyright || '') !== String(newScore.copyright || '')) parts.push('版權');
  if (!creditNamed && String(oldScore.credits || '') !== String(newScore.credits || '')) parts.push('詞曲');

  var oldOrder = Array.isArray(oldScore.order) ? oldScore.order : [];
  var newOrder = Array.isArray(newScore.order) ? newScore.order : [];
  if (oldOrder.join(' ') !== newOrder.join(' ')) {
    parts.push('歌序 ' + (oldOrder.length ? oldOrder.join(' ') : '預設') + ' → ' + (newOrder.length ? newOrder.join(' ') : '預設'));
  }

  var newMs = Array.isArray(newScore.measures) ? newScore.measures : [];
  var baseScore = oldScore;
  var skipNotesChords = false;
  if (keyChanged) {
    if (Object.prototype.hasOwnProperty.call(PITCH_KEYS, oldKey) && Object.prototype.hasOwnProperty.call(PITCH_KEYS, newKey)) {
      var defShift = scoreOctaveShift(oldScore, newKey);
      var candidates = [
        transposeScoreLite(oldScore, newKey, defShift),
        oldScore,
        transposeScoreLite(oldScore, newKey, defShift + 1),
        transposeScoreLite(oldScore, newKey, defShift - 1)
      ];
      var matchCount = function (cand) {
        var cMs = Array.isArray(cand.measures) ? cand.measures : [];
        var byId = {};
        cMs.forEach(function (m, idx) { byId[(m && m.id) ? String(m.id) : '#' + idx] = m; });
        var n = 0;
        newMs.forEach(function (m, idx) {
          var om = byId[(m && m.id) ? String(m.id) : '#' + idx];
          if (!om) return;
          if (measureNotesKey(om) === measureNotesKey(m)) n += 2;
          if (measureChordsKey(om) === measureChordsKey(m)) n += 1;
        });
        return n;
      };
      var best = candidates[0];
      var bestScore = matchCount(best);
      for (var ci = 1; ci < candidates.length; ci++) {
        var sc = matchCount(candidates[ci]);
        if (sc > bestScore) {
          bestScore = sc;
          best = candidates[ci];
        }
      }
      baseScore = best;
    } else {
      skipNotesChords = true;
    }
  }

  var oldMs = Array.isArray(baseScore.measures) ? baseScore.measures : [];
  var oldById = {};
  var newById = {};
  oldMs.forEach(function (m, idx) { oldById[(m && m.id) ? String(m.id) : '#' + idx] = m; });
  newMs.forEach(function (m, idx) { newById[(m && m.id) ? String(m.id) : '#' + idx] = m; });

  var added = 0;
  var deleted = 0;
  oldMs.forEach(function (m, idx) {
    if (!Object.prototype.hasOwnProperty.call(newById, (m && m.id) ? String(m.id) : '#' + idx)) deleted++;
  });

  var nums = barNumbers(newScore);
  var changedNotes = [];
  var changedChords = [];
  var changedLyrics = [];
  var changedSection = [];
  var changedOther = [];
  var internalChanged = false;

  newMs.forEach(function (m, i) {
    var k = (m && m.id) ? String(m.id) : '#' + i;
    if (!Object.prototype.hasOwnProperty.call(oldById, k)) {
      added++;
      return;
    }
    var om = oldById[k];
    if (!skipNotesChords) {
      if (measureNotesKey(om) !== measureNotesKey(m)) changedNotes.push(nums[i]);
      if (measureChordsKey(om) !== measureChordsKey(m)) changedChords.push(nums[i]);
    }
    if (measureLyricsChanged(om, m)) changedLyrics.push(nums[i]);
    if (((om && om.section) || null) !== ((m && m.section) || null)) changedSection.push(nums[i]);
    if (measureOtherKey(om) !== measureOtherKey(m)) changedOther.push(nums[i]);
    if (!internalChanged && measureInternalKey(om) !== measureInternalKey(m)) internalChanged = true;
  });

  if (added) parts.push('新增 ' + added + ' 小節');
  if (deleted) parts.push('刪除 ' + deleted + ' 小節');
  var kindEntries = [
    ['音符', changedNotes],
    ['和弦', changedChords],
    ['歌詞', changedLyrics],
    ['段落', changedSection],
    ['其他', changedOther]
  ];
  kindEntries.forEach(function (pair) {
    var text = formatBarKind(pair[0], pair[1]);
    if (text) parts.push(text);
  });

  if (!parts.length) {
    var oldCommon = oldMs.map(function (m, idx) { return (m && m.id) ? String(m.id) : '#' + idx; })
      .filter(function (k) { return Object.prototype.hasOwnProperty.call(newById, k); });
    var newCommon = newMs.map(function (m, idx) { return (m && m.id) ? String(m.id) : '#' + idx; })
      .filter(function (k) { return Object.prototype.hasOwnProperty.call(oldById, k); });
    if (oldCommon.join(',') !== newCommon.join(',')) return '調整小節順序';
    if (internalChanged ||
        JSON.stringify(oldScore.review || null) !== JSON.stringify(newScore.review || null) ||
        JSON.stringify(oldScore.okBeats || null) !== JSON.stringify(newScore.okBeats || null)) {
      return '校對標記';
    }
  }
  return parts.join('；');
}

/* ---------- log ---------- */

function writeLog(user, action, target, title, detail) {
  try {
    var sheet = ensureLogSheet();
    var record = {
      at: new Date().toISOString(),
      email: user.email,
      name: cleanText(user.name, 100),
      action: action,
      target: cleanText(target, 254),
      title: cleanText(title, LIMITS.title),
      detail: cleanText(detail, LIMITS.logDetail)
    };
    sheet.appendRow(toValues('log', record));
  } catch (err) {
    console.error('log write failed: ' + action);
  }
}

function writeLogBatch(user, action, items) {
  if (!items.length) return;
  try {
    ensureLogSheet();
    var at = new Date().toISOString();
    var actorName = cleanText(user.name, 100);
    appendRecords('log', items.map(function (item) {
      return {
        at: at,
        email: user.email,
        name: actorName,
        action: action,
        target: cleanText(item.target, 254),
        title: cleanText(item.title, LIMITS.title),
        detail: cleanText(item.detail, LIMITS.logDetail)
      };
    }));
  } catch (err) {
    console.error('log write failed: ' + action);
  }
}

function actionListLog(req) {
  var limit = LIMITS.logPage;
  if (req.limit !== undefined && req.limit !== null) {
    if (typeof req.limit !== 'number' || req.limit % 1 !== 0 || req.limit < 1) fail('bad', '筆數格式不正確');
    limit = Math.min(req.limit, LIMITS.logPage);
  }
  var beforeRow = null;
  if (req.before !== undefined && req.before !== null && req.before !== '') {
    if (typeof req.before !== 'string' || !/^\d+$/.test(req.before)) fail('bad', '分頁參數不正確');
    beforeRow = parseInt(req.before, 10);
    if (beforeRow < 1) fail('bad', '分頁參數不正確');
  }
  var sheet = tab('log');
  if (!sheet) return { entries: [], next: null };
  var lastRow = sheet.getLastRow();
  if (lastRow <= 1) return { entries: [], next: null };
  var endRow = beforeRow !== null ? Math.min(lastRow, beforeRow - 1) : lastRow;
  if (endRow < 2) return { entries: [], next: null };
  var startRow = Math.max(2, endRow - limit + 1);
  var count = endRow - startRow + 1;
  var values = sheet.getRange(startRow, 1, count, TABS.log.length).getValues();
  var entries = [];
  for (var i = values.length - 1; i >= 0; i--) {
    var row = values[i];
    var at = row[0] === undefined ? '' : String(row[0]);
    if (!at) continue;
    entries.push({
      at: at,
      email: row[1] === undefined ? '' : String(row[1]),
      name: row[2] === undefined ? '' : String(row[2]),
      action: row[3] === undefined ? '' : String(row[3]),
      target: row[4] === undefined ? '' : String(row[4]),
      title: row[5] === undefined ? '' : String(row[5]),
      detail: row[6] === undefined ? '' : String(row[6])
    });
  }
  return { entries: entries, next: startRow > 2 ? String(startRow) : null };
}

function formatExportTitles(titles) {
  if (!titles.length) return '';
  if (titles.length <= 5) {
    var joined = titles.join('、');
    if (joined.length <= 120) return joined;
  }
  var shown = [];
  var len = 0;
  for (var i = 0; i < titles.length && shown.length < 3; i++) {
    if (shown.length > 0 && len + titles[i].length > 80) break;
    shown.push(titles[i]);
    len += titles[i].length + 1;
  }
  if (!shown.length) shown.push(titles[0].slice(0, 60));
  return shown.join('、') + ' 等 ' + titles.length + ' 首';
}

function actionLogExport(req, user) {
  var format = req.format;
  if (typeof format !== 'string' || !Object.prototype.hasOwnProperty.call(EXPORT_LABELS, format)) {
    fail('bad', '匯出格式不正確');
  }
  if (!Array.isArray(req.songs) || req.songs.length > LIMITS.exportSongs) {
    fail('bad', '歌曲清單不正確');
  }
  var week = '';
  if (req.week !== undefined && req.week !== null && req.week !== '') {
    week = checkDate(req.week);
  }
  var songById = {};
  readRows('songs').forEach(function (s) {
    if (!isRemoved(s) || user.role === 'admin') songById[s.id] = s;
  });
  var found = [];
  for (var i = 0; i < req.songs.length; i++) {
    var id = req.songs[i];
    if (typeof id !== 'string') fail('bad', '歌曲編號格式不正確');
    if (Object.prototype.hasOwnProperty.call(songById, id)) found.push(songById[id]);
  }
  if (!found.length) return null;
  var titles = found.map(function (s) { return s.title || s.id; });
  var listText = formatExportTitles(titles);
  if (found.length === 1) {
    writeLog(user, 'export', found[0].id, titles[0], EXPORT_LABELS[format] + (week ? '，' + weekText(week) : ''));
  } else {
    writeLog(user, 'export', week, week || listText, EXPORT_LABELS[format] + '：' + listText);
  }
  return null;
}

/** '1 月 3 日的歌單', with the year when it is not this one. */
function weekText(date) {
  var parts = date.split('-').map(Number);
  return (parts[0] === new Date().getFullYear() ? '' : parts[0] + ' 年 ') + parts[1] + ' 月 ' + parts[2] + ' 日的歌單';
}

function checkCount(v) {
  if (typeof v !== 'number' || v % 1 !== 0 || v < 0 || v > 1e7) fail('bad', '數量格式不正確');
  return v;
}

function actionLogBackup(req, user) {
  if (req.kind !== 'backup' && req.kind !== 'restore') fail('bad', '備份類型不正確');
  if (!isObject(req.counts)) fail('bad', '統計資料格式不正確');
  var songs = checkCount(req.counts.songs);
  var weeks = checkCount(req.counts.weeks);
  var members = checkCount(req.counts.members);
  var action = req.kind === 'backup' ? 'backup.make' : 'backup.restore';
  var title = req.kind === 'backup' ? '備份' : '還原';
  var detail = songs + ' 首歌、' + weeks + ' 份歌單、' + members + ' 位成員';
  writeLog(user, action, '', title, detail);
  return null;
}

/* ---------- moving (backup and restore) ---------- */

function readStorage() {
  try {
    var used = DriveApp.getStorageUsed();
    if (typeof used !== 'number' || isNaN(used) || used < 0) return null;
    var limit = null;
    try {
      var lim = DriveApp.getStorageLimit();
      if (typeof lim === 'number' && !isNaN(lim) && lim > 0) limit = lim;
    } catch (x) {
      limit = null;
    }
    return { used: used, limit: limit };
  } catch (x) {
    return null;
  }
}

function cleanRemovalMarks(obj) {
  var removedAt = '';
  if (obj.removedAt !== undefined && obj.removedAt !== null && obj.removedAt !== '') {
    removedAt = checkIso(obj.removedAt);
  }
  var removedBy = '';
  if (obj.removedBy !== undefined && obj.removedBy !== null && obj.removedBy !== '') {
    removedBy = normaliseEmail(obj.removedBy);
    if (!removedBy) fail('bad', 'Email 格式不正確');
  }
  if (removedBy && !removedAt) fail('bad', '刪除資訊不正確');
  return { removedAt: removedAt, removedBy: removedBy };
}

function actionExportData() {
  var songs = readRows('songs').map(function (row) {
    var meta = toMeta(row);
    meta.removedAt = row.removedAt || '';
    meta.removedBy = row.removedBy || '';
    var orig = originalsOf(row);
    meta.pages = Object.keys(orig).map(Number).filter(function (n) { return !isNaN(n); }).sort(function (a, b) { return a - b; });
    return meta;
  });
  var weeks = readRows('weeks').map(function (row) {
    var week = toWeek(row);
    week.removedAt = row.removedAt || '';
    week.removedBy = row.removedBy || '';
    return week;
  });
  var members = [];
  readRows('members').forEach(function (m) {
    var email = normaliseEmail(m.email);
    var role = normaliseRole(m.role);
    if (!email || ROLES.indexOf(role) < 0) return;
    members.push({
      email: email,
      role: role,
      perms: parsePerms(m.perms),
      name: cleanStoredName(m.name)
    });
  });
  return {
    at: new Date().toISOString(),
    songs: songs,
    weeks: weeks,
    members: members,
    storage: readStorage()
  };
}

function actionImportSong(req) {
  var checked = validateSongInput(req.score, req.musicxml);
  if (!isObject(req.meta)) fail('bad', '歌曲資訊格式不正確');
  var rev = checkRev(req.meta.rev);
  var updatedAt = checkIso(req.meta.updatedAt);
  var marks = cleanRemovalMarks(req.meta);

  var rows = readRows('songs');
  if (rows.some(function (s) { return s.id === checked.id; })) return { added: false };
  if (rows.length >= LIMITS.songs) fail('bad', '歌曲數量已達上限');

  addSong(buildSongRecord(checked.id, req.score, {
    lastUsed: '',
    updatedAt: updatedAt,
    rev: rev,
    originals: '',
    removedAt: marks.removedAt,
    removedBy: marks.removedBy
  }), req.musicxml, checked.json);
  return { added: true };
}

function actionImportWeeks(req) {
  if (!Array.isArray(req.weeks) || req.weeks.length > LIMITS.importBatch) fail('bad', '歌單清單格式不正確');
  var cleaned = req.weeks.map(function (week) {
    if (!isObject(week) || !Array.isArray(week.items) || week.items.length > LIMITS.items) fail('bad', '歌單格式不正確');
    var date = checkDate(week.date);
    var rev = week.rev === undefined ? 1 : checkRev(week.rev);
    var marks = cleanRemovalMarks(week);
    var items = week.items.map(function (i) { return cleanItem(i, null); });
    var itemsJson = JSON.stringify(items);
    if (itemsJson.length > 45000) fail('bad', '歌單太大');
    return { date: date, items: items, itemsJson: itemsJson, rev: rev, removedAt: marks.removedAt, removedBy: marks.removedBy };
  });
  var existingLive = {};
  var existingRemoved = {};
  readRows('weeks').forEach(function (w) {
    if (isRemoved(w)) existingRemoved[w.date + '\t' + w.removedAt] = true;
    else existingLive[w.date] = true;
  });
  var toAdd = [];
  var skipped = 0;
  var listed = []; // in skipped weeks too: a song may have come after its week, or the last try stopped before this
  cleaned.forEach(function (w) {
    if (!w.removedAt) listed = listed.concat(w.items);
    if (w.removedAt) {
      var rk = w.date + '\t' + w.removedAt;
      if (existingRemoved[rk]) {
        skipped++;
        return;
      }
      existingRemoved[rk] = true;
    } else {
      if (existingLive[w.date]) {
        skipped++;
        return;
      }
      existingLive[w.date] = true;
    }
    toAdd.push({
      date: w.date,
      items: w.itemsJson,
      rev: w.rev,
      removedAt: w.removedAt,
      removedBy: w.removedBy
    });
  });
  appendRecords('weeks', toAdd);
  if (listed.length) refreshLastUsed(listed);
  return { added: toAdd.length, skipped: skipped };
}

function actionImportMembers(req, user) {
  if (!Array.isArray(req.members) || req.members.length > LIMITS.importBatch) fail('bad', '成員清單格式不正確');
  var cleaned = req.members.map(function (m) {
    if (!isObject(m)) fail('bad', '成員格式不正確');
    var email = normaliseEmail(m.email);
    if (!email) fail('bad', 'Email 格式不正確');
    if (ROLES.indexOf(m.role) < 0) fail('bad', '角色不正確');
    var perms = m.perms === undefined ? '' : formatPerms(cleanPerms(m.perms));
    var name = cleanMemberName(m.name, false);
    return { email: email, role: m.role, perms: perms, name: name };
  });
  var rows = readRows('members');
  var existing = {};
  rows.forEach(function (r) { existing[normaliseEmail(r.email)] = true; });
  var toAdd = [];
  var skipped = 0;
  cleaned.forEach(function (m) {
    if (existing[m.email]) {
      skipped++;
      return;
    }
    existing[m.email] = true;
    toAdd.push(m);
  });
  if (rows.length + toAdd.length > LIMITS.members) fail('bad', '成員數量已達上限');
  appendRecords('members', toAdd);
  if (toAdd.length) {
    writeLogBatch(user, 'member.add', toAdd.map(function (m) {
      return { target: m.email, title: m.name || m.email, detail: '匯入成員：' + m.email };
    }));
  }
  return { added: toAdd.length, skipped: skipped };
}

function logEntryKey(e) {
  return JSON.stringify([e.at, e.email, e.name, e.action, e.target, e.title, e.detail]);
}

function actionImportLog(req) {
  if (!Array.isArray(req.entries) || req.entries.length > LIMITS.importBatch) fail('bad', '紀錄清單格式不正確');
  var cleaned = req.entries.map(function (e) {
    if (!isObject(e)) fail('bad', '紀錄格式不正確');
    var at = checkIso(e.at);
    var email = normaliseEmail(e.email);
    if (!email) fail('bad', 'Email 格式不正確');
    if (typeof e.name !== 'string') fail('bad', '姓名格式不正確');
    if (typeof e.action !== 'string' || LOG_ACTIONS.indexOf(e.action) < 0) fail('bad', '紀錄動作不正確');
    if (typeof e.target !== 'string' || typeof e.title !== 'string' || typeof e.detail !== 'string') {
      fail('bad', '紀錄格式不正確');
    }
    return {
      at: at,
      email: email,
      name: cleanText(e.name, 100),
      action: e.action,
      target: cleanText(e.target, 254),
      title: cleanText(e.title, LIMITS.title),
      detail: cleanText(e.detail, LIMITS.logDetail)
    };
  });
  var sheet = ensureLogSheet();
  var current = readRows('log').map(function (r) {
    return { at: r.at, email: r.email, name: r.name, action: r.action, target: r.target, title: r.title, detail: r.detail };
  });
  var seen = {};
  current.forEach(function (r) { seen[logEntryKey(r)] = true; });
  var added = 0;
  var skipped = 0;
  var toAdd = [];
  cleaned.forEach(function (e) {
    var k = logEntryKey(e);
    if (seen[k]) {
      skipped++;
      return;
    }
    seen[k] = true;
    toAdd.push(e);
    added++;
  });
  if (added > 0) {
    var all = current.concat(toAdd);
    all.sort(function (a, b) {
      var ta = Date.parse(a.at);
      var tb = Date.parse(b.at);
      if (ta !== tb) return ta - tb;
      return a.at < b.at ? -1 : a.at > b.at ? 1 : 0;
    });
    var needRows = 1 + all.length;
    if (typeof sheet.getMaxRows === 'function' && sheet.getMaxRows() < needRows) {
      sheet.insertRowsAfter(sheet.getMaxRows(), needRows - sheet.getMaxRows());
    }
    sheet.getRange(2, 1, all.length, TABS.log.length).setValues(all.map(function (r) { return toValues('log', r); }));
  }
  return { added: added, skipped: skipped };
}

/* ---------- AI ---------- */

function actionAsk(req) {
  var props = PropertiesService.getScriptProperties();
  var key = props.getProperty('GEMINI_API_KEY');
  if (!key) fail('bad', '尚未設定 AI 金鑰');
  var model = props.getProperty('GEMINI_MODEL') || DEFAULT_MODEL;
  if (!/^[A-Za-z0-9._-]+$/.test(model)) fail('bad', 'GEMINI_MODEL 設定不正確');
  if (typeof req.prompt !== 'string' || !req.prompt || req.prompt.length > LIMITS.prompt) fail('bad', 'AI 要求格式錯誤');
  var images = req.images;
  if (!Array.isArray(images) || !images.length || images.length > LIMITS.images) fail('bad', '圖片數量不正確');
  var total = 0;
  var parts = images.map(function (img) {
    if (!isObject(img) || IMAGE_TYPES.indexOf(img.mimeType) < 0 || typeof img.data !== 'string' ||
        !/^[A-Za-z0-9+/]+={0,2}$/.test(img.data)) fail('bad', '圖片格式不正確');
    total += img.data.length;
    return { inline_data: { mime_type: img.mimeType, data: img.data } };
  });
  if (total > LIMITS.imageChars) fail('bad', '圖片太大');
  parts.push({ text: req.prompt });

  var res = UrlFetchApp.fetch('https://generativelanguage.googleapis.com/v1beta/models/' + model + ':generateContent', {
    method: 'post',
    contentType: 'application/json',
    headers: { 'x-goog-api-key': key },
    payload: JSON.stringify({
      contents: [{ parts: parts }],
      generationConfig: { temperature: 0, responseMimeType: 'application/json', maxOutputTokens: 65536 }
    }),
    muteHttpExceptions: true
  });
  var status = res.getResponseCode();
  if (status === 429) fail('quota', 'AI 的免費額度暫時用完了，請稍後再試');
  if (status !== 200) {
    console.error('Gemini HTTP ' + status);
    fail('network', 'AI 服務暫時無法使用（' + status + '）');
  }
  var text = '';
  try {
    text = JSON.parse(res.getContentText()).candidates[0].content.parts
      .filter(function (p) { return !p.thought && typeof p.text === 'string'; })
      .map(function (p) { return p.text; }).join('');
  } catch (x) { text = ''; }
  if (!text) fail('bad', 'AI 沒有回傳內容');
  return { text: text };
}
