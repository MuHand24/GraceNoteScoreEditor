import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isThree, isNearThree, findTriplets } from '../../src/reader/staff-tuplets.js';
import { readStaff } from '../../src/reader/staff.js';
import { readImages } from '../../src/import/read.js';
import { components, binarize } from '../../src/reader/image.js';
import { fromReader } from '../../src/core/convert.js';
import { checkBeats } from '../../src/core/score.js';
import { staffPage, drawThree, drawGlyph } from '../../tools/drawn.js';

const white = (w, h) => ({ width: w, height: h, data: new Uint8Array(w * h).fill(255) });

/** Box-blur 3x3 (slight blur). */
function blur(img) {
  const { width: w, height: h, data } = img, out = new Uint8Array(data.length).fill(255);
  for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
    const k = y * w + x;
    out[k] = Math.round((
      data[k - w - 1] + 2 * data[k - w] + data[k - w + 1] +
      2 * data[k - 1] + 4 * data[k] + 2 * data[k + 1] +
      data[k + w - 1] + 2 * data[k + w] + data[k + w + 1]
    ) / 16);
  }
  return { width: w, height: h, data: out };
}

/** Rotate an image by `deg` degrees around its centre. */
function rotated(img, deg) {
  const { width: w, height: h, data } = img, out = white(w, h);
  const c = Math.cos(deg * Math.PI / 180), s = Math.sin(deg * Math.PI / 180), cx = w / 2, cy = h / 2;
  const read = (x, y) => x >= 0 && y >= 0 && x < w && y < h ? data[y * w + x] : 255;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const sx = cx + (x - cx) * c + (y - cy) * s, sy = cy - (x - cx) * s + (y - cy) * c;
    const X = Math.floor(sx), Y = Math.floor(sy), a = sx - X, b = sy - Y;
    out.data[y * w + x] = Math.round((read(X, Y) * (1 - a) + read(X + 1, Y) * a) * (1 - b) + (read(X, Y + 1) * (1 - a) + read(X + 1, Y + 1) * a) * b);
  }
  return out;
}

/** Render a single glyph onto a small clean mask and run isThree on its component. */
function testGlyph(drawFn) {
  const img = white(60, 60);
  drawFn(img);
  const mask = binarize(img, 155);
  const comps = components(mask).sort((a, b) => b.area - a.area);
  assert.ok(comps.length > 0, 'glyph produced ink');
  return isThree(mask.data, mask.width, comps[0]);
}

test('isThree accepts serif and sans 3s, upright and slanted up to 20 deg, and with 1-2 px noise', () => {
  for (const style of ['serif', 'sans']) {
    for (const h of [15, 20, 26]) {
      for (const slant of [0, .18, .36]) {
        assert.equal(testGlyph(img => drawThree(img, 30, 30, h, { style, slant })), true, `${style} h=${h} slant=${slant}`);
      }
    }
  }
  // 1-2 px of noise added around the stroke
  const noisy = testGlyph(img => {
    drawThree(img, 30, 30, 22, { style: 'serif', slant: .25 });
    // add 1-2 px bumps and a tiny 1-px pinhole
    img.data[22 * 60 + 35] = 0;
    img.data[23 * 60 + 36] = 0;
    img.data[30 * 60 + 33] = 255;
  });
  assert.equal(noisy, true, 'tolerant of 1-2 px noise');
});

test('isThree rejects other digits, letters and a flat', () => {
  for (const ch of ['2', '5', '7', '8', '0', '1', '4', '6', '9', 'C', 'G', 'E', 'B', 'S', 'Z', 'b']) {
    for (const slant of [0, .25]) {
      assert.equal(testGlyph(img => drawGlyph(img, ch, 30, 30, 22, { slant })), false, `must reject "${ch}" slant=${slant}`);
    }
  }
});

