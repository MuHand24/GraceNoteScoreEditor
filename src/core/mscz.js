// Score <-> MuseScore 4.6+ (.mscx / .mscz), plus merging an edited score back into the original.
import { KEYS, keyOfFifths, midi } from './pitch.js';
import { newId, newMeasure, newNote, noteBeats, measureBeats, fillRests, tupletSpans, DURATIONS } from './score.js';
import { fromPrinted } from './sections.js';
import { escapeXml, parseXml, child, all, textAt } from './xml.js';
import { splitChord } from './chords.js';
import { zip } from './zip.js';
import { zipEntries, decodeText } from '../import/unzip.js';
import { tidyCurves } from './curves.js';
import { heldPitches, pitchesOf, withPitches } from './stack.js';

const BAD_FILE = '這個 MuseScore 檔案不完整或已損壞，請重新匯出後再試';
const MAX_TIME = 64;
const MAX_WHOLE = 64;
const MAX_BEATS = MAX_WHOLE * 4;
const bad = msg => { throw new Error(BAD_FILE, { cause: new Error(msg) }); };
const CONTAINER_XML = '<?xml version="1.0" encoding="UTF-8"?>\n<container><rootfiles><rootfile full-path="score.mscx"/></rootfiles></container>\n';

const FONT_TARGETS = ['lyricsOdd', 'lyricsEven', 'title', 'subTitle', 'composer', 'lyricist', 'rehearsalMark', 'staffText', 'default'];
const TYPES = { w: 'whole', h: 'half', q: 'quarter', e: 'eighth', s: '16th', t: '32nd' };
const NAMES = Object.fromEntries(Object.entries(TYPES).map(([d, name]) => [name, d]));
const EXTRA_DUR = { breve: [2, 1], long: [4, 1], '64th': [1, 64], '128th': [1, 128], '256th': [1, 256], '512th': [1, 512], '1024th': [1, 1024] };
const DUR_FRAC = { w: [1, 1], h: [1, 2], q: [1, 4], e: [1, 8], s: [1, 16], t: [1, 32] };
const DOT_FRAC = [[1, 1], [3, 2], [7, 4]];

const FIFTHS = 'FCGDAEB';
const SEMI = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
const CHROMATIC = [['C', 0], ['C', 1], ['D', 0], ['E', -1], ['E', 0], ['F', 0], ['F', 1], ['G', 0], ['A', -1], ['A', 0], ['B', -1], ['B', 0]];
const VALUES = Object.keys(DURATIONS).flatMap(d => [0, 1, 2].flatMap(dots => [null, 3].map(tuplet => ({ d, dots, tuplet }))));

const SYMS = {
  segno: 'Segno', varsegno: 'Segno', coda: 'Coda', codab: 'Coda', varcoda: 'Coda',
  accidentalFlat: '♭', accidentalSharp: '♯', accidentalNatural: '♮',
};

// Exact fractions of a whole note: [numerator, denominator], reduced with denominator > 0.
const gcd = (a, b) => { a = Math.abs(a); b = Math.abs(b); while (b) [a, b] = [b, a % b]; return a || 1; };
function frac(n, d = 1) {
  if (!Number.isFinite(n) || !Number.isFinite(d) || d === 0) bad('invalid fraction');
  if (d < 0) { n = -n; d = -d; }
  if (!Number.isSafeInteger(n) || !Number.isSafeInteger(d)) bad('fraction overflow');
  const g = gcd(n, d);
  return [n / g, d / g];
}
const fAdd = ([a, b], [c, d]) => frac(a * d + c * b, b * d);
const fSub = ([a, b], [c, d]) => frac(a * d - c * b, b * d);
const fMul = ([a, b], [c, d]) => frac(a * c, b * d);
const fCmp = ([a, b], [c, d]) => a * d - c * b;
const fStr = ([n, d]) => `${n}/${d}`;
const fBeats = ([n, d]) => Math.round(n * 4 / d * 1e6) / 1e6;
const beatsToFrac = beats => frac(Math.round(beats * 96), 384);

function parseFrac(s, { allowNeg = false } = {}) {
  const m = /^\s*(-?\d+)\s*\/\s*(\d+)\s*$/.exec(String(s ?? ''));
  if (!m) bad('invalid fraction');
  const n = Number(m[1]), d = Number(m[2]);
  if (!Number.isSafeInteger(n) || !Number.isSafeInteger(d) || d <= 0 || (!allowNeg && n < 0)) bad('fraction out of bounds');
  if (Math.abs(n) / d > MAX_WHOLE) bad('fraction exceeds maximum length');
  return frac(n, d);
}

function readDots(el) {
  const raw = textAt(el, 'dots');
  if (raw === undefined || raw.trim() === '') return 0;
  const v = Number(raw);
  if (!Number.isInteger(v) || v < 0 || v > 4) bad('dots out of bounds');
  return Math.min(2, v);
}

function noteFrac(n) {
  let f = fMul(DUR_FRAC[n.d], DOT_FRAC[n.dots || 0]);
  if (n.tuplet === 3) f = fMul(f, [2, 3]);
  return f;
}

const tpcOf = (step, alter = 0) => 13 + FIFTHS.indexOf(step) + 7 * alter;

function fromTpc(tpc) {
  if (!Number.isInteger(tpc) || tpc < -1 || tpc > 33) return null;
  const off = tpc - 13;
  return { step: FIFTHS[((off % 7) + 7) % 7], alter: Math.floor(off / 7) };
}

function tpcName(tpc) {
  const p = fromTpc(tpc);
  if (!p) return '';
  return p.step + (p.alter > 0 ? '#'.repeat(p.alter) : 'b'.repeat(-p.alter));
}

function pitchFromMidiTpc(pitch, tpc) {
  const sp = fromTpc(tpc);
  if (sp) {
    const oct = Math.round((pitch - SEMI[sp.step] - sp.alter) / 12) - 1;
    return { step: sp.step, alter: sp.alter, oct };
  }
  const [step, alter] = CHROMATIC[((pitch % 12) + 12) % 12];
  return { step, alter, oct: Math.floor(pitch / 12) - 1 };
}

