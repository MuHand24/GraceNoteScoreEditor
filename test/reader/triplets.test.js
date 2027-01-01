import { test } from 'node:test';
import assert from 'node:assert/strict';
import { findTriplets } from '../../src/reader/staff-tuplets.js';
import { findThrees } from '../../src/reader/staff-three.js';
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

/** How much the best figure found on a strip holding just this ink looks like a 3 (0 if none does at all). */
function bestThree(mask, mw, mh) {
  const w = 160, clean = new Uint8Array(w * 320);
  for (let y = 0; y < mh; y++) for (let x = 0; x < mw; x++) clean[(y + 50) * w + x + 50] = mask[y * mw + x];
  return findThrees({ w, clean }, 30, 130)[0]?.score ?? 0;
}

function glyphScore(drawFn) {
  const img = white(60, 60);
  drawFn(img);
  return bestThree(binarize(img, 155).data, 60, 60);
}

test('a drawn 3 scores as a 3: serif and sans, upright and slanted, several sizes, with noise', () => {
  for (const [style, slants] of [['serif', [0, .3]], ['sans', [0]]]) {
    for (const h of [20, 26]) {
      for (const slant of slants) {
        const score = glyphScore(img => drawThree(img, 30, 30, h, { style, slant }));
        assert.ok(score >= .68, `${style} h=${h} slant=${slant}: ${score.toFixed(2)}`);
      }
    }
  }
  const noisy = glyphScore(img => {
    drawThree(img, 30, 30, 22, { style: 'serif', slant: .25 });
    img.data[22 * 60 + 35] = 0;
    img.data[23 * 60 + 36] = 0;
    img.data[30 * 60 + 33] = 255;
  });
  assert.ok(noisy >= .68, `noisy: ${noisy.toFixed(2)}`);
});

test('a 3 touching a line above or a stroke below is still found', () => {
  const score = glyphScore(img => {
    drawThree(img, 30, 30, 24, { style: 'serif', slant: .25 });
    for (let x = 0; x < 60; x++) img.data[18 * 60 + x] = 0;
    for (let y = 42; y < 55; y++) img.data[y * 60 + 30] = img.data[y * 60 + 31] = 0;
  });
  assert.ok(score >= .68, score.toFixed(2));
});

test('other digits, letters and a flat do not score as a sure 3', () => {
  for (const ch of ['2', '5', '7', '0', '1', '4', '6', '9', 'C', 'G', 'E', 'S', 'Z', 'b']) {
    for (const slant of [0, .25]) {
      const score = glyphScore(img => drawGlyph(img, ch, 30, 30, 24, { slant }));
      assert.ok(score < .78, `"${ch}" slant=${slant}: ${score.toFixed(2)}`);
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
  drawThree(img, 120, 75, 22, { style: 'serif', slant: 0 });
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

test('real bold italic 3 bitmaps score as a 3; mirrored and upside-down ones do not', () => {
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

  const score = (rows, turn = r => r) => {
    const grid = turn(rows), h = grid.length, w = grid[0].length;
    return bestThree(Uint8Array.from(grid.join(''), c => c === '#' ? 1 : 0), w, h);
  };
  const mirror = rows => rows.map(r => [...r].reverse().join(''));
  const turned = rows => mirror(rows).reverse();
  for (const [name, rows] of [['REAL_A', REAL_A], ['REAL_B', REAL_B]]) {
    assert.ok(score(rows) >= .72, `${name}: ${score(rows).toFixed(2)}`);
    assert.ok(score(rows, mirror) < .68, `${name} mirrored: ${score(rows, mirror).toFixed(2)}`);
    assert.ok(score(rows, turned) < .68, `${name} upside down: ${score(rows, turned).toFixed(2)}`);
  }
});

test('a figure in a measure already right is not passed over in silence', () => {
  const w = 240, img = white(w, 320);
  drawThree(img, 120, 75, 24, { style: 'serif', slant: 0 });
  const mask = binarize(img, 155);
  const events = [70, 120, 170, 215].map(x => ({ kind: 'note', x, y: 160, dur: 'q', dots: 0 }));
  const st = { w, clean: mask.data, arcs: Uint8Array.from(mask.data), blobs: components(mask), events, stems: [] };
  const found = findTriplets(st, { from: 40, to: 235, beats: 4 });
  assert.equal(found.length, 0);
  assert.deepEqual(found.doubts.map(d => d.text), ['this measure may contain a triplet, check it']);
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
