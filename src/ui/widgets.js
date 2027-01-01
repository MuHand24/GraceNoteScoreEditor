// Shared widgets: toast, dialogs, menus, the 歌序 line and small form pieces.
import { h, icon, replace, add } from './dom.js';
import { colorOf, TAGS } from '../core/sections.js';
import { moveItem } from './logic.js';

/* ---------- messages ---------- */

const TEXT = { auth: '登入已過期，請重新登入', forbidden: '這個帳號沒有權限', conflict: '別人剛剛改過了，請重新載入', network: '連不上網路，請稍後再試', timeout: '等太久沒有回應，請再試一次', quota: '空間或額度用完了', bad: '操作沒有完成' };

export function errorText(e) {
  if (typeof e === 'string') return e;
  const own = e?.message && /[\u4e00-\u9fff]/.test(e.message) ? e.message : null;
  return own ?? TEXT[e?.code] ?? '發生錯誤，請再試一次';
}

let toasts;
export function toast(message, kind = '') {
  if (!toasts?.isConnected) document.body.append(toasts = h('div', { class: 'toasts', role: 'status', 'aria-live': 'polite' }));
  const t = h('div', { class: `toast ${kind}` }, message);
  toasts.append(t);
  setTimeout(() => t.remove(), kind === 'error' ? 7000 : 3000);
}

/** Run an async action with the button disabled and marked busy. */
export async function busy(button, work) {
  if (button.disabled) return;
  button.disabled = true;
  button.setAttribute('aria-busy', 'true');
  try { return await work(); } finally {
    button.disabled = false;
    button.removeAttribute('aria-busy');
  }
}

/* ---------- buttons and fields ---------- */

export const button = (label, onclick, props = {}) => h('button', { type: 'button', ...props, class: `btn ${props.class ?? ''}`, onclick }, label);

/** The main action of a screen, black; the icon is optional. */
export const primary = (label, iconName, onclick, props = {}) => h(props.href ? 'a' : 'button', { type: props.href ? null : 'button', ...props, class: `btn main ${props.class ?? ''}`, onclick },
  iconName && icon(iconName), h('span', { class: 'primary-label' }, label));

export const iconButton = (name, label, onclick, props = {}) => h('button', { type: 'button', 'aria-label': label, title: label, ...props, class: `btn sq ${props.class ?? ''}`, onclick }, icon(name));

export const moreButton = (label, open) => h('button', { type: 'button', class: 'btn plain sq more', 'aria-label': label, 'aria-haspopup': 'menu', onclick: e => {
  e.stopPropagation();
  const r = e.currentTarget.getBoundingClientRect();
  open(r.right - 220, r.bottom + 2, e.currentTarget);
} }, '⋯');

let ids = 0;
export function field(label, control, props = {}) {
  control.id ||= `f${++ids}`;
  return h('div', { ...props, class: `field ${props.class ?? ''}` }, h('label', { for: control.id }, label), control);
}

export const select = (options, value, props = {}) => h('select', { ...props, value },
  options.map(o => Array.isArray(o) ? h('option', { value: o[0] }, o[1]) : h('option', { value: o }, o)));

/** A row of toggle buttons; `onPick(value)` on change. */
export function segmented(label, options, value, onPick, props = {}) {
  const group = h('div', { role: 'group', 'aria-label': label, class: `seg ${props.class ?? ''}` });
  const draw = current => replace(group, options.map(o => {
    const [v, text] = Array.isArray(o) ? o : [o, o];
    return h('button', { type: 'button', 'aria-pressed': v === current, onclick: () => { draw(v); group.querySelector('[aria-pressed="true"]').focus(); onPick(v); } }, text);
  }));
  draw(value);
  return group;
}

/* ---------- menus ---------- */

let openMenuClose = null;

