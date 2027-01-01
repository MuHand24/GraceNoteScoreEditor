import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { newMeasure, barNumbers } from '../../src/core/score.js';
import { colorOf } from '../../src/core/sections.js';
import { engrave, textWidth, CHORD_STYLE, BAR_NUM_STYLE, TAG_STYLE, LATIN_FONT } from '../../src/view/engrave.js';
import { engraveJianpu } from '../../src/view/jianpu.js';
import { readingLayout, renderReading } from '../../src/view/reading.js';
import { renderSheet } from '../../src/view/sheet.js';
import { renderScore } from '../../src/view/staff-view.js';
import { song, compound, tags, stress, notes } from './fixtures.js';
import { crowded, huge, oneBar, empty } from './reading-fixtures.js';

vm.runInThisContext(`(function (self) { var exports, module, define; ${readFileSync(new URL('../../vendor/vexflow.js', import.meta.url), 'utf8')}\n }).call(globalThis, globalThis)`);

const MARK_STYLE = { size: 18, weight: 700, font: LATIN_FONT };
const KEY_STYLE = { size: 19, weight: 700, font: LATIN_FONT };
const END_STYLE = { size: 17, weight: 700, font: LATIN_FONT };

function fakeDom() {
  const doc = {
    createElement(tag) {
      if (tag === 'canvas') {
        const ctx = {
          font: '12px sans-serif',
          measureText(text) {
            const size = parseFloat(/(\d+(?:\.\d+)?)px/.exec(ctx.font)?.[1] ?? '12');
            return { width: [...String(text)].reduce((w, c) => w + (c > '\u2e7f' ? 1 : .55) * size, 0) };
          },
        };
        return { getContext: () => ctx };
      }
      return makeNode(tag);
    },
    createElementNS(_ns, tag) { return makeNode(tag); },
    createTextNode(text) { return { nodeType: 3, textContent: String(text) }; },
  };
  function makeNode(tag) {
    const listeners = Object.create(null);
    const node = {
      tagName: tag,
      ownerDocument: doc,
      attrs: Object.create(null),
      children: [],
      parentNode: null,
      style: {},
      textContent: '',
      setAttribute(k, v) { node.attrs[k] = String(v); },
      setAttributeNS(_ns, k, v) { node.attrs[k] = String(v); },
      getAttribute(k) { return node.attrs[k] ?? null; },
      appendChild(child) {
        child.parentNode = node;
        node.children.push(child);
        return child;
      },
      removeChild(child) {
        const i = node.children.indexOf(child);
        if (i >= 0) node.children.splice(i, 1);
        child.parentNode = null;
        return child;
      },
      remove() { node.parentNode?.removeChild(node); },
      getBBox() { return { x: 0, y: 0, width: 10, height: 10 }; },
      getBoundingClientRect() { return { left: 0, top: 0, width: 900, height: 900 }; },
      addEventListener(type, fn) { (listeners[type] ||= []).push(fn); },
      click(e = { clientX: 0, clientY: 0 }) { for (const fn of listeners.click ?? []) fn(e); },
    };
    return node;
  }
  return doc;
}

function withDom(fn) {
  const prev = globalThis.document;
  globalThis.document = fakeDom();
  try { return fn(); } finally {
    if (prev === undefined) delete globalThis.document;
    else globalThis.document = prev;
  }
}

function drawSystem(system) {
  const VF = globalThis.Vex.Flow;
  const holder = document.createElement('div');
  const renderer = new VF.Renderer(holder, VF.Renderer.Backends.SVG);
  renderer.resize(1200, 400);
  const ctx = renderer.getContext();
  const boxes = system.draw(ctx, 0, 0);
  const group = ctx.svg.children.find(c => c.tagName === 'g' && c.attrs.transform);
  const k = parseFloat(/scale\(([^)]+)\)/.exec(group.attrs.transform)?.[1] ?? '1');
  return { group, boxes, k };
}

function walk(node, out = []) {
  out.push(node);
  for (const c of node.children ?? []) walk(c, out);
  return out;
}

