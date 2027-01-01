// Score <-> MusicXML 4.0 (partwise, one part, one voice).
import { KEYS, keyAlter, keyOfFifths, midi } from './pitch.js';
import { newId, newMeasure, newNote, noteBeats, measureBeats, fillRests, tupletSpans, DURATIONS } from './score.js';
import { fromPrinted } from './sections.js';
import { parseCredits, splitCredits } from './credits.js';
import { escapeXml, parseXml, child, all, textAt } from './xml.js';
import { harmonyXml, harmonyText } from './chords.js';
import { tidyCurves } from './curves.js';
import { heldPitches, pitchesOf, withPitches } from './stack.js';

const DIVISIONS = 96; // holds double-dotted and triplet 32nds
const TYPES = { w: 'whole', h: 'half', q: 'quarter', e: 'eighth', s: '16th', t: '32nd' };
const ACCIDENTALS = { '-2': 'flat-flat', '-1': 'flat', 0: 'natural', 1: 'sharp', 2: 'double-sharp' };
const FLAGS = { e: 1, s: 2, t: 3 };
const units = beats => Math.round(beats * DIVISIONS);
const tag = (name, value) => `<${name}>${escapeXml(value)}</${name}>`;

/** Beam marks per note: notes of an eighth or shorter within one beat group are joined. */
function beams(notes, time) {
  const [num, den] = time.split('/').map(Number);
  const group = den === 8 && num % 3 === 0 ? 1.5 : 1;
  const runs = [];
  let at = 0, run = null, last = -1;
  notes.forEach((n, i) => {
    const beat = Math.floor(at / group + 1e-6);
    if (n.p && FLAGS[n.d]) {
      if (!run || beat !== last) runs.push(run = []);
      run.push(i); last = beat;
    } else run = null;
    at += noteBeats(n);
  });
  const out = notes.map(() => '');
  for (const r of runs.filter(r => r.length > 1)) {
    for (let level = 1; level <= 3; level++) {
      r.forEach((i, k) => {
        if (FLAGS[notes[i].d] < level) return;
        const before = k > 0 && FLAGS[notes[r[k - 1]].d] >= level, after = k < r.length - 1 && FLAGS[notes[r[k + 1]].d] >= level;
        const value = before && after ? 'continue' : after ? 'begin' : before ? 'end' : k === 0 ? 'forward hook' : 'backward hook';
        out[i] += `<beam number="${level}">${value}</beam>`;
      });
    }
  }
  return out;
}

/** 'start' / 'stop' of triplet brackets. */
function tupletEnds(notes) {
  const out = notes.map(() => []);
  for (const { first, last } of tupletSpans(notes)) { out[first].push('start'); out[last].push('stop'); }
  return out;
}

function noteXml(n, ctx) {
  const { state, held, beam, tuplet, key, p = n.p, chord = false } = ctx; // chord: a lower note of a stack
  const tiedIn = !!p && held.has(midi(p)), tiedOut = n.tie && (!chord || heldPitches(n, ctx.following).has(midi(p)));
  let head = '', accidental = '';
  if (p) {
    const { step, alter, oct } = p;
    head = `<pitch><step>${step}</step>${alter ? `<alter>${alter}</alter>` : ''}<octave>${oct}</octave></pitch>`;
    const at = step + oct;
    if (!tiedIn) {
      if (alter !== (state.get(at) ?? keyAlter(key, step))) accidental = `<accidental>${ACCIDENTALS[alter]}</accidental>`;
      state.set(at, alter);
    }
  } else head = n.slash ? '<unpitched><display-step>B</display-step><display-octave>4</display-octave></unpitched>' : '<rest/>';
  const ties = [tiedIn && 'stop', tiedOut && 'start'].filter(Boolean);
  const notations = ties.map(t => `<tied type="${t}"/>`).join('')
    + (chord ? '' : (n.slurEnd ? '<slur type="stop" number="1"/>' : '') + (n.slurStart ? '<slur type="start" number="1"/>' : '')
    + tuplet.map(t => `<tuplet type="${t}"/>`).join(''));
  return `<note>${chord ? '<chord/>' : ''}${head}<duration>${units(noteBeats(n))}</duration>`
    + ties.map(t => `<tie type="${t}"/>`).join('')
    + `<voice>1</voice><type>${TYPES[n.d]}</type>${'<dot/>'.repeat(n.dots)}${accidental}`
    + (n.tuplet === 3 ? '<time-modification><actual-notes>3</actual-notes><normal-notes>2</normal-notes></time-modification>' : '')
    + (n.slash ? '<notehead>slash</notehead>' : '') + (chord ? '' : beam)
    + (notations ? `<notations>${notations}</notations>` : '')
    + (chord ? [] : n.lyrics).map((t, v) => t ? `<lyric number="${v + 1}"><syllabic>single</syllabic>${tag('text', t)}</lyric>` : '').join('')
    + '</note>'
    + (chord ? '' : pitchesOf(n).slice(1).map(q => noteXml(n, { ...ctx, p: q, chord: true })).join(''));
}

