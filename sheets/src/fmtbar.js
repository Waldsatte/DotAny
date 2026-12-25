// The format bar under the top bar, as DotAny Text has one: number format, font and size, bold, italic, underline and
// strikethrough, text colour and fill, alignment, wrapping, merged cells, borders, the format painter, conditional
// formats, frozen panes and what can be inserted. Its menus sit centred under their buttons (above them where there is
// no room), with a second menu beside an item that leads to one. Also here: hiding rows and columns, grouped rows and
// columns with their +/− buttons, a row's height dragged at the bottom edge of its number, and the print settings panel.
// What each action does to the sheet is fmt-actions.js; this module asks the window (main.js) for the selection and
// puts every change in its history, one step to undo each.
import { el, icon, sideways, sound, root, LUCIDE } from '@dotany/web/shared.js';
import { T, lang } from '@dotany/web/i18n.js';
import { os } from '@dotany/web/keys.js';
import { inkfall } from '@dotany/web/inkfall-input.js';
import { learnFonts } from '@dotany/web/heavier.js';
import { customColour } from '@dotany/web/colour-picker.js';
import { chips, toggleRow } from '@dotany/web/parts.js';
import { formatValue } from './numfmt.js';
import { colName } from './sheet.js';
import { installedFonts } from './backend.js';
import { hooks } from './hooks.js';
import { touch } from './layers.js';
import * as A from './fmt-actions.js';
import { LUCIDE as OWN_ICONS } from './icons.js';

// the bar is drawn as this module loads, before the window hands its icons to the family's table
Object.assign(LUCIDE, OWN_ICONS);

// what the window lends this module (initFmtBar)
let C = null;

// ---------- the menus: centred under their button, a second one beside an item ----------
const pop = el('div', 'pop'),
  pop2 = el('div', 'pop');
pop.setAttribute('role', 'menu');
pop2.setAttribute('role', 'menu');
let popFor = null,
  onClose = null;
/** Closes the bar's menus; true when one was open. */
export function closeMenus() {
  const was = !!popFor || pop.classList.contains('on');
  pop.classList.remove('on');
  pop2.classList.remove('on');
  if (popFor) popFor.setAttribute('aria-expanded', 'false');
  popFor = null;
  const f = onClose;
  onClose = null;
  if (f) f();
  return was;
}
function place(p, r, beside) {
  p.style.left = '0px';
  p.style.top = '0px';
  const w = p.offsetWidth,
    h = p.offsetHeight;
  if (beside) {
    let x = r.right + 4;
    if (x + w > innerWidth - 8) x = Math.max(8, r.left - w - 4);
    p.style.left = x + 'px';
    p.style.top = Math.max(8, Math.min(innerHeight - h - 8, r.top - 4)) + 'px';
    p.style.transformOrigin = '0 0';
    return;
  }
  const up = r.bottom + h + 16 > innerHeight;
  p.style.left = Math.max(8, Math.min(innerWidth - w - 8, r.left + r.width / 2 - w / 2)) + 'px';
  p.style.top = (up ? Math.max(8, r.top - h - 8) : r.bottom + 8) + 'px';
  p.style.transformOrigin = up ? '50% 100%' : '50% 0';
}
// fill(box) draws the menu; `again` redraws one already open in place (the decimal steps)
function openMenu(btn, fill, { again = false } = {}) {
  if (!again && popFor === btn) {
    closeMenus();
    return;
  }
  if (!again) {
    closeMenus();
    C.shell.closePop();
  }
  pop.textContent = '';
  pop2.classList.remove('on');
  fill(pop);
  place(pop, btn.getBoundingClientRect());
  popFor = btn;
  btn.setAttribute('aria-expanded', 'true');
  if (again) pop.classList.add('on');
  else
    requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        if (popFor === btn) pop.classList.add('on');
      })
    );
}
function openSub(from, fill) {
  pop2.textContent = '';
  fill(pop2);
  place(pop2, from.getBoundingClientRect(), true);
  pop2.classList.add('on');
}
// an item: its words, then a key or a value (.k), a hint, or the arrow to a second menu
function item(label, { k, hint, more, icon: ic, sw, ring, pressed, disabled, run, keep } = {}) {
  const b = el('button');
  b.type = 'button';
  b.setAttribute('role', 'menuitem');
  if (sw !== undefined) {
    const s = el('i', 'sw' + (ring ? ' ring' : ''));
    if (sw) s.style.background = sw;
    b.appendChild(s);
  }
  if (ic) b.insertAdjacentHTML('beforeend', icon(ic));
  b.appendChild(el('span', '', label));
  if (k) b.appendChild(el('span', 'k dyn', k));
  if (hint) b.appendChild(el('span', 'hint dyn', hint));
  if (more) {
    const m = el('span', 'more');
    m.innerHTML = icon('chevron-right');
    b.appendChild(m);
  }
  if (pressed) b.setAttribute('aria-pressed', 'true');
  if (disabled) b.disabled = true;
  b.addEventListener('mousedown', (e) => e.preventDefault());
  if (run)
    b.addEventListener('click', () => {
      sound();
      if (!keep) closeMenus();
      run(b);
      if (!keep && C) C.focus();
    });
  return b;
}
const sep = () => el('i', 'pop-sep');
document.addEventListener(
  'pointerdown',
  (e) => {
    if (!popFor) return;
    if (pop.contains(e.target) || pop2.contains(e.target) || popFor.contains(e.target)) return;
    closeMenus();
  },
  true
);
// Escape closes what floats first: a menu, the custom format card, the painter kept on, the print panel
document.addEventListener(
  'keydown',
  (e) => {
    if (e.key !== 'Escape' || !C) return;
    if (popFor || pop.classList.contains('on')) {
      e.preventDefault();
      e.stopPropagation();
      closeMenus();
      C.focus();
      return;
    }
    if (painter && !C.typing()) {
      e.preventDefault();
      e.stopPropagation();
      stopPainter();
      return;
    }
    if (printSide.classList.contains('on') && !C.typing()) {
      e.preventDefault();
      e.stopPropagation();
      closePrint();
    }
  },
  true
);
// Ctrl+0 hides columns, as in Excel. The window's zoom takes Ctrl+0 too (page-zoom.js); with a table open the table
// has it. This listener is added before the zoom's, as this module is loaded before main.js starts the zoom.
addEventListener(
  'keydown',
  (e) => {
    if (!C || !C.opened() || !e.ctrlKey || e.altKey || e.metaKey) return;
    if (e.code !== 'Digit0' && e.code !== 'Numpad0') return;
    if (C.typing() || document.querySelector('.ask-wrap.on, .dlg.on, .set.on')) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    if (e.shiftKey) unhideHere(false);
    else hideCols();
  },
  { capture: true }
);

// ---------- the bar ----------
const bar = el('div', 'bar');
bar.setAttribute('role', 'toolbar');
bar.setAttribute('aria-label', '格式工具栏');
sideways(bar);
const grp = (...kids) => {
  const g = el('div', 'grp');
  g.append(...kids);
  return g;
};
function tb(tip, ic, run, cls = 'tb') {
  const b = el('button', cls);
  b.type = 'button';
  if (ic) b.innerHTML = icon(ic);
  b.dataset.tip = tip;
  b.setAttribute('aria-label', tip.split(' · ')[0]);
  b.addEventListener('mousedown', (e) => e.preventDefault());
  b.addEventListener('click', () => {
    sound();
    run(b);
  });
  return b;
}
const inkSpan = (ic, c) => {
  const s = el('span', 'ink');
  s.innerHTML = icon(ic);
  s.style.setProperty('--c', c);
  return s;
};
const numLab = el('span', 'dyn', '常规'),
  sizeLab = el('span', 'dyn', '11');
