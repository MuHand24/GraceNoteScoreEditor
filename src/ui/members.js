// 成員 (admin only).
import { h, replace } from './dom.js';
import { field, select, busy, confirmDialog, toast, empty, whenCalm, keepPlace } from './widgets.js';

const ROLES = [['member', '敬拜團成員'], ['admin', '管理員']];
const ABOUT = { member: '匯入、編輯樂譜、排歌單、AI 檢查和匯出。', admin: '敬拜團成員的所有功能，再加上管理成員名單。' };

export async function show(el, ctx) {
  if (!ctx.store.capabilities.shared) {
    replace(el, h('div', { class: 'head' }, h('h1', null, '成員')), empty('單機模式沒有成員管理。設定好後端之後，這裡可以加入敬拜團成員。'));
    return;
  }
  let ready = false;
  const calm = whenCalm(el, refresh, () => !ready);
  const off = ctx.store.onChange?.(names => { if (names.includes('members')) calm.run(); });
  const stop = () => { calm.stop(); off?.(); };
  let people;
  try { people = await ctx.store.listMembers(); } catch (e) { stop(); throw e; }
  const list = h('section', { class: 'member-list', 'aria-label': '成員名單' });

  const reload = async () => { people = await ctx.store.listMembers(); draw(); };
  async function refresh() {
    let next;
    try { next = await ctx.store.listMembers(); } catch { return; }
    if (calm.blocked()) return calm.run();
    if (JSON.stringify(next) === JSON.stringify(people)) return;
    people = next;
    keepPlace(list, draw);
  }
  const save = async (member, done) => {
    try { await ctx.store.saveMember(member); toast(done); await reload(); return true; }
    catch (e) { ctx.fail(e); draw(); return false; }
  };

  function draw() {
    if (!people.length) { replace(list, empty('名單是空的。')); return; }
    replace(list, h('table', null,
      h('thead', null, h('tr', null, h('th', { scope: 'col' }, 'Email'), h('th', { scope: 'col' }, '權限'), h('th', null, h('span', { class: 'sr' }, '操作')))),
      h('tbody', null, people.map(p => {
        const mine = p.email === ctx.user.email;
        const role = select(ROLES, p.role, { 'aria-label': `${p.email} 的權限`, disabled: mine });
        role.addEventListener('change', () => { role.disabled = true; save({ email: p.email, role: role.value }, '權限已更新'); });
        return h('tr', null,
          h('th', { scope: 'row' }, p.email), h('td', null, role),
          h('td', { class: 'end' }, mine ? h('span', { class: 'quiet' }, '你') : h('button', { type: 'button', class: 'link danger', 'aria-label': `移除 ${p.email}`, onclick: async e => {
            const b = e.currentTarget;
            if (!await confirmDialog('移除成員？', `${p.email} 之後就不能登入。`, { ok: '移除', danger: true })) return;
            busy(b, async () => {
              try { await ctx.store.removeMember(p.email); toast('已移除'); await reload(); } catch (err) { ctx.fail(err); }
            });
          } }, '移除')));
      }))));
  }

  const mail = h('input', { type: 'email', placeholder: 'name@example.com', autocomplete: 'off' });
  const role = select(ROLES, 'member');
  const add = () => {
    const email = mail.value.trim().toLowerCase();
    if (!email || !mail.checkValidity()) return toast('請輸入正確的 email', 'error');
    if (people.some(p => p.email === email)) return toast('名單上已經有這個 email', 'error');
    busy(submit, async () => { if (await save({ email, role: role.value }, '已加入')) mail.value = ''; });
  };
  const submit = h('button', { type: 'submit', class: 'btn main' }, '加入成員');
  // Enter in a field submits; the address is checked in add()
  const form = h('form', { class: 'member-form', 'aria-label': '加入成員', novalidate: true, onsubmit: e => { e.preventDefault(); add(); } },
    field('Google 帳號的 email', mail), field('權限', role), submit);

  replace(el,
    h('div', { class: 'head' }, h('h1', null, '成員'), h('p', { class: 'quiet' }, '只有名單上的 Google 帳號可以進來。')),
    form,
    h('div', { class: 'member-about' }, ROLES.map(([value, label]) => h('p', { class: 'quiet' }, `${label}：${ABOUT[value]}`))),
    list);
  draw();
  ready = true;
  return { destroy: stop };
}