function pathBox(d) {
  const nums = [...d.matchAll(/-?\d+(?:\.\d+)?/g)].map(m => +m[0]);
  const xs = [], ys = [];
  for (let i = 0; i + 1 < nums.length; i += 2) { xs.push(nums[i]); ys.push(nums[i + 1]); }
  return { x: Math.min(...xs), y: Math.min(...ys), w: Math.max(...xs) - Math.min(...xs), h: Math.max(...ys) - Math.min(...ys) };
}

// Parse system-local bounding boxes for every drawn label/symbol above the music.
function inspectGroup(group) {
  const nodes = walk(group);
  const tagFrames = [];
  const tagTexts = [];
  const chords = [];
  const barNums = [];
  const keyMarks = [];
  const marks = [];
  const endings = [];
  const curves = [];

  for (const n of nodes) {
    const a = n.attrs;
    if (n.tagName === 'rect' && a.rx === '3' && a.stroke === '#000' && +a['stroke-width'] === .9) {
      tagFrames.push({ x: +a.x, y: +a.y, w: +a.width, h: +a.height, fill: a.fill });
    } else if (n.tagName === 'text') {
      const size = +a['font-size'], weight = +a['font-weight'];
      const x = +a.x, y = +a.y, text = n.textContent;
      if (a.fill === '#444' && size === BAR_NUM_STYLE.size) {
        const w = textWidth(text, BAR_NUM_STYLE);
        barNums.push({ text, x, y: y - 9.5, w, h: 9.5, baseline: y });
      } else if (size === TAG_STYLE.size && weight === 700) {
        const w = textWidth(text, TAG_STYLE);
        tagTexts.push({ text, x, y: y - 10, w, h: 10, baseline: y });
      } else if (size === CHORD_STYLE.size && weight === 700) {
        const w = textWidth(text, CHORD_STYLE);
        chords.push({ text, x, y: y - 15.5, w, h: 15.5, baseline: y });
      } else if (size === KEY_STYLE.size && weight === 700 && text.startsWith('1=')) {
        const w = textWidth(text, KEY_STYLE);
        keyMarks.push({ text, x, y: y - 14, w, h: 14, baseline: y });
      } else if (a['font-style'] === 'italic' && size === MARK_STYLE.size) {
        const w = textWidth(text, MARK_STYLE);
        marks.push({ text, x: x - w, y: y - 14, w, h: 14, baseline: y });
      } else if (size === END_STYLE.size && weight === 700 && /^\d+\.$/.test(text)) {
        const w = textWidth(text, END_STYLE);
        endings.push({ text, x, y: y - 13, w, h: 13 });
      }
    } else if (n.tagName === 'path' && a.fill === 'none' && a.stroke === '#000' && +a['stroke-width'] === 1.4 && a.d) {
      endings.push({ path: true, ...pathBox(a.d) });
    } else if (n.tagName === 'path' && a.d && /^M\S+ \S+ C.* Z$/.test(a.d)) {
      curves.push(pathBox(a.d));
    }
  }
  return { tagFrames, tagTexts, chords, barNums, keyMarks, marks, endings, curves };
}

const overlaps = (a, b, pad = 0) =>
  a.x < b.x + b.w + pad && b.x < a.x + a.w + pad && a.y < b.y + b.h + pad && b.y < a.y + a.h + pad;

const PDF_WIDTH = (595 - 68) / 0.56;
const ALL_FIXTURES = { song, compound, tags, stress, crowded, huge, oneBar, empty };

// Extra fixture specifically exercising narrow one-bar sections back to back and at line end.
const narrowSections = {
  id: 'ns', title: '窄小節段落測試', subtitle: '', credits: '', key: 'C', time: '4/4', tempo: null, source: 'blank',
  measures: [
    newMeasure({ section: 'PC', notes: notes('w:C5', 0), chords: [{ at: 0, text: 'C' }] }),
    newMeasure({ section: 'C2', notes: notes('w:D5', 0), chords: [{ at: 0, text: 'Dm' }] }),
    newMeasure({ section: 'Int', notes: notes('w:E5', 0), chords: [{ at: 0, text: 'Em' }] }),
    newMeasure({ section: 'PC', notes: notes('w:F5', 0), chords: [{ at: 0, text: 'F' }], end: 'final' }),
  ],
};