test('bracketed triplets: serif slanted, sans upright, slightly slanted bracket, below staff', () => {
  const { image, measures } = staffPage({
    staves: 1, perLine: 4, time: 'C',
    custom: {
      // M0: quarter triplet (serif italic, flat bracket above) + half note = 4 beats
      0: {
        items: [
          { kind: 'note', step: 2, dur: 'q', triplet: true },
          { kind: 'note', step: 3, dur: 'q', triplet: true },
          { kind: 'note', step: 4, dur: 'q', triplet: true },
          { kind: 'note', step: 5, dur: 'h' },
        ],
        triplets: [{ from: 0, to: 2, kind: 'bracket', above: true, style: 'serif', slant: .28 }],
      },
      // M1: quarter triplet (sans upright, slanted bracket above) + half note = 4 beats
      1: {
        items: [
          { kind: 'note', step: 1, dur: 'q', triplet: true },
          { kind: 'note', step: 3, dur: 'q', triplet: true },
          { kind: 'note', step: 5, dur: 'q', triplet: true },
          { kind: 'note', step: 4, dur: 'h' },
        ],
        triplets: [{ from: 0, to: 2, kind: 'bracket', above: true, style: 'sans', slant: 0, slope: -.14 }],
      },
      // M2: quarter triplet below the staff (bracket hooks pointing up) + half note = 4 beats
      2: {
        items: [
          { kind: 'note', step: 5, dur: 'q', triplet: true, stemDir: 'up' },
          { kind: 'note', step: 6, dur: 'q', triplet: true, stemDir: 'up' },
          { kind: 'note', step: 7, dur: 'q', triplet: true, stemDir: 'up' },
          { kind: 'note', step: 4, dur: 'h' },
        ],
        triplets: [{ from: 0, to: 2, kind: 'bracket', above: false, style: 'serif', slant: .25 }],
      },
      // M3: plain 4/4 measure
      3: {
        items: [
          { kind: 'note', step: 2, dur: 'q' },
          { kind: 'note', step: 3, dur: 'q' },
          { kind: 'note', step: 4, dur: 'q' },
          { kind: 'note', step: 5, dur: 'q' },
        ],
      },
    },
  });
  const out = readStaff(image);
  assert.equal(out.time, '4/4');
  assert.equal(out.measures.length, 4);
  for (let i = 0; i < 4; i++) {
    assert.equal(out.measures[i].notes.replace(/[~()]/g, ''), measures[i], `measure ${i}`);
    assert.equal(out.measures[i].ending, null, `bracket is not an ending in measure ${i}`);
    assert.deepEqual(out.measures[i].warnings, [], `no warnings in measure ${i}`);
  }
  const score = fromReader([out]);
  assert.deepEqual(checkBeats(score), []);
  assert.deepEqual(score.measures[0].notes.map(n => n.tuplet), [3, 3, 3, null]);
});

test('beamed triplets without bracket (above and below), two triplets in one measure, and tuplet arc', () => {
  const { image, measures } = staffPage({
    staves: 1, perLine: 4, time: 'C',
    custom: {
      // M0: beamed eighth triplet above + three quarters = 4 beats
      0: {
        items: [
          { kind: 'note', step: 2, dur: 'e', beam: 1, triplet: true, stemDir: 'up' },
          { kind: 'note', step: 3, dur: 'e', beam: 1, triplet: true, stemDir: 'up' },
          { kind: 'note', step: 4, dur: 'e', beam: 1, triplet: true, stemDir: 'up' },
          { kind: 'note', step: 5, dur: 'q' },
          { kind: 'note', step: 4, dur: 'h' },
        ],
        triplets: [{ from: 0, to: 2, kind: 'bare', above: true, style: 'serif', slant: .28 }],
      },
      // M1: beamed eighth triplet below (down-stems) + three quarters = 4 beats
      1: {
        items: [
          { kind: 'note', step: 7, dur: 'e', beam: 1, triplet: true, stemDir: 'down' },
          { kind: 'note', step: 6, dur: 'e', beam: 1, triplet: true, stemDir: 'down' },
          { kind: 'note', step: 5, dur: 'e', beam: 1, triplet: true, stemDir: 'down' },
          { kind: 'note', step: 4, dur: 'q' },
          { kind: 'note', step: 3, dur: 'h' },
        ],
        triplets: [{ from: 0, to: 2, kind: 'bare', above: false, style: 'sans', slant: 0 }],
      },
      // M2: two beamed eighth triplets in one measure + half note = 4 beats
      2: {
        items: [
          { kind: 'note', step: 2, dur: 'e', beam: 1, triplet: true, stemDir: 'up' },
          { kind: 'note', step: 3, dur: 'e', beam: 1, triplet: true, stemDir: 'up' },
          { kind: 'note', step: 4, dur: 'e', beam: 1, triplet: true, stemDir: 'up' },
          { kind: 'note', step: 5, dur: 'e', beam: 2, triplet: true, stemDir: 'up' },
          { kind: 'note', step: 4, dur: 'e', beam: 2, triplet: true, stemDir: 'up' },
          { kind: 'note', step: 3, dur: 'e', beam: 2, triplet: true, stemDir: 'up' },
          { kind: 'note', step: 2, dur: 'h' },
        ],
        triplets: [
          { from: 0, to: 2, kind: 'bare', above: true, style: 'serif', slant: .25 },
          { from: 3, to: 5, kind: 'bare', above: true, style: 'sans', slant: 0 },
        ],
      },
      // M3: slur-like tuplet arc (gapArc) above quarter triplet + half note — arc must NOT become a slur or loose arc
      3: {
        items: [
          { kind: 'note', step: 2, dur: 'q', triplet: true },
          { kind: 'note', step: 4, dur: 'q', triplet: true },
          { kind: 'note', step: 5, dur: 'q', triplet: true },
          { kind: 'note', step: 3, dur: 'h' },
        ],
        triplets: [{ from: 0, to: 2, kind: 'gapArc', above: true, style: 'serif', slant: .22 }],
      },
    },
  });
  const out = readStaff(image);
  for (let i = 0; i < 4; i++) {
    assert.equal(out.measures[i].notes, measures[i], `measure ${i}`);
    assert.deepEqual(out.measures[i].warnings, [], `measure ${i} warnings`);
  }
});

