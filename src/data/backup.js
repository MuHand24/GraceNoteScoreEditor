// Backup and restore of the entire worship-team database as a standalone ZIP file.
// Pure data module (no DOM): works in browsers and Node.
import { zipBlob } from '../core/zip.js';
import { openZip } from '../import/unzip.js';
import { toMusicXML } from '../core/musicxml.js';

export const FORMAT = 'gracenote-backup';
export const VERSION = 1;

const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;
const SONG_PATH_RE = /^songs\/([^/]+)\/(score\.json|score\.musicxml|meta\.json|original-(\d+)\.(png|jpg|webp|pdf|bin))$/;
const TOP_FILES = new Set(['manifest.json', 'weeks.json', 'members.json', 'log.json', 'README.txt']);

const LIMITS = {
  score: 2e6,
  musicxml: 3e6,
  original: 10e6,
  meta: 50_000,
  manifest: 100_000,
  weeks: 20e6,
  members: 2e6,
  log: 20e6,
  pages: 100,
  batch: 500,
  songs: 5000,
};

const EXT_BY_MIME = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
  'application/pdf': 'pdf',
};
const MIME_BY_EXT = {
  png: 'image/png',
  jpg: 'image/jpeg',
  webp: 'image/webp',
  pdf: 'application/pdf',
  bin: 'application/octet-stream',
};

const README_TEXT = [
  'Grace Note 樂譜庫完整備份檔',
  '============================',
  '',
  '【重要提醒】',
  '這個壓縮檔包含所有成員的 Email、版權樂譜、原圖、每週歌單與使用紀錄。',
  '請只保存在自己的裝置上，絕對不要分享、轉傳或上傳到公開的地方。',
  '',
  '【檔案內容】',
  '- manifest.json：備份日期、格式版本與各項數量',
  '- songs/<編號>/score.json：樂譜資料',
  '- songs/<編號>/score.musicxml：標準 MusicXML 樂譜（可直接用 MuseScore 等軟體開啟）',
  '- songs/<編號>/meta.json：歌名、調性、原圖類型與刪除狀態',
  '- songs/<編號>/original-<頁碼>.*：原始掃描圖片或 PDF',
  '- weeks.json：所有每週歌單（含等待確認刪除的歌單）',
  '- members.json：成員名單、角色、權限與姓名',
  '- log.json：使用紀錄',
  '',
  '【如何還原】',
  '1. 以管理員帳號登入 Grace Note 網站（若搬到新帳號，請先照 SETUP.md 完成新後端設定並更新 src/config.js）。',
  '2. 打開「管理 → 備份和搬移」。',
  '3. 在「還原」區選擇這個壓縮檔，勾選要重新加入的成員後按「開始還原」。',
  '4. 還原只會補上缺少的資料，不會覆蓋現有內容；若過程中斷，重新選擇同一個備份檔再執行一次即可。',
  '',
].join('\n');

const isObject = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const extOf = mime => EXT_BY_MIME[mime] ?? 'bin';
const isFatalAuth = e => e?.code === 'auth' || e?.code === 'forbidden';
const isAbort = (e, signal) => Boolean(signal?.aborted) || e?.name === 'AbortError';

function friendlyError(e) {
  if (typeof e === 'string') return e;
  if (e?.message && /[\u4e00-\u9fff]/.test(e.message)) return e.message;
  const fallback = {
    auth: '登入已過期，請重新登入',
    forbidden: '沒有執行這個動作的權限',
    conflict: '資料發生衝突',
    network: '網路連線失敗',
    timeout: '等待伺服器回應逾時',
    quota: '雲端硬碟空間或額度已用完',
    bad: '資料格式不正確',
  };
  return fallback[e?.code] ?? e?.message ?? '發生未知錯誤';
}

function logKey(e) {
  return JSON.stringify([
    String(e.at ?? ''),
    String(e.email ?? '').trim().toLowerCase(),
    String(e.name ?? ''),
    String(e.action ?? ''),
    String(e.target ?? ''),
    String(e.title ?? ''),
    String(e.detail ?? ''),
  ]);
}