test('no section name box overlaps chords, endings, marks, bar numbers, key marks, curves or other names', () => {
  withDom(() => {
    const cases = { ...ALL_FIXTURES, narrowSections };
    for (const notation of ['staff', 'jianpu']) {
      const make = notation === 'jianpu' ? engraveJianpu : engrave;
      for (const [name, score] of Object.entries(cases)) {
        const modes = [
          ['pdf', make(score, { width: PDF_WIDTH })],
          ['read-343', readingLayout(score, { width: 343, notation }).systems],
          ['read-1100', readingLayout(score, { width: 1100, notation }).systems],
        ];
        for (const [mode, systems] of modes) {
          systems.forEach((sys, si) => {
            const { group, boxes, k } = drawSystem(sys);
            const info = inspectGroup(group);
            const where = `${notation} ${name} ${mode} line ${si}`;
            const lineW = sys.width / k;

            assert.equal(info.tagFrames.length, boxes.tagBoxes.length, `${where}: tagBoxes count`);
            assert.equal(info.tagFrames.length, info.tagTexts.length, `${where}: tag text count`);

            // Every tag frame stays within the line bounds and matches returned tagBoxes.
            info.tagFrames.forEach((f, idx) => {
              assert.ok(f.x >= -0.01, `${where} tag ${idx} left out of bounds: ${f.x}`);
              assert.ok(f.x + f.w <= lineW + 0.5, `${where} tag ${idx} right ${f.x + f.w} > line ${lineW}`);
              const tb = boxes.tagBoxes[idx];
              assert.ok(Math.abs(tb.x - f.x * k) < 0.01 && Math.abs(tb.y - f.y * k) < 0.01, `${where} tagBox matches rect`);
              assert.ok(Math.abs(tb.w - f.w * k) < 0.01 && Math.abs(tb.h - f.h * k) < 0.01, `${where} tagBox size matches rect`);
            });

            // No two tag frames overlap each other.
            for (let a = 0; a < info.tagFrames.length; a++) {
              for (let b = a + 1; b < info.tagFrames.length; b++) {
                assert.ok(!overlaps(info.tagFrames[a], info.tagFrames[b]), `${where}: tags ${a} & ${b} overlap`);
              }
            }

            // No tag frame overlaps any chord, ending, mark, bar number, 1=X key mark, or curve.
            const obstacles = [
              ...info.chords.map(o => ['chord', o]),
              ...info.endings.map(o => ['ending', o]),
              ...info.marks.map(o => ['mark', o]),
              ...info.barNums.map(o => ['barNum', o]),
              ...info.keyMarks.map(o => ['keyMark', o]),
              ...info.curves.map(o => ['curve', o]),
            ];
            for (const f of info.tagFrames) {
              for (const [kind, o] of obstacles) {
                assert.ok(!overlaps(f, o), `${where}: tag ${JSON.stringify(f)} overlaps ${kind} ${JSON.stringify(o)}`);
              }
            }

            // Bar number never overlaps chords, 1=X key marks, endings, or marks.
            for (const bn of info.barNums) {
              for (const [kind, o] of [
                ...info.chords.map(o => ['chord', o]),
                ...info.keyMarks.map(o => ['keyMark', o]),
                ...info.endings.map(o => ['ending', o]),
                ...info.marks.map(o => ['mark', o]),
              ]) {
                assert.ok(!overlaps(bn, o), `${where}: barNum ${bn.text} overlaps ${kind} ${JSON.stringify(o)}`);
              }
            }
          });
        }
      }
    }
  });
});

