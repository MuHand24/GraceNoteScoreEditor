// 使用紀錄 (admin only): who imported, changed, exported and deleted what, newest first.
import { h, replace } from './dom.js';
import { button, busy, select, empty } from './widgets.js';
import { isoDate, dateLabel } from './logic.js';

const ACTIONS = { // action: [what the page calls it, its kinds in the filter]
  'song.add': ['匯入', 'import'], 'song.edit': ['修改', 'edit'],
  'song.remove': ['送出刪除', 'delete'], 'song.restore': ['還原', 'delete'], 'song.purge': ['確認刪除', 'delete'],
  'week.save': ['改歌單', 'week'],
  'week.remove': ['送出刪除歌單', 'week', 'delete'], 'week.restore': ['還原歌單', 'week', 'delete'], 'week.purge': ['確認刪除歌單', 'week', 'delete'],
  'member.add': ['加入成員', 'member'], 'member.edit': ['改成員權限', 'member'], 'member.remove': ['移除成員', 'member'], 'member.name': ['改名字', 'member'],
  export: ['匯出', 'export'], 'backup.make': ['備份', 'backup'], 'backup.restore': ['還原備份', 'backup'],
};
export const KINDS = [['import', '匯入'], ['edit', '修改'], ['export', '匯出'], ['week', '歌單'], ['delete', '刪除'], ['member', '成員'], ['backup', '備份']];
const WINDOW = 30 * 60_000;

export const actionText = action => ACTIONS[action]?.[0] ?? action;
const BLANK = '新增空白譜'; // what the server says of a song begun from nothing

/** What the page says of an entry -> {what, title, detail}; '' for what would add nothing. */
export function entryText({ action, target, title, detail }, now = new Date()) {
  if (action === 'song.add' && detail === BLANK) return { what: '新增', title, detail: '' };
  // the title of these is the action once more
  if (action.startsWith('backup.')) return { what: actionText(action), title: '', detail };
  // a week is named by its date; an export has it where the songs are as in that week
  if ((action.startsWith('week.') || action === 'export' && title === target) && /^\d{4}-\d{2}-\d{2}$/.test(title)) {
    const day = (title.startsWith(`${now.getFullYear()}-`) ? '' : `${title.slice(0, 4)} 年 `) + dateLabel(title);
    return { what: actionText(action), title: action === 'export' ? `${day}的歌單` : day, detail };
  }
  return { what: actionText(action), title, detail };
}

const isKind = (entry, kind) => !!ACTIONS[entry.action]?.slice(1).includes(kind);

/** `email` and `kind`: '' is everyone and everything. */
export const filterEntries = (entries, { email = '', kind = '' }) =>
  entries.filter(e => (!email || e.email === email) && (!kind || isKind(e, kind)));

/** The people in the entries, [[email, name]]: the name as it was last; with the email where two have the same. */
export function peopleIn(entries) {
  const names = new Map();
  for (const e of entries) if (!names.has(e.email)) names.set(e.email, e.name || e.email);
  const all = [...names];
  return all.map(([email, name]) => [email, name !== email && all.filter(p => p[1] === name).length > 1 ? `${name}（${email}）` : name]);
}

/**
 * Newest first -> [{day: 'YYYY-MM-DD', groups: [[entry]]}] on this device's clock. What one person did to one thing in the
 * same way within half an hour is one group, in the place of its newest; other entries may lie between. Never over midnight.
 */
export function groupEntries(entries) {
  const days = [];
  let open = new Map();
  for (const e of entries) {
    const at = new Date(e.at), day = Number.isNaN(at.getTime()) ? '' : isoDate(at);
    if (days.at(-1)?.day !== day) { days.push({ day, groups: [] }); open = new Map(); }
    const key = JSON.stringify([e.email, e.action, e.target, e.title]), group = open.get(key);
    if (group && Date.parse(group[0].at) - at <= WINDOW) group.push(e);
    else {
      const next = [e];
      days.at(-1).groups.push(next);
      open.set(key, next);
    }
  }
  return days;
}

const pad = n => String(n).padStart(2, '0');
const clock = iso => { const d = new Date(iso); return Number.isNaN(d.getTime()) ? '' : `${pad(d.getHours())}:${pad(d.getMinutes())}`; };