test('quarter + eighth triplet (both orders) and triplet with a rest', () => {
  const { image, measures } = staffPage({
    staves: 1, perLine: 4, time: 'C',
    custom: {
      // M0: quarter + eighth triplet (bracket) + 3 quarters = 4 beats
      0: {
        items: [
          { kind: 'note', step: 3, dur: 'q', triplet: true, at: .05 },
          { kind: 'note', step: 4, dur: 'e', triplet: true, at: .30 },
          { kind: 'note', step: 5, dur: 'q', at: .52 },
          { kind: 'note', step: 4, dur: 'h', at: .78 },
        ],
        triplets: [{ from: 0, to: 1, kind: 'bracket', above: true, style: 'serif', slant: .25 }],
      },
      // M1: eighth + quarter triplet (bracket) + 3 quarters = 4 beats
      1: {
        items: [
          { kind: 'note', step: 3, dur: 'e', triplet: true, at: .05 },
          { kind: 'note', step: 4, dur: 'q', triplet: true, at: .28 },
          { kind: 'note', step: 5, dur: 'q', at: .54 },
          { kind: 'note', step: 4, dur: 'h', at: .80 },
        ],
        triplets: [{ from: 0, to: 1, kind: 'bracket', above: true, style: 'sans', slant: 0 }],
      },
      // M2: quarter + quarter rest + quarter triplet + half note = 4 beats
      2: {
        items: [
          { kind: 'note', step: 2, dur: 'q', triplet: true },
          { kind: 'rest', dur: 'q', triplet: true },
          { kind: 'note', step: 4, dur: 'q', triplet: true },
          { kind: 'note', step: 5, dur: 'h' },
        ],
        triplets: [{ from: 0, to: 2, kind: 'bracket', above: true, style: 'serif', slant: .25 }],
      },
      // M3: eighth + eighth rest + eighth triplet + 3 quarters = 4 beats
      3: {
        items: [
          { kind: 'note', step: 2, dur: 'e', triplet: true, at: .04 },
          { kind: 'rest', dur: 'e', triplet: true, at: .22 },
          { kind: 'note', step: 4, dur: 'e', triplet: true, at: .40 },
          { kind: 'note', step: 5, dur: 'q', at: .60 },
          { kind: 'note', step: 4, dur: 'h', at: .82 },
        ],
        triplets: [{ from: 0, to: 2, kind: 'bracket', above: true, style: 'sans', slant: 0 }],
      },
    },
  });
  const out = readStaff(image);
  for (let i = 0; i < 4; i++) {
    assert.equal(out.measures[i].notes.replace(/[~()]/g, ''), measures[i], `measure ${i}`);
    assert.deepEqual(out.measures[i].warnings, [], `measure ${i} warnings`);
  }
});

