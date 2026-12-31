// Router, session and the shell (top bar, bottom tabs on phones, page).
import config from './config.js';
import { createStore } from './data/store.js';
import { h, icon, replace } from './ui/dom.js';
import { toast, closeOverlays, errorText } from './ui/widgets.js';
import * as login from './ui/login.js';
import * as importPage from './ui/import.js';
import * as editor from './ui/editor.js';
import * as week from './ui/week.js';
import * as exporter from './ui/export.js';
import * as library from './ui/library.js';
import * as members from './ui/members.js';
import * as reader from './ui/read.js';

// in the order of the menu; `hidden` routes are not in it, `bare` pages lay out their own width
const ROUTES = {
  week: { page: week, label: '歌單', icon: 'calendar' },
  edit: { page: editor, label: '編輯', icon: 'music' },
  export: { page: exporter, label: '匯出', icon: 'pdf' },
  library: { page: library, label: '總庫', icon: 'library' },
  import: { page: importPage, label: '匯入', icon: 'upload' },
  members: { page: members, label: '成員', icon: 'people', roles: ['admin'], shared: true },
  read: { page: reader, label: '看譜', hidden: true, bare: true },
};

const root = document.getElementById('app');
const store = createStore(config);
let current = null, currentHash = null, sequence = 0, main = null;

const ctx = {
  store, config,
  get user() { return store.user; },
  go(hash) { if (location.hash === hash) route(); else location.hash = hash; },
  /** Show an error; a lost session goes back to the login page. */
  fail(e, what) {
    console.error(e);
    if (e?.code === 'auth') { showLogin(errorText(e)); return; }
    toast(what ? `${what}：${errorText(e)}` : errorText(e), 'error');
  },
  signedIn() { shell(); route(); store.warm?.(); },
};
// not over unsaved edits: they stay on screen to be downloaded, and saving leads to the login page
store.onExpired?.(e => { if (main && !current?.dirty?.()) showLogin(errorText(e)); });

const allowed = name => {
  const r = ROUTES[name];
  return r && (!r.roles || r.roles.includes(store.user?.role));
};

function parse() {
  const [path, query] = location.hash.replace(/^#\/?/, '').split('?');
  const [name, id] = path.split('/');
  return { name, id: id ? decodeURIComponent(id) : null, query: new URLSearchParams(query) };
}

const toneLabel = () => globalThis.tone?.night ? '淺色' : '深色'; // the one you switch to

function shell() {
  const shown = Object.entries(ROUTES).filter(([name, r]) => !r.hidden && allowed(name) && (!r.shared || store.capabilities.shared));
  const link = ([name, r]) => h('a', { href: `#/${name}`, class: name === 'members' ? 'adm' : null, 'data-route': name }, icon(r.icon), r.label);
  main = h('main', { id: 'main', tabindex: '-1' });
  replace(root,
    h('header', { class: 'top' }, h('div', { class: 'container' },
      h('a', { class: 'mark', href: '#/week' }, 'Grace Note'),
      h('nav', { class: 'nav', 'aria-label': '主選單' }, shown.map(link)),
      h('div', { class: 'end' },
        // phones: 成員 is not among the tabs
        shown.some(([name]) => name === 'members') && h('a', { class: 'btn plain adm-link', href: '#/members', 'data-route': 'members' }, ROUTES.members.label),
        h('button', { type: 'button', class: 'btn plain', onclick: e => { globalThis.tone?.toggle(); e.currentTarget.textContent = toneLabel(); } }, toneLabel()),
        store.capabilities.shared && h('button', { type: 'button', class: 'btn plain', onclick: signOut }, '登出')))),
    !store.capabilities.shared && h('p', { class: 'local-note' }, '單機模式：資料只存在這個瀏覽器裡。'),
    main);
}

/** Phones hide the bars on the screens that have their own. */
function screen(reading, editing) {
  document.body.classList.toggle('reading', reading);
  document.body.classList.toggle('editing', editing);
}

async function signOut() {
  if (current?.leave && !await current.leave()) return;
  await store.signOut();
  window.google?.accounts?.id?.disableAutoSelect();
  showLogin();
}

function showLogin(message) {
  sequence++;
  current?.destroy?.();
  current = null;
  main = null;
  closeOverlays();
  screen(false, false);
  login.show(root, ctx, { message });
}

async function route() {
  if (!main) return;
  if (current?.leave && location.hash !== currentHash && !await current.leave()) {
    history.replaceState(null, '', currentHash);
    return;
  }
  let { name, id, query } = parse();
  if (!allowed(name) || name === 'read' && !id) {
    name = 'week'; id = null; query = new URLSearchParams();
    history.replaceState(null, '', '#/week');
  }
  const turn = ++sequence;
  current?.destroy?.();
  current = null;
  currentHash = location.hash;
  closeOverlays();
  const inMenu = name !== 'read' ? name : query.get('week') ? 'week' : 'library';
  for (const a of root.querySelectorAll('[data-route]')) {
    if (a.dataset.route === inMenu) a.setAttribute('aria-current', 'page');
    else a.removeAttribute('aria-current');
  }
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
  addEventListener('hashchange', route);
  addEventListener('beforeunload', e => { if (current?.dirty?.()) { e.preventDefault(); e.returnValue = ''; } });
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
