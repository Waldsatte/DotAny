// Typing into a cell: the box over the cell and the formula well in the dock, both editing the same text. A formula is
// shown in colour as it is typed, each reference in its own colour with a box of that colour over its cells; clicking
// or dragging over cells (or pressing the arrows right after = ( , or a sign) writes their reference; names of
// functions are offered while one is typed, and the card of the function the caret is in says what each argument is.
// Text that a spreadsheet would turn into something else stays as typed; where it could be a date, a quiet note
// beside the cell offers the date.
//
// Between edits a hidden field waits over the selected cell with the keyboard (it is "parked"), so the first key,
// or an input method's first composition, starts the edit in place and nothing typed is lost.
import { el, icon, reduce, root } from '@dotany/web/shared.js';
import { T } from '@dotany/web/i18n.js';
import { REST, glideStep, farJump } from '@dotany/web/core.js';
import { modKey, os } from '@dotany/web/keys.js';
import { colName, serial, shiftFormula, formatNumber } from './sheet.js';
import {
  colourise,
  refsOf,
  canPoint,
  refText,
  pointInsert,
  cycleRefAt,
  contextAt,
  closeBrackets,
  dateLike,
  isFormula,
  todayText,
  timeText,
} from './typing.js';
import { FUNCS, startingWith, argIndex } from './funcs.js';
import { setupNotes, place as placeNote, addCheck, noteFor, hideNote, drawMarks } from './note.js';
export { showNote, hideNote, addCheck } from './note.js';

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

// the colours of a formula's references, light and dark: data colours like a chart's series (grid/chart.js), set as
// --ref-0 … --ref-5 for the theme in use (styles.css .r0 … .r5)
const REFS = [
  ['#2F6FDE', '#7FA6F2'],
  ['#D2493C', '#F08C80'],
  ['#8E4FC8', '#C29BEB'],
  ['#1F9A6B', '#6CCB9F'],
  ['#C77A12', '#E8AE5C'],
  ['#C2408B', '#EE8FC2'],
];
let refsDark = null;
function refColours() {
  const dark = /dark/.test(getComputedStyle(root).colorScheme);
  if (dark === refsDark) return;
  refsDark = dark;
  REFS.forEach(([light, deep], i) => root.style.setProperty('--ref-' + i, dark ? deep : light));
}
new MutationObserver(refColours).observe(root, {
  attributes: true,
  attributeFilter: ['data-theme', 'data-scheme', 'class'],
});
matchMedia('(prefers-color-scheme: dark)').addEventListener('change', refColours);

// a caret drawn over a coloured copy of the field's text, gliding from place to place like the family's (inkfall):
// the field's own caret is hidden, its text transparent; `mirror` holds the same text laid out the same way
function glider(wrap, field, mirror) {
  const caret = el('i', 'inkfall-caret');
  caret.setAttribute('aria-hidden', 'true');
  wrap.appendChild(caret);
  let cur = null,
    raf = 0,
    last = 0,
    movedAt = 0;
  function target() {
    if (document.activeElement !== field || field.selectionStart !== field.selectionEnd) return null;
    let off = field.selectionStart,
      rect = null,
      node;
    const walk = document.createTreeWalker(mirror, NodeFilter.SHOW_TEXT);
    while ((node = walk.nextNode())) {
      if (off <= node.length) {
        const r = document.createRange();
        r.setStart(node, off);
        r.setEnd(node, off);
        rect = r.getClientRects()[0] || r.getBoundingClientRect();
        break;
      }
      off -= node.length;
    }
    if (!rect) return null;
    const b = wrap.getBoundingClientRect(),
      h = parseFloat(getComputedStyle(field).fontSize) * 1.25;
    return { x: rect.left - b.left - wrap.clientLeft, y: rect.top - b.top - wrap.clientTop + (rect.height - h) / 2, h };
  }
  function frame(now) {
    raf = 0;
    if (!wrap.classList.contains('is-inkfall')) return;
    const dt = Math.min(64, now - last);
    last = now;
    const t = target();
    caret.classList.toggle('on', !!t);
    let resting = true;
    if (t) {
      let moving = false;
      if (reduce || farJump(cur, t, t.h)) cur = { ...t };
      else ({ pos: cur, moving } = glideStep(cur, t, dt));
      if (moving) movedAt = now;
      caret.style.transform = `translate(${cur.x}px, ${cur.y}px)`;
      caret.style.height = cur.h + 'px';
      caret.classList.toggle('is-blink', now - movedAt > REST);
      resting = !moving && now - movedAt > REST;
    } else cur = null;
    if (!resting) raf = requestAnimationFrame(frame);
  }
  return {
    // something moved the caret or changed the text: follow it, and blink only once it rests again
    kick() {
      movedAt = performance.now();
      caret.classList.remove('is-blink');
      if (!raf) {
        last = performance.now();
        raf = requestAnimationFrame(frame);
      }
    },
    on(yes) {
      wrap.classList.toggle('is-inkfall', yes);
      if (!yes) {
        cur = null;
        caret.classList.remove('on');
      } else this.kick();
    },
  };
}

