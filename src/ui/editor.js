// 編輯: original image, editable score, song data and the proofreading list.
import { h, replace, icon, noteIcon } from './dom.js';
import { button, primary, iconButton, segmented, field, select, openMenu, attachMenu, dialog, confirmDialog, actions, orderLine, orderEditor, empty, toast, whenCalm } from './widgets.js';
import {
  orderOf, printedOrder, keyStep, pitchMapper, stepPitch, nearestPitch, onsetOf, neighbour, noteText, pitchName, diffLabels,
  reviewItems, dismissItem, adoptAI, transposeReview, dateLabel, inWeek, lastSong, whereLabel, withLineBreaks, layoutSignature, barLabel, sectionChoices,
} from './logic.js';
import { downloadMusicXML } from './songs.js';
import { recordExport, museFormat } from './record.js';
import { entryIn, fieldChange, saveWeekEntry, whatBecame } from './editor-save.js';
import { editInMuseScore, deepEqual } from './musescore.js';
import { transposeScore, setNote, insertNote, deleteNote, insertMeasure, deleteMeasure, setMeasure, setChord, setLyric, newNote, keyAt } from '../core/score.js';
import { tidyCurves, slurAt, toggleSlur, stretchSlur, toggleTie, toggleTriplet } from '../core/curves.js';
import { midi, transposeChord, KEY_CHOICES } from '../core/pitch.js';
import { mapPitches, pitchesOf, withPitches } from '../core/stack.js';
import { nameOf } from '../core/sections.js';
import { can, canReview } from '../data/permissions.js';
import { guessSections, withSections, missingSections, addSections, sectionsOf } from '../core/structure.js';
import { renderScore } from '../view/staff-view.js';
import { readingLayout } from '../view/reading.js';
import { play } from '../view/playback.js';
import { readOriginals, firstUseNote } from '../ocr/reread.js';
import { applyText } from '../ocr/apply.js';

const LAST = 'gnse.lastSong';
const TIMES = ['2/4', '3/4', '4/4', '2/2', '3/8', '6/8', '9/8', '12/8'];
const VALUES = [['w', '全音符', '1'], ['h', '二分', '2'], ['q', '四分', '3'], ['e', '八分', '4'], ['s', '十六分', '5']];
let viewMode = '對照';
const VIEWS = ['對照', '只看樂譜', '只看原圖'];

const remember = (id, week) => { try { localStorage.setItem(LAST, JSON.stringify({ id, week })); } catch { /* private mode */ } };
const last = () => { try { return lastSong(localStorage.getItem(LAST)); } catch { return null; } };

async function chooser(el, ctx) {
  const load = async () => (await ctx.store.listSongs()).sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
  const draw = songs => replace(el, h('h1', null, '編輯'),
    songs.length
      ? [h('p', { class: 'muted' }, '挑一首歌開始校對。'), h('ul', { class: 'pick-list' }, songs.slice(0, 30).map(s =>
        h('li', null, h('a', { href: `#/edit/${encodeURIComponent(s.id)}` }, h('strong', null, s.title || '未命名'), h('b', { class: 'key' }, s.key)))))]
      : can(ctx.user, 'import') ? empty('還沒有樂譜。先匯入一份。', primary('匯入樂譜', 'plus', null, { href: '#/import' })) : empty('還沒有樂譜。'));
  draw(await load());
  const calm = whenCalm(el, () => load().then(songs => { if (el.isConnected) draw(songs); }, () => {}));
  const off = ctx.store.onChange?.(names => { if (names.includes('songs')) calm.run(); });
  return { destroy() { calm.stop(); off?.(); } };
}

