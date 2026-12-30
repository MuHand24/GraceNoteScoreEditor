// The old single `credits` line, split into lyricist and composer where its form is obvious.
// `credits` itself is never changed; `rest` is what was not understood and is still printed.

const LABELS = new RegExp([
  // 詞曲 / 詞 / 曲 (編曲, 配詞 and the like are something else)
  '(?<![編配原改中譯歌選副])(?<both>作?詞\\s*[/、&與和]?\\s*作?曲|作?曲\\s*[/、]?\\s*作?詞)\\s*[:：]',
  '(?<![編配原改中譯歌選副])(?<zhLyrics>[作填]?詞)\\s*[:：]',
  '(?<![編配原改中譯歌選副插])(?<zhMusic>作?曲)\\s*[:：]',
  '(?<![A-Za-z])(?<enBoth>(?:words?|lyrics?)\\s*(?:and|&|/)\\s*music|music\\s*(?:and|&|/)\\s*(?:words|lyrics?))(?:\\s+by\\b\\s*[:：]?|\\s*[:：])',
  '(?<![A-Za-z])(?<enLyrics>words|lyrics?)(?:\\s+by\\b\\s*[:：]?|\\s*[:：])',
  '(?<![A-Za-z])(?<enMusic>music)(?:\\s+by\\b\\s*[:：]?|\\s*[:：])',
  // other labels only end the name before them
  '(?<other>(?:英文|中文)?(?:翻譯|譯詞|中譯|譯)\\s*[:：]|編曲\\s*[:：]|(?<![A-Za-z])(?:(?:translat|arrang)\\w*(?:\\s+by\\b\\s*[:：]?|\\s*[:：])|copyright\\b|©))',
].join('|'), 'giu');

const tidy = text => text.replace(/^[\s,，;；|/、]+|[\s,，;；|/、]+$/g, '');

export function parseCredits(credits) {
  const found = { lyricist: [], composer: [] }, rest = [];
  for (const line of String(Array.isArray(credits) ? credits.join('\n') : credits ?? '').split(/\r?\n/)) {
    const marks = [...line.matchAll(LABELS)];
    const before = tidy(line.slice(0, marks[0]?.index ?? line.length));
    if (before) rest.push(before);
    marks.forEach((mark, i) => {
      const g = mark.groups;
      const value = tidy(line.slice(mark.index + mark[0].length, marks[i + 1]?.index ?? line.length));
      if (g.other) rest.push(tidy(`${mark[0].trim()}${/[:：]\s*$/.test(mark[0]) ? '' : ' '}${value}`));
      else if (value) {
        if (g.both || g.enBoth || g.zhLyrics || g.enLyrics) found.lyricist.push(value);
        if (g.both || g.enBoth || g.zhMusic || g.enMusic) found.composer.push(value);
      } else rest.push(mark[0]);
    });
  }
  return { lyricist: found.lyricist.join('、'), composer: found.composer.join('、'), rest: rest.join('  ') };
}

/** Fill lyricist and composer from credits when the score has neither. */
export function splitCredits(score) {
  if (!score.credits || score.lyricist || score.composer) return score;
  const { lyricist, composer } = parseCredits(score.credits);
  return lyricist || composer ? { ...score, lyricist, composer } : score;
}

/** For stored scores: only those saved before these fields existed, so a field the user emptied stays empty. */
export const upgradeScore = score => score.lyricist === undefined && score.composer === undefined ? splitCredits(score) : score;
