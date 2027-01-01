// Song sections: kinds, colours and names. The music shows the full English name, the 歌序 the short tag.

export const SECTIONS = [
  { kind: 'V', name: 'Verse', color: '#b7c9ea' },
  { kind: 'C', name: 'Chorus', color: '#ffe66b' },
  { kind: 'PC', name: 'Pre-Chorus', color: '#ffcf9e' },
  { kind: 'B', name: 'Bridge', color: '#f8bfd2' },
  { kind: 'Tag', name: 'Tag', color: '#c9e8a6' },
  { kind: 'I', name: 'Intro', color: '#d9dce3' },
  { kind: 'Int', name: 'Interlude', color: '#d9dce3' },
  { kind: 'O', name: 'Outro', color: '#d9dce3' },
];

/** Offered for a 歌序. */
export const TAGS = ['I', 'V', 'V1', 'V2', 'V3', 'PC', 'C', 'C1', 'C2', 'B', 'Int', 'Tag', 'O'];
/** Offered for a place in the music: verses share their music, so they carry no number there. */
export const MUSIC_TAGS = TAGS.filter(t => !/^V\d/.test(t));

/** 'V1' -> 'V'; null for something that is not a section tag. */
export function kindOf(tag) {
  const m = /^(PC|Tag|Int|V|C|B|I|O)\d*$/.exec(tag ?? '');
  return m ? m[1] : null;
}

/** What stands on the music: 'V1' -> 'Verse' (never numbered), 'C2' -> 'Chorus 2'; other text as it is. */
export function nameOf(tag) {
  const kind = kindOf(tag);
  if (!kind) return tag ?? '';
  const { name } = SECTIONS.find(s => s.kind === kind), number = tag.slice(kind.length);
  return number && kind !== 'V' ? `${name} ${number}` : name;
}

/** Highlighter colour of a tag, or null. */
export const colorOf = tag => SECTIONS.find(s => s.kind === kindOf(tag))?.color ?? null;

const NAMES = [
  [/^(pre[- ]?(chorus|ch?\b\.?)|導歌|导歌|前副歌)/, 'PC'], [/^(verse|vs\b\.?|主歌)/, 'V'], [/^(chorus|refrain|chor?\b\.?|副歌)/, 'C'], [/^(bridge|br(dg)?\b\.?|橋段|桥段|橋樑|橋|桥)/, 'B'],
  [/^(interlude|inter\b\.?|instrumental|間奏|间奏|過門|过门)/, 'Int'], [/^(intro(duction)?|前奏)/, 'I'], [/^(outro|ending|尾奏|尾聲|尾声)/, 'O'], [/^tag/, 'Tag'],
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
