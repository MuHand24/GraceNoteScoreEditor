// Song sections: kinds, highlighter colours and the names printed on scores. Only English letters are shown.

export const SECTIONS = [
  { kind: 'V', name: 'Verse', color: '#b7c9ea' },
  { kind: 'C', name: 'Chorus', color: '#ffe66b' },
  { kind: 'PC', name: 'Pre-Chorus', color: '#ffcf9e' },
  { kind: 'B', name: 'Bridge', color: '#f8bfd2' },
  { kind: 'Tag', name: 'Tag', color: '#c9e8a6' },
  { kind: 'I', name: 'Intro', color: '#d9dce3' },
  { kind: 'O', name: 'Outro', color: '#d9dce3' },
];

export const TAGS = ['I', 'V', 'V1', 'V2', 'V3', 'PC', 'C', 'C1', 'C2', 'B', 'Tag', 'O'];

/** 'V1' -> 'V'; null for something that is not a section tag. */
export function kindOf(tag) {
  const m = /^(PC|Tag|V|C|B|I|O)\d*$/.exec(tag ?? '');
  return m ? m[1] : null;
}

/** Highlighter colour of a tag, or null. */
export const colorOf = tag => SECTIONS.find(s => s.kind === kindOf(tag))?.color ?? null;

const NAMES = [
  [/^(pre-?chorus|導歌)/, 'PC'], [/^(verse|主歌)/, 'V'], [/^(chorus|refrain|副歌)/, 'C'], [/^(bridge|橋段|橋)/, 'B'],
  [/^(intro(duction)?|interlude|前奏|間奏)/, 'I'], [/^(outro|ending|尾奏|尾聲)/, 'O'], [/^tag/, 'Tag'],
];

/** 'Verse 1' -> 'V1', '副歌' -> 'C'; null if the text does not name a section. */
export function fromPrinted(text) {
  const t = String(text ?? '').trim().replace(/^[\[【(（]\s*|\s*[\]】)）:：.]+$/g, '').trim();
  if (kindOf(t)) return t;
  const low = t.toLowerCase();
  for (const [re, kind] of NAMES) {
    const m = re.exec(low);
    if (!m) continue;
    const rest = /^\s*([1-9一二三]?)$/.exec(low.slice(m[0].length));
    if (!rest) return null;
    return kind + (rest[1] ? '一二三'.indexOf(rest[1]) + 1 || rest[1] : '');
  }
  return null;
}