const chev = () => {
  const c = el('span', 'chev');
  c.innerHTML = icon('chevron-down');
  return c;
};
const numBtn = tb('数字格式 · {Mod+1}', null, () => numMenu(), 'tb num-btn');
numBtn.append(numLab, chev());
const fontBtn = tb('字体', 'type', () => fontMenu());
const sizeBtn = tb('字号', null, () => sizeMenu());
sizeBtn.appendChild(sizeLab);
const press = (k) => tb(...k);
const bBtn = press(['加粗 · {Mod+B}', 'bold', () => toggleFont('b')]),
  iBtn = press(['斜体 · {Mod+I}', 'italic', () => toggleFont('i')]),
  uBtn = press(['下划线 · {Mod+U}', 'underline', () => toggleFont('u')]),
  sBtn = press(['删除线 · {Mod+5}', 'strikethrough', () => toggleFont('s')]);
// the last colours used, under the letter and the bucket
let lastInk = { c: '#B3261E', css: 'var(--c-red)' },
  lastFill = { c: '#FFFF00', css: '#FFFF00' };
const inkMark = inkSpan('baseline', lastInk.css),
  fillMark = inkSpan('paint-bucket', lastFill.css);
const fcBtn = tb('文字颜色', null, (b) => colourMenu(b, false));
fcBtn.appendChild(inkMark);
const bgBtn = tb('填充色', null, (b) => colourMenu(b, true));
bgBtn.appendChild(fillMark);
const alignBtn = tb('对齐方式', 'align-left', () => alignMenu());
const wrapBtn = tb('自动换行', 'wrap-text', () => toggleWrap());
const mergeBtn = tb('合并单元格', 'table-cells-merge', () => toggleMerge());
const borderBtn = tb('边框', 'grid-2x2', () => borderMenu());
const painterBtn = tb('格式刷 · 双击可连续使用', 'paintbrush', () => (painter ? stopPainter() : startPainter(false)));
painterBtn.addEventListener('dblclick', () => startPainter(true));
const cfBtn = tb('条件格式', 'palette', () => {
  if (hooks.panelOpen && hooks.panelOpen() === 'cf') hooks.closePanel?.();
  else hooks.openCF?.();
  sync();
});
const freezeBtn = tb('冻结窗格', 'snowflake', () => freezeMenu());
const insBtn = tb('图表、透视表、图片、批注', null, () => insertMenu(), 'tb num-btn ins-btn');
insBtn.append(el('span', '', '插入'), chev());
[bBtn, iBtn, uBtn, sBtn, wrapBtn, mergeBtn, painterBtn, cfBtn, freezeBtn, insBtn].forEach((b) =>
  b.setAttribute('aria-pressed', 'false')
);
[numBtn, fontBtn, sizeBtn, fcBtn, bgBtn, alignBtn, borderBtn, freezeBtn, insBtn].forEach((b) => {
  b.setAttribute('aria-haspopup', 'menu');
  b.setAttribute('aria-expanded', 'false');
});
bar.append(
  grp(numBtn),
  el('i', 'sep'),
  grp(fontBtn, sizeBtn),
  el('i', 'sep'),
  grp(bBtn, iBtn, uBtn, sBtn, fcBtn, bgBtn),
  el('i', 'sep'),
  grp(alignBtn, wrapBtn, mergeBtn, borderBtn),
  el('i', 'sep'),
  grp(painterBtn, cfBtn, freezeBtn),
  el('i', 'sep'),
  grp(insBtn)
);

// ---------- the selection, and changes as steps to undo ----------
// the cells of the selection (file rows), merged cells taken whole; whole rows and columns named as such
function target() {
  const s = C.sheet(),
    b = C.grid.snap(C.box()),
    view = C.hasView();
  const rows = [];
  for (let d = b.r1; d <= b.r2; d++) rows.push(C.fileRow(d));
  const cells = [];
  for (const r of rows) for (let c = b.c1; c <= b.c2; c++) cells.push([r, c]);
  let r1 = Infinity,
    r2 = -1;
  for (const r of rows) {
    if (r < r1) r1 = r;
    if (r > r2) r2 = r;
  }
  const whole = { rows: [], cols: [] };
  if (!view && b.r1 === 0 && b.r2 >= C.displayCount() - 1) for (let c = b.c1; c <= b.c2; c++) whole.cols.push(c);
  if (b.c1 === 0 && b.c2 >= C.shownCols() - 1) whole.rows = rows;
  return { s, b, fb: { r1, r2, c1: b.c1, c2: b.c2 }, rows, cells, whole, view };
}
const book = () => C.book();
// the style of the selected cell (the top-left one of a merged cell)
const here = () => {
  const s = C.sheet(),
    sel = C.sel();
  return A.styleHere(book(), s, C.fileRow(sel.r), sel.c);
};
const canEdit = () => {
  if (!C.opened()) return false;
  if (C.readOnly()) {
    C.refuse();
    return false;
  }
  C.commit();
  return true;
};
const styleStep = (ch) => ({
  layer: { undo: () => A.undoStyles(ch, -1), redo: () => A.undoStyles(ch, 1) },
});
// the last formatting, for F4 (hooks.repeatFormat)
let lastMake = null;
/** Restyles the selection with make(style, r, c) → patch, as one step to undo. */
function restyle(make, { lines = true } = {}) {
  if (!canEdit()) return;
  const t = target();
  const ch = A.restyle(book(), t.s, t.cells, make, lines ? t.whole : {});
  lastMake = make;
  if (ch) C.pushHist(styleStep(ch));
  sync();
}
const fontPatch = (p) => () => ({ font: p });

// ---------- bold, italic, underline, strikethrough, wrapping ----------
function toggleFont(k) {
  const f = here().font || {};
  const on = !f[k];
  restyle(fontPatch({ [k]: on ? (k === 'u' ? 'single' : true) : null }));
}
function toggleWrap() {
  const on = !here().wrap;
  restyle(() => ({ wrap: on ? true : null }));
}

// ---------- number formats ----------
const EXAMPLE = { ymd: 46387, md: 46387, time: 0.5625, pct: 0.968 };
const codeHere = () => here().numFmt || null;
const valueHere = () => {
  const sel = C.sel();
  try {
    return C.valueAt(C.fileRow(sel.r), sel.c);
  } catch {
    return '';
  }
};
const fmtLocale = () => (/^zh/.test(lang) ? 'zh' : 'en');
const show = (v, code) => {
  if (!code) return typeof v === 'number' ? formatValue(v, 'General', { locale: fmtLocale() }).text : String(v);
  try {
    return formatValue(v, code, { locale: fmtLocale() }).text;
  } catch {
    return '';
  }
};
/** The number format menu at the bar's first button (Ctrl+1, and 设置单元格格式… in the cell menu). */
export function numMenu(again = false) {
  if (!C.opened()) return;
  const code = codeHere(),
    cur = A.kindOf(code),
    v0 = valueHere(),
    v = typeof v0 === 'number' ? v0 : 1234.5,
    d = A.decimalsOf(code);
  openMenu(
    numBtn,
    (p) => {
      for (const [k, name] of A.FORMATS) {
        const mine = cur === k;
        // the format in use shows the cell's own value with its own places; the others a value of their kind
        const c = mine ? code : A.formatCode(k, lang);
        const val = mine && typeof v0 === 'number' ? v0 : (EXAMPLE[k] ?? v);
        p.appendChild(item(T(name), { k: show(val, c), pressed: mine, run: () => setFormat(k === 'gen' ? null : c) }));
      }
      p.append(
        sep(),
        item(T('减少小数位'), {
          icon: 'decimals-arrow-left',
          k: d != null ? T('{n} 位', { n: d }) : '',
          keep: true,
          run: () => decimals(-1),
        }),
        item(T('增加小数位'), { icon: 'decimals-arrow-right', keep: true, run: () => decimals(1) }),
        sep(),
        item(T('自定义格式…'), { pressed: cur === 'custom', run: () => openFmtCard() })
      );
      p.classList.add('wide');
    },
    { again }
  );
}
function setFormat(code) {
  restyle(() => ({ numFmt: code || null }));
}
function decimals(by) {
  const v = valueHere();
  restyle((st) => {
    const next = A.stepDecimals(st.numFmt || null, by, typeof v === 'number' ? v : undefined);
    return next ? { numFmt: next } : null;
  });
  if (popFor === numBtn) numMenu(true);
}

