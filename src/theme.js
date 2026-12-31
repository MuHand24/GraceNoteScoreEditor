// The tone (淺色 or 深色), set before the first paint. A classic script, because the CSP forbids inline ones.
(() => {
  const KEY = 'gnse.tone';
  const root = document.documentElement;
  const apply = night => {
    if (night) root.dataset.tone = 'night'; else delete root.dataset.tone;
    // the browser's own bar takes the colour of the page
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.content = getComputedStyle(root).getPropertyValue('--color-paper').trim();
  };
  let saved = null;
  try { saved = localStorage.getItem(KEY); } catch { /* private mode */ }
  apply(saved === 'night');
  globalThis.tone = {
    get night() { return root.dataset.tone === 'night'; },
    toggle() {
      const night = !this.night;
      apply(night);
      try { localStorage.setItem(KEY, night ? 'night' : 'light'); } catch { /* private mode: only for now */ }
    },
  };
})();
