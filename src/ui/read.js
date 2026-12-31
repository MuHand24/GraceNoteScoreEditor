// 看譜: the score alone, large, for playing from. It only reads: nothing here changes any data.
import { h, icon, replace } from './dom.js';
import { button, segmented, orderLine, toast, whenCalm, errorText } from './widgets.js';
import { orderOf, inWeek } from './logic.js';
import { linesOf, turnScroll, weekPlace, isBlank } from './reading.js';
import { renderReading } from '../view/reading.js';

const NOTATIONS = [['staff', '五線譜'], ['jianpu', '簡譜']];
const NOTATION = 'gn-read-notation'; // this device, for every song
const TURNED = 'gn-read-turned';     // set once a page has been turned: the hint is not needed again
const HINT = '點譜的下方往下翻、上方往回；方向鍵和翻頁踏板也可以。';
const FORWARD = new Set(['PageDown', 'ArrowDown', 'ArrowRight', ' ']);
const BACK = new Set(['PageUp', 'ArrowUp', 'ArrowLeft']);

const kept = {}; // private mode: what was chosen lasts until the page is closed
const recall = name => { try { return localStorage.getItem(name) ?? kept[name] ?? null; } catch { return kept[name] ?? null; } };
const keep = (name, value) => { kept[name] = value; try { localStorage.setItem(name, value); } catch { /* private mode */ } };

/** Keeps the screen on while the page is open, where the browser can. Returns the release. */
function stayAwake() {
  let lock = null, done = false, asking = false;
  async function ask() {
    if (done || asking || lock && !lock.released || document.visibilityState !== 'visible') return;
    asking = true;
    try {
      const got = await navigator.wakeLock?.request('screen');
      if (done) got?.release().catch(() => {});
      else lock = got ?? null;
    } catch { /* refused (battery saver): the screen sleeps as usual */ } finally { asking = false; }
  }
  document.addEventListener('visibilitychange', ask);
  ask();
  return () => {
    done = true;
    document.removeEventListener('visibilitychange', ask);
    lock?.release().catch(() => {});
  };
}

