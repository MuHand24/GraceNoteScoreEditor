// 成員 (admin only): who may come in, and what each of them may do.
import { h, replace } from './dom.js';
import { field, select, busy, confirmDialog, toast, empty, whenCalm, keepPlace } from './widgets.js';
import { PERMS, ALL_PERMS } from '../data/permissions.js';
import { memberChanges } from './turns.js';
import { nameDialog } from './name.js';

const ROLES = [['member', '敬拜團成員'], ['admin', '管理員']];

export async function show(el, ctx) {
  if (!ctx.store.capabilities.shared) {
    replace(el, h('div', { class: 'head' }, h('h1', null, '成員')), empty('單機模式沒有成員管理。設定好後端之後，這裡可以加入敬拜團成員。'));
    return;
  }
  const ticks = ctx.store.capabilities.review; // an older backend knows no permissions
  const names = ctx.store.capabilities.log; // and one before the last no names
  let ready = false;
  // after the last change what is on screen becomes what is stored, also when it failed
  const changes = memberChanges(ctx.store, async () => {
    try { people = await ctx.store.listMembers(); } catch { /* as it was */ }
    if (!changes.busy && el.isConnected) keepPlace(list, draw);
  });
  const calm = whenCalm(el, refresh, () => !ready || changes.busy);
  const off = ctx.store.onChange?.(names => { if (names.includes('members')) calm.run(); });
  const stop = () => { calm.stop(); off?.(); };
  let people;
  try { people = await ctx.store.listMembers(); } catch (e) { stop(); throw e; }
  const list = h('section', { class: 'member-list', 'aria-label': '成員名單' });

  async function refresh() {
    let next;
    try { next = await ctx.store.listMembers(); } catch { return; }
    if (calm.blocked()) return calm.run();
    if (JSON.stringify(next) === JSON.stringify(people)) return;
    people = next;
    keepPlace(list, draw);
  }
  /** -> true when it is stored */
  async function save(member, done) {
    try { if (!await changes.save(member)) return false; } catch (e) {
      // also 'conflict': the server is busy with another save
      if (member.existing && e.code === 'conflict' && /名單/.test(e.message)) toast(`沒有存到：${member.email} 已經不在名單上，可能是別的管理員移除的`, 'error');
      else ctx.fail(e);
      return false;
    }
    toast(done);
    return true;
  }

  /** The four boxes. `onPick(perms)` with all that are ticked then. */
  function boxes(perms, { disabled = false, about = false, onPick } = {}) {
    const inputs = PERMS.map(({ perm }) => h('input', { type: 'checkbox', value: perm, checked: perms.includes(perm), disabled, onchange: () => onPick?.(picked()) }));
    const picked = () => inputs.filter(i => i.checked).map(i => i.value);
    return { picked, rows: PERMS.map((p, i) => h('label', { class: 'check' }, inputs[i], h('span', null, p.label, about && h('span', { class: 'quiet member-perm-about' }, p.about)))), set: on => { for (const i of inputs) { i.checked = on || i.checked; i.disabled = on; } } };
  }

  /**
   * A change of someone on the list, with only what was changed: a page that is behind neither puts back a person another
   * admin has removed meanwhile nor undoes their change of the role. An older backend needs the role each time.
   */
  const change = (email, changed, role, done) => save({ email, ...(!names && { role }), ...changed, existing: true }, done);

  function row(p) {
    const mine = p.email === ctx.user.email, admin = p.role === 'admin';
    const role = select(ROLES, p.role, { 'aria-label': `${p.email} 的角色`, disabled: mine });
    const perms = ticks && boxes(admin ? ALL_PERMS : p.perms ?? ALL_PERMS, { disabled: mine || admin, onPick: picked => change(p.email, { perms: picked }, role.value, '權限已更新') });
    role.addEventListener('change', () => {
      if (role.value === 'admin' && perms) perms.set(true);
      change(p.email, { role: role.value }, role.value, '角色已更新');
    });
    const rename = async () => {
      const name = await nameDialog('改名字', { value: p.name, empty: true, note: `${p.email}。留白的話，就用 Google 帳號上的名字，對方下次登入時會再問一次。` });
      if (name !== undefined && name !== (p.name ?? '')) change(p.email, { name }, role.value, '名字已更新');
    };
    const tr = h('tr', null,
      h('th', { scope: 'row' }, !names ? p.email : [
        h('span', { class: 'member-name' }, p.name ? h('span', null, p.name) : h('span', { class: 'quiet' }, '還沒填名字'),
          h('button', { type: 'button', class: 'link small', 'aria-label': `改 ${p.email} 的名字`, onclick: rename }, '改名字')),
        h('span', { class: 'quiet member-mail' }, p.email)]),
      h('td', null, role),
      perms && h('td', { class: 'member-perms' }, h('div', { role: 'group', 'aria-label': `${p.email} 可以做的事` }, perms.rows,
        admin && h('p', { class: 'quiet' }, '管理員可以做所有的事'))),
      h('td', { class: 'end' }, mine ? h('span', { class: 'quiet' }, '你') : h('button', { type: 'button', class: 'link danger', 'aria-label': `移除 ${p.email}`, onclick: async e => {
        const b = e.currentTarget;
        if (!await confirmDialog('移除成員？', `${p.email} 之後就不能登入。`, { ok: '移除', danger: true })) return;
        if (changes.isLeaving(p.email)) return;
        for (const control of tr.querySelectorAll('input, select')) control.disabled = true;
        busy(b, async () => {
          try { await changes.remove(p.email); toast('已移除'); } catch (err) { ctx.fail(err); }
        });
      } }, '移除')));
    return tr;
  }

  function draw() {
    if (!people.length) { replace(list, empty('名單是空的。')); return; }
    const head = text => h('th', { scope: 'col' }, text);
    replace(list, h('table', null,
      h('thead', null, h('tr', null, head(names ? '名字和 email' : 'Email'), head('角色'), ticks && head('可以做的事'), h('th', null, h('span', { class: 'sr' }, '操作')))),
      h('tbody', null, people.map(row))));
  }

  const mail = h('input', { type: 'email', placeholder: 'name@example.com', autocomplete: 'off' });
  const role = select(ROLES, 'member');
  let fresh = null;
  const perms = h('div', { class: 'member-new', role: 'group', 'aria-label': '可以做的事' });
  const resetPerms = () => {
    fresh = ticks ? boxes(ALL_PERMS, { about: true }) : null;
    if (fresh) replace(perms, fresh.rows);
  };
  resetPerms();
  role.addEventListener('change', () => {
    if (role.value === 'admin') fresh?.set(true);
    else resetPerms();
  });
  const add = () => {
    const email = mail.value.trim().toLowerCase();
    if (!email || !mail.checkValidity()) return toast('請輸入正確的 email', 'error');
    if (people.some(p => p.email === email)) return toast('名單上已經有這個 email', 'error');
    busy(submit, async () => {
      if (!await save({ email, role: role.value, ...(fresh && { perms: fresh.picked() }) }, '已加入')) return;
      mail.value = '';
      role.value = 'member';
      resetPerms();
    });
  };
  const submit = h('button', { type: 'submit', class: 'btn main' }, '加入成員');
  // Enter in a field submits; the address is checked in add()
  const form = h('form', { class: 'member-form', 'aria-label': '加入成員', novalidate: true, onsubmit: e => { e.preventDefault(); add(); } },
    field('Google 帳號的 email', mail), field('角色', role), fresh && perms, submit);

  replace(el,
    h('div', { class: 'head' }, h('h1', null, '成員'), h('p', { class: 'quiet' }, '只有名單上的 Google 帳號可以進來。')),
    !ticks && h('p', { class: 'warn member-old', role: 'status' }, '後端還是舊版，請到 Apps Script 重新部署新版本。在那之前不能逐人設定權限，也不能刪除樂譜。做法寫在 SETUP.md。'),
    form,
    h('div', { class: 'member-about' },
      h('p', { class: 'quiet' }, '名單上的每個人都可以看譜、看歌單和匯出。', ticks ? '其他的事由你逐人勾選。' : '成員也可以匯入、編輯樂譜和排歌單。'),
      h('p', { class: 'quiet' }, '管理員可以做所有的事，也管理這份名單', ticks ? `，並確認刪除的樂譜${names ? '和歌單' : ''}。` : '。'),
      ticks && h('p', { class: 'quiet' }, '改了就會存。對方已經開著的畫面，重新整理後才會跟著變。')),
    list);
  draw();
  ready = true;
  return { destroy: stop };
}