test('a section tag does not change the x position of any chord or note (except widened one-bar sections)', () => {
  withDom(() => {
    const untagged = s => ({ ...s, measures: s.measures.map(m => ({ ...m, section: null })) });
    // `song` has multi-bar sections (4, 4, 4, 3 bars), none requiring one-bar widening.
    const custom = {
      id: 'x', title: '位移測試', key: 'G', time: '4/4', tempo: null, source: 'blank',
      measures: [
        newMeasure({ section: 'V1', notes: notes('q:G4 q:A4 q:B4 q:C5', 1), chords: [{ at: 0, text: 'G' }, { at: 2, text: 'D/F#' }] }),
        newMeasure({ notes: notes('q:D5 q:C5 h:B4', 1), chords: [{ at: 0, text: 'Em7' }, { at: 2, text: 'C' }] }),
        newMeasure({ section: 'PC', notes: notes('q:A4 q:B4 q:C5 q:D5', 1), chords: [{ at: 0, text: 'Am7' }, { at: 2, text: 'D7' }] }),
        newMeasure({ notes: notes('w:G4', 1), chords: [{ at: 0, text: 'G' }], end: 'final' }),
      ],
    };

    for (const notation of ['staff', 'jianpu']) {
      const make = notation === 'jianpu' ? engraveJianpu : engrave;
      for (const [label, s] of [['song', song], ['custom', custom]]) {
        const a = make(s, { width: PDF_WIDTH });
        const b = make(untagged(s), { width: PDF_WIDTH });
        assert.equal(a.length, b.length, `${notation} ${label}: line count changed`);
        a.forEach((sysA, i) => {
          const sysB = b[i];
          assert.deepEqual(sysA.measures, sysB.measures, `${notation} ${label} line ${i}: measures changed`);
          const da = drawSystem(sysA), db = drawSystem(sysB);
          const chordsA = inspectGroup(da.group).chords.map(c => c.x);
          const chordsB = inspectGroup(db.group).chords.map(c => c.x);
          assert.equal(chordsA.length, chordsB.length);
          chordsA.forEach((x, k) => assert.ok(Math.abs(x - chordsB[k]) < 1e-6, `${notation} ${label} line ${i} chord ${k}: ${x} vs ${chordsB[k]}`));
          const notesA = da.boxes.noteBoxes.map(n => n.x);
          const notesB = db.boxes.noteBoxes.map(n => n.x);
          assert.equal(notesA.length, notesB.length);
          notesA.forEach((x, k) => assert.ok(Math.abs(x - notesB[k]) < 1e-6, `${notation} ${label} line ${i} note ${k}: ${x} vs ${notesB[k]}`));
        });
      }
    }

    // Only lines with a section start get extra height; untagged lines stay the same height.
    const tagged = engrave(song, { width: PDF_WIDTH });
    const plain = engrave(untagged(song), { width: PDF_WIDTH });
    // Line 0 of song has V1 (no endings/marks) -> taller by ~20 units.
    assert.ok(tagged[0].height > plain[0].height + 15 && tagged[0].height < plain[0].height + 30);
    // Line 1 of song has C at bar 4 and endings at bars 6-7 (no horizontal overlap) -> shares markY!
    assert.ok(Math.abs(tagged[1].height - plain[1].height) < 1e-6, 'non-colliding section name shares markY height');

    // When a section name collides horizontally with an ending or mark (tags line 1), it goes above markY.
    for (const notation of ['staff', 'jianpu']) {
      const systems = (notation === 'jianpu' ? engraveJianpu : engrave)(tags, { width: PDF_WIDTH });
      const { group } = drawSystem(systems[1]);
      const { tagFrames, endings, marks } = inspectGroup(group);
      assert.ok(tagFrames.length >= 2 && endings.length >= 2 && marks.length >= 1);
      const lowestTagBottom = Math.max(...tagFrames.map(f => f.y + f.h));
      const highestMarkTop = Math.min(...[...endings, ...marks].map(o => o.y));
      assert.ok(lowestTagBottom < highestMarkTop, `${notation}: colliding tag (${lowestTagBottom}) should sit above endings/marks (${highestMarkTop})`);
    }
  });
});

