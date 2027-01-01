import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { toMscx, toMscz, fromMscx, fromMscz, mergeEdited } from '../../src/core/mscz.js';
import { zip, crc32 } from '../../src/core/zip.js';
import { zipEntries, decodeText } from '../../src/import/unzip.js';
import { newNote, newMeasure, blankScore, fillRests } from '../../src/core/score.js';

const n = (step, d = 'q', extra = {}) => newNote({ p: { step, alter: 0, oct: 4 }, d, ...extra });
const p = (step, alter, oct, d = 'q', extra = {}) => newNote({ p: { step, alter, oct }, d, ...extra });
const triplet = (step, d = 'e', extra = {}) => n(step, d, { tuplet: 3, ...extra });
const strip = s => {
  const { id, source, ...rest } = s;
  return {
    ...rest,
    measures: s.measures.map(({ id: mid, src, warnings, ...m }) => ({
      ...m,
      notes: m.notes.map(({ id: nid, ...x }) => x),
    })),
  };
};

// Made-up score exercising every musical feature required by the spec.
const fullSample = {
  ...blankScore({
    title: 'A <Test> & "Song"',
    subtitle: 'Ps 1:1',
    lyricist: '王測試',
    composer: 'Bo & <Example>',
    translator: 'Cy Demo',
    copyright: 'Copyright 2026 Example Music',
    key: 'Bb',
    time: '4/4',
    tempo: 72,
  }),
  measures: [
    // Pickup measure with 2 verses, section mark, unparseable chord (N.C.)
    newMeasure({
      section: 'V1',
      chords: [{ at: 0, text: 'N.C.' }],
      notes: [p('F', 0, 4, 'q', { lyrics: ['安', '靜'] })],
    }),
    // Repeat start, chords on/between notes, slash/bracket/bass-only chords, triplets, dots, slur across barline, tie across barline, marks
    newMeasure({
      start: 'repeat',
      marks: ['Fine'],
      chords: [
        { at: 0, text: 'Bbmaj7' },
        { at: 0.5, text: '(F/A)' },
        { at: 2, text: 'C#m7b5' },
        { at: 3, text: '/G#' },
        { at: 3.5, text: 'G+/A' },
      ],
      notes: [
        triplet('B'), triplet('C'), triplet('D'),
        n('E', 'e', { dots: 1, slurStart: true }),
        n('F', 's'),
        n('G', 't'),
        n('A', 't'),
        n('B', 's', { slurEnd: true }),
        n('B', 'e', { slurStart: true }),
        n('C', 'q', { tie: true }),
      ],
    }),
    // Tie & slur land from previous bar; 1st ending with repeat, slash beat, rest, mixed quarter+eighth triplet
    newMeasure({
      ending: 1,
      end: 'repeat',
      notes: [
        n('C', 'q', { slurEnd: true }),
        newNote({ slash: true, d: 'q' }),
        newNote({ d: 'q' }),
        triplet('D', 'q'), triplet('E', 'e'),
      ],
    }),
    // 2nd ending, double barline, key & time change, line break, double-dotted note, ♯ chord, custom mark
    newMeasure({
      ending: 2,
      end: 'double',
      key: 'D',
      time: '3/4',
      newSystem: true,
      marks: ['rit.'],
      chords: [{ at: 0, text: 'D#sus4' }, { at: 1.5, text: 'A/C#' }],
      notes: [p('F', 1, 5, 'h', { dots: 1 })],
    }),
    // Final barline, unmapped section kept, rests, D.C. al Fine jump
    newMeasure({
      end: 'final',
      section: 'Solo',
      marks: ['D.C. al Fine'],
      notes: fillRests(3),
    }),
  ],
};

test('round trip through .mscz preserves all musical features', async () => {
  const mscx = toMscx(fullSample);
  assert.match(mscx, /<museScore version="4\.60">/);
  assert.doesNotMatch(mscx, /<eid>/);
  assert.match(mscx, /<lyricsOddFontFace>Noto Sans TC<\/lyricsOddFontFace>/);
  assert.match(mscx, /<hideInstrumentNameIfOneInstrument>1<\/hideInstrumentNameIfOneInstrument>/);
  assert.match(mscx, /<Measure len="1\/4"><irregular>1<\/irregular>/);
  assert.match(mscx, /<LayoutBreak><subtype>line<\/subtype><\/LayoutBreak>/);
  assert.match(mscx, /<location><fractions>1\/8<\/fractions><\/location>/);

  const bytes = toMscz(fullSample);
  const back = await fromMscz(bytes);
  assert.deepEqual(strip(back), strip(fullSample));
});

