import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { newMeasure } from '../../src/core/score.js';
import { renderSheet } from '../../src/view/sheet.js';
import { renderOverview, sheetOrder } from '../../src/view/pdf.js';
import { engrave } from '../../src/view/engrave.js';
import { notes } from './fixtures.js';

vm.runInThisContext(`(function (self) { var exports, module, define; ${readFileSync(new URL('../../vendor/vexflow.js', import.meta.url), 'utf8')}\n }).call(globalThis, globalThis)`);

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

function texts(node, out = []) {
  if (node.tagName === 'text') out.push({ text: node.textContent, x: +node.attrs.x, y: +node.attrs.y, anchor: node.attrs['text-anchor'] });
  for (const child of node.children ?? []) texts(child, out);
  return out;
}

const topRight = svg => texts(svg).find(t => t.y === 36 && t.anchor === 'end')?.text;
const titleY = svg => texts(svg).find(t => t.y > 50 && t.y < 120 && t.text.includes('測試曲'))?.y;

function longScore({ key = 'G', originalKey, tempo = 80, bars = 48, changes = {} } = {}) {
  return {
    title: '測試曲',
    key,
    originalKey,
    time: '4/4',
    tempo,
    measures: Array.from({ length: bars }, (_, i) => newMeasure({
      notes: notes('q:G4 q:A4 q:B4 q:C5', 2),
      chords: [{ at: 0, text: 'G' }],
      section: i === 0 ? 'V1' : i === 16 ? 'C' : null,
      key: changes[i] ?? null,
      newSystem: i > 0 && i % 4 === 0,
    })),
  };
}

test('later pages name the key in force at their first measure and omit 原調 when it differs from the first key', () => {
  withDom(() => {
    for (const notation of ['staff', 'jianpu']) {
      const prefix = notation === 'jianpu' ? '1=' : 'Key ';
      // Key change in the middle of page 1 carries into page 2
      const mid = longScore({ key: 'G', originalKey: 'F', bars: 48, changes: { 8: 'Ab' } });
      const pages = renderSheet(mid, { notation });
      assert.ok(pages.length >= 2, `${notation}: expected multiple pages, got ${pages.length}`);
      assert.equal(topRight(pages[0]), `${prefix}G   原調 F   ♩= 80`);
      assert.equal(topRight(pages[1]), `${prefix}Ab   ♩= 80`);

      // Modulation back to the song's first key restores 原調 on that page
      const back = longScore({ key: 'G', originalKey: 'F', bars: 96, changes: { 8: 'Ab', 64: 'G' } });
      const backPages = renderSheet(back, { notation });
      assert.ok(backPages.length >= 3, `${notation}: expected >=3 pages, got ${backPages.length}`);
      assert.equal(topRight(backPages[0]), `${prefix}G   原調 F   ♩= 80`);
      assert.equal(topRight(backPages[1]), `${prefix}Ab   ♩= 80`);
      assert.equal(topRight(backPages.at(-1)), `${prefix}G   原調 F   ♩= 80`);

      // Song without a key change keeps 原調 on every page
      const plain = longScore({ key: 'G', originalKey: 'F', bars: 48 });
      const plainPages = renderSheet(plain, { notation });
      assert.ok(plainPages.length >= 2);
      for (const p of plainPages) assert.equal(topRight(p), `${prefix}G   原調 F   ♩= 80`);
    }
  });
});

test('a key change ON the first measure of a later page counts for that page header', () => {
  withDom(() => {
    for (const notation of ['staff', 'jianpu']) {
      const prefix = notation === 'jianpu' ? '1=' : 'Key ';
      // First find how many 4-bar systems fit on page 1
      const probe = renderSheet(longScore({ key: 'G', originalKey: 'G', bars: 48 }), { notation });
      assert.ok(probe.length >= 2);
      // Count systems drawn on page 1 (direct <g> children inside the scaled body group)
      const bodyGroups = probe[0].children.find(c => c.tagName === 'g' && c.attrs.transform?.startsWith('scale('));
      const firstOfPage2 = bodyGroups.children.length * 4;
      const onBreak = longScore({ key: 'G', originalKey: 'F', bars: 48, changes: { [firstOfPage2]: 'Bb' } });
      const pages = renderSheet(onBreak, { notation });
      assert.ok(pages.length >= 2);
      assert.equal(topRight(pages[0]), `${prefix}G   原調 F   ♩= 80`);
      assert.equal(topRight(pages[1]), `${prefix}Bb   ♩= 80`);
    }
  });
});