function plainText(el) {
  if (!el) return '';
  let out = '';
  for (const node of el.nodes ?? []) {
    if (typeof node === 'string') out += node;
    else if (node.name === 'sym') out += SYMS[node.text.trim()] ?? '';
    else out += plainText(node);
  }
  return out;
}

/** `dn`: how many places further up its chord the other note is, counted from the lowest. */
function locationXml(dm, df, dn = 0) {
  const parts = (dm ? `<measures>${dm}</measures>` : '') + (df[0] ? `<fractions>${fStr(df)}</fractions>` : '') + (dn ? `<notes>${dn}</notes>` : '');
  return `<location>${parts}</location>`;
}

function harmonyXml(text) {
  const c = splitChord(text);
  if (!c || !c.step) return `<Harmony><harmonyInfo><name>${escapeXml(text)}</name></harmonyInfo></Harmony>`;
  const root = tpcOf(c.step, c.alter);
  const bass = c.bass ? `<bass>${tpcOf(c.bass, c.bassAlter)}</bass>` : '';
  const name = c.suffix ? `<name>${escapeXml(c.suffix)}</name>` : '';
  return '<Harmony>' + (c.paren ? '<leftParen/>' : '')
    + `<harmonyInfo>${name}<root>${root}</root>${bass}</harmonyInfo>`
    + (c.paren ? '<rightParen/>' : '') + '</Harmony>';
}

function readHarmony(el) {
  const info = child(el, 'harmonyInfo') ?? el;
  const rootText = textAt(info, 'root');
  const bassText = textAt(info, 'bass') ?? textAt(info, 'base');
  const name = plainText(child(info, 'name')).trim();
  const root = rootText !== undefined && rootText !== '' ? tpcName(Number(rootText)) : '';
  const bass = bassText !== undefined && bassText !== '' ? tpcName(Number(bassText)) : '';
  let text = root ? root + name + (bass ? '/' + bass : '') : name || (bass ? '/' + bass : '');
  if (!text) return '';
  const left = !!(child(el, 'leftParen') || child(info, 'leftParen'));
  const right = !!(child(el, 'rightParen') || child(info, 'rightParen'));
  if (left && right) text = `(${text})`;
  else if (left) text = `(${text}`;
  else if (right) text = `${text})`;
  return text;
}

function markXml(mark) {
  const t = mark.trim();
  if (/^fine$/i.test(t)) return { measure: '<Marker><style>repeat_left</style><text>Fine</text><label>fine</label><markerType>fine</markerType></Marker>' };
  if (/^(segno|𝄋)$/i.test(t)) return { measure: '<Marker><style>repeat_left</style><text><sym>segno</sym></text><label>segno</label><markerType>segno</markerType></Marker>' };
  if (/^(coda|𝄌)$/i.test(t)) return { measure: '<Marker><style>repeat_left</style><text><sym>coda</sym></text><label>codab</label><markerType>codab</markerType></Marker>' };
  if (/^to\s+coda$/i.test(t)) return { measure: '<Marker><style>repeat_right</style><text>To Coda</text><label>coda</label><markerType>toCodab</markerType></Marker>' };
  if (/^(D\.?\s?[CS]\.?|Da\s+Capo|Dal\s+Segno)\b/i.test(t)) {
    const jumpTo = /^(D\.?\s?S\.?|Dal\s+Segno)/i.test(t) ? 'segno' : 'start';
    const playUntil = /fine/i.test(t) ? 'fine' : /coda/i.test(t) ? 'coda' : 'end';
    const continueAt = /coda/i.test(t) ? 'codab' : '';
    return { measure: `<Jump><style>repeat_right</style><text>${escapeXml(t)}</text><jumpTo>${jumpTo}</jumpTo><playUntil>${playUntil}</playUntil><continueAt>${continueAt}</continueAt></Jump>` };
  }
  return { voice: `<StaffText><text>${escapeXml(mark)}</text></StaffText>` };
}

function voltaSpans(measures) {
  const spans = [];
  for (let i = 0; i < measures.length; i++) {
    const n = measures[i].ending;
    if (!n) continue;
    let to = i;
    while (measures[to + 1]?.ending === n && measures[to].end !== 'repeat') to++;
    spans.push({ n, from: i, to, closed: measures[to].end === 'repeat' });
    i = to;
  }
  return spans;
}

function baseNoteOf(written, fallback) {
  const third = written / 3;
  for (const [d, v] of Object.entries(DURATIONS)) if (Math.abs(v - third) < 1e-6) return TYPES[d];
  return TYPES[fallback];
}

