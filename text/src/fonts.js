// A Word document's fonts: the format bar's button names the font of the words at the caret in its tip, and its menu lists the
// computer's fonts, each name drawn in its own face, with a search above, as PDF's paragraph editor lists them. The first
// row is the document's body font: words set in it name no font of their own.
import { el, sound } from '@dotany/web/shared.js';
import { inkfall } from '@dotany/web/inkfall-input.js';
import { T, lang } from './i18n.js';
import { icon, ICON, LUCIDE } from './icons.js';
import { makeBtn, openPop, closePop } from './shell.js';
import { installedFonts } from './backend.js';
import { cssFamily } from './schema.js';

// The computer's fonts: asked for when the menu opens, and asked again after a while, so one installed meanwhile turns
// up (the backend reads the font folders again once its list is 20 s old)
let listed = null,
  listedAt = 0;
export function systemFonts() {
  if (!listed || Date.now() - listedAt > 20000) {
    listedAt = Date.now();
    listed = installedFonts().catch(() => []);
  }
  return listed;
}
export const localName = ({ name, local }) => {
  const l = local || {};
  return l[lang] || (lang === 'zh' ? l['zh-Hant'] : lang === 'zh-Hant' ? l.zh : '') || name;
};
// a family's name in the language on screen, where the font has one (微软雅黑 for Microsoft YaHei)
export const shownName = (list, name) => {
  const f = name && list.find((x) => x.name.toLowerCase() === name.toLowerCase());
  if (!f) return name || '';
  return localName(f);
};
const EAST = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;

/**
 * The bar's font button. `getView` gives the editor, `font` its font mark type, `bodyFont` the document's body font
 * (`{ latin, east }` or null); `onList` hears the computer's fonts whenever they are read.
 */
export function setupFonts({ getView, font, bodyFont, onList }) {
  // an icon alone, as bold and italic are, so the bar keeps its width as the caret moves between fonts; the font's name
  // is in its tip and ticked in its menu
  const btn = makeBtn('tb', ICON.font, '字体', '字体', () => openMenu());

  // the font of the words at the caret, or at the start of what is selected: the East Asian one for a Chinese,
  // Japanese or Korean character, as Word names it
  const here = () => {
    const { state } = getView(),
      { $from, empty, from } = state.selection;
    const marks = empty
      ? state.storedMarks || $from.marks()
      : state.doc.resolve(Math.min(from + 1, state.doc.content.size)).marks();
    const m = font.isInSet(marks);
    const ch = empty
      ? $from.parent.textBetween(Math.max(0, $from.parentOffset - 1), $from.parentOffset)
      : state.doc.textBetween(from, Math.min(from + 1, state.doc.content.size));
    const east = EAST.test(ch);
    const pick = (f) => (f ? (east ? f.east || f.latin : f.latin || f.east) || null : null);
    return { name: pick(m && m.attrs), body: pick(bodyFont()), mark: m };
  };
  let list = [];
  const sync = () => {
    const h = here();
    // words with no font of their own are in the body font, named as it is when the file says which one
    const name = h.name || h.body;
    btn.dataset.tip = T('字体') + ' · ' + (name ? shownName(list, name) : T('正文字体'));
  };
  systemFonts().then((l) => {
    list = l;
    onList(l);
    sync();
  });

  // a font for the words selected, or for what is typed next: a Chinese, Japanese or Korean font sets every
  // character, as Word sets it; another sets letters and leaves each run's East Asian font as it was
  function apply(f) {
    const v = getView(),
      { state } = v,
      { from, to, empty } = state.selection;
    const tr = state.tr;
    const attrs = (old) =>
      f.cjk ? { latin: f.name, east: f.name } : { latin: f.name, east: (old && old.attrs.east) || null };
    if (!f.name) {
      if (empty) tr.removeStoredMark(font);
      else tr.removeMark(from, to, font);
    } else if (empty) {
      tr.addStoredMark(font.create(attrs(font.isInSet(state.storedMarks || state.selection.$from.marks()))));
    } else {
      state.doc.nodesBetween(from, to, (node, pos) => {
        if (!node.isText) return;
        const a = Math.max(from, pos),
          b = Math.min(to, pos + node.nodeSize);
        tr.removeMark(a, b, font).addMark(a, b, font.create(attrs(font.isInSet(node.marks))));
      });
    }
    v.dispatch(tr);
    v.focus();
  }

  async function openMenu() {
    const l = await systemFonts();
    if (l !== list) onList(l);
    list = l;
    const h = here(),
      v = getView();
    // Chinese, Japanese or Korean words at the caret: the fonts that have their characters first
    const text = v.state.doc.textBetween(v.state.selection.$from.start(), v.state.selection.$from.end());
    const east = EAST.test(text);
    const fonts = inOrder(list, east);
    const r = btn.getBoundingClientRect();
    openPop(btn, (box) =>
      fontPicker(box, {
        list,
        fonts,
        room: innerHeight - r.bottom - 8 - 16,
        first: { label: T('正文字体'), hint: h.body && shownName(list, h.body), on: !h.name },
        current: h.name,
        pick: (f) => {
          closePop();
          apply(f || { name: null });
          sync();
        },
        leave: () => {
          closePop();
          getView().focus();
        },
      })
    );
  }

  return { button: btn, sync };
}