const direction = (body, extra = '') => `<direction placement="above"><direction-type>${body}</direction-type>${extra}</direction>`;

export function toMusicXML(score) {
  const out = [];
  let key = score.key, time = score.time, held = new Set(), number = 0;
  score.measures.forEach((m, i) => {
    const changedKey = m.key && (i === 0 || m.key !== key), changedTime = m.time && (i === 0 || m.time !== time);
    key = m.key ?? key; time = m.time ?? time;
    const [num, den] = time.split('/').map(Number);
    const pickup = i === 0 && score.measures.length > 1 && m.notes.length > 0 && measureBeats(m) < num * 4 / den - 1e-4;
    if (!pickup) number++;
    let xml = m.newSystem ? '<print new-system="yes"/>' : '';

    const endingStart = m.ending && score.measures[i - 1]?.ending !== m.ending;
    const endingStop = m.ending && score.measures[i + 1]?.ending !== m.ending;
    if (m.start === 'repeat' || endingStart) {
      xml += '<barline location="left">' + (m.start === 'repeat' ? '<bar-style>heavy-light</bar-style>' : '')
        + (endingStart ? `<ending number="${m.ending}" type="start">${m.ending}.</ending>` : '')
        + (m.start === 'repeat' ? '<repeat direction="forward"/>' : '') + '</barline>';
    }

    let attributes = i === 0 ? `<divisions>${DIVISIONS}</divisions>` : '';
    if (i === 0 || changedKey) attributes += `<key><fifths>${KEYS[key]}</fifths><mode>major</mode></key>`;
    if (i === 0 || changedTime) attributes += `<time><beats>${num}</beats><beat-type>${den}</beat-type></time>`;
    if (i === 0) attributes += '<clef><sign>G</sign><line>2</line></clef>';
    if (attributes) xml += `<attributes>${attributes}</attributes>`;

    if (i === 0 && score.tempo) {
      xml += direction(`<metronome><beat-unit>quarter</beat-unit><per-minute>${Number(score.tempo)}</per-minute></metronome>`, `<sound tempo="${Number(score.tempo)}"/>`);
    }
    if (m.section) xml += direction(tag('rehearsal', m.section));
    for (const mark of m.marks) xml += direction(tag('words', mark));

    const beam = beams(m.notes, time), tuplets = tupletEnds(m.notes), state = new Map();
    const chords = [...m.chords].sort((a, b) => a.at - b.at);
    let at = 0, next = 0;
    m.notes.forEach((n, k) => {
      const end = at + noteBeats(n);
      for (; next < chords.length && chords[next].at < end - 1e-4; next++) xml += harmonyXml(chords[next].text, units(chords[next].at - at));
      const following = m.notes[k + 1] ?? score.measures.slice(i + 1).find(o => o.notes.length)?.notes[0];
      xml += noteXml(n, { state, held, following, beam: beam[k], tuplet: tuplets[k], key });
      held = heldPitches(n, following);
      at = end;
    });
    for (; next < chords.length; next++) xml += harmonyXml(chords[next].text, units(chords[next].at - at));

    const style = m.end === 'double' ? 'light-light' : m.end ? 'light-heavy' : null;
    if (style || endingStop) {
      xml += '<barline location="right">' + (style ? `<bar-style>${style}</bar-style>` : '')
        + (endingStop ? `<ending number="${m.ending}" type="${m.end === 'repeat' ? 'stop' : 'discontinue'}"/>` : '')
        + (m.end === 'repeat' ? '<repeat direction="backward"/>' : '') + '</barline>';
    }
    out.push(`<measure number="${pickup ? 0 : number}"${pickup ? ' implicit="yes"' : ''}>${xml}</measure>`);
  });

  const title = escapeXml(score.title ?? '');
  const credit = (type, text, x, y, size, justify) => text
    ? `<credit page="1"><credit-type>${type}</credit-type><credit-words default-x="${x}" default-y="${y}" font-size="${size}" justify="${justify}" valign="top">${escapeXml(text)}</credit-words></credit>` : '';
  return '<?xml version="1.0" encoding="UTF-8"?>\n'
    + '<!DOCTYPE score-partwise PUBLIC "-//Recordare//DTD MusicXML 4.0 Partwise//EN" "http://www.musicxml.org/dtds/partwise.dtd">\n'
    + '<score-partwise version="4.0">'
    + `<work><work-title>${title}</work-title></work>`
    + '<identification>'
    + ['lyricist', 'composer', 'translator'].map(type => score[type] ? `<creator type="${type}">${escapeXml(score[type])}</creator>` : '').join('')
    + (score.copyright ? `<rights>${escapeXml(score.copyright)}</rights>` : '')
    + '<encoding><software>GraceNoteScoreEditor</software><supports element="print" attribute="new-system" type="yes" value="yes"/></encoding>'
    + `<miscellaneous><miscellaneous-field name="gn-id">${escapeXml(score.id ?? '')}</miscellaneous-field>`
    + `<miscellaneous-field name="gn-source">${escapeXml(score.source ?? '')}</miscellaneous-field>`
    + [['gn-title-en', score.titleEn], ['gn-credits', score.credits]]
      .map(([name, value]) => value ? `<miscellaneous-field name="${name}">${escapeXml(value)}</miscellaneous-field>` : '').join('')
    + (score.originalKey ? `<miscellaneous-field name="gn-original-key">${escapeXml(score.originalKey)}</miscellaneous-field>` : '')
    + '</miscellaneous></identification>'
    // A4 page in tenths, so that the credits land where they belong
    + '<defaults><scaling><millimeters>7</millimeters><tenths>40</tenths></scaling><page-layout><page-height>1697</page-height><page-width>1200</page-width></page-layout></defaults>'
    + credit('title', score.title, 600, 1620, 22, 'center')
    + credit('subtitle', score.subtitle, 600, 1560, 12, 'center')
    + credit('composer', [score.lyricist && `詞：${score.lyricist}`, score.composer && `曲：${score.composer}`, score.credits].filter(Boolean).join('\n'), 1130, 1520, 10, 'right')
    + credit('rights', score.copyright, 600, 90, 8, 'center')
    + '<part-list><score-part id="P1"><part-name print-object="no">Melody</part-name></score-part></part-list>'
    + `<part id="P1">${out.join('\n')}</part></score-partwise>\n`;
}