// the custom format: a one-line card under the bar, the selected cell's value shown in it as the code is typed
const fmtCard = el('div', 'cfind eqcard');
fmtCard.id = 'fmtCard';
fmtCard.setAttribute('role', 'group');
const fcRow = el('div', 'f-row'),
  fcLab = el('span', 'eq-lab', '自定义格式'),
  fcField = el('span', 'fi'),
  fcIn = document.createElement('input'),
  fcSee = el('span', 'eq-lab fmt-see dyn');
fcIn.type = 'text';
fcIn.className = 'plain';
fcIn.id = 'fmtCode';
fcIn.spellcheck = false;
fcIn.autocomplete = 'off';
fcIn.placeholder = T('[绿色]+0.0%;[红色]-0.0%');
fcIn.setAttribute('aria-label', '自定义格式');
fcField.appendChild(fcIn);
const fcOk = el('button', 'f-b');
fcOk.type = 'button';
fcOk.innerHTML = icon('check');
fcOk.dataset.tip = os({ windows: '完成 · Enter', mac: '完成 · ↩' });
fcOk.setAttribute('aria-label', '完成');
fcRow.append(fcLab, fcField, fcSee, fcOk);
fmtCard.appendChild(fcRow);
// a colour named the Chinese way in brackets ([红色]) is written as Excel writes it ([Red])
const COLOUR_WORDS = {
  黑色: 'Black',
  白色: 'White',
  红色: 'Red',
  绿色: 'Green',
  蓝色: 'Blue',
  黄色: 'Yellow',
  洋红: 'Magenta',
  青色: 'Cyan',
};
const fileCode = (t) => t.replace(/\[([^\]]+)\]/g, (all, w) => (COLOUR_WORDS[w] ? '[' + COLOUR_WORDS[w] + ']' : all));
let fmtOpen = null;
function openFmtCard() {
  if (!canEdit()) return;
  closeMenus();
  fmtOpen = { was: codeHere() };
  fcIn.value = fmtOpen.was || '';
  preview();
  fmtCard.classList.add('on');
  inkfall(fcIn);
  setTimeout(() => {
    fcIn.focus();
    fcIn.setSelectionRange(fcIn.value.length, fcIn.value.length);
  });
}
function preview() {
  const t = fileCode(fcIn.value.trim()),
    v0 = valueHere(),
    v = v0 === '' ? 1234.5 : v0;
  let out = '';
  try {
    out = t ? formatValue(v, t, { locale: fmtLocale() }).text : show(v, null);
  } catch {
    out = '';
  }
  fcSee.textContent = out;
}
function finishFmt(keep) {
  if (!fmtOpen) return;
  const was = fmtOpen.was;
  fmtOpen = null;
  fmtCard.classList.remove('on');
  if (!keep) return;
  const t = fileCode(fcIn.value.trim());
  if ((t || null) === (was || null)) return;
  try {
    if (t) formatValue(1, t);
  } catch {
    return;
  }
  setFormat(/^general$/i.test(t) ? null : t);
}
fcIn.addEventListener('input', preview);
fcIn.addEventListener('keydown', (e) => {
  e.stopPropagation();
  if (e.isComposing) return;
  if (e.key === 'Enter') {
    e.preventDefault();
    finishFmt(true);
    C.focus();
  } else if (e.key === 'Escape') {
    e.preventDefault();
    finishFmt(false);
    C.focus();
  }
});
fcOk.addEventListener('mousedown', (e) => e.preventDefault());
fcOk.addEventListener('click', () => {
  sound();
  finishFmt(true);
  C.focus();
});
// a press anywhere else keeps what was typed, as the family's cards do
document.addEventListener(
  'pointerdown',
  (e) => {
    if (fmtOpen && !e.target.closest('#fmtCard')) finishFmt(true);
  },
  true
);

// ---------- fonts and sizes ----------
// the computer's fonts, asked again once the list is a while old (one installed meanwhile turns up)
let listed = null,
  listedAt = 0;