/** items: [{label, run, danger, disabled, swipe, checked}] ('-' draws a line). */
export function openMenu(x, y, title, items, returnTo = document.activeElement) {
  openMenuClose?.();
  const list = items.filter(Boolean);
  const menu = h('div', { class: 'menu', role: 'menu', 'aria-label': title },
    h('strong', { class: 'menu-title' }, title),
    list.map(item => item === '-' ? h('hr') : h('button', {
      type: 'button', role: 'menuitem', class: item.danger ? 'danger' : '', disabled: item.disabled ?? false, 'aria-label': item.swipe ? item.label : null,
      onclick: () => { close(true); item.run(); },
    }, item.swipe ? swipe(item.swipe, item.label) : item.label, item.checked ? h('span', { class: 'tick' }, '✓') : null)));
  // inside an open dialog the menu has to live in the dialog, or the dialog covers it
  (document.querySelector('dialog[open]') ?? document.body).append(menu);
  const box = menu.getBoundingClientRect();
  menu.style.left = `${Math.max(4, Math.min(x, innerWidth - box.width - 4))}px`;
  menu.style.top = `${Math.max(4, Math.min(y, innerHeight - box.height - 4))}px`;
  const buttons = () => [...menu.querySelectorAll('button:not([disabled])')];
  const away = e => { if (!menu.contains(e.target)) close(false); };
  const resized = () => close(false);
  const keys = e => {
    // the menu has the keyboard, but the browser's own save must not open under it
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') e.preventDefault();
    if (e.key === 'Escape' || e.key === 'Tab') { e.preventDefault(); e.stopPropagation(); close(true); return; }
    const all = buttons(), i = all.indexOf(document.activeElement);
    const next = { ArrowDown: i + 1, ArrowUp: i - 1, Home: 0, End: all.length - 1 }[e.key];
    if (next !== undefined) { e.preventDefault(); all[(next + all.length) % all.length]?.focus(); }
    e.stopPropagation();
  };
  function close(restore) {
    if (openMenuClose !== close) return;
    openMenuClose = null;
    menu.remove();
    document.removeEventListener('pointerdown', away, true);
    document.removeEventListener('keydown', keys, true);
    removeEventListener('resize', resized);
    if (restore && returnTo?.isConnected) returnTo.focus({ preventScroll: true });
  }
  openMenuClose = close;
  document.addEventListener('pointerdown', away, true);
  addEventListener('resize', resized);
  document.addEventListener('keydown', keys, true);
  buttons()[0]?.focus({ preventScroll: true });
}

/** Right-click and long-press. open(x, y, target) */
export function attachMenu(element, open) {
  let timer = null, start = null, fired = 0;
  const cancel = () => { clearTimeout(timer); timer = null; };
  element.addEventListener('contextmenu', e => {
    if (e.target.closest('input, textarea, select')) return;
    e.preventDefault();
    cancel();
    if (Date.now() - fired < 800) return;
    open(e.clientX, e.clientY, e.target);
  });
  element.addEventListener('pointerdown', e => {
    fired = 0;
    if (e.pointerType === 'mouse' || e.target.closest('input, textarea, select, .more')) return;
    cancel();
    start = { x: e.clientX, y: e.clientY };
    const target = e.target;
    timer = setTimeout(() => { fired = Date.now(); open(start.x, start.y, target); }, 550);
  });
  element.addEventListener('pointermove', e => { if (timer && Math.hypot(e.clientX - start.x, e.clientY - start.y) > 10) cancel(); });
  for (const type of ['pointerup', 'pointercancel', 'pointerleave']) element.addEventListener(type, cancel);
  // the click that ends a long press must not also open the thing
  element.addEventListener('click', e => { if (Date.now() - fired < 800) { e.preventDefault(); e.stopPropagation(); } }, true);
}

/* ---------- dialogs ---------- */

const dialogs = new Set();

/**
 * A modal dialog. build(close) returns the content; resolves with what close() was given
 * (undefined when dismissed with Escape).
 */
export function dialog(title, build) {
  return new Promise(resolve => {
    const before = document.activeElement;
    const id = `d${++ids}`;
    const d = h('dialog', { 'aria-labelledby': id });
    let result;
    const close = value => { result = value; d.close(); };
    add(d, [h('h2', { id }, title), build(close)]);
    d.addEventListener('close', () => {
      dialogs.delete(d);
      d.remove();
      if (before?.isConnected) before.focus({ preventScroll: true });
      resolve(result);
    });
    document.body.append(d);
    dialogs.add(d);
    d.showModal();
  });
}

export function closeOverlays() {
  openMenuClose?.(false);
  for (const d of dialogs) d.close();
}

export const actions = (...buttons) => h('div', { class: 'dialog-actions' }, buttons);

export const confirmDialog = (title, text, { ok = '確定', cancel = '取消', danger = false } = {}) => dialog(title, close => [
  h('p', null, text),
  actions(button(cancel, () => close(false)), button(ok, () => close(true), { class: danger ? 'danger-fill' : 'main' })),
]).then(Boolean);

export const promptDialog = (title, label, value = '', { ok = '確定', type = 'text' } = {}) => dialog(title, close => {
  const input = h('input', { type, value, maxlength: 200, required: true, autofocus: true });
  const submit = () => { const v = input.value.trim(); if (v) close(v); };
  input.addEventListener('keydown', e => { if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); submit(); } });
  return h('div', null, field(label, input), actions(button('取消', () => close()), button(ok, submit, { class: 'main' })));
});

/* ---------- 歌序 ---------- */