function checkDateStamp(iso) {
  if (typeof iso === 'string' && /^\d{4}-\d{2}-\d{2}/.test(iso)) return iso.slice(0, 10);
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

async function readAllLog(store, { onProgress, signal } = {}) {
  const entries = [];
  let before;
  for (;;) {
    signal?.throwIfAborted();
    const page = await store.listLog({ before, limit: 200 });
    entries.push(...page.entries);
    onProgress?.({ stage: 'log', done: entries.length, total: 0 });
    if (!page.next) break;
    before = page.next;
  }
  return entries;
}

/**
 * Create a standalone ZIP backup using read-only calls (plus best-effort `logBackup` at the end).
 * Reads at most 3 songs at a time, retries once on transient errors, re-reads if a song's rev or
 * original page list changed meanwhile, and aborts immediately on auth/forbidden/signal.
 */
export async function makeBackup(store, { onProgress, signal } = {}) {
  signal?.throwIfAborted();
  onProgress?.({ stage: 'export', done: 0, total: 0 });
  const data = await store.exportData();
  signal?.throwIfAborted();

  const logEntries = await readAllLog(store, { onProgress, signal });
  signal?.throwIfAborted();

  const songList = Array.isArray(data.songs) ? data.songs : [];
  const results = new Array(songList.length);
  let nextIndex = 0, done = 0, fatal = null;

  async function fetchSongOnce(songMeta) {
    signal?.throwIfAborted();
    let meta = songMeta;
    let pages = Array.isArray(meta.pages) ? [...meta.pages] : [];
    let got = await store.getSong(meta.id, { fresh: true });
    signal?.throwIfAborted();

    const refreshMeta = async () => {
      const fresh = await store.exportData();
      const found = fresh.songs.find(s => s.id === meta.id);
      if (!found) throw new Error('這首歌在備份過程中被永久刪除了');
      meta = found;
      pages = Array.isArray(meta.pages) ? [...meta.pages] : [];
    };

    // If the song was edited while we backed it up, re-read its meta and score once
    if (got.meta && meta.rev !== undefined && got.meta.rev !== meta.rev) {
      await refreshMeta();
      got = await store.getSong(meta.id, { fresh: true });
      signal?.throwIfAborted();
    }

    let blobs = pages.length ? await store.getOriginals(meta.id, { fresh: true }) : [];
    signal?.throwIfAborted();
    if (blobs.length !== pages.length) {
      await refreshMeta();
      got = await store.getSong(meta.id, { fresh: true });
      blobs = pages.length ? await store.getOriginals(meta.id, { fresh: true }) : [];
      signal?.throwIfAborted();
      if (blobs.length !== pages.length) throw new Error('原圖頁數與目錄不一致');
    }

    const originalMimes = {};
    const origEntries = [];
    for (let i = 0; i < pages.length; i++) {
      const page = pages[i], blob = blobs[i];
      const mime = blob.type || 'application/octet-stream';
      originalMimes[String(page)] = mime;
      origEntries.push({
        name: `songs/${meta.id}/original-${page}.${extOf(mime)}`,
        data: blob,
      });
    }

    const storedMeta = {
      ...meta,
      ...(got.meta || {}),
      removedAt: meta.removedAt || '',
      removedBy: meta.removedBy || '',
      pages,
      originalMimes,
    };

    return {
      originalsCount: origEntries.length,
      entries: [
        { name: `songs/${meta.id}/score.json`, data: JSON.stringify(got.score) },
        { name: `songs/${meta.id}/score.musicxml`, data: toMusicXML(got.score) },
        { name: `songs/${meta.id}/meta.json`, data: JSON.stringify(storedMeta) },
        ...origEntries,
      ],
    };
  }

  async function readSongWithRetry(songMeta) {
    let lastErr;
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        return await fetchSongOnce(songMeta);
      } catch (e) {
        if (isAbort(e, signal) || isFatalAuth(e)) throw e;
        lastErr = e;
      }
    }
    return { problem: { id: songMeta.id, title: songMeta.title || songMeta.id, what: friendlyError(lastErr) } };
  }

  const concurrency = Math.min(3, Math.max(1, songList.length));
  if (songList.length > 0) {
    onProgress?.({ stage: 'songs', done: 0, total: songList.length });
    const worker = async () => {
      while (!fatal) {
        if (signal?.aborted) { fatal = signal.reason ?? new DOMException('Aborted', 'AbortError'); return; }
        const idx = nextIndex++;
        if (idx >= songList.length) return;
        try {
          results[idx] = await readSongWithRetry(songList[idx]);
        } catch (e) {
          fatal = e;
          return;
        }
        done++;
        onProgress?.({ stage: 'songs', done, total: songList.length });
      }
    };
    await Promise.all(Array.from({ length: concurrency }, worker));
    if (fatal) throw fatal;
  }
  signal?.throwIfAborted();

  const songEntries = [], problems = [];
  let savedSongs = 0, savedOriginals = 0;
  for (const r of results) {
    if (!r) continue;
    if (r.problem) { problems.push(r.problem); continue; }
    savedSongs++;
    savedOriginals += r.originalsCount;
    songEntries.push(...r.entries);
  }

  const at = data.at || new Date().toISOString();
  const counts = {
    songs: savedSongs,
    originals: savedOriginals,
    weeks: Array.isArray(data.weeks) ? data.weeks.length : 0,
    members: Array.isArray(data.members) ? data.members.length : 0,
    log: logEntries.length,
  };
  const manifest = { format: FORMAT, version: VERSION, at, counts };

  onProgress?.({ stage: 'pack', done: 0, total: 1 });
  const blob = await zipBlob([
    { name: 'manifest.json', data: JSON.stringify(manifest, null, 2) },
    { name: 'README.txt', data: README_TEXT },
    { name: 'weeks.json', data: JSON.stringify(data.weeks ?? []) },
    { name: 'members.json', data: JSON.stringify(data.members ?? []) },
    { name: 'log.json', data: JSON.stringify(logEntries) },
    ...songEntries,
  ]);
  onProgress?.({ stage: 'pack', done: 1, total: 1 });

  // Best-effort log: never fail a backup if the Drive is full and cannot write the log
  try {
    await store.logBackup({ kind: 'backup', counts: { songs: counts.songs, weeks: counts.weeks, members: counts.members } });
  } catch { /* ignore */ }

  return {
    blob,
    name: `gracenote-backup-${checkDateStamp(at)}.zip`,
    counts,
    problems,
  };
}