const FALLBACK = [
  '等线',
  '微软雅黑',
  '宋体',
  '黑体',
  '楷体',
  '仿宋',
  'Arial',
  'Calibri',
  'Cambria',
  'Consolas',
  'Georgia',
  'Segoe UI',
  'Tahoma',
  'Times New Roman',
  'Verdana',
];
function systemFonts() {
  if (!listed || Date.now() - listedAt > 20000) {
    listedAt = Date.now();
    // a list that doesn't come (a window without the command) gives way to a short one of common fonts
    const late = new Promise((ok) => setTimeout(() => ok(null), 2000));
    listed = Promise.race([installedFonts(), late])
      .then((l) => (Array.isArray(l) && l.length ? l : null))
      .catch(() => null)
      .then((l) => l || FALLBACK.map((name) => ({ name, local: {}, cjk: /[^\x20-\x7e]/.test(name) })));
  }
  return listed;
}
// which fonts have a bold face, asked once, when the first bold words in a font of their own are drawn; then `redraw`
let boldAsked = false;
export function learnBold(redraw) {
  if (boldAsked) return;
  boldAsked = true;
  systemFonts().then((l) => {
    learnFonts(l);
    redraw();
  });
}
let fontList = [];
const shownName = (name) => {
  const f = name && fontList.find((x) => x.name.toLowerCase() === name.toLowerCase());
  if (!f) return name || '';
  const l = f.local || {};
  return l[lang] || (lang === 'zh' ? l['zh-Hant'] : lang === 'zh-Hant' ? l.zh : '') || f.name;
};
const cssFamily = (name) => '"' + name.replace(/["\\]/g, '\\$&') + '"';
const EAST = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;
const bodyFont = () => ((book().styles || [])[0] || {}).font || { name: 'Calibri', sz: 11 };
async function fontMenu() {
  if (!C.opened()) return;
  fontList = await systemFonts();
  learnFonts(fontList);
  const now = here().font || {},
    body = bodyFont().name,
    cur = now.name && now.name !== body ? now.name : null;
  const sel = C.sel();
  const east = EAST.test(String(C.textAt(C.fileRow(sel.r), sel.c) || ''));
  const fonts = [...fontList].sort(
    (a, b) => (east ? b.cjk - a.cjk : 0) || shownName(a.name).localeCompare(shownName(b.name), lang)
  );
  const r = fontBtn.getBoundingClientRect();
  openMenu(fontBtn, (box) => {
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
    search.innerHTML = icon('search');
    search.appendChild(field);
    scroll.style.maxHeight = Math.max(120, Math.min(336, innerHeight - r.bottom - 8 - 16 - 52)) + 'px';
    wrap.append(search, scroll);
    box.appendChild(wrap);
    inkfall(input);
    let rows = [],
      active = -1;
    const row = (label, name, on) => {
      const b = el('button', 'new-row');
      b.type = 'button';
      b.append(label);
      if (on) b.setAttribute('aria-pressed', 'true');
      b.addEventListener('mousedown', (e) => e.preventDefault());
      b.addEventListener('click', () => {
        sound();
        closeMenus();
        restyle(fontPatch({ name: name || body }));
        C.focus();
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
        const b = row(el('span', 'font-n', T('正文字体')), null, !cur);
        b.appendChild(el('span', 'new-ext dyn', shownName(body)));
        scroll.append(b, sep(), el('span', 'pop-title', T('本机字体')));
      }
      const list = q
        ? fonts.filter((f) => [f.name, ...Object.values(f.local || {})].some((n) => n.toLowerCase().includes(q)))
        : fonts;
      for (const f of list) {
        const name = el('span', 'font-n dyn', shownName(f.name));
        name.style.fontFamily = cssFamily(f.name) + ', var(--font-text)';
        scroll.appendChild(row(name, f.name, !!cur && cur.toLowerCase() === f.name.toLowerCase()));
      }
      if (q && !list.length) scroll.appendChild(el('p', 'new-none', T('未找到匹配的字体。')));
      active = q && list.length ? 0 : -1;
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
        closeMenus();
        C.focus();
      }
    });
    draw();
    setTimeout(() => input.focus(), 30);
  });
}
// sizes in points, with the names Chinese typesetting gives them on a Chinese screen
const SIZES = [9, 10.5, 12, 14, 15, 16, 18, 22, 24, 26];
const SIZE_NAMES = {
  zh: ['小五', '五号', '小四', '四号', '小三', '三号', '小二', '二号', '小一', '一号'],
  'zh-Hant': ['小五', '五號', '小四', '四號', '小三', '三號', '小二', '二號', '小一', '一號'],
};
const sizeHere = () => (here().font || {}).sz || bodyFont().sz || 11;
function sizeMenu() {
  if (!C.opened()) return;
  const now = sizeHere(),
    names = SIZE_NAMES[lang] || [];
  const list = SIZES.includes(now) ? SIZES : [...SIZES, now].sort((x, y) => x - y);
  openMenu(sizeBtn, (p) => {
    for (const n of list)
      p.appendChild(
        item(String(n), {
          hint: names[SIZES.indexOf(n)],
          pressed: n === now,
          run: () => restyle(fontPatch({ sz: n })),
        })
      );
  });
}

// ---------- colours ----------
const INKS = [
  ['', '墨黑（默认）', 'var(--text)'],
  ['#75716B', '石墨灰', 'var(--c-gray)'],
  ['#B3261E', '朱砂红', 'var(--c-red)'],
  ['#1F4FA8', '群青蓝', 'var(--c-blue)'],
  ['#2C6E49', '森林绿', 'var(--c-green)'],
];
const FILLS = [
  ['', '无填充', null],
  ['#E2E0DA', '浅灰'],
  ['#FFFF00', '荧光黄'],
  ['#00FF00', '荧光绿'],
  ['#00FFFF', '天青'],
  ['#FF00FF', '品红'],
];
const up6 = (c) => (c || '').toUpperCase();
const cpState = { open: true, colour: null };
function colourMenu(btn, isFill) {
  if (!C.opened()) return;
  const st = here(),
    cur = up6(isFill ? st.fill : (st.font || {}).color),
    list = isFill ? FILLS : INKS;
  const known = list.some(([c]) => up6(c) === cur);
  const use = (c, css) => {
    if (isFill) lastFill = { c, css: css || c || 'transparent' };
    else lastInk = { c, css: css || c || 'var(--text)' };
    (isFill ? fillMark : inkMark).style.setProperty('--c', isFill ? lastFill.css : lastInk.css);
  };
  const patch = (c) =>
    isFill ? () => ({ fill: c ? c.toLowerCase() : null }) : fontPatch({ color: c ? c.toLowerCase() : null });
  openMenu(btn, (p) => {
    for (const [c, name, sw] of list)
      p.appendChild(
        item(T(name), {
          sw: sw === null ? undefined : sw || c,
          pressed: up6(c) === cur,
          run: () => {
            use(c, sw);
            restyle(patch(c));
          },
        })
      );
    p.append(
      sep(),
      item(T('自定义颜色…'), {
        sw: known ? '' : cur,
        ring: known,
        hint: known ? '' : cur,
        pressed: !known,
        keep: true,
        run: () =>
          customBox(btn, isFill, cur || (isFill ? '#E2E0DA' : '#1F4FA8'), (c, final) => {
            use(c);
            return patch(c);
          }),
      })
    );
  });
}
// the custom colour box in the menu's place: the cells take the colour as it moves, one step to undo once it rests
function customBox(btn, isFill, start, patchFor) {
  if (!canEdit()) return;
  let live = null;
  const commit = () => {
    if (live) C.pushHist(styleStep(live));
    live = null;
  };
  cpState.colour = start;
  const cp = customColour({
    state: cpState,
    id: isFill ? 'fillColour' : 'inkColour',
    holdKeys: true,
    pick: (c, final) => {
      const make = patchFor(c, final);
      if (live) A.undoStyles(live, -1);
      const t = target();
      const ch = A.restyle(book(), t.s, t.cells, make, t.whole);
      // the cells were put back first, so this change's old values are the ones from before the box opened
      live = ch;
      if (final) commit();
      else C.refresh();
    },
  });
  pop.textContent = '';
  pop.appendChild(cp.box);
  cp.setFrom(start);
  cp.box.querySelectorAll('input').forEach((i) =>
    i.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === 'Escape') {
        e.preventDefault();
        closeMenus();
        C.focus();
      }
    })
  );
  place(pop, btn.getBoundingClientRect());
  onClose = commit;
}

// ---------- alignment ----------
const H_ICON = { left: 'align-left', center: 'align-center', right: 'align-right' };
function alignMenu() {
  if (!C.opened()) return;
  const st = here(),
    h = H_ICON[st.h] ? st.h : 'left',
    v = st.v === 'top' || st.v === 'bottom' ? st.v : 'center',
    ind = st.indent || 0;
  openMenu(alignBtn, (p) => {
    for (const [k, ic, name] of [
      ['left', 'align-left', '左对齐'],
      ['center', 'align-center', '居中对齐'],
      ['right', 'align-right', '右对齐'],
    ])
      p.appendChild(item(T(name), { icon: ic, pressed: h === k, run: () => restyle(() => ({ h: k })) }));
    p.appendChild(sep());
    for (const [k, ic, name] of [
      ['top', 'align-start-horizontal', '顶端对齐'],
      ['center', 'align-center-horizontal', '垂直居中'],
      ['bottom', 'align-end-horizontal', '底端对齐'],
    ])
      p.appendChild(item(T(name), { icon: ic, pressed: v === k, run: () => restyle(() => ({ v: k })) }));
    p.append(
      sep(),
      item(T('增加缩进'), {
        icon: 'list-indent-increase',
        hint: ind ? T('{n} 级', { n: ind }) : '',
        run: () => restyle((s) => ({ indent: Math.min(15, (s.indent || 0) + 1) })),
      }),
      item(T('减少缩进'), {
        icon: 'list-indent-decrease',
        disabled: !ind,
        run: () => restyle((s) => ({ indent: Math.max(0, (s.indent || 0) - 1) || null })),
      })
    );
  });
}

