// Chord symbols <-> MusicXML <harmony>.
import { escapeXml, child, all, textAt } from './xml.js';

const KINDS = [ // suffix, MusicXML kind; the first suffix of a kind is the one written back
  ['', 'major'], ['m', 'minor'], ['7', 'dominant'], ['maj7', 'major-seventh'], ['m7', 'minor-seventh'], ['dim', 'diminished'],
  ['dim7', 'diminished-seventh'], ['+', 'augmented'], ['+7', 'augmented-seventh'], ['m7b5', 'half-diminished'], ['mM7', 'major-minor'],
  ['6', 'major-sixth'], ['m6', 'minor-sixth'], ['9', 'dominant-ninth'], ['maj9', 'major-ninth'], ['m9', 'minor-ninth'],
  ['11', 'dominant-11th'], ['maj11', 'major-11th'], ['m11', 'minor-11th'], ['13', 'dominant-13th'], ['maj13', 'major-13th'],
  ['m13', 'minor-13th'], ['sus4', 'suspended-fourth'], ['sus2', 'suspended-second'], ['5', 'power'],
];
const ALIASES = { M7: 'maj7', sus: 'sus4', aug: '+', min: 'm', min7: 'm7', '°': 'dim', '°7': 'dim7', 'ø': 'm7b5', 'ø7': 'm7b5', '-': 'm', '-7': 'm7' };

const ALTER = { '#': 1, '♯': 1, b: -1, '♭': -1 };
const SIGN = a => a > 0 ? '#'.repeat(a) : 'b'.repeat(-a);

function kindOfSuffix(suffix) {
  const s = ALIASES[suffix] ?? suffix;
  let best = KINDS[0];
  for (const k of KINDS) if (s.startsWith(k[0]) && k[0].length > best[0].length) best = k;
  return best[1];
}

function isWrapped(s) {
  if (!s.startsWith('(') || !s.endsWith(')')) return false;
  let depth = 0;
  for (let i = 0; i < s.length - 1; i++) {
    if (s[i] === '(') depth++;
    else if (s[i] === ')' && --depth === 0) return false;
  }
  return depth === 1;
}

/** "F#m7/A" -> structured parts; null when there is no root or bass to speak of. */
export function splitChord(text) {
  const raw = text.trim(), paren = isWrapped(raw);
  const body = paren ? raw.slice(1, -1).trim() : raw;
  const m = /^(?:([A-G])([#♯b♭]?))?([^/]*?)(?:\/([A-G])([#♯b♭]?))?$/.exec(body);
  if (!m || (!m[1] && !m[4]) || (!m[1] && m[3])) return null;
  return { step: m[1], alter: ALTER[m[2]] ?? 0, suffix: m[3], bass: m[4], bassAlter: ALTER[m[5]] ?? 0, paren };
}

const pitchXml = (tag, step, alter, hide) =>
  `<${tag}><${tag}-step${hide ? ' text=""' : ''}>${step}</${tag}-step>${alter ? `<${tag}-alter>${alter}</${tag}-alter>` : ''}</${tag}>`;

export function harmonyXml(text, offset) {
  const c = splitChord(text);
  let body;
  if (!c) body = `${pitchXml('root', 'C', 0, true)}<kind text="${escapeXml(text)}">none</kind>`;
  else {
    body = c.step ? `${pitchXml('root', c.step, c.alter)}<kind text="${escapeXml(c.suffix)}">${kindOfSuffix(c.suffix)}</kind>`
      : `${pitchXml('root', 'C', 0, true)}<kind text="">none</kind>`;
    if (c.bass) body += pitchXml('bass', c.bass, c.bassAlter);
  }
  const plain = c ? (c.step ? c.step + SIGN(c.alter) + c.suffix : '') + (c.bass ? '/' + c.bass + SIGN(c.bassAlter) : '') : text;
  if (offset) body += `<offset>${offset}</offset>`;
  // brackets and ♭♯ spelling have no field of their own
  if (plain !== text) body += `<footnote>${escapeXml(text)}</footnote>`;
  return `<harmony>${body}</harmony>`;
}

export function harmonyText(el) {
  const note = textAt(el, 'footnote');
  if (note) return note;
  const part = tag => {
    const p = child(el, tag), step = child(p, `${tag}-step`);
    if (!step || step.attrs.text === '') return '';
    return step.text.trim() + SIGN(Math.round(Number(textAt(p, `${tag}-alter`) ?? 0)));
  };
  const root = part('root'), bass = part('bass'), kind = child(el, 'kind'), value = kind?.text.trim();
  let suffix = kind?.attrs.text;
  if (suffix === undefined) {
    suffix = KINDS.find(k => k[1] === value)?.[0] ?? '';
    for (const d of all(el, 'degree')) {
      const n = textAt(d, 'degree-value'), a = Math.round(Number(textAt(d, 'degree-alter') ?? 0));
      const type = textAt(d, 'degree-type');
      suffix += type === 'subtract' ? `(no${n})` : type === 'add' && !a ? `(add${n})` : `(${SIGN(a)}${n})`;
    }
  }
  if (!root) return bass ? '/' + bass : value === 'none' ? suffix || 'N.C.' : '';
  return root + suffix + (bass ? '/' + bass : '');
}