const NAMES = Object.fromEntries(Object.entries(TYPES).map(([d, name]) => [name, d]));
const VALUES = Object.keys(DURATIONS).flatMap(d => [0, 1, 2].flatMap(dots => [null, 3].map(tuplet => ({ d, dots, tuplet }))));

/** Note values adding up to a length in quarter beats, used where the file gives no usable type. */
function valuesFor(beats) {
  const exact = VALUES.find(v => Math.abs(noteBeats(v) - beats) < 1e-3);
  return exact ? [exact] : fillRests(beats).map(({ d, dots }) => ({ d, dots, tuplet: null }));
}

/** The score element and its parts; what is wrong with a file that has none goes along as the cause. */
function partwise(text) {
  try {
    const root = child(parseXml(text), 'score-partwise');
    if (!root) throw new Error('not a partwise MusicXML score');
    const parts = all(root, 'part');
    if (!parts.length) throw new Error('the score has no part');
    return { root, parts };
  } catch (cause) {
    throw new Error('這個 MusicXML 檔案不完整或已損壞，請重新匯出後再試', { cause });
  }
}

export function fromMusicXML(text) {
  const { root, parts } = partwise(text);
  const general = new Set(); // warnings for the whole file
  if (parts.length > 1) general.add('only the first part was read');

  const ident = child(root, 'identification');
  const misc = Object.fromEntries(all(child(ident, 'miscellaneous'), 'miscellaneous-field').map(f => [f.attrs.name, f.text.trim()]));
  const credits = all(root, 'credit').map(c => ({ type: textAt(c, 'credit-type'), words: all(c, 'credit-words').map(w => w.text).join('') }));
  const creditOf = type => credits.find(c => c.type === type)?.words;
  const creators = { lyricist: [], composer: [], translator: [], other: [] };
  for (const c of all(ident, 'creator')) {
    const text = c.text.trim(), type = c.attrs.type === 'poet' ? 'lyricist' : c.attrs.type;
    if (!text) continue;
    // some files (our older ones too) put a whole credits line under "composer"
    const { lyricist, composer } = parseCredits(text);
    creators[lyricist || composer || !Object.hasOwn(creators, type) ? 'other' : type].push(text);
  }
  const typed = creators.lyricist.length || creators.composer.length || creators.translator.length;
  // our own files keep the credits line; elsewhere it is whatever names no role
  const legacy = misc['gn-credits'] ?? (creators.other.join('\n') || (typed || misc['gn-id'] ? '' : creditOf('composer') || ''));
  const score = {
    id: misc['gn-id'] || newId(),
    title: textAt(root, 'work', 'work-title') || textAt(root, 'movement-title') || creditOf('title')?.trim() || '',
    subtitle: creditOf('subtitle') ?? '',
    credits: legacy,
    titleEn: misc['gn-title-en'] ?? '',
    lyricist: creators.lyricist.join('、'), composer: creators.composer.join('、'), translator: creators.translator.join('、'),
    copyright: all(ident, 'rights').map(r => r.text.trim()).filter(Boolean).join('\n') || (misc['gn-id'] ? '' : creditOf('rights')?.trim() || ''),
    key: null, time: null, tempo: null,
    source: misc['gn-source'] || 'musicxml', measures: [],
  };

  if (Object.hasOwn(KEYS, misc['gn-original-key'] ?? '')) score.originalKey = misc['gn-original-key'];

  const elements = all(parts[0], 'measure');
  const voices = elements.flatMap(m => all(m, 'note').map(n => textAt(n, 'voice') ?? '1'));
  const voice = voices.includes('1') ? '1' : voices[0];
  let divisions = 1, key = null, time = null, ending = null;

  for (const element of elements) {
    const m = newMeasure();
    const warn = w => { if (!m.warnings.includes(w)) m.warnings.push(w); };
    const events = []; // notes of our voice with their position
    let cursor = 0, previous = null; // position in beats
    let endingEnds = false;
    for (const el of element.children) {
      switch (el.name) {
        case 'print':
          if (el.attrs['new-system'] === 'yes' || el.attrs['new-page'] === 'yes') m.newSystem = score.measures.length > 0;
          break;
        case 'attributes': {
          divisions = Number(textAt(el, 'divisions')) || divisions;
          const fifths = textAt(el, 'key', 'fifths');
          if (fifths !== undefined) {
            const next = keyOfFifths(Math.max(-7, Math.min(7, Math.round(Number(fifths)) || 0)));
            if (!score.measures.length) score.key = next; else if (next !== key) m.key = next;
            key = next;
          }
          const beats = textAt(el, 'time', 'beats'), type = textAt(el, 'time', 'beat-type');
          if (beats && type) {
            const num = beats.split('+').reduce((s, v) => s + Number(v), 0), next = `${num}/${Number(type)}`;
            if (num > 0 && Number(type) > 0) {
              if (!score.measures.length) score.time = next; else if (next !== time) m.time = next;
              time = next;
            }
          }
          if (all(el, 'transpose').length) warn('transposing instrument: notes are shown as written');
          break;
        }
        case 'direction': {
          const types = all(el, 'direction-type');
          const sound = Number(child(el, 'sound')?.attrs.tempo);
          const metronome = types.map(t => child(t, 'metronome')).find(Boolean);
          let tempo = sound;
          if (!tempo && metronome) {
            const unit = NAMES[textAt(metronome, 'beat-unit')];
            tempo = Number(textAt(metronome, 'per-minute')) * (unit ? noteBeats({ d: unit, dots: all(metronome, 'beat-unit-dot').length }) : 1);
          }
          if (tempo > 0) score.tempo ??= Math.round(tempo);
          for (const t of types) for (const item of t.children) {
            const words = item.text.trim();
            if (item.name === 'rehearsal' && words) m.section = fromPrinted(words) ?? words;
            else if (item.name === 'words' && words && !(tempo > 0)) m.marks.push(words);
            else if (item.name === 'segno') m.marks.push('Segno');
            else if (item.name === 'coda') m.marks.push('Coda');
          }
          break;
        }
        case 'sound':
          if (Number(el.attrs.tempo) > 0) score.tempo ??= Math.round(Number(el.attrs.tempo));
          break;
        case 'harmony': {
          const chord = harmonyText(el);
          const at = cursor + (Number(textAt(el, 'offset')) || 0) / divisions;
          if (chord) m.chords.push({ at: Math.round(Math.max(0, at) * 1e6) / 1e6, text: chord });
          break;
        }
        case 'backup': cursor = Math.max(0, cursor - (Number(textAt(el, 'duration')) || 0) / divisions); break;
        case 'forward': cursor += (Number(textAt(el, 'duration')) || 0) / divisions; break;
        case 'barline': {
          const repeat = child(el, 'repeat')?.attrs.direction, style = textAt(el, 'bar-style');
          if (repeat === 'forward') m.start = 'repeat';
          if (repeat === 'backward') m.end = 'repeat';
          else if (el.attrs.location !== 'left') m.end ??= style === 'light-light' ? 'double' : style === 'light-heavy' ? 'final' : null;
          const bracket = child(el, 'ending');
          if (bracket?.attrs.type === 'start') ending = Math.min(3, parseInt(bracket.attrs.number, 10) || 1);
          else if (bracket) { ending ??= Math.min(3, parseInt(bracket.attrs.number, 10) || 1); endingEnds = true; }
          break;
        }
        case 'note': {
          if (child(el, 'grace')) { warn('grace notes were left out'); break; }
          const duration = (Number(textAt(el, 'duration')) || 0) / divisions;
          const isChord = !!child(el, 'chord');
          const ours = (textAt(el, 'voice') ?? '1') === voice && (textAt(el, 'staff') ?? '1') === '1';
          const at = isChord && previous ? previous.at : cursor;
          if (!isChord) cursor += duration;
          if (!ours) { warn('only the first voice was read'); break; }

          const pitch = child(el, 'pitch');
          const p = pitch ? { step: textAt(pitch, 'step'), alter: Math.round(Number(textAt(pitch, 'alter') ?? 0)), oct: Number(textAt(pitch, 'octave')) } : null;
          const notations = all(el, 'notations').flatMap(n => n.children);
          const marked = (name, type) => notations.some(n => n.name === name && n.attrs.type === type);
          const lyrics = [];
          for (const l of all(el, 'lyric')) {
            const v = Number(/\d+$/.exec(l.attrs.number ?? '1')?.[0] ?? 1) - 1;
            const words = all(l, 'text').map(t => t.text).join(' ');
            if (words && v >= 0 && v < 20) lyrics[v] = words;
          }
          const tie = all(el, 'tie').some(t => t.attrs.type === 'start') || marked('tied', 'start');
          if (isChord && previous) {
            if (!p || previous.notes[0].slash) break;
            const last = previous.notes.length - 1, top = previous.notes[0].p;
            previous.notes = previous.notes.map(n => withPitches(n, [...pitchesOf(n), { ...p }]));
            // the tie of a stack is that of its top note
            previous.tied ||= tie;
            if (!top || midi(p) > midi(top)) previous.notes[last].tie = tie;
            break;
          }
          if (child(el, 'cue')) break;

          const type = NAMES[textAt(el, 'type')];
          const modification = child(el, 'time-modification');
          const ratio = modification ? Number(textAt(modification, 'actual-notes')) / Number(textAt(modification, 'normal-notes')) : 1;
          const wholeRest = child(el, 'rest')?.attrs.measure === 'yes';
          let values;
          if (type && !wholeRest && (ratio === 1 || ratio === 1.5)) {
            values = [{ d: type, dots: Math.min(2, all(el, 'dot').length), tuplet: ratio === 1.5 ? 3 : null }];
          } else {
            if (!wholeRest) warn('an unsupported note value was approximated');
            values = valuesFor(duration);
          }
          const notes = values.map(v => newNote({ ...v, p: p && { ...p }, slash: textAt(el, 'notehead') === 'slash', tie: !!p }));
          if (!notes.length) break;
          notes.at(-1).tie = tie;
          notes[0].slurStart = marked('slur', 'start');
          notes.at(-1).slurEnd = marked('slur', 'stop');
          notes[0].lyrics = Array.from(lyrics, t => t ?? '');
          previous = { at, notes, tied: tie };
          events.push(previous);
          break;
        }
      }
    }
    // gaps left by <forward> or another voice become rests
    let filled = 0;
    for (const e of events) {
      if (e.tied && !e.notes.at(-1).tie) warn('a tie that only a lower note has was left out');
      if (e.at - filled > 1 / 16) m.notes.push(...fillRests(e.at - filled));
      m.notes.push(...e.notes);
      filled = e.at + e.notes.reduce((s, n) => s + noteBeats(n), 0);
    }
    m.chords.sort((a, b) => a.at - b.at);
    m.ending = ending;
    if (endingEnds) ending = null;
    score.measures.push(m);
  }

  score.key ??= 'C';
  score.time ??= '4/4';
  if (!score.measures.length) score.measures.push(newMeasure());
  score.measures[0].warnings.push(...general);
  // our own files say what was already split; old and foreign ones do not
  return tidyCurves(misc['gn-credits'] === undefined ? splitCredits(score) : score);
}