test('enharmonic pitch spelling octaves, ♭/♯ chords, chained ties, triplet rest, split bars, and ending on last measure', async () => {
  const score = {
    ...blankScore({ title: 'Edge Cases', key: 'C', time: '4/4', tempo: 96 }),
    measures: [
      newMeasure({
        chords: [{ at: 0, text: '(B♭/D)' }, { at: 1, text: 'C(add9)' }, { at: 2, text: 'D♯m7' }, { at: 3, text: '(C(add9)/E)' }],
        notes: [
          p('C', -1, 5, 'q'), // Cb5 = MIDI 71
          p('B', 1, 3, 'q'),  // B#3 = MIDI 60
          p('F', -2, 4, 'q'), // Fbb4 = MIDI 63
          p('G', 2, 4, 'q', { tie: true }), // G##4 = MIDI 69, start of 3-note tie chain across barline
        ],
      }),
      newMeasure({
        ending: 1,
        end: 'repeat',
        marks: ['Segno'],
        notes: [
          p('G', 2, 4, 'q', { tie: true }), // middle of tie chain
          p('G', 2, 4, 'q'),                // end of tie chain
          n('C', 'q', { dots: 2 }),
          n('D', 's'),
        ],
      }),
      // Split measure (2/4 inside 4/4, NOT irregular) with a rest inside a triplet
      newMeasure({
        notes: [
          triplet('E', 'e'),
          newNote({ d: 'e', tuplet: 3 }),
          triplet('F', 'e'),
          n('G', 'q'),
        ],
      }),
      // 2nd ending reaches the last measure of the score (Volta <prev> at end of last voice)
      newMeasure({
        ending: 2,
        marks: ['Coda', 'To Coda'],
        notes: [n('E', 'w')],
      }),
    ],
  };

  const mscx = toMscx(score);
  assert.match(mscx, /<pitch>71<\/pitch><tpc>7<\/tpc>/);
  assert.match(mscx, /<pitch>60<\/pitch><tpc>26<\/tpc>/);
  assert.match(mscx, /<Measure len="1\/2"><voice>/); // split bar has len="1/2" and no <irregular>
  assert.match(mscx, /<Spanner type="Volta"><prev><location><fractions>-1\/1<\/fractions><\/location><\/prev><\/Spanner>/);

  const back = await fromMscz(toMscz(score));
  assert.deepEqual(back.measures[0].notes.map(x => x.p), [
    { step: 'C', alter: -1, oct: 5 },
    { step: 'B', alter: 1, oct: 3 },
    { step: 'F', alter: -2, oct: 4 },
    { step: 'G', alter: 2, oct: 4 },
  ]);
  // ♭/♯ spelling comes back unchanged in meaning (♭ -> b, ♯ -> #), brackets kept
  assert.deepEqual(back.measures[0].chords, [
    { at: 0, text: '(Bb/D)' },
    { at: 1, text: 'C(add9)' },
    { at: 2, text: 'D#m7' },
    { at: 3, text: '(C(add9)/E)' },
  ]);
  assert.equal(back.measures[0].notes[3].tie, true);
  assert.equal(back.measures[1].notes[0].tie, true);
  assert.equal(back.measures[1].notes[1].tie, false);
  assert.equal(back.measures[1].notes[2].dots, 2);
  assert.equal(back.measures[1].ending, 1);
  assert.deepEqual(back.measures[2].notes.map(x => [x.p?.step ?? '-', x.d, x.tuplet]), [
    ['E', 'e', 3], ['-', 'e', 3], ['F', 'e', 3], ['G', 'q', null],
  ]);
  assert.equal(back.measures[3].ending, 2);
  assert.deepEqual(back.measures[1].marks, ['Segno']);
  assert.deepEqual(back.measures[3].marks, ['Coda', 'To Coda']);
});