test('look-alikes are never mistaken for triplets', () => {
  // 1. Chord symbol C13, fingering 3, measure number 3, ending bracket 3., verse 3. + lyrics, tempo = 132
  const { image, measures } = staffPage({
    staves: 1, perLine: 5, time: 'C',
    custom: {
      0: {
        items: [{ kind: 'note', step: 2, dur: 'q' }, { kind: 'note', step: 3, dur: 'q' }, { kind: 'note', step: 4, dur: 'q' }, { kind: 'note', step: 5, dur: 'q' }],
        extras: [{ kind: 'measureNum' }, { kind: 'tempo' }],
      },
      1: {
        items: [{ kind: 'note', step: 2, dur: 'q' }, { kind: 'note', step: 3, dur: 'q' }, { kind: 'note', step: 4, dur: 'q' }, { kind: 'note', step: 5, dur: 'q' }],
        extras: [{ kind: 'chord', text: 'C13', at: .35 }],
      },
      2: {
        items: [{ kind: 'note', step: 2, dur: 'q' }, { kind: 'note', step: 3, dur: 'q' }, { kind: 'note', step: 4, dur: 'q' }, { kind: 'note', step: 5, dur: 'q' }],
        extras: [{ kind: 'fingering', note: 1 }],
      },
      3: {
        items: [{ kind: 'note', step: 2, dur: 'q' }, { kind: 'note', step: 3, dur: 'q' }, { kind: 'note', step: 4, dur: 'q' }, { kind: 'note', step: 5, dur: 'q' }],
        extras: [{ kind: 'ending3' }],
      },
      4: {
        items: [{ kind: 'note', step: 2, dur: 'q' }, { kind: 'note', step: 3, dur: 'q' }, { kind: 'note', step: 4, dur: 'q' }, { kind: 'note', step: 5, dur: 'q' }],
        extras: [{ kind: 'verse3' }],
      },
    },
  });
  const out = readStaff(image);
  assert.equal(out.measures.length, 5);
  for (let i = 0; i < 5; i++) {
    assert.ok(!out.measures[i].notes.includes('*3'), `measure ${i} must not have a triplet: ${out.measures[i].notes}`);
    assert.equal(out.measures[i].notes.replace(/[~()]/g, ''), measures[i], `measure ${i}`);
  }

  // 2. Time signature 3/4 must not produce a triplet
  const sig34 = staffPage({
    staves: 1, perLine: 2, time: '3/4',
    custom: {
      0: { items: [{ kind: 'note', step: 2, dur: 'q' }, { kind: 'note', step: 3, dur: 'q' }, { kind: 'note', step: 4, dur: 'q' }] },
      1: { items: [{ kind: 'note', step: 5, dur: 'q' }, { kind: 'note', step: 4, dur: 'h' }] },
    },
  });
  const r34 = readStaff(sig34.image);
  assert.equal(r34.time, '3/4');
  assert.equal(r34.measures.length, 2);
  for (let i = 0; i < 2; i++) {
    assert.ok(!r34.measures[i].notes.includes('*3'), `3/4 measure ${i}`);
    assert.equal(r34.measures[i].notes.replace(/[~()]/g, ''), sig34.measures[i]);
  }
});

test('beat-sum evidence: missing 3 adds doubt only; uncertain 3 adds doubt', () => {
  const { image } = staffPage({
    staves: 1, perLine: 4, time: 'C', level: 40,
    custom: {
      // M0: 3 equal quarters + half = 5 beats in 4/4, NO 3 printed -> must NOT mark *3, must add doubt
      0: {
        items: [
          { kind: 'note', step: 2, dur: 'q' },
          { kind: 'note', step: 3, dur: 'q' },
          { kind: 'note', step: 4, dur: 'q' },
          { kind: 'note', step: 5, dur: 'h' },
        ],
      },
      // M1: already 4 beats (4 quarters) WITH a bracketed 3 -> accept with doubt
      1: {
        items: [
          { kind: 'note', step: 2, dur: 'q' },
          { kind: 'note', step: 3, dur: 'q' },
          { kind: 'note', step: 4, dur: 'q' },
          { kind: 'note', step: 5, dur: 'q' },
        ],
        triplets: [{ from: 0, to: 2, kind: 'bracket', above: true, style: 'sans', slant: 0 }],
      },
      // M2: 3 quarters (with bracketed 3) + half + quarter = 6 written (5 with triplet != 4) -> accept with doubt
      2: {
        items: [
          { kind: 'note', step: 2, dur: 'q' },
          { kind: 'note', step: 3, dur: 'q' },
          { kind: 'note', step: 4, dur: 'q' },
          { kind: 'note', step: 5, dur: 'h' },
          { kind: 'note', step: 4, dur: 'q' },
        ],
        triplets: [{ from: 0, to: 2, kind: 'bracket', above: true, style: 'serif', slant: .22 }],
      },
      // M3: already 4 beats WITH an unbracketed 3 -> must NOT accept
      3: {
        items: [
          { kind: 'note', step: 2, dur: 'q' },
          { kind: 'note', step: 3, dur: 'q' },
          { kind: 'note', step: 4, dur: 'q' },
          { kind: 'note', step: 5, dur: 'q' },
        ],
        triplets: [{ from: 0, to: 2, kind: 'bare', above: true, style: 'sans', slant: 0 }],
      },
    },
  });
  const out = readStaff(image);
  assert.equal(out.measures.length, 4);
  // M0: no *3, has "may contain a triplet" warning
  assert.ok(!out.measures[0].notes.includes('*3'), 'never mark triplet without a 3 in print');
  assert.ok(out.measures[0].warnings.includes('this measure may contain a triplet, check it'), `M0 warnings: ${out.measures[0].warnings}`);
  // M1: bracketed 3 in already-right measure -> accepted with uncertain doubt
  assert.equal(out.measures[1].notes.split(' ').filter(t => t.includes('*3')).length, 3);
  assert.ok(out.measures[1].warnings.includes('triplet here is uncertain, check it'), `M1 warnings: ${out.measures[1].warnings}`);
  // M2: neither exact with nor without -> accepted with uncertain doubt
  assert.equal(out.measures[2].notes.split(' ').filter(t => t.includes('*3')).length, 3);
  assert.ok(out.measures[2].warnings.includes('triplet here is uncertain, check it'), `M2 warnings: ${out.measures[2].warnings}`);
  // M3: unbracketed 3 in already-right measure -> rejected
  assert.ok(!out.measures[3].notes.includes('*3'), `M3 must reject unbracketed 3 when beats already right: ${out.measures[3].notes}`);
});