test('pagination measures the real header of later pages when order-line wrapping changes', () => {
  withDom(() => {
    // 16 tags wrap next to "1=G   原調 F   ♩= 80" (page 1) but fit on one line next to "1=Ab   ♩= 80" (page 2).
    const order16 = Array.from({ length: 16 }, () => 'V1');
    const score = longScore({ key: 'G', originalKey: 'F', bars: 48, changes: { 8: 'Ab' } });
    const pages = renderSheet(score, { order: order16, notation: 'jianpu' });
    assert.ok(pages.length >= 2);
    assert.ok(titleY(pages[0]) > titleY(pages[1]), `expected page 1 title (${titleY(pages[0])}) lower than page 2 (${titleY(pages[1])}) because order wraps with 原調`);

    // Order fits on 1 line next to "Key G" (page 1) but wraps to 2 lines next to wider "Key Ab" (page 2).
    // Stepping copyright line count sweeps `bottom` through an entire system height so a wrong page-2
    // header measurement during pagination would necessarily overflow the footer on at least one step.
    const orderWrap = [...Array.from({ length: 16 }, () => 'V1'), 'Tag', 'Tag'];
    const copyrightLine = '測試版權文字測試版權文字測試版權文字測試版權文字測試版權文字測試版權文字測試版權文字';
    let checked = 0;
    for (let k = 0; k <= 8; k++) {
      const copyright = Array.from({ length: k }, () => copyrightLine).join(' ');
      const score2 = { ...longScore({ key: 'G', tempo: null, bars: 80, changes: { 8: 'Ab' } }), copyright };
      const pages2 = renderSheet(score2, { order: orderWrap, notation: 'staff' });
      assert.ok(pages2.length >= 3, `k=${k}: expected >=3 pages, got ${pages2.length}`);
      assert.equal(topRight(pages2[0]), 'Key G');
      assert.equal(topRight(pages2[1]), 'Key Ab');
      assert.ok(titleY(pages2[1]) > titleY(pages2[0]), `k=${k}: page 2 title should sit lower than page 1`);

      const body0 = pages2[0].children.find(c => c.tagName === 'g' && c.attrs.transform?.startsWith('scale('));
      const scale = parseFloat(body0.attrs.transform.slice(6));
      const systems = engrave(score2, { width: (595 - 68) / scale });
      // Footer's highest text element (first copyright line or engraved line)
      const footerTop = Math.min(...texts(pages2[1]).filter(t => t.y > 700).map(t => t.y)) - 9;
      let idx = 0;
      for (const page of pages2) {
        const body = page.children.find(c => c.tagName === 'g' && c.attrs.transform?.startsWith('scale('));
        for (const sys of body.children) {
          const y = parseFloat(/translate\([^ ]+ ([^)]+)\)/.exec(sys.attrs.transform)?.[1] ?? '0') * scale;
          const sysBottom = y + systems[idx].height * scale;
          assert.ok(sysBottom <= footerTop + 1e-6, `k=${k} system ${idx} bottom ${sysBottom} exceeded footer limit ${footerTop}`);
          idx++;
        }
      }
      assert.equal(idx, systems.length);
      checked++;
    }
    assert.equal(checked, 9);
  });
});

test('overview and sheet agree on 歌序 when a week item has an empty order', () => {
  withDom(() => {
    const base = longScore({ key: 'G', bars: 20 });
    for (const [label, s, want] of [
      ['score has its own order', { ...base, order: ['C', 'V1'] }, ['C', 'V1']],
      ['score has empty order, falls back to printed sections', { ...base, order: [] }, ['V1', 'C']],
    ]) {
      const order = sheetOrder([], s);
      assert.deepEqual(order, want, label);
      const [cover] = renderOverview({ title: '主日歌單', items: [{ title: s.title, key: s.key, order }] });
      const [sheet] = renderSheet(s, { order });
      const coverTags = texts(cover).filter(t => t.y > 110 && want.includes(t.text)).map(t => t.text);
      const sheetTags = texts(sheet).filter(t => t.y === 36 && !t.anchor).map(t => t.text);
      assert.deepEqual(coverTags, want, `${label}: overview`);
      assert.deepEqual(sheetTags, want, `${label}: sheet`);
    }
  });
});