test('bar numbers: first line, pickup, split measure, and 3 digits', () => {
  withDom(() => {
    const lineNums = (score, notation, opts = { width: PDF_WIDTH }) => {
      const systems = (notation === 'jianpu' ? engraveJianpu : engrave)(score, opts);
      return systems.map(sys => {
        const { group } = drawSystem(sys);
        const info = inspectGroup(group);
        return { measures: sys.measures, nums: info.barNums.map(b => b.text), info };
      });
    };

    for (const notation of ['staff', 'jianpu']) {
      // 1. First line starts with 1; later lines show their first bar number.
      const s1 = lineNums(song, notation);
      assert.deepEqual(s1[0].nums, ['1'], `${notation}: first line starts with 1`);
      const expected = barNumbers(song);
      s1.forEach(line => assert.deepEqual(line.nums, [String(expected[line.measures[0]])]));

      // 2. Pickup (compound starts with a 1-eighth pickup -> bar number 0 is NOT drawn).
      const s2 = lineNums(compound, notation, { width: PDF_WIDTH, measuresPerLine: 4 });
      assert.deepEqual(s2[0].nums, [], `${notation}: pickup line has no bar number`);
      assert.deepEqual(s2[1].nums, ['4'], `${notation}: line after pickup+3 bars starts at 4`);

      // 3. Split measure across a line break: both halves have the same bar number.
      const split = {
        key: 'C', time: '4/4', tempo: null,
        measures: [
          newMeasure({ notes: notes('w:C5', 0) }),
          newMeasure({ notes: notes('h.:D5', 0) }),
          newMeasure({ notes: notes('q:E5', 0), newSystem: true }),
          newMeasure({ notes: notes('w:F5', 0), end: 'final' }),
        ],
      };
      assert.deepEqual(barNumbers(split), [1, 2, 2, 3]);
      const s3 = lineNums(split, notation);
      assert.deepEqual(s3.map(l => l.nums), [['1'], ['2']], `${notation}: split measure second half shows same number`);

      // 4. Three-digit bar numbers (bars 100+) stay clear of clef, chords, 1=X and section names.
      const big = {
        key: 'Bb', time: '4/4', tempo: null,
        measures: Array.from({ length: 108 }, (_, i) => newMeasure({
          notes: notes('q:Bb4 q:C5 q:D5 q:Eb5', 1),
          chords: [{ at: 0, text: 'Bb' }],
          section: i === 100 ? 'PC' : null,
          key: i === 104 ? 'C' : null,
          newSystem: i > 0 && i % 4 === 0,
        })),
      };
      const s4 = lineNums(big, notation);
      const line101 = s4.find(l => l.measures[0] === 100);
      const line105 = s4.find(l => l.measures[0] === 104);
      assert.deepEqual(line101.nums, ['101']);
      assert.deepEqual(line105.nums, ['105']);
      for (const l of [line101, line105]) {
        const [bn] = l.info.barNums;
        for (const c of l.info.chords) assert.ok(!overlaps(bn, c), `${notation} 3-digit overlaps chord`);
        for (const km of l.info.keyMarks) assert.ok(!overlaps(bn, km), `${notation} 3-digit overlaps 1=X`);
        for (const tf of l.info.tagFrames) assert.ok(!overlaps(bn, tf), `${notation} 3-digit overlaps tag`);
      }
    }
  });
});

