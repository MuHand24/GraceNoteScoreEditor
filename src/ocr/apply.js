// What readText found → the score, filling only what is empty. Pure.

/** The score measure printed where the reading's measure is (they differ after editing). */
function targets(score, boxes) {
  const byPlace = score.measures.some(m => m.src);
  return boxes.map((box, i) => {
    if (!byPlace) return score.measures.length === boxes.length ? i : -1;
    let best = -1, most = 0;
    score.measures.forEach((m, j) => {
      const s = m.src;
      if (!box || !s || s.page !== box.page) return;
      const w = Math.min(s.x1, box.x1) - Math.max(s.x0, box.x0), h = Math.min(s.y1, box.y1) - Math.max(s.y0, box.y0);
      const share = w > 0 && h > 0 ? w * h / ((box.x1 - box.x0) * (box.y1 - box.y0)) : 0;
      if (share > most && share > .5) { most = share; best = j; }
    });
    return best;
  });
}

/** A title read with less certainty than this leaves the name of the file. */
const TITLE_SURE = .6, DOUBTFUL = .85;

/** Fields copied onto the score whose doubtful reading is listed to be checked. */
const CHECKED = { lyricist: '作詞者', composer: '作曲者', translator: '譯詞者', copyright: '版權文字' };

/** title: the name to replace (the file name of a fresh import), else only an empty title is filled. */
export function applyText(score, text, { fileTitle } = {}) {
  const out = { ...score }, at = targets(score, text.boxes);
  const measures = score.measures.map(m => ({ ...m }));
  const warn = (m, note) => {
    if (measures[m] && !measures[m].warnings?.includes(note)) measures[m].warnings = [...measures[m].warnings ?? [], note];
  };
  for (const [name, value] of Object.entries(text.fields)) {
    if (name === 'title') {
      if ((out.title && out.title !== fileTitle) || (text.conf.title ?? 0) < TITLE_SURE) continue;
      out.title = value;
      if (text.conf.title < DOUBTFUL) warn(0, '歌名不太確定，請對照原圖');
    } else if (!out[name]) {
      out[name] = value;
      if (CHECKED[name] && text.conf[name] < DOUBTFUL) warn(0, `${CHECKED[name]}不太確定，請對照原圖`);
    }
  }
  const filled = new Set();
  for (const { m, n, verse, text: syllable } of text.lyrics) {
    const measure = measures[at[m]], note = measure?.notes[n];
    if (!note || !note.p || score.measures[at[m]].notes[n].lyrics[verse]) continue;
    const lyrics = [...note.lyrics];
    while (lyrics.length < verse) lyrics.push('');
    lyrics[verse] = syllable;
    measure.notes = measure.notes.map((x, i) => i === n ? { ...x, lyrics } : x);
    filled.add(at[m]);
  }
  for (const { m, text: note } of text.doubts) {
    // nothing to check where the words were there already
    if (filled.has(at[m]) || note.includes('沒有對到') && filled.size) warn(at[m], note);
  }
  // chords only into measures that have none; the doubtful ones are listed, least certain first
  const found = new Map(), unsure = [];
  for (const chord of text.chords ?? []) {
    const m = at[chord.m];
    if (!measures[m] || score.measures[m].chords?.length) continue;
    if (chord.text) {
      if (!found.has(m)) found.set(m, []);
      found.get(m).push({ at: chord.at, text: chord.text });
    }
    if (chord.doubt || !chord.text) unsure.push({ ...chord, m });
  }
  for (const [m, chords] of found) measures[m].chords = chords.sort((a, b) => a.at - b.at);
  for (const c of unsure.sort((a, b) => a.conf - b.conf).slice(0, 10)) {
    warn(c.m, c.text ? `和弦「${c.text}」不太確定` : `第 ${Math.floor(c.at) + 1} 拍的和弦讀不出來`);
  }
  for (const { m, tag } of text.sections) {
    const measure = measures[at[m]];
    if (measure && !measure.section) measure.section = tag;
  }
  out.measures = measures;
  return out;
}