function parseJsonStrict(text, label) {
  try { return JSON.parse(text); } catch { throw new Error(`備份檔裡的 ${label} 格式損壞`); }
}

function checkUnsafePath(path) {
  if (!path || path.startsWith('/') || path.includes('\\') || /[\u0000-\u001f\u007f]/.test(path)) return true;
  return path.split('/').some(seg => seg === '' || seg === '.' || seg === '..');
}

/** One of the lists beside the songs. What is damaged is left out and named in `problems`. */
async function readList(entry, limit, label, valid, problems) {
  let list = null;
  try { list = entry && JSON.parse(await entry.text(limit)); } catch { /* named below */ }
  if (!Array.isArray(list)) {
    problems.push(`${label}${entry ? '損壞' : '不在檔案裡'}，不能還原`);
    return { list: [], left: null };
  }
  const good = list.filter(valid), left = list.length - good.length;
  // one row the server refuses would take its whole batch along
  if (left) problems.push(`${label}有 ${left} 筆損壞，不能還原`);
  return { list: good, left };
}

const isDay = v => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v));

/**
 * Inspect a backup archive, one file at a time and without the originals.
 * Refused: a foreign ZIP or none, a newer version, unsafe paths, doubled entries, a file cut short. Anything else that is
 * damaged or missing is left out and named in `problems` (texts for the page), and the rest can be restored.
 */