// ---------- merged cells ----------
function toggleMerge() {
  if (!canEdit()) return;
  const t = target(),
    s = t.s,
    sel = C.sel(),
    m = A.mergeOf(s, C.fileRow(sel.r), sel.c);
  if (t.view) {
    C.shell.say(T('筛选或排序状态下无法合并单元格'));
    return;
  }
  // a merged cell selected: it is taken apart
  if (m && m.r === t.fb.r1 && m.c === t.fb.c1 && (m.r2 > m.r || m.c2 > m.c)) {
    const ch = A.unmergeBox(s, t.fb);
    if (ch)
      C.pushHist({
        layer: { undo: () => A.setMerges(s, ch.before), redo: () => A.setMerges(s, ch.after) },
      });
    sync();
    return;
  }
  const b = t.fb;
  if (b.r1 === b.r2 && b.c1 === b.c2) return;
  // what the other cells hold goes, as in Excel: only the top-left cell's content stays
  const list = [];
  for (let r = b.r1; r <= b.r2; r++)
    for (let c = b.c1; c <= b.c2; c++) {
      if (r === b.r1 && c === b.c1) continue;
      const old = C.cellRaw(r, c);
      if (old != null && old !== '') list.push({ s: C.at(), r, c, old, now: '' });
    }
  const mg = A.mergeBox(s, b);
  const sty = A.restyle(book(), s, [[b.r1, b.c1]], (st) => (st.h ? null : { h: 'center' }));
  const layer = {
    undo: () => {
      A.setMerges(s, mg.before);
      if (sty) A.undoStyles(sty, -1);
    },
    redo: () => {
      A.setMerges(s, mg.after);
      if (sty) A.undoStyles(sty, 1);
    },
  };
  if (list.length) {
    C.applyCells(list, layer);
    C.shell.say(T('已合并单元格，仅保留左上角内容；按 {Mod+Z} 可撤销'));
  } else C.pushHist({ layer });
  C.select(sel.r, sel.c, sel.r2, sel.c2, false, false);
  sync();
}

// ---------- borders ----------
const pen = { t: 'm', c: '' };
function borderMenu() {
  if (!C.opened()) return;
  const lineName = () => T(A.PEN_LINES.find((x) => x[0] === pen.t)[1]),
    inkName = () => T((INKS.find(([c]) => c === pen.c) || [0, '自定义'])[1]);
  openMenu(borderBtn, (p) => {
    const g = el('div', 'border-grid');
    for (const [k, ic, tip] of [
      ['all', 'grid-2x2', '所有框线'],
      ['out', 'square', '外侧框线'],
      ['none', 'square-dashed', '无框线'],
      ['dbl', 'panel-bottom', '双底框线'],
      ['t', 'panel-top', '上框线'],
      ['b', 'panel-bottom', '下框线'],
      ['l', 'panel-left', '左框线'],
      ['r', 'panel-right', '右框线'],
    ]) {
      const b = el('button', 'tb');
      b.type = 'button';
      b.innerHTML = icon(ic);
      b.dataset.tip = T(tip);
      b.setAttribute('aria-label', T(tip));
      b.addEventListener('mousedown', (e) => e.preventDefault());
      b.addEventListener('click', () => {
        sound();
        closeMenus();
        drawBorders(k);
        C.focus();
      });
      g.appendChild(b);
    }
    const lineItem = item(T('线型'), { k: lineName(), more: true }),
      inkItem = item(T('颜色'), { k: inkName(), more: true });
    const lineSub = () =>
      openSub(lineItem, (q) => {
        for (const [v, n] of A.PEN_LINES)
          q.appendChild(
            item(T(n), {
              pressed: pen.t === v,
              keep: true,
              run: () => {
                pen.t = v;
                pop2.classList.remove('on');
                lineItem.querySelector('.k').textContent = lineName();
              },
            })
          );
      });
    const inkSub = () =>
      openSub(inkItem, (q) => {
        for (const [c, n, sw] of INKS)
          q.appendChild(
            item(T(n), {
              sw,
              pressed: pen.c === c,
              keep: true,
              run: () => {
                pen.c = c;
                pop2.classList.remove('on');
                inkItem.querySelector('.k').textContent = inkName();
              },
            })
          );
      });
    for (const [it, open] of [
      [lineItem, lineSub],
      [inkItem, inkSub],
    ]) {
      it.addEventListener('mouseenter', open);
      it.addEventListener('mousedown', (e) => e.preventDefault());
      it.addEventListener('click', open);
    }
    p.append(g, sep(), lineItem, inkItem);
  });
}
function drawBorders(kind) {
  if (!canEdit()) return;
  const t = target();
  const ch = A.restyle(book(), t.s, t.cells, (st, r, c) => A.borderPatch(kind, pen, t.fb, r, c));
  lastMake = null;
  if (ch) C.pushHist(styleStep(ch));
}

// ---------- the format painter: one click for one use, two for as many as wanted (Escape ends it) ----------
let painter = null;
function startPainter(keep) {
  if (!C.opened()) return;
  if (painter && keep) {
    painter.keep = true;
    return;
  }
  const t = target(),
    s = t.s,
    ids = [];
  for (let r = t.fb.r1; r <= t.fb.r2; r++) {
    const row = [];
    for (let c = t.fb.c1; c <= t.fb.c2; c++) row.push(styleIdOf(s, r, c));
    ids.push(row);
  }
  painter = {
    ids,
    keep,
    merges: (s.merges || []).filter((m) => m.r >= t.fb.r1 && m.r2 <= t.fb.r2 && m.c >= t.fb.c1 && m.c2 <= t.fb.c2),
    fb: t.fb,
  };
  painterBtn.setAttribute('aria-pressed', 'true');
  document.body.classList.add('painting');
}
const styleIdOf = (s, r, c) => {
  const own = s.sty && s.sty[r] && s.sty[r][c];
  if (own != null) return own;
  const row = s.rowSty && s.rowSty[r];
  if (row != null) return row;
  const col = s.colSty && s.colSty[c];
  return col != null ? col : 0;
};
function stopPainter() {
  painter = null;
  painterBtn.setAttribute('aria-pressed', 'false');
  document.body.classList.remove('painting');
}
// the styles taken, laid over the cells chosen and repeated across them, as Excel's painter does
function applyPainter() {
  const p = painter;
  if (!p) return;
  if (!p.keep) stopPainter();
  if (!canEdit()) return;
  const t = target(),
    h = p.ids.length,
    w = p.ids[0].length;
  const ch = A.setStyles(t.s, t.cells, (r, c) => p.ids[(((r - t.fb.r1) % h) + h) % h][(((c - t.fb.c1) % w) + w) % w]);
  if (ch) C.pushHist(styleStep(ch));
}
// a pointer that went down on the cells, the letters or the row numbers chooses where the painter goes
let downOnCells = false;

// ---------- frozen panes and the insert menu ----------
function freezeMenu() {
  if (!C.opened()) return;
  const sel = C.sel(),
    r = C.fileRow(sel.r),
    at = colName(sel.c) + (r + 1);
  openMenu(freezeBtn, (p) => {
    p.append(
      item(T('冻结至 {cell}', { cell: at }), { k: T('上方的行、左侧的列'), run: () => C.setFreeze(sel.r, sel.c) }),
      item(T('冻结首行'), { run: () => C.setFreeze(1, 0) }),
      item(T('冻结首列'), { run: () => C.setFreeze(0, 1) }),
      sep(),
      item(T('取消冻结'), { run: () => C.setFreeze(0, 0) })
    );
    p.classList.add('wide');
  });
}
function insertMenu() {
  if (!C.opened()) return;
  openMenu(insBtn, (p) => {
    p.append(
      item(T('图表'), { icon: 'chart-column', run: () => hooks.insertChart?.() }),
      item(T('数据透视表::插入菜单'), { icon: 'table-2', run: () => hooks.insertPivot?.() }),
      sep(),
      item(T('图片'), { icon: 'image', run: () => hooks.insertPicture?.() }),
      item(T('批注'), { icon: 'message-square-plus', k: 'Shift+F2', run: () => hooks.addComment?.() })
    );
  });
}