test('reading a hand-written MuseScore file with eid, measure rest, chord, 2nd voice, grace notes, markup, older Harmony', () => {
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<museScore version="4.60">
  <Score>
    <eid>root_eid</eid>
    <Division>480</Division>
    <metaTag name="workTitle">Old Title</metaTag>
    <metaTag name="copyright">CCLI 000</metaTag>
    <Staff id="1">
      <VBox>
        <eid>vbox_1</eid>
        <Text><style>title</style><text><b>New</b> <font size="14"/>Title</text></Text>
        <Text><style>composer</style><text><font face="Noto Sans TC"/>李<i>範例</i></text></Text>
      </VBox>
      <Measure>
        <eid>m1</eid>
        <voice>
          <KeySig><eid>ks1</eid><concertKey>1</concertKey></KeySig>
          <TimeSig><eid>ts1</eid><sigN>4</sigN><sigD>4</sigD></TimeSig>
          <RehearsalMark><text><b>Verse 2</b></text></RehearsalMark>
          <Harmony><root>17</root><name>m7</name><base>15</base></Harmony>
          <Chord><eid>g1</eid><durationType>eighth</durationType><acciaccatura/><Note><pitch>72</pitch><tpc>14</tpc></Note></Chord>
          <Chord><eid>g2</eid><durationType>16th</durationType><grace16/><Note><pitch>74</pitch><tpc>16</tpc></Note></Chord>
          <Beam id="1"><eid>b1</eid></Beam>
          <Chord>
            <eid>c1</eid>
            <StemDirection>up</StemDirection>
            <durationType>quarter</durationType>
            <Lyrics><text><font size="11"/>哈<b>利</b></text></Lyrics>
            <Note><eid>n1</eid><pitch>64</pitch><tpc>18</tpc></Note>
            <Note><eid>n2</eid><Accidental><subtype>accidentalSharp</subtype></Accidental><pitch>67</pitch><tpc>15</tpc></Note>
          </Chord>
          <location><fractions>1/8</fractions></location>
          <Harmony><root>15</root></Harmony>
          <location><fractions>-1/8</fractions></location>
          <Tuplet><normalNotes>4</normalNotes><actualNotes>5</actualNotes><baseNote>16th</baseNote></Tuplet>
          <Chord><durationType>16th</durationType><Note><pitch>69</pitch><tpc>17</tpc></Note></Chord>
          <Chord><durationType>16th</durationType><Note><pitch>71</pitch><tpc>19</tpc></Note></Chord>
          <Chord><durationType>16th</durationType><Note><pitch>72</pitch><tpc>14</tpc></Note></Chord>
          <Chord><durationType>16th</durationType><Note><pitch>74</pitch><tpc>16</tpc></Note></Chord>
          <Chord><durationType>16th</durationType><Note><pitch>76</pitch><tpc>18</tpc></Note></Chord>
          <endTuplet/>
          <Rest><eid>r1</eid><durationType>half</durationType></Rest>
        </voice>
        <voice>
          <Chord><durationType>whole</durationType><Note><pitch>55</pitch><tpc>15</tpc></Note></Chord>
        </voice>
      </Measure>
      <Measure>
        <voice>
          <Rest><eid>mr1</eid><durationType>measure</durationType><duration>4/4</duration></Rest>
        </voice>
      </Measure>
    </Staff>
    <Staff id="2">
      <Measure><voice><Rest><durationType>measure</durationType><duration>4/4</duration></Rest></voice></Measure>
    </Staff>
  </Score>
</museScore>`;

  const s = fromMscx(xml);
  assert.equal(s.title, 'New Title');
  assert.equal(s.composer, '李範例');
  assert.equal(s.copyright, 'CCLI 000');
  assert.equal(s.key, 'G');
  assert.equal(s.time, '4/4');

  const m0 = s.measures[0];
  assert.equal(m0.section, 'V2');
  assert.deepEqual(m0.chords, [{ at: 0, text: 'Am7/G' }, { at: 1.5, text: 'G' }]);
  // Highest note G4 kept from [E4, G4]; grace notes dropped; 5-tuplet kept as 5 16ths; half rest kept
  assert.deepEqual(m0.notes[0].p, { step: 'G', alter: 0, oct: 4 });
  assert.deepEqual(m0.notes[0].lyrics, ['哈利']);
  assert.equal(m0.notes.length, 7);
  assert.deepEqual(m0.notes.slice(1, 6).map(x => [x.p.step, x.d, x.tuplet]), [
    ['A', 's', null], ['B', 's', null], ['C', 's', null], ['D', 's', null], ['E', 's', null],
  ]);
  assert.equal(m0.notes[6].p, null);
  assert.equal(m0.notes[6].d, 'h');

  // Warnings: grace notes, chord of notes, unsupported tuplet, second voice, second staff
  assert.ok(m0.warnings.some(w => /grace/i.test(w)));
  assert.ok(!m0.warnings.some(w => /chord/i.test(w))); // every note of a chord is kept
  assert.ok(m0.notes.some(n => n.lower?.length));
  assert.ok(m0.warnings.some(w => /tuplet/i.test(w)));
  assert.ok(m0.warnings.some(w => /voice/i.test(w)));
  assert.ok(m0.warnings.some(w => /staff/i.test(w)));

  // Whole-measure rest expanded via fillRests(4) -> single whole rest
  assert.equal(s.measures[1].notes.length, 1);
  assert.equal(s.measures[1].notes[0].p, null);
  assert.equal(s.measures[1].notes[0].d, 'w');
});

test('fromMscz picks root .mscx from container.xml and ignores Excerpts/', async () => {
  const enc = new TextEncoder();
  const rootScore = toMscx(blankScore({ title: 'Root Score', key: 'F', time: '3/4', measures: 1 }));
  const excerptScore = toMscx(blankScore({ title: 'Excerpt Score', key: 'G', time: '4/4', measures: 1 }));
  const container = `<container><rootfiles>
    <rootfile full-path="score_style.mss"/>
    <rootfile full-path="Excerpts/0/0.mscx"/>
    <rootfile full-path="main.mscx"/>
  </rootfiles></container>`;

  const bytes = zip([
    { name: 'META-INF/container.xml', data: enc.encode(container) },
    { name: 'Excerpts/0/0.mscx', data: enc.encode(excerptScore) },
    { name: 'main.mscx', data: enc.encode(rootScore) },
  ]);

  const s = await fromMscz(bytes);
  assert.equal(s.title, 'Root Score');
  assert.equal(s.key, 'F');
});

test('zip writer writes valid CRC-32, UTF-8 names, and zipEntries reads it back', async () => {
  const enc = new TextEncoder();
  assert.equal(crc32(enc.encode('123456789')), 0xcbf43926);
  assert.equal(crc32(new Uint8Array(0)), 0x00000000);

  const payload = enc.encode('你好，世界！');
  const expectedCrc = crc32(payload);
  const archive = zip([
    { name: '中文/樂譜.mscx', data: payload },
    { name: 'META-INF/container.xml', data: enc.encode('<container/>') },
  ]);

  // Verify CRC-32 stored in local file header (offset 14)
  const view = new DataView(archive.buffer, archive.byteOffset, archive.byteLength);
  assert.equal(view.getUint32(0, true), 0x04034b50);
  assert.equal(view.getUint16(6, true) & 0x0800, 0x0800);
  assert.equal(view.getUint32(14, true), expectedCrc);

  const entries = zipEntries(archive);
  assert.deepEqual([...entries.keys()], ['中文/樂譜.mscx', 'META-INF/container.xml']);
  assert.equal(decodeText(await entries.get('中文/樂譜.mscx')()), '你好，世界！');
  assert.equal(decodeText(await entries.get('META-INF/container.xml')()), '<container/>');
});

test('mergeEdited: nothing musical changed is deep-equal to before, pure, preserves MuseScore omissions', async () => {
  const m0 = newMeasure({
    id: 'm0', src: { page: 0, x0: 10, y0: 20, x1: 100, y1: 80 }, warnings: ['keep me'],
    section: 'V1', chords: [{ at: 0, text: 'D♯sus4' }],
    notes: [p('D', 0, 4, 'h', { id: 'n0' }), p('E', 0, 4, 'h', { id: 'n1' })],
  });
  const m1 = newMeasure({
    id: 'm1', src: { page: 0, x0: 100, y0: 20, x1: 200, y1: 80 }, warnings: [],
    end: 'final',
    notes: [p('F', 1, 4, 'w', { id: 'n2' })],
  });
  const before = {
    ...blankScore({
      id: 'song-1', title: '原歌名', subtitle: '副標', credits: '詞曲：某人', titleEn: 'Original En',
      lyricist: '王作詞', composer: '李作曲', translator: '陳翻譯', copyright: '© 2026',
      key: 'D', time: '4/4', tempo: 72,
    }),
    source: 'jianpu',
    originalKey: 'C',
    order: ['V1', 'C'],
    review: [{ id: 'r1', mid: 'm0', why: '音高不同', program: [], ai: null }],
    okBeats: ['m0:4'],
    measures: [m0, m1],
  };

  // Simulate MuseScore round trip where MuseScore omits the final BarLine and turns ♯ into #
  const rawAfter = await fromMscz(toMscz(before));
  rawAfter.measures[1].end = null;

  const beforeSnap = structuredClone(before);
  const afterSnap = structuredClone(rawAfter);

  const merged = mergeEdited(before, rawAfter);
  assert.deepEqual(merged, before);
  assert.deepEqual(before, beforeSnap);
  assert.deepEqual(rawAfter, afterSnap);
});

test('mergeEdited: changed note, inserted measure, deleted measure, metadata rules', () => {
  const mk = (id, step, warn = []) => newMeasure({
    id, src: { page: 0, x0: 0, y0: 0, x1: 50, y1: 50 }, warnings: warn,
    notes: [n(step, 'w', { id: `note-${id}` })],
  });
  const before = {
    ...blankScore({
      id: 's1', title: 'Old Title', subtitle: 'Old Sub', lyricist: 'Old Lyr', composer: 'Old Comp',
      translator: 'Old Trans', copyright: 'Old Copy', credits: 'Legacy', titleEn: 'En', key: 'C', time: '4/4', tempo: 80,
    }),
    source: 'staff',
    originalKey: 'G',
    order: ['V1'],
    review: [
      { id: 'r0', mid: 'b0', why: 'w0', program: [], ai: null },
      { id: 'r2', mid: 'b2', why: 'w2', program: [], ai: null },
    ],
    okBeats: ['b0:4', 'b2:4'],
    measures: [mk('b0', 'C', ['keep']), mk('b1', 'D', ['drop-on-edit']), mk('b2', 'E', ['gone']), mk('b3', 'F', ['stay'])],
  };

  // Edit b1's note (D -> A), delete b2, insert a new measure (G) between b1 and b3, change title, empty subtitle
  const after = {
    ...blankScore({
      id: 'ms-id', title: 'New Title', subtitle: '', lyricist: '', composer: 'New Comp',
      translator: 'Ignored Trans', copyright: '', key: 'C', time: '4/4', tempo: 92,
    }),
    source: 'musescore',
    measures: [
      newMeasure({ notes: [n('C', 'w')] }),            // unchanged b0
      newMeasure({ notes: [n('A', 'w')] }),            // edited b1 (D -> A)
      newMeasure({ notes: [n('G', 'w')] }),            // inserted new measure
      newMeasure({ notes: [n('F', 'w')] }),            // unchanged b3 (b2 was deleted)
    ],
  };

  const merged = mergeEdited(before, after);
  assert.equal(merged.id, 's1');
  assert.equal(merged.source, 'staff');
  assert.equal(merged.originalKey, 'G');
  assert.deepEqual(merged.order, ['V1']);
  assert.equal(merged.credits, 'Legacy');
  assert.equal(merged.titleEn, 'En');
  assert.equal(merged.translator, 'Old Trans');
  assert.equal(merged.title, 'New Title');
  assert.equal(merged.subtitle, 'Old Sub');
  assert.equal(merged.lyricist, 'Old Lyr');
  assert.equal(merged.composer, 'New Comp');
  assert.equal(merged.copyright, 'Old Copy');
  assert.equal(merged.tempo, 92);

  // Measure 0 (unchanged): keeps id, src, warnings, note id
  assert.equal(merged.measures[0].id, 'b0');
  assert.deepEqual(merged.measures[0].src, before.measures[0].src);
  assert.deepEqual(merged.measures[0].warnings, ['keep']);
  assert.equal(merged.measures[0].notes[0].id, 'note-b0');

  // Measure 1 (edited note): keeps b1 id & src, drops warnings
  assert.equal(merged.measures[1].id, 'b1');
  assert.deepEqual(merged.measures[1].src, before.measures[1].src);
  assert.deepEqual(merged.measures[1].warnings, []);
  assert.equal(merged.measures[1].notes[0].p.step, 'A');

  // Measure 2 (paired in gap with b2? Wait: b1 & b2 were in the gap with edited-b1 & new-G!)
  // Test explicit pure insertion and pure deletion separately below as well.
  assert.equal(merged.measures[3].id, 'b3');
  assert.deepEqual(merged.measures[3].warnings, ['stay']);
  assert.equal(merged.measures[3].notes[0].id, 'note-b3');
});

test('mergeEdited: pure insertion gets new id and src null; pure deletion drops review and okBeats', () => {
  const mk = (id, step, warn = []) => newMeasure({
    id, src: { page: 0, x0: 1, y0: 2, x1: 3, y1: 4 }, warnings: warn,
    notes: [n(step, 'w', { id: `n-${id}` })],
  });
  const before = {
    ...blankScore({ id: 's2', key: 'C', time: '4/4', tempo: 72 }),
    review: [
      { id: 'r0', mid: 'm0', why: 'a', program: [], ai: null },
      { id: 'r1', mid: 'm1', why: 'b', program: [], ai: null },
      { id: 'r2', mid: 'm2', why: 'c', program: [], ai: null },
    ],
    okBeats: ['m0:4', 'm1:4', 'm2:4'],
    measures: [mk('m0', 'C', ['w0']), mk('m1', 'D', ['w1']), mk('m2', 'E', ['w2'])],
  };

  // Pure insertion between m0 and m1
  const inserted = mergeEdited(before, {
    ...blankScore({ key: 'C', time: '4/4', tempo: null }),
    measures: [
      newMeasure({ notes: [n('C', 'w')] }),
      newMeasure({ notes: [n('G', 'w')] }),
      newMeasure({ notes: [n('D', 'w')] }),
      newMeasure({ notes: [n('E', 'w')] }),
    ],
  });
  assert.equal(inserted.tempo, 72); // unchanged tempo kept when after.tempo is null
  assert.equal(inserted.measures[0].id, 'm0');
  assert.notEqual(inserted.measures[1].id, 'm0');
  assert.notEqual(inserted.measures[1].id, 'm1');
  assert.equal(inserted.measures[1].src, null);
  assert.equal(inserted.measures[2].id, 'm1');
  assert.equal(inserted.measures[2].notes[0].id, 'n-m1');
  assert.equal(inserted.measures[3].id, 'm2');

  // Pure deletion of m1
  const deleted = mergeEdited(before, {
    ...blankScore({ key: 'C', time: '4/4', tempo: 72 }),
    measures: [
      newMeasure({ notes: [n('C', 'w')] }),
      newMeasure({ notes: [n('E', 'w')] }),
    ],
  });
  assert.deepEqual(deleted.measures.map(m => m.id), ['m0', 'm2']);
  assert.deepEqual(deleted.review.map(r => r.mid), ['m0', 'm2']);
  assert.deepEqual(deleted.okBeats, ['m0:4', 'm2:4']);
});

test('broken .mscx and .mscz files throw the Traditional Chinese error with cause', async () => {
  const expected = '這個 MuseScore 檔案不完整或已損壞，請重新匯出後再試';
  for (const [text, why] of [
    ['<museScore><Score>', /invalid XML/],
    ['<museScore></Score>', /invalid XML/],
    ['<html></html>', /MuseScore/],
    ['<museScore></museScore>', /Score/],
    ['<museScore><Score></Score></museScore>', /staff/],
  ]) {
    assert.throws(() => fromMscx(text), e => e.message === expected && why.test(e.cause?.message));
  }

  // Not a zip
  await assert.rejects(fromMscz(new Uint8Array(40)), e => e.message === expected && !!e.cause);

  // Valid zip with only an excerpt (never read Excerpts/)
  const enc = new TextEncoder();
  const excerptOnly = zip([
    { name: 'META-INF/container.xml', data: enc.encode('<container><rootfiles><rootfile full-path="Excerpts/0/0.mscx"/></rootfiles></container>') },
    { name: 'Excerpts/0/0.mscx', data: enc.encode(toMscx(blankScore())) },
  ]);
  await assert.rejects(fromMscz(excerptOnly), e => e.message === expected && /no root \.mscx/.test(e.cause?.message));

  // Valid zip with broken XML inside score.mscx
  const badXmlZip = zip([
    { name: 'META-INF/container.xml', data: enc.encode('<container><rootfiles><rootfile full-path="score.mscx"/></rootfiles></container>') },
    { name: 'score.mscx', data: enc.encode('<museScore><broken>') },
  ]);
  await assert.rejects(fromMscz(badXmlZip), e => e.message === expected && /invalid XML/.test(e.cause?.message));
});

test('MuseScore 4.80 saved file: ties, slurs, endings and mergeEdited preserve every measure id', () => {
  const xml = readFileSync(new URL('./musescore-saved.mscx', import.meta.url), 'utf8');
  const parsed = fromMscx(xml);

  const original = {
    ...blankScore({
      id: 'orig-song',
      title: '測試歌',
      subtitle: '副題',
      lyricist: '甲',
      composer: '乙',
      copyright: '(c) none',
      key: 'Bb',
      time: '4/4',
      tempo: 72,
    }),
    measures: [
      newMeasure({
        id: 'orig-0',
        src: { page: 0, x0: 0, y0: 0, x1: 50, y1: 50 },
        notes: [p('F', 0, 4, 'q')],
      }),
      newMeasure({
        id: 'orig-1',
        src: { page: 0, x0: 50, y0: 0, x1: 150, y1: 50 },
        newSystem: true,
        start: 'repeat',
        section: 'V1',
        chords: [
          { at: 0, text: 'Bb' },
          { at: 1.5, text: 'F/A' },
          { at: 2, text: 'Gm7' },
          { at: 3, text: '/D' },
        ],
        notes: [
          p('B', -1, 4, 'q', { dots: 1, lyrics: ['平', '靜'] }),
          p('C', 0, 4, 'e', { lyrics: ['安'] }),
          p('E', -1, 5, 'q', { tie: true }),
          p('E', -1, 5, 'q', { slurStart: true }),
        ],
      }),
      newMeasure({
        id: 'orig-2',
        src: { page: 0, x0: 150, y0: 0, x1: 250, y1: 50 },
        chords: [{ at: 3.5, text: 'Ebmaj7(#11)' }],
        notes: [
          p('D', 0, 4, 'e', { tuplet: 3, slurEnd: true }),
          p('C', 0, 4, 'e', { tuplet: 3 }),
          p('D', 0, 4, 'e', { tuplet: 3 }),
          newNote({ d: 'q' }),
          newNote({ d: 'q', slash: true }),
          newNote({ d: 'q', slash: true }),
        ],
      }),
      newMeasure({
        id: 'orig-3',
        src: { page: 0, x0: 250, y0: 0, x1: 350, y1: 50 },
        ending: 1,
        end: 'repeat',
        marks: ['Fine'],
        notes: [
          p('F', 0, 4, 'h', { dots: 1 }),
          p('E', 0, 4, 'e'),
          p('F', 0, 4, 's'),
          p('G', 0, 4, 's'),
        ],
      }),
      newMeasure({
        id: 'orig-4',
        src: { page: 0, x0: 350, y0: 0, x1: 450, y1: 50 },
        ending: 2,
        end: 'double',
        notes: [p('F', 1, 4, 'w')],
      }),
      newMeasure({
        id: 'orig-5',
        src: { page: 0, x0: 450, y0: 0, x1: 550, y1: 50 },
        key: 'C',
        time: '3/4',
        section: 'C',
        notes: [
          p('C', 0, 4, 'h', { dots: 2 }),
          p('C', 0, 4, 'e'),
        ],
      }),
      newMeasure({
        id: 'orig-6',
        src: { page: 0, x0: 550, y0: 0, x1: 650, y1: 50 },
        end: 'final',
        notes: [newNote({ d: 'h', dots: 1 })],
      }),
    ],
  };

  assert.equal(parsed.measures.length, 7);
  assert.deepEqual(strip(parsed), strip(original));

  const merged = mergeEdited(original, parsed);
  assert.deepEqual(merged.measures.map(m => m.id), ['orig-0', 'orig-1', 'orig-2', 'orig-3', 'orig-4', 'orig-5', 'orig-6']);
  assert.deepEqual(merged, original);
});

test('MuseScore 4.80 ties, slurs and voltas: multi-measure volta, chord top-note tie, unknown ids and other staff/voice ignored', () => {
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<museScore version="4.80">
  <Score>
    <Division>480</Division>
    <Staff id="1">
      <Measure>
        <eid>m0</eid>
        <voice>
          <KeySig><concertKey>0</concertKey></KeySig>
          <TimeSig><sigN>4</sigN><sigD>4</sigD></TimeSig>
          <Chord>
            <eid>c0</eid>
            <durationType>half</durationType>
            <Note><eid>n0_low</eid><pitch>60</pitch><tpc>14</tpc></Note>
            <Note><eid>n0_top</eid><pitch>67</pitch><tpc>15</tpc></Note>
          </Chord>
          <Chord>
            <eid>c1</eid>
            <durationType>half</durationType>
            <Note>
              <eid>n1_low</eid>
              <Tie><startElement>n0_low</startElement><endElement>n1_low</endElement><track>0</track></Tie>
              <pitch>60</pitch><tpc>14</tpc>
            </Note>
            <Note>
              <eid>n1_top</eid>
              <Tie><startElement>n1_top</startElement><endElement>n2_top</endElement><track>0</track></Tie>
              <pitch>67</pitch><tpc>15</tpc>
            </Note>
          </Chord>
        </voice>
        <voice>
          <Chord><eid>v2_c0</eid><durationType>whole</durationType><Note><eid>v2_n0</eid><pitch>55</pitch><tpc>15</tpc></Note></Chord>
        </voice>
      </Measure>
      <Measure>
        <eid>m1</eid>
        <voice>
          <Chord>
            <eid>c2</eid>
            <durationType>half</durationType>
            <Note>
              <eid>n2_top</eid>
              <Tie><startElement>n2_top</startElement><endElement>no_such_note</endElement><track>0</track></Tie>
              <Tie><startElement>n2_top</startElement><endElement>v2_n0</endElement><track>0</track></Tie>
              <pitch>67</pitch><tpc>15</tpc>
            </Note>
          </Chord>
          <Chord>
            <eid>c3</eid>
            <durationType>half</durationType>
            <Note>
              <eid>n3</eid>
              <Tie><startElement>no_such_start</startElement><endElement>n3</endElement><track>0</track></Tie>
              <pitch>69</pitch><tpc>17</tpc>
            </Note>
          </Chord>
        </voice>
      </Measure>
      <Measure>
        <eid>m2</eid>
        <voice>
          <Chord><eid>c4</eid><durationType>whole</durationType><Note><eid>n4</eid><pitch>72</pitch><tpc>14</tpc></Note></Chord>
        </voice>
      </Measure>
    </Staff>
    <Staff id="2">
      <Measure>
        <eid>s2_m0</eid>
        <voice>
          <Chord><eid>s2_c0</eid><durationType>whole</durationType><Note><eid>s2_n0</eid><pitch>48</pitch><tpc>14</tpc></Note></Chord>
        </voice>
      </Measure>
    </Staff>
    <SpannerMap>
      <Slur><startElement>c0</startElement><endElement>missing_chord</endElement><track>0</track></Slur>
      <Slur><startElement>missing_chord</startElement><endElement>c1</endElement><track>0</track></Slur>
      <Slur><startElement>c2</startElement><endElement>v2_c0</endElement><track>0</track></Slur>
      <Slur><startElement>s2_c0</startElement><endElement>c3</endElement><track>4</track></Slur>
      <Volta><startElement>m0</startElement><endElement>m1</endElement><endings>1</endings><track>0</track></Volta>
      <Volta><startElement>m2</startElement><endElement>missing_measure</endElement><endings>2</endings><track>0</track></Volta>
      <Volta><startElement>s2_m0</startElement><endElement>m2</endElement><endings>3</endings><track>4</track></Volta>
    </SpannerMap>
  </Score>
</museScore>`;

  const s = fromMscx(xml);
  assert.equal(s.measures.length, 3);
  // Multi-measure Volta covers m0 and m1 (both included); unknown & staff-2 Voltas ignored on m2
  assert.equal(s.measures[0].ending, 1);
  assert.equal(s.measures[1].ending, 1);
  assert.equal(s.measures[2].ending, null);

  // Chord 0's lower-note tie ignored; Chord 1's top-note tie (placed on start note) applied to n1_top -> n2_top
  assert.equal(s.measures[0].notes[0].tie, false);
  assert.equal(s.measures[0].notes[1].tie, true);
  // Ties to unknown id, voice 2, or from unknown id ignored
  assert.equal(s.measures[1].notes[0].tie, false);
  assert.equal(s.measures[1].notes[1].tie, false);

  // Every slur had an unknown, voice-2, or staff-2 endpoint: none left half-applied
  for (const m of s.measures) {
    for (const note of m.notes) {
      assert.equal(note.slurStart, false);
      assert.equal(note.slurEnd, false);
    }
  }
});

