// Router, session and the shell (icon rail + page).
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

const ROUTES = {
  import: { page: importPage, label: '匯入', icon: 'upload' },
  edit: { page: editor, label: '編輯', icon: 'music' },
  week: { page: week, label: '歌單', icon: 'calendar' },
  export: { page: exporter, label: '匯出', icon: 'pdf' },
  library: { page: library, label: '總庫', icon: 'library' },
  members: { page: members, label: '成員', icon: 'people', roles: ['admin'], shared: true },
};

const root = document.getElementById('app');
const store = createStore(config);
let current = null, currentHash = null, sequence = 0, main = null, rail = null;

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

function shell() {
  const link = (name, r) => h('a', { href: `#/${name}`, class: 'ri', 'data-route': name }, icon(r.icon, 24), r.label);
  rail = h('nav', { class: 'rail', 'aria-label': '主選單' },
    h('strong', { class: 'logo', 'aria-hidden': 'true' }, 'G', h('span', null, '.')),
    Object.entries(ROUTES).filter(([name, r]) => allowed(name) && (!r.shared || store.capabilities.shared)).map(([name, r]) => link(name, r)),
    store.capabilities.shared && h('button', { type: 'button', class: 'ri logout', onclick: signOut }, icon('logout', 24), '登出'));
  main = h('main', { id: 'main', tabindex: '-1' });
  replace(root, h('div', { class: 'shell' }, rail,
    h('div', { class: 'column' },
      !store.capabilities.shared && h('p', { class: 'local-note' }, '單機模式：資料只存在這個瀏覽器裡。'),
      main)));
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
  login.show(root, ctx, { message });
}

async function route() {
  if (!main) return;
  if (current?.leave && location.hash !== currentHash && !await current.leave()) {
    history.replaceState(null, '', currentHash);
    return;
  }
  let { name, id, query } = parse();
  if (!allowed(name)) {
    name = 'week'; id = null; query = new URLSearchParams();
    history.replaceState(null, '', '#/week');
  }
  const turn = ++sequence;
  current?.destroy?.();
  current = null;
  currentHash = location.hash;
  closeOverlays();
  for (const a of rail.querySelectorAll('a')) {
    if (a.dataset.route === name) a.setAttribute('aria-current', 'page');
    else a.removeAttribute('aria-current');
  }
  // a page whose data is cached is complete before the next paint: only a slow one says it is loading
  const holder = h('div', { class: 'page' });
  replace(main, holder);
  const slow = setTimeout(() => { if (!holder.firstChild) holder.append(h('p', { class: 'busy', role: 'status' }, '載入中…')); }, 150);
  document.title = `${ROUTES[name].label} · Grace Note`;
  window.scrollTo(0, 0);
  try {
    const page = await ROUTES[name].page.show(holder, ctx, { id, query });
    if (turn !== sequence) page?.destroy?.();
    else current = page ?? null;
  } catch (e) {
    if (turn !== sequence) return;
    replace(holder, h('div', { class: 'panel error-panel' }, h('p', null, errorText(e)),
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
    replace(root, h('div', { class: 'panel error-panel' }, h('p', null, errorText(e)),
      h('button', { type: 'button', class: 'btn', onclick: () => location.reload() }, '再試一次'),
      h('button', { type: 'button', class: 'btn', onclick: async () => { await store.signOut(); showLogin(); } }, '重新登入')));
  }
}

start();