export async function openBackup(file) {
  const entries = await openZip(file);

  // Reject path traversal before trusting any entry
  for (const name of entries.keys()) {
    if (checkUnsafePath(name)) throw new Error('備份檔裡包含不合法的路徑');
  }

  const manifestEntry = entries.get('manifest.json');
  if (!manifestEntry) throw new Error('這不是 Grace Note 的備份檔（缺少 manifest.json）');
  const manifest = parseJsonStrict(await manifestEntry.text(LIMITS.manifest), 'manifest.json');
  if (!isObject(manifest) || manifest.format !== FORMAT) throw new Error('這不是 Grace Note 的備份檔');
  if (typeof manifest.version !== 'number' || !Number.isInteger(manifest.version) || manifest.version < 1) {
    throw new Error('備份檔的版本資訊不正確');
  }
  if (manifest.version > VERSION) {
    throw new Error(`這個備份檔是較新的格式（版本 ${manifest.version}），請先更新網站再還原`);
  }
  if (!isObject(manifest.counts)) throw new Error('備份檔的 manifest.json 缺少數量資訊');

  // Validate every path strictly and group song entries
  const songMap = new Map();
  for (const [name, entry] of entries) {
    if (TOP_FILES.has(name)) continue;
    const m = SONG_PATH_RE.exec(name);
    if (!m) {
      if (name.startsWith('songs/')) {
        const seg = name.split('/')[1] || '';
        if (!ID_RE.test(seg)) throw new Error('備份檔裡包含不合法的歌曲編號');
      }
      throw new Error(`備份檔裡包含不合法的項目路徑：${name}`);
    }
    const [, id, fileName, pageStr, ext] = m;
    if (!ID_RE.test(id)) throw new Error('備份檔裡包含不合法的歌曲編號');
    let bucket = songMap.get(id);
    if (!bucket) songMap.set(id, bucket = { id, scoreEntry: null, xmlEntry: null, metaEntry: null, origMap: new Map() });
    if (fileName === 'score.json') bucket.scoreEntry = entry;
    else if (fileName === 'score.musicxml') bucket.xmlEntry = entry;
    else if (fileName === 'meta.json') bucket.metaEntry = entry;
    else {
      const page = Number(pageStr);
      if (!Number.isInteger(page) || page < 0 || page >= LIMITS.pages || String(page) !== pageStr) {
        throw new Error(`備份檔裡的原圖頁碼不正確：${name}`);
      }
      if (bucket.origMap.has(page)) throw new Error(`備份檔裡有重複的原圖頁碼：${name}`);
      bucket.origMap.set(page, { page, ext, entry });
    }
  }
  if (songMap.size > LIMITS.songs) throw new Error('備份檔裡的歌曲數量超過上限');

  const problems = [];
  const songs = [];
  let totalOriginals = 0, leftSongs = 0, leftOriginals = 0; // left: named in problems already

  const readObject = async (entry, limit) => {
    try { const v = JSON.parse(await entry.text(limit)); return isObject(v) ? v : null; } catch { return null; }
  };
  for (const bucket of songMap.values()) {
    const meta = bucket.metaEntry && await readObject(bucket.metaEntry, LIMITS.meta);
    const tooBig = bucket.scoreEntry?.size > LIMITS.score;
    const score = bucket.scoreEntry && !tooBig ? await readObject(bucket.scoreEntry, LIMITS.score) : null;
    const wrong = !bucket.scoreEntry ? '缺少樂譜' : tooBig ? '樂譜太大' : !score ? '樂譜損壞'
      : !bucket.metaEntry ? '缺少歌曲資料' : !meta ? '歌曲資料損壞'
      : meta.id !== bucket.id || score.id !== bucket.id ? '編號不符' : null;
    if (wrong) {
      const title = [meta?.title, score?.title].find(t => typeof t === 'string' && t) ?? bucket.id;
      problems.push(`「${title}」${wrong}，不能還原`);
      leftSongs++;
      leftOriginals += bucket.origMap.size;
      continue;
    }
    const title = meta.title || bucket.id;
    const mimes = isObject(meta.originalMimes) ? meta.originalMimes : {};
    const listedPages = Array.isArray(meta.pages) ? meta.pages : [...bucket.origMap.keys()].sort((a, b) => a - b);
    const originalEntries = [];
    for (const page of listedPages) {
      const found = bucket.origMap.get(page);
      if (!found) {
        problems.push(`「${title}」缺少第 ${page + 1} 頁原圖`);
        leftOriginals++;
        continue;
      }
      if (found.entry.size > LIMITS.original) {
        problems.push(`「${title}」第 ${page + 1} 頁原圖太大，不能還原`);
        leftOriginals++;
        continue;
      }
      const mime = typeof mimes[String(page)] === 'string' && mimes[String(page)]
        ? mimes[String(page)]
        : (MIME_BY_EXT[found.ext] ?? 'application/octet-stream');
      originalEntries.push({ page, mime, entry: found.entry });
    }
    totalOriginals += originalEntries.length;
    songs.push({
      id: bucket.id,
      meta,
      scoreEntry: bucket.scoreEntry,
      // made again from the score when it cannot be used
      xmlEntry: bucket.xmlEntry?.size <= LIMITS.musicxml ? bucket.xmlEntry : null,
      originalEntries,
    });
  }

  const weeksRead = await readList(entries.get('weeks.json'), LIMITS.weeks, '歌單', w => isObject(w) && isDay(w.date) && Array.isArray(w.items), problems);
  const membersRead = await readList(entries.get('members.json'), LIMITS.members, '成員名單', m => isObject(m) && typeof m.email === 'string' && m.email.includes('@'), problems);
  const logRead = await readList(entries.get('log.json'), LIMITS.log, '使用紀錄', e => isObject(e) && !Number.isNaN(Date.parse(e.at)) && typeof e.action === 'string', problems);
  const weeks = weeksRead.list, members = membersRead.list, log = logRead.list;

  const counts = {
    songs: songs.length,
    originals: totalOriginals,
    weeks: weeks.length,
    members: members.length,
    log: log.length,
  };

  // what the file should hold, beside what is named above; null: the whole list is
  const left = { songs: leftSongs, originals: leftOriginals, weeks: weeksRead.left, members: membersRead.left, log: logRead.left };
  for (const [key, label] of [['songs', '首歌'], ['originals', '張原圖'], ['weeks', '份歌單'], ['members', '位成員'], ['log', '筆紀錄']]) {
    const want = manifest.counts[key], have = counts[key] + left[key];
    if (left[key] !== null && want !== have) problems.push(`備份時有 ${want ?? '?'} ${label}，檔案裡只找到 ${have} ${label}`);
  }

  return {
    manifest,
    counts,
    members: members.map(m => ({
      email: String(m?.email ?? '').trim().toLowerCase(),
      role: m?.role === 'admin' ? 'admin' : 'member',
      perms: Array.isArray(m?.perms) ? m.perms : undefined,
      name: typeof m?.name === 'string' ? m.name : '',
    })),
    weeks,
    log,
    songs,
    problems,
  };
}

