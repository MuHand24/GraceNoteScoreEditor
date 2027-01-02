// Router, session and the shell (top bar, bottom tabs on phones, page).
import config from './config.js';
import { createStore } from './data/store.js';
import { h, icon, replace } from './ui/dom.js';
import { toast, closeOverlays, confirmDialog, errorText } from './ui/widgets.js';
import { entryNumber } from './ui/logic.js';
import * as login from './ui/login.js';
import * as importPage from './ui/import.js';
import * as editor from './ui/editor.js';
import * as week from './ui/week.js';
import * as exporter from './ui/export.js';
import * as library from './ui/library.js';
import * as members from './ui/members.js';
import * as review from './ui/review.js';
import { can, canReview } from './data/permissions.js';
import * as reader from './ui/read.js';

// in the order of the menu; `perm`, `roles` and `when` say for whom; `admin` ones are links in the top bar on phones; `hidden` routes are not in it, `bare` pages lay out their own width
const ROUTES = {
  week: { page: week, label: '歌單', icon: 'calendar' },
  edit: { page: editor, label: '編輯', icon: 'music', perm: 'edit' },
  export: { page: exporter, label: '匯出', icon: 'pdf' },
  library: { page: library, label: '總庫', icon: 'library' },
  import: { page: importPage, label: '匯入', icon: 'upload', perm: 'import' },
  members: { page: members, label: '成員', icon: 'people', roles: ['admin'], shared: true, admin: true },
  review: { page: review, label: '刪除審核', short: '審核', icon: 'trash', when: canReview, admin: true },
  read: { page: reader, label: '看譜', hidden: true, bare: true },
};

const root = document.getElementById('app');
const store = createStore(config);
let current = null, currentHash = null, sequence = 0, main = null;
// each history entry is numbered, so that a refused move can be walked back
let currentIndex = -1, before = null, asking = null, returning = false;
let stale = false; // the menu is older than what the person may do now
let account = null; // who was signed in last: the import queue is theirs

const ctx = {
  store, config,
  get user() { return store.user; },
  go(hash) { if (location.hash === hash) route(); else location.hash = hash; },
  /** Another address for the screen being opened, without an entry that Back would be sent on from again. */
  replace(hash) {
    // the screen just left already has that address: go back to its entry, so there are not two alike
    if (before?.hash === hash && currentIndex === before.index + 1) history.back();
    else { history.replaceState(history.state, '', hash); route(); }
  },
  /** Show an error; a lost session goes back to the login page. */
  fail(e, what) {
    console.error(e);
    if (e?.code === 'auth') { showLogin(errorText(e)); return; }
    toast(what ? `${what}：${errorText(e)}` : errorText(e), 'error');
  },
  signedIn() {
    // an expired session keeps the queue for the same person, never for another one
    const email = store.user?.email;
    if (account !== null && account !== email) importPage.clear();
    account = email;
    shell(); route(); store.warm?.();
  },
};
// not over unsaved edits: they stay on screen to be downloaded, and saving leads to the login page
store.onExpired?.(e => { if (main && !current?.dirty?.()) showLogin(errorText(e)); });

const allowed = name => {
  const r = ROUTES[name];
  return r && (!r.roles || r.roles.includes(store.user?.role)) && (!r.perm || can(store.user, r.perm)) && (!r.when || r.when(store));
};

/** An admin has changed what this person may do: the menu and the screen follow, but never over unsaved work. */
store.onChange?.(names => {
  if (!main) return;
  if (names.includes('removed')) countWaiting();
  if (!names.includes('user')) return;
  stale = true;
  // imports would go on behind a page that can no longer be opened
  let dropped = false;
  if (!can(store.user, 'import')) { dropped = importPage.unsaved(); importPage.clear(); }
  const also = dropped ? '。匯入已停止，還沒存好的樂譜沒有存進總庫' : '';
  if (asking || current?.dirty?.()) return toast(`你的權限有變動，離開這個畫面後會更新${also}`, 'error');
  toast(`你的權限有變動，畫面已更新${also}`, dropped ? 'error' : '');
  route();
});

