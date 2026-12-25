// The font new Word documents are made in (Settings › Editing), one of the computer's or none, which is DotAny's own. The Rust
// side reads the setting as it makes a document (`blank_word` in app.rs) and leaves the font out when it isn't installed
// any more. The setting stays then, and holds again once the font is back.
import { el, icon, store, sound } from '@dotany/web/shared.js';
import { T, lang } from './i18n.js';
import { shell } from './shell.js';
import { cssFamily } from './schema.js';
import { systemFonts, inOrder, fontPicker, localName } from './fonts.js';

const FONT = 'dotany-doc-font',
  // its names in other languages, to name it when it is gone; and the font whose absence has been said
  NAMES = 'dotany-doc-font-names',
  SAID = 'dotany-doc-font-said';

/** The name of the font set for new documents in the language on screen, installed or not; '' with none set. */
export function newFontName() {
  const name = store.get(FONT);
  if (!name) return '';
  let local = null;
  try {
    local = JSON.parse(store.get(NAMES));
  } catch {
    /* without them it goes by its one name */
  }
  return localName({ name, local });
}
/** A new document missed this font: whether to say so. Once is enough, until a font is picked or it is back. */
export function fontGone(name) {
  if (store.get(SAID) === name) return false;
  store.set(SAID, name);
  return true;
}
/** A new document was made in the font set for it: the next time it is missing is said again. */
export function fontHere() {
  if (store.get(SAID)) store.set(SAID, null);
}

// languages whose documents need more than a Latin font has
const EAST = /^(zh|ja|ko)/;

/** Puts the font's row on a settings page, over its switches: a button that names it in its own face. */
export function setupDocFont(page) {
  const row = el('div', 'row lang-row'),
    words = el('span', 'row-t'),
    label = el('b', 'dyn'),
    btn = el('button', 'btn soft lang-pick'),
    now = el('span', 'font-n dyn');
  btn.type = 'button';
  btn.id = 'docFont';
  btn.append(now);
  btn.insertAdjacentHTML('beforeend', icon('chevron'));
  btn.addEventListener('mousedown', (e) => e.preventDefault());
  words.append(label);
  row.append(words, btn);
  page.insertBefore(row, page.querySelector(':scope > .row[role="switch"]'));

  let list = [];
  const draw = () => {
    const name = store.get(FONT),
      here = name && list.find((f) => f.name.toLowerCase() === name.toLowerCase());
    // a list that is empty wasn't read, or couldn't be: nothing is said to be missing, and the name is tried as it is
    const gone = !!name && !here && list.length > 0,
      face = here ? here.name : gone ? '' : name || '',
      family = face ? cssFamily(face) + ', var(--font-text)' : 'var(--font-text)';
    now.textContent = newFontName() || 'DotAny';
    now.style.fontFamily = family;
    label.textContent = gone ? T('默认字体（未安装）') : T('默认字体');
  };
  const read = async () => {
    list = await systemFonts();
    draw();
  };
  btn.addEventListener('click', async () => {
    sound();
    await read();
    const r = btn.getBoundingClientRect(),
      set = store.get(FONT);
    shell.openPop(btn, (box) =>
      fontPicker(box, {
        list,
        fonts: inOrder(list, EAST.test(lang)),
        room: innerHeight - r.bottom - 6 - 16,
        first: { label: 'DotAny', on: !set },
        current: set,
        pick: (f) => {
          shell.closePop();
          store.set(FONT, f ? f.name : null);
          store.set(NAMES, f && f.local && Object.keys(f.local).length ? JSON.stringify(f.local) : null);
          store.set(SAID, null);
          draw();
        },
        leave: () => shell.closePop(),
      })
    );
  });
  // looked at each time the settings open: a font may have come or gone, or another window picked one
  const panel = page.closest('.set');
  new MutationObserver(() => panel.classList.contains('on') && read()).observe(panel, {
    attributes: true,
    attributeFilter: ['class'],
  });
  shell.onSettings(draw);
  shell.onLang(draw);
  draw();
}