function chunksOf(list, size) {
  const out = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
}

/**
 * Restore what is missing from an opened backup into `store`.
 * Order: songs + missing originals (also for already-existing songs), weeks, chosen members, log, then logBackup.
 * One failed song/item does not stop the rest; auth, forbidden, full storage, and abort stop with what was done.
 */
export async function restoreBackup(store, backup, { members = [], onProgress, signal } = {}) {
  const result = {
    songs: { added: 0, skipped: 0, failed: 0 },
    originals: { added: 0, skipped: 0, failed: 0 },
    weeks: { added: 0, skipped: 0, failed: 0 },
    members: { added: 0, skipped: 0, failed: 0 },
    log: { added: 0, skipped: 0, failed: 0 },
    failures: [],
    stopped: null,
    error: null,
  };

  const stopReason = e => {
    if (isAbort(e, signal)) return 'aborted';
    if (e?.code === 'auth') return 'auth';
    if (e?.code === 'forbidden') return 'forbidden';
    if (e?.code === 'quota') return 'quota';
    return null;
  };
  const stopWith = (reason, error = null) => {
    result.stopped = reason;
    result.error = error;
    return result;
  };

  if (signal?.aborted) return stopWith('aborted', signal.reason ?? new DOMException('Aborted', 'AbortError'));

  let current;
  try {
    onProgress?.({ stage: 'check', done: 0, total: 0 });
    current = await store.exportData();
  } catch (e) {
    const reason = stopReason(e);
    if (reason) return stopWith(reason, e);
    throw e;
  }

  const currentSongs = new Map((current.songs || []).map(s => [s.id, s]));

  // 1. Songs and their missing originals
  for (let i = 0; i < backup.songs.length; i++) {
    if (signal?.aborted) return stopWith('aborted', signal.reason ?? new DOMException('Aborted', 'AbortError'));
    const song = backup.songs[i];
    const title = song.meta.title || song.id;
    onProgress?.({ stage: 'songs', done: i, total: backup.songs.length, title });

    const existing = currentSongs.get(song.id);
    let songPresent = !!existing;

    if (!existing) {
      try {
        const score = parseJsonStrict(await song.scoreEntry.text(LIMITS.score), `songs/${song.id}/score.json`);
        if (!isObject(score) || score.id !== song.id) throw new Error('樂譜編號與目錄不符');
        const musicxml = song.xmlEntry ? await song.xmlEntry.text(LIMITS.musicxml).catch(() => undefined) : undefined;
        const r = await store.importSong({
          score,
          ...(musicxml ? { musicxml } : {}),
          meta: {
            rev: song.meta.rev ?? 1,
            updatedAt: song.meta.updatedAt || backup.manifest.at,
            removedAt: song.meta.removedAt || '',
            removedBy: song.meta.removedBy || '',
          },
        });
        if (r?.added) result.songs.added++;
        else result.songs.skipped++;
        songPresent = true;
      } catch (e) {
        const reason = stopReason(e);
        if (reason) return stopWith(reason, e);
        result.songs.failed++;
        result.failures.push({ kind: 'song', id: song.id, title, what: friendlyError(e) });
        continue;
      }
    } else {
      result.songs.skipped++;
    }

    if (songPresent) {
      const havePages = new Set(existing?.pages ?? []);
      for (const orig of song.originalEntries) {
        if (signal?.aborted) return stopWith('aborted', signal.reason ?? new DOMException('Aborted', 'AbortError'));
        if (havePages.has(orig.page)) {
          result.originals.skipped++;
          continue;
        }
        try {
          const blob = await orig.entry.blob(orig.mime, LIMITS.original);
          await store.putOriginal(song.id, orig.page, blob, { restoring: true });
          result.originals.added++;
          havePages.add(orig.page);
        } catch (e) {
          const reason = stopReason(e);
          if (reason) return stopWith(reason, e);
          result.originals.failed++;
          result.failures.push({ kind: 'original', id: song.id, title, page: orig.page, what: friendlyError(e) });
        }
      }
    }
    onProgress?.({ stage: 'songs', done: i + 1, total: backup.songs.length, title });
  }

  // 2. Weeks
  if (backup.weeks.length) {
    let done = 0;
    onProgress?.({ stage: 'weeks', done: 0, total: backup.weeks.length });
    for (const chunk of chunksOf(backup.weeks, LIMITS.batch)) {
      if (signal?.aborted) return stopWith('aborted', signal.reason ?? new DOMException('Aborted', 'AbortError'));
      try {
        const r = await store.importWeeks(chunk);
        result.weeks.added += r.added;
        result.weeks.skipped += r.skipped;
      } catch (e) {
        const reason = stopReason(e);
        if (reason) return stopWith(reason, e);
        result.weeks.failed += chunk.length;
        result.failures.push({ kind: 'weeks', title: '每週歌單', what: friendlyError(e) });
      }
      done += chunk.length;
      onProgress?.({ stage: 'weeks', done, total: backup.weeks.length });
    }
  }

  // 3. Members (only those explicitly chosen)
  const chosenSet = new Set((members || []).map(e => String(e).trim().toLowerCase()));
  const selectedMembers = backup.members.filter(m => chosenSet.has(m.email));
  if (selectedMembers.length) {
    let done = 0;
    onProgress?.({ stage: 'members', done: 0, total: selectedMembers.length });
    for (const chunk of chunksOf(selectedMembers, LIMITS.batch)) {
      if (signal?.aborted) return stopWith('aborted', signal.reason ?? new DOMException('Aborted', 'AbortError'));
      try {
        const r = await store.importMembers(chunk);
        result.members.added += r.added;
        result.members.skipped += r.skipped;
      } catch (e) {
        const reason = stopReason(e);
        if (reason) return stopWith(reason, e);
        result.members.failed += chunk.length;
        result.failures.push({ kind: 'members', title: '成員名單', what: friendlyError(e) });
      }
      done += chunk.length;
      onProgress?.({ stage: 'members', done, total: selectedMembers.length });
    }
  }

  // 4. Log
  if (backup.log.length) {
    let done = 0;
    onProgress?.({ stage: 'log', done: 0, total: backup.log.length });
    for (const chunk of chunksOf(backup.log, LIMITS.batch)) {
      if (signal?.aborted) return stopWith('aborted', signal.reason ?? new DOMException('Aborted', 'AbortError'));
      try {
        const r = await store.importLog(chunk);
        result.log.added += r.added;
        result.log.skipped += r.skipped;
      } catch (e) {
        const reason = stopReason(e);
        if (reason) return stopWith(reason, e);
        result.log.failed += chunk.length;
        result.failures.push({ kind: 'log', title: '使用紀錄', what: friendlyError(e) });
      }
      done += chunk.length;
      onProgress?.({ stage: 'log', done, total: backup.log.length });
    }
  }

  // 5. Log the restore action itself (best effort)
  try {
    await store.logBackup({
      kind: 'restore',
      counts: { songs: result.songs.added, weeks: result.weeks.added, members: result.members.added },
    });
  } catch { /* ignore */ }

  return result;
}