// ---------- hidden rows and columns ----------
function hideRows() {
  if (!canEdit()) return;
  const t = target(),
    s = t.s;
  const done = A.hideLines(s, true, t.rows);
  if (!done.length) return;
  C.pushHist({
    layer: {
      undo: () => A.showLines(s, true, done),
      redo: () => A.hideLines(s, true, done),
    },
  });
  C.shell.say(
    T(
      os({
        windows: '已隐藏 {n} 行；可在右键菜单「隐藏」中取消隐藏',
        mac: '已隐藏 {n} 行；按住 Control 键点按表格，可在「隐藏」中取消隐藏',
      }),
      { n: done.length }
    )
  );
}
function hideCols() {
  if (!canEdit()) return;
  const t = target(),
    s = t.s,
    list = [];
  for (let c = t.b.c1; c <= t.b.c2; c++) list.push(c);
  const done = A.hideLines(s, false, list);
  if (!done.length) return;
  C.pushHist({
    layer: {
      undo: () => A.showLines(s, false, done),
      redo: () => A.hideLines(s, false, done),
    },
  });
  C.shell.say(T('已隐藏 {c} 列', { c: colName(t.b.c1) + (t.b.c2 > t.b.c1 ? '–' + colName(t.b.c2) : '') }));
}
// Ctrl+Shift+9 / Ctrl+Shift+0: the hidden rows or columns inside the selection come back
function unhideHere(isRow) {
  if (!canEdit()) return;
  const t = target(),
    s = t.s,
    list = [];
  if (isRow) list.push(...t.rows);
  else for (let c = t.b.c1; c <= t.b.c2; c++) list.push(c);
  const done = A.showLines(s, isRow, list);
  if (!done.length) return;
  C.pushHist({
    layer: { undo: () => A.hideLines(s, isRow, done), redo: () => A.showLines(s, isRow, done) },
  });
}
/** 取消隐藏: every hidden row and column of the sheet comes back, one step to undo. */
function unhideAll() {
  if (!canEdit()) return;
  const s = C.sheet();
  const rows = A.showLines(s, true),
    cols = A.showLines(s, false);
  if (!rows.length && !cols.length) {
    C.shell.say(T('当前工作表无隐藏的行或列'));
    return;
  }
  C.pushHist({
    layer: {
      undo: () => {
        A.hideLines(s, true, rows);
        A.hideLines(s, false, cols);
      },
      redo: () => {
        A.showLines(s, true, rows);
        A.showLines(s, false, cols);
      },
    },
  });
  C.shell.say(T('已显示全部隐藏的行与列'));
}

// ---------- groups: the +/− beside the row numbers and above the letters ----------
function regroup(isRow, by) {
  if (!canEdit()) return;
  const t = target(),
    s = t.s;
  if (isRow && t.view) {
    C.shell.say(T('筛选或排序状态下无法组合行'));
    return;
  }
  const ch = isRow ? A.regroup(s, true, t.fb.r1, t.fb.r2, by) : A.regroup(s, false, t.b.c1, t.b.c2, by);
  if (!ch) return;
  C.pushHist({ layer: { undo: () => A.undoLevels(ch, -1), redo: () => A.undoLevels(ch, 1) } });
}
const rowOut = el('div', 'sh-outline'),
  colOut = el('div', 'sh-outline cols');
function fold(isRow, g) {
  if (!C.opened()) return;
  const s = C.sheet();
  const ch = A.foldGroup(s, isRow, g, !A.folded(s, isRow, g));
  if (!ch) return;
  C.pushHist({ layer: { undo: () => A.undoFold(ch, -1), redo: () => A.undoFold(ch, 1) } });
}
function toggleBtn(isRow, g, open) {
  const b = el('button', 'pv-tog', open ? '−' : '+');
  b.type = 'button';
  b.setAttribute('aria-label', T(open ? '折叠' : '展开'));
  b.addEventListener('pointerdown', (e) => {
    e.stopPropagation();
    e.preventDefault();
  });
  b.addEventListener('click', (e) => {
    e.stopPropagation();
    sound();
    fold(isRow, g);
  });
  return b;
}
let outRaf = 0;
function drawOutline() {
  outRaf = 0;
  rowOut.textContent = '';
  colOut.textContent = '';
  if (!C || !C.opened()) return;
  const s = C.sheet(),
    g = C.grid;
  if (!s.rowLevel && !s.colLevel) return;
  if (!colOut.isConnected) C.lettersEl.appendChild(colOut);
  if (!rowOut.isConnected) C.bodyEl.appendChild(rowOut);
  // rows: only in file order, under the frozen rows
  if (s.rowLevel && !C.hasView()) {
    const n = C.displayCount(),
      top = g.frozen.rows,
      y0 = C.stage.scrollTop - 400,
      y1 = C.stage.scrollTop + C.stage.clientHeight + 400;
    rowOut.style.left = C.stage.scrollLeft + 'px';
    for (const grp of A.groupsOf(s, true, n)) {
      if (grp.to < top) continue;
      const sum = grp.to + 1,
        x = 3 + (grp.level - 1) * 9;
      const yTop = g.yOf(Math.max(grp.from, top)),
        yEnd = g.yOf(Math.min(sum, n));
      if (yEnd < y0 || yTop > y1) continue;
      const open = !A.folded(s, true, grp);
      const hasBox = sum < n && sum >= top && g.rowHeight(sum) > 0;
      const by = hasBox ? g.yOf(sum) + g.rowHeight(sum) / 2 - 7 : yEnd;
      if (open && by - yTop > 6) {
        const line = el('i', 'ol-l');
        line.style.left = x + 7 + 'px';
        line.style.top = yTop + 4 + 'px';
        line.style.height = by - yTop - 6 + 'px';
        rowOut.appendChild(line);
      }
      if (hasBox) {
        const b = toggleBtn(true, grp, open);
        b.style.left = x + 'px';
        b.style.top = by + 'px';
        rowOut.appendChild(b);
      }
    }
  }
  if (s.colLevel) {
    const n = g.colXs ? g.colXs.length - 1 : C.shownCols();
    for (const grp of A.groupsOf(s, false, n)) {
      const sum = grp.to + 1,
        y = 2 + (grp.level - 1) * 3;
      const xs = g.colLeft(grp.from),
        open = !A.folded(s, false, grp);
      const hasBox = sum < n && g.colWidth(sum) > 0;
      const bx = hasBox ? g.colLeft(sum) + 3 : g.colLeft(sum);
      if (open && bx - xs > 6) {
        const line = el('i', 'ol-l h');
        line.style.left = xs + 4 + 'px';
        line.style.top = y + 'px';
        line.style.width = bx - xs - 2 + 'px';
        colOut.appendChild(line);
      }
      if (hasBox) {
        const b = toggleBtn(false, grp, open);
        b.style.left = bx + 'px';
        b.style.top = '7px';
        colOut.appendChild(b);
      }
    }
  }
}
const askOutline = () => {
  if (!outRaf) outRaf = requestAnimationFrame(drawOutline);
};

// ---------- a row's height: the bottom edge of its number dragged, or double-clicked to fit ----------
const GRIP = 4;
// the row whose number's bottom edge is under the pointer: { d, el } or null
function rowGripAt(e) {
  const no = e.target.closest && e.target.closest('.sh-no');
  if (!no) return null;
  const r = no.getBoundingClientRect();
  if (e.clientY < r.bottom - GRIP || e.clientY > r.bottom + 1) return null;
  return { d: +no.parentElement.dataset.d };
}
let rowDrag = null;
// the rows a drag or a double-click sets: the whole rows selected when the row is one of them, else that row alone
function rowsFor(d) {
  const t = target();
  if (t.whole.rows.length && d >= t.b.r1 && d <= t.b.r2) return t.rows;
  return [C.fileRow(d)];
}
const pxPerUnit = () => C.RH / (C.sheet().defH || 20);