test('mergeEdited: key change preserves originalKey and drops review of measures with changed notes', () => {
  const mk = (id, step, chords = []) => newMeasure({
    id, src: { page: 0, x0: 0, y0: 0, x1: 50, y1: 50 }, chords,
    notes: [n(step, 'w', { id: `n-${id}` })],
  });
  const before = {
    ...blankScore({ id: 'k1', key: 'C', time: '4/4', tempo: 80 }),
    review: [
      { id: 'r0', mid: 'm0', why: 'a', program: [], ai: null },
      { id: 'r1', mid: 'm1', why: 'b', program: [], ai: null },
      { id: 'r2', mid: 'm2', why: 'c', program: [], ai: null },
    ],
    measures: [mk('m0', 'C', [{ at: 0, text: 'C' }]), mk('m1', 'E'), mk('m2', 'G')],
  };

  // Without key change: m0 chords changed (notes same -> review kept), m1 notes changed (review dropped)
  const sameKey = mergeEdited(before, {
    ...blankScore({ key: 'C', time: '4/4', tempo: 80 }),
    measures: [
      newMeasure({ chords: [{ at: 0, text: 'Am' }], notes: [n('C', 'w')] }),
      newMeasure({ notes: [n('F', 'w')] }),
      newMeasure({ notes: [n('G', 'w')] }),
    ],
  });
  assert.equal(sameKey.originalKey, undefined);
  assert.deepEqual(sameKey.review.map(r => r.mid), ['m0', 'm2']);

  // Key changed from C to D (no prior originalKey) -> originalKey becomes C, changed notes drop review
  const changedKey = mergeEdited(before, {
    ...blankScore({ key: 'D', time: '4/4', tempo: 80 }),
    measures: [
      newMeasure({ notes: [n('D', 'w')] }),
      newMeasure({ notes: [p('F', 1, 4, 'w')] }),
      newMeasure({ notes: [n('A', 'w')] }),
    ],
  });
  assert.equal(changedKey.key, 'D');
  assert.equal(changedKey.originalKey, 'C');
  assert.deepEqual(changedKey.review, []);

  // Key changed again from D to E when originalKey is already C -> keeps C
  const changedAgain = mergeEdited({ ...before, key: 'D', originalKey: 'C' }, {
    ...blankScore({ key: 'E', time: '4/4', tempo: 80 }),
    measures: [mk('x0', 'C'), mk('x1', 'E'), mk('x2', 'G')],
  });
  assert.equal(changedAgain.key, 'E');
  assert.equal(changedAgain.originalKey, 'C');
});

