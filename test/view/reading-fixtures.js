// Made-up songs that are hard to fit on a phone. Lyrics are placeholder syllables.
import { newMeasure } from '../../src/core/score.js';
import { notes } from './fixtures.js';

const m = (text, extra = {}, verses = 1) => newMeasure({ notes: notes(text, verses), ...extra });
const c = (...list) => list.map(([at, text]) => ({ at, text }));
const base = { id: 'r', title: '看譜測試', subtitle: '', credits: '', time: '4/4', tempo: 80, source: 'blank' };
const sixteen = 's:C#5_ s:D5 s:E5 s:F#5 s:E5 s:D5 s:C#5 s:B4 s:A4 s:B4 s:C#5 s:D5 s:E5 s:D5 s:C#5 s:B4';
const long = c([0, 'F#m7b5/C#'], [1, 'G#m7b5/D'], [2, 'C#7sus4/G#'], [3, 'F#m7b5/C#']);

// A pickup, long chords before section tags, a dense bar, tags mid-line, key and time changes, endings and marks.
export const crowded = {
  ...base, key: 'E',
  measures: [
    m('q:B4', {}, 3),
    m('q:E5 q:D#5 q:C#5 q:B4', { section: 'V1', chords: c([0, 'E'], [2, 'G#m7b5/D']) }, 3),
    m('q:A4 q:G#4 h:C#5~', { chords: c([3.5, 'F#m7b5/C#']) }, 3),
    m(sixteen, { section: 'PC', chords: long }, 2),
    m('q:F#4 q:G#4 q:A4 q:B4', { chords: c([3, 'C#m7b5/G']) }),
    m('w:A5', { section: 'C', start: 'repeat', chords: c([0, 'A']) }),
    m('h:G#5 h:B5', { ending: 1, end: 'repeat' }),
    m('h:C#6 h:A3', { ending: 2, section: 'B', key: 'F', marks: ['Fine'], chords: c([0, 'Bbmaj7']) }),
    m('q:F4 q:A4 q:C5 q:F5', { section: 'Tag', key: 'Db', chords: c([0, 'Db']) }),
    m('q:Db5( q:C5)', { time: '2/4', section: 'V2' }),
    m('q:Ab4 q:Ab4', { marks: ['D.C. al Fine'], end: 'final' }),
  ],
};

// One bar that no phone line can hold: every note with its own chord and long syllables.
export const huge = {
  ...base, key: 'D',
  measures: [
    m('q:D4 q:E4 q:F#4 q:G4', { section: 'V' }),
    m(sixteen, { section: 'C', chords: c(...Array.from({ length: 16 }, (_, i) => [i / 4, 'F#m7b5/C#'])) }, 2),
    m('w:D5', { end: 'final' }),
  ],
};

export const oneBar = { ...base, key: 'C', measures: [m('w:C5', { end: 'final' })] };
export const empty = { ...base, key: 'G', measures: Array.from({ length: 4 }, () => newMeasure({})) };