test('triplets survive slight blur and 2 degrees of tilt through prepare', () => {
  const { image, measures } = staffPage({
    staves: 4, perLine: 4, time: 'C', level: 40, thick: 1.8,
    custom: {
      0: {
        items: [
          { kind: 'note', step: 2, dur: 'q', triplet: true },
          { kind: 'note', step: 3, dur: 'q', triplet: true },
          { kind: 'note', step: 4, dur: 'q', triplet: true },
          { kind: 'note', step: 5, dur: 'h' },
        ],
        triplets: [{ from: 0, to: 2, kind: 'bracket', above: true, style: 'serif', slant: .25 }],
      },
      1: {
        items: [
          { kind: 'note', step: 2, dur: 'e', beam: 1, triplet: true, stemDir: 'up' },
          { kind: 'note', step: 3, dur: 'e', beam: 1, triplet: true, stemDir: 'up' },
          { kind: 'note', step: 4, dur: 'e', beam: 1, triplet: true, stemDir: 'up' },
          { kind: 'note', step: 5, dur: 'q' },
          { kind: 'note', step: 3, dur: 'h' },
        ],
        triplets: [{ from: 0, to: 2, kind: 'bare', above: true, style: 'sans', slant: 0 }],
      },
      2: {
        items: [
          { kind: 'note', step: 5, dur: 'q', triplet: true, stemDir: 'up' },
          { kind: 'note', step: 6, dur: 'q', triplet: true, stemDir: 'up' },
          { kind: 'note', step: 7, dur: 'q', triplet: true, stemDir: 'up' },
          { kind: 'note', step: 3, dur: 'h' },
        ],
        triplets: [{ from: 0, to: 2, kind: 'bracket', above: false, style: 'serif', slant: .25 }],
      },
    },
  });
  const spoilt = blur(rotated(image, 2));
  const res = readImages([spoilt], { kind: 'staff' });
  const r = res.readings[0];
  assert.equal(r.measures.length, 16);
  for (let i = 0; i < 3; i++) {
    assert.equal(r.measures[i].notes.replace(/[~()]/g, ''), measures[i], `tilted+blurred measure ${i}`);
  }
});

test('phantom measure: common-time C followed by a repeat start sign is 4/4 with no phantom measure', () => {
  for (const time of ['C', 'closedC']) {
    const { image, measures } = staffPage({ staves: 2, perLine: 3, time, repeatStart: true });
    const out = readStaff(image);
    assert.equal(out.time, '4/4', `${time}: time signature`);
    assert.equal(out.measures.length, 6, `${time}: no phantom measure`);
    assert.equal(out.measures[0].start, 'repeat', `${time}: real first measure starts with repeat`);
    assert.equal(out.measures[0].ending, null, `${time}: no bogus ending`);
    assert.equal(out.measures[0].notes.replace(/[~()]/g, ''), measures[0], `${time}: first measure notes`);
  }
});

