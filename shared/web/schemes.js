// Colour schemes: other colours for the whole family, picked under Settings › Appearance › Color Scheme and shared by
// every tool like the theme itself. Each scheme has a light and a dark version; the theme cards still choose which one
// shows (with the theme following the system, the light one by day and the dark one by night).
// The page carries the version showing as <html data-scheme>: the scheme's id when light, "<id>-dark" when dark.
// Adding one: an entry here; its colours in family.css (`:root[data-scheme="<id>"]` and `[data-scheme="<id>-dark"]`,
// and the Appearance cards' `.cards[data-scheme="<id>"] .face-light` and `.face-dark`); both --bg in
// shared/rust/src/lib.rs (`scheme_bg`), so the window opens in that colour; a name with Chinese in it goes in the word
// tables, a name without is shown as it is in every language.
import { root, store } from './shared.js';

/** { id, name }, in the order the menu shows them, after the default. */
export const SCHEMES = [
  { id: 'snow', name: '慕斯' },
  { id: 'study', name: '书阁' },
  { id: 'concrete', name: '灰砼' },
  { id: 'mediterranean', name: '地中海' },
];

/** The family setting that holds the scheme; none is the default colours. */
export const SCHEME_KEY = 'dotany-scheme';

/** The scheme picked, or null for the default (also for one this version doesn't know). */
export const currentScheme = () => {
  const id = store.get(SCHEME_KEY);
  return SCHEMES.find((s) => s.id === id) || null;
};

/** A name the word tables don't hold (it has no Chinese) is shown as it is. */
export const rawName = (name) => !/[一-鿿]/.test(name);

/** Sets <html data-scheme> to the version showing; window-frame.js calls it whenever the theme or the system's light and
 *  dark can have changed. */
export function applyScheme(dark) {
  const s = currentScheme(),
    v = s ? s.id + (dark ? '-dark' : '') : null;
  if (v) {
    if (root.dataset.scheme !== v) root.dataset.scheme = v;
  } else if ('scheme' in root.dataset) delete root.dataset.scheme;
}