// ---------- print settings: the family's side panel ----------
const printSide = el('aside', 'side');
printSide.id = 'printPanel';
export function openPrint() {
  if (!C.opened()) return;
  C.commit();
  C.shell.closeAll?.();
  hooks.closePanel?.();
  drawPrint();
  printSide.classList.add('on');
}
function closePrint() {
  printSide.classList.remove('on');
}
const printOf = (s) => s.print || {};
function setPrintStep(s, next) {
  if (C.readOnly()) {
    // a file only read prints all the same; its settings change for this printing
    s.print = next;
    return;
  }
  const before = A.setPrint(s, next);
  C.pushHist({
    layer: {
      undo: () => {
        A.setPrint(s, before);
        if (printSide.classList.contains('on')) drawPrint();
      },
      redo: () => {
        A.setPrint(s, next);
        if (printSide.classList.contains('on')) drawPrint();
      },
    },
  });
}
function drawPrint() {
  const s = C.sheet(),
    p = printOf(s);
  const body = el('div', 'side-body');
  const label = (t) => el('span', 'side-label', T(t));
  const margins = chips({
    id: 'printMargins',
    options: A.MARGINS.map(([k, n]) => [k, n]),
    get: () => A.marginsKey(printOf(s)),
    pick: (k) => {
      const m = A.MARGINS.find((x) => x[0] === k)[2];
      setPrintStep(s, { ...printOf(s), margins: { ...m } });
    },
  });
  const fit = toggleRow({
    id: 'printFit',
    label: '缩放至一页',
    get: () => !!printOf(s).fit,
    toggle: () => {
      const o = { ...printOf(s) };
      if (o.fit) {
        delete o.fit;
        delete o.fitW;
        delete o.fitH;
      } else o.fit = true;
      setPrintStep(s, o);
    },
  });
  const frozen = (s.freeze && s.freeze.r) || 1;
  const titles = printOf(s).titleRows;
  const rep = toggleRow({
    id: 'printTitles',
    label: '每页重复标题行',
    get: () => !!printOf(s).titleRows,
    toggle: () => {
      const o = { ...printOf(s) };
      if (o.titleRows) delete o.titleRows;
      else o.titleRows = [0, frozen - 1];
      setPrintStep(s, o);
      drawPrint();
    },
  });
  const parts = [el('div'), fit, rep];
  parts[0].append(label('页边距'), margins);
  if (titles) {
    const n = titles[1] - titles[0] + 1,
      opts = [1, 2, 3];
    if (titles[0] === 0 && !opts.includes(n)) opts.push(n);
    const which = chips({
      id: 'printTitleRows',
      options: opts.map((k) => [String(k), k === 1 ? '第 1 行' : T('第 1–{n} 行', { n: k })]),
      get: () => (titles[0] === 0 ? String(n) : ''),
      pick: (k) => {
        setPrintStep(s, { ...printOf(s), titleRows: [0, +k - 1] });
        drawPrint();
      },
    });
    const w = el('div');
    w.append(label('标题行'), which);
    parts.push(w);
  }
  const go = el('button', 'btn primary', T('打印'));
  go.type = 'button';
  go.id = 'printGo';
  go.addEventListener('click', () => {
    sound();
    closePrint();
    C.printSheet();
  });
  const row = el('div', 'side-row');
  row.appendChild(go);
  parts.push(row);
  body.append(...parts);
  printSide.replaceChildren(el('h3', '', T('打印')), body);
}

/**
 * Lays the printed table out as the sheet's print settings ask: the title rows repeated on every page (a <thead>),
 * the margins and orientation of the page, and the table scaled to one page. `rows` are the file rows the table was
 * made from (grid.printTable), in order.
 */
export function printLayout(paper, table, rows) {
  if (!C) return;
  const s = C.sheet(),
    p = printOf(s),
    hid = s.rowHidden;
  const shown = rows.filter((r) => !(hid && hid.has(r)));
  const body = table.tBodies[0];
  if (p.titleRows && body) {
    const [a, b] = p.titleRows,
      head = el('thead');
    shown.forEach((r, i) => {
      if (r >= a && r <= b && body.rows[i]) head.appendChild(body.rows[i].cloneNode(true));
    });
    // a title row printed at the top already is the thead's, once
    [...body.rows].slice(0, head.rows.length).forEach((tr, i) => {
      if (shown[i] >= a && shown[i] <= b) tr.remove();
    });
    if (head.rows.length) table.insertBefore(head, body);
  }
  const m = p.margins || A.MARGINS[1][2];
  let css = `@page { margin: ${m.t}in ${m.r}in ${m.b}in ${m.l}in;${p.landscape ? ' size: landscape;' : ''} }`;
  table.style.zoom = '';
  if (p.fit) {
    // A4, less the margins, in CSS pixels
    const pw = ((p.landscape ? 11.69 : 8.27) - m.l - m.r) * 96,
      ph = ((p.landscape ? 8.27 : 11.69) - m.t - m.b) * 96;
    paper.classList.add('measuring');
    const w = table.offsetWidth,
      h = table.offsetHeight;
    paper.classList.remove('measuring');
    const k = Math.min(1, w ? pw / w : 1, p.fitH === 0 || !h ? 1 : ph / h);
    if (k < 1) table.style.zoom = String(Math.floor(k * 1000) / 1000);
  }
  let st = document.getElementById('printPage');
  if (!st) {
    st = el('style');
    st.id = 'printPage';
    document.head.appendChild(st);
  }
  st.textContent = '@media print { ' + css + ' }';
}

// ---------- the bar follows the selected cell ----------
/** Shows the selected cell's style on the bar; draws the group buttons again. Called whenever the selection moves. */
export function sync() {
  if (!C || !C.opened()) return;
  const st = here(),
    f = st.font || {},
    s = C.sheet(),
    sel = C.sel();
  const on = (b, v) => b.setAttribute('aria-pressed', String(!!v));
  on(bBtn, f.b);
  on(iBtn, f.i);
  on(uBtn, f.u);
  on(sBtn, f.s);
  on(wrapBtn, st.wrap);
  const m = A.mergeOf(s, C.fileRow(sel.r), sel.c);
  on(mergeBtn, m && (m.r2 > m.r || m.c2 > m.c) && !C.hasView());
  const k = A.kindOf(st.numFmt || null);
  numLab.textContent = k === 'custom' ? T('自定义') : T(A.FORMATS.find((x) => x[0] === k)[1]);
  const sz = sizeHere();
  sizeLab.textContent = String(Math.round(sz * 2) / 2);
  const body = bodyFont().name,
    name = f.name || body;
  fontBtn.dataset.tip = T('字体') + ' · ' + (name ? shownName(name) : T('正文字体'));
  alignBtn.innerHTML = icon(H_ICON[st.h] || 'align-left');
  const fz = s.freeze;
  on(freezeBtn, fz && (fz.r || fz.c));
  freezeBtn.dataset.tip =
    fz && (fz.r || fz.c)
      ? T('冻结窗格 · 冻结至 {cell}', { cell: colName(fz.c || 0) + ((fz.r || 0) + 1) })
      : T('冻结窗格');
  const panel = hooks.panelOpen ? hooks.panelOpen() : null;
  on(cfBtn, panel === 'cf');
  on(insBtn, panel === 'chart' || panel === 'pivot');
  askOutline();
}

// ---------- keys ----------
/** The bar's keys, from the window's own key handler; true when the key was the bar's. */
export function keys(e, mod) {
  if (!C || !C.opened()) return false;
  const k = e.key.toLowerCase();
  if (mod && !e.altKey) {
    if (!e.shiftKey && (k === 'b' || k === 'i' || k === 'u')) {
      e.preventDefault();
      toggleFont(k);
      return true;
    }
    if (!e.shiftKey && (e.code === 'Digit5' || e.code === 'Numpad5')) {
      e.preventDefault();
      toggleFont('s');
      return true;
    }
    if (!e.shiftKey && (e.code === 'Digit1' || e.code === 'Numpad1')) {
      e.preventDefault();
      numMenu();
      return true;
    }
    if (e.code === 'Digit9' || e.code === 'Numpad9') {
      e.preventDefault();
      if (e.shiftKey) unhideHere(true);
      else hideRows();
      return true;
    }
  }
  if (e.key === 'F2' && e.shiftKey && !mod) {
    e.preventDefault();
    hooks.addComment?.();
    return true;
  }
  return false;
}