/** One section tag, or its name, with its highlighter stroke. */
export function swipe(tag, text = tag) {
  const s = h('span', { class: 'swipe' }, text);
  s.style.setProperty('--c', colorOf(tag) ?? 'var(--sec-i)');
  return s;
}

export const orderLine = order => h('span', { class: 'order-line' },
  order.length ? order.map(t => [swipe(t), ' ']) : h('span', { class: 'muted' }, '未排歌序'));

/** The editable line: click removes, + adds, drag or arrow keys reorder. */
export function orderEditor(order, onChange) {
  const line = h('div', { class: 'order-line editable', role: 'group', 'aria-label': '歌序。點一下移除，拖曳或用方向鍵移動' });
  let current = [...order];
  const change = (next, focus) => {
    current = next;
    draw();
    if (focus !== undefined) line.querySelectorAll('button')[focus]?.focus();
    onChange([...current]);
  };
  function draw() {
    const tags = current.map((tag, i) => {
      let drag = null;
      const without = () => change(current.filter((_, j) => j !== i), Math.min(i, current.length - 1));
      return h('button', {
        type: 'button', class: 'tag', 'data-i': i, 'aria-label': `第 ${i + 1} 段 ${tag}，按一下移除`, title: '點一下移除，拖曳可換位置',
        onclick: () => { if (!drag?.moved) without(); drag = null; },
        onkeydown: e => {
          const dir = { ArrowLeft: -1, ArrowRight: 1 }[e.key];
          if (dir) {
            e.preventDefault(); e.stopPropagation();
            if (i + dir >= 0 && i + dir < current.length) change(moveItem(current, i, i + dir), i + dir);
          } else if (e.key === 'Delete' || e.key === 'Backspace') {
            e.preventDefault(); e.stopPropagation();
            without();
          }
        },
        onpointerdown: e => {
          if (e.button !== 0) return;
          drag = { x: e.clientX, y: e.clientY, moved: false };
          e.currentTarget.setPointerCapture(e.pointerId);
        },
        onpointermove: e => {
          if (drag && Math.hypot(e.clientX - drag.x, e.clientY - drag.y) > 8) { drag.moved = true; e.currentTarget.classList.add('dragging'); }
        },
        onpointerup: e => {
          e.currentTarget.classList.remove('dragging');
          if (!drag?.moved) return;
          const over = document.elementFromPoint(e.clientX, e.clientY)?.closest('.tag');
          if (over && line.contains(over)) change(moveItem(current, i, Number(over.dataset.i)));
        },
        onpointercancel: e => { e.currentTarget.classList.remove('dragging'); drag = null; },
      }, swipe(tag));
    });
    const plus = h('button', { type: 'button', class: 'add-tag', 'aria-label': '加一段', title: '加一段', 'aria-haspopup': 'menu', onclick: e => {
      const r = e.currentTarget.getBoundingClientRect();
      openMenu(r.left, r.bottom + 2, '加一段', TAGS.map(tag => ({ label: tag, swipe: tag, run: () => change([...current, tag], current.length + 1) })), e.currentTarget);
    } }, icon('plus', 20));
    replace(line, tags, plus);
  }
  draw();
  return line;
}

export const empty = (text, ...extra) => h('div', { class: 'empty' }, h('p', null, text), extra);

/* ---------- fresh data under the user's hands ---------- */

/**
 * For redrawing after a background refresh: `run()` calls apply once nothing is in the way
 * (an open menu or dialog, a focused select, or busy()). `stop()` when the page goes.
 */
export function whenCalm(el, apply, busy = () => false) {
  let timer = null, stopped = false;
  const blocked = () => busy() || !!document.querySelector('dialog[open], .menu') || !!el.querySelector('select:focus');
  const attempt = () => {
    if (stopped) return;
    if (blocked()) timer = setTimeout(attempt, 300);
    else apply();
  };
  return {
    blocked,
    run() { clearTimeout(timer); timer = setTimeout(attempt); },
    stop() { stopped = true; clearTimeout(timer); },
  };
}

/** Redraw without moving the page or losing the focused control. */
export function keepPlace(el, draw) {
  const controls = () => [...el.querySelectorAll('button, a, input, select, [tabindex]')];
  const nameOf = c => `${c.tagName}|${c.getAttribute('aria-label') ?? c.textContent}`;
  const active = el.contains(document.activeElement) ? document.activeElement : null;
  const name = active && nameOf(active), index = active ? controls().indexOf(active) : -1;
  const x = scrollX, y = scrollY;
  draw();
  if (active && !active.isConnected) {
    const all = controls(), same = all.filter(c => nameOf(c) === name);
    (same.includes(all[index]) ? all[index] : same[0])?.focus({ preventScroll: true });
  }
  scrollTo(x, y);
}