test('lyricist: toMscx writes poet style; fromMscx reads poet, else lyricist, else metaTag and ignores unstyled VBox text', () => {
  const mscx = toMscx(blankScore({ title: 'T', lyricist: '作詞者', measures: 1 }));
  assert.match(mscx, /<Text><style>poet<\/style><text>作詞者<\/text><\/Text>/);
  assert.equal(fromMscx(mscx).lyricist, '作詞者');

  const wrap = (vbox, meta = '<metaTag name="lyricist">中繼詞</metaTag>') => `<?xml version="1.0" encoding="UTF-8"?>
<museScore version="4.80"><Score>${meta}<Staff id="1"><VBox>${vbox}</VBox><Measure><voice><Rest><durationType>whole</durationType></Rest></voice></Measure></Staff></Score></museScore>`;

  // VBox poet wins over metaTag and lyricist
  assert.equal(fromMscx(wrap('<Text><style>poet</style><text>新版詞</text></Text><Text><style>lyricist</style><text>舊版詞</text></Text>')).lyricist, '新版詞');
  // VBox lyricist wins over metaTag when poet is absent
  assert.equal(fromMscx(wrap('<Text><style>lyricist</style><text>舊版詞</text></Text>')).lyricist, '舊版詞');
  // Unstyled VBox Text is ignored, falling back to metaTag
  assert.equal(fromMscx(wrap('<Text><text>無樣式</text></Text>')).lyricist, '中繼詞');
});