/**
 * Compare an opened backup against what is currently in `store`.
 * Returns how many items from the backup are still missing: { songs, pages, weeks, members, log }.
 */
export async function verifyRestore(store, backup) {
  const [current, currentLog] = await Promise.all([store.exportData(), readAllLog(store)]);

  const songPages = new Map((current.songs || []).map(s => [s.id, new Set(s.pages || [])]));
  let missingSongs = 0, missingPages = 0;
  for (const song of backup.songs) {
    const have = songPages.get(song.id);
    if (!have) {
      missingSongs++;
      missingPages += song.originalEntries.length;
    } else {
      for (const orig of song.originalEntries) {
        if (!have.has(orig.page)) missingPages++;
      }
    }
  }

  const liveDates = new Set();
  const removedWeeks = new Set();
  for (const w of current.weeks || []) {
    if (w.removedAt) removedWeeks.add(`${w.date}\t${w.removedAt}`);
    else liveDates.add(w.date);
  }
  let missingWeeks = 0;
  for (const w of backup.weeks) {
    if (w.removedAt) {
      if (!removedWeeks.has(`${w.date}\t${w.removedAt}`)) missingWeeks++;
    } else if (!liveDates.has(w.date)) {
      missingWeeks++;
    }
  }

  const haveMembers = new Set((current.members || []).map(m => String(m.email || '').trim().toLowerCase()));
  let missingMembers = 0;
  for (const m of backup.members) {
    if (!haveMembers.has(m.email)) missingMembers++;
  }

  const haveLog = new Set(currentLog.map(logKey));
  let missingLog = 0;
  for (const e of backup.log) {
    if (!haveLog.has(logKey(e))) missingLog++;
  }

  return {
    songs: missingSongs,
    pages: missingPages,
    weeks: missingWeeks,
    members: missingMembers,
    log: missingLog,
  };
}
