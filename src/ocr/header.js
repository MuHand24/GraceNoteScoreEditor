// Printed text outside the music → score fields and section names. Pure.
import { parseCredits } from '../core/credits.js';
import { fromPrinted } from '../core/sections.js';
import { isHan } from './chars.js';

// phrases: [{ x0, y0, x1, y1, h, text, conf }]
const han = text => [...text].filter(isHan).length;
const letters = text => (text.match(/[A-Za-z]/g) ?? []).length;
const SCRIPTURE = /\d+\s*[:：]\s*\d+/;
const CREDIT = /[詞词曲譯译]\s*[:：]|[詞词曲譯译]\s*(\d{4})?$|translat|\b(words|music|lyrics)\b/i;
const CHORD = /^\(?[A-G][#b♯♭]?(maj|min|m|sus|dim|aug|add)?\d*(\/[A-G][#b♯♭]?)?\)?$/;
const COPYRIGHT = /^\s*(copyright\b|©|ⓒ|[(（]c[)）])/i;

/** 'Verse 1' in a box above the music → 'V1'. Letters that could be a chord (C, B7, C11) are no names; V1 and PC are. */
export function sectionTag(text) {
  const t = String(text).replace(/^[^\p{L}]+|[^\p{L}\p{N}]+$/gu, '').replace(/^([間间])[賽赛]$/, '$1奏'); // the recogniser's slip
  if (/^[A-G]\d*$/.test(t)) return null;
  return t.length >= 3 || isHan(t[0]) && t.length >= 2 || /^(V\d|PC)$/.test(t) ? fromPrinted(t) : null;
}

/**
 * The section name in a phrase, alone or beside chords on the same row ('F 【Chorus】', 'Intro|Bb/D').
 * chars: [{ c, x }] → { tag, x0, x1 } (the middles of its first and last letter), or null. Next to other words
 * ('To Chorus') it is no name.
 */
export function sectionIn(chars) {
  const words = [];
  let word = null;
  for (const o of chars) {
    if (/[\s|｜[\]【】「」]/.test(o.c)) { word = null; continue; }
    if (!word) words.push(word = { text: '', x0: o.x });
    word.text += o.c;
    word.x1 = o.x;
  }
  const rest = words.filter(w => !CHORD.test(w.text));
  // names stand together, not with a chord between them
  if (!rest.length || words.indexOf(rest.at(-1)) - words.indexOf(rest[0]) !== rest.length - 1) return null;
  const tag = sectionTag(rest.map(w => w.text).join(' '));
  return tag && { tag, x0: rest[0].x0, x1: rest.at(-1).x1 };
}

/** The copyright line exactly as printed, with its continuation lines. */
export function copyrightOf(phrases) {
  const first = phrases.find(p => COPYRIGHT.test(p.text));
  if (!first) return null;
  let text = first.text.trim(), conf = first.conf, last = first;
  for (const p of phrases) {
    if (p === first || p.page !== first.page || p.y0 < last.y1 - last.h * .3 || p.y0 - last.y1 > last.h) continue;
    if (han(p.text) || !(/[,/&-]$/.test(text) || /^[a-z]/.test(p.text) || /rights reserved|administ|permission|used by|CCLI/i.test(p.text))) continue;
    text += ` ${p.text.trim()}`; conf = Math.min(conf, p.conf); last = p;
  }
  return { text, conf };
}

// the height of the whole phrase: in a split character like 祢 no single piece is full height
const tall = p => p.y1 - p.y0;

function titleOf(phrases) {
  const usable = phrases.filter(p => han(p.text) >= 1 && !CREDIT.test(p.text) && !SCRIPTURE.test(p.text) && !/[=＝]|版權|版权|www\.|速度/.test(p.text));
  // widely spaced titles come as several phrases of one line: take the largest line that holds two characters
  let line = null, big = null;
  for (const p of [...usable].sort((a, b) => tall(b) - tall(a))) {
    const same = usable.filter(q => Math.abs(q.y0 + q.y1 - p.y0 - p.y1) < tall(p) && tall(q) > tall(p) * .7 && tall(q) < tall(p) * 1.4).sort((a, b) => a.x0 - b.x0);
    if (han(same.map(q => q.text).join('')) >= 2) { line = same; big = p; break; }
  }
  if (!line) return null;
  const others = phrases.filter(p => !line.includes(p) && han(p.text)).map(tall).sort((a, b) => a - b);
  const text = line.map(p => p.text.trim()).join('');
  const split = /^(.*?)\s*[（(]\s*([A-Za-z][^）)]*)[）)]?\s*$/.exec(text);
  return {
    text: (split ? split[1] : text).replace(/\s+(?=\p{Script=Han})|(?<=\p{Script=Han})\s+/gu, '').trim(),
    english: split && !han(split[2]) ? split[2].trim() : '',
    conf: Math.min(...line.map(p => p.conf)),
    large: !others.length || tall(big) >= 1.2 * others[others.length >> 1],
    box: { x0: line[0].x0, x1: line.at(-1).x1, y1: big.y1, h: tall(big) },
  };
}

function englishTitle(phrases, box) {
  const below = phrases.filter(p => !han(p.text) && letters(p.text) >= 2 && !/translat|[=＝@:：]|www\.|copyright|©/i.test(p.text)
    && p.y0 > box.y1 - box.h * .2 && p.y0 - box.y1 < box.h * 1.6 && tall(p) > box.h * .3).sort((a, b) => a.y0 - b.y0);
  const first = below.find(p => p.x0 < box.x1 && p.x1 > box.x0);
  if (!first) return null;
  const line = below.filter(p => Math.abs(p.y0 + p.y1 - first.y0 - first.y1) < first.h).sort((a, b) => a.x0 - b.x0);
  const text = line.map(p => p.text.trim()).join(' ');
  // the chord symbols over the first line can stand as close to the title as a subtitle does
  return letters(text) >= 5 && !text.split(/\s+/).every(word => CHORD.test(word)) ? { text, conf: Math.min(...line.map(p => p.conf)) } : null;
}

/** head: phrases above the first system of page 1; all: every phrase outside the music. */
export function readHeader(head, all) {
  const fields = {}, conf = {};
  const put = (name, value, sure = 1) => { if (value && !fields[name]) { fields[name] = value; conf[name] = sure; } };
  const title = titleOf(head);
  if (title) {
    put('title', title.text, title.large ? title.conf : 0);
    put('titleEn', title.english, title.conf);
    const english = englishTitle(head, title.box);
    if (english) put('titleEn', english.text.trim(), english.conf);
  }
  for (const p of head) {
    let text = p.text.trim();
    if (COPYRIGHT.test(text)) continue;
    // a long list of names runs over two lines: the one above ends in a comma
    if (CREDIT.test(text)) {
      const above = head.find(q => q !== p && /[、，,]$/.test(q.text.trim()) && p.y0 - q.y1 > -p.h * .3 && p.y0 - q.y1 < p.h && q.x0 < p.x1 && q.x1 > p.x0);
      if (above) text = above.text.trim() + text;
    }
    const tempo = /(?:^|[^0-9\s])\s*[=＝]\s*(\d{2,3})(?!\d)/.exec(text) ?? /速度\s*[:：]?\s*(\d{2,3})/.exec(text);
    if (tempo && +tempo[1] >= 40 && +tempo[1] <= 240) put('tempo', +tempo[1], p.conf);
    if (SCRIPTURE.test(text) && han(text)) put('subtitle', text.replace(/^[〔\[【（(\s]+|[〕\]】）)\s]+$/g, '').replace(/\s*；\s*/g, '；').replace(/\s*;\s*/g, '; ').replace(/(\d)\s*,\s*/g, '$1, ').replace(/(\d)\s*([:：])\s*(?=\d)/g, '$1$2'), p.conf);
    const translator = /(?:english\s*)?translat(?:ion|ed|or)(?:\s+by)?\s*[:：]\s*(.+)$/i.exec(text) ?? /(?:英文翻譯|翻譯|譯詞)\s*[:：]\s*(.+)$/.exec(text);
    if (translator) { put('translator', translator[1].trim(), p.conf); continue; }
    if (!CREDIT.test(text)) continue;
    const known = text.replace(/词(?=\s*[:：曲]|\s*(\d{4})?$)|(?<=曲\s*[/、]?)词/g, '詞');
    // "name 詞曲" and "name 詞 1818": the label after the name
    const after = /^([^:：]{2,}?)\s*(詞曲|詞|曲|[譯译])\s*(?:\d{4})?$/.exec(known);
    if (after) {
      const name = after[1].trim();
      if (/[譯译]/.test(after[2])) put('translator', name, p.conf);
      if (after[2].includes('詞')) put('lyricist', name, p.conf);
      if (after[2].includes('曲')) put('composer', name, p.conf);
    } else {
      const found = parseCredits(known);
      put('lyricist', found.lyricist, p.conf);
      put('composer', found.composer, p.conf);
    }
  }
  const copyright = copyrightOf(all);
  if (copyright) put('copyright', copyright.text, copyright.conf);
  return { fields, conf };
}
