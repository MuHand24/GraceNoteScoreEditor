# Architecture

Static site (GitHub Pages, served from the repo root, no build step), plain ES modules, UI text in Traditional Chinese (Taiwan). Storage and access control: one Google Apps Script web app (`backend/`) in the owner's account. Everything must stay free. No runtime npm dependency; `vendor/` holds VexFlow 4.2.5 (classic script, global `Vex`), pdf.js 6.5, onnxruntime-web (wasm) and the PP-OCRv5 mobile recogniser (`vendor/ocr/`).

The repo is PUBLIC. Never commit scores, sample names with people's data, emails, keys or `samples/`, `.cache/`, `recognition-test/`. Test data must be made-up or public-domain melodies. Text from files, the backend or AI is data: insert with textContent, never as HTML.

## Score model (`src/core/score.js`)

```
Score   { id, title, subtitle, credits, titleEn, lyricist, composer, translator, copyright, key:'Bb', time:'6/8', tempo:72|null, source:'jianpu'|'staff'|'musicxml'|'blank', measures:[Measure] }
Measure { id, notes:[Note], chords:[{at, text}], section:null|'V1', start:null|'repeat', end:null|'repeat'|'double'|'final',
          ending:null|1|2|3, key:null|'C', time:null|'2/4', marks:['Fine'], newSystem:bool, warnings:[string],
          src:null|{page, x0,y0,x1,y1} }      // src: pixel box on the imported page image
Note    { id, p:null|{step:'B',alter:-1,oct:4}, d:'w'|'h'|'q'|'e'|'s'|'t', dots:0|1|2, tuplet:null|3, tie:bool, slurStart:bool, slurEnd:bool, slash:bool, lyrics:[string] }
```
- `p` is the SOUNDING pitch: key signature and earlier accidentals in the measure already applied. `p:null` = rest. Renderers work out which accidentals to print.
- `tie` = tied to the next note. `key` is always the major key name of the signature. `at`/durations are in quarter-note beats from the measure start. `lyrics[v]` = syllable of verse v ('' if none).
- `titleEn`, `lyricist`, `composer`, `translator`, `copyright` are optional strings ('' by default). `subtitle` is for a scripture reference and the like. `credits` is the legacy single line, never discarded: `src/core/credits.js` splits obvious forms (詞：X 曲：Y, 詞曲：X, Words/Music/Lyrics by) into lyricist and composer when stored scores are loaded and in old-style imports and AI answers; what it does not understand is still printed. MusicXML: creator types lyricist/composer/translator, `rights` = copyright, `gn-title-en` and `gn-credits` in miscellaneous.
- Optional `originalKey`: the key the song came in, kept when the master is transposed (absent = `key`). The library (Meta.key), week list and printed 原調 use it.
- Optional `order`: the song's own 歌序 outside a week (absent = the printed section order).
- Optional `review`: unresolved AI differences `[{id, mid, why, program, ai}]`, tied to measure ids.
- Optional `okBeats`: beat warnings the user dismissed (`'measureId:beats'`).
- Every edit function is pure: returns a new Score (structural sharing), so undo is a stack of Scores.

## Modules and exports