export function show(el, ctx, { id, query }) {
  const date = query.get('week');
  const url = songId => `#/read/${encodeURIComponent(songId)}?week=${date}`;
  let gone = false, song = null, shownAs = '', drawnWidth = 0, lines = [], host = null, keyText = null;
  let held = null; // the bar last kept at the top, and where that left the page
  let notation = recall(NOTATION) === 'jianpu' ? 'jianpu' : 'staff';

  const back = h('a', { class: 'btn plain sq rback', href: date ? `#/week?date=${encodeURIComponent(date)}` : '#/library', 'aria-label': date ? '回歌單' : '回總庫' }, icon('back'));
  const head = h('header', { class: 'rhead' });
  const body = h('div', { class: 'container read-body' });
  const headRow = (...rest) => replace(head, h('div', { class: 'container' }, back, ...rest));
  headRow();
  replace(el, head, body);
  const slow = setTimeout(() => { if (!song && !body.firstChild) replace(body, h('p', { class: 'busy', role: 'status' }, '載入中…')); }, 150);

  /* ---------- what is shown ---------- */

  async function load() {
    const [songs, weeks, got] = await Promise.all([
      ctx.store.listSongs(),
      date ? ctx.store.listWeeks() : [],
      ctx.store.getSong(id).then(value => ({ value }), error => ({ error })),
    ]);
    const meta = songs.find(s => s.id === id);
    if (got.error) {
      if (meta || got.error.code === 'auth' || got.error.code === 'forbidden') throw got.error;
      return { missing: true };
    }
    const master = got.value.score;
    const place = weekPlace(weeks.find(w => w.date === date), songs, id);
    const score = inWeek(master, place?.item);
    const neighbour = item => item && { id: item.songId, title: songs.find(s => s.id === item.songId)?.title || '未命名' };
    return {
      score,
      title: score.title || '未命名',
      original: master.originalKey ?? master.key,
      order: place?.item.order ?? orderOf(master),
      place: place && { at: place.at, count: place.count, previous: neighbour(place.previous), next: neighbour(place.next) },
    };
  }

  function message(text, ...extra) {
    lines = [];
    host = null;
    replace(body, h('div', { class: 'empty' }, h('p', null, text), extra));
  }

  function draw() {
    if (song.missing) {
      headRow();
      message('找不到這首歌，可能已經從總庫刪除。', h('a', { class: 'btn', href: back.getAttribute('href') }, date ? '回歌單' : '回總庫'));
      return;
    }
    const { score, title, original, order, place } = song;
    document.title = `${title}，看譜，Grace Note`;
    const inList = !!place;
    const edit = `#/edit/${encodeURIComponent(id)}${inList ? `?week=${date}` : ''}`;
    keyText = h('strong', { class: 'rkey' });
    const facts = [score.tempo ? `拍速 ${score.tempo}` : null, score.time].filter(Boolean).join('，');
    headRow(
      h('h1', { title }, title),
      keyText,
      h('p', { class: 'rmeta' }, h('span', null, facts), original !== score.key ? h('span', { class: 'rorig' }, `原調 ${original}`) : null),
      h('div', { class: 'rorder', 'aria-label': '歌序' }, orderLine(order)),
      h('div', { class: 'acts' },
        segmented('譜式', NOTATIONS, notation, value => {
          notation = value;
          keep(NOTATION, value);
          redraw();
        }, { class: 'small' }),
        h('a', { class: 'btn', href: edit }, '編輯')));
    nameKey();

    const turner = (label, to) => button(label, () => open(to), { disabled: !to });
    const bar = inList && h('nav', { class: 'turn phone-bar', 'aria-label': '換歌' },
      turner('上一首', place.previous),
      h('span', { class: 'quiet num' }, `第 ${place.at + 1} 首，共 ${place.count} 首`),
      turner('下一首', place.next));
    const note = date && !inList ? h('p', { class: 'read-note', role: 'status' }, '這首歌不在這一週的歌單裡，顯示總庫的版本。') : null;

    if (isBlank(score)) {
      message('這首歌還沒有音符。', h('a', { class: 'btn', href: edit }, '去編輯'));
      if (note) body.prepend(note);
      if (bar) body.append(bar);
      return;
    }
    host = h('div', { class: 'read-host', onclick: tapped });
    replace(body, note,
      recall(TURNED) ? null : h('p', { class: 'read-hint quiet' }, HINT),
      h('div', { class: 'read-sheet sheet-paper' }, host),
      bar);
    render();
    watch.disconnect();
    watch.observe(host);
  }

  const nameKey = () => { keyText.textContent = `${notation === 'jianpu' ? '1=' : ''}${song.score.key}`; };

  function render() {
    drawnWidth = host.clientWidth;
    const drawn = renderReading(host, song.score, { width: drawnWidth || undefined, notation });
    lines = linesOf(drawn.measureBoxes);
    host.firstElementChild?.setAttribute('role', 'img');
    host.firstElementChild?.setAttribute('aria-label', `${song.title} 的${notation === 'jianpu' ? '簡譜' : '五線譜'}`);
  }

  /* ---------- the window on the music ---------- */

  // the lines as they are on the page now, and the part of the window they show in
  function view() {
    const offset = host.getBoundingClientRect().top + scrollY;
    const bar = body.querySelector('.turn');
    const fixed = bar && getComputedStyle(bar).position === 'fixed';
    return {
      lines: lines.map(l => ({ m: l.m, top: l.top + offset, bottom: l.bottom + offset })),
      scroll: scrollY,
      top: (parseFloat(getComputedStyle(head).top) || 0) + head.offsetHeight,
      bottom: fixed ? bar.getBoundingClientRect().top : document.documentElement.clientHeight,
      max: document.documentElement.scrollHeight - document.documentElement.clientHeight,
    };
  }

  // Draw again (a new width, notation or content) with the bar that was at the top still there.
  function redraw(all = false) {
    if (gone || !song) return;
    let anchor = null;
    if (host && lines.length && scrollY > 0) {
      const v = view();
      const line = v.lines.find(l => (l.top + l.bottom) / 2 > v.scroll + v.top) ?? v.lines.at(-1);
      // unmoved since the last redraw: the same bar still, or turning a phone back and forth would creep up
      anchor = held && Math.abs(held.y - scrollY) < 2 ? held : { m: line.m, offset: line.top - v.scroll - v.top };
    }
    if (all) draw();
    else if (host) { nameKey(); render(); }
    if (!anchor || !host || !lines.length) return;
    const v = view();
    const line = v.lines.findLast(l => l.m <= anchor.m) ?? v.lines[0];
    scrollTo({ top: line.top - v.top - anchor.offset, behavior: 'instant' });
    held = { ...anchor, y: scrollY };
  }

  const watch = new ResizeObserver(() => { if (host && Math.abs(host.clientWidth - drawnWidth) >= 1) redraw(); });

  /* ---------- turning pages and songs ---------- */

  function open(to) {
    if (to) location.replace(url(to.id)); // Back goes to the list, not through every song
  }

  function turn(dir) {
    if (!host || !lines.length) return;
    const v = view();
    const y = turnScroll(v.lines, v, dir);
    if (y !== null) {
      keep(TURNED, '1');
      scrollTo({ top: y, behavior: 'instant' });
    } else if (dir > 0 && song.place) {
      if (!song.place.next) return toast('已經是最後一首');
      keep(TURNED, '1');
      toast(`下一首：${song.place.next.title}`);
      open(song.place.next);
    }
  }

  function tapped(e) {
    const v = view();
    turn(e.clientY < v.top + (v.bottom - v.top) / 3 ? -1 : 1);
  }

  function keys(e) {
    if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey || document.querySelector('dialog[open], .menu')) return;
    if (e.target.closest?.('input, select, textarea')) return;
    // Space presses the button or link that has the focus
    if (e.key === ' ' && e.target.closest?.('button, a')) return;
    const dir = e.key === ' ' && e.shiftKey ? -1 : FORWARD.has(e.key) ? 1 : BACK.has(e.key) ? -1 : 0;
    if (!dir || !host) return;
    e.preventDefault();
    if (!e.repeat) turn(dir);
  }

  /* ---------- loading and fresh data ---------- */

  async function start() {
    try {
      const [first] = await Promise.all([load(), document.fonts?.ready]);
      if (gone) return;
      song = first;
      shownAs = JSON.stringify(first);
      draw();
      // loaded ahead, so that the next song shows at once
      if (first.place?.next) ctx.store.getSong(first.place.next.id).catch(() => {});
    } catch (e) {
      if (gone) return;
      message(errorText(e), button('再試一次', () => { replace(body); start(); }),
        h('a', { class: 'btn', href: back.getAttribute('href') }, date ? '回歌單' : '回總庫'));
      ctx.fail(e);
    } finally {
      clearTimeout(slow);
    }
  }

  async function refresh() {
    let next;
    try { next = await load(); } catch { return; } // what is on screen stays
    if (gone || JSON.stringify(next) === shownAs) return;
    song = next;
    shownAs = JSON.stringify(next);
    redraw(true);
  }

  const calm = whenCalm(el, refresh, () => !song);
  const off = ctx.store.onChange?.(names => { if (names.includes('songs') || date && names.includes('weeks')) calm.run(); });
  // text is measured to lay the score out: again once a late font has arrived
  const fontsArrived = () => redraw();
  document.fonts?.addEventListener('loadingdone', fontsArrived);
  document.addEventListener('keydown', keys);
  const sleep = stayAwake();
  start();

  return {
    destroy() {
      gone = true;
      clearTimeout(slow);
      calm.stop();
      off?.();
      watch.disconnect();
      sleep();
      document.removeEventListener('keydown', keys);
      document.fonts?.removeEventListener('loadingdone', fontsArrived);
    },
  };
}