export async function show(el, ctx, { id, query }) {
  const { store } = ctx;
  if (!id) {
    const previous = last();
    // back with its week, or the change would go into the master; a week that is gone is reported below
    const known = previous && (await store.listSongs()).some(s => s.id === previous.id);
    if (!el.isConnected) return; // gone elsewhere while the list was loading
    if (known) {
      return ctx.replace(`#/edit/${encodeURIComponent(previous.id)}${previous.week ? `?week=${encodeURIComponent(previous.week)}` : ''}`);
    }
    return chooser(el, ctx);
  }

  const weekDate = query.get('week');
  const [song, weeks, waiting] = await Promise.all([store.getSong(id), weekDate ? store.listWeeks() : null, canReview(store) ? store.listRemoved().catch(() => []) : []]);
  // waiting for a decision: it can be looked at, not changed
  if (waiting.some(s => s.id === id)) { if (el.isConnected) ctx.replace(`#/read/${encodeURIComponent(id)}?from=review`); return; }
  let rev = song.meta.rev, week = null, weekIndex = -1;
  if (weekDate) {
    week = weeks.find(w => w.date === weekDate) ?? null;
    weekIndex = week ? week.items.findIndex(i => i.songId === id) : -1;
    if (weekIndex < 0) { week = null; toast('這週的歌單裡沒有這首歌，改為編輯原版'); }
  }
  remember(id, week?.date ?? null);

  let item = week?.items[weekIndex];
  const history = [{ score: song.score, key: item?.key ?? null, order: item?.order ?? null }];
  let pos = 0, saved = history[0], selected = null, player = null, verse = 0, inline = null, gone = false;
  const now = () => history[pos];
  const score = () => now().score;

  let cached = null;
  const view = () => {
    const { score: s, key } = now();
    if (!week) return s;
    if (cached?.from !== s || cached.key !== key) cached = { from: s, key, score: inWeek(s, { key }) };
    return cached.score;
  };
  const mapper = () => pitchMapper(score(), view());

  const weekChanged = () => !!week && (now().key !== saved.key || JSON.stringify(now().order) !== JSON.stringify(saved.order));
  // a song field being typed in is applied when it is left, or on saving: until then it is pending
  let typed = null;
  const fieldNames = new Map(); // input -> the score's name for it
  const pending = () => !!typed && !!fieldChange(score(), fieldNames.get(typed), typed.value);
  const dirty = () => now().score !== saved.score || weekChanged() || pending();
  function commitField(input) {
    if (typed === input) typed = null;
    const name = fieldNames.get(input), change = fieldChange(score(), name, input.value);
    if (change) edit({ ...score(), ...change });
    const kept = String(score()[name] ?? '');
    if (input.value !== kept) input.value = kept; // drawData() leaves the field with the focus alone
  }
  const commitTyped = () => { if (typed) commitField(typed); };

  function commit(patch) {
    const score = patch.score ? tidyCurves(patch.score) : now().score;
    const next = { ...now(), ...patch, score };
    if (next.score === now().score && next.key === now().key && next.order === now().order) return;
    history.splice(pos + 1, history.length, next);
    if (history.length > 200) history.shift();
    pos = history.length - 1;
    stopPlayback();
    draw();
  }
  const edit = next => commit({ score: next });
  function jump(step) {
    closeInline(true);
    // a field that kept the focus would show the old text, and apply it again when left
    if (fieldNames.has(document.activeElement)) document.activeElement.blur();
    const next = pos + step;
    if (next < 0 || next >= history.length) return;
    pos = next;
    stopPlayback();
    draw();
  }

  function clampSelection() {
    if (!selected) return;
    const m = Math.min(selected.m, score().measures.length - 1);
    const count = score().measures[m].notes.length;
    const n = selected.n === null || !count ? null : Math.min(selected.n, count - 1);
    // `h`: the head of a stack that is being edited, counted from the top one; only there when it is another
    const h = n === null || n !== selected.n || m !== selected.m ? 0 : Math.min(selected.h ?? 0, Math.max(0, pitchesOf(score().measures[m].notes[n]).length - 1));
    selected = { m, n, ...(h && { h }) };
  }

  /* ---------- note edits ---------- */

  const note = () => selected && selected.n !== null ? score().measures[selected.m].notes[selected.n] : null;
  const need = () => {
    const n = note();
    if (!n) toast('先點一個音符');
    return n;
  };
  const patchNote = fields => edit(setNote(score(), selected.m, selected.n, fields));
  const viewNote = () => view().measures[selected.m].notes[selected.n];
  const viewKey = () => keyAt(view(), selected.m);

  const viewPitch = () => pitchesOf(viewNote())[selected.h ?? 0] ?? null;

  /** The pitch at or before the selection, in the key on screen. */
  function reference() {
    const own = selected?.n != null && viewPitch();
    if (own) return own;
    for (let at = selected; at; at = neighbour(view(), at, -1)) {
      const n = at.n === null ? null : view().measures[at.m].notes[at.n];
      if (n?.p) return n.p;
    }
    return null;
  }

  const replaceNote = next => {
    const { m, n } = selected, measure = score().measures[m];
    edit(setMeasure(score(), m, { notes: measure.notes.map((old, i) => i === n ? next : old) }));
  };
  /** Another pitch for the selected head, which stays selected wherever it then is in its stack. */
  function setPitch(p) {
    const n = note(), own = mapper().back(p, selected.m), h = selected.h ?? 0, list = pitchesOf(n);
    if (list.some((q, i) => i !== h && midi(q) === midi(own))) return toast('這個音已經疊在這裡了');
    list[h] = own;
    const next = withPitches({ ...n, slash: false }, list);
    selected = { ...selected, h: pitchesOf(next).findIndex(q => midi(q) === midi(own)) };
    replaceNote(next);
  }
  /** One more note under the lowest: a third below it, in the key on screen. */
  function addBelow() {
    const n = need();
    if (!n) return;
    if (!n.p || n.slash) return toast('休止符下面不能疊音');
    const key = viewKey(), low = pitchesOf(viewNote()).at(-1);
    const next = withPitches(n, [...pitchesOf(n), mapper().back(stepPitch(stepPitch(low, -1, key), -1, key), selected.m)]);
    selected = { ...selected, h: pitchesOf(next).length - 1 };
    replaceNote(next);
  }
  function keepTop() {
    selected = { m: selected.m, n: selected.n };
    replaceNote(withPitches(note(), [note().p]));
  }
  const setValue = d => need() && patchNote({ d, dots: 0 });
  const toggleDot = () => need() && patchNote({ dots: note().dots ? 0 : 1 });
  function toggleRest() {
    const n = need();
    if (!n) return;
    if (n.p || n.slash) replaceNote({ ...withPitches(n, []), tie: false, slash: false });
    else setPitch(nearestPitch('B', reference(), viewKey()));
  }
  function setAlter(alter) {
    const n = need();
    if (!n) return;
    if (!n.p) return toast('休止符沒有升降');
    setPitch({ ...viewPitch(), alter });
  }
  function runCurve(fn) {
    if (!need()) return;
    const res = fn(score(), selected.m, selected.n);
    if (res.error) return toast(res.error);
    edit(res.score);
  }
  const toggleTieTool = () => runCurve(toggleTie);
  const toggleSlurTool = () => runCurve(toggleSlur);
  const toggleTripletTool = () => runCurve(toggleTriplet);
  function stretchSlurTool(by) {
    if (!need()) return;
    edit(stretchSlur(score(), selected.m, selected.n, by));
  }
  function move(dir, octave) {
    if (!need()) return;
    const p = viewPitch();
    if (!p) return setPitch(nearestPitch('B', reference(), viewKey()));
    if (octave) return setPitch({ ...p, oct: p.oct + dir });
    // past the other heads of its stack
    const others = pitchesOf(viewNote()).filter(q => q !== p).map(midi);
    let next = stepPitch(p, dir, viewKey());
    while (others.includes(midi(next))) next = stepPitch(next, dir, viewKey());
    setPitch(next);
  }
  const setLetter = step => need() && setPitch(nearestPitch(step, reference(), viewKey()));

  function remove() {
    if (!selected) return toast('先點一個音符或小節');
    if (selected.n === null) return removeMeasure(selected.m);
    const heads = pitchesOf(note());
    if (heads.length > 1) return replaceNote(withPitches(note(), heads.filter((_, i) => i !== (selected.h ?? 0))));
    const next = deleteNote(score(), selected.m, selected.n);
    const count = next.measures[selected.m].notes.length;
    selected = { m: selected.m, n: count ? Math.min(selected.n, count - 1) : null };
    edit(next);
  }
  function removeMeasure(m) {
    const next = deleteMeasure(score(), m);
    selected = { m: Math.min(m, next.measures.length - 1), n: null };
    edit(next);
  }
  function addNote() {
    if (!selected) return toast('先點一個音符或小節');
    const list = score().measures[selected.m].notes;
    const at = selected.n === null ? list.length : selected.n + 1;
    const like = list[at - 1];
    const p = like?.p ?? mapper().back(nearestPitch('B', null, viewKey()), selected.m);
    const m = selected.m;
    selected = { m, n: at };
    edit(insertNote(score(), m, at, newNote({ p, d: like?.d ?? 'q', dots: like?.dots ?? 0 })));
  }
  function addMeasure(at = selected ? selected.m + 1 : score().measures.length) {
    let next = insertMeasure(score(), at);
    if (at === 0 && next.measures.length > 1) {
      const { key, time, section } = next.measures[1];
      next = setMeasure(setMeasure(next, 0, { key, time, section }), 1, { key: null, time: null, section: null });
    }
    selected = { m: at, n: 0 };
    edit(next);
  }
  const setSection = (m, tag) => edit(setMeasure(score(), m, { section: tag }));

  const bar = m => barLabel(score(), m);

  function sectionMenu(m, x, y) {
    setPlacing(false);
    const current = score().measures[m].section;
    openMenu(x, y, `從${bar(m)}開始的段落`, [
      ...sectionChoices(current).map(({ tag, name, checked }) => ({ label: name, swipe: tag, checked, run: () => checked || setSection(m, tag) })),
      '-',
      current && { label: '移除段落標記', danger: true, run: () => setSection(m, null) },
      { label: '選別的小節…', run: () => setPlacing(true) },
    ], scoreScroll);
  }
  /** The same, standing at the bar itself. */
  function sectionMenuAt(m) {
    const area = scoreArea.getBoundingClientRect(), tag = boxes?.tagBoxes?.find(b => b.m === m), box = tag ?? boxes?.measureBoxes.find(b => b.m === m);
    sectionMenu(m, area.left + (box?.x ?? 0), area.top + (box ? box.y + box.h : 0) + 4);
  }

  /** 段落 was pressed before a bar was chosen: the next bar tapped opens the menu. */
  let placing = false;
  function setPlacing(on) {
    placing = on;
    placeHint.hidden = !on;
    for (const b of el.querySelectorAll('[data-section]')) b.setAttribute('aria-pressed', String(on));
    if (on && mode() === '只看原圖') setView(narrow.matches ? '只看樂譜' : '對照');
  }
  function sectionTool(open) {
    if (selected) open();
    else setPlacing(!placing);
  }

  async function findSections() {
    const old = sectionsOf(score()), all = guessSections(score()), missing = missingSections(score());
    const names = list => list.map(s => nameOf(s.tag)).join('、'), same = list => list.map(s => `${s.m} ${s.tag}`).join();
    if (!all.length && !missing.length) return toast(old.length ? '沒有可以補上的段落' : '看不出段落，請自己標');
    let how = 'add';
    if (old.length) {
      const other = all.length && same(all) !== same(old);
      if (!missing.length && !other) return toast('沒有可以補上的段落，判斷的結果和現在一樣');
      how = await dialog('自動判斷段落', close => [
        h('p', null, missing.length ? `可以補上 ${names(missing)}，已經標好的不會動。` : '沒有可以補上的段落。'),
        other && h('p', null, `全部換掉的話，現在的 ${old.length} 個標記會換成 ${names(all)}。`),
        actions(
          button('取消', () => close()),
          other && button('全部換掉', () => close('replace')),
          missing.length > 0 && button('只補上缺的', () => close('add'), { class: 'main', autofocus: true }),
        ),
      ]);
      if (!how || gone) return;
    }
    const added = how === 'replace' ? all : missing;
    edit(how === 'replace' ? withSections(score(), all) : addSections(score(), missing));
    toast(`已標出 ${names(added)}，請確認`);
  }

  /** Read the originals again; only empty fields, lyrics and chords are filled, as one step that 復原 takes back. */
  async function rereadText() {
    if (reading) return toast('正在讀取中');
    reading = true;
    try {
      const first = await firstUseNote();
      toast(first ? `讀取文字中…${first}` : '讀取文字中…');
      const text = await readOriginals(originals, ['jianpu', 'staff'].includes(score().source) ? score().source : 'auto');
      if (gone) return;
      closeInline(true);
      const next = applyText(score(), text);
      if (JSON.stringify(next) === JSON.stringify(score())) toast('沒有可以補上的文字');
      else { edit(next); toast('已補上讀到的文字，可以按「復原」取消'); }
    } catch (e) {
      console.error(e);
      if (!gone) toast('沒有讀到文字（離線或裝置不支援）', 'error');
    } finally {
      reading = false;
    }
  }

  const rereadItem = () => originals.length && { label: '重新讀取文字', run: rereadText };
  const menuTitle = () => {
    const { m, n } = selected;
    return n === null ? bar(m) : `${bar(m)}，${noteText(view().measures[m].notes[n])}`;
  };
  const stacked = () => pitchesOf(note()).length > 1;
  const stackItems = () => [
    pitchesOf(note()).length > 0 && { label: '加一個疊音', run: addBelow },
    stacked() && { label: '只留最高音', run: keepTop },
  ];
  const removeLabel = () => stacked() ? `刪除 ${pitchName(viewPitch())}` : null;
  function curveItems() {
    const cur = note();
    const underSlur = !!cur && !!slurAt(score(), selected.m, selected.n);
    return [
      { label: '連結線', checked: !!cur?.tie, run: toggleTieTool },
      { label: '圓滑線', checked: underSlur, run: toggleSlurTool },
      underSlur && { label: '圓滑線延長到下一個音', run: () => stretchSlurTool(1) },
      underSlur && { label: '圓滑線縮短一個音', run: () => stretchSlurTool(-1) },
      { label: '三連音', checked: cur?.tuplet === 3, run: toggleTripletTool },
    ];
  }
  function selectionItems(x, y) {
    const { m, n } = selected;
    const hasNote = n !== null;
    return [
      { label: '在這裡設定段落…', run: () => sectionMenu(m, x, y) },
      { label: '加和弦', run: () => openInline('chord') },
      { label: '加歌詞', run: () => openInline('lyric') },
      '-',
      { label: '加音符', run: addNote },
      ...stackItems(),
      hasNote && { label: '改成休止符／音符', run: toggleRest },
      ...(hasNote ? curveItems() : []),
      hasNote && { label: removeLabel() ?? '刪除音符', danger: true, run: remove },
      '-',
      { label: '在前面插入小節', run: () => addMeasure(m) },
      { label: '在後面插入小節', run: () => addMeasure(m + 1) },
      { label: '刪除小節', danger: true, run: () => removeMeasure(m) },
    ];
  }

  function scoreMenu(x, y, from) {
    const reread = rereadItem();
    if (!selected) return reread ? openMenu(x, y, '整首歌', [reread], from) : toast('先點一個音符或小節');
    openMenu(x, y, menuTitle(), [...selectionItems(x, y), reread && '-', reread], from);
  }

  function download() {
    closeInline(true);
    downloadMusicXML(ctx, view(), week?.date);
  }

  /** 更多: what the selection offers, then what concerns the whole song. A phone has no other place for the latter. */
  function moreMenu(x, y, from) {
    const phone = narrow.matches;
    openMenu(x, y, selected ? menuTitle() : '更多', [
      phone && { label: player ? '停止播放' : '播放旋律', run: togglePlay },
      phone && '-',
      ...(selected ? selectionItems(x, y) : phone ? [
        { label: '段落…', run: () => setPlacing(true) },
        { label: '加小節', run: () => addMeasure() },
      ] : []),
      '-',
      { label: '自動判斷段落', run: findSections },
      phone && { label: '歌曲資料', run: showData },
      phone && { label: '匯出 PDF', run: () => ctx.go(exportHash()) },
      canMuseScore.matches && { label: '用 MuseScore 編輯', run: openMuseScore },
      { label: '下載 MusicXML', run: download },
      rereadItem(),
      ...(phone && sourcePages.length ? ['-', ...VIEWS.map(v => ({ label: v, checked: v === mode(), run: () => setView(v) }))] : []),
    ], from);
  }

  /** 音符, in the phones' dock: everything about the selected note. */
  function noteMenu(from) {
    const n = note();
    openMenu(0, 0, n ? menuTitle() : '音符', [
      ...VALUES.map(([d, label]) => ({ label, checked: n?.d === d, run: () => setValue(d) })),
      { label: '附點', checked: !!n?.dots, run: toggleDot },
      { label: '休止符', run: toggleRest },
      '-',
      { label: '升', run: () => setAlter(1) },
      { label: '降', run: () => setAlter(-1) },
      { label: '還原', run: () => setAlter(0) },
      ...curveItems(),
      '-',
      { label: '加音符', run: addNote },
      ...stackItems(),
      { label: removeLabel() ?? '刪除', danger: true, run: remove },
    ], from);
  }

  /** What a click on the score or the original chose. */
  function choose({ tag, ...pick }) {
    closeInline(true);
    const ask = tag || placing;
    selected = ask ? { m: pick.m, n: null } : pick;
    draw();
    if (ask) sectionMenuAt(pick.m);
  }

  /** A menu opened from the dock stands right above it, at the side of its button. */
  function fromDock(e, open) {
    const button = e.currentTarget, at = button.getBoundingClientRect();
    open(button);
    const menu = document.querySelector('.menu');
    if (!menu) return;
    menu.style.left = `${Math.max(4, Math.min(at.left, innerWidth - menu.offsetWidth - 4))}px`;
    menu.style.top = `${Math.max(4, dock.getBoundingClientRect().top - menu.offsetHeight - 4)}px`;
  }

  /* ---------- key and order ---------- */

  function stepKey(dir) {
    closeInline(true);
    const next = keyStep(week ? now().key : score().key, dir);
    if (week) commit({ key: next });
    else {
      // the key the song came in stays, the library is searched by it
      const before = score();
      edit(transposeReview(before, transposeScore({ ...before, originalKey: before.originalKey ?? before.key }, next)));
    }
  }
  // the week's key and 歌序 are shown, but only changed by someone who plans the weeks
  const fixed = !!week && !can(ctx.user, 'week');
  const setOrder = order => week ? commit({ order }) : edit({ ...score(), order });

  /* ---------- playback ---------- */

  function stopPlayback() {
    if (!player) return;
    player.stop();
    player = null;
    mark(null);
    playButton.textContent = '▶ 播放旋律';
    playButton.classList.remove('on');
  }
  function togglePlay() {
    if (player) return stopPlayback();
    try {
      player = play(view(), {
        order: week ? now().order : undefined,
        tempo: view().tempo || 80,
        onMeasure: m => { if (m === null) stopPlayback(); else mark(m); },
      });
      playButton.textContent = '■ 停止';
      playButton.classList.add('on');
    } catch (e) { ctx.fail(e, '無法播放'); }
  }

  /* ---------- the score ---------- */

  const scoreHost = h('div', { class: 'score-host' });
  const playMark = h('div', { class: 'play-mark', hidden: true });
  const scoreArea = h('div', { class: 'score-area' }, scoreHost, playMark);
  const scoreScroll = h('div', { class: 'score-scroll', tabindex: '0', role: 'application', 'aria-label': '樂譜。左右鍵選音符，上下鍵改音高' }, scoreArea);
  const status = h('p', { class: 'sr', role: 'status', 'aria-live': 'polite' });
  let boxes = null, drawnWidth = 0, shownAt = '';

  function place(element, box) {
    Object.assign(element.style, { left: `${box.x}px`, top: `${box.y}px`, width: `${box.w}px`, height: `${box.h}px` });
  }
  /** Scroll a box of the content into sight, inside its own scroller only. */
  function intoView(scroller, box) {
    if (box.y < scroller.scrollTop || box.y + box.h > scroller.scrollTop + scroller.clientHeight) scroller.scrollTop = box.y - 24;
    if (box.x < scroller.scrollLeft || box.x + box.w > scroller.scrollLeft + scroller.clientWidth) scroller.scrollLeft = box.x - 24;
  }
  /** The same for the page, where it scrolls: the box must not be under the bars at its top or bottom. */
  function reveal(box) {
    intoView(scoreScroll, box);
    // where the area is now says how far its own scroller has moved it
    const top = scoreArea.getBoundingClientRect().top + box.y;
    const under = narrow.matches ? head.offsetHeight
      : (document.querySelector('.top')?.offsetHeight ?? 0) + (getComputedStyle(toolbar).position === 'sticky' ? toolbar.offsetHeight : 0);
    const over = innerHeight - (dock.offsetHeight || 0) - (reviewBar.offsetHeight || 0);
    if (top < under || top + Math.min(box.h, over - under) > over) scrollBy(0, top - under - 8);
  }
  function mark(m) {
    const box = m === null ? null : boxes?.measureBoxes.find(b => b.m === m);
    playMark.hidden = !box;
    if (box) { place(playMark, box); reveal(box); }
  }

  let phoneLines = null; // readingLayout tries many sizes: half the time of a redraw, so it is kept
  function linesFor(shown, width) {
    const made = `${width} ${layoutSignature(shown)}`;
    if (phoneLines?.made !== made) phoneLines = { made, layout: readingLayout(shown, { width }) };
    return phoneLines.layout;
  }

  function drawScore() {
    const shown = view();
    const room = scoreScroll.clientWidth || 700;
    drawnWidth = room;
    const marked = new Set(reviewItems(score()).map(i => i.m));
    const top = scoreScroll.scrollTop, left = scoreScroll.scrollLeft;
    let drawn = shown, width = Math.max(room, 340), scale = room < 600 ? .66 : .8;
    // a phone takes the size and the lines of 看譜, so that notes can be read and tapped
    if (narrow.matches) {
      const layout = linesFor(shown, room - 2);
      drawn = withLineBreaks(shown, layout.systems.map(system => system.measures));
      scale = layout.scale;
      width = layout.wider ? Math.ceil((layout.width + 2) * scale) : room;
    }
    boxes = renderScore(scoreHost, drawn, {
      width, scale, selected, issues: marked,
      onPick: pick => { scoreScroll.focus({ preventScroll: true }); choose(pick); },
    });
    scoreScroll.scrollTop = top;
    scoreScroll.scrollLeft = left;
    const box = selected && (selected.n === null ? boxes.measureBoxes.find(b => b.m === selected.m) : boxes.noteBoxes.find(b => b.m === selected.m && b.n === selected.n));
    const at = selected ? `${selected.m},${selected.n}` : '';
    // the page follows only when the selection moved: a change of key must not scroll away from the stepper
    if (box) (at === shownAt ? intoView(scoreScroll, box) : reveal(box));
    shownAt = at;
    status.textContent = !selected ? '' : `${bar(selected.m)}${selected.n === null ? '' : `，第 ${selected.n + 1} 個音：${noteText(shown.measures[selected.m].notes[selected.n])}${stacked() ? `，選到 ${pitchName(viewPitch())}` : ''}`}`;
  }

  /* ---------- chord and lyric typing on the score ---------- */

  function closeInline(keep = false) {
    if (!inline) return;
    const was = inline;
    inline = null;
    was.box.remove();
    el.classList.remove('typing');
    if (keep) was.apply();
  }

  /** Before anything else changes notes or measures, the typed text goes to the note it was typed for. */
  function finishInline() {
    if (!inline) return;
    closeInline(true);
    scoreScroll.focus({ preventScroll: true });
  }

  // a press on the score must not blur the input: blur redraws the score, and the click would find nothing
  scoreArea.addEventListener('pointerdown', e => { if (inline && !inline.box.contains(e.target)) e.preventDefault(); });
  scoreArea.addEventListener('click', e => { if (inline && !e.target.closest('.inline-input, [data-m]')) finishInline(); });

  const sung = at => at.n !== null && (score().measures[at.m].notes[at.n].p || score().measures[at.m].notes[at.n].slash);

  function openInline(type) {
    closeInline(true);
    if (!selected) selected = { m: 0, n: score().measures[0].notes.length ? 0 : null };
    if (type === 'lyric' && !sung(selected)) {
      let next = selected.n === null && score().measures[selected.m].notes.length ? { m: selected.m, n: 0 } : selected;
      while (next && !sung(next)) next = neighbour(score(), next, 1);
      if (!next) return toast('這裡沒有可以填詞的音符');
      selected = next;
    }
    if (mode() === '只看原圖') setView(narrow.matches ? '只看樂譜' : '對照');
    drawScore();
    const { m, n } = selected;
    const measure = score().measures[m];
    const at = n === null ? 0 : onsetOf(measure, n);
    const value = type === 'chord'
      ? view().measures[m].chords.find(c => Math.abs(c.at - at) < 1e-4)?.text ?? ''
      : measure.notes[n].lyrics[verse] ?? '';
    const input = h('input', { type: 'text', value, maxlength: 40, autocomplete: 'off', spellcheck: 'false', 'aria-label': type === 'chord' ? `${bar(m)}的和弦` : `第 ${verse + 1} 段歌詞` });
    const hint = h('span', { class: 'inline-hint' }, type === 'chord' ? '和弦' : `第 ${verse + 1} 段`,
      h('span', { class: 'keys' }, type === 'chord' ? '，Tab 下一個' : '，Tab 下一個，↑↓ 換段'));
    // without a Tab key these go on; the input must keep the focus, or the keyboard closes
    const hop = (label, dir) => h('button', { type: 'button', class: 'btn hop', onpointerdown: e => e.preventDefault(), onclick: () => goOn(dir) }, label);
    const box = h('div', { class: 'inline-input' }, h('div', { class: 'inline-row' }, hop('上一個', -1), input, hop('下一個', 1)), hint);
    const measureBox = boxes.measureBoxes.find(b => b.m === m);
    const noteBox = n === null ? null : boxes.noteBoxes.find(b => b.m === m && b.n === n);
    const y = type === 'chord' ? Math.max(0, measureBox.y - 8) : measureBox.y + measureBox.h - 30;
    box.style.top = `${y}px`;
    const apply = () => {
      let text = input.value.trim();
      if (text === value) return;
      if (type === 'chord') {
        const from = keyAt(view(), m), to = keyAt(score(), m);
        if (text && from !== to) text = transposeChord(text, from, to);
        edit(setChord(score(), m, at, text));
      } else edit(setLyric(score(), m, n, verse, text));
    };
    const current = inline = { box, apply };
    const done = keep => { closeInline(keep); draw(); scoreScroll.focus({ preventScroll: true }); };
    const goOn = dir => {
      closeInline(true);
      let next = { m, n };
      do next = neighbour(score(), next, dir);
      while (next && type === 'lyric' && !sung(next));
      if (!next) { draw(); return; }
      selected = next;
      openInline(type);
    };
    input.addEventListener('keydown', e => {
      e.stopPropagation();
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        if (!e.isComposing) { done(true); save(); }
        return;
      }
      if (e.isComposing) return;
      if (e.key === 'Tab') { e.preventDefault(); goOn(e.shiftKey ? -1 : 1); }
      else if (e.key === 'Enter') { e.preventDefault(); done(true); }
      else if (e.key === 'Escape') { e.preventDefault(); done(false); }
      else if (type === 'lyric' && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
        e.preventDefault();
        closeInline(true);
        verse = Math.max(0, Math.min(7, verse + (e.key === 'ArrowDown' ? 1 : -1)));
        openInline(type);
      }
    });
    input.addEventListener('blur', () => { if (inline === current) closeInline(true); });
    scoreArea.append(box);
    const x = Math.max(0, Math.min(noteBox?.x ?? measureBox.x, scoreArea.clientWidth - box.offsetWidth - 4));
    box.style.left = `${x}px`;
    input.focus({ preventScroll: true });
    input.select();
    intoView(scoreScroll, { x, y, w: box.offsetWidth, h: box.offsetHeight });
    if (!touch.matches) return;
    // the on-screen keyboard covers the lower half: bring the input up near the top
    el.classList.add('typing');
    const top = box.getBoundingClientRect().top, clear = (narrow.matches ? head.offsetHeight : toolbar.getBoundingClientRect().bottom) + 48;
    if (top < clear || top > innerHeight * .3) scrollBy(0, top - clear);
  }

  /* ---------- original pages ---------- */

  const sourceScroll = h('div', { class: 'source-scroll' });
  const sourceSection = h('section', { class: 'source-pane', 'aria-label': '原圖', hidden: true }, h('div', { class: 'pane-label' }, '原圖'), sourceScroll);
  const urls = [];
  let sourcePages = [], originals = [], reading = false;

  function pickFromImage(page, e, img) {
    const r = img.getBoundingClientRect();
    const x = (e.clientX - r.left) / r.width * img.naturalWidth, y = (e.clientY - r.top) / r.height * img.naturalHeight;
    const m = score().measures.findIndex(({ src }) => src && src.page === page && x >= src.x0 && x <= src.x1 && y >= src.y0 && y <= src.y1);
    if (m < 0) return;
    choose({ m, n: null });
  }

  function drawSource() {
    const src = selected ? score().measures[selected.m].src : null;
    sourcePages.forEach(({ img, outline, page }, i) => {
      const on = !!src && src.page === i && img.naturalWidth > 0;
      outline.hidden = !on;
      if (!on) return;
      const pct = (v, size) => `${v / size * 100}%`;
      Object.assign(outline.style, { left: pct(src.x0, img.naturalWidth), top: pct(src.y0, img.naturalHeight), width: pct(src.x1 - src.x0, img.naturalWidth), height: pct(src.y1 - src.y0, img.naturalHeight) });
      const k = img.clientWidth / img.naturalWidth;
      if (k) intoView(sourceScroll, { x: src.x0 * k, y: page.offsetTop + src.y0 * k, w: (src.x1 - src.x0) * k, h: (src.y1 - src.y0) * k });
    });
  }

  /* ---------- saving ---------- */

  let saving = null;
  /** True when the changes are stored. Asked while a save runs, it waits for that one and then stores what came since. */
  async function save() {
    closeInline(true);
    const waited = !!saving;
    while (saving) if (!await saving) return false;
    commitTyped();
    if (!dirty()) { if (!waited) toast('沒有要儲存的變更'); return true; }
    saving = write();
    try { return await saving; } finally { saving = null; }
  }

  async function write() {
    saveButton.disabled = true;
    saveLabel.textContent = '儲存中…';
    const state = now();
    try {
      if (state.score !== saved.score) {
        const meta = await store.saveSong(state.score, { rev });
        rev = meta.rev;
        saved = { ...saved, score: state.score };
      }
      if (week && !await writeWeek(state)) return true;
      toast('已儲存');
      return true;
    } catch (e) {
      if (e.code === 'conflict') await conflict(e);
      else ctx.fail(e, '儲存失敗');
      return false;
    } finally {
      saveButton.disabled = false;
      drawSave();
    }
  }

  /** False when the week no longer lists the song: that was said, and nothing is left waiting to be saved. */
  async function writeWeek(state) {
    const patch = {};
    if (state.key !== saved.key) patch.key = state.key;
    if (JSON.stringify(state.order) !== JSON.stringify(saved.order)) patch.order = state.order;
    if (!Object.keys(patch).length) return true;
    const stored = await saveWeekEntry(store, week.date, { songId: id, index: weekIndex, patch: { title: state.score.title, ...patch } });
    if (!stored) {
      saved = { ...saved, key: state.key, order: state.order };
      toast(`這首歌已經不在 ${dateLabel(week.date)}的歌單裡，本週的調和歌序沒有存到（歌曲本身的修改不受影響）`, 'error');
      return false;
    }
    week = stored.week;
    weekIndex = stored.index;
    item = week.items[weekIndex];
    // what was not changed here may have been changed elsewhere: take it up, also in the steps to undo
    const base = saved;
    saved = { ...saved, key: item.key, order: item.order };
    let taken = false;
    for (const field of ['key', 'order']) {
      const was = JSON.stringify(base[field]);
      if (field in patch || JSON.stringify(item[field]) === was) continue;
      history.forEach((entry, i) => { if (JSON.stringify(entry[field]) === was) history[i] = { ...entry, [field]: item[field] }; });
      taken = true;
    }
    cached = null;
    if (taken) draw();
    else drawData();
    return true;
  }

  const BECAME = {
    waiting: '這首歌已經有人刪除，正在等管理員確認。還原之後就可以再存一次。',
    either: '這首歌已經有人刪除，可能還在等管理員確認。如果管理員還原，就可以再存一次。',
    deleted: '這首歌已經從總庫刪除。',
  };
  async function conflict(e) {
    const became = await whatBecame(store, id);
    if (gone) return;
    if (became) {
      await dialog('沒有存到：這首歌已經刪除', close => h('div', null,
        h('p', null, `${BECAME[became]}你的修改還在畫面上，可以先下載自己的版本。`),
        actions(button('下載我的版本', () => downloadMusicXML(ctx, view(), week?.date)), button('繼續編輯', () => close(), { class: 'main' }))));
      return;
    }
    const choice = await dialog('沒有存到：別人剛剛改過', close => h('div', null,
      h('p', null, `${e.message || '這首歌在別的地方被修改了'}。你的修改還在畫面上。可以先下載自己的版本，再載入最新版。`),
      actions(button('下載我的版本', () => downloadMusicXML(ctx, view(), week?.date)), button('繼續編輯', () => close()), button('載入最新版（放棄我的修改）', () => close('reload'), { class: 'danger-fill' }))));
    if (choice === 'reload') { saved = now(); history.length = pos + 1; ctx.go(location.hash); }
  }

  /* ---------- someone else's changes ---------- */

  /** A newer version on the server is taken up if there is nothing of ours to lose; else saving reports it. */
  async function refresh() {
    if (gone || dirty()) return;
    let meta, fresh = null, other = null;
    try {
      meta = (await store.listSongs()).find(s => s.id === id);
      if (meta && meta.rev > rev) fresh = await store.getSong(id);
      if (week) {
        other = (await store.listWeeks()).find(w => w.date === week.date);
        if (other && other.rev <= week.rev) other = null;
      }
    } catch { return; }
    const index = other ? entryIn(other.items, id, weekIndex) : -1;
    if (gone || dirty() || !fresh && index < 0) return;
    if (calm.blocked()) return calm.run();
    stopPlayback();
    let state = now();
    if (fresh) {
      rev = fresh.meta.rev;
      const time = fresh.score.time;
      if (![...timeSelect.options].some(o => o.value === time)) timeSelect.append(h('option', { value: time }, time));
      state = { ...state, score: fresh.score };
    }
    if (index >= 0) {
      week = other;
      weekIndex = index;
      item = week.items[index];
      cached = null;
      state = { ...state, key: item.key, order: item.order };
    }
    history.splice(0, history.length, state);
    pos = 0;
    saved = state;
    draw();
  }

  /* ---------- layout ---------- */

  // a button that leaves the focus where it was, so that typing on the score goes on
  const tool = (label, picture, run, props = {}) => h('button', { type: 'button', ...props, class: 'tool', onclick: e => { finishInline(); run(e); }, onpointerdown: e => e.preventDefault() },
    h('span', { class: 'tool-icon' }, picture), label);
  const sep = () => h('span', { class: 'tool-sep', 'aria-hidden': 'true' });
  const word = text => h('strong', null, text);
  const below = e => e.currentTarget.getBoundingClientRect();
  const undoButton = tool('復原', icon('undo'), () => jump(-1), { title: '復原 Ctrl+Z' });
  const redoButton = tool('重做', icon('redo'), () => jump(1), { title: '重做 Ctrl+Y' });
  const quick = (name, label, step) => iconButton(name, label, () => jump(step), { class: `plain phone ${name}`, onpointerdown: e => e.preventDefault() });
  const undoQuick = quick('undo', '復原', -1), redoQuick = quick('redo', '重做', 1);
  const playButton = button('▶ 播放旋律', togglePlay, { class: 'plain play' });
  const up = () => tool('升高', icon('arrowUp'), () => move(1), { title: '升高（↑，Shift+↑ 高八度）' });
  const down = () => tool('降低', icon('arrowDown'), () => move(-1), { title: '降低（↓，Shift+↓ 低八度）' });
  const toolbar = h('div', { class: 'toolbar', role: 'toolbar', 'aria-label': '樂譜編輯工具' },
    undoButton, redoButton, sep(),
    up(), down(), sep(),
    VALUES.map(([d, label, key]) => tool(label, noteIcon(d), () => setValue(d), { title: `${label}（${key}）`, 'data-d': d })),
    tool('附點', noteIcon('q', true), toggleDot, { title: '附點（.）', 'data-dot': '' }),
    tool('休止符', icon('rest', 26), toggleRest, { title: '休止符（0）' }),
    sep(),
    tool('升', icon('sharp', 24), () => setAlter(1)), tool('降', icon('flat', 24), () => setAlter(-1)), tool('還原', icon('natural', 24), () => setAlter(0)),
    tool('連結線', icon('tie'), toggleTieTool, { 'data-tie': '' }),
    tool('圓滑線', icon('slur'), toggleSlurTool, { 'data-slur': '' }),
    tool('三連音', icon('triplet'), toggleTripletTool, { 'data-triplet': '' }),
    sep(),
    tool('和弦', word('C7'), () => openInline('chord')), tool('歌詞', word('詞'), () => openInline('lyric')),
    tool('段落', word('段'), e => { const r = below(e); sectionTool(() => sectionMenu(selected.m, r.left, r.bottom)); }, { 'aria-haspopup': 'menu', 'aria-pressed': 'false', 'data-section': '', title: '標出主歌、副歌從哪一小節開始' }),
    sep(),
    tool('加音符', icon('addNote'), addNote), tool('加小節', icon('addMeasure'), () => addMeasure()),
    tool('刪除', icon('trash'), remove, { title: '刪除（Delete）' }),
    tool('更多', word('⋯'), e => moreMenu(below(e).right - 220, below(e).bottom, e.currentTarget), { 'aria-haspopup': 'menu' }));
  const dock = h('div', { class: 'phone-bar dock phone', role: 'toolbar', 'aria-label': '樂譜編輯工具' },
    up(), down(),
    tool('音符', noteIcon('q'), e => fromDock(e, noteMenu), { 'aria-haspopup': 'menu' }),
    tool('和弦', word('C7'), () => openInline('chord')), tool('歌詞', word('詞'), () => openInline('lyric')),
    tool('段落', word('段'), e => fromDock(e, () => sectionTool(() => sectionMenu(selected.m, 0, 0))), { 'aria-haspopup': 'menu', 'aria-pressed': 'false', 'data-section': '' }),
    tool('更多', word('⋯'), e => fromDock(e, from => moreMenu(0, 0, from)), { 'aria-haspopup': 'menu' }));

  const placeHint = h('div', { class: 'place-hint', role: 'status', hidden: true }, h('span', null, '點一下段落開始的那個小節'), button('取消', () => setPlacing(false)));

  const orderBox = h('div', { class: 'order-box' });
  const saveButton = primary('儲存', 'check', save, { class: 'save' });
  const saveLabel = saveButton.querySelector('.primary-label');
  const songField = (name, props) => {
    const input = h('input', {
      ...props,
      oninput: () => { typed = fieldChange(score(), name, input.value) ? input : null; if (!saveButton.disabled) drawSave(); },
      onchange: () => { commitField(input); drawData(); },
    });
    fieldNames.set(input, name);
    return input;
  };
  const titleInput = songField('title', { class: 'title-input', 'aria-label': '歌名', maxlength: 200, placeholder: '歌名' });
  const whereText = h('span', { class: 'where' });
  const bpm = songField('tempo', { type: 'number', min: 20, max: 400, inputmode: 'numeric' });
  const timeSelect = select(TIMES.includes(song.score.time) ? TIMES : [song.score.time, ...TIMES], song.score.time, { onchange: e => edit({ ...score(), time: e.target.value }) });
  const textInput = (name, maxlength = 200) => songField(name, { type: 'text', maxlength });
  const texts = Object.fromEntries(['titleEn', 'subtitle', 'lyricist', 'composer', 'translator'].map(name => [name, textInput(name)]));
  texts.copyright = textInput('copyright', 500);
  const keyOut = h('output', { 'aria-live': 'polite' });
  const originalKey = select(KEY_CHOICES, '', { 'aria-label': '原調（只改標示，不改音符）', onchange: e => edit({ ...score(), originalKey: e.target.value }) });
  const issues = h('div', { class: 'issues' });
  const countButton = h('button', { type: 'button', class: 'btn count', onclick: () => showReview(0) });
  const reviewBar = h('section', { class: 'review-bar', 'aria-label': '要確認的地方', hidden: true });
  let review = null;
  const columns = h('div', { class: 'editor-columns' });
  const exportHash = () => `#/export?song=${encodeURIComponent(id)}${week ? `&week=${week.date}` : ''}`;

  function drawSave() {
    const changed = dirty();
    saveLabel.textContent = changed ? '儲存' : '已儲存';
    saveButton.classList.toggle('clean', !changed);
  }

  function drawOrder() {
    const focused = orderBox.contains(document.activeElement) ? [...orderBox.querySelectorAll('button')].indexOf(document.activeElement) : -1;
    const order = week ? now().order : orderOf(score());
    const printed = printedOrder(score());
    replace(orderBox, h('div', { class: 'pane-label' }, week ? '本週歌序' : '歌序', !fixed && h('span', { class: 'desk' }, '點字母移除，+ 加一段')),
      fixed ? orderLine(order) : orderEditor(order, setOrder),
      !week && score().order && printed.length && JSON.stringify(order) !== JSON.stringify(printed)
        ? h('button', { type: 'button', class: 'link small', onclick: () => { const { order: _, ...rest } = score(); edit(rest); } }, '照譜面順序') : null);
    if (focused >= 0) { const all = orderBox.querySelectorAll('button'); all[Math.min(focused, all.length - 1)]?.focus(); }
  }

  function drawData() {
    const s = score();
    whereText.textContent = whereLabel(week?.date, weekIndex);
    keyOut.textContent = week ? now().key : s.key;
    const original = s.originalKey ?? s.key;
    if (![...originalKey.options].some(o => o.value === original)) originalKey.append(h('option', { value: original }, original));
    originalKey.value = original;
    const set = (input, value) => { if (document.activeElement !== input) input.value = value; };
    set(titleInput, s.title);
    set(bpm, s.tempo ?? '');
    for (const [name, input] of Object.entries(texts)) set(input, s[name] ?? '');
    timeSelect.value = s.time;
  }

  function goTo(m) {
    closeInline(true);
    selected = { m, n: score().measures[m].notes.length ? 0 : null };
    draw();
    const box = boxes?.measureBoxes.find(b => b.m === m);
    if (box && !scorePane.hidden) reveal(box);
  }

  /** One thing to look at; `after` follows a choice. */
  function issueCard(it, after = () => {}) {
    const map = mapper();
    const shown = (list, m) => list.map(n => mapPitches(n, p => map.to(p, m)));
    const choice = (top, bottom, run) => h('button', { type: 'button', class: 'choice', onclick: () => { run(); after(); } }, h('strong', null, top), h('span', null, bottom));
    const head = h('button', { type: 'button', class: 'link measure-link', onclick: () => goTo(it.m) }, bar(it.m));
    let choices;
    if (it.kind === 'diff' && it.ai) {
      const d = diffLabels(shown(it.program, it.m), shown(it.ai, it.m));
      choices = h('div', { class: 'choices' },
        choice(d.program, '採用程式', () => edit(dismissItem(score(), it))),
        choice(d.ai, '採用 AI', () => { selected = { m: it.m, n: null }; edit(adoptAI(score(), it)); }));
    } else choices = h('div', { class: 'choices single' }, button('看過了，沒問題', () => { edit(dismissItem(score(), it)); after(); }));
    return h('div', { class: 'issue' }, head, h('div', { class: 'small muted' }, it.why), choices);
  }

  function drawIssues() {
    const items = reviewItems(score());
    const title = items.length ? `${items.length} 處要確認` : '校對完成';
    countButton.textContent = title;
    countButton.hidden = !items.length;
    replace(issues, h('h2', null, title),
      items.length ? items.map(it => issueCard(it)) : h('p', { class: 'muted small' }, '存檔前可以播放一次，用聽的核對。'));
    drawReview(items);
  }

  /* Where the list is not beside the score, one item at a time stands under it, the measure in sight above. */
  function drawReview(items = reviewItems(score())) {
    const buttons = () => [...reviewBar.querySelectorAll('button')];
    // the panel is drawn anew after every choice; the keyboard stays where it was in it
    const focused = buttons().indexOf(document.activeElement);
    if (review !== null && !items.length) review = null;
    reviewBar.hidden = review === null;
    el.classList.toggle('reviewing', review !== null);
    if (review === null) {
      replace(reviewBar);
      if (focused >= 0) scoreScroll.focus({ preventScroll: true });
      return;
    }
    review = Math.min(review, items.length - 1);
    const turn = (name, label, dir) => iconButton(name, label, () => showReview((review + dir + items.length) % items.length), { class: 'plain' });
    replace(reviewBar,
      h('div', { class: 'review-head' },
        h('strong', null, `要確認 ${review + 1}／${items.length}`),
        turn('arrowUp', '上一處', -1), turn('arrowDown', '下一處', 1),
        button('收起', () => { review = null; drawReview(); countButton.focus({ preventScroll: true }); }, { class: 'plain' })),
      issueCard(items[review], () => showReview(review)));
    if (focused >= 0) buttons()[Math.min(focused, buttons().length - 1)].focus({ preventScroll: true });
  }
  function showReview(i) {
    const items = reviewItems(score());
    review = items.length ? Math.min(i, items.length - 1) : null;
    drawReview(items);
    if (review === null) return toast('校對完成');
    goTo(items[review].m);
  }

  const scorePane = h('section', { class: 'score-pane', 'aria-label': '可編輯樂譜' }, h('div', { class: 'pane-label' }, '可編輯樂譜'), h('div', { class: 'paper' }, scoreScroll), status);
  const narrow = matchMedia('(max-width: 44rem)');
  const touch = matchMedia('(max-width: 44rem), (pointer: coarse)');
  const canMuseScore = matchMedia('(min-width: 60rem) and (pointer: fine)');
  // a phone starts with the score alone, so that it is near the top of the screen
  let phoneMode = '只看樂譜';
  const mode = () => !sourcePages.length ? '只看樂譜' : narrow.matches ? phoneMode : viewMode;
  const makeSwitch = () => segmented('顯示方式', VIEWS, viewMode, v => { viewMode = v; layout(); draw(); }, { class: 'small desk' });
  let viewSwitch = makeSwitch();

  function layout() {
    sourceSection.hidden = mode() === '只看樂譜';
    scorePane.hidden = mode() === '只看原圖';
    viewSwitch.hidden = !sourcePages.length;
    columns.dataset.view = mode();
  }
  function setView(v) {
    if (narrow.matches) phoneMode = v;
    else {
      viewMode = v;
      const next = makeSwitch();
      viewSwitch.replaceWith(viewSwitch = next);
    }
    layout();
    draw();
  }

  const data = h('details', { class: 'data-pane' }, h('summary', null, '歌曲資料'),
    h('div', { class: 'data-fields' }, field('原調（只改標示）', originalKey), field('拍號', timeSelect), field('拍速', bpm), field('英文歌名', texts.titleEn, { class: 'wide' }), field('副標題（經文等）', texts.subtitle, { class: 'wide' }),
      field('作詞', texts.lyricist), field('作曲', texts.composer), field('英文翻譯', texts.translator, { class: 'wide' }),
      field('版權（英文，印在每頁最下面）', texts.copyright, { class: 'wide' })));
  function showData() {
    data.open = true;
    data.scrollIntoView({ block: 'start' });
    data.querySelector('summary').focus({ preventScroll: true });
  }
  let msOpen = null;
  function openMuseScore() {
    if (msOpen || gone) return;
    closeInline(true);
    commitTyped();
    stopPlayback();
    const before = score();
    const note = week && now().key !== before.key ? `總庫原版（${before.key} 調）` : '';
    const abort = new AbortController();
    const control = {};
    const state = msOpen = { abort, control, leaving: false, done: null };
    state.done = (async () => {
      let next = null;
      try {
        next = await editInMuseScore(before, {
          note, signal: abort.signal, control,
          onDownload: name => recordExport(store, { format: museFormat(name), songs: [id] }),
        });
      } finally {
        if (msOpen === state) msOpen = null;
      }
      if (gone) return;
      if (!next || deepEqual(before, next)) {
        if (!state.leaving) toast('沒有變更');
        return;
      }
      if (![...timeSelect.options].some(o => o.value === next.time)) timeSelect.append(h('option', { value: next.time }, next.time));
      selected = null;
      edit(next);
      toast('已帶回 MuseScore 的修改，記得儲存');
    })();
  }

  const msCredit = h('p', { class: 'side-credit muted small ms-only' },
    '進階編輯 ',
    h('a', { href: 'https://musescore.org', target: '_blank', rel: 'noopener' }, 'Powered by MuseScore Studio'));
  columns.append(h('div', { class: 'panes' }, sourceSection, scorePane),
    h('aside', { class: 'side', 'aria-label': '歌曲資料與校對' }, issues, data, msCredit));

  function draw() {
    if (gone) return;
    clampSelection();
    undoButton.disabled = undoQuick.disabled = pos === 0;
    redoButton.disabled = redoQuick.disabled = pos === history.length - 1;
    const n = note();
    const underSlur = !!n && !!slurAt(score(), selected.m, selected.n);
    for (const b of toolbar.querySelectorAll('[data-d]')) b.setAttribute('aria-pressed', String(!!n && n.d === b.dataset.d));
    toolbar.querySelector('[data-dot]').setAttribute('aria-pressed', String(!!n?.dots));
    toolbar.querySelector('[data-tie]').setAttribute('aria-pressed', String(!!n?.tie));
    toolbar.querySelector('[data-slur]').setAttribute('aria-pressed', String(underSlur));
    toolbar.querySelector('[data-triplet]').setAttribute('aria-pressed', String(n?.tuplet === 3));
    drawSave();
    drawOrder();
    drawData();
    drawIssues();
    if (!scorePane.hidden) drawScore();
    drawSource();
  }

  const head = h('div', { class: 'editor-head' },
    h('a', { class: 'btn plain sq back', href: week ? `#/week?date=${week.date}` : '#/library', 'aria-label': week ? `回 ${dateLabel(week.date)}歌單` : '回總庫' }, icon('back')),
    h('div', { class: 'name' }, titleInput, whereText),
    h('div', { class: 'acts' },
      undoQuick, redoQuick, playButton,
      button('用 MuseScore 編輯', openMuseScore, { class: 'desk ms-only' }),
      h('a', { class: 'btn desk', href: exportHash() }, '匯出 PDF'),
      saveButton));
  replace(el,
    head,
    h('div', { class: 'estrip' },
      h('div', { class: 'key-box' },
        h('span', { class: 'pane-label' }, week ? '本週的調' : '調性'),
        h('div', { class: 'step', role: 'group', 'aria-label': week ? '本週的調，和弦一起轉' : '調性，和弦一起轉' },
          !fixed && h('button', { type: 'button', 'aria-label': '降半音', onclick: () => stepKey(-1) }, '−'), keyOut,
          !fixed && h('button', { type: 'button', 'aria-label': '升半音', onclick: () => stepKey(1) }, '＋'))),
      orderBox,
      h('p', { class: 'scope-note desk' }, fixed ? '調和歌序是這一週的安排，要有「排歌單」的權限才能改；音符、和弦、歌詞改的是總庫原版。' : week ? '調和歌序只改這一週；音符、和弦、歌詞改的是總庫原版。' : '這裡改的是總庫原版。'),
      viewSwitch,
      countButton),
    toolbar, columns, reviewBar, dock, placeHint);
  el.classList.add('editor');
  const resized = () => { closeInline(true); review = null; layout(); draw(); };
  narrow.addEventListener('change', resized);

  attachMenu(scoreArea, (x, y, target) => {
    const hit = target.closest?.('[data-m]');
    if (hit) {
      closeInline(true);
      if (hit.dataset.tag || placing) return choose({ m: Number(hit.dataset.m), n: null, tag: true });
      selected = hit.pick?.({ clientX: x, clientY: y }) ?? { m: Number(hit.dataset.m), n: hit.dataset.n === '' ? null : Number(hit.dataset.n) };
      draw();
    }
    scoreMenu(x, y, scoreScroll);
  });

  function keys(e) {
    const mod = e.ctrlKey || e.metaKey;
    const key = e.key.length === 1 ? e.key.toLowerCase() : e.key;
    if (document.querySelector('dialog[open], .menu')) {
      if (mod && key === 's') e.preventDefault(); // never the browser's own 另存新檔
      return;
    }
    if (mod && key === 's') { e.preventDefault(); if (!e.isComposing) save(); return; }
    if (e.target.closest?.('input, select, textarea')) return;
    if (mod && key === 'z') { e.preventDefault(); jump(e.shiftKey ? 1 : -1); return; }
    if (mod && key === 'y') { e.preventDefault(); jump(1); return; }
    if (e.altKey) return;
    if (key === 'ArrowUp' || key === 'ArrowDown') {
      if (!selected) return;
      e.preventDefault();
      move(key === 'ArrowUp' ? 1 : -1, e.shiftKey || mod);
      return;
    }
    if (mod) return;
    if (key === 'ArrowLeft' || key === 'ArrowRight') {
      e.preventDefault();
      const dir = key === 'ArrowRight' ? 1 : -1;
      selected = selected ? neighbour(score(), selected, dir) ?? selected : { m: 0, n: score().measures[0].notes.length ? 0 : null };
      draw();
      return;
    }
    const value = { 1: 'w', 2: 'h', 3: 'q', 4: 'e', 5: 's', 6: 't', w: 'w', h: 'h', q: 'q', s: 's', t: 't' }[key];
    if (value) setValue(value);
    else if (/^[a-g]$/.test(key)) setLetter(key.toUpperCase());
    else if (key === '0' || key === 'r') toggleRest();
    else if (key === '.') toggleDot();
    else if (key === 'Delete' || key === 'Backspace') remove();
    else if (key === 'Escape') { if (placing) setPlacing(false); else { selected = null; draw(); } }
    else return;
    e.preventDefault();
  }
  document.addEventListener('keydown', keys);

  // not while typing, in a menu or saving
  const calm = whenCalm(el, refresh, () => !!inline || saveButton.disabled || !!el.querySelector('input:focus') || !!msOpen);
  const off = store.onChange?.(names => { if (names.includes('songs') || week && names.includes('weeks')) calm.run(); });

  const resize = new ResizeObserver(() => {
    if (!inline && !scorePane.hidden && scoreScroll.clientWidth && Math.abs(scoreScroll.clientWidth - drawnWidth) > 4) { drawScore(); drawSource(); }
  });
  resize.observe(scoreScroll);
  layout();
  draw();
  document.fonts?.ready.then(() => {
    if (gone) return;
    phoneLines = null; // measured with another font; while typing, the next redraw chooses them again
    if (!inline) draw();
  });

  store.getOriginals(id).then(blobs => {
    if (gone || !blobs.length) return;
    originals = blobs;
    sourcePages = blobs.map((blob, i) => {
      const url = URL.createObjectURL(blob);
      urls.push(url);
      const img = h('img', { src: url, alt: `原始樂譜第 ${i + 1} 頁` });
      const outline = h('div', { class: 'src-outline', hidden: true });
      const page = h('div', { class: 'src-page' }, img, outline);
      img.addEventListener('click', e => pickFromImage(i, e, img));
      img.addEventListener('load', drawSource);
      return { page, img, outline };
    });
    replace(sourceScroll, sourcePages.map(p => p.page));
    closeInline(true);
    layout();
    draw();
  }).catch(e => { if (!gone) ctx.fail(e, '原圖沒有載入'); });

  return {
    dirty: () => dirty() || !!msOpen?.control.isLoaded?.(),
    async leave() {
      if (msOpen) {
        const closing = msOpen;
        closing.leaving = true;
        const ok = await closing.control.requestClose();
        if (!ok) {
          closing.leaving = false;
          return false;
        }
        await closing.done;
      }
      closeInline(true);
      commitTyped();
      if (!dirty()) return true;
      const choice = await dialog('還沒儲存', close => h('div', null, h('p', null, '離開前要儲存這次的修改嗎？'),
        actions(button('留在這裡', () => close()), button('不儲存', () => close('drop'), { class: 'danger-fill' }), button('儲存後離開', () => close('save'), { class: 'main' }))));
      if (choice !== 'save') return choice === 'drop';
      // what is edited or typed while a save runs is stored too: the screen is left only with nothing to lose
      for (;;) {
        if (el.contains(document.activeElement)) document.activeElement.blur(); // a field applies when left
        closeInline(true);
        if (!dirty()) return true;
        // after a conflict the newest version may have been loaded instead: nothing is left to lose then
        if (!await save()) return !dirty();
      }
    },
    destroy() {
      gone = true;
      msOpen?.abort.abort();
      calm.stop();
      off?.();
      stopPlayback();
      resize.disconnect();
      document.removeEventListener('keydown', keys);
      narrow.removeEventListener('change', resized);
      for (const u of urls) URL.revokeObjectURL(u);
    },
  };
}