export function toMscx(score) {
  const ms = score.measures;

  // Pre-compute exact positions of every note so Tie and Slur spanners have exact <location> distances.
  const flat = [];
  const noteKey = (mi, ni) => `${mi}:${ni}`;
  const flatAt = new Map();
  const measureLens = ms.map((m, mi) => {
    let pos = [0, 1];
    m.notes.forEach((note, ni) => {
      flatAt.set(noteKey(mi, ni), flat.length);
      flat.push({ mi, ni, pos, note });
      pos = fAdd(pos, noteFrac(note));
    });
    return pos;
  });

  const tieNext = new Map(), tiePrev = new Map();
  const slurNext = new Map(), slurPrev = new Map();
  const openSlurs = [];
  for (let i = 0; i < flat.length; i++) {
    const cur = flat[i], nxt = flat[i + 1];
    if (cur.note.tie && cur.note.p && nxt?.note.p) {
      const dm = nxt.mi - cur.mi, df = fSub(nxt.pos, cur.pos);
      const place = (note, v) => pitchesOf(note).reverse().findIndex(p => midi(p) === v);
      const from = new Map(), to = new Map(); // midi -> spanner
      for (const v of heldPitches(cur.note, nxt.note)) {
        const dn = place(nxt.note, v) - place(cur.note, v);
        from.set(v, `<Spanner type="Tie"><Tie></Tie><next>${locationXml(dm, df, dn)}</next></Spanner>`);
        to.set(v, `<Spanner type="Tie"><prev>${locationXml(-dm, [-df[0], df[1]], -dn)}</prev></Spanner>`);
      }
      tieNext.set(i, from);
      tiePrev.set(i + 1, to);
    }
    const isChord = Boolean(cur.note.p || cur.note.slash);
    if (isChord && cur.note.slurEnd && openSlurs.length) {
      const start = openSlurs.pop();
      const s = flat[start];
      const dm = cur.mi - s.mi, df = fSub(cur.pos, s.pos);
      (slurNext.get(start) ?? slurNext.set(start, []).get(start))
        .push(`<Spanner type="Slur"><Slur></Slur><next>${locationXml(dm, df)}</next></Spanner>`);
      (slurPrev.get(i) ?? slurPrev.set(i, []).get(i))
        .push(`<Spanner type="Slur"><prev>${locationXml(-dm, [-df[0], df[1]])}</prev></Spanner>`);
    }
    if (isChord && cur.note.slurStart) openSlurs.push(i);
  }

  // Volta spanners: start at voice start of `from`, end at voice start of `to + 1` or end of last measure.
  const voltaStart = new Map(), voltaEndStart = new Map(), voltaEndLast = [];
  let timeForLens = score.time;
  const effectiveLens = ms.map((m, i) => {
    if (m.time) timeForLens = m.time;
    const [num, den] = timeForLens.split('/').map(Number);
    return m.notes.length ? measureLens[i] : frac(num, den);
  });
  for (const s of voltaSpans(ms)) {
    const hook = s.closed ? 1 : 0;
    const body = `<Volta><endHookType>${hook}</endHookType><beginText>${s.n}.</beginText><endings>${s.n}</endings></Volta>`;
    if (s.to + 1 < ms.length) {
      const dm = s.to + 1 - s.from;
      (voltaStart.get(s.from) ?? voltaStart.set(s.from, []).get(s.from))
        .push(`<Spanner type="Volta">${body}<next>${locationXml(dm, [0, 1])}</next></Spanner>`);
      (voltaEndStart.get(s.to + 1) ?? voltaEndStart.set(s.to + 1, []).get(s.to + 1))
        .push(`<Spanner type="Volta"><prev>${locationXml(-dm, [0, 1])}</prev></Spanner>`);
    } else {
      const dm = s.to - s.from, df = effectiveLens[s.to];
      (voltaStart.get(s.from) ?? voltaStart.set(s.from, []).get(s.from))
        .push(`<Spanner type="Volta">${body}<next>${locationXml(dm, df)}</next></Spanner>`);
      voltaEndLast.push(`<Spanner type="Volta"><prev>${locationXml(-dm, [-df[0], df[1]])}</prev></Spanner>`);
    }
  }

  const out = [];
  let key = score.key, time = score.time;
  ms.forEach((m, i) => {
    const changedKey = m.key && (i === 0 || m.key !== key);
    const changedTime = m.time && (i === 0 || m.time !== time);
    key = m.key ?? key; time = m.time ?? time;
    const [num, den] = time.split('/').map(Number);
    const timeFrac = frac(num, den), actualFrac = measureLens[i];
    const diffLen = m.notes.length > 0 && fCmp(actualFrac, timeFrac) !== 0;
    const pickup = i === 0 && ms.length > 1 && m.notes.length > 0 && measureBeats(m) < num * 4 / den - 1e-4;

    let mHead = '';
    if (pickup) mHead += '<irregular>1</irregular>';
    if (m.start === 'repeat') mHead += '<startRepeat/>';
    if (m.end === 'repeat') mHead += '<endRepeat>2</endRepeat>';
    if (ms[i + 1]?.newSystem) mHead += '<LayoutBreak><subtype>line</subtype></LayoutBreak>';

    const voiceMarks = [];
    for (const mark of m.marks ?? []) {
      const built = markXml(mark);
      if (built.measure) mHead += built.measure;
      else voiceMarks.push(built.voice);
    }

    let voice = '';
    if (i === 0 || changedKey) voice += `<KeySig><concertKey>${KEYS[key]}</concertKey></KeySig>`;
    if (i === 0 || changedTime) voice += `<TimeSig><sigN>${num}</sigN><sigD>${den}</sigD></TimeSig>`;
    for (const v of voltaEndStart.get(i) ?? []) voice += v;
    for (const v of voltaStart.get(i) ?? []) voice += v;
    if (i === 0 && score.tempo) {
      const bpm = Number(score.tempo), qps = Math.round(bpm / 60 * 1e6) / 1e6;
      voice += `<Tempo><tempo>${qps}</tempo><followText>1</followText><text><sym>metNoteQuarterUp</sym> = ${bpm}</text></Tempo>`;
    }
    if (m.section) voice += `<RehearsalMark><text>${escapeXml(m.section)}</text></RehearsalMark>`;
    for (const vm of voiceMarks) voice += vm;

    const starts = new Map(), ends = new Set();
    for (const sp of tupletSpans(m.notes)) {
      starts.set(sp.first, baseNoteOf(sp.written, m.notes[sp.first].d));
      ends.add(sp.last);
    }

    const chords = [...m.chords].sort((a, b) => a.at - b.at).map(c => ({ at: beatsToFrac(c.at), text: c.text }));
    let cursor = [0, 1], ci = 0;

    const emitChordsBefore = limit => {
      let writePos = cursor;
      for (; ci < chords.length && (limit === null || fCmp(chords[ci].at, limit) < 0); ci++) {
        const delta = fSub(chords[ci].at, writePos);
        if (delta[0]) voice += locationXml(0, delta);
        voice += harmonyXml(chords[ci].text);
        writePos = chords[ci].at;
      }
      const back = fSub(cursor, writePos);
      if (back[0]) voice += locationXml(0, back);
    };

    m.notes.forEach((n, ni) => {
      const len = noteFrac(n), nextCursor = fAdd(cursor, len);
      emitChordsBefore(nextCursor);
      if (starts.has(ni)) {
        voice += `<Tuplet><normalNotes>2</normalNotes><actualNotes>3</actualNotes><baseNote>${starts.get(ni)}</baseNote><Number><style>tuplet</style><text>3</text></Number></Tuplet>`;
      }
      const dots = n.dots ? `<dots>${n.dots}</dots>` : '';
      const dur = `<durationType>${TYPES[n.d]}</durationType>`;
      const fi = flatAt.get(noteKey(i, ni));
      const slurs = (slurNext.get(fi) ?? []).join('') + (slurPrev.get(fi) ?? []).join('');
      const lyrics = (n.lyrics ?? []).map((t, v) => t ? `<Lyrics>${v ? `<no>${v}</no>` : ''}<text>${escapeXml(t)}</text></Lyrics>` : '').join('');

      if (n.p) {
        const heads = pitchesOf(n).reverse().map(p => {
          const ties = (tieNext.get(fi)?.get(midi(p)) ?? '') + (tiePrev.get(fi)?.get(midi(p)) ?? '');
          return `<Note>${ties}<pitch>${midi(p)}</pitch><tpc>${tpcOf(p.step, p.alter || 0)}</tpc></Note>`;
        });
        voice += `<Chord>${dots}${dur}${lyrics}${slurs}${heads.join('')}</Chord>`;
      } else if (n.slash) {
        voice += `<Chord>${dots}${dur}<noStem>1</noStem>${lyrics}${slurs}<Note><pitch>71</pitch><tpc>19</tpc><fixed>1</fixed><fixedLine>4</fixedLine><head>slash</head></Note></Chord>`;
      } else {
        voice += `<Rest>${dots}${dur}</Rest>`;
      }
      if (ends.has(ni)) voice += '<endTuplet/>';
      cursor = nextCursor;
    });
    emitChordsBefore(null);

    if (i === ms.length - 1) for (const v of voltaEndLast) voice += v;
    if (m.end === 'double') voice += '<BarLine><subtype>double</subtype></BarLine>';
    else if (m.end === 'final') voice += '<BarLine><subtype>end</subtype></BarLine>';

    out.push(`<Measure${diffLen ? ` len="${fStr(actualFrac)}"` : ''}>${mHead}<voice>${voice}</voice></Measure>`);
  });

  const style = FONT_TARGETS.map(x => `<${x}FontFace>Noto Sans TC</${x}FontFace>`).join('')
    + '<hideInstrumentNameIfOneInstrument>1</hideInstrumentNameIfOneInstrument><spatium>1.75</spatium>';

  const meta = [
    ['workTitle', score.title], ['subtitle', score.subtitle], ['composer', score.composer],
    ['lyricist', score.lyricist], ['translator', score.translator], ['copyright', score.copyright],
  ].map(([name, val]) => `<metaTag name="${name}">${escapeXml(val ?? '')}</metaTag>`).join('');

  const vboxItems = [
    ['title', score.title], ['subtitle', score.subtitle], ['composer', score.composer], ['poet', score.lyricist],
  ].filter(([, v]) => v).map(([s, v]) => `<Text><style>${s}</style><text>${escapeXml(v)}</text></Text>`).join('');
  const vbox = vboxItems ? `<VBox><height>10</height>${vboxItems}</VBox>` : '';

  return '<?xml version="1.0" encoding="UTF-8"?>\n'
    + '<museScore version="4.60">\n<Score>\n'
    + '<Division>480</Division>\n'
    + `<Style>${style}</Style>\n`
    + `${meta}\n`
    + '<Part id="1"><Staff><StaffType group="pitched"><name>stdNormal</name></StaffType></Staff><trackName>Voice</trackName>'
    + '<Instrument id="voice"><trackName>Voice</trackName><instrumentId>voice.vocals</instrumentId><Channel><program value="0"/></Channel></Instrument></Part>\n'
    + `<Staff id="1">${vbox}\n${out.join('\n')}\n</Staff>\n`
    + '</Score>\n</museScore>\n';
}