/**
 * The editor of a table. `h` is what it needs from the page: see main.js `editHost`, which makes it. Returns the
 * dock's formula well (`well`), its ✓ / ✗ (`actions`), and the calls main.js makes.
 */
export function createEditor(h) {
  refColours();
  // ---------- the parts ----------
  const box = el('div', 'x-edit idle'),
    tag = el('div', 'tag'),
    mirror = el('div', 'x-mirror'),
    ta = document.createElement('textarea');
  ta.id = 'cellEdit';
  ta.spellcheck = false;
  ta.rows = 1;
  ta.setAttribute('autocomplete', 'off');
  ta.setAttribute('aria-label', T('编辑栏'));
  mirror.setAttribute('aria-hidden', 'true');
  box.append(tag, mirror, ta);
  const ac = el('div', 'x-ac'),
    hint = el('div', 'x-hint');
  ac.addEventListener('mousedown', (e) => e.preventDefault());
  [ac, hint].forEach((p) => p.addEventListener('pointerdown', (e) => e.stopPropagation()));
  // the well keeps its one line's place in the dock; its box (fBox) grows upward from there while it is typed in
  const well = el('span', 'x-fbar'),
    fBox = el('span', 'x-fbox'),
    fx = el('span', 'fx', 'fx'),
    fMirror = el('span', 'x-fmirror'),
    fIn = document.createElement('textarea');
  well.id = 'cellWell';
  fIn.id = 'cellBar';
  fIn.rows = 1;
  fIn.spellcheck = false;
  fIn.setAttribute('autocomplete', 'off');
  fIn.setAttribute('aria-label', T('编辑栏'));
  fx.setAttribute('aria-hidden', 'true');
  fMirror.setAttribute('aria-hidden', 'true');
  fBox.append(fx, fMirror, fIn);
  well.append(fBox);
  const actions = el('span', 'x-fact');
  actions.setAttribute('aria-hidden', 'true');
  const act = (id, n, tip, run) => {
    const b = el('button', 'tb');
    b.type = 'button';
    b.id = id;
    b.innerHTML = icon(n);
    b.setAttribute('aria-label', tip);
    b.dataset.tip = tip;
    b.tabIndex = -1;
    b.addEventListener('mousedown', (e) => e.preventDefault());
    b.addEventListener('click', run);
    actions.appendChild(b);
  };
  act('wellNo', 'close', os({ windows: '取消 · Esc', mac: '取消 · ⎋' }), () => finish(false));
  act('wellOk', 'check', os({ windows: '确定 · Enter', mac: '确定 · ↩' }), () => finish(true, [1, 0]));
  const caretBox = glider(box, ta, mirror),
    caretWell = glider(fBox, fIn, fMirror);
  let refEls = [];
  const noteCard = setupNotes({ layer: h.layer, rect: h.rangeRect, view: h.view, sheet: () => h.book()[h.at()] });

  // ---------- state ----------
  // ed: the edit under way. si/r/c: the cell (file row) of sheet si; d: its row on screen; mode 'enter' (started by
  // typing: the arrows point at cells in a formula) or 'edit' (F2, a double click, the well: the arrows move the caret);
  // from 'cell' or 'well': the field typed in. pt: the reference written by pointing last ({ from, to } in the text);
  // ptr: the cell the arrows point from; stamp: the date Ctrl+; wrote, while it is the whole entry
  let ed = null,
    pt = null,
    ptr = null,
    pick = 0,
    composing = false,
    drag = null,
    ours = false;
  const field = () => (ed && ed.from === 'well' ? fIn : ta);
  const other = () => (ed && ed.from === 'well' ? ta : fIn);

  // ---------- where the box goes ----------
  // over the cell, the size of the cell or wider, shifted left when it would run past the right of the view
  function placeBox() {
    const s = h.sel(),
      d = ed ? ed.d : s.r,
      c = ed ? ed.c : s.c,
      t = h.cellBox(d, c);
    if (!t) return;
    if (box.parentElement !== t.layer) {
      const had = document.activeElement === ta;
      t.layer.appendChild(box);
      if (had) ta.focus({ preventScroll: true });
    }
    const v = h.view(),
      want = ed ? Math.max(t.w + 2, 300) : t.w + 2,
      left =
        t.layer === h.layer()
          ? Math.max(t.x - 1 + Math.min(0, v.right - (t.x - 1 + want)), Math.min(t.x - 1, v.left + 4))
          : t.x - 1;
    Object.assign(box.style, { left: left + 'px', top: t.y - 1 + 'px', width: want + 'px', minWidth: t.w + 2 + 'px' });
    if (!ed) box.style.height = t.h + 2 + 'px';
  }
  function grow() {
    ta.style.height = '0px';
    const t = h.cellBox(ed.d, ed.c);
    ta.style.height = Math.max(ta.scrollHeight, t ? t.h - 1 : 28) + 'px';
    box.style.height = '';
  }

  // ---------- parked between edits ----------
  /** The hidden field goes to the selected cell and takes the keyboard, unless something else has it. */
  function park(force) {
    if (ed || !h.opened()) return;
    // a file that can't be changed takes no typing: the grid keeps the keyboard
    if (h.readOnly()) {
      if (document.activeElement === ta) h.stage().focus({ preventScroll: true });
      return;
    }
    placeBox();
    ta.value = '';
    const a = document.activeElement;
    if (force || a === ta || a === h.stage() || a === document.body || !a) ta.focus({ preventScroll: true });
  }
  const parked = () => !ed && document.activeElement === ta;

  // ---------- starting and ending ----------
  /** Starts editing the selected cell: with `first` as what is typed (null: what the cell holds). */
  function start(first = null, o = {}) {
    if (ed) return;
    if (!h.opened()) return;
    if (h.readOnly()) {
      h.refuse();
      ta.value = '';
      return;
    }
    hideNote();
    const s = h.sel(),
      si = h.at();
    ed = {
      si,
      d: s.r,
      c: s.c,
      r: h.fileRow(s.r),
      mode: o.mode || (first != null ? 'enter' : 'edit'),
      from: o.from || 'cell',
      stamp: null,
    };
    ed.orig = h.source(si, ed.r, ed.c);
    pt = ptr = null;
    pick = 0;
    box.classList.remove('idle', 'away');
    placeBox();
    const text = first != null ? first : ed.orig;
    if (o.keep == null) ta.value = text;
    else if (ed.from === 'well') ta.value = fIn.value;
    if (fIn.value !== ta.value) fIn.value = ta.value;
    well.classList.add('ed');
    actions.setAttribute('aria-hidden', 'false');
    h.editingChanged(true);
    const f = field();
    if (document.activeElement !== f) f.focus({ preventScroll: true });
    // the well keeps the caret where it was clicked
    if (o.keep == null && ed.from === 'cell') {
      const n = f.value.length;
      f.setSelectionRange(n, n);
    }
    caretBox.on(ed.from === 'cell');
    caretWell.on(ed.from === 'well');
    paint();
  }
  /** Ends the edit: `keep` writes it, then the selection moves by `move` ([rows, columns]); `all` writes every selected
   *  cell and keeps the selection. */
  function finish(keep, move = null, all = false) {
    if (!ed) return;
    const e = ed;
    let t = field().value;
    if (keep && isFormula(t)) t = closeBrackets(t);
    ed = null;
    pt = ptr = drag = null;
    composing = false;
    box.classList.remove('ime');
    well.classList.remove('ime');
    closeLists();
    clearRefs();
    caretBox.on(false);
    caretWell.on(false);
    box.classList.add('idle');
    box.classList.remove('away');
    well.classList.remove('ed', 'tall');
    fBox.style.height = '';
    actions.setAttribute('aria-hidden', 'true');
    // back to the sheet of the cell, when pointing went to another
    if (h.at() !== e.si) h.switchTo(e.si);
    h.editingChanged(false);
    if (keep && !h.readOnly()) {
      if (all) writeAll(e, t);
      else if (t !== e.orig || (e.stamp && t === e.stamp.text)) write(e, [{ r: e.r, c: e.c, text: t }]);
    }
    if (all) {
      h.say(T('已填入所选的全部单元格'));
      h.select(h.sel().r, h.sel().c, h.sel().r2, h.sel().c2);
    } else if (move) h.select(h.sel().r + move[0], h.sel().c + move[1]);
    else h.select(h.sel().r, h.sel().c, h.sel().r2, h.sel().c2);
    ta.value = '';
    ta.style.height = '';
    h.stage().focus({ preventScroll: true });
    park(true);
    syncWell();
  }
  // what is written: the text as typed, except the date Ctrl+; wrote when it is still the whole entry, which is a date
  function write(e, list) {
    const stamped = [],
      typed = [];
    for (const x of list) {
      if (e.stamp && x.text === e.stamp.text) stamped.push({ r: x.r, c: x.c, now: { n: e.stamp.n, fmt: 'date' } });
      else typed.push(x);
    }
    if (typed.length) h.write(e.si, typed);
    if (stamped.length) h.apply(e.si, stamped);
    for (const x of typed) noteGuess(e.si, x.r, x.c, x.text);
  }
  // Ctrl+Enter: the same entry in every selected cell; a formula's references move with each cell, as a fill would
  function writeAll(e, t) {
    const s = h.sel(),
      r1 = Math.min(s.r, s.r2),
      r2 = Math.max(s.r, s.r2),
      c1 = Math.min(s.c, s.c2),
      c2 = Math.max(s.c, s.c2),
      list = [];
    for (let d = r1; d <= r2; d++) {
      const r = h.fileRow(d);
      for (let c = c1; c <= c2; c++) {
        let text = t;
        if (isFormula(t) && (r !== e.r || c !== e.c)) text = shiftFormula(t, r - e.r, c - e.c) ?? t;
        list.push({ r, c, text });
      }
    }
    write(e, list);
  }

  // ---------- drawing what is typed ----------
  function paint() {
    if (!ed) return;
    const f = field(),
      t = f.value,
      caret = f.selectionStart;
    if (other().value !== t) other().value = t;
    const html = colourise(t, caret);
    mirror.innerHTML = html + '\u200b';
    fitWell(html);
    tag.innerHTML = `${esc(colName(ed.c) + (ed.r + 1))}<span>${esc(T(isFormula(t) ? '公式' : '文本'))}</span>`;
    grow();
    drawRefs(t, ed.si);
    suggest();
    (ed.from === 'well' ? caretWell : caretBox).kick();
  }
  // the dock's well between edits: what the selected cell holds, in colour
  function syncWell() {
    if (ed || !h.opened()) return;
    const s = h.sel(),
      t = h.source(h.at(), h.fileRow(s.r), s.c);
    if (fIn.value !== t) fIn.value = t;
    fitWell(colourise(t));
    fIn.readOnly = h.readOnly();
  }
  // Typed in, the well shows every line: it wraps and grows upward to WELL_LINES lines, then scrolls. Otherwise it is
  // one line, each line break shown as a ↵ (one character for one, so the text keeps its offsets).
  const WELL_LINES = 6,
    LINE_H = 20,
    PAD = 6;
  function fitWell(html) {
    const tall = !!ed && ed.from === 'well';
    well.classList.toggle('tall', tall);
    fMirror.innerHTML = tall ? html + '\u200b' : html.replace(/\n/g, '<i class="nl">\u21b5</i>');
    if (!tall) {
      fBox.style.height = '';
      fIn.scrollTop = 0;
    } else {
      fBox.style.height = LINE_H + 2 * PAD + 'px';
      const want = Math.min(fIn.scrollHeight, WELL_LINES * LINE_H + 2 * PAD);
      fBox.style.height = Math.max(LINE_H + 2 * PAD, want) + 'px';
    }
    fMirror.scrollTop = fIn.scrollTop;
    fMirror.scrollLeft = fIn.scrollLeft;
  }

  // ---------- the references' boxes ----------
  function clearRefs() {
    refEls.forEach((e) => e.remove());
    refEls = [];
  }
  // the boxes of a formula's references on the sheet in view; `home`: the index of the sheet the formula is on
  function drawRefs(t, home) {
    clearRefs();
    if (!isFormula(t)) return;
    const shown = h.at(),
      book = h.book(),
      name = book[shown] && book[shown].name.toLowerCase();
    for (const x of refsOf(t)) {
      const on = x.sheet == null ? shown === home : x.sheet.toLowerCase() === name;
      if (!on) continue;
      const rect = h.rangeRect(x.r1, x.c1, x.r2, x.c2);
      if (!rect) continue;
      const b = el('div', 'x-ref r' + x.k);
      b.setAttribute('aria-hidden', 'true');
      b.innerHTML = '<i></i><i></i><i></i><i></i>';
      Object.assign(b.style, { left: rect.x + 'px', top: rect.y + 'px', width: rect.w + 'px', height: rect.h + 'px' });
      h.layer().appendChild(b);
      refEls.push(b);
    }
  }

  // ---------- function names and arguments ----------
  function closeLists() {
    ac.classList.remove('on');
    hint.classList.remove('on');
  }
  let offered = [];
  // below the box, or above it when there is no room below
  function placeList(p) {
    const layer = h.layer();
    if (p.parentElement !== layer) layer.appendChild(p);
    const b = box.getBoundingClientRect(),
      l = layer.getBoundingClientRect(),
      v = h.view(),
      w = p.offsetWidth || 320,
      ht = p.offsetHeight || 160;
    let top = b.bottom - l.top + 8;
    if (top + ht > v.bottom - 8 && b.top - l.top - 30 - ht > v.top) top = b.top - l.top - 30 - ht;
    p.style.left = Math.max(v.left + 4, Math.min(b.left - l.left, v.right - w - 16)) + 'px';
    p.style.top = top + 'px';
  }
  function suggest() {
    const f = field(),
      t = f.value;
    if (!ed || !isFormula(t) || f.selectionStart !== f.selectionEnd) return closeLists();
    const { word, call } = contextAt(t, f.selectionStart);
    offered = word ? startingWith(word.s) : [];
    if (offered.length) {
      pick = Math.min(pick, offered.length - 1);
      ac.innerHTML =
        offered
          .map(
            (x, i) =>
              `<button type="button" tabindex="-1" data-fn="${x.name}" aria-pressed="${i === pick}"><b>${x.name}</b><span>${esc(T(x.short))}</span></button>`
          )
          .join('') + `<div class="foot">${esc(T('Tab 选用 · ↑↓ 切换'))}</div>`;
      ac.querySelectorAll('button').forEach((b) => b.addEventListener('click', () => take(b.dataset.fn)));
      hint.classList.remove('on');
      placeList(ac);
      ac.classList.add('on');
      return;
    }
    pick = 0;
    ac.classList.remove('on');
    const fn = call && FUNCS.get(call.name);
    if (!fn) return hint.classList.remove('on');
    const on = argIndex(fn, call.arg),
      name = on >= 0 ? fn.args[on].name : '';
    hint.innerHTML =
      `<div class="hd"><b>${fn.name}</b><span>${esc(T(fn.short))}</span></div>`
      + `<div class="sig">${fn.args
        .map(
          (a, i) =>
            `<i class="${i === on ? 'on' : a.opt ? 'may' : ''}">${esc(T(a.name))}${a.opt ? `<span class="o">\u3000${esc(T('可选'))}</span>` : ''}</i>`
        )
        .join('')}${fn.more ? '<span>…</span>' : ''}</div>`
      + `<div class="arg">${name ? `<b>${esc(T(name))}</b>` : ''}${esc(T(on >= 0 ? fn.arg[on] : fn.about))}</div>`
      + (fn.ex
        ? `<div class="ex"><span class="k">${esc(T('示例'))}</span><code>${colourise(T(fn.ex[0]))}</code><span class="to">→ ${esc(T(fn.ex[1]))}</span></div>`
        : '');
    placeList(hint);
    hint.classList.add('on');
  }
  // a name from the list: it replaces the word typed, and its bracket opens
  function take(name) {
    const f = field(),
      t = f.value,
      { word } = contextAt(t, f.selectionStart);
    if (!word) return;
    // an ASCII bracket, or the full-width one an input method types (U+FF08)
    const open = t[word.to] === '(' || t.charCodeAt(word.to) === 0xff08;
    const out = t.slice(0, word.from) + name + (open ? '' : '(') + t.slice(word.to),
      at = word.from + name.length + 1;
    setText(out, at);
  }
  function setText(t, at, keepPoint = false) {
    const f = field();
    ours = keepPoint;
    f.value = t;
    f.setSelectionRange(at, at);
    if (!keepPoint) pt = null;
    if (ed) {
      ed.stamp = ed.stamp && ed.stamp.text === t ? ed.stamp : null;
      paint();
    }
    ours = false;
  }
  function insert(s) {
    const f = field(),
      a = f.selectionStart,
      b = f.selectionEnd;
    setText(f.value.slice(0, a) + s + f.value.slice(b), a + s.length);
  }

  // ---------- pointing at cells ----------
  const pointable = () => {
    if (!ed) return false;
    const f = field();
    return f.selectionStart === f.selectionEnd
      ? canPoint(f.value, f.selectionStart, pt)
      : canPoint(f.value, f.selectionStart);
  };
  // the cells from display row d1, column c1 to d2, c2 of the sheet in view, written at the caret
  function pointAt(d1, c1, d2, c2, add = false) {
    const f = field(),
      a = h.fileRow(Math.min(d1, d2)),
      b = h.fileRow(Math.max(d1, d2)),
      shown = h.at(),
      ref = refText(a, Math.min(c1, c2), b, Math.max(c1, c2), shown === ed.si ? null : h.book()[shown].name),
      res = pointInsert(f.value, f.selectionStart, f.selectionEnd, ref, pt, add);
    setText(res.text, res.caret, true);
    pt = res.pointed;
    paint();
  }
  // a click or a drag on the grid while a formula is open
  function pointerDown(e) {
    if (e.button || !ed) return;
    if (e.target.closest && e.target.closest('.x-edit, .x-ac, .x-hint, .x-note')) {
      e.stopPropagation();
      return;
    }
    const away = h.at() !== ed.si;
    if (!away && !pointable()) {
      // anywhere else on the grid: the edit is written, and the grid does what the click does
      finish(true);
      return;
    }
    const at = h.hit(e);
    if (!at) return;
    e.preventDefault();
    e.stopPropagation();
    const add = modKey(e) && !!pt;
    drag = { d: at.d, c: at.c, el: e.currentTarget };
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      /* the pointer is already gone */
    }
    ptr = { d: at.d, c: at.c, d2: at.d, c2: at.c };
    pointAt(at.d, at.c, at.d, at.c, add);
  }
  function pointerMove(e) {
    if (!drag || !ed) return;
    const at = h.hit(e);
    if (!at || (at.d === ptr.d2 && at.c === ptr.c2)) return;
    ptr.d2 = at.d;
    ptr.c2 = at.c;
    pointAt(drag.d, drag.c, at.d, at.c);
  }
  const pointerUp = () => {
    drag = null;
    if (ed) field().focus({ preventScroll: true });
  };
  for (const g of h.grids()) {
    g.addEventListener('pointerdown', pointerDown, true);
    g.addEventListener('pointermove', pointerMove);
    g.addEventListener('pointerup', pointerUp);
    g.addEventListener('pointercancel', pointerUp);
    // a double click while pointing is two clicks on a cell, not an edit of it
    g.addEventListener(
      'dblclick',
      (e) => {
        if (ed) e.stopPropagation();
      },
      true
    );
  }
  // the arrows in a formula, right after a sign: they move a pointer from the cell being edited, Shift stretches it
  function pointKey(e, dr, dc) {
    const n = h.size();
    if (!ptr) ptr = { d: ed.d, c: ed.c, d2: ed.d, c2: ed.c };
    if (e.shiftKey) {
      ptr.d2 = Math.max(0, Math.min(n.rows - 1, ptr.d2 + dr));
      ptr.c2 = Math.max(0, Math.min(n.cols - 1, ptr.c2 + dc));
    } else {
      ptr.d = ptr.d2 = Math.max(0, Math.min(n.rows - 1, (pt ? ptr.d2 : ptr.d) + dr));
      ptr.c = ptr.c2 = Math.max(0, Math.min(n.cols - 1, (pt ? ptr.c2 : ptr.c) + dc));
    }
    h.reveal(ptr.d2, ptr.c2);
    pointAt(ptr.d, ptr.c, ptr.d2, ptr.c2);
  }
  /** A sheet's tab clicked while a formula is open where a reference can go: the sheet is shown and its selected cell
   *  written. True when the click was taken (main.js then doesn't end the edit). */
  function pointSheet(i) {
    if (!ed || !isFormula(field().value)) return false;
    if (h.at() === ed.si && !pointable()) return false;
    h.switchTo(i);
    const away = i !== ed.si;
    box.classList.toggle('away', away);
    if (away) {
      const s = h.sel();
      ptr = { d: s.r, c: s.c, d2: s.r, c2: s.c };
      pointAt(s.r, s.c, s.r, s.c);
    } else paint();
    field().focus({ preventScroll: true });
    return true;
  }

  // ---------- keys ----------
  const saveKey = (e) => modKey(e) && !e.altKey && e.key.toLowerCase() === 's';
  // {Mod+S} in the field: the family saves only when the key doesn't come from a text field, so it is sent on from the
  // grid, after what is typed is written
  function passSave(e) {
    e.preventDefault();
    e.stopPropagation();
    if (ed) finish(true);
    h.stage().dispatchEvent(
      new KeyboardEvent('keydown', {
        key: e.key,
        code: e.code,
        ctrlKey: e.ctrlKey,
        metaKey: e.metaKey,
        shiftKey: e.shiftKey,
        altKey: e.altKey,
        bubbles: true,
        cancelable: true,
      })
    );
  }
  // Ctrl+; today, Ctrl+Shift+; the time (e.code: the key, whatever the layout's shifted mark is)
  const stampKey = (e) => modKey(e) && !e.altKey && (e.code === 'Semicolon' || e.key === ';' || e.key === ':');
  function stamp(time) {
    const now = new Date();
    if (time) return insert(timeText(now));
    const text = todayText(now),
      f = field(),
      whole = f.value.slice(0, f.selectionStart) + f.value.slice(f.selectionEnd) === '';
    insert(text);
    if (whole) ed.stamp = { text, n: serial(now.getFullYear(), now.getMonth() + 1, now.getDate()) };
  }
  /** Ctrl+; and Ctrl+Shift+; on a selected cell: today as a date, the time as typed. True when the key was one. */
  function stampCell(e) {
    if (!stampKey(e) || !h.opened()) return false;
    e.preventDefault();
    if (h.readOnly()) {
      h.refuse();
      return true;
    }
    const s = h.sel(),
      r = h.fileRow(s.r),
      now = new Date();
    if (e.shiftKey) h.write(h.at(), [{ r, c: s.c, text: timeText(now) }]);
    else
      h.apply(h.at(), [
        { r, c: s.c, now: { n: serial(now.getFullYear(), now.getMonth() + 1, now.getDate()), fmt: 'date' } },
      ]);
    return true;
  }
  function onKey(e) {
    if (!ed) {
      // parked: the grid's keys go on to the page; {Mod+S} is passed on from the grid
      if (saveKey(e)) passSave(e);
      return;
    }
    // an input method's keys are its own until the words are chosen: Enter there picks them, it doesn't end the edit
    if (e.isComposing || e.keyCode === 229) return;
    if (saveKey(e)) return passSave(e);
    // the edit's keys end here: an Enter that ends it must not also reach the grid and move a second row
    e.stopPropagation();
    const k = e.key;
    if (ac.classList.contains('on') && offered.length) {
      if (k === 'ArrowDown' || k === 'ArrowUp') {
        e.preventDefault();
        pick = (pick + (k === 'ArrowDown' ? 1 : -1) + offered.length) % offered.length;
        ac.querySelectorAll('button').forEach((b, i) => b.setAttribute('aria-pressed', String(i === pick)));
        return;
      }
      if (k === 'Tab' || (k === 'Enter' && !e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey)) {
        e.preventDefault();
        take(offered[pick].name);
        return;
      }
      if (k === 'Escape') {
        e.preventDefault();
        offered = [];
        ac.classList.remove('on');
        return;
      }
    }
    if (stampKey(e)) {
      e.preventDefault();
      stamp(e.shiftKey);
      return;
    }
    if (k === 'F4') {
      e.preventDefault();
      const f = field(),
        res = cycleRefAt(f.value, f.selectionStart);
      if (res) setText(res.text, res.caret);
      return;
    }
    if (k === 'F2') {
      e.preventDefault();
      ed.mode = ed.mode === 'enter' ? 'edit' : 'enter';
      pt = ptr = null;
      return;
    }
    if (k === 'Enter' && e.altKey) {
      e.preventDefault();
      insert('\n');
      return;
    }
    if (k === 'Enter') {
      e.preventDefault();
      if (modKey(e)) finish(true, null, true);
      else finish(true, [e.shiftKey ? -1 : 1, 0]);
      return;
    }
    if (k === 'Tab') {
      e.preventDefault();
      finish(true, [0, e.shiftKey ? -1 : 1]);
      return;
    }
    if (k === 'Escape') {
      e.preventDefault();
      finish(false);
      return;
    }
    const dr = k === 'ArrowDown' ? 1 : k === 'ArrowUp' ? -1 : 0,
      dc = k === 'ArrowRight' ? 1 : k === 'ArrowLeft' ? -1 : 0;
    if ((dr || dc) && !modKey(e) && !e.altKey && ed.mode === 'enter' && (pointable() || (pt && ptr))) {
      e.preventDefault();
      pointKey(e, dr, dc);
    }
  }
  for (const f of [ta, fIn]) {
    f.addEventListener('keydown', onKey);
    // the caret moved without a change: the bracket pair, the lists and the caret follow
    const moved = () => {
      if (!ed) return;
      if (pt && field().selectionStart !== pt.to) pt = null;
      paint();
    };
    f.addEventListener('keyup', (e) => {
      if (/^(Arrow|Home|End|Page)/.test(e.key)) moved();
    });
    f.addEventListener('click', moved);
  }
  // typing into the parked field starts the edit with what was typed; an input method's composition starts it too,
  // and the words being composed stay where they are until they are chosen
  ta.addEventListener('input', (e) => {
    if (!ed) {
      if (!h.opened()) {
        ta.value = '';
        return;
      }
      start(null, { keep: true, mode: 'enter' });
      return;
    }
    if (!ours && !e.isComposing) pt = null;
    if (ed.from === 'cell') paint();
  });
  fIn.addEventListener('input', () => {
    if (!ed) start(null, { keep: true, mode: 'edit', from: 'well' });
    else if (ed.from === 'well') {
      pt = null;
      paint();
    }
  });
  fIn.addEventListener('focus', () => {
    if (!ed && h.opened() && !h.readOnly()) start(null, { mode: 'edit', from: 'well' });
  });
  fIn.addEventListener('scroll', () => {
    fMirror.scrollTop = fIn.scrollTop;
    fMirror.scrollLeft = fIn.scrollLeft;
    caretWell.kick();
  });
  for (const [f, w] of [
    [ta, box],
    [fIn, well],
  ]) {
    f.addEventListener('compositionstart', () => {
      composing = true;
      if (!ed && f === ta) start(null, { keep: true, mode: 'enter' });
      w.classList.add('ime');
    });
    f.addEventListener('compositionend', () => {
      composing = false;
      w.classList.remove('ime');
      setTimeout(() => {
        if (ed) paint();
      }, 0);
    });
  }

  // ---------- typed words kept as typed: the note that offers a date ----------
  // per sheet: cell → what was typed; answered ones are forgotten
  const guesses = new WeakMap();
  const guessesOf = (s) => {
    let m = guesses.get(s);
    if (!m) guesses.set(s, (m = new Map()));
    return m;
  };
  function noteGuess(si, r, c, text) {
    const s = h.book()[si],
      m = guessesOf(s),
      key = r + ',' + c;
    m.delete(key);
    if (isFormula(text)) return;
    const g = dateLike(text);
    if (g) m.set(key, { text, ...g, full: /^\d{4}|\d{4}$/.test(text.trim()) });
  }
  addCheck({
    find(s, r, c) {
      const m = guesses.get(s),
        g = m && m.get(r + ',' + c);
      if (!g) return null;
      // only while the cell still holds what was typed
      if (h.raw(h.book().indexOf(s), r, c) !== g.text) {
        m.delete(r + ',' + c);
        return null;
      }
      const si = h.book().indexOf(s);
      return {
        title: T('已按原样保留「{v}」', { v: g.text }),
        html: T('该内容也可识别为日期，可按需转为 {date}。', {
          date:
            '<b>'
            + esc(
              g.full ? T('{y} 年 {m} 月 {d} 日', { y: g.y, m: g.m, d: g.d }) : T('{m} 月 {d} 日', { m: g.m, d: g.d })
            )
            + '</b>',
        }),
        actions: [
          [
            T('转为日期'),
            () => {
              m.delete(r + ',' + c);
              h.apply(si, [{ r, c, now: { n: serial(g.y, g.m, g.d), fmt: 'date' } }]);
            },
          ],
          [T('保持原样'), () => m.delete(r + ',' + c)],
        ],
      };
    },
    cells(s) {
      const m = guesses.get(s);
      return m ? [...m.keys()].map((k) => k.split(',').map(Number)) : [];
    },
  });

  // ---------- what main.js calls ----------
  return {
    well,
    actions,
    noteCard,
    start,
    finish,
    park,
    parked,
    /** The grid took the focus (a click, the end of a dialog): the field being typed in takes it back, or the parked
     *  one takes it. */
    focusIn() {
      if (ed) field().focus({ preventScroll: true });
      else park(true);
    },
    pointSheet,
    stampCell,
    active: () => !!ed,
    /** The cell being edited ({ si, r, c, d }) or null. */
    editing: () => (ed ? { si: ed.si, r: ed.r, c: ed.c, d: ed.d } : null),
    /** Text still being typed goes into the sheet (before saving, before closing). */
    commit() {
      if (ed) finish(true);
    },
    /** The file closed or another opened: whatever was being typed is dropped. */
    reset() {
      if (ed) {
        ed = null;
        closeLists();
        clearRefs();
        caretBox.on(false);
        caretWell.on(false);
        box.classList.add('idle');
        well.classList.remove('ed', 'tall');
        fBox.style.height = '';
        actions.setAttribute('aria-hidden', 'true');
        h.editingChanged(false);
      }
      hideNote();
      ta.value = '';
      fIn.value = '';
      fMirror.textContent = '';
    },
    /** The selection moved, the sheet changed or the table was redrawn: the well, the parked field, the selected
     *  formula's boxes, the corner marks and the selected cell's note follow. */
    selectionChanged() {
      if (!h.opened()) return;
      drawMarks();
      if (ed) {
        if (box.parentElement) placeBox();
        placeNote();
        return;
      }
      syncWell();
      const s = h.sel(),
        one = s.r === s.r2 && s.c === s.c2;
      clearRefs();
      if (one) drawRefs(fIn.value, h.at());
      noteFor(h.book()[h.at()], h.fileRow(s.r), s.c, one);
      park();
    },
    /** What a cell's note-worthy text was typed as, for tests: the date it could be. */
    guessAt: (si, r, c) => {
      const m = guesses.get(h.book()[si]);
      return (m && m.get(r + ',' + c)) || null;
    },
    /** The text a cell shows for a date number, for tests. */
    dateText: (n) => formatNumber(n, 'date'),
  };
}

/** Root class while a cell is being typed in: the selection's fill handle steps aside. */
export const typingClass = (on) => root.classList.toggle('sh-typing', on);