/** '今天', '昨天' or '2027/1/2（六）' */
export function dayText(day, now = new Date()) {
  if (!day) return '時間不明';
  if (day === isoDate(now)) return '今天';
  if (day === isoDate(new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1))) return '昨天';
  const [y, m, d] = day.split('-').map(Number);
  return `${y}/${m}/${d}（${'日一二三四五六'[new Date(y, m - 1, d).getDay()]}）`;
}

export async function show(el, ctx) {
  const [first, songs] = await Promise.all([ctx.store.listLog(), ctx.store.listSongs().catch(() => [])]);
  const there = new Set(songs.map(s => s.id));
  let entries = first.entries, next = first.next, email = '', kind = '', gone = false;
  const list = h('div', { class: 'log-list' }), count = h('span', { class: 'quiet', role: 'status' });
  const person = select([], '', { 'aria-label': '誰', onchange: () => { email = person.value; draw(); } });
  const what = select([['', '所有動作'], ...KINDS], '', { 'aria-label': '動作', onchange: () => { kind = what.value; draw(); } });
  const more = button('載入更早的', () => busy(more, async () => {
    try {
      const page = await ctx.store.listLog({ before: next });
      if (gone) return;
      entries = [...entries, ...page.entries];
      next = page.next;
      const at = scrollY;
      draw();
      scrollTo(0, at);
      if (more.hidden) count.focus({ preventScroll: true });
    } catch (e) { if (!gone) ctx.fail(e, '沒有載入'); }
  }));
  count.tabIndex = -1;

  const readLink = (e, text) => h('a', { href: `#/read/${encodeURIComponent(e.target)}?from=log` }, text);
  const time = e => h('time', { datetime: e.at }, clock(e.at));
  const who = e => h('span', { class: 'log-who', title: e.email }, e.name || e.email);

  function row(group) {
    const [e] = group, text = entryText(e), name = text.title || (there.has(e.target) ? '未命名' : '');
    if (group.length === 1) {
      return h('li', { class: 'log-row' }, time(e), who(e),
        h('div', { class: 'log-what' },
          h('p', null, h('span', null, text.what), name && [' ', there.has(e.target) ? readLink(e, name) : h('strong', null, name)]),
          text.detail && h('p', { class: 'quiet' }, text.detail)));
    }
    return h('li', null, h('details', { class: 'log-group' },
      h('summary', { class: 'log-row' }, time(e), who(e),
        h('div', { class: 'log-what' }, h('p', null, h('span', null, text.what), name && [' ', h('strong', null, name)], h('span', { class: 'quiet' }, `，${group.length} 次`)))),
      h('ul', null, group.map(x => h('li', { class: 'log-row' }, time(x), entryText(x).detail && h('p', { class: 'quiet' }, entryText(x).detail))),
        there.has(e.target) && h('li', null, h('a', { class: 'link', href: `#/read/${encodeURIComponent(e.target)}?from=log`, 'aria-label': `看譜 ${name}` }, '看譜')))));
  }

  function draw() {
    replace(person, h('option', { value: '' }, '所有人'), peopleIn(entries).map(([value, text]) => h('option', { value }, text)));
    person.value = email;
    const shown = filterEntries(entries, { email, kind });
    more.hidden = !next;
    count.textContent = !entries.length ? '' : email || kind ? `載入的 ${entries.length} 筆裡有 ${shown.length} 筆` : `${entries.length} 筆${next ? '，還有更早的' : ''}`;
    replace(list, groupEntries(shown).map(({ day, groups }) => h('section', null, h('h2', null, dayText(day)), h('ul', null, groups.map(row)))),
      !shown.length && empty(!entries.length ? '還沒有紀錄。' : next ? '已載入的紀錄裡沒有符合的，可以再載入更早的。' : '沒有符合的紀錄。'));
  }

  replace(el,
    h('div', { class: 'head' }, h('h1', null, '使用紀錄'), count),
    h('p', { class: 'quiet' }, '這裡記下誰匯入、修改、匯出和刪除了樂譜，以及歌單、成員和備份的變動。匯出只有在這個網站裡做的才會記到，列印是打開列印畫面就算。'),
    h('div', { class: 'log-filters' }, person, what),
    list, h('div', { class: 'log-more' }, more));
  draw();
  return { destroy() { gone = true; } };
}
