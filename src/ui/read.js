// 看譜: the score alone, large, for playing from. It only reads: nothing here changes any data.
import { h, icon, replace } from './dom.js';
import { button, segmented, select, swipe, orderLine, toast, whenCalm, errorText } from './widgets.js';
import { can, canReview } from '../data/permissions.js';
import { orderOf, inWeek } from './logic.js';
import { linesOf, turnAction, canTurn, sectionTop, weekPlace, isBlank, isGone, capoOptions, capoScore, capoRead, capoWrite, shapeKey } from './reading.js';
import { renderReading } from '../view/reading.js';
import { sectionRanges, findSection } from '../view/playback.js';

const NOTATIONS = [['staff', '五線譜'], ['jianpu', '簡譜']];
const NOTATION = 'gn-read-notation'; // this device, for every song
const TURNED = 'gn-read-turned';     // set once a page has been turned: the hint is not needed again
const CAPO = 'gn-read-capo';         // the capo chosen on this device, by song and sounding key
const HINT = '點譜的下方往下翻、上方往回；方向鍵和翻頁踏板也可以。';
const PHONE_HINT = '點下方往下翻，點上方往回。';
const FORWARD = new Set(['PageDown', 'ArrowDown', 'ArrowRight', ' ']);
const BACK = new Set(['PageUp', 'ArrowUp', 'ArrowLeft']);

const kept = {}; // private mode: what was chosen lasts until the page is closed
const recall = name => { try { return localStorage.getItem(name) ?? kept[name] ?? null; } catch { return kept[name] ?? null; } };
const keep = (name, value) => { kept[name] = value; try { localStorage.setItem(name, value); } catch { /* private mode */ } };

// where the music was when 編輯 was opened from here: {song, m, id, offset}, taken up by the next visit to it
let left = null;

