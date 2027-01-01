// What scrolls over the whole window height runs under the glass at the top (and, in a code view, under the status line).
// The browser's own scrollbar runs there too: at the start of a long document its thumb, which shrinks with the length,
// lay hidden behind the top bar. `.under-glass` (family.css) starts the bar below the glass and keeps the thumb long
// enough to hold.

/** `scroller` scrolls under `chrome`, whose height changes with its rows and notices; `end`: px kept free at the bottom. */
export function underGlass(scroller, chrome, end = 8) {
  scroller.classList.add('under-glass');
  scroller.style.setProperty('--bar-end', end + 'px');
  new ResizeObserver(() => scroller.style.setProperty('--bar-top', chrome.offsetHeight + 'px')).observe(chrome);
}