test('alignMeasures: prefers measures with matching section/endings/marks over identical-note neighbours', () => {
  const mk = (id, extra) => newMeasure({ id, src: { page: 0, x0: 0, y0: 0, x1: 40, y1: 40 }, notes: [n('C', 'w')], ...extra });
  const before = {
    ...blankScore({ id: 'a1', key: 'C', time: '4/4' }),
    review: [
      { id: 'r0', mid: 'm-v1', why: 'w0', program: [], ai: null },
      { id: 'r1', mid: 'm-c', why: 'w1', program: [], ai: null },
    ],
    measures: [
      mk('m-v1', { section: 'V1' }),
      mk('m-c', { section: 'C', marks: ['Fine'] }),
    ],
  };
  // Delete m-v1, leaving the C measure whose notes are identical to m-v1
  const after = {
    ...blankScore({ key: 'C', time: '4/4' }),
    measures: [newMeasure({ section: 'C', marks: ['Fine'], notes: [n('C', 'w')] })],
  };
  const merged = mergeEdited(before, after);
  assert.deepEqual(merged.measures.map(m => m.id), ['m-c']);
  assert.deepEqual(merged.review.map(r => r.mid), ['m-c']);
});

test('toMscx: never writes one-sided Slur spanners when a rest carries slurStart or slurEnd', () => {
  const score = {
    ...blankScore({ key: 'C', time: '4/4' }),
    measures: [
      newMeasure({
        notes: [
          newNote({ d: 'q', slurStart: true }),        // rest with slurStart
          n('C', 'q', { slurEnd: true }),              // chord with slurEnd paired to nothing
          n('D', 'q', { slurStart: true }),            // chord with slurStart
          newNote({ d: 'q', slurEnd: true }),          // rest with slurEnd
        ],
      }),
      newMeasure({
        notes: [
          n('E', 'h', { slurStart: true }),
          n('F', 'h', { slurEnd: true }),
        ],
      }),
    ],
  };
  const xml = toMscx(score);
  const nextCount = (xml.match(/<Spanner type="Slur"><Slur><\/Slur><next>/g) ?? []).length;
  const prevCount = (xml.match(/<Spanner type="Slur"><prev>/g) ?? []).length;
  assert.equal(nextCount, prevCount);
  assert.equal(nextCount, 1); // only the valid E->F slur (D had no chord slurEnd)
  const back = fromMscx(xml);
  assert.equal(back.measures[0].notes.some(x => x.slurStart || x.slurEnd), false);
  assert.equal(back.measures[1].notes[0].slurStart, true);
  assert.equal(back.measures[1].notes[1].slurEnd, true);
});