const enc = new TextEncoder();

export function toMscz(score) {
  return zip([
    { name: 'META-INF/container.xml', data: enc.encode(CONTAINER_XML) },
    { name: 'score.mscx', data: enc.encode(toMscx(score)) },
  ]);
}

function valuesFor(beats) {
  if (!Number.isFinite(beats) || beats <= 0 || beats > MAX_BEATS) bad('duration exceeds maximum length');
  const exact = VALUES.find(v => Math.abs(noteBeats(v) - beats) < 1e-3);
  return exact ? [exact] : fillRests(beats).map(({ d, dots }) => ({ d, dots, tuplet: null }));
}

function scoreRoot(text) {
  try {
    const doc = parseXml(text);
    const ms = child(doc, 'museScore');
    if (!ms) throw new Error('not a MuseScore file');
    const sc = child(ms, 'Score');
    if (!sc) throw new Error('missing Score element');
    const staves = all(sc, 'Staff');
    if (!staves.length) throw new Error('the score has no staff');
    return { sc, staves };
  } catch (cause) {
    throw new Error(BAD_FILE, { cause });
  }
}

const isGrace = chordEl => chordEl.children.some(c => c.name === 'acciaccatura' || c.name === 'appoggiatura' || c.name.startsWith('grace'));

function readMarker(el) {
  const text = plainText(child(el, 'text')).trim();
  if (text) return text;
  const type = textAt(el, 'markerType');
  if (type === 'segno' || type === 'varsegno') return 'Segno';
  if (type === 'codab' || type === 'varcoda' || type === 'coda') return 'Coda';
  if (type === 'fine') return 'Fine';
  if (type === 'toCodab' || type === 'toCoda') return 'To Coda';
  return '';
}

