// The questions put to the vision model. Its result format is the reader's own, so one converter serves both.

const TOKENS = `NOTES: tokens separated by spaces, each PITCH/DURATION.

Pitch, jianpu: the printed digit 1-7. Add ' for each dot above it and , for each dot below it. Put # or b before the digit if printed. A dot below may sit under the underlines: look for it on every digit.
Pitch, staff: letter and octave as written, middle C = C4, bottom line of the treble staff = E4. Do not apply the key signature. Add #, b or n after the letter only where an accidental is printed next to the note, e.g. Bb4.
Rest: 0. Slash notation (rhythm slashes): X.

Duration: w whole, h half, q quarter, e eighth, s sixteenth, t thirty-second. Add . for a dotted note (.. for double-dotted). Add *3 for every note and rest inside a triplet, before any ~, ( or ), e.g. 6/q*3, 1/e*3 2/e*3 3/e*3, or E4/q*3 0/q*3 G4/q*3.
Jianpu durations: no underline = q, one underline = e, two = s. Each dash after a note adds one beat to it: "5 -" is 5/h, "5 - -" is 5/h., "5 - - -" is 5/w. Do not output dashes. A dot to the right of the digit makes it dotted.
Count the underlines beneath each digit separately, including 0. In a group, the top underline usually runs under every digit and the second underline only under some of them: "0 6 5" with one line under all three and a second line under only 6 and 5 is 0/e 6/s 5/s, not 0/s 6/s 5/e. Digits joined by one unbroken top underline normally add up to one beat; check each group this way, because a wrong split can still give a correct measure total.

Ties and slurs: add ~ to the end of a token if a curve joins it to the next note and both have the same pitch, including across a barline or line break. For a curve joining different pitches, add ( to the end of the first token and ) to the end of the last.`;

export const PAGE_PROMPT = `You are transcribing a printed lead sheet (one melody line, chord symbols, lyrics) into JSON. The score is either jianpu (numbered notation) or a treble staff. If both are printed, transcribe the staff. The images are its pages in order; number measures and systems through all pages.

Transcribe exactly what is printed. Do not use your memory of the song, and do not correct, simplify or complete the music. Work system by system, measure by measure. Output one JSON object and nothing else.

{
  "title": "", "subtitle": "",
  "title_en": null,        // the English title, if one is printed
  "lyricist": null, "composer": null,   // names only; the same name in both for "詞曲"
  "translator": null,      // who translated the lyrics
  "copyright": null,       // the English copyright line, exactly as printed
  "credits": "",           // any other credit text, e.g. the arranger
  "notation": "jianpu" or "staff",
  "key": "D",            // jianpu: the letter after "1="; staff: major key of the key signature
  "time": "4/4", "tempo": 64,   // null if not printed
  "measures": [
    {
      "n": 1,                    // count from 1, including a pickup measure
      "system": 1,               // printed line it is on
      "section": null,           // "Verse", "Chorus"... if printed at this measure
      "start": null,             // "repeat" if it begins with a repeat sign
      "end": null,               // "repeat", "double" or "final"
      "ending": null,            // 1 or 2 if under a first/second ending bracket
      "key_change": null,        // new major key if the key signature changes here
      "marks": [],               // "Fine", "D.C.", "D.S.", "Segno", "Coda"
      "notes": "1/q 3/e 5/e~ 5/e 6,/e 7,/q",
      "chords": [[1, "C"], [3, "G/B"]],   // [beat, symbol]; beat 1 is the first, 2.5 is halfway through beat 2
      "lyrics": [["word", "word"]],          // one list per lyric line
      "unsure": []                            // short notes on anything hard to read
    }
  ]
}

${TOKENS}

HEADER AND FOOTER: copy names and titles as printed. "copyright" is the English line, including the year, the owner and any CCLI number; not the Chinese copyright notice. Use null for whatever is not printed.

CHORDS: copy the symbol as printed. If two rows of chords are printed for different keys, use the row matching "key". Ignore guitar fingering diagrams.

LYRICS: Chinese lyrics only, copied in the printed script. If there are several verses, one list per verse. Each list has exactly one entry per note token that is not a rest; use "" for a note with no syllable under it, such as the second note of a tie. Keep punctuation with the character before it.

CHECK: before answering, add up the durations in each measure. If a measure does not match the time signature, look at the image again. If it still does not match, keep what is printed and say so in "unsure"; pickup measures may be short.`;

/** crops: [{ label, key, time }] in the order of the images. */
export function cropPrompt(notation, crops) {
  const list = crops.map(c => `Image ${c.label}: one measure, key ${c.key}, time ${c.time}`).join('\n');
  return `Each image is an enlarged piece of a printed ${notation === 'staff' ? 'treble staff' : 'jianpu (numbered notation)'} lead sheet showing one measure; its label is written in the top left corner. There may be a little of the neighbouring measures at the sides: transcribe only the measure in the middle, between its two barlines. The clef and key signature may be outside the picture.

Transcribe exactly what is printed, looking closely at every dot, underline, flag, accidental and curve. Output one JSON object and nothing else:
{"measures":[{"n":1,"notes":"..."}]}
where "n" is the image label.

${TOKENS}

${list}`;
}
