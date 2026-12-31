// Google sign-in (shared mode only).
import { h, replace } from './dom.js';
import { errorText } from './widgets.js';
import { blankScore, newNote, setMeasure } from '../core/score.js';
import { renderScore } from '../view/staff-view.js';

const GSI = 'https://accounts.google.com/gsi/client';
let loading = null;

function loadGsi() {
  if (window.google?.accounts?.id) return Promise.resolve();
  return loading ??= new Promise((ok, no) => {
    const s = document.createElement('script');
    s.src = GSI;
    s.async = true;
    s.onload = ok;
    s.onerror = () => { loading = null; s.remove(); no(new Error('無法載入 Google 登入，請檢查網路或擋廣告外掛')); };
    document.head.append(s);
  });
}

// a made-up tune to decorate the page with: one letter per quarter note, a dot is a rest
const TUNE = ['GBDB', 'CAGE', 'DGBD', 'CBA.', 'EGAG', 'BDBG', 'ACEC', 'BAG.'];
const CHORDS = ['G', 'C', 'G', 'D', 'Em', 'G', 'Am', 'D7'];

/** The score beside the sign-in button. It is decoration: the page works without it. */
function art() {
  const host = h('div');
  try {
    let score = blankScore({ key: 'G', measures: TUNE.length * 2 });
    for (let i = 0; i < score.measures.length; i++) {
      const notes = [...TUNE[i % TUNE.length]].map(step => newNote({ p: step === '.' ? null : { step, alter: 0, oct: 'CD'.includes(step) ? 5 : 4 } }));
      score = setMeasure(score, i, { notes, chords: [{ at: 0, text: CHORDS[i % CHORDS.length] }], newSystem: i > 0 && i % 4 === 0 });
    }
    renderScore(host, score, { width: 1040, measuresPerLine: 4 });
  } catch (e) {
    console.warn(e);
    host.textContent = '';
  }
  return host;
}

export function show(root, ctx, { message } = {}) {
  const status = h('p', { class: 'login-message', role: 'alert' }, message);
  const slot = h('div', { class: 'gsi' }, h('span', { class: 'busy' }, '載入登入按鈕…'));
  const retry = h('button', { type: 'button', class: 'btn', hidden: true, onclick: () => show(root, ctx) }, '再試一次');
  replace(root, h('main', { class: 'login' },
    h('section', { class: 'login-side' },
      h('h1', null, 'Grace Note'),
      h('p', null, '敬拜團的樂譜、歌單和歌序。'),
      slot, status, retry,
      h('p', { class: 'quiet' }, '進不來的話，請管理員把你的 email 加入名單。')),
    h('section', { class: 'login-art', 'aria-hidden': 'true' }, art())));
  document.title = '登入，Grace Note';

  loadGsi().then(() => {
    if (!slot.isConnected) return;
    window.google.accounts.id.initialize({
      client_id: ctx.config.clientId,
      callback: async ({ credential }) => {
        status.textContent = '登入中…';
        try {
          await ctx.store.signIn(credential);
          ctx.signedIn();
        } catch (e) {
          status.textContent = e.code === 'forbidden'
            ? '這個 Google 帳號不在名單上。請管理員把你的 email 加入，再登入一次。'
            : `登入沒有成功：${errorText(e)}`;
        }
      },
    });
    replace(slot);
    window.google.accounts.id.renderButton(slot, { theme: 'filled_black', size: 'large', shape: 'rectangular', text: 'signin_with', locale: 'zh_TW' });
  }).catch(e => {
    replace(slot);
    status.textContent = errorText(e);
    retry.hidden = false;
  });
}