/** The computer's fonts in the order a menu lists them: by the names shown, those with Chinese, Japanese and Korean
 *  characters first when `east`. */
export const inOrder = (list, east) =>
  [...list].sort((a, b) => (east ? b.cjk - a.cjk : 0) || localName(a).localeCompare(localName(b), lang));

/**
 * Fills a menu with the fonts to pick from: a search, a first row that stands for no font (`first`: its label, a hint
 * at its end, whether it is the one in use), and `fonts`, each in its own face. `room` is the height there is for it.
 * `pick` gets the font, or null for the first row; `leave` is Escape.
 */
export function fontPicker(box, { list, fonts, room, first, current, pick, leave }) {
  const wrap = el('div', 'font-pick'),
    search = el('label', 'new-search font-search'),
    field = el('span', 'fi'),
    input = document.createElement('input'),
    scroll = el('div', 'new-list font-list');
  input.type = 'text';
  input.placeholder = T('搜索字体');
  input.spellcheck = false;
  input.autocomplete = 'off';
  field.appendChild(input);
  search.innerHTML = icon(LUCIDE.search);
  search.appendChild(field);
  // as tall as the room below allows, with the search over it
  scroll.style.maxHeight = Math.max(120, Math.min(336, room - 52)) + 'px';
  wrap.append(search, scroll);
  box.appendChild(wrap);
  inkfall(input);
  let rows = [],
    active = -1;
  const row = (label, f, on) => {
    const b = el('button', 'new-row');
    b.type = 'button';
    b.append(label);
    if (on) b.setAttribute('aria-pressed', 'true');
    b.addEventListener('mousedown', (e) => e.preventDefault());
    b.addEventListener('click', () => {
      sound();
      pick(f);
    });
    rows.push(b);
    return b;
  };
  const mark = (center) => {
    rows.forEach((b, i) => b.classList.toggle('on', i === active));
    const b = rows[active] || (center && scroll.querySelector('[aria-pressed="true"]'));
    if (b) b.scrollIntoView({ block: center ? 'center' : 'nearest' });
  };
  const draw = () => {
    const q = input.value.trim().toLowerCase();
    scroll.textContent = '';
    rows = [];
    if (!q) {
      const b = row(el('span', 'font-n', first.label), null, first.on);
      if (first.hint) b.appendChild(el('span', 'new-ext dyn', first.hint));
      scroll.append(b, el('i', 'pop-sep'), el('span', 'pop-title', T('本机字体')));
    }
    const shown = q
      ? fonts.filter((f) => [f.name, ...Object.values(f.local || {})].some((n) => n.toLowerCase().includes(q)))
      : fonts;
    for (const f of shown) {
      const name = el('span', 'font-n dyn', shownName(list, f.name));
      name.style.fontFamily = cssFamily(f.name) + ', var(--font-text)';
      scroll.appendChild(row(name, f, !!current && current.toLowerCase() === f.name.toLowerCase()));
    }
    if (q && !shown.length) scroll.appendChild(el('p', 'new-none', T('未找到匹配的字体。')));
    // with a search, Enter takes the first result at once
    active = q && shown.length ? 0 : -1;
    mark(!q);
  };
  input.addEventListener('input', draw);
  input.addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (!rows.length) return;
      const d = e.key === 'ArrowDown' ? 1 : -1;
      active = active < 0 ? (d > 0 ? 0 : rows.length - 1) : (active + d + rows.length) % rows.length;
      mark();
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (rows[active]) rows[active].click();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      leave();
    }
  });
  draw();
  setTimeout(() => input.focus(), 30);
}
