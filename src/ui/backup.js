// 備份和搬移 (admin only): download a standalone ZIP backup, inspect and restore one, and guide moving accounts.
import { h, replace } from './dom.js';
import { button, primary, confirmDialog, toast, errorText } from './widgets.js';
import { downloadBlob } from '../view/pdf.js';
import { whenText } from './review.js';
import { makeBackup, openBackup, restoreBackup, verifyRestore } from '../data/backup.js';

const GB = 1024 ** 3;

function formatGb(bytes) {
  const gb = bytes / GB;
  if (gb <= 0) return '0';
  if (gb < 0.01) return '不到 0.01';
  return gb >= 10 ? gb.toFixed(1).replace(/\.0$/, '') : gb.toFixed(2).replace(/\.?0+$/, '');
}

function backupProgressText({ stage, done, total }) {
  if (stage === 'export') return '正在讀取資料庫目錄…';
  if (stage === 'log') return `正在讀取使用紀錄（已讀 ${done} 筆）…`;
  if (stage === 'songs') return `正在讀取樂譜：第 ${done}／${total} 首`;
  if (stage === 'pack') return '正在打包備份檔…';
  return '備份進行中…';
}

function restoreProgressText({ stage, done, total }) {
  if (stage === 'check') return '正在檢查目前資料庫…';
  if (stage === 'songs') return `正在還原樂譜：第 ${done}／${total} 首`;
  if (stage === 'weeks') return `正在還原歌單：第 ${done}／${total} 份`;
  if (stage === 'members') return `正在還原成員：第 ${done}／${total} 位`;
  if (stage === 'log') return `正在還原紀錄：第 ${done}／${total} 筆`;
  return '還原進行中…';
}

function formatCounts(c) {
  return `${c.songs} 首歌、${c.originals} 張原圖、${c.weeks} 份歌單、${c.members} 位成員、${c.log} 筆紀錄`;
}

function formatMissing(m) {
  const parts = [
    m.songs && `${m.songs} 首歌`,
    m.pages && `${m.pages} 張原圖`,
    m.weeks && `${m.weeks} 份歌單`,
    m.members && `${m.members} 位成員`,
    m.log && `${m.log} 筆紀錄`,
  ].filter(Boolean);
  return parts.length ? `目前這個帳號還缺：${parts.join('、')}` : '目前這個帳號已經包含這份備份裡的所有資料。';
}

function formatRestoreLine(label, stats) {
  const parts = [];
  if (stats.added) parts.push(`新增 ${stats.added}`);
  if (stats.skipped) parts.push(`略過 ${stats.skipped}`);
  if (stats.failed) parts.push(`失敗 ${stats.failed}`);
  return `${label}：${parts.length ? parts.join('、') : '無變動'}`;
}