test('fromMscx: rejects out-of-bounds TimeSig, durations, len, gaps, dots, lyrics no and tuplets with friendly error', () => {
  const expected = '這個 MuseScore 檔案不完整或已損壞，請重新匯出後再試';
  const doc = body => `<?xml version="1.0" encoding="UTF-8"?><museScore version="4.80"><Score><Staff id="1">${body}</Staff></Score></museScore>`;
  const badCases = [
    // TimeSig out of 1..64 or non-integer
    doc('<Measure><voice><TimeSig><sigN>0</sigN><sigD>4</sigD></TimeSig></voice></Measure>'),
    doc('<Measure><voice><TimeSig><sigN>65</sigN><sigD>4</sigD></TimeSig></voice></Measure>'),
    doc('<Measure><voice><TimeSig><sigN>4</sigN><sigD>65</sigD></TimeSig></voice></Measure>'),
    doc('<Measure><voice><TimeSig><sigN>3.5</sigN><sigD>4</sigD></TimeSig></voice></Measure>'),
    // Measure len out of bounds
    doc('<Measure len="65/1"><voice><Rest><durationType>measure</durationType></Rest></voice></Measure>'),
    doc('<Measure len="0/4"><voice><Rest><durationType>quarter</durationType></Rest></voice></Measure>'),
    doc('<Measure len="bad"><voice><Rest><durationType>quarter</durationType></Rest></voice></Measure>'),
    // Measure rest > 64 whole notes
    doc('<Measure><voice><Rest><durationType>measure</durationType><duration>1000000/1</duration></Rest></voice></Measure>'),
    // Location / gap > 64 whole notes
    doc('<Measure><voice><location><fractions>100/1</fractions></location><Rest><durationType>quarter</durationType></Rest></voice></Measure>'),
    doc(`<Measure><voice>${'<location><fractions>32/1</fractions></location>'.repeat(3)}<Rest><durationType>quarter</durationType></Rest></voice></Measure>`),
    // Invalid <dots>
    doc('<Measure><voice><Rest><durationType>quarter</durationType><dots>-1</dots></Rest></voice></Measure>'),
    doc('<Measure><voice><Chord><durationType>quarter</durationType><dots>99</dots><Note><pitch>60</pitch><tpc>14</tpc></Note></Chord></voice></Measure>'),
    doc('<Measure><voice><Chord><durationType>quarter</durationType><dots>Infinity</dots><Note><pitch>60</pitch><tpc>14</tpc></Note></Chord></voice></Measure>'),
    // Invalid <Lyrics><no>
    doc('<Measure><voice><Chord><durationType>quarter</durationType><Lyrics><no>-1</no><text>a</text></Lyrics><Note><pitch>60</pitch><tpc>14</tpc></Note></Chord></voice></Measure>'),
    doc('<Measure><voice><Chord><durationType>quarter</durationType><Lyrics><no>100</no><text>a</text></Lyrics><Note><pitch>60</pitch><tpc>14</tpc></Note></Chord></voice></Measure>'),
    doc('<Measure><voice><Chord><durationType>quarter</durationType><Lyrics><no>Infinity</no><text>a</text></Lyrics><Note><pitch>60</pitch><tpc>14</tpc></Note></Chord></voice></Measure>'),
    // Invalid <Tuplet>
    doc('<Measure><voice><Tuplet><normalNotes>100</normalNotes><actualNotes>1</actualNotes></Tuplet><Rest><durationType>whole</durationType></Rest><endTuplet/></voice></Measure>'),
    doc('<Measure><voice><Tuplet><normalNotes>Infinity</normalNotes><actualNotes>3</actualNotes></Tuplet><Rest><durationType>quarter</durationType></Rest><endTuplet/></voice></Measure>'),
    doc('<Measure><voice><Tuplet><normalNotes>2</normalNotes><actualNotes>0</actualNotes></Tuplet><Rest><durationType>quarter</durationType></Rest><endTuplet/></voice></Measure>'),
    // Tuplet duration blow-up (> 64 whole notes)
    doc('<Measure><voice><Tuplet><normalNotes>64</normalNotes><actualNotes>1</actualNotes></Tuplet><Rest><durationType>long</durationType></Rest><endTuplet/></voice></Measure>'),
  ];
  for (const xml of badCases) {
    assert.throws(() => fromMscx(xml), e => e.message === expected && !!e.cause, `should reject: ${xml}`);
  }
});
