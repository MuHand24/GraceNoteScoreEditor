// Tells the log what left the app. It belongs to no screen, so leaving one does not stop it; the export never waits for it.
const MOST = 100; // songs in one call

/** `format`: 'pdf' | 'print' | 'share' | 'musicxml' | 'mscz'; `week` a date when they are as in that week. */
export function recordExport(store, { format, songs, week }) {
  if (!store.capabilities.log) return;
  const ids = [...new Set(songs)];
  for (let i = 0; i < ids.length; i += MOST) {
    // a log that cannot be reached is nobody's trouble here
    try { store.logExport({ format, songs: ids.slice(i, i + MOST), ...(week && { week }) }).catch(() => {}); } catch { /* the same */ }
  }
}

/** The format of a file MuseScore made, by its name: what is none of the others is one of its own. */
export const museFormat = name => /\.pdf$/i.test(name) ? 'pdf' : /\.(musicxml|xml|mxl)$/i.test(name) ? 'musicxml' : 'mscz';