export function fromMscx(text) {
  const { sc, staves } = scoreRoot(text);
  const general = new Set();
  if (staves.length > 1) general.add('only the first staff was read');

  const meta = new Map();
  for (const tag of all(sc, 'metaTag')) meta.set(tag.attrs.name, plainText(tag).trim());

  const vbox = new Map();
  for (const box of all(staves[0], 'VBox')) {
    for (const t of all(box, 'Text')) {
      const style = textAt(t, 'style')?.toLowerCase();
      const val = plainText(child(t, 'text')).trim();
      if (style && val && !vbox.has(style)) vbox.set(style, val);
    }
  }

  const score = {
    id: newId(),
    title: vbox.get('title') || meta.get('workTitle') || '',
    subtitle: vbox.get('subtitle') || meta.get('subtitle') || '',
    credits: '',
    titleEn: '',
    lyricist: vbox.get('poet') || vbox.get('lyricist') || meta.get('lyricist') || '',
    composer: vbox.get('composer') || meta.get('composer') || '',
    translator: meta.get('translator') || '',
    copyright: meta.get('copyright') || vbox.get('copyright') || '',
    key: null, time: null, tempo: null,
    source: 'musescore',
    measures: [],
  };

  let key = null, time = '4/4', nextNewSystem = false;
  const voltas = [];
  let openVolta = null;
  const measureByEid = new Map(), chordByEid = new Map(), noteByEid = new Map();
  const eidTies = [], lowerByEid = new Map(); // eid of a lower note of a stack -> its note and the measure's warn()

  const measureEls = all(staves[0], 'Measure');
  measureEls.forEach((mEl, mi) => {
    const mEid = textAt(mEl, 'eid')?.trim();
    if (mEid) measureByEid.set(mEid, mi);
    if (mEl.attrs.len !== undefined) {
      const [n] = parseFrac(mEl.attrs.len);
      if (n <= 0) bad('measure length out of bounds');
    }
    const m = newMeasure({ newSystem: nextNewSystem && mi > 0 });
    nextNewSystem = false;
    const warn = w => { if (!m.warnings.includes(w)) m.warnings.push(w); };

    if (child(mEl, 'startRepeat')) m.start = 'repeat';
    if (child(mEl, 'endRepeat')) m.end = 'repeat';
    for (const lb of all(mEl, 'LayoutBreak')) {
      const sub = textAt(lb, 'subtype');
      if (sub === 'line' || sub === 'page' || sub === 'section') nextNewSystem = true;
    }
    for (const el of mEl.children) {
      if (el.name === 'Marker') {
        const mark = readMarker(el);
        if (mark) m.marks.push(mark);
      } else if (el.name === 'Jump') {
        const mark = plainText(child(el, 'text')).trim();
        if (mark) m.marks.push(mark);
      }
    }

    const voices = all(mEl, 'voice');
    if (voices.length > 1) warn('only the first voice was read');
    const voice = voices[0];
    const events = [];

    if (voice) {
      let cursor = [0, 1];
      const tupletStack = [];

      const tupletRatio = () => {
        let r = [1, 1];
        for (const t of tupletStack) r = fMul(r, [t.normal, t.actual]);
        return r;
      };

      for (const el of voice.children) {
        switch (el.name) {
          case 'KeySig': {
            const raw = textAt(el, 'concertKey') ?? textAt(el, 'accidental');
            if (raw !== undefined) {
              const next = keyOfFifths(Math.max(-7, Math.min(7, Math.round(Number(raw)) || 0)));
              if (mi === 0) score.key = next;
              else if (next !== (key ?? score.key ?? 'C')) m.key = next;
              key = next;
            }
            break;
          }
          case 'TimeSig': {
            const rawN = textAt(el, 'sigN'), rawD = textAt(el, 'sigD');
            if (rawN !== undefined || rawD !== undefined) {
              const n = Number(rawN), d = Number(rawD);
              if (!Number.isInteger(n) || n < 1 || n > MAX_TIME || !Number.isInteger(d) || d < 1 || d > MAX_TIME) {
                bad('time signature out of bounds');
              }
              const next = `${n}/${d}`;
              if (mi === 0) score.time = next;
              else if (next !== time) m.time = next;
              time = next;
            }
            break;
          }
          case 'Tempo': {
            const qps = Number(textAt(el, 'tempo'));
            let bpm = qps > 0 ? Math.round(qps * 60) : 0;
            if (!bpm) {
              const match = /=\s*(\d+(?:\.\d+)?)/.exec(plainText(child(el, 'text')));
              if (match) bpm = Math.round(Number(match[1]));
            }
            if (bpm > 0) score.tempo ??= bpm;
            break;
          }
          case 'RehearsalMark': {
            const words = plainText(child(el, 'text')).trim();
            if (words) m.section = fromPrinted(words) ?? words;
            break;
          }
          case 'StaffText': {
            const words = plainText(child(el, 'text')).trim();
            if (words) m.marks.push(words);
            break;
          }
          case 'location': {
            const raw = textAt(el, 'fractions');
            if (raw !== undefined) {
              const df = parseFrac(raw, { allowNeg: true });
              cursor = fAdd(cursor, df);
              if (cursor[0] < 0) cursor = [0, 1];
              if (cursor[0] / cursor[1] > MAX_WHOLE) bad('cursor exceeds maximum length');
            }
            break;
          }
          case 'Harmony': {
            const chord = readHarmony(el);
            if (chord) m.chords.push({ at: fBeats(cursor), text: chord });
            break;
          }
          case 'Tuplet': {
            const rawN = textAt(el, 'normalNotes'), rawA = textAt(el, 'actualNotes');
            const normal = rawN === undefined || rawN.trim() === '' ? 2 : Number(rawN);
            const actual = rawA === undefined || rawA.trim() === '' ? 3 : Number(rawA);
            if (!Number.isInteger(normal) || normal < 1 || normal > MAX_TIME || !Number.isInteger(actual) || actual < 1 || actual > MAX_TIME) {
              bad('tuplet out of bounds');
            }
            if (tupletStack.length >= 8) bad('tuplet nesting too deep');
            tupletStack.push({ normal, actual });
            break;
          }
          case 'endTuplet':
            tupletStack.pop();
            break;
          case 'Spanner': {
            if (el.attrs.type !== 'Volta') break;
            const vEl = child(el, 'Volta');
            const nextLoc = child(child(el, 'next'), 'location');
            if (vEl) {
              const numText = textAt(vEl, 'endings') || textAt(vEl, 'beginText') || '1';
              const n = Math.min(3, Math.max(1, parseInt(numText, 10) || 1));
              if (nextLoc) {
                const rawM = textAt(nextLoc, 'measures');
                const dm = rawM === undefined || rawM.trim() === '' ? 0 : Number(rawM);
                if (!Number.isInteger(dm)) bad('volta location out of bounds');
                const rawDf = textAt(nextLoc, 'fractions');
                const df = rawDf !== undefined ? parseFrac(rawDf, { allowNeg: true }) : [0, 1];
                const endPos = fAdd(cursor, df);
                const to = endPos[0] > 0 ? mi + dm : mi + dm - 1;
                voltas.push({ n, from: mi, to });
              } else {
                openVolta = { n, from: mi };
              }
            } else if (child(el, 'prev') && openVolta) {
              const to = cursor[0] > 0 ? mi : mi - 1;
              voltas.push({ ...openVolta, to });
              openVolta = null;
            }
            break;
          }
          case 'Rest': {
            const typeName = textAt(el, 'durationType');
            const dots = readDots(el);
            if (typeName === 'measure') {
              const durStr = textAt(el, 'duration') ?? mEl.attrs.len;
              let durFrac;
              if (durStr !== undefined) {
                durFrac = parseFrac(durStr);
                if (durFrac[0] <= 0) bad('measure rest duration out of bounds');
              } else {
                const [num, den] = time.split('/').map(Number);
                durFrac = frac(num, den);
              }
              if (durFrac[0] / durFrac[1] > MAX_WHOLE) bad('measure rest duration exceeds maximum');
              const notes = fillRests(fBeats(durFrac));
              events.push({ at: fBeats(cursor), notes });
              cursor = fAdd(cursor, durFrac);
              if (cursor[0] / cursor[1] > MAX_WHOLE) bad('measure length exceeds maximum');
              break;
            }
            const d = NAMES[typeName];
            const ratio = tupletRatio();
            const isTriplet = tupletStack.length === 1 && tupletStack[0].actual === 3 && tupletStack[0].normal === 2;
            const otherTuplet = tupletStack.length > 0 && !isTriplet;
            if (otherTuplet) warn('an unsupported tuplet was kept as plain notes');
            const baseFrac = d ? DUR_FRAC[d] : EXTRA_DUR[typeName];
            if (!baseFrac) break;
            const durFrac = fMul(fMul(baseFrac, DOT_FRAC[dots]), ratio);
            if (durFrac[0] <= 0 || durFrac[0] / durFrac[1] > MAX_WHOLE) bad('rest duration exceeds maximum');
            let notes;
            if (d) {
              notes = [newNote({ d, dots, tuplet: isTriplet ? 3 : null })];
            } else {
              warn('an unsupported note value was approximated');
              notes = valuesFor(fBeats(durFrac)).map(v => newNote(v));
            }
            events.push({ at: fBeats(cursor), notes });
            cursor = fAdd(cursor, durFrac);
            if (cursor[0] / cursor[1] > MAX_WHOLE) bad('measure length exceeds maximum');
            break;
          }
          case 'Chord': {
            if (isGrace(el)) { warn('grace notes were left out'); break; }
            const typeName = textAt(el, 'durationType');
            const dots = readDots(el);
            const d = NAMES[typeName];
            const ratio = tupletRatio();
            const isTriplet = tupletStack.length === 1 && tupletStack[0].actual === 3 && tupletStack[0].normal === 2;
            const otherTuplet = tupletStack.length > 0 && !isTriplet;
            if (otherTuplet) warn('an unsupported tuplet was kept as plain notes');
            const baseFrac = d ? DUR_FRAC[d] : EXTRA_DUR[typeName];
            if (!baseFrac) break;
            const durFrac = fMul(fMul(baseFrac, DOT_FRAC[dots]), ratio);
            if (durFrac[0] <= 0 || durFrac[0] / durFrac[1] > MAX_WHOLE) bad('chord duration exceeds maximum');

            const noteEls = all(el, 'Note');
            let topPitch = null, topTie = false, topEid = '', isSlash = false;
            const pitched = [];
            for (const ne of noteEls) {
              for (const te of all(ne, 'Tie')) {
                const start = textAt(te, 'startElement')?.trim();
                const end = textAt(te, 'endElement')?.trim();
                if (start || end) eidTies.push({ start, end });
              }
              if (textAt(ne, 'head') === 'slash') { isSlash = true; continue; }
              const pv = Number(textAt(ne, 'pitch'));
              if (!Number.isFinite(pv)) continue;
              const tv = textAt(ne, 'tpc');
              const p = pitchFromMidiTpc(pv, tv !== undefined ? Number(tv) : NaN);
              const tie = all(ne, 'Spanner').some(s => s.attrs.type === 'Tie' && (child(s, 'next') || (child(s, 'Tie') && !child(s, 'prev'))))
                || all(ne, 'Tie').some(te => !child(te, 'startElement') && !child(te, 'endElement'));
              const eid = textAt(ne, 'eid')?.trim() || '';
              pitched.push({ p, tie, eid });
            }
            if (pitched.length) {
              isSlash = false;
              let best = pitched[0];
              for (const item of pitched) if (midi(item.p) > midi(best.p)) best = item;
              topPitch = best.p;
              topTie = best.tie;
              topEid = best.eid;
            }

            const chordSpanners = all(el, 'Spanner').filter(s => s.attrs.type === 'Slur');
            const slurStart = chordSpanners.some(s => child(s, 'next'));
            const slurEnd = chordSpanners.some(s => child(s, 'prev'));

            const lyrics = [];
            for (const l of all(el, 'Lyrics')) {
              const rawNo = textAt(l, 'no');
              const v = rawNo === undefined || rawNo.trim() === '' ? 0 : Number(rawNo);
              if (!Number.isInteger(v) || v < 0 || v > MAX_TIME) bad('lyric verse out of bounds');
              const words = plainText(child(l, 'text')).trim();
              if (words && v < 20) lyrics[v] = words;
            }

            let values;
            if (d) {
              values = [{ d, dots, tuplet: isTriplet ? 3 : null }];
            } else {
              warn('an unsupported note value was approximated');
              values = valuesFor(fBeats(durFrac));
            }
            const notes = values.map(v => newNote({ ...v, p: topPitch && { ...topPitch }, slash: isSlash, tie: !!topPitch }))
              .map(n => pitched.length > 1 ? withPitches(n, pitched.map(o => ({ ...o.p }))) : n);
            if (notes.length) {
              notes.at(-1).tie = topTie;
              notes[0].slurStart = slurStart;
              notes.at(-1).slurEnd = slurEnd;
              notes[0].lyrics = Array.from(lyrics, t => t ?? '');
              const cEid = textAt(el, 'eid')?.trim();
              if (cEid) chordByEid.set(cEid, { first: notes[0], last: notes.at(-1) });
              if (topEid) noteByEid.set(topEid, notes.at(-1));
              if (pitched.some(o => o.tie) && !topTie) warn('a tie that only a lower note has was left out');
              for (const o of pitched) if (o.eid && o.eid !== topEid) lowerByEid.set(o.eid, { note: notes.at(-1), warn });
              events.push({ at: fBeats(cursor), notes });
            }
            cursor = fAdd(cursor, durFrac);
            if (cursor[0] / cursor[1] > MAX_WHOLE) bad('measure length exceeds maximum');
            break;
          }
          case 'BarLine': {
            const sub = textAt(el, 'subtype');
            if (sub === 'double') m.end ??= 'double';
            else if (sub === 'end') m.end ??= 'final';
            else if (sub === 'start-repeat') m.start = 'repeat';
            else if (sub === 'end-repeat' || sub === 'end-start-repeat') m.end = 'repeat';
            break;
          }
        }
      }
    }

    let filled = 0;
    for (const e of events) {
      const gap = e.at - filled;
      if (!Number.isFinite(gap) || gap > MAX_BEATS) bad('measure gap exceeds maximum');
      if (gap > 1 / 16) m.notes.push(...fillRests(gap));
      m.notes.push(...e.notes);
      filled = e.at + e.notes.reduce((s, n) => s + noteBeats(n), 0);
    }
    m.chords.sort((a, b) => a.at - b.at);
    score.measures.push(m);
  });

  for (const mapEl of all(sc, 'SpannerMap')) {
    for (const el of mapEl.children) {
      const start = textAt(el, 'startElement')?.trim();
      const end = textAt(el, 'endElement')?.trim();
      if (!start || !end) continue;
      if (el.name === 'Tie') {
        eidTies.push({ start, end });
      } else if (el.name === 'Slur') {
        const from = chordByEid.get(start), to = chordByEid.get(end);
        if (from && to) {
          from.first.slurStart = true;
          to.last.slurEnd = true;
        }
      } else if (el.name === 'Volta') {
        const from = measureByEid.get(start), to = measureByEid.get(end);
        if (from !== undefined && to !== undefined && from <= to) {
          const numText = textAt(el, 'endings') || textAt(el, 'beginText') || '1';
          const n = Math.min(3, Math.max(1, parseInt(numText, 10) || 1));
          voltas.push({ n, from, to });
        }
      }
    }
  }
  for (const { start, end } of eidTies) {
    if (start && end && start !== end && noteByEid.has(start) && noteByEid.has(end)) {
      noteByEid.get(start).tie = true;
    }
  }
  for (const { start, end } of eidTies) {
    const low = start !== end && lowerByEid.get(start);
    if (low && end && !low.note.tie) low.warn('a tie that only a lower note has was left out');
  }

  if (openVolta) voltas.push({ ...openVolta, to: score.measures.length - 1 });
  for (const v of voltas) {
    for (let k = Math.max(0, v.from); k <= Math.min(score.measures.length - 1, v.to); k++) {
      score.measures[k].ending = v.n;
    }
  }

  score.key ??= 'C';
  score.time ??= '4/4';
  if (!score.measures.length) score.measures.push(newMeasure());
  score.measures[0].warnings.push(...general);
  return tidyCurves(score);
}

