// GraceNoteScoreEditor backend: one Google Apps Script web app running in the owner's account.
// Protocol: POST text/plain JSON { action, session, ... } -> { ok:true, data } | { ok:false, error:{ code, message } }.
// Script Properties set by hand: CLIENT_ID, GEMINI_API_KEY (secret), GEMINI_MODEL (optional).
// Created by setup(): FOLDER_ID, SONGS_ID, ORIGINALS_ID, SHEET_ID, HMAC_SECRET (secret).

var API_VERSION = 2;
var SESSION_SECONDS = 12 * 3600;
var DEFAULT_MODEL = 'gemini-3.8-flash';
var LIMITS = {
  body: 20e6, score: 2e6, musicxml: 3e6, original: 10e6, pages: 100, title: 200, measures: 2000,
  items: 30, order: 60, images: 12, imageChars: 15e6, prompt: 20000, members: 500, songs: 5000
};
var TABS = {
  songs: ['id', 'title', 'chars', 'key', 'time', 'tempo', 'source', 'lastUsed', 'updatedAt', 'rev', 'xmlFileId', 'jsonFileId', 'originals', 'removedAt', 'removedBy'],
  weeks: ['date', 'items', 'rev'],
  members: ['email', 'role', 'perms']
};
var NUMERIC = { chars: true, tempo: true, rev: true };
var ROLES = ['admin', 'member'];
var PERMS = ['week', 'import', 'edit', 'remove'];
var PERM_LABELS = {
  week: '排歌單',
  import: '匯入和新增樂譜',
  edit: '編輯樂譜',
  remove: '刪除樂譜'
};
var IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/webp'];
var ORIGINAL_TYPES = IMAGE_TYPES.concat(['image/gif', 'application/pdf', 'application/octet-stream', 'application/xml', 'text/xml',
  'application/zip', 'application/vnd.recordare.musicxml', 'application/vnd.recordare.musicxml+xml']);

