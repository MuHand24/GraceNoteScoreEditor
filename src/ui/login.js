// Google sign-in (shared mode only).
import { h, replace, svg, add } from './dom.js';
import { errorText } from './widgets.js';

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

function art() {
  const s = svg('svg', { 'aria-hidden': 'true', viewBox: '60 0 860 860', preserveAspectRatio: 'xMidYMid slice' },
    svg('path', { d: 'M520 250h300v340H520Z', fill: '#f9c315' }));
  for (const y of [330, 374, 418, 462, 506]) {
    add(s, [svg('path', { d: `M0 ${y}H1000`, stroke: '#6a6d78', 'stroke-width': 2 }), svg('path', { d: `M520 ${y}h300`, stroke: '#000', 'stroke-width': 2 })]);
  }
  const note = (x, y, stem, color) => add(s, [
    svg('ellipse', { cx: x, cy: y, rx: 29, ry: 20, transform: `rotate(-20 ${x} ${y})`, fill: color }),
    svg('path', { d: `M${x + (stem < 0 ? 27 : -27)} ${y}v${stem}`, stroke: color, 'stroke-width': 6 }),
  ]);
  note(160, 484, -150, '#fff'); note(270, 462, -128, '#fff'); note(380, 484, -150, '#fff');
  s.append(svg('path', { d: 'M184 334H410v24H184Z', fill: '#fff' }));
  note(610, 396, 150, '#000'); note(730, 374, 150, '#000');
  return s;
}

export function show(root, ctx, { message } = {}) {
  const status = h('p', { class: 'login-message', role: 'alert' }, message);
  const slot = h('div', { class: 'gsi' }, h('span', { class: 'busy' }, '載入登入按鈕…'));
  const retry = h('button', { type: 'button', class: 'btn', hidden: true, onclick: () => show(root, ctx) }, '再試一次');
  replace(root, h('main', { class: 'login' },
    h('section', { class: 'login-art' }, art()),
    h('section', { class: 'login-side' },
      h('h1', null, 'Grace Note', h('span', null, '.')),
      h('p', { class: 'muted' }, '敬拜團的樂譜、歌單和歌序。'),
      slot, status, retry,
      h('p', { class: 'muted small' }, '進不來的話，請管理員把你的 email 加入名單。'))));
  document.title = '登入 · Grace Note';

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