export async function show(el, ctx) {
  let gone = false;
  let task = null; // { kind: 'backup' | 'restore', abort: AbortController }
  let currentData = await ctx.store.exportData();

  const storageBox = h('div');
  const backupBar = h('div', { class: 'backup-bar' });
  const backupResult = h('div');
  const restoreArea = h('div');
  const restoreProgress = h('div', { class: 'backup-bar' });
  const restoreResult = h('div');

  let opened = null; // { backup, missing, selected: Set<string> }

  function renderStorage() {
    const s = currentData?.storage;
    if (!s) { replace(storageBox); return; }
    const usedText = formatGb(s.used);
    if (s.limit == null) {
      replace(storageBox, h('div', { class: 'backup-storage' },
        h('p', null, `雲端硬碟已用 ${usedText} GB`)));
      return;
    }
    const ratio = s.used / s.limit;
    const pct = Math.min(100, Math.round(ratio * 100));
    const urgent = ratio >= 0.95;
    const warning = ratio >= 0.8;
    replace(storageBox, h('div', { class: `backup-storage${urgent ? ' urgent' : ''}` },
      h('p', null, `雲端硬碟已用 ${usedText} GB，共 ${formatGb(s.limit)} GB（${pct}%）`),
      urgent && h('p', { class: 'warn', role: 'alert' }, '空間幾乎已用滿（超過 95%），隨時可能無法存檔。請立刻下載備份並搬到另一個 Google 帳號。'),
      !urgent && warning && h('p', { class: 'warn' }, '空間已使用超過 80%，建議先下載備份並準備搬到另一個 Google 帳號。')));
  }

  /* ---------- 備份 ---------- */

  const startBackupBtn = primary('下載備份', 'down', runBackup);
  const backupStatus = h('span', { class: 'quiet', role: 'status' });
  const stopBackupBtn = button('停止', () => task?.kind === 'backup' && task.abort.abort(), { hidden: true });

  function updateControls() {
    const busy = !!task;
    startBackupBtn.disabled = busy;
    pickFileBtn.disabled = busy;
    if (startRestoreBtn) startRestoreBtn.disabled = busy;
  }

  async function runBackup() {
    if (task) return;
    const abort = new AbortController();
    task = { kind: 'backup', abort };
    replace(backupResult);
    stopBackupBtn.hidden = false;
    backupStatus.textContent = '準備備份…';
    updateControls();
    try {
      const res = await makeBackup(ctx.store, {
        signal: abort.signal,
        onProgress: p => { if (!gone) backupStatus.textContent = backupProgressText(p); },
      });
      if (gone) return;
      downloadBlob(res.blob, res.name);
      backupStatus.textContent = '';
      replace(backupResult,
        h('p', { role: 'status' }, `已完成備份並下載：${formatCounts(res.counts)}。`),
        res.problems.length > 0 && h('div', { class: 'warn' },
          h('p', null, `有 ${res.problems.length} 首歌沒有讀到，未放進備份檔：`),
          h('ul', { class: 'plain-list' }, res.problems.map(p => h('li', null, `${p.title}：${p.what}`)))));
      toast('備份檔已下載');
    } catch (e) {
      if (gone) return;
      backupStatus.textContent = '';
      if (abort.signal.aborted || e?.name === 'AbortError') {
        replace(backupResult, h('p', { class: 'quiet', role: 'status' }, '備份已停止。'));
      } else {
        ctx.fail(e, '備份沒有完成');
      }
    } finally {
      if (task?.abort === abort) task = null;
      stopBackupBtn.hidden = true;
      updateControls();
    }
  }

  replace(backupBar, startBackupBtn, backupStatus, stopBackupBtn);

  /* ---------- 還原 ---------- */

  let startRestoreBtn = null;
  const restoreStatus = h('span', { class: 'quiet', role: 'status' });
  const stopRestoreBtn = button('停止', () => task?.kind === 'restore' && task.abort.abort(), { hidden: true });
  replace(restoreProgress, restoreStatus, stopRestoreBtn);

  const fileInput = h('input', {
    type: 'file',
    accept: '.zip,application/zip',
    hidden: true,
    onchange: () => {
      const file = fileInput.files?.[0];
      fileInput.value = '';
      if (file) inspectFile(file);
    },
  });
  const pickFileBtn = button('選擇備份檔', () => fileInput.click());

  async function inspectFile(file) {
    if (task) return;
    opened = null;
    startRestoreBtn = null;
    replace(restoreResult);
    restoreStatus.textContent = '';
    replace(restoreArea, h('p', { class: 'quiet', role: 'status' }, '正在檢查備份檔…'));
    try {
      const backup = await openBackup(file);
      if (gone) return;
      const missing = await verifyRestore(ctx.store, backup);
      if (gone) return;
      opened = { backup, missing, selected: new Set() }; // none ticked at first
      renderOpened();
    } catch (e) {
      if (gone) return;
      replace(restoreArea, h('p', { class: 'warn', role: 'alert' }, `無法開啟備份檔：${errorText(e)}`));
      toast(`無法開啟備份檔：${errorText(e)}`, 'error');
    }
  }

  function renderOpened() {
    if (!opened) { replace(restoreArea); return; }
    const { backup, missing, selected } = opened;
    const dateStr = whenText(backup.manifest.at) || backup.manifest.at || '未知時間';
    const members = backup.members;
    const checkboxes = [];

    const allBtn = button('全選', () => {
      const tickAll = selected.size < members.length;
      selected.clear();
      if (tickAll) for (const m of members) selected.add(m.email);
      for (let i = 0; i < members.length; i++) checkboxes[i].checked = tickAll;
      allBtn.textContent = tickAll ? '取消全選' : '全選';
    }, { class: 'small' });

    const memberRows = members.map(m => {
      const input = h('input', {
        type: 'checkbox',
        checked: selected.has(m.email),
        onchange: () => {
          if (input.checked) selected.add(m.email);
          else selected.delete(m.email);
          allBtn.textContent = selected.size === members.length && members.length > 0 ? '取消全選' : '全選';
        },
      });
      checkboxes.push(input);
      const labelText = m.name ? `${m.name}（${m.email}）` : m.email;
      return h('label', { class: 'check' }, input,
        h('span', null, labelText, m.role === 'admin' && h('strong', { class: 'small' }, '（管理員）')));
    });

    startRestoreBtn = primary('開始還原', null, () => confirmAndRestore());
    startRestoreBtn.disabled = !!task;

    replace(restoreArea,
      h('div', { class: 'stack' },
        h('p', null, `備份時間：${dateStr}`),
        h('p', null, `檔案內容：${formatCounts(backup.counts)}。`),
        h('p', { class: 'quiet' }, formatMissing(missing)),
        backup.problems.length > 0 && h('div', { class: 'warn' },
          h('p', null, '這個備份檔有以下異常，仍可嘗試還原其餘正常的資料：'),
          h('ul', { class: 'plain-list' }, backup.problems.map(p => h('li', null, p)))),
        members.length > 0 && h('div', null,
          h('div', { class: 'backup-bar' },
            h('strong', null, '要一併加入的成員（預設都不勾選）'),
            allBtn),
          h('div', { class: 'backup-members', role: 'group', 'aria-label': '要加入的成員' }, memberRows)),
        h('div', { class: 'backup-bar' }, startRestoreBtn)));
  }

  async function confirmAndRestore() {
    if (!opened || task) return;
    const picked = [...opened.selected];
    const memberNote = picked.length
      ? `同時會加入你勾選的 ${picked.length} 位成員（已經在名單上的人會略過）。`
      : '你沒有勾選成員，這次不會加入新成員。';
    const ok = await confirmDialog(
      '開始還原備份？',
      `還原只會補上目前缺少的資料，永遠不會覆蓋或刪除現有的樂譜、歌單、成員或紀錄。${memberNote}`,
      { ok: '開始還原' },
    );
    if (!ok || gone) return;
    await runRestore();
  }

  async function runRestore() {
    if (!opened || task) return;
    const abort = new AbortController();
    task = { kind: 'restore', abort };
    replace(restoreResult);
    stopRestoreBtn.hidden = false;
    restoreStatus.textContent = '準備還原…';
    updateControls();
    try {
      const res = await restoreBackup(ctx.store, opened.backup, {
        members: [...opened.selected],
        signal: abort.signal,
        onProgress: p => { if (!gone) restoreStatus.textContent = restoreProgressText(p); },
      });
      if (gone) return;
      restoreStatus.textContent = '';

      if (res.stopped === 'auth') {
        ctx.fail(res.error);
        return;
      }
      if (res.stopped === 'forbidden') {
        ctx.fail(res.error, '還原已停止');
      }

      const stopNote = res.stopped === 'aborted'
        ? '已停止還原；已經寫入的資料會保留，隨時可以再試一次補完。'
        : res.stopped === 'quota'
          ? '雲端硬碟空間已滿，還原已停止；已經寫入的資料會保留。'
          : res.stopped === 'forbidden'
            ? '因為沒有管理員權限，還原已停止。'
            : null;

      const summary = [
        formatRestoreLine('樂譜', res.songs),
        formatRestoreLine('原圖', res.originals),
        formatRestoreLine('歌單', res.weeks),
        formatRestoreLine('成員', res.members),
        formatRestoreLine('紀錄', res.log),
      ];

      const needRetry = res.failures.length > 0 || (res.stopped && res.stopped !== 'auth' && res.stopped !== 'forbidden');

      replace(restoreResult,
        h('div', { class: 'stack', role: 'status' },
          stopNote ? h('p', { class: 'warn' }, stopNote) : h('p', null, '還原已完成。'),
          h('ul', { class: 'plain-list' }, summary.map(line => h('li', null, line))),
          res.failures.length > 0 && h('div', { class: 'warn' },
            h('p', null, `以下 ${res.failures.length} 項失敗：`),
            h('ul', { class: 'plain-list' }, res.failures.map(f =>
              h('li', null, `${f.title}${f.page !== undefined ? `（第 ${f.page + 1} 頁原圖）` : ''}：${f.what}`)))),
          needRetry && h('div', { class: 'backup-bar' },
            button('再試一次', () => runRestore(), { class: 'main' }))));

      if (!res.stopped && !res.failures.length) toast('還原完成');

      // Refresh storage and missing counts
      try {
        const [freshData, freshMissing] = await Promise.all([
          ctx.store.exportData(),
          verifyRestore(ctx.store, opened.backup),
        ]);
        if (!gone && opened) {
          currentData = freshData;
          opened.missing = freshMissing;
          renderStorage();
          renderOpened();
        }
      } catch { /* keep what is shown */ }
    } catch (e) {
      if (gone) return;
      restoreStatus.textContent = '';
      ctx.fail(e, '還原沒有完成');
    } finally {
      if (task?.abort === abort) task = null;
      stopRestoreBtn.hidden = true;
      updateControls();
    }
  }

  /* ---------- 搬移說明 ---------- */

  const guide = h('section', { class: 'backup-section' },
    h('h2', null, '搬到另一個 Google 帳號'),
    h('p', { class: 'quiet' }, '原本的 Google 帳號雲端硬碟快滿了（甚至已經滿到無法存檔）時，可以照這五個步驟搬到新帳號：'),
    h('ol', { class: 'backup-steps' },
      h('li', null, '在上面按「下載備份」，把備份檔存到自己的電腦（就算雲端硬碟已滿也能下載，因為備份只讀取、不寫入）。'),
      h('li', null, '用新的 Google 帳號照 SETUP.md 建立新的 Apps Script 後端並部署。原本的 CLIENT_ID 和網站可以沿用；在新帳號的指令碼屬性填入 CLIENT_ID（與選填的 GEMINI_API_KEY），執行 setup 並取得新的 /exec 網址。'),
      h('li', null, '把新的 /exec 網址填進 src/config.js 的 apiUrl，更新網站。'),
      h('li', null, '用新的擁有者帳號登入網站，回到這個畫面選擇剛下載的備份檔並按「開始還原」（若過程中斷，再選同一個檔重跑一次就好）。'),
      h('li', null, '逐一檢查總庫樂譜、原圖、歌單、刪除審核、成員名單與使用紀錄都沒問題之後，再去刪除舊帳號裡的 GraceNoteScoreEditor 資料夾與舊的 Apps Script 專案。')));

  replace(el,
    h('div', { class: 'head' }, h('h1', null, '備份和搬移')),
    storageBox,
    h('section', { class: 'backup-section' },
      h('h2', null, '下載完整備份'),
      h('p', { class: 'quiet' }, '會把總庫與刪除待確認區裡的所有樂譜（含 MusicXML 和原圖）、所有每週歌單、成員名單與使用紀錄打包成一個 ZIP 檔。雲端硬碟已滿時也能執行。'),
      backupBar,
      backupResult,
      h('p', { class: 'warn small' }, '備份檔內含所有成員的 Email、版權樂譜、原圖與紀錄，請妥善保存在自己的電腦，不要分享或上傳到公開的地方。')),
    h('section', { class: 'backup-section' },
      h('h2', null, '從備份檔還原'),
      h('p', { class: 'quiet' }, '還原只會補上缺少的資料，不會覆蓋或刪除現有的樂譜、歌單、成員或紀錄。'),
      h('div', { class: 'backup-bar' }, fileInput, pickFileBtn),
      restoreArea,
      restoreProgress,
      restoreResult),
    guide);

  renderStorage();

  return {
    dirty: () => !!task,
    async leave() {
      if (!task) return true;
      const isB = task.kind === 'backup';
      const ok = await confirmDialog(
        isB ? '正在製作備份' : '正在還原備份',
        isB
          ? '現在離開會停止備份，不會下載備份檔。'
          : '現在離開會停止還原。已經寫入的資料會保留，之後可以再重新執行。',
        { ok: '停止並離開', cancel: '留在這裡', danger: true },
      );
      if (!ok) return false;
      task?.abort.abort();
      return true;
    },
    destroy() {
      gone = true;
      task?.abort.abort();
      task = null;
    },
  };
}