// Said to screen readers only. It stays in the body, so that it outlives the change to another song.
let speaker = null;
function announce(text) {
  if (!speaker?.isConnected) document.body.append(speaker = h('p', { class: 'sr', role: 'status' }));
  speaker.textContent = '';
  setTimeout(() => { speaker.textContent = text; }, 100); // a region just made or unchanged is not read out
}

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
  const asked = Number(query.get('at')) || undefined; // which entry, for a song the week lists twice
  const url = to => `#/read/${encodeURIComponent(to.id)}?week=${date}${to.place ? `&at=${to.place}` : ''}`;
  const visit = JSON.stringify([id, date, asked]);
  let resume = left?.song === visit ? left : null;
  left = null; // any other song forgets it
  let gone = false, song = null, shownAs = '', drawnWidth = 0, lines = [], host = null, keyText = null;
  let held = null; // the bar last kept at the top, and where that left the page
  let capo = 0, ranges = [];
  let mark = null; // the 歌序 letter last tapped: {button, from, to, y}, while its section is being read
  let ending = 0;  // the timer of a notice in the bar
  let notation = recall(NOTATION) === 'jianpu' ? 'jianpu' : 'staff';

  const [home, homeText] = date ? [`#/week?date=${encodeURIComponent(date)}`, '回歌單'] : query.get('from') === 'review' && canReview(ctx.store) ? ['#/review', '回刪除審核']
    : query.get('from') === 'log' && ctx.store.capabilities.log && ctx.user.role === 'admin' ? ['#/log', '回使用紀錄'] : ['#/library', '回總庫'];
  const back = h('a', { class: 'btn plain sq rback', href: home, 'aria-label': homeText }, icon('back'));
  const head = h('header', { class: 'rhead' });
  const body = h('div', { class: 'container read-body' });
  const headRow = (...rest) => replace(head, h('div', { class: 'container' }, back, ...rest));
  headRow();
  replace(el, head, body);
  const slow = setTimeout(() => { if (!song && !body.firstChild) replace(body, h('p', { class: 'busy', role: 'status' }, '載入中…')); }, 150);

  /* ---------- what is shown ---------- */

  async function load() {
    const [songs, weeks, got, waiting] = await Promise.all([
      ctx.store.listSongs(),
      date ? ctx.store.listWeeks() : [],
      ctx.store.getSong(id).then(value => ({ value }), error => ({ error })),
      // only an admin gets to see a song in the removal area
      canReview(ctx.store) ? ctx.store.listRemoved().catch(() => []) : [],
    ]);
    const meta = songs.find(s => s.id === id);
    if (got.error) {
      if (!isGone(got.error, meta)) throw got.error;
      return { missing: true };
    }
    const master = got.value.score;
    const place = weekPlace(weeks.find(w => w.date === date), songs, id, asked);
    const score = inWeek(master, place?.item);
    const neighbour = to => to && { id: to.songId, place: to.place, title: songs.find(s => s.id === to.songId)?.title || '未命名' };
    return {
      score,
      removed: waiting.some(s => s.id === id),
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
    mark = null;
    clearTimeout(ending);
    if (song.missing) {
      headRow();
      message('找不到這首歌，可能已刪除或等待刪除。', h('a', { class: 'btn', href: home }, homeText));
      return;
    }
    const { score, title, original, order, place } = song;
    capo = capoRead(recall(CAPO), id, score.key);
    ranges = sectionRanges(score);
    document.title = `${title}，看譜，Grace Note`;
    const inList = !!place;
    const mayEdit = can(ctx.user, 'edit') && !song.removed;
    const edit = `#/edit/${encodeURIComponent(id)}${inList ? `?week=${date}` : ''}`;
    keyText = h('strong', { class: 'rkey' });
    // a tap with a finger or mouse gives the focus back to the page, or a pedal would change the capo
    let pointed = false;
    const capoPick = select(capoOptions(score.key), String(capo), {
      onpointerdown: () => { pointed = true; },
      onkeydown: () => { pointed = false; },
      onchange: e => {
        capo = Number(e.target.value);
        keep(CAPO, capoWrite(recall(CAPO), id, song.score.key, capo));
        if (pointed) e.target.blur();
        redraw();
      },
    });
    // a tap with a finger or mouse gives the focus back to the page, or a pedal's Space would toggle notation again
    let notationPointed = false;
    const notationPick = segmented('譜式', NOTATIONS, notation, value => {
      notation = value;
      keep(NOTATION, value);
      if (notationPointed) {
        notationPointed = false;
        if (notationPick.contains(document.activeElement)) document.activeElement.blur();
      }
      redraw();
    }, { class: 'small' });
    notationPick.addEventListener('pointerdown', () => { notationPointed = true; });
    notationPick.addEventListener('keydown', () => { notationPointed = false; });
    const facts = [score.tempo ? `拍速 ${score.tempo}` : null, score.time].filter(Boolean).join('，');
    headRow(
      h('h1', { title }, title),
      keyText,
      h('p', { class: 'rmeta' }, h('span', null, facts), original !== score.key ? h('span', { class: 'rorig' }, `原調 ${original}`) : null),
      h('div', { class: 'rorder', role: 'group', 'aria-label': '歌序' }, order.length ? jumps(order, isBlank(score)) : orderLine(order)),
      h('div', { class: 'acts' },
        notationPick,
        h('label', { class: 'rcapo-pick' }, h('span', null, 'Capo'), capoPick),
        mayEdit && h('a', { class: 'btn', href: edit }, '編輯')));
    nameKey();

    const turner = (label, to) => button(label, () => open(to), { disabled: !to });
    const bar = inList && h('nav', { class: 'turn phone-bar', 'aria-label': '換歌' },
      turner('上一首', place.previous),
      h('p', { class: 'rcount quiet num' }, countText()),
      turner('下一首', place.next));
    const note = song.removed ? h('p', { class: 'read-note', role: 'status' }, '這首歌正在等待確認刪除，這裡只能看。') : date && !inList ? h('p', { class: 'read-note', role: 'status' }, '這首歌不在這一週的歌單裡，顯示總庫的版本。') : null;

    if (isBlank(score)) {
      message('這首歌還沒有音符。', mayEdit && h('a', { class: 'btn', href: edit }, '去編輯'));
      if (note) body.prepend(note);
      if (bar) body.append(bar);
      return;
    }
    host = h('div', { class: 'read-host', onclick: tapped });
    replace(body, note,
      recall(TURNED) ? null : h('p', { class: 'read-hint quiet' }, h('span', { class: 'phone' }, PHONE_HINT), h('span', { class: 'desk' }, HINT)),
      h('div', { class: 'read-sheet sheet-paper' }, host),
      bar);
    render();
    watch.disconnect();
    watch.observe(host);
  }

  // the sounding key; with a capo, also the shapes to play, so that the chords are not taken for sounding ones
  function nameKey() {
    if (!keyText || song.missing) return;
    const { key } = song.score;
    replace(keyText, `${notation === 'jianpu' ? '1=' : ''}${key}`,
      capo ? h('span', { class: 'rcapo' }, h('span', { class: 'comma' }, '，'), `Capo ${capo} 彈 ${shapeKey(key, capo)}`) : null);
  }

  function render() {
    drawnWidth = host.clientWidth;
    const drawn = renderReading(host, capoScore(song.score, capo), { width: drawnWidth || undefined, notation });
    lines = linesOf(drawn.measureBoxes);
    host.firstElementChild?.setAttribute('role', 'img');
    host.firstElementChild?.setAttribute('aria-label', `${song.title} 的${notation === 'jianpu' ? '簡譜' : '五線譜'}${capo ? `，和弦是 Capo ${capo} 的指型` : ''}`);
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

  // The bar at the top and how far it is from there: null at the top of the song.
  function anchorNow() {
    if (!host || !lines.length || scrollY <= 0) return null;
    // unmoved since the last redraw: the same bar still, or turning a phone back and forth would creep up
    if (held && Math.abs(held.y - scrollY) < 2) return held;
    const v = view();
    const line = v.lines.find(l => (l.top + l.bottom) / 2 > v.scroll + v.top) ?? v.lines.at(-1);
    return { m: line.m, id: song.score.measures[line.m]?.id, offset: line.top - v.scroll - v.top };
  }

  function putBack(anchor) {
    if (!anchor || !host || !lines.length) return;
    // by the bar itself, which may have moved if bars were added or removed before it
    const found = song.score.measures.findIndex(m => m.id === anchor.id);
    const m = found < 0 ? anchor.m : found;
    const v = view();
    const line = v.lines.findLast(l => l.m <= m) ?? v.lines[0];
    scrollTo({ top: line.top - v.top - anchor.offset, behavior: 'instant' });
    held = { ...anchor, m, y: scrollY };
  }

  // Draw again (a new width, notation or content) with the bar that was at the top still there.
  function redraw(all = false) {
    if (gone || !song) return;
    const anchor = anchorNow();
    if (all) draw();
    else {
      nameKey(); // the header of a blank song has the key too
      if (host) render();
    }
    putBack(anchor);
    if (mark) mark.y = scrollY; // the same section, laid out again
  }

  const watch = new ResizeObserver(() => { if (host && Math.abs(host.clientWidth - drawnWidth) >= 1) redraw(); });

  function open(to) {
    if (to) ctx.replace(url(to)); // Back goes to the list, not through every song
  }

  /* ---------- 歌序: to where a section starts ---------- */

  // one button for each entry of the order; a section sung twice has two
  function jumps(order, blank) {
    return h('span', { class: 'order-line' }, order.map(tag => {
      const range = findSection(ranges, tag);
      return h('button', { type: 'button', class: 'jump', 'aria-label': `跳到 ${tag}`, disabled: blank || !range, onclick: e => {
        jump(e.currentTarget, range);
        // a tap gives the focus back to the page, or a pedal's Space would jump again; the keyboard keeps it
        if (e.detail) e.currentTarget.blur();
      } }, swipe(tag));
    }));
  }

  function unmark() {
    mark?.button.removeAttribute('aria-current');
    mark = null;
  }

  function jump(button, range) {
    if (!host || !lines.length) return;
    unmark();
    const v = view();
    scrollTo({ top: sectionTop(v.lines, v, range.from), behavior: 'instant' });
    button.setAttribute('aria-current', 'true');
    mark = { button, from: range.from, to: range.to, y: scrollY };
  }

  // the mark goes once the reader has scrolled to where another section is at the top
  function scrolled() {
    if (!mark || !host || Math.abs(scrollY - mark.y) < 2) return;
    const v = view();
    const top = v.lines.findIndex(l => (l.top + l.bottom) / 2 > v.scroll + v.top);
    const lineOf = m => v.lines.findLastIndex(l => l.m <= m);
    if (top < lineOf(mark.from) || top > lineOf(mark.to)) unmark();
  }

  /* ---------- turning pages and songs ---------- */

  // past an end of the week's list: said in the bar, where it covers no music
  function atEnd(text) {
    const count = body.querySelector('.rcount');
    const box = count?.getBoundingClientRect();
    if (!box || box.bottom > innerHeight || box.top < 0) return toast(text); // a wide screen with the bar out of sight
    clearTimeout(ending);
    replace(count, h('span', null, text));
    announce(text);
    ending = setTimeout(() => replace(count, ...countText()), 3000);
  }

  // two halves, so that a narrow bar breaks between them
  const countText = () => [h('span', null, `第 ${song.place.at + 1} 首，`), h('span', null, `共 ${song.place.count} 首`)];

  function turn(dir) {
    const action = turnAction(song, host && lines.length ? view() : null, dir);
    if (!action) return;
    if (action.kind === 'scroll') {
      unmark();
      keep(TURNED, '1');
      scrollTo({ top: action.y, behavior: 'instant' });
    } else if (action.kind === 'end') {
      atEnd(action.text);
    } else {
      keep(TURNED, '1');
      announce(`${dir > 0 ? '下一首' : '上一首'}：${action.to.title}`); // to see, the new title is at the top
      open(action.to);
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
    if (!dir || !canTurn(song, !!host)) return;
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
      putBack(resume);
      resume = null;
      // loaded ahead, so that the next song shows at once
      if (first.place?.next) ctx.store.getSong(first.place.next.id).catch(() => {});
    } catch (e) {
      if (gone) return;
      message(errorText(e), button('再試一次', () => { replace(body); start(); }),
        h('a', { class: 'btn', href: home }, homeText));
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
  const off = ctx.store.onChange?.(names => { if (names.includes('songs') || names.includes('removed') || date && names.includes('weeks')) calm.run(); });
  // text is measured to lay the score out: again once a late font has arrived
  const fontsArrived = () => redraw();
  document.fonts?.addEventListener('loadingdone', fontsArrived);
  document.addEventListener('keydown', keys);
  addEventListener('scroll', scrolled, { passive: true });
  const sleep = stayAwake();
  start();

  return {
    destroy() {
      // the address is already the next page's, and the music is still on screen
      const anchor = location.hash.startsWith(`#/edit/${encodeURIComponent(id)}`) ? anchorNow() : null;
      if (anchor) left = { ...anchor, song: visit, y: undefined };
      gone = true;
      clearTimeout(slow);
      clearTimeout(ending);
      removeEventListener('scroll', scrolled);
      calm.stop();
      off?.();
      watch.disconnect();
      sleep();
      document.removeEventListener('keydown', keys);
      document.fonts?.removeEventListener('loadingdone', fontsArrived);
    },
  };
}
