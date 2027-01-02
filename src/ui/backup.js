// 備份和搬移 (admin only): download a standalone ZIP backup, inspect and restore one, and guide moving accounts.
import { h, replace } from './dom.js';
import { button, primary, confirmDialog, toast, errorText } from './widgets.js';
import { downloadBlob } from '../view/pdf.js';
import { whenText } from './review.js';
import { makeBackup, openBackup, restoreBackup, verifyRestore } from '../data/backup.js';

const GB = 1024 ** 3;
const GUIDE = 'https://github.com/MuHand24/GraceNoteScoreEditor/blob/main/docs/SETUP.md';

function formatGb(bytes) {
  const gb = bytes / GB;
  if (gb <= 0) return ' 0 GB';
  if (gb < 0.01) return '不到 0.01 GB';
  return ` ${gb >= 10 ? gb.toFixed(1).replace(/\.0$/, '') : gb.toFixed(2).replace(/\.?0+$/, '')} GB`;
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
  return parts.length ? `這裡還沒有的：${parts.join('、')}` : '這份備份裡的資料這裡都有了。';
}

function formatRestoreLine(label, stats) {
  const parts = [];
  if (stats.added) parts.push(`新增 ${stats.added}`);
  if (stats.skipped) parts.push(`略過 ${stats.skipped}`);
  if (stats.failed) parts.push(`失敗 ${stats.failed}`);
  return `${label}：${parts.length ? parts.join('、') : '沒有'}`;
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
        h('p', null, `雲端硬碟已用${usedText}`)));
      return;
    }
    const ratio = s.used / s.limit;
    const pct = Math.min(100, Math.round(ratio * 100));
    const urgent = ratio >= 0.95;
    const warning = ratio >= 0.8;
    replace(storageBox, h('div', { class: `backup-storage${urgent ? ' urgent' : ''}` },
      h('p', null, `雲端硬碟已用${usedText}，共${formatGb(s.limit)}（${pct}%）`),
      urgent && h('p', { class: 'warn', role: 'alert' }, '空間快用完了，隨時可能存不了檔。請先下載備份，再搬到另一個帳號。'),
      !urgent && warning && h('p', { class: 'warn' }, '空間用掉八成了，可以先下載備份，準備搬到另一個帳號。')));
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
        h('p', { role: 'status' }, `已下載：${formatCounts(res.counts)}`),
        res.problems.length > 0 && h('div', { class: 'backup-problems' },
          h('p', { class: 'warn' }, `有 ${res.problems.length} 首歌沒有讀到，不在備份檔裡：`),
          h('ul', null, res.problems.map(p => h('li', null, `${p.title}：${p.what}`)))));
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
    task = { kind: 'check', abort: new AbortController() };
    updateControls();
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
      if (e?.code === 'auth') return ctx.fail(e);
      replace(restoreArea, h('p', { class: 'warn', role: 'alert' }, `這個檔案不能用：${errorText(e)}`));
    } finally {
      task = null;
      updateControls();
    }
  }

  function renderOpened() {
    if (!opened) { replace(restoreArea); return; }
    const { backup, missing, selected } = opened;
    const dateStr = whenText(backup.manifest.at) || backup.manifest.at || '未知時間';
    const members = backup.members;
    const checkboxes = [];

    const allText = () => members.length && members.every(m => selected.has(m.email)) ? '取消全選' : '全選';
    const allBtn = button(allText(), () => {
      const tickAll = selected.size < members.length;
      selected.clear();
      if (tickAll) for (const m of members) selected.add(m.email);
      for (let i = 0; i < members.length; i++) checkboxes[i].checked = tickAll;
      allBtn.textContent = allText();
    }, { class: 'small' });

    const memberRows = members.map(m => {
      const input = h('input', {
        type: 'checkbox',
        checked: selected.has(m.email),
        onchange: () => {
          if (input.checked) selected.add(m.email);
          else selected.delete(m.email);
          allBtn.textContent = allText();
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
        h('p', null, h('strong', null, `${dateStr} 的備份`)),
        h('p', null, formatCounts(backup.counts)),
        h('p', { class: 'quiet' }, formatMissing(missing)),
        backup.problems.length > 0 && h('div', { class: 'backup-problems', role: 'alert' },
          h('p', { class: 'warn' }, '這個檔案不完整，其餘的可以還原：'),
          h('ul', null, backup.problems.map(p => h('li', null, p)))),
        members.length > 0 && h('div', null,
          h('div', { class: 'backup-bar' },
            h('strong', null, '要加入的成員'),
            allBtn),
          h('div', { class: 'backup-members', role: 'group', 'aria-label': '要加入的成員' }, memberRows)),
        h('div', { class: 'backup-bar' }, startRestoreBtn)));
  }

  async function confirmAndRestore() {
    if (!opened || task) return;
    const picked = [...opened.selected];
    const memberNote = picked.length
      ? `勾選的 ${picked.length} 位成員會加入名單，可以登入。`
      : '沒有勾選成員，所以不會加入任何人。';
    const broken = opened.backup.problems.length ? '這個檔案不完整，列出的那些不會還原。' : '';
    const ok = await confirmDialog(
      '開始還原備份？',
      `${broken}只補上這裡沒有的，現有的不會改。${memberNote}`,
      { ok: '開始還原' },
    );
    if (!ok || gone) return;
    await runRestore();
  }

  async function runRestore() {
    if (!opened || task) return;
    const abort = new AbortController(), mine = opened;
    const release = () => {
      if (task?.abort !== abort) return;
      task = null;
      stopRestoreBtn.hidden = true;
      updateControls();
    };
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
      release(); // the counts below are read beside whatever comes next

      if (res.stopped === 'auth') {
        ctx.fail(res.error);
        return;
      }
      if (res.stopped === 'forbidden') {
        ctx.fail(res.error, '還原已停止');
      }

      const stopNote = res.stopped === 'aborted'
        ? '已停止。還原好的會留著，再試一次會接著補完。'
        : res.stopped === 'quota'
          ? '雲端硬碟滿了，已停止。還原好的會留著，清出空間後再試一次。'
          : res.stopped === 'forbidden'
            ? '你已經不是管理員，已停止。'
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
          stopNote ? h('p', { class: 'warn' }, stopNote) : h('p', null, '還原完成。'),
          h('ul', { class: 'backup-sums' }, summary.map(line => h('li', null, line))),
          res.failures.length > 0 && h('div', { class: 'backup-problems' },
            h('p', { class: 'warn' }, `${res.failures.length} 項沒有還原：`),
            h('ul', null, res.failures.map(f =>
              h('li', null, `${f.title}${f.page !== undefined ? `（第 ${f.page + 1} 頁原圖）` : ''}：${f.what}`)))),
          needRetry && h('div', { class: 'backup-bar' },
            button('再試一次', () => runRestore(), { class: 'main' }))));

      if (!res.stopped && !res.failures.length) toast('還原完成');

      // Refresh storage and missing counts, unless something else has begun by then
      try {
        const [freshData, freshMissing] = await Promise.all([
          ctx.store.exportData(),
          verifyRestore(ctx.store, mine.backup),
        ]);
        if (!gone && !task && opened === mine) {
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
      release();
    }
  }

  /* ---------- 搬移說明 ---------- */

  const guide = h('section', { class: 'backup-section' },
    h('h2', null, '搬到另一個 Google 帳號'),
    h('ol', { class: 'backup-steps' },
      h('li', null, '下載備份，存到自己的電腦。雲端硬碟滿了也可以下載。'),
      h('li', null, '用新帳號照 ', h('a', { href: GUIDE, target: '_blank', rel: 'noopener', 'aria-label': 'SETUP.md，在新分頁開啟' }, 'SETUP.md'), ' 的「搬到另一個 Google 帳號」建立後端，取得新網址。'),
      h('li', null, '把新網址填進 src/config.js，更新網站。'),
      h('li', null, '用新帳號登入，在這一頁選備份檔還原。中斷了就再做一次。'),
      h('li', null, '樂譜、歌單和成員都檢查過，再刪掉舊帳號裡的資料。')));

  replace(el,
    h('div', { class: 'head' }, h('h1', null, '備份和搬移')),
    storageBox,
    h('section', { class: 'backup-section' },
      h('h2', null, '備份'),
      h('p', { class: 'quiet' }, '所有樂譜、原圖、歌單、成員和使用紀錄，存成一個檔案。'),
      backupBar,
      backupResult,
      h('p', { class: 'quiet' }, '裡面有大家的 email 和版權樂譜，只放在自己的電腦，不要傳給別人。')),
    h('section', { class: 'backup-section' },
      h('h2', null, '還原'),
      h('p', { class: 'quiet' }, '只補上這裡沒有的，現有的不會改。'),
      h('div', { class: 'backup-bar' }, fileInput, pickFileBtn),
      restoreArea,
      restoreProgress,
      restoreResult),
    guide);

  renderStorage();

  return {
    dirty: () => !!task && task.kind !== 'check',
    async leave() {
      if (!task || task.kind === 'check') return true;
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