const isRootMscx = name => /\.mscx$/i.test(name) && !/^META-INF\//i.test(name) && !/(^|\/)excerpts\//i.test(name);

export async function fromMscz(bytes) {
  try {
    const entries = zipEntries(bytes);
    let path = null;
    const container = entries.get('META-INF/container.xml');
    if (container) {
      const doc = parseXml(decodeText(await container()));
      const rootfiles = child(child(doc, 'container'), 'rootfiles');
      for (const rf of all(rootfiles, 'rootfile')) {
        const fp = rf.attrs['full-path'];
        if (fp && isRootMscx(fp) && entries.has(fp)) { path = fp; break; }
      }
    }
    if (!path) {
      const candidates = [...entries.keys()].filter(isRootMscx);
      path = candidates.find(n => !n.includes('/')) ?? candidates[0] ?? null;
    }
    const entry = path && entries.get(path);
    if (!entry) throw new Error('no root .mscx in archive');
    return fromMscx(decodeText(await entry()));
  } catch (cause) {
    if (cause?.message === BAD_FILE) throw cause;
    throw new Error(BAD_FILE, { cause });
  }
}

// --- Merging an edited MuseScore score back into the original Score ---

const normChord = text => String(text ?? '').replace(/♯/g, '#').replace(/♭/g, 'b');

