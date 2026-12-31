// 編輯: original image, editable score, song data and the proofreading list.
import { h, replace, icon, noteIcon } from './dom.js';
import { button, primary, segmented, field, select, openMenu, attachMenu, dialog, actions, orderEditor, empty, toast, whenCalm } from './widgets.js';
import {
  orderOf, printedOrder, keyStep, pitchMapper, stepPitch, nearestPitch, onsetOf, neighbour, noteText, diffLabels,
  reviewItems, dismissItem, adoptAI, transposeReview, dateLabel, inWeek, lastSong,
} from './logic.js';
import { downloadMusicXML } from './songs.js';
import { transposeScore, setNote, insertNote, deleteNote, insertMeasure, deleteMeasure, setMeasure, setChord, setLyric, newNote, keyAt } from '../core/score.js';
import { transposeChord, KEY_CHOICES } from '../core/pitch.js';
import { TAGS } from '../core/sections.js';
import { renderScore } from '../view/staff-view.js';
import { play } from '../view/playback.js';
import { readOriginals, firstUseNote } from '../ocr/reread.js';
import { applyText } from '../ocr/apply.js';

const LAST = 'gnse.lastSong';
const TIMES = ['2/4', '3/4', '4/4', '2/2', '3/8', '6/8', '9/8', '12/8'];
let viewMode = '對照';

const remember = (id, week) => { try { localStorage.setItem(LAST, JSON.stringify({ id, week })); } catch { /* private mode */ } };
const last = () => { try { return lastSong(localStorage.getItem(LAST)); } catch { return null; } };

