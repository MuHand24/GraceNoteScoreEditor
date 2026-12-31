// Made-up melodies that exercise the engraving. Lyrics are placeholder syllables.
import { newMeasure, newNote } from '../../src/core/score.js';

const SYL = '甲乙丙丁戊己庚辛壬癸天地玄黃宇宙洪荒日月盈昃';
let k = 0;
const syl = () => SYL[k++ % SYL.length];

// "q:G4 e:F#4 q.:r e3:A4~ x:q" -> notes. ~ tie, ( ) slur, 3 triplet, x slash, _ no lyric
export function notes(text, verses = 1) {
  return text.split(' ').filter(Boolean).map(token => {
    const [head, body] = token.split(':');
    const [, d, dots, three] = /^([whqest])(\.*)(3?)$/.exec(head);
    const [, name, flags] = /^(r|x|[A-G](?:b|#)?\d)([~()_]*)$/.exec(body);
    const p = /^[rx]$/.test(name) ? null : { step: name[0], alter: name[1] === '#' ? 1 : name[1] === 'b' ? -1 : 0, oct: +name.at(-1) };
    return newNote({
      p, d, dots: dots.length, tuplet: three ? 3 : null, slash: name === 'x',
      tie: flags.includes('~'), slurStart: flags.includes('('), slurEnd: flags.includes(')'),
      lyrics: p && !flags.includes('_') && verses ? Array.from({ length: verses }, syl) : [],
    });
  });
}

const m = (text, extra = {}, verses = 1) => newMeasure({ notes: notes(text, verses), ...extra });
const c = (...list) => list.map(([at, text]) => ({ at, text }));

export const song = {
  id: 'a', title: '測試旋律（自編）', subtitle: '版面測試用', credits: '詞曲：測試', key: 'Bb', time: '4/4', tempo: 76, source: 'blank',
  measures: [
    m('q:F4 q:Bb4 e:C5 e:D5 q:Eb5', { section: 'V1', chords: c([0, 'Bb'], [2, 'F/A']) }, 2),
    m('q.:D5 e:C5 h:Bb4~', { chords: c([0, 'Gm7'], [2, 'Eb(add9)'], [3, 'F7sus4']) }, 2),
    m('q:Bb4_ e:r e:G4 e:A4 e:Bb4 e:B4 e:C5', { chords: c([0, 'Cm7']) }, 2),
    m('h:D5( q:C5) q:r', { chords: c([0, 'F'], [1, 'F/Eb'], [2, 'Dm7'], [3, 'Gm']) }, 2),
    m('s:F4 s:G4 s:A4 s:Bb4 e.:C5 s:D5 e3:Eb5 e3:D5 e3:C5 q:F#4', { section: 'C', start: 'repeat', chords: c([0, 'Bb'], [2, 'Eb']), newSystem: true }),
    m('q:G4 q3:A4 q3:Bb4 q3:C5 q:D5~', { chords: c([0, 'Cm'], [1, 'F']) }),
    m('q:D5_ e:C5 e:Bb4 e:A4 e:G4 q:F4', { ending: 1, end: 'repeat', chords: c([0, 'Bb/D']) }),
    m('h:Bb4 q:A5( q:C4)', { ending: 2, end: 'double', marks: ['Fine'], chords: c([0, 'Bb']) }),
    m('q:x q:x e:x e:x q:x', { section: 'B', key: 'D', chords: c([0, 'D'], [1, 'A/C#'], [2, 'Bm7'], [3, 'G']) }, 0),
    m('e:F#4 e:G4 e:A4 e:B4 e:C#5 e:C5 q:D5', { chords: c([0, 'D']) }),
    m('q:E5 q:F#5 h:G5~', { chords: c([0, 'Em7']) }),
    m('h:G5_ h:r', { chords: c([0, 'A7']) }),
    newMeasure({ section: 'Tag', time: '2/4', chords: c([0, 'D']) }),
    m('q:A4 e:B4 e:C5', { chords: c([0, 'G']) }),
    m('w:D5', { time: '4/4', end: 'final', marks: ['D.C. al Fine'], chords: c([0, 'D']) }),
  ],
};

// Sections that start mid-line: with a chord on beat 1, under an ending bracket, before high notes and slurs, without chords.
export const tags = {
  id: 'd', title: '段落標籤測試', subtitle: '', credits: '', key: 'G', time: '4/4', tempo: null, source: 'blank',
  measures: [
    m('q:G4 q:A4 q:B4 q:C5', { section: 'I', chords: c([0, 'G']) }),
    m('q:G4 q:A4 q:B4 q:C5', { section: 'V1', chords: c([0, 'Cmaj7']) }),
    m('q:D5 q:E5 h:D5', { start: 'repeat' }),
    m('q:G5( q:B5 h:A5)', { section: 'PC', chords: c([0, 'Am7'], [2, 'D']) }),
    m('w:B4', { ending: 1, end: 'repeat', section: 'Tag', chords: c([0, 'G']), newSystem: true }),
    m('w:A5~', { ending: 2, section: 'C', chords: c([0, 'D']), marks: ['Fine'] }),
    m('h:A5_ h:G4'),
    m('q:C6 q:B5 h:G5', { section: 'B' }),
    m('q:E5( q:F#5 h:G5)', { section: 'O', newSystem: true }, 0),
    m('h:F#5~ h:F#5', { section: 'V2', end: 'final' }, 0),
  ],
};

export const compound = {
  id: 'b', title: '六八拍測試', subtitle: '', credits: '', key: 'E', time: '6/8', tempo: 60, source: 'blank',
  measures: [
    m('e:B4_', { section: 'I' }, 0),
    m('e:E4 e:F#4 e:G#4 q:B4 e:C#5', { section: 'V', chords: c([0, 'E'], [1.5, 'B/D#']) }, 3),
    m('q.:B4 e:A4 s:G#4 s:A4 e:B4', { chords: c([0, 'C#m7']) }, 3),
    m('q.:C#5~ q:C#5_ e:D5', { chords: c([0, 'A']) }, 3),
    m('h.:B4', { chords: c([0, 'B7']) }, 3),
    m('e:G#4 e:G#4 e:G#4 e:A4 e:B4 e:C#5', { section: 'PC' }),
    m('q:D#5 e:r q.:E5~', {}),
    m('h.:E5', { end: 'final' }, 0),
  ],
};

// Awkward input: dense text, ties and slurs across lines, wrong beat counts, empty measures, many pages.
const dense = () => m('s:C4 s:D4 s:E4 s:F4 s:G4 s:A4 s:B4 s:C5 s:D5 s:E5 s:F5 s:G5 s:A5 s:G5 s:F5 s:E5', { chords: c([0, 'Cmaj7'], [0.25, 'Dm7b5/Ab'], [1.5, 'G7sus4'], [3.75, 'Am7']) });
export const stress = {
  id: 'c', title: '一個非常非常長的標題用來確認不會超出頁面邊界的測試旋律名稱', subtitle: '', credits: '', key: 'F#', time: '4/4', tempo: null, source: 'blank',
  measures: [
    dense(),
    m('h:C#5 h:D#5(~', { section: 'V1' }),
    m('h:D#5 h:G#3)', { newSystem: true }),
    m('q:C4 q:C4 q:C4 q:C4 q:C4 q:C4 q:C4', { section: 'C1' }),
    newMeasure({}),
    m('q:C#4', {}),
    m('e3:C6 e3:r e3:C6 q:F#3 h.:E#4', { start: 'repeat' }),
    m('w:B#4~', { end: 'repeat' }),
    ...Array.from({ length: 48 }, (_, i) => m('q:F#4 e:G#4 e:A#4 q.:B4 e:C#5', { section: i % 8 ? null : ['V2', 'C2', 'B', 'O'][(i / 8) % 4], chords: c([0, 'F#'], [2, 'B/D#']) }, 2)),
  ],
};

// Made-up header and footer texts.
export const credited = {
  ...song, title: '恩典之歌測試', titleEn: 'A Made-up Test Song', subtitle: '（測試經文 1:1）', lyricist: '王測試', composer: '李範例',
  translator: 'Cy Demo', copyright: 'Copyright 2012 Example Music / BMI. CCLI #0000000', credits: '',
};
export const partly = { ...compound, lyricist: '王測試', composer: '王測試', credits: '詞曲：王測試  編曲：陳假名' };
export const longNames = {
  ...credited, title: '一個非常非常長的標題用來確認不會超出頁面邊界的測試旋律名稱',
  titleEn: 'A Very Long Made-up English Title That Goes On And On To Check That Nothing Leaves The Page Or Collides With Anything Else',
  lyricist: 'Alexandra Example-Sampleson, Bartholomew Placeholder, 王測試, 李範例', composer: 'Christopher Demonstration and the Imaginary Worship Collective of Nowhere',
  translator: 'Dorothea Fictional-Translator & Evangeline Notarealperson', credits: 'Arranged by Fictional Arranger',
  copyright: 'Copyright 2012 Example Music Publishing (Admin. by Imaginary Rights Management) / BMI, Another Invented Company Ltd. All rights reserved. Used by permission. International copyright secured. CCLI Song #0000000',
  measures: [...stress.measures],
};