test('hard limits on curves in staff reader output', () => {
  const { image } = staffPage({
    staves: 1, perLine: 3, time: 'C',
    custom: {
      // M0: two consecutive curves on 3 different pitches below line 1 -> "a( b)( c)" becomes ONE slur "a( b c)"
      0: {
        items: [
          { kind: 'note', step: 1, dur: 'q', curveTo: 1, curveAbove: false },
          { kind: 'note', step: 2, dur: 'q', curveTo: 2, curveAbove: false },
          { kind: 'note', step: 1, dur: 'q' },
          { kind: 'note', step: 5, dur: 'q' },
        ],
      },
      // M1: tie between same pitch + rest (rest must never get a mark)
      1: {
        items: [
          { kind: 'note', step: 2, dur: 'q', curveTo: 1, curveAbove: false },
          { kind: 'note', step: 2, dur: 'q' },
          { kind: 'rest', dur: 'q' },
          { kind: 'note', step: 5, dur: 'q' },
        ],
      },
      // M2: slur ending on a tied note (D4( E4~) E4 C4) -> slur stays properly paired, no unclosed "("
      2: {
        items: [
          { kind: 'note', step: 1, dur: 'q', curveTo: 1, curveAbove: false },
          { kind: 'note', step: 2, dur: 'q', curveTo: 2, curveAbove: false },
          { kind: 'note', step: 2, dur: 'q' },
          { kind: 'note', step: 3, dur: 'q' },
        ],
      },
    },
  });
  const out = readStaff(image);
  // Check curve invariants across all tokens of the staff reader's output.
  const allTokens = out.measures.flatMap(m => m.notes.split(' '));
  let openCount = 0;
  for (let i = 0; i < allTokens.length; i++) {
    const t = allTokens[i];
    const isRestOrSlash = /^(0|X)\//.test(t);
    if (isRestOrSlash) assert.ok(!/[~()]/.test(t), `rest/slash has curve mark: ${t}`);
    assert.ok(!(t.includes('(') && t.includes(')')), `note shares slur end and start: ${t}`);
    if (t.includes('(')) { assert.equal(openCount, 0, `overlapping slur at ${t}`); openCount++; }
    if (t.includes(')')) { assert.equal(openCount, 1, `unpaired slur close at ${t}`); openCount--; }
    if (t.includes('~')) {
      const next = allTokens[i + 1];
      assert.ok(next, 'tie on last note');
      assert.equal(t.split('/')[0], next.split('/')[0], `tie between different pitches: ${t} -> ${next}`);
    }
  }
  assert.equal(openCount, 0, 'all slurs closed');
  // M0: "a( b)( c)" merged to one slur D4/q( E4/q D4/q) A4/q
  assert.equal(out.measures[0].notes, 'D4/q( E4/q D4/q) A4/q');
  // M1: tie on E4/q~ E4/q, rest untouched
  assert.equal(out.measures[1].notes, 'E4/q~ E4/q 0/q A4/q');
  // M2: slur ending on tied note stays properly closed
  assert.equal(out.measures[2].notes, 'D4/q( E4/q~) E4/q F4/q');
});

test('findTriplets pure API works directly on a strip with { from, to, beats }', () => {
  const w = 240, h = 320, img = white(w, h);
  drawThree(img, 120, 75, 22, { style: 'serif', slant: .25 });
  const mask = binarize(img, 155);
  const blobs = components(mask);
  const events = [
    { kind: 'note', x: 70, y: 160, dur: 'q', dots: 0 },
    { kind: 'note', x: 120, y: 150, dur: 'q', dots: 0 },
    { kind: 'note', x: 170, y: 140, dur: 'q', dots: 0 },
    { kind: 'note', x: 215, y: 160, dur: 'h', dots: 0 },
  ];
  const st = { w, clean: mask.data, arcs: Uint8Array.from(mask.data), blobs, events, stems: [] };
  const found = findTriplets(st, { from: 40, to: 235, beats: 4 });
  assert.equal(found.length, 1);
  assert.deepEqual(found[0].events, events.slice(0, 3));
  assert.ok(Math.abs(found[0].x - 120) < 3);
  assert.deepEqual(found.doubts, []);
});