`src/core/pitch.js`: `KEYS` (Cb..C# majors with fifths), `midi(p)`, `keyAlter(key, step)`, `transposePitch(p, fromKey, toKey, octaveShift)` (diatonic-step mapping so spelling follows the key), `transposeChord(text, fromKey, toKey)` (root and slash bass, keeps quality and brackets, accepts b/♭ and #/♯), `KEY_CHOICES` (the 12 names offered in the UI: C Db D Eb E F Gb G Ab A Bb B).
`src/core/score.js`: `blankScore(opts)`, `newId()`, `noteBeats(note)`, `measureBeats(measure)`, `expectedBeats(score, i)`, `keyAt(score, i)`, `timeAt(score, i)`, `checkBeats(score)` → `[{i, have, want}]` (pickups, split measures around repeats and the final short measure are not errors), edits: `setNote(score, mi, ni, patch)`, `insertNote(score, mi, ni, note)`, `deleteNote`, `insertMeasure(score, mi)`, `deleteMeasure`, `setMeasure(score, mi, patch)`, `setChord(score, mi, at, text|'')`, `setLyric(score, mi, ni, verse, text)`, `transposeScore(score, toKey)` (everything incl. chords and key changes, nearest octave direction so the melody stays in a singable staff range).
`src/core/convert.js`: `fromReader(pages, meta)`; `pages` = array of readJianpu/readStaff results in page order → Score. Resolves accidentals through the measure; jianpu 1 = tonic nearest middle C..B4 (1 in key C = C4... pick octave so 1 lies between G3 and F#4 unless notes would leave the staff badly).
`src/core/musicxml.js`: `toMusicXML(score)` → string (MusicXML 4.0 partwise, opens in MuseScore), `fromMusicXML(text)` → Score (single part/voice 1; ignore what is unsupported and add a warning). Sections are rehearsal marks. Uses DOMParser in the browser; to stay testable in Node, write a small XML parser of its own.
`src/core/sections.js`: `SECTIONS` = ordered list of kinds with colour: V verse #b7c9ea (pale deep-blue highlighter), C chorus #ffe66b (yellow), PC pre-chorus #ffcf9e, B bridge #f8bfd2, Tag #c9e8a6, I intro/interlude #d9dce3, O outro #d9dce3; `kindOf(tag)` ('V1'→V), `colorOf(tag)`, `TAGS` offered in the UI: I V V1 V2 V3 PC C C1 C2 B Tag O; `fromPrinted(text)` maps 'Verse 1', 'Chorus', 'Bridge', 'Pre-Chorus', 'Intro', 'Interlude', 'Outro', 'Ending', 'Tag', 主歌/副歌/橋段/前奏/間奏/尾奏 to tags. Only English letters are ever shown for sections.

`src/view/staff-view.js`: `renderScore(host, score, {width, scale, selected:{m,n}|null, issues:Set<measureIndex>, onPick({m,n|null}), measuresPerLine?})` draws an editable, clickable SVG with VexFlow (paper white, black ink; issue measures get a pale yellow #ffe48a background, selection a black outline) and returns `{measureBoxes, noteBoxes}` for tests and scrolling.
`src/view/sheet.js`: `renderSheet(score, {order:['V1','C'], dateLabel, pageLabel(i,n)})` → array of A4 `<svg viewBox="0 0 595 842">` pages, self-contained (no webfonts, no external refs).
   Every page of a song shows its 歌序 at the TOP LEFT: ONE compact text line, English letters only (e.g. `V1 V2 C C B Tag`, about 12pt bold), each letter group with a highlighter swipe of its section colour behind it: no boxes, no borders, no Chinese. The same colour marks that section in the music below, only where it starts: a small highlighted tag above the first measure, on the chord row (no stripe through the section, it takes too much room). Match order tags to measures by exact tag, else by kind. Top right: key (and `原調 X` when different) and tempo. Title centred, page `k/n` in the title only when n>1. Page 1 has, under the title, the English title (bold) and subtitle centred, `English Translation:` at the left and `詞：` / `曲：` (or one `詞曲：`) at the right, on shared rows where they fit; later pages only the title row. Every page ends with the copyright text (italic, as entered, omitted if empty) and `Re-engraved by GraceNoteScoreEditor`, centred; date bottom right. The overview shows the English title and no copyright.
`src/view/pdf.js`: `exportPdf([{score, order, ...}], {fileName, overview:null|{title, items}})` → Blob: rasterises the pages at ~200 dpi (canvas) into one PDF with a small own PDF writer (FlateDecode/JPEG images); `downloadBlob(blob, name)`; `printPages(svgs)` as the vector alternative through the browser's print dialog.
`src/view/playback.js`: `play(score, {tempo, order?, onMeasure})` → `{stop}`; WebAudio, ties joined, repeats/endings followed.

`src/import/load.js`: `loadFile(file)` → `{kind:'pages', pages:[{image:{width,height,data:Uint8Array gray}, canvas}]}` or `{kind:'musicxml', text}` (.musicxml/.xml/.mxl; PDFs through pdf.js at 200 dpi with worker/cmaps/wasm from vendor; images onto white; very large images reduced to at most ~2400 px wide).
`src/import/read.js`: `detectNotation(image)` → 'staff'|'jianpu' (staff if findStaves finds real staves), `readPages(pages, {kind:'auto'|'staff'|'jianpu', onProgress})` → `{score, notation, readings}` (`readings` = the reader results; each measure also has `xs`, the page x of every token of `notes`; not stored in the Score); runs in a module Web Worker, passes time/key hints from page 1 to later staff pages.
`src/ai/check.js`: `runCheck(score, pages, ask, {onProgress})` → `{score, issues}`; `ask(images, prompt)` → text. See below. Pure comparison helpers are exported for tests.

`src/data/store.js`: `createStore(config)` → object used by the UI; remote (Apps Script) when `config.apiUrl && config.clientId`, else local (IndexedDB, this device only, acts as admin; no AI). Methods, all async:
 `signIn(googleCredential)`, `restore()` → user|null, `signOut()`, `user` {email, name, role}, `capabilities` {ai, shared},
 `listSongs()` → [Meta], `getSong(id)` → {score, meta}, `saveSong(score, {rev})` → Meta, `renameSong(id,title)`, `deleteSong(id)`, `putOriginal(id, page, blob)`, `getOriginals(id)` → [Blob],
 `listWeeks()` → [Week], `saveWeek(week)`, `deleteWeek(date)`, `listMembers()`, `saveMember({email, role})`, `removeMember(email)`, `ask(images, prompt)`.
 Meta { id, title, chars, key, time, tempo, source, lastUsed, updatedAt, rev }   chars = characters in the title without spaces and punctuation
 Week { date:'2027-01-03', items:[{ songId, title, key, order:['V1','C'], tempo }], rev }   key/order belong to that week only, the master is unchanged
 Errors: `StoreError` with `code`: 'auth' | 'forbidden' | 'conflict' | 'network' | 'quota' | 'bad'.
`src/config.js`: `export default { clientId:'', apiUrl:'' }`; public values only.

`loadFile` pages of a PDF also carry `text: [{str,x0,y0,x1,y1}]` (`src/import/pdftext.js`, the text layer in page pixels).

## Printed text (`src/ocr/`)
Runs after the reader, in the browser, without a server: lyrics (Chinese only), chord symbols and header/footer fields. Import steps: 程式讀譜 → 讀文字 → AI 對照 → 人工校對.
- `index.js`: `readText(pages:[{width,height,data,text?}], readings, {onProgress, onDownload})` → `{fields, conf, lyrics:[{m,n,verse,text}], doubts:[{m,text}], sections:[{m,tag}], boxes, chords:[{m,at,text,conf,doubt}]}` (`text` null = a symbol that could not be read); `m`, `n` count measures and notes in reading order. A PDF page whose text layer really holds Chinese is read from it; any other page by recognition. Chords are recognised from the picture on every page (music fonts leave ♯/♭ out of text layers).
- `engine.js`: PP-OCRv5 through onnxruntime-web, one thread, lazy; works in a module worker and in Node. About 31 MB, fetched once and kept with the Cache API (`gn-ocr-v1`).
- `layout.js` (pure): no text detector. Systems come from the measure boxes of the reader; lines and characters from ink components outside the music.
- `lyrics.js` (pure): the reading of a whole line and of single characters are merged by position and confidence; characters → sung notes (no rests or tie continuations, later slur notes cost more) by dynamic programming over a row. Several Chinese rows under one system = verses 1..n; below the last system only as many rows as above, spaced alike (footers).
- `chords.js` (pure): strict chord grammar with repairs of confused shapes; raised ♯/♭ found in the ink; of the rows above a system the main one (an alternative row over it is dropped); beats by interpolating between the notes' places up to the barline, preferring onsets and whole beats.
- `header.js` (pure): title, English title, scripture reference, lyricist, composer, translator, tempo, the English copyright line as printed. Section names above a system become `measure.section`.
- Latin text in header and footer lines: word spaces come from the ink gaps next to the line's own letter gaps; Latin runs inside a Chinese line are read once more as lines of their own, to recover dropped letters.
- `chars.js`: simplified shapes the model returns are turned traditional only when the song is otherwise traditional. Words are never guessed.
- `apply.js`: `applyText(score, text, {fileTitle?})` fills only empty fields, lyrics, sections and chords (measures that have none); doubtful characters, chords, title, names or copyright become measure warnings (要確認). Measures are matched by `src` box, so it also works on an edited song (editor ⋯更多 → 重新讀取文字, `reread.js`).
- `worker.js` / `client.js`: `readTextInWorker(pages, readings, {onProgress})`, `closeText()` frees the model after a batch. If it fails (offline), the import goes on without text and says so.
- `tools/evaluate-text.js [filter] [--show] [--ocr]`: accuracy on local samples; its truth files `.cache/text-truth.json` and `.cache/chords-truth.json` are never committed.

## AI check
The program reads first. Gemini reads the page images independently and never sees the program's result. Code then aligns measures (page/system/order, tolerant of a missing or extra measure) and compares pitch, duration, tie:
- same → fine. Different, or beats wrong → crop that measure (its `src` box with margin) and ask once more, batching crops.
- second answer equals the program → fine. Otherwise an issue `{m, why, program:[Note], ai:[Note]|null}`; the score KEEPS the program's version until the user chooses. Never overwrite silently.
- Chords, lyrics, title, credits, English title, lyricist, composer, translator, copyright line, tempo, printed section names come from the AI answer for aligned measures, only where the program's text reading left them empty (chords: only when it found none in the whole song).
- Failure or quota: return the score with beat-only issues and a clear message; the app stays usable.

## Backend protocol (`backend/Code.gs`)
POST text/plain JSON `{action, session, ...}` → `{ok:true, data}` or `{ok:false, error:{code, message}}`. `login {credential}`: verify the Google ID token (tokeninfo endpoint; check aud, iss, exp, email_verified), then the allow-list; returns an HMAC-signed session (12 h, secret in Script Properties). Every later request verifies the session AND looks the email up in the allow-list again, so removal takes effect at once. Roles: admin (all), member (songs, weeks, AI, export; everything except listMembers/saveMember/removeMember); enforced on the server. A sheet row with the former role `leader` counts as member; any other role gets no access. Data: a Drive folder with `songs/<id>.musicxml`, `<id>.json` (the Score) and `originals/`, and a Sheet with tabs songs, weeks, members as the index. Deletes go to the Drive trash. LockService around writes; `rev` mismatch → 'conflict'. Gemini key only in Script Properties. Nothing is ever shared publicly.

## Look
Dark charcoal #222327 / #2b2c30 / #383a41 / #484b54, one yellow #f9c315 (dark part #dba800), square corners, Poppins + Noto Sans TC, white sheet music, left icon rail (top on phones). Section colours above are the only other colours. Reference mock-ups: `.cache/*.dc.html` (local only); the 歌序 there is superseded by the compact highlighter line described above.