function parse() {
  const [path, query] = location.hash.replace(/^#\/?/, '').split('?');
  const [name, id] = path.split('/');
  return { name, id: id ? decodeURIComponent(id) : null, query: new URLSearchParams(query) };
}

const toneLabel = () => globalThis.tone?.night ? '淺色' : '深色'; // the one you switch to

function shell() {
  const shown = Object.entries(ROUTES).filter(([name, r]) => !r.hidden && allowed(name) && (!r.shared || store.capabilities.shared));
  const link = ([name, r]) => h('a', { href: `#/${name}`, class: r.admin ? 'adm' : null, 'data-route': name }, icon(r.icon), r.label, name === 'review' && waiting());
  const waiting = () => h('span', { class: 'waiting', hidden: true });
  stale = false;
  main = h('main', { id: 'main', tabindex: '-1' });
  replace(root,
    h('header', { class: 'top' }, h('div', { class: 'container' },
      h('a', { class: 'mark', href: '#/week' }, 'Grace Note'),
      h('nav', { class: 'nav', 'aria-label': '主選單' }, shown.map(link)),
      h('div', { class: 'end' },
        // phones: the admin's pages are not among the tabs
        shown.filter(([, r]) => r.admin).map(([name, r]) => h('a', { class: 'btn plain adm-link', href: `#/${name}`, 'data-route': name, 'aria-label': r.short && r.label }, r.short ?? r.label, name === 'review' && waiting())),
        h('button', { type: 'button', class: 'btn plain', onclick: e => { globalThis.tone?.toggle(); e.currentTarget.textContent = toneLabel(); } }, toneLabel()),
        store.capabilities.shared && h('button', { type: 'button', class: 'btn plain', onclick: signOut }, '登出')))),
    !store.capabilities.shared && h('p', { class: 'local-note' }, '單機模式：資料只存在這個瀏覽器裡。'),
    main);
}

/** How many songs wait in 刪除審核, beside its links. */
async function countWaiting() {
  if (!canReview(store)) return;
  let n;
  try { n = (await store.listRemoved()).length; } catch { return; } // the page itself says what is wrong
  for (const mark of root.querySelectorAll('.waiting')) {
    mark.hidden = !n;
    replace(mark, String(n), h('span', { class: 'sr' }, ' 首等待確認'));
    const link = mark.closest('a');
    if (link.classList.contains('adm-link')) link.setAttribute('aria-label', n ? `${ROUTES.review.label}，${n} 首等待確認` : ROUTES.review.label);
  }
}

/** Where an address leads that this person may not open. */
function instead(name, id, query) {
  if (name === 'edit' && id) return `#/read/${encodeURIComponent(id)}${query.get('week') ? `?week=${encodeURIComponent(query.get('week'))}` : ''}`;
  return name === 'import' || name === 'edit' ? '#/library' : '#/week';
}

/** Phones hide the bars on the screens that have their own. */
function screen(reading, editing) {
  document.body.classList.toggle('reading', reading);
  document.body.classList.toggle('editing', editing);
}

async function signOut() {
  if (asking || current?.leave && !await mayLeave()) return;
  if (importPage.unsaved() && !await confirmDialog('還有匯入沒有存好', '登出後，處理中和還沒存進總庫的樂譜都會丟掉。', { ok: '丟掉並登出', cancel: '留在這裡', danger: true })) return;
  importPage.clear();
  account = null;
  await store.signOut();
  window.google?.accounts?.id?.disableAutoSelect();
  showLogin();
}

function showLogin(message) {
  sequence++;
  current?.destroy?.();
  current = null;
  main = null;
  // nothing of the shell that is gone is waited for or walked back to
  currentHash = before = asking = null;
  returning = false;
  closeOverlays();
  screen(false, false);
  login.show(root, ctx, { message });
}

/** The number of the history entry now open; a new one is given the number after `last`. */
function numberEntry(last) {
  const i = entryNumber(history.state?.i, last);
  if (history.state?.i !== i) history.replaceState({ i }, '');
  return i;
}

/**
 * Ask the screen whether it may be left, one question at a time. False when the person stays (the address is
 * put back) or when the login page has taken the shell away meanwhile.
 */
async function mayLeave() {
  const shellAsked = main, question = asking = { newest: numberEntry(currentIndex) };
  let leaving = false;
  try { leaving = await current.leave(); } finally { if (asking === question) asking = null; }
  if (main !== shellAsked) return false;
  if (!leaving) stayPut();
  return leaving;
}

/** Return to the entry of the screen that stays, leaving the list of entries as it was. */
function stayPut() {
  if (location.hash === currentHash) return;
  const steps = currentIndex - history.state.i;
  if (!steps) return history.replaceState(history.state, '', currentHash);
  returning = true;
  history.go(steps);
}

async function route() {
  // while the question is on screen, further moves wait for its answer
  if (!main || asking) return;
  if (current?.leave && location.hash !== currentHash && !await mayLeave()) return;
  let { name, id, query } = parse();
  if (!allowed(name) || name === 'read' && !id) {
    history.replaceState(history.state, '', instead(name, id, query));
    ({ name, id, query } = parse());
  }
  if (stale) shell();
  if (location.hash !== currentHash) before = { hash: currentHash, index: currentIndex };
  currentIndex = numberEntry(currentIndex);
  const turn = ++sequence;
  current?.destroy?.();
  current = null;
  currentHash = location.hash;
  closeOverlays();
  const inMenu = name !== 'read' ? name : query.get('from') === 'review' && allowed('review') ? 'review' : query.get('week') ? 'week' : 'library';
  for (const a of root.querySelectorAll('[data-route]')) {
    if (a.dataset.route === inMenu) a.setAttribute('aria-current', 'page');
    else a.removeAttribute('aria-current');
  }
  countWaiting();
  screen(name === 'read', name === 'edit' && !!id);
  // a page whose data is cached is complete before the next paint: only a slow one says it is loading
  const holder = h('div', { class: `page p-${name}${ROUTES[name].bare ? '' : ' view container'}` });
  replace(main, holder);
  const slow = setTimeout(() => { if (!holder.firstChild) holder.append(h('p', { class: 'busy', role: 'status' }, '載入中…')); }, 150);
  document.title = `${ROUTES[name].label}，Grace Note`;
  window.scrollTo(0, 0);
  try {
    const page = await ROUTES[name].page.show(holder, ctx, { id, query });
    if (turn !== sequence) page?.destroy?.();
    else current = page ?? null;
  } catch (e) {
    if (turn !== sequence) return;
    // the menu is the way out of a screen that did not load
    screen(false, false);
    holder.classList.add('view', 'container');
    replace(holder, h('div', { class: 'error-panel' }, h('p', null, errorText(e)),
      h('button', { type: 'button', class: 'btn', onclick: () => route() }, '再試一次')));
    ctx.fail(e);
  } finally {
    clearTimeout(slow);
  }
}

async function start() {
  // every entry is numbered as it comes, those of the login page too, or walking back could leave the app
  currentIndex = numberEntry(currentIndex);
  addEventListener('hashchange', () => {
    // walking back to the screen that stayed: it is there already
    const back = returning && location.hash === currentHash;
    returning = false;
    if (!main) currentIndex = numberEntry(currentIndex);
    else if (asking) asking.newest = numberEntry(asking.newest); // a link used while a save runs
    else if (!back) route();
  });
  addEventListener('beforeunload', e => { if (current?.dirty?.() || importPage.unsaved()) { e.preventDefault(); e.returnValue = ''; } });
  // a file dropped outside the drop area must not make the browser leave the page
  for (const type of ['dragover', 'drop']) addEventListener(type, e => { if (e.dataTransfer?.types.includes('Files')) e.preventDefault(); });
  try {
    if (await store.restore()) ctx.signedIn();
    else showLogin();
  } catch (e) {
    replace(root, h('div', { class: 'error-panel' }, h('p', null, errorText(e)),
      h('button', { type: 'button', class: 'btn', onclick: () => location.reload() }, '再試一次'),
      h('button', { type: 'button', class: 'btn', onclick: async () => { await store.signOut(); showLogin(); } }, '重新登入')));
  }
}

start();
