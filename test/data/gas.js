// Runs backend/Code.gs in node:vm against small in-memory fakes of the Apps Script services.
import { readFileSync } from 'node:fs';
import { createHmac, randomUUID } from 'node:crypto';
import vm from 'node:vm';

const code = readFileSync(new URL('../../backend/Code.gs', import.meta.url), 'utf8');
export const CLIENT_ID = 'test-client.apps.googleusercontent.com';
export const OWNER = 'owner@example.com';

// Apps Script bytes are signed
const signed = b => [...b].map(v => v > 127 ? v - 256 : v);
const unsigned = a => Buffer.from(a.map(v => v & 255));
const webSafe = b => b.toString('base64').replaceAll('+', '-').replaceAll('/', '_');

function fakeBlob(data, type, name) {
  const bytes = typeof data === 'string' ? Buffer.from(data) : unsigned(data);
  return {
    getBytes: () => signed(bytes), getDataAsString: () => bytes.toString('utf8'),
    getContentType: () => type, getName: () => name, raw: bytes,
  };
}

export function createBackend({ props = {}, setup = true } = {}) {
  const properties = new Map(Object.entries({ CLIENT_ID, ...props }));
  const files = new Map(), folders = new Map(), books = new Map();
  const tokens = new Map(), geminiCalls = [], logs = [];
  const state = {
    gemini: () => ({ code: 200, body: { candidates: [{ content: { parts: [{ text: '{"ok":1}' }] } }] } }),
    locked: false,
    readOnly: false, // every write refused, as on a full Drive
    writes: 0, // how many there were
    writesLeft: null, // a number: that many more succeed (moving to the trash always does)
    refusal: 'Drive storage quota exceeded',
    storageUsed: () => 1024 * 1024,
    storageLimit: () => 15 * 1024 * 1024 * 1024,
  };
  const checkWrite = () => {
    state.writes++;
    if (state.readOnly || state.writesLeft !== null && state.writesLeft-- <= 0) throw new Error(state.refusal);
  };

  const makeFile = blob => {
    const file = {
      id: randomUUID(), blob, trashed: false, parent: null,
      getId: () => file.id, getBlob: () => file.blob,
      setContent: text => { checkWrite(); file.blob = fakeBlob(text, file.blob.getContentType(), file.blob.getName()); return file; },
      setTrashed: v => { if (state.readOnly) checkWrite(); file.trashed = v; return file; },
      moveTo: folder => { checkWrite(); file.parent = folder.getId(); return file; },
    };
    files.set(file.id, file);
    return file;
  };
  const makeFolder = name => {
    const folder = {
      id: randomUUID(), name,
      getId: () => folder.id,
      createFolder: n => { checkWrite(); return makeFolder(n); },
      createFile: (a, content, type) => {
        checkWrite();
        const file = makeFile(typeof a === 'string' ? fakeBlob(content, type, a) : a);
        file.parent = folder.id;
        return file;
      },
    };
    folders.set(folder.id, folder);
    return folder;
  };
  const need = (map, id) => { if (!map.has(id)) throw new Error('not found: ' + id); return map.get(id); };

  // like Sheets: a leading apostrophe marks text and is not part of the value; "=..." would be a formula
  const store = v => {
    if (typeof v !== 'string') return { value: v, formula: false };
    if (v.startsWith("'")) return { value: v.slice(1), formula: false };
    return { value: v, formula: /^[=+\-@]/.test(v) };
  };
  const makeSheet = name => {
    const rows = [];
    let maxRows = 1000, maxCols = 26;
    const sheet = {
      name, rows,
      getLastRow: () => rows.length,
      getMaxRows: () => Math.max(maxRows, rows.length),
      getMaxColumns: () => Math.max(maxCols, rows.reduce((m, r) => Math.max(m, r.length), 0)),
      insertRowsAfter: (after, howMany) => { checkWrite(); maxRows = Math.max(maxRows, after) + howMany; return sheet; },
      insertColumnsAfter: (after, howMany) => { checkWrite(); maxCols = Math.max(maxCols, after) + howMany; return sheet; },
      appendRow: v => { checkWrite(); rows.push(v.map(store)); return sheet; },
      deleteRow: r => { checkWrite(); rows.splice(r - 1, 1); return sheet; },
      getDataRange: () => ({ getValues: () => rows.length ? rows.map(r => r.map(c => c.value)) : [['']] }),
      getRange: (r, c, h = 1, w = 1) => {
        if (r < 1 || c < 1 || h < 1 || w < 1) throw new Error('invalid range');
        return {
          getValues: () => Array.from({ length: h }, (_, i) => Array.from({ length: w }, (_, k) => rows[r - 1 + i]?.[c - 1 + k]?.value ?? '')),
          setValues: values => {
            checkWrite();
            if (r - 1 + values.length > sheet.getMaxRows()) throw new Error('row out of bounds');
            values.forEach((row, i) => {
              const ri = r - 1 + i;
              while (rows.length <= ri) rows.push([]);
              row.forEach((v, k) => {
                const ci = c - 1 + k;
                while (rows[ri].length < ci) rows[ri].push({ value: '', formula: false });
                rows[ri][ci] = store(v);
              });
            });
          },
        };
      },
    };
    return sheet;
  };
  const makeBook = () => {
    const sheets = new Map();
    const id = randomUUID();
    const book = {
      getId: () => id,
      getSheetByName: n => sheets.get(n) ?? null,
      insertSheet: n => { checkWrite(); sheets.set(n, makeSheet(n)); return sheets.get(n); },
      sheets,
    };
    books.set(id, book);
    files.set(id, { moveTo() { checkWrite(); }, getId: () => id });
    return book;
  };

  const context = {
    console: { log: (...a) => logs.push(a.join(' ')), warn: (...a) => logs.push(a.join(' ')), error: (...a) => logs.push(a.join(' ')) },
    PropertiesService: { getScriptProperties: () => ({ getProperty: k => properties.get(k) ?? null, setProperty: (k, v) => properties.set(k, String(v)) }) },
    LockService: {
      getScriptLock: () => ({
        tryLock: () => !state.locked && (state.locked = true),
        waitLock() { state.locked = true; },
        releaseLock() { state.locked = false; },
      }),
    },
    Session: { getEffectiveUser: () => ({ getEmail: () => OWNER }) },
    Utilities: {
      Charset: { UTF_8: 'UTF-8' },
      getUuid: () => randomUUID(),
      base64Encode: b => unsigned(b).toString('base64'),
      base64Decode: s => signed(Buffer.from(s, 'base64')),
      base64EncodeWebSafe: v => webSafe(typeof v === 'string' ? Buffer.from(v) : unsigned(v)),
      base64DecodeWebSafe: s => signed(Buffer.from(s, 'base64url')),
      computeHmacSha256Signature: (value, key) => signed(createHmac('sha256', key).update(value).digest()),
      newBlob: (data, type, name) => fakeBlob(data, type, name),
    },
    DriveApp: {
      createFolder: n => { checkWrite(); return makeFolder(n); },
      getFolderById: id => need(folders, id),
      getFileById: id => need(files, id),
      getStorageUsed: () => state.storageUsed(),
      getStorageLimit: () => state.storageLimit(),
    },
    SpreadsheetApp: { create: () => { checkWrite(); return makeBook(); }, openById: id => need(books, id) },
    ContentService: {
      MimeType: { JSON: 'application/json' },
      createTextOutput: text => ({ text, setMimeType() { return this; } }),
    },
    UrlFetchApp: {
      fetch(url, options = {}) {
        const respond = (code, body) => ({ getResponseCode: () => code, getContentText: () => typeof body === 'string' ? body : JSON.stringify(body) });
        if (url.startsWith('https://oauth2.googleapis.com/tokeninfo')) {
          const claims = tokens.get(new URL(url).searchParams.get('id_token'));
          return claims ? respond(200, claims) : respond(400, { error: 'invalid_token' });
        }
        geminiCalls.push({ url, options });
        const r = state.gemini();
        return respond(r.code, r.body);
      },
    },
    CacheService: { getScriptCache: () => ({ get: () => null, put() {} }) },
  };
  vm.createContext(context);
  vm.runInContext(code, context);
  if (setup) context.setup();

  let serial = 0;
  /** A Google ID token that the fake tokeninfo accepts. */
  function idToken(email, over = {}) {
    const token = `head.body${serial++}.sig`;
    tokens.set(token, {
      aud: CLIENT_ID, iss: 'https://accounts.google.com', exp: String(Math.floor(Date.now() / 1000) + 3600),
      email, email_verified: 'true', name: 'Test Person', ...over,
    });
    return token;
  }
  const post = body => JSON.parse(context.doPost({ postData: { contents: typeof body === 'string' ? body : JSON.stringify(body) } }).text);
  const login = email => {
    const r = post({ action: 'login', credential: idToken(email) });
    if (!r.ok) throw new Error('login failed: ' + r.error.code);
    return r.data.session;
  };
  const sheetId = () => properties.get('SHEET_ID');
  const sheet = name => books.get(sheetId()).sheets.get(name);
  return { context, post, login, idToken, properties, files, folders, books, sheet, geminiCalls, logs, state };
}