test('real bold italic 3 bitmaps, eroded/lighter variants pass; mirrored/upside-down and heavy slanted look-alikes fail', () => {
  const REAL_A = [
    '..........####..',
    '........#######.',
    '........########',
    '...........#####',
    '...........#####',
    '...........#####',
    '...........#####',
    '..........#####.',
    '........######..',
    '.......######...',
    '.......######...',
    '.......#######..',
    '.......#######..',
    '.........#####..',
    '.........#####..',
    '.........#####..',
    '.........#####..',
    '.........#####..',
    '.........#####..',
    '.........####...',
    '.####....###....',
    '###########.....',
    '.######.........',
    '...##...........',
  ];
  const REAL_B = [
    '...#####..',
    '..#######.',
    '...######.',
    '....######',
    '.....#####',
    '.....#####',
    '.....#####',
    '....#####.',
    '...#####..',
    '.######...',
    '#######...',
    '#######...',
    '.#######..',
    '..######..',
    '...######.',
    '....#####.',
    '....#####.',
    '....####..',
    '....####..',
    '...####...',
    '..#####..#',
    '..###...##',
  ];

  const toGrid = rows => {
    const h = rows.length, w = rows[0].length, data = new Uint8Array(w * h);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (rows[y][x] === '#') data[y * w + x] = 1;
    return { width: w, height: h, data };
  };
  const checkMask = ({ width: w, height: h, data }) => {
    const px = [];
    let x0 = w, y0 = h, x1 = 0, y1 = 0;
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      if (!data[y * w + x]) continue;
      px.push(y * w + x);
      if (x < x0) x0 = x; if (x >= x1) x1 = x + 1;
      if (y < y0) y0 = y; if (y >= y1) y1 = y + 1;
    }
    return isThree(data, w, { x0, y0, x1, y1, area: px.length, pixels: Int32Array.from(px) });
  };
  // Erode 1 px from the boundary wherever removing the pixel keeps the main 8-connected component intact.
  const erodeConnected = ({ width: w, height: h, data }) => {
    const main = components({ width: w, height: h, data }).sort((a, b) => b.area - a.area)[0];
    const out = new Uint8Array(w * h);
    for (const p of main.pixels) out[p] = 1;
    const isConnected = g => components({ width: w, height: h, data: g }).length === 1;
    const boundary = [];
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const k = y * w + x;
      if (!out[k]) continue;
      const onEdge = x === 0 || y === 0 || x === w - 1 || y === h - 1 ||
        !out[k - 1] || !out[k + 1] || !out[k - w] || !out[k + w];
      if (onEdge) boundary.push(k);
    }
    for (const k of boundary) {
      out[k] = 0;
      if (!isConnected(out)) out[k] = 1;
    }
    return { width: w, height: h, data: out };
  };
  // Shift-intersect horizontally to thin heavy strokes into a lighter stroke.
  const lighterStroke = ({ width: w, height: h, data }) => {
    const out = new Uint8Array(w * h);
    for (let y = 0; y < h; y++) for (let x = 0; x < w - 1; x++) {
      if (data[y * w + x] && data[y * w + x + 1]) out[y * w + x] = 1;
    }
    return { width: w, height: h, data: out };
  };
  const mirrorX = ({ width: w, height: h, data }) => {
    const out = new Uint8Array(w * h);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) out[y * w + (w - 1 - x)] = data[y * w + x];
    return { width: w, height: h, data: out };
  };
  const rotate180 = ({ width: w, height: h, data }) => {
    const out = new Uint8Array(w * h);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) out[(h - 1 - y) * w + (w - 1 - x)] = data[y * w + x];
    return { width: w, height: h, data: out };
  };
  const flipY = ({ width: w, height: h, data }) => {
    const out = new Uint8Array(w * h);
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) out[(h - 1 - y) * w + x] = data[y * w + x];
    return { width: w, height: h, data: out };
  };

  for (const [name, rows] of [['REAL_A', REAL_A], ['REAL_B', REAL_B]]) {
    const g = toGrid(rows);
    assert.equal(checkMask(g), true, `${name} must pass`);
    assert.equal(checkMask(erodeConnected(g)), true, `${name} eroded 1px must pass`);
    assert.equal(checkMask(lighterStroke(g)), true, `${name} lighter stroke must pass`);
    assert.equal(checkMask(mirrorX(g)), false, `${name} mirrored must fail`);
    assert.equal(checkMask(rotate180(g)), false, `${name} upside down (180 deg) must fail`);
  }
  assert.equal(checkMask(flipY(toGrid(REAL_A))), false, 'REAL_A flipped vertically must fail');

  // Heavy slanted look-alikes must all fail.
  for (const ch of ['2', '5', '7', '8', 'S', 'B', 'J', 'b']) {
    for (const slant of [.28, .42]) {
      for (const weight of [1.5, 1.85]) {
        assert.equal(
          testGlyph(img => drawGlyph(img, ch, 30, 30, 24, { slant, weight })),
          false,
          `heavy slanted "${ch}" (slant=${slant}, weight=${weight}) must fail`,
        );
      }
    }
  }
});