var ACTIONS = {
  me: { need: 'any', run: actionMe },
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
  listMembers: { need: 'admin', run: actionListMembers },
  saveMember: { need: 'admin', write: true, run: actionSaveMember },
  removeMember: { need: 'admin', write: true, run: actionRemoveMember },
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
      if (!mine) appendRecord('members', { email: owner, role: 'admin', perms: '' });
      else if (!members.some(function (m) { return m.role === 'admin'; })) {
        writeRecord('members', mine._row, { email: owner, role: 'admin', perms: mine.perms });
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
  try {
    var text = e && e.postData && e.postData.contents;
    if (typeof text !== 'string' || text.length > LIMITS.body) fail('bad', '要求內容太大或格式錯誤');
    var req;
    try { req = JSON.parse(text); } catch (x) { fail('bad', '要求格式錯誤'); }
    if (!isObject(req) || typeof req.action !== 'string') fail('bad', '要求格式錯誤');
    return reply({ ok: true, data: handle(req) });
  } catch (err) {
    if (err && err.apiCode) return reply({ ok: false, error: { code: err.apiCode, message: err.message } });
    console.error(String(err && err.stack || err));
    return reply({ ok: false, error: { code: 'bad', message: '伺服器發生錯誤' } });
  }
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
  var name = String(claims.name || email).slice(0, 100);
  var session = signSession({ e: email, n: name, x: now() + SESSION_SECONDS });
  return {
    api: API_VERSION,
    session: session,
    user: { email: email, name: name, role: member.role, perms: effectivePerms(member) },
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

/** The allow-list is read on every request, so removal, role and permission changes apply at once. */
function authorise(claims, need) {
  var member = findMember(claims.e);
  if (!member) fail('auth', '這個帳號已沒有使用權限');
  var user = { email: claims.e, name: claims.n, role: member.role, perms: effectivePerms(member) };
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

function actionListMembers() {
  return readRows('members').map(function (m) {
    var role = normaliseRole(m.role);
    return { email: m.email, role: role, perms: role === 'admin' ? PERMS.slice() : parsePerms(m.perms) };
  });
}

function actionSaveMember(req) {
  var email = normaliseEmail(req.email);
  if (!email) fail('bad', 'Email 格式不正確');
  if (ROLES.indexOf(req.role) < 0) fail('bad', '角色不正確');
  var given = req.perms === undefined ? null : cleanPerms(req.perms);
  var rows = readRows('members');
  var mine = rows.filter(function (m) { return normaliseEmail(m.email) === email; });
  if (req.role !== 'admin' && mine.length) keepAnAdmin(rows, email);
  var stored = given !== null ? formatPerms(given) : (mine.length ? mine[0].perms : '');
  if (mine.length) writeRecord('members', mine[0]._row, { email: email, role: req.role, perms: stored });
  else {
    if (rows.length >= LIMITS.members) fail('bad', '成員數量已達上限');
    appendRecord('members', { email: email, role: req.role, perms: stored });
  }
  return { email: email, role: req.role, perms: req.role === 'admin' ? PERMS.slice() : parsePerms(stored) };
}

function actionRemoveMember(req) {
  var email = normaliseEmail(req.email);
  if (!email) fail('bad', 'Email 格式不正確');
  var rows = readRows('members');
  keepAnAdmin(rows, email);
  var sheet = tab('members');
  // bottom up, so that row numbers stay valid if the sheet was edited by hand and holds duplicates
  rows.filter(function (m) { return normaliseEmail(m.email) === email; }).reverse()
    .forEach(function (m) { sheet.deleteRow(m._row); });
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

function tab(name) {
  var id = PropertiesService.getScriptProperties().getProperty('SHEET_ID');
  if (!id) fail('bad', '後端尚未執行 setup');
  return SpreadsheetApp.openById(id).getSheetByName(name);
}

/** Every string is stored behind an apostrophe: never a formula, and dates or 6/8 stay text. */
function cell(value) {
  if (value === null || value === undefined || value === '') return '';
  return typeof value === 'number' ? value : "'" + String(value);
}

function readRows(name) {
  var columns = TABS[name];
  var values = tab(name).getDataRange().getValues();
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

function writeRecord(name, rowNumber, record) {
  tab(name).getRange(rowNumber, 1, 1, TABS[name].length).setValues([toValues(name, record)]);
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

function toRemoved(row) {
  var meta = toMeta(row);
  meta.removedAt = row.removedAt;
  meta.removedBy = row.removedBy;
  return meta;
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
  if (!isObject(score) || !Array.isArray(score.measures) || score.measures.length > LIMITS.measures) fail('bad', '樂譜格式不正確');
  var id = checkId(score.id);
  if (typeof req.musicxml !== 'string' || req.musicxml.charAt(0) !== '<' || req.musicxml.length > LIMITS.musicxml) fail('bad', '樂譜格式不正確');
  var json = JSON.stringify(score);
  if (json.length > LIMITS.score) fail('bad', '樂譜檔案太大');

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

  var title = cleanText(score.title, LIMITS.title);
  var record = {
    id: id,
    title: title,
    chars: Array.from(title.replace(/[\s\p{P}\p{S}]/gu, '')).length,
    key: cleanKey(score.originalKey) || cleanKey(score.key),
    time: /^\d{1,2}\/\d{1,2}$/.test(score.time) ? score.time : '',
    tempo: cleanTempo(score.tempo),
    source: ['jianpu', 'staff', 'musicxml', 'blank'].indexOf(score.source) >= 0 ? score.source : 'blank',
    lastUsed: row ? row.lastUsed : '',
    updatedAt: new Date().toISOString(),
    rev: row ? row.rev + 1 : 1,
    originals: row ? row.originals : '',
    removedAt: row ? row.removedAt : '',
    removedBy: row ? row.removedBy : ''
  };
  if (row) {
    record.xmlFileId = row.xmlFileId;
    record.jsonFileId = row.jsonFileId;
    DriveApp.getFileById(row.xmlFileId).setContent(req.musicxml);
    DriveApp.getFileById(row.jsonFileId).setContent(json);
    writeRecord('songs', row._row, record);
  } else {
    var folder = DriveApp.getFolderById(PropertiesService.getScriptProperties().getProperty('SONGS_ID'));
    // id is restricted to [A-Za-z0-9_-] by checkId, so it is safe inside a file name
    record.xmlFileId = folder.createFile(id + '.musicxml', req.musicxml, 'application/xml').getId();
    record.jsonFileId = folder.createFile(id + '.json', json, 'application/json').getId();
    appendRecord('songs', record);
  }
  return toMeta(record);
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
  return null;
}

function actionListRemoved() {
  return readRows('songs')
    .filter(isRemoved)
    .sort(function (a, b) { return a.removedAt < b.removedAt ? 1 : a.removedAt > b.removedAt ? -1 : 0; })
    .map(toRemoved);
}

function actionRestoreSong(req) {
  var row = findSong(req.id);
  if (isRemoved(row)) {
    row.removedAt = '';
    row.removedBy = '';
    writeRecord('songs', row._row, row);
  }
  return toMeta(row);
}

function actionPurgeSong(req) {
  var row = findSong(req.id);
  if (!isRemoved(row)) fail('bad', '這首歌不在刪除待確認清單裡');
  var originals = originalsOf(row);
  [row.xmlFileId, row.jsonFileId].concat(Object.keys(originals).map(function (p) { return originals[p]; })).forEach(trash);
  tab('songs').deleteRow(row._row);
  return null;
}

function actionPutOriginal(req) {
  var row = findSong(req.id);
  if (isRemoved(row)) fail('conflict', '這首歌正在等待管理員確認刪除');
  var page = req.page;
  if (typeof page !== 'number' || page % 1 !== 0 || page < 0 || page >= LIMITS.pages) fail('bad', '頁碼不正確');
  if (ORIGINAL_TYPES.indexOf(req.mime) < 0) fail('bad', '不支援的檔案類型');
  if (typeof req.data !== 'string' || !req.data || req.data.length > Math.ceil(LIMITS.original / 3) * 4 ||
      !/^[A-Za-z0-9+/]+={0,2}$/.test(req.data)) fail('bad', '檔案太大或格式錯誤');
  var folder = DriveApp.getFolderById(PropertiesService.getScriptProperties().getProperty('ORIGINALS_ID'));
  var file = folder.createFile(Utilities.newBlob(Utilities.base64Decode(req.data), req.mime, row.id + '-p' + page));
  var originals = originalsOf(row);
  var old = originals[page];
  originals[page] = file.getId();
  row.originals = JSON.stringify(originals);
  writeRecord('songs', row._row, row);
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

function checkDate(date) {
  if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date) || isNaN(Date.parse(date))) fail('bad', '日期格式不正確');
  return date;
}

function actionListWeeks() {
  return readRows('weeks').map(toWeek);
}

function cleanItem(item, known) {
  if (!isObject(item)) fail('bad', '歌單格式不正確');
  var songId = checkId(item.songId);
  if (!known[songId]) fail('bad', '歌單裡有找不到的歌');
  var order = item.order === undefined ? [] : item.order;
  if (!Array.isArray(order) || order.length > LIMITS.order ||
      !order.every(function (t) { return typeof t === 'string' && /^[A-Za-z0-9]{1,8}$/.test(t); })) fail('bad', '歌序格式不正確');
  return { songId: songId, title: cleanText(item.title, LIMITS.title), key: cleanKey(item.key), order: order, tempo: cleanTempo(item.tempo) };
}

function actionSaveWeek(req) {
  var week = req.week;
  if (!isObject(week) || !Array.isArray(week.items) || week.items.length > LIMITS.items) fail('bad', '歌單格式不正確');
  var date = checkDate(week.date);
  var row = readRows('weeks').filter(function (w) { return w.date === date; })[0];
  var rev = week.rev || 0;
  if (row ? rev !== row.rev : rev !== 0) fail('conflict', row ? '這週的歌單已被其他人修改過' : '這週的歌單已被刪除');

  var before = row ? toWeek(row).items : [];
  var known = {};
  readRows('songs').forEach(function (s) { if (!isRemoved(s)) known[s.id] = true; });
  before.forEach(function (i) { known[i.songId] = true; }); // a song removed or deleted later may stay in its week
  var items = week.items.map(function (i) { return cleanItem(i, known); });
  var record = { date: date, items: JSON.stringify(items), rev: row ? row.rev + 1 : 1 };
  if (record.items.length > 45000) fail('bad', '歌單太大');
  if (row) writeRecord('weeks', row._row, record);
  else appendRecord('weeks', record);
  refreshLastUsed(before.concat(items));
  return { date: date, items: items, rev: record.rev };
}

function actionDeleteWeek(req) {
  var date = checkDate(req.date);
  var row = readRows('weeks').filter(function (w) { return w.date === date; })[0];
  if (!row) return null;
  var items = toWeek(row).items;
  tab('weeks').deleteRow(row._row);
  refreshLastUsed(items);
  return null;
}

/** lastUsed of a song is the latest week that lists it. */
function refreshLastUsed(items) {
  var weeks = readRows('weeks').map(toWeek);
  var touched = {};
  items.forEach(function (i) { touched[i.songId] = true; });
  readRows('songs').forEach(function (song) {
    if (!touched[song.id]) return;
    var last = weeks.filter(function (w) { return w.items.some(function (i) { return i.songId === song.id; }); })
      .map(function (w) { return w.date; }).sort().pop() || '';
    if (last === song.lastUsed) return;
    song.lastUsed = last;
    writeRecord('songs', song._row, song);
  });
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