const notesKey = notes => JSON.stringify(notes.map(n => [
  n.p ? [n.p.step, n.p.alter || 0, n.p.oct] : null,
  n.d, n.dots || 0, n.tuplet ?? null, !!n.tie, !!n.slurStart, !!n.slurEnd, !!n.slash, n.lyrics ?? [],
  ...pitchesOf(n).slice(1).map(p => [p.step, p.alter || 0, p.oct]),
]));

const chordsKey = chords => JSON.stringify(chords.map(c => [Math.round(c.at * 1e4), normChord(c.text)]));
const measureSig = m => `${notesKey(m.notes)}|${chordsKey(m.chords)}`;
const fullMeasureSig = m => `${measureSig(m)}|${JSON.stringify([
  m.section ?? null, m.start ?? null, m.end ?? null, m.ending ?? null,
  m.key ?? null, m.time ?? null, m.marks ?? [],
])}`;

/** Indices [[i, j], ...] of a longest common subsequence of a and b. */
function lcs(a, b) {
  const m = a.length, n = b.length;
  const dp = Array.from({ length: m + 1 }, () => new Int32Array(n + 1));
  for (let i = m - 1; i >= 0; i--) {
    for (let j = n - 1; j >= 0; j--) {
      dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }
  const out = [];
  for (let i = 0, j = 0; i < m && j < n;) {
    if (a[i] === b[j]) { out.push([i, j]); i++; j++; }
    else if (dp[i + 1][j] >= dp[i][j + 1]) i++;
    else j++;
  }
  return out;
}

function alignRange(B, A, bIdx, aIdx, sigs, pairOfA) {
  if (!bIdx.length || !aIdx.length) return;
  if (!sigs.length) {
    const count = Math.min(bIdx.length, aIdx.length);
    for (let t = 0; t < count; t++) pairOfA.set(aIdx[t], bIdx[t]);
    return;
  }
  const [sig, ...rest] = sigs;
  const anchors = lcs(bIdx.map(i => sig(B[i])), aIdx.map(j => sig(A[j])));
  const stops = [[-1, -1], ...anchors, [bIdx.length, aIdx.length]];
  for (let s = 0; s < stops.length - 1; s++) {
    const [bi0, ai0] = stops[s], [bi1, ai1] = stops[s + 1];
    if (s > 0) pairOfA.set(aIdx[ai0], bIdx[bi0]);
    alignRange(B, A, bIdx.slice(bi0 + 1, bi1), aIdx.slice(ai0 + 1, ai1), rest, pairOfA);
  }
}

function alignMeasures(B, A) {
  const pairOfA = new Map();
  alignRange(
    B, A,
    B.map((_, i) => i),
    A.map((_, j) => j),
    [fullMeasureSig, measureSig, m => notesKey(m.notes)],
    pairOfA,
  );
  return pairOfA;
}

const cloneNote = (n, id = n.id) => ({
  ...n, id,
  p: n.p ? { ...n.p } : null,
  ...(n.lower && { lower: n.lower.map(p => ({ ...p })) }),
  lyrics: [...(n.lyrics ?? [])],
});

function mergeChords(beforeChords, afterChords) {
  return afterChords.map(c => {
    const norm = normChord(c.text);
    const match = beforeChords.find(bc => Math.abs(bc.at - c.at) < 1e-4 && normChord(bc.text) === norm);
    return match ? { at: match.at, text: match.text } : { at: c.at, text: c.text };
  });
}

export function mergeEdited(before, after) {
  const B = before.measures, A = after.measures;
  const pairOfA = alignMeasures(B, A);
  const keptIds = new Set();
  const unchangedIds = new Set();

  const measures = A.map((am, ai) => {
    const bi = pairOfA.get(ai);
    if (bi === undefined) {
      return {
        ...am,
        id: newId(),
        src: null,
        notes: am.notes.map(n => cloneNote(n, newId())),
        chords: am.chords.map(c => ({ at: c.at, text: c.text })),
        marks: [...(am.marks ?? [])],
        warnings: [...(am.warnings ?? [])],
      };
    }
    const bm = B[bi];
    keptIds.add(bm.id);
    const unchangedNotes = notesKey(bm.notes) === notesKey(am.notes);
    if (unchangedNotes) unchangedIds.add(bm.id);
    const notes = unchangedNotes
      ? bm.notes.map(n => cloneNote(n))
      : am.notes.map(n => cloneNote(n, newId()));
    const extraWarnings = (am.warnings ?? []).filter(w => !(bm.warnings ?? []).includes(w));
    const warnings = unchangedNotes ? [...(bm.warnings ?? []), ...extraWarnings] : [...(am.warnings ?? [])];
    const end = ai === A.length - 1 && bi === B.length - 1 && bm.end === 'final' && am.end === null ? 'final' : am.end;
    return {
      ...am,
      id: bm.id,
      src: bm.src ? { ...bm.src } : null,
      notes,
      chords: mergeChords(bm.chords ?? [], am.chords ?? []),
      marks: [...(am.marks ?? [])],
      warnings,
      end,
    };
  });

  const out = {
    ...before,
    title: after.title || before.title,
    subtitle: after.subtitle || before.subtitle,
    lyricist: after.lyricist || before.lyricist,
    composer: after.composer || before.composer,
    copyright: after.copyright || before.copyright,
    key: after.key,
    time: after.time,
    tempo: after.tempo ?? before.tempo,
    measures,
  };
  if (after.key !== before.key) out.originalKey = before.originalKey ?? before.key;
  if (before.order !== undefined) out.order = Array.isArray(before.order) ? [...before.order] : before.order;
  if (before.review !== undefined) out.review = before.review.filter(r => unchangedIds.has(r.mid)).map(r => ({ ...r }));
  if (before.okBeats !== undefined) out.okBeats = before.okBeats.filter(e => keptIds.has(String(e).split(':')[0]));
  return out;
}