test('V2 is drawn as Verse, C2 as Chorus 2, unknown tag gets white fill, and short letters are not drawn on the music', () => {
  withDom(() => {
    const score = {
      id: 'names', title: '段落名稱', key: 'C', time: '4/4', tempo: null, source: 'blank',
      measures: [
        newMeasure({ section: 'V2', notes: notes('w:C5', 0), chords: [{ at: 0, text: 'C' }] }),
        newMeasure({ section: 'C2', notes: notes('w:D5', 0), chords: [{ at: 0, text: 'Dm' }] }),
        newMeasure({ section: 'PC', notes: notes('w:E5', 0), chords: [{ at: 0, text: 'Em' }] }),
        newMeasure({ section: 'Solo', notes: notes('w:F5', 0), chords: [{ at: 0, text: 'F' }], end: 'final' }),
      ],
    };

    for (const notation of ['staff', 'jianpu']) {
      const make = notation === 'jianpu' ? engraveJianpu : engrave;
      const [sys] = make(score, { width: PDF_WIDTH });
      const { group } = drawSystem(sys);
      const { tagFrames, tagTexts } = inspectGroup(group);

      assert.deepEqual(tagTexts.map(t => t.text), ['Verse', 'Chorus 2', 'Pre-Chorus', 'Solo'], notation);
      assert.deepEqual(tagFrames.map(f => f.fill), [colorOf('V2'), colorOf('C2'), colorOf('PC'), '#fff'], notation);

      // No short letter alone drawn on the music.
      const allTexts = walk(group).filter(n => n.tagName === 'text').map(n => n.textContent);
      for (const short of ['V2', 'C2', 'PC']) assert.ok(!allTexts.includes(short), `${notation}: ${short} should not be drawn on music`);
    }

    // In renderSheet: top-left 歌序 line keeps short letters & swipes; music body uses full framed names.
    const [page] = renderSheet(score, { order: ['V2', 'PC', 'C2'] });
    const headerTexts = walk(page).filter(n => n.tagName === 'text' && +n.attrs.y === 36 && !n.attrs['text-anchor']).map(n => n.textContent);
    assert.deepEqual(headerTexts, ['V2', 'PC', 'C2']);
    const body = page.children.find(c => c.tagName === 'g' && c.attrs.transform?.startsWith('scale('));
    const bodyTagTexts = inspectGroup(body).tagTexts.map(t => t.text);
    assert.deepEqual(bodyTagTexts, ['Verse', 'Chorus 2', 'Pre-Chorus', 'Solo']);
  });
});

test('renderScore returns scaled tagBoxes, clicks pick {m, n: null, tag: true}, and cursor:pointer is editor-only', () => {
  withDom(() => {
    const host = document.createElement('div');
    const picked = [];
    const scale = 1.25;
    const res = renderScore(host, tags, { width: 900, scale, onPick: p => picked.push(p) });

    const taggedMeasures = tags.measures.map((m, i) => m.section ? i : -1).filter(i => i >= 0);
    assert.deepEqual(res.tagBoxes.map(b => b.m), taggedMeasures);
    for (const tb of res.tagBoxes) {
      const mb = res.measureBoxes.find(o => o.m === tb.m);
      assert.ok(Math.abs(tb.x - mb.x) < 1, 'tagBox left aligns with measureBox left');
      assert.ok(tb.y >= mb.y && tb.y + tb.h <= mb.y + mb.h, 'tagBox vertically inside measureBox');
    }

    const svg = host.children[0];
    const rects = svg.children.filter(c => c.tagName === 'rect');
    const tagHits = rects.filter(r => r.attrs['data-tag'] === '1');
    const noteHits = rects.filter(r => r.attrs['data-n'] && r.attrs['data-n'] !== '');
    assert.equal(tagHits.length, taggedMeasures.length);
    // Tag hit rects sit after note hit rects so clicks on names pick the tag, not a note.
    assert.ok(svg.children.indexOf(tagHits[0]) > svg.children.indexOf(noteHits.at(-1)));
    for (const r of tagHits) assert.equal(r.style.cursor, 'pointer');

    tagHits[1].click();
    assert.deepEqual(picked, [{ m: taggedMeasures[1], n: null, tag: true }]);

    // Without onPick (e.g. login decorative view), and in renderReading / renderSheet: no cursor:pointer on tags.
    const plainHost = document.createElement('div');
    renderScore(plainHost, tags, { width: 900 });
    assert.equal(walk(plainHost).filter(n => n.style?.cursor === 'pointer').length, 0);

    const readHost = document.createElement('div');
    renderReading(readHost, tags, { width: 375, notation: 'staff' });
    assert.equal(walk(readHost).filter(n => n.style?.cursor === 'pointer').length, 0);

    const [sheetPage] = renderSheet(tags);
    assert.equal(walk(sheetPage).filter(n => n.style?.cursor === 'pointer').length, 0);
  });
});