async function chooser(el, ctx) {
  const load = async () => (await ctx.store.listSongs()).sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
  const draw = songs => replace(el, h('h1', null, '編輯'),
    songs.length
      ? [h('p', { class: 'muted' }, '挑一首歌開始校對。'), h('ul', { class: 'pick-list' }, songs.slice(0, 30).map(s =>
        h('li', null, h('a', { href: `#/edit/${encodeURIComponent(s.id)}` }, h('strong', null, s.title || '未命名'), h('b', { class: 'key' }, s.key)))))]
      : empty('還沒有樂譜。先匯入一份。', primary('匯入樂譜', 'plus', null, { href: '#/import' })));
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
    if (previous && (await store.listSongs()).some(s => s.id === previous.id)) {
      return ctx.go(`#/edit/${encodeURIComponent(previous.id)}${previous.week ? `?week=${encodeURIComponent(previous.week)}` : ''}`);
    }
    return chooser(el, ctx);
  }

  const weekDate = query.get('week');
  const [song, weeks] = await Promise.all([store.getSong(id), weekDate ? store.listWeeks() : null]);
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
    if (cached?.from !== s || cached.key !== key) cached = { from: s, key, score: inWeek(s, { key, tempo: item.tempo }) };
    return cached.score;
  };
  const mapper = () => pitchMapper(score(), view());

  const weekChanged = () => !!week && (now().key !== saved.key || JSON.stringify(now().order) !== JSON.stringify(saved.order));
  const dirty = () => now().score !== saved.score || weekChanged();

  function commit(patch) {
    const next = { ...now(), ...patch };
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
    selected = { m, n: selected.n === null || !count ? null : Math.min(selected.n, count - 1) };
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

  /** The pitch at or before the selection, in the key on screen. */
  function reference() {
    for (let at = selected; at; at = neighbour(view(), at, -1)) {
      const n = at.n === null ? null : view().measures[at.m].notes[at.n];
      if (n?.p) return n.p;
    }
    return null;
  }

  const setPitch = p => patchNote({ p: mapper().back(p, selected.m), slash: false });
  const setValue = d => need() && patchNote({ d, dots: 0 });
  const toggleDot = () => need() && patchNote({ dots: note().dots ? 0 : 1 });
  function toggleRest() {
    const n = need();
    if (!n) return;
    if (n.p || n.slash) patchNote({ p: null, tie: false, slash: false });
    else setPitch(nearestPitch('B', reference(), viewKey()));
  }
  function setAlter(alter) {
    const n = need();
    if (!n) return;
    if (!n.p) return toast('休止符沒有升降');
    setPitch({ ...viewNote().p, alter });
  }
  function toggleTie() {
    const n = need();
    if (n) patchNote({ tie: !n.tie });
  }
  function move(dir, octave) {
    if (!need()) return;
    const p = viewNote().p;
    if (!p) return setPitch(nearestPitch('B', reference(), viewKey()));
    setPitch(octave ? { ...p, oct: p.oct + dir } : stepPitch(p, dir, viewKey()));
  }
  const setLetter = step => need() && setPitch(nearestPitch(step, reference(), viewKey()));

  function remove() {
    if (!selected) return toast('先點一個音符或小節');
    if (selected.n === null) return removeMeasure(selected.m);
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

  function sectionMenu(m, x, y) {
    const current = score().measures[m].section;
    openMenu(x, y, `第 ${m + 1} 小節起的段落`, [
      ...TAGS.map(tag => ({ label: tag, swipe: tag, checked: tag === current, run: () => setSection(m, tag) })),
      current && '-',
      current && { label: '移除段落標記', run: () => setSection(m, null) },
    ], scoreScroll);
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

  function scoreMenu(x, y, from) {
    const reread = originals.length && { label: '重新讀取文字', run: rereadText };
    if (!selected) return reread ? openMenu(x, y, '整首歌', [reread], from) : toast('先點一個音符或小節');
    const { m, n } = selected;
    const hasNote = n !== null;
    openMenu(x, y, hasNote ? `第 ${m + 1} 小節・${noteText(view().measures[m].notes[n])}` : `第 ${m + 1} 小節`, [
      { label: '在這裡設定段落…', run: () => sectionMenu(m, x, y) },
      { label: '加和弦', run: () => openInline('chord') },
      { label: '加歌詞', run: () => openInline('lyric') },
      '-',
      { label: '加音符', run: addNote },
      hasNote && { label: '改成休止符／音符', run: toggleRest },
      hasNote && { label: '刪除音符', danger: true, run: remove },
      '-',
      { label: '在前面插入小節', run: () => addMeasure(m) },
      { label: '在後面插入小節', run: () => addMeasure(m + 1) },
      { label: '刪除小節', danger: true, run: () => removeMeasure(m) },
      reread && '-',
      reread,
    ], from);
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
  const setOrder = order => week ? commit({ order }) : edit({ ...score(), order });

  /* ---------- playback ---------- */

  function stopPlayback() {
    if (!player) return;
    player.stop();
    player = null;
    mark(null);
    playButton.textContent = '▶ 播放旋律';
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
    } catch (e) { ctx.fail(e, '無法播放'); }
  }

  /* ---------- the score ---------- */

  const scoreHost = h('div', { class: 'score-host' });
  const playMark = h('div', { class: 'play-mark', hidden: true });
  const scoreArea = h('div', { class: 'score-area' }, scoreHost, playMark);
  const scoreScroll = h('div', { class: 'score-scroll', tabindex: '0', role: 'application', 'aria-label': '樂譜。左右鍵選音符，上下鍵改音高' }, scoreArea);
  const where = h('p', { class: 'sr', role: 'status', 'aria-live': 'polite' });
  let boxes = null, drawnWidth = 0;

  function place(element, box) {
    Object.assign(element.style, { left: `${box.x}px`, top: `${box.y}px`, width: `${box.w}px`, height: `${box.h}px` });
  }
  /** Scroll a box of the content into sight, inside its own scroller only. */
  function intoView(scroller, box) {
    if (box.y < scroller.scrollTop || box.y + box.h > scroller.scrollTop + scroller.clientHeight) scroller.scrollTop = box.y - 24;
    if (box.x < scroller.scrollLeft || box.x + box.w > scroller.scrollLeft + scroller.clientWidth) scroller.scrollLeft = box.x - 24;
  }
  function mark(m) {
    const box = m === null ? null : boxes?.measureBoxes.find(b => b.m === m);
    playMark.hidden = !box;
    if (box) { place(playMark, box); intoView(scoreScroll, box); }
  }

  function drawScore() {
    const shown = view();
    const room = scoreScroll.clientWidth || 700;
    const width = Math.max(room, 340);
    drawnWidth = room;
    const marked = new Set(reviewItems(score()).map(i => i.m));
    const top = scoreScroll.scrollTop, left = scoreScroll.scrollLeft;
    boxes = renderScore(scoreHost, shown, {
      width, scale: width < 600 ? .62 : .8, selected, issues: marked,
      onPick: pick => { closeInline(true); selected = pick; draw(); scoreScroll.focus({ preventScroll: true }); },
    });
    scoreScroll.scrollTop = top;
    scoreScroll.scrollLeft = left;
    const box = selected && (selected.n === null ? boxes.measureBoxes.find(b => b.m === selected.m) : boxes.noteBoxes.find(b => b.m === selected.m && b.n === selected.n));
    if (box) intoView(scoreScroll, box);
    where.textContent = !selected ? '' : `第 ${selected.m + 1} 小節${selected.n === null ? '' : `，第 ${selected.n + 1} 個音：${noteText(shown.measures[selected.m].notes[selected.n])}`}`;
  }

  /* ---------- chord and lyric typing on the score ---------- */

  function closeInline(keep = false) {
    if (!inline) return;
    const was = inline;
    inline = null;
    was.box.remove();
    if (keep) was.apply();
  }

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
    if (viewMode === '只看原圖') setView('對照');
    drawScore();
    const { m, n } = selected;
    const measure = score().measures[m];
    const at = n === null ? 0 : onsetOf(measure, n);
    const value = type === 'chord'
      ? view().measures[m].chords.find(c => Math.abs(c.at - at) < 1e-4)?.text ?? ''
      : measure.notes[n].lyrics[verse] ?? '';
    const input = h('input', { type: 'text', value, maxlength: 40, autocomplete: 'off', spellcheck: 'false', 'aria-label': type === 'chord' ? `第 ${m + 1} 小節的和弦` : `第 ${verse + 1} 段歌詞` });
    const hint = h('span', null, type === 'chord' ? '和弦・Tab 下一個' : `第 ${verse + 1} 段・Tab 下一個・↑↓ 換段`);
    const box = h('div', { class: 'inline-input' }, input, hint);
    const measureBox = boxes.measureBoxes.find(b => b.m === m);
    const noteBox = n === null ? null : boxes.noteBoxes.find(b => b.m === m && b.n === n);
    const x = Math.max(0, Math.min(noteBox?.x ?? measureBox.x, scoreArea.clientWidth - 190));
    const y = type === 'chord' ? Math.max(0, measureBox.y - 8) : measureBox.y + measureBox.h - 30;
    box.style.left = `${x}px`;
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
    input.addEventListener('blur', () => { if (inline === current) { closeInline(true); draw(); } });
    scoreArea.append(box);
    input.focus({ preventScroll: true });
    input.select();
    intoView(scoreScroll, { x, y, w: 180, h: 60 });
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
    closeInline(true);
    selected = { m, n: null };
    draw();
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

  async function save() {
    closeInline(true);
    if (!dirty()) { toast('沒有要儲存的變更'); return true; }
    if (saveButton.disabled) return false;
    saveButton.disabled = true;
    saveLabel.textContent = '儲存中…';
    const state = now();
    try {
      if (state.score !== saved.score) {
        const meta = await store.saveSong(state.score, { rev });
        rev = meta.rev;
        saved = { ...saved, score: state.score };
      }
      if (week && (state.key !== saved.key || JSON.stringify(state.order) !== JSON.stringify(saved.order))) {
        const items = week.items.map((x, i) => i === weekIndex ? { ...x, title: state.score.title, key: state.key, order: state.order } : x);
        const stored = await store.saveWeek({ date: week.date, items, rev: week.rev });
        week = { date: week.date, items, rev: stored.rev };
        saved = { ...saved, key: state.key, order: state.order };
      }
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

  async function conflict(e) {
    const choice = await dialog('沒有存到：別人剛剛改過', close => h('div', null,
      h('p', null, `${e.message || '這首歌在別的地方被修改了'}。你的修改還在畫面上。可以先下載自己的版本，再載入最新版。`),
      actions(button('下載我的版本', () => downloadMusicXML(view())), button('繼續編輯', () => close()), button('載入最新版（放棄我的修改）', () => close('reload'), { class: 'danger-fill' }))));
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
    const index = other ? other.items.findIndex(i => i.songId === id) : -1;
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

  const tool = (label, picture, run, props = {}) => h('button', { type: 'button', ...props, class: 'tool', onclick: run, onpointerdown: e => e.preventDefault() },
    h('span', { class: 'tool-icon' }, picture), label);
  const sep = () => h('span', { class: 'tool-sep', 'aria-hidden': 'true' });
  const word = text => h('strong', null, text);
  const below = e => e.currentTarget.getBoundingClientRect();
  const undoButton = tool('復原', icon('undo'), () => jump(-1), { title: '復原 Ctrl+Z' });
  const redoButton = tool('重做', icon('redo'), () => jump(1), { title: '重做 Ctrl+Y' });
  const playButton = button('▶ 播放旋律', togglePlay, { class: 'play' });
  const toolbar = h('div', { class: 'toolbar', role: 'toolbar', 'aria-label': '樂譜編輯工具' },
    undoButton, redoButton, sep(),
    [['w', '全音符', '1'], ['h', '二分', '2'], ['q', '四分', '3'], ['e', '八分', '4'], ['s', '十六分', '5']].map(([d, label, key]) => tool(label, noteIcon(d), () => setValue(d), { title: `${label}（${key}）`, 'data-d': d })),
    tool('附點', noteIcon('q', true), toggleDot, { title: '附點（.）', 'data-dot': '' }),
    tool('休止符', icon('rest', 26), toggleRest, { title: '休止符（0）' }),
    sep(),
    tool('升', icon('sharp', 24), () => setAlter(1)), tool('降', icon('flat', 24), () => setAlter(-1)), tool('還原', icon('natural', 24), () => setAlter(0)),
    tool('連結線', icon('tie'), toggleTie),
    sep(),
    tool('和弦', word('C7'), () => openInline('chord')), tool('歌詞', word('詞'), () => openInline('lyric')),
    tool('段落', word('V'), e => { if (!selected) return toast('先點一個小節'); const r = below(e); sectionMenu(selected.m, r.left, r.bottom); }, { 'aria-haspopup': 'menu' }),
    sep(),
    tool('加音符', icon('addNote'), addNote), tool('加小節', icon('addMeasure'), () => addMeasure()),
    tool('刪除', icon('trash'), remove, { title: '刪除（Delete）' }),
    tool('更多', word('⋯'), e => scoreMenu(below(e).right - 220, below(e).bottom, e.currentTarget), { 'aria-haspopup': 'menu' }),
    playButton);

  const orderBox = h('div', { class: 'order-box' });
  const saveButton = primary('儲存', 'check', save);
  const saveLabel = saveButton.querySelector('.primary-label');
  const titleInput = h('input', { class: 'title-input', 'aria-label': '歌名', maxlength: 200, placeholder: '歌名', onchange: e => edit({ ...score(), title: e.target.value.trim() }) });
  const bpm = h('input', { type: 'number', min: 20, max: 400, inputmode: 'numeric', onchange: e => {
    const v = Math.round(Number(e.target.value));
    edit({ ...score(), tempo: v >= 20 && v <= 400 ? v : null });
    drawData();
  } });
  const timeSelect = select(TIMES.includes(song.score.time) ? TIMES : [song.score.time, ...TIMES], song.score.time, { onchange: e => edit({ ...score(), time: e.target.value }) });
  const textInput = (name, maxlength = 200) => h('input', { type: 'text', maxlength, onchange: e => edit({ ...score(), [name]: e.target.value.trim() }) });
  const texts = Object.fromEntries(['titleEn', 'subtitle', 'lyricist', 'composer', 'translator'].map(name => [name, textInput(name)]));
  texts.copyright = textInput('copyright', 500);
  const keyOut = h('output', { 'aria-live': 'polite' });
  const originalKey = select(KEY_CHOICES, '', { 'aria-label': '原調（只改標示，不改音符）', onchange: e => edit({ ...score(), originalKey: e.target.value }) });
  const issues = h('div', { class: 'issues' });
  const columns = h('div', { class: 'editor-columns' });

  function drawSave() {
    saveLabel.textContent = dirty() ? '儲存' : '已儲存';
  }

  function drawOrder() {
    const focused = orderBox.contains(document.activeElement) ? [...orderBox.querySelectorAll('button')].indexOf(document.activeElement) : -1;
    const order = week ? now().order : orderOf(score());
    const printed = printedOrder(score());
    replace(orderBox, h('div', { class: 'pane-label' }, week ? '本週歌序' : '歌序', h('span', null, '點字母移除，+ 加一段')),
      orderEditor(order, setOrder),
      !week && score().order && printed.length && JSON.stringify(order) !== JSON.stringify(printed)
        ? h('button', { type: 'button', class: 'link small', onclick: () => { const { order: _, ...rest } = score(); edit(rest); } }, '照譜面順序') : null);
    if (focused >= 0) { const all = orderBox.querySelectorAll('button'); all[Math.min(focused, all.length - 1)]?.focus(); }
  }

  function drawData() {
    const s = score();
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
  }

  function drawIssues() {
    const items = reviewItems(score());
    const map = mapper();
    const shown = (list, m) => list.map(n => n.p ? { ...n, p: map.to(n.p, m) } : n);
    const choice = (top, bottom, run) => h('button', { type: 'button', class: 'choice', onclick: run }, h('strong', null, top), h('span', null, bottom));
    replace(issues,
      h('h2', null, items.length ? `${items.length} 處要確認` : '校對完成'),
      items.length ? items.map(it => {
        const head = h('button', { type: 'button', class: 'link measure-link', onclick: () => goTo(it.m) }, `第 ${it.m + 1} 小節`);
        let choices;
        if (it.kind === 'diff' && it.ai) {
          const d = diffLabels(shown(it.program, it.m), shown(it.ai, it.m));
          choices = h('div', { class: 'choices' },
            choice(d.program, '採用程式', () => edit(dismissItem(score(), it))),
            choice(d.ai, '採用 AI', () => { selected = { m: it.m, n: null }; edit(adoptAI(score(), it)); }));
        } else choices = h('div', { class: 'choices single' }, button('看過了，沒問題', () => edit(dismissItem(score(), it))));
        return h('div', { class: 'issue' }, head, h('div', { class: 'small' }, it.why), choices);
      }) : h('p', { class: 'muted small' }, '存檔前可以播放一次，用聽的核對。'));
  }

  const scorePane = h('section', { class: 'score-pane', 'aria-label': '可編輯樂譜' }, h('div', { class: 'pane-label' }, '可編輯樂譜'), h('div', { class: 'paper' }, scoreScroll), where);
  const makeSwitch = () => segmented('顯示方式', ['對照', '只看樂譜', '只看原圖'], viewMode, v => { viewMode = v; layout(); draw(); });
  let viewSwitch = makeSwitch();

  function layout() {
    const hasSource = sourcePages.length > 0;
    const mode = hasSource ? viewMode : '只看樂譜';
    sourceSection.hidden = mode === '只看樂譜';
    scorePane.hidden = mode === '只看原圖';
    viewSwitch.hidden = !hasSource;
    columns.dataset.view = mode;
  }
  function setView(v) {
    viewMode = v;
    const next = makeSwitch();
    viewSwitch.replaceWith(viewSwitch = next);
    layout();
    draw();
  }

  const data = h('aside', { class: 'data-pane', 'aria-label': '歌曲資料與校對' },
    h('div', { class: 'pane-label' }, week ? '本週的調，和弦一起轉' : '調性，和弦一起轉'),
    h('div', { class: 'step' },
      h('button', { type: 'button', 'aria-label': '降半音', onclick: () => stepKey(-1) }, '−'), keyOut,
      h('button', { type: 'button', 'aria-label': '升半音', onclick: () => stepKey(1) }, '＋')),
    h('dl', null, h('div', null, h('dt', null, '原調'), h('dd', null, originalKey))),
    h('div', { class: 'data-fields' }, field('拍號', timeSelect), field('拍速', bpm), field('英文歌名', texts.titleEn, { class: 'wide' }), field('副標題（經文等）', texts.subtitle, { class: 'wide' }),
      field('作詞', texts.lyricist), field('作曲', texts.composer), field('英文翻譯', texts.translator, { class: 'wide' }),
      h('div', { class: 'wide' }, field('版權（英文）', texts.copyright), h('p', { class: 'muted small' }, '會印在每頁最下面'))),
    issues);
  columns.append(sourceSection, scorePane, data);

  function draw() {
    if (gone) return;
    clampSelection();
    undoButton.disabled = pos === 0;
    redoButton.disabled = pos === history.length - 1;
    const n = note();
    for (const b of toolbar.querySelectorAll('[data-d]')) b.setAttribute('aria-pressed', String(!!n && n.d === b.dataset.d));
    toolbar.querySelector('[data-dot]').setAttribute('aria-pressed', String(!!n?.dots));
    drawSave();
    drawOrder();
    drawData();
    drawIssues();
    if (!scorePane.hidden) drawScore();
    drawSource();
  }

  replace(el,
    h('div', { class: 'editor-head' },
      // phones have no menu here
      h('a', { class: 'btn plain sq phone', href: week ? `#/week?date=${week.date}` : '#/library', 'aria-label': week ? `回 ${dateLabel(week.date)}歌單` : '回總庫' }, icon('back')),
      orderBox,
      h('div', { class: 'acts' },
        button([icon('down'), 'MusicXML'], () => { closeInline(true); downloadMusicXML(view()); }),
        h('a', { class: 'btn', href: `#/export?song=${encodeURIComponent(id)}${week ? `&week=${week.date}` : ''}` }, icon('pdf'), '匯出 PDF'),
        saveButton)),
    h('div', { class: 'editor-body' },
      h('div', { class: 'head' }, titleInput, viewSwitch),
      h('p', { class: 'scope-note' }, week
        ? `${dateLabel(week.date)}歌單：調和歌序只改這一週；音符、和弦、歌詞改的是總庫原版。`
        : '這裡改的是總庫原版。'),
      toolbar, columns));
  el.classList.add('editor');

  attachMenu(scoreArea, (x, y, target) => {
    const hit = target.closest?.('[data-m]');
    if (hit) {
      closeInline(true);
      selected = { m: Number(hit.dataset.m), n: hit.dataset.n === '' ? null : Number(hit.dataset.n) };
      draw();
    }
    scoreMenu(x, y, scoreScroll);
  });

  function keys(e) {
    if (document.querySelector('dialog[open], .menu')) return;
    const mod = e.ctrlKey || e.metaKey;
    const key = e.key.length === 1 ? e.key.toLowerCase() : e.key;
    if (mod && key === 's') { e.preventDefault(); e.target.blur?.(); save(); return; }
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
    else if (key === 'Escape') { selected = null; draw(); }
    else return;
    e.preventDefault();
  }
  document.addEventListener('keydown', keys);

  // not while typing, in a menu or saving
  const calm = whenCalm(el, refresh, () => !!inline || saveButton.disabled || !!el.querySelector('input:focus'));
  const off = store.onChange?.(names => { if (names.includes('songs') || week && names.includes('weeks')) calm.run(); });

  const resize = new ResizeObserver(() => {
    if (!inline && !scorePane.hidden && scoreScroll.clientWidth && Math.abs(scoreScroll.clientWidth - drawnWidth) > 4) { drawScore(); drawSource(); }
  });
  resize.observe(scoreScroll);
  layout();
  draw();
  document.fonts?.ready.then(() => { if (!gone && !inline) draw(); });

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
    dirty,
    async leave() {
      closeInline(true);
      if (!dirty()) return true;
      const choice = await dialog('還沒儲存', close => h('div', null, h('p', null, '離開前要儲存這次的修改嗎？'),
        actions(button('留在這裡', () => close()), button('不儲存', () => close('drop'), { class: 'danger-fill' }), button('儲存後離開', () => close('save'), { class: 'main' }))));
      if (choice === 'save') return save();
      return choice === 'drop';
    },
    destroy() {
      gone = true;
      calm.stop();
      off?.();
      stopPlayback();
      resize.disconnect();
      document.removeEventListener('keydown', keys);
      for (const u of urls) URL.revokeObjectURL(u);
    },
  };
}
