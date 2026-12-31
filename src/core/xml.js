// A small XML reader and writer helpers, enough for MusicXML; works in browsers, workers and Node.

const NAMED = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const decode = s => s.replace(/&(#x[0-9a-fA-F]+|#\d+|\w+);/g, (all, e) => {
  if (e[0] !== '#') return NAMED[e] ?? all;
  const code = e[1] === 'x' ? parseInt(e.slice(2), 16) : Number(e.slice(1));
  return code <= 0x10ffff ? String.fromCodePoint(code) : all;
});

// eslint-disable-next-line no-control-regex
export const escapeXml = s => String(s).replace(/[\x00-\x08\x0b\x0c\x0e-\x1f]/g, '')
  .replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]).replace(/\r/g, '&#13;');

// comment | CDATA | processing instruction | DOCTYPE | end tag | start tag | text
const PART = /<!--[\s\S]*?-->|<!\[CDATA\[([\s\S]*?)\]\]>|<\?[\s\S]*?\?>|<!DOCTYPE[^[>]*(?:\[[\s\S]*?\])?\s*>|<\/([^\s>]+)\s*>|<([^\s/>!?]+)((?:\s+[^\s=/>]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>|([^<]+)|(<)/g;

/** Parse to { name, attrs, children, text, nodes }; throws on anything that is not well formed. */
export function parseXml(source) {
  const root = { name: '#document', attrs: {}, children: [], text: '', nodes: [] };
  const open = [root];
  for (const m of String(source).replace(/^\uFEFF/, '').matchAll(PART)) {
    const [, cdata, end, start, attrs, selfClosing, text, bad] = m;
    const top = open.at(-1);
    if (bad) throw new Error('invalid XML');
    if (cdata !== undefined) { top.text += cdata; top.nodes.push(cdata); }
    else if (text !== undefined) { const t = decode(text); top.text += t; top.nodes.push(t); }
    else if (end) {
      if (open.length < 2 || top.name !== end) throw new Error(`invalid XML: unexpected </${end}>`);
      open.pop();
    } else if (start) {
      const el = { name: start, attrs: {}, children: [], text: '', nodes: [] };
      for (const a of attrs.matchAll(/([^\s=]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) el.attrs[a[1]] = decode(a[2] ?? a[3]);
      top.children.push(el);
      top.nodes.push(el);
      if (!selfClosing) open.push(el);
    }
  }
  if (open.length !== 1 || !root.children.length) throw new Error('invalid XML: unfinished document');
  return root;
}

export const child = (el, name) => el?.children.find(c => c.name === name);
export const all = (el, name) => el?.children.filter(c => c.name === name) ?? [];
/** Text of the element reached by following child names, or undefined. */
export function textAt(el, ...path) {
  for (const name of path) el = child(el, name);
  return el?.text.trim();
}