test('hooked bracket rescues a near-3 figure only when it saves the exact beat excess', () => {
  // A degraded "3" whose upper lobe is pinched shut into a tiny loop: fails strict isThree, passes isNearThree.
  const drawPinchedThree = (img, cx, cy, h) => {
    drawThree(img, cx, cy, h, { style: 'serif', slant: .22 });
    // Pinch the left side of the upper bay shut with a small vertical bridge.
    for (let y = Math.round(cy - h * .38); y <= Math.round(cy - h * .04); y++) {
      for (let x = Math.round(cx - h * .24); x <= Math.round(cx - h * .14); x++) img.data[y * img.width + x] = 0;
    }
  };
  const probe = white(60, 60);
  drawPinchedThree(probe, 30, 30, 22);
  const probeMask = binarize(probe, 155);
  const probeBlob = components(probeMask).sort((a, b) => b.area - a.area)[0];
  assert.equal(isThree(probeMask.data, probeMask.width, probeBlob), false, 'pinched 3 fails strict isThree');
  assert.equal(isNearThree(probeMask.data, probeMask.width, probeBlob), true, 'pinched 3 passes isNearThree');

  const { image } = staffPage({
    staves: 1, perLine: 3, time: 'C', level: 40,
    custom: {
      // M0: 5 written beats in 4/4, pinched 3 WITH hooked bracket -> accepted with uncertain doubt
      0: {
        items: [
          { kind: 'note', step: 2, dur: 'q' },
          { kind: 'note', step: 3, dur: 'q' },
          { kind: 'note', step: 4, dur: 'q' },
          { kind: 'note', step: 5, dur: 'h' },
        ],
        triplets: [{ from: 0, to: 2, kind: 'bracket', above: true, drawLabel: drawPinchedThree }],
      },
      // M1: 5 written beats in 4/4, pinched 3 WITHOUT bracket -> NOT accepted (no *3)
      1: {
        items: [
          { kind: 'note', step: 2, dur: 'q' },
          { kind: 'note', step: 3, dur: 'q' },
          { kind: 'note', step: 4, dur: 'q' },
          { kind: 'note', step: 5, dur: 'h' },
        ],
        triplets: [{ from: 0, to: 2, kind: 'bare', above: true, drawLabel: drawPinchedThree }],
      },
      // M2: already 4 beats in 4/4, pinched 3 WITH hooked bracket -> NOT accepted (measure not too long)
      2: {
        items: [
          { kind: 'note', step: 2, dur: 'q' },
          { kind: 'note', step: 3, dur: 'q' },
          { kind: 'note', step: 4, dur: 'q' },
          { kind: 'note', step: 5, dur: 'q' },
        ],
        triplets: [{ from: 0, to: 2, kind: 'bracket', above: true, drawLabel: drawPinchedThree }],
      },
    },
  });
  const out = readStaff(image);
  assert.equal(out.measures.length, 3);
  assert.equal(out.measures[0].notes.replace(/[~()]/g, ''), 'E4/q*3 F4/q*3 G4/q*3 A4/h');
  assert.ok(out.measures[0].warnings.includes('triplet here is uncertain, check it'), `M0 warnings: ${out.measures[0].warnings}`);
  assert.ok(!out.measures[0].warnings.some(w => w.startsWith('beats ')), `M0 beats should add up: ${out.measures[0].warnings}`);

  assert.ok(!out.measures[1].notes.includes('*3'), `M1 without bracket must not mark *3: ${out.measures[1].notes}`);
  assert.ok(out.measures[1].warnings.includes('this measure may contain a triplet, check it'), `M1 warnings: ${out.measures[1].warnings}`);

  assert.ok(!out.measures[2].notes.includes('*3'), `M2 already-right measure must not accept near-3: ${out.measures[2].notes}`);
});

test('existing drawn staff pages still read identically as before', () => {
  for (const opts of [{}, { naturals: true }]) {
    const { image, measures } = staffPage(opts);
    const out = readStaff(image);
    assert.equal(out.measures.length, 20);
    for (let i = 0; i < 20; i++) {
      assert.equal(out.measures[i].notes.replace(/[~()]/g, ''), measures[i], `opts=${JSON.stringify(opts)} m=${i}`);
      assert.ok(!out.measures[i].notes.includes('*3'), `no spurious triplet in m=${i}`);
    }
  }
});
