// A person's name: asked for once after signing in, changed from the menu of the top bar or, by an admin, on 成員.
import { h } from './dom.js';
import { dialog, actions, button, busy, field, toast, errorText } from './widgets.js';

const LATER = 'gnse.nameLater'; // this device: who has answered 之後再說
const MAX = 40;
const SEEN = '匯入、修改和匯出會以這個名字記錄，管理員看得到。';

const later = {
  keep(all) { try { localStorage.setItem(LATER, JSON.stringify(all)); } catch { /* private mode: only for now */ } },
  all() { try { const all = JSON.parse(localStorage.getItem(LATER)); return Array.isArray(all) ? all : []; } catch { return []; } },
  has(email) { return this.all().includes(email); },
  add(email) { if (!this.has(email)) this.keep([...this.all(), email]); },
  drop(email) { if (this.has(email)) this.keep(this.all().filter(e => e !== email)); },
};

/** What is stored of a typed name: no control characters, no spaces around it. */
export const cleanName = text => String(text).replace(/[\u0000-\u001f\u007f]/g, '').trim();

/**
 * `save(name)` keeps the dialog open until it is through; what it throws is shown in the dialog.
 * -> the name, or undefined when nothing was saved. `empty`: no name is an answer too.
 * Only a session that is over closes it and is thrown: nothing typed here could be saved any more.
 */
export async function nameDialog(title, { value = '', label = '名字', note, cancel = '取消', empty = false, save = async () => {} }) {
  let over = null;
  const given = await dialog(title, close => {
    const input = h('input', { type: 'text', value, maxlength: MAX, autocomplete: 'off', autofocus: true });
    const wrong = h('p', { class: 'danger', role: 'alert' });
    const submit = () => busy(ok, async () => {
      const name = cleanName(input.value);
      if (!name && !empty) { wrong.textContent = '請填名字'; input.focus(); return; }
      wrong.textContent = '';
      try { await save(name); } catch (e) {
        if (e?.code === 'auth') { over = e; close(); } else wrong.textContent = `沒有存到：${errorText(e)}`;
        return;
      }
      close(name);
    });
    const ok = button('儲存', submit, { class: 'main' });
    input.addEventListener('keydown', e => { if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); submit(); } });
    return [field(label, input), h('p', { class: 'quiet name-note' }, note), wrong, actions(button(cancel, () => close()), ok)];
  });
  if (over) throw over;
  return given;
}

/** One's own name, from the menu. */
export async function changeName(ctx) {
  let name;
  try {
    name = await nameDialog('改我的名字', { value: ctx.user.name, label: '你的名字', note: SEEN, save: n => ctx.store.setName(n) });
  } catch (e) { return ctx.fail(e); }
  if (name !== undefined) toast('名字已更新');
}

export function mayOfferName({ store, user }) {
  if (!store.capabilities.log || !user) return false;
  if (!user.named) return !later.has(user.email);
  later.drop(user.email); // once an admin takes the name away, the question is a new one
  return false;
}

/** Asked once: whatever closes it but 儲存 counts as 之後再說, for this person on this device. */
export async function offerName(ctx) {
  const { email, name } = ctx.user;
  let given;
  try {
    given = await nameDialog('你的名字是？', { value: name === email ? '' : name, label: '你的名字', note: SEEN, cancel: '之後再說', save: n => ctx.store.setName(n) });
  } catch (e) { return ctx.fail(e); }
  if (given === undefined) later.add(email);
  else toast('名字已儲存');
}