/**
 * Builds the bar into the window. `ctx` is what main.js lends: shell, grid, stage, bodyEl, frozenEl, lettersEl, RH,
 * opened(), readOnly(), refuse(), book(), sheet(), at(), sel(), box(), select(…), fileRow(d), displayCount(),
 * shownCols(), hasView(), cellRaw(r, c), valueAt(r, c), textAt(r, c), pushHist(entry), applyCells(list, layer),
 * refresh(), layout(), setFreeze(r, c), typing(), commit(), focus(), printSheet().
 */
export function initFmtBar(ctx) {
  C = ctx;
  const { shell } = ctx;
  shell.head.after(bar);
  shell.translates(bar);
  document.body.append(pop, pop2);
  shell.app.appendChild(fmtCard);
  shell.translates(fmtCard);
  shell.app.appendChild(printSide);
  shell.onLang(() => {
    // a button is named by the first part of its tip, whose words are the ones in the tables
    for (const b of bar.querySelectorAll('.tb[data-tip]')) b.setAttribute('aria-label', b.dataset.tip.split(' · ')[0]);
    sync();
    if (printSide.classList.contains('on')) drawPrint();
  });
  // the letters are drawn again with every layout: the column groups go back in
  new MutationObserver(() => {
    if (!colOut.isConnected && ctx.sheet && ctx.opened() && ctx.sheet().colLevel) askOutline();
  }).observe(ctx.lettersEl, { childList: true });
  ctx.stage.addEventListener(
    'scroll',
    () => {
      rowOut.style.left = ctx.stage.scrollLeft + 'px';
      askOutline();
    },
    { passive: true }
  );
  // a side panel opened from the top bar takes the print panel's place
  shell.metaEl.addEventListener('click', (e) => {
    if (e.target.closest('button')) closePrint();
  });

  // the painter: a gesture on the cells chooses where it goes, and the styles go there when it ends
  for (const host of [ctx.bodyEl, ctx.frozenEl, ctx.lettersEl])
    host.addEventListener('pointerdown', (e) => {
      if (painter && !e.button && !e.target.closest('.x-obj, .x-dd, .pv-tog, .sh-more, .sh-grip') && !rowGripAt(e))
        downOnCells = true;
    });
  addEventListener('pointerup', () => {
    if (!downOnCells) return;
    downOnCells = false;
    if (painter) requestAnimationFrame(applyPainter);
  });

  // a row's height: the bottom edge of its number
  for (const host of [ctx.bodyEl, ctx.frozenEl]) {
    host.addEventListener('pointermove', (e) => {
      if (rowDrag) return;
      root.classList.toggle('row-grip', !!rowGripAt(e));
    });
    host.addEventListener('pointerleave', () => {
      if (!rowDrag) root.classList.remove('row-grip');
    });
    host.addEventListener(
      'pointerdown',
      (e) => {
        if (e.button || !ctx.opened()) return;
        const g = rowGripAt(e);
        if (!g) return;
        e.stopPropagation();
        e.preventDefault();
        if (ctx.readOnly()) {
          ctx.refuse();
          return;
        }
        ctx.commit();
        const s = ctx.sheet(),
          rows = rowsFor(g.d);
        rowDrag = {
          s,
          rows,
          y: e.clientY,
          h: ctx.grid.rowHeight(g.d),
          before: rows.map((r) => [r, s.rowH ? s.rowH[r] : undefined]),
        };
        host.setPointerCapture(e.pointerId);
        root.classList.add('resizing-rows');
      },
      true
    );
    host.addEventListener('pointermove', (e) => {
      if (!rowDrag) return;
      const px = Math.max(8, Math.min(600, rowDrag.h + e.clientY - rowDrag.y));
      const s = rowDrag.s;
      if (!s.rowH) s.rowH = {};
      for (const r of rowDrag.rows) s.rowH[r] = Math.round((px / pxPerUnit()) * 100) / 100;
      ctx.grid.invalidate();
      ctx.layout();
    });
    const end = () => {
      if (!rowDrag) return;
      const { s, before } = rowDrag;
      rowDrag = null;
      root.classList.remove('resizing-rows', 'row-grip');
      const list = before.map(([r, old]) => [r, old, s.rowH[r]]).filter(([, a, b]) => a !== b);
      if (!list.length) return;
      touch(s, 'rows');
      ctx.pushHist({
        layer: { undo: () => A.undoRowHeights(s, list, -1), redo: () => A.undoRowHeights(s, list, 1) },
      });
    };
    host.addEventListener('pointerup', end);
    host.addEventListener('pointercancel', end);
    host.addEventListener(
      'dblclick',
      (e) => {
        const g = rowGripAt(e);
        if (!g || !ctx.opened()) return;
        e.stopPropagation();
        if (ctx.readOnly()) {
          ctx.refuse();
          return;
        }
        const s = ctx.sheet(),
          list = A.setRowHeights(s, rowsFor(g.d), null);
        if (list.length)
          ctx.pushHist({
            layer: { undo: () => A.undoRowHeights(s, list, -1), redo: () => A.undoRowHeights(s, list, 1) },
          });
      },
      true
    );
  }

  // a column's width set at its letter's edge (or fitted with a double-click) is the file's too, one step to undo
  let widthWas = null;
  ctx.lettersEl.addEventListener(
    'pointerdown',
    (e) => {
      const g = e.target.dataset && e.target.dataset.grip;
      widthWas = g != null && ctx.opened() ? { s: ctx.sheet(), c: +g, w: ctx.sheet().widths[+g] } : null;
    },
    true
  );
  const widthDone = () => {
    const was = widthWas;
    if (!was) return;
    const now = was.s.widths[was.c];
    if (now === was.w) return;
    widthWas = { ...was, w: now };
    if (ctx.readOnly()) return;
    const { s, c, w } = was;
    touch(s, 'cols');
    const put = (v) => {
      if (v == null) delete s.widths[c];
      else s.widths[c] = v;
      touch(s, 'cols');
    };
    ctx.pushHist({ layer: { undo: () => put(w), redo: () => put(now) } });
  };
  addEventListener('pointerup', () => requestAnimationFrame(widthDone));
  ctx.lettersEl.addEventListener('dblclick', () => requestAnimationFrame(widthDone));

  Object.assign(hooks, {
    openNumFormat: () => numMenu(),
    openFormatCard: () => openFmtCard(),
    hideRows,
    hideCols,
    unhideRows: () => unhideHere(true),
    unhideCols: () => unhideHere(false),
    unhideAll,
    groupRows: () => regroup(true, 1),
    ungroupRows: () => regroup(true, -1),
    groupCols: () => regroup(false, 1),
    ungroupCols: () => regroup(false, -1),
    clearFormat: () => {
      if (!canEdit()) return;
      const t = target(),
        s = t.s;
      const ch = A.setStyles(s, t.cells, (r, c) =>
        (s.rowSty && s.rowSty[r]) || (s.colSty && s.colSty[c]) ? 0 : undefined
      );
      if (ch) ctx.pushHist(styleStep(ch));
    },
    repeatFormat: () => {
      if (lastMake) restyle(lastMake);
    },
    openPrint,
    syncBar: sync,
  });
  return { sync, keys, closeMenus, printLayout, openPrint };
}
