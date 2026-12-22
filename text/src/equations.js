// Equations in the article view. Each is an inline atom holding Word's one-line writing of it (equation.js reads
// that), drawn as MathML; one alone in its paragraph is set on a line of its own, as Word sets it. Selecting one opens
// the edit card under the glass (the family's floating card, as Find has it) and turns the format bar into equation
// tools; the page redraws as you type, and the whole edit is one step to undo.
import { Plugin, PluginKey, NodeSelection, TextSelection } from 'prosemirror-state';
import { Decoration, DecorationSet } from 'prosemirror-view';
import { app, el, root, reduce, sound } from '@dotany/web/shared.js';
import { os } from '@dotany/web/keys.js';
import { inkfall as fieldInk } from '@dotany/web/inkfall-input.js';
import { T } from './i18n.js';
import { ICON } from './icons.js';
import { openPop } from './shell.js';
import { toMathML, autocorrect, settle } from './equation.js';
import { numberOf } from './schema.js';

const MATHML = 'http://www.w3.org/1998/Math/MathML';
export const COPY_EQ = () => os({ windows: '复制为 Word 公式', mac: '拷贝为 Word 公式' }),
  COPIED_EQ = () => os({ windows: '已复制，可粘贴至 Word。', mac: '已拷贝，可粘贴至 Word。' });

const GREEK = [
  ['α', '\\alpha'],
  ['β', '\\beta'],
  ['γ', '\\gamma'],
  ['δ', '\\delta'],
  ['ε', '\\epsilon'],
  ['θ', '\\theta'],
  ['λ', '\\lambda'],
  ['μ', '\\mu'],
  ['π', '\\pi'],
  ['ρ', '\\rho'],
  ['σ', '\\sigma'],
  ['φ', '\\varphi'],
  ['ω', '\\omega'],
  null,
  ['Δ', '\\Delta'],
  ['Σ', '\\Sigma'],
  ['Ω', '\\Omega'],
];
const SIGNS = [
  ['±', '\\pm'],
  ['×', '\\times'],
  ['÷', '\\div'],
  ['⋅', '\\cdot'],
  null,
  ['≤', '\\le'],
  ['≥', '\\ge'],
  ['≠', '\\ne'],
  ['≈', '\\approx'],
  null,
  ['∞', '\\infty'],
  ['∂', '\\partial'],
  ['→', '\\to'],
  ['∈', '\\in'],
];

// ---------- drawing ----------
const parsed = (src) => {
  const d = new DOMParser().parseFromString(src, 'application/xml').documentElement;
  return d && d.localName === 'math' && !d.getElementsByTagName('parsererror').length
    ? document.importNode(d, true)
    : null;
};
// the file's own drawing while the equation is as the file has it; the line's once it is edited
const drawingOf = (a) =>
  (a.mathml && (a.src === a.orig || a.fixed) && parsed(a.mathml))
  || parsed(toMathML(a.src))
  || document.createElement('span');
// the drawing, and after it the equation's number where it has one
const drawn = (a) => {
  const math = drawingOf(a),
    num = numberOf(math);
  return num ? [math, num] : [math];
};

// the parts an edit added settle in, as typed letters do; what was there before stays still. Compared from both ends,
// sign by sign, so typing in the middle of an equation lights only what was typed.
const LEAF = 'mi, mn, mo, mtext';
function markFresh(before, after) {
  const id = (e) => e.localName + ':' + e.textContent;
  const a = [...before.querySelectorAll(LEAF)].map(id),
    els = [...after.querySelectorAll(LEAF)],
    b = els.map(id);
  let p = 0;
  while (p < a.length && p < b.length && a[p] === b[p]) p++;
  let s = 0;
  while (s < a.length - p && s < b.length - p && a[a.length - 1 - s] === b[b.length - 1 - s]) s++;
  for (let i = p; i < b.length - s; i++) els[i].classList.add('inkfall-fresh');
}

export class MathView {
  constructor(node) {
    this.node = node;
    this.dom = document.createElement('span');
    this.dom.className = 'eq' + (node.attrs.fixed ? ' fixed' : '');
    this.dom.contentEditable = 'false';
    this.dom.replaceChildren(...drawn(node.attrs));
  }
  update(node) {
    if (node.type !== this.node.type) return false;
    const changed = node.attrs.src !== this.node.attrs.src;
    this.node = node;
    if (changed) {
      const before = this.dom.firstElementChild,
        parts = drawn(node.attrs);
      if (before && !reduce) markFresh(before, parts[0]);
      this.dom.replaceChildren(...parts);
    }
    return true;
  }
  selectNode() {
    this.dom.classList.add('sel');
  }
  deselectNode() {
    this.dom.classList.remove('sel');
  }
  ignoreMutation() {
    return true;
  }
}

// an equation alone in its paragraph is a display equation: centred, at full size
const lines = new Plugin({
  props: {
    decorations(state) {
      const decos = [];
      state.doc.descendants((n, pos) => {
        if (n.isTextblock) {
          if (n.childCount === 1 && n.firstChild.type.name === 'math')
            decos.push(Decoration.node(pos, pos + n.nodeSize, { class: 'eq-line' }));
          return false;
        }
        return true;
      });
      return DecorationSet.create(state.doc, decos);
    },
  },
});

// ---------- copying for Word ----------
// Word reads MathML on the clipboard as an equation it can edit. It grows a bracket only when the bracket is written
// as mfenced, and lines rows up only at malignmark, so those two are rewritten; empty boxes are left out.
export function mathForWord(math) {
  const m = math.cloneNode(true);
  m.removeAttribute('class');
  for (const s of [...m.querySelectorAll('.slot')]) s.remove();
  for (const t of [...m.getElementsByTagNameNS(MATHML, 'mtable')]) {
    if (!t.hasAttribute('columnalign')) continue;
    t.removeAttribute('columnalign');
    for (const tr of [...t.children]) {
      const cell = document.createElementNS(MATHML, 'mtd');
      [...tr.children].forEach((td, i) => {
        if (i) cell.appendChild(document.createElementNS(MATHML, 'malignmark'));
        cell.append(...td.childNodes);
      });
      tr.replaceChildren(cell);
    }
  }
  for (const r of [...m.getElementsByTagNameNS(MATHML, 'mrow')]) {
    const a = r.firstElementChild,
      z = r.lastElementChild;
    const fence = (x, form) =>
      x && x.localName === 'mo' && x.getAttribute('fence') === 'true' && x.getAttribute('form') === form;
    const open = fence(a, 'prefix'),
      close = fence(z, 'postfix');
    if (!open && !close) continue;
    const f = document.createElementNS(MATHML, 'mfenced'),
      body = document.createElementNS(MATHML, 'mrow');
    f.setAttribute('open', open ? a.textContent : '');
    f.setAttribute('close', close ? z.textContent : '');
    if (open) a.remove();
    if (close && z !== a) z.remove();
    body.append(...r.childNodes);
    f.appendChild(body);
    r.replaceWith(f);
  }
  return new XMLSerializer().serializeToString(m);
}

// ---------- the card and the tools ----------
const key = new PluginKey('equations');

/**
 * The edit card, the tools for the format bar, and the editor's plugins. `parent` holds the card; `say` speaks a short
 * note (the family's). Returns the plugins, the insert command and the tools' group.
 */
export function setupEquations({ getView, parent, scroller, say }) {
  let at = -1, // the equation being edited
    orig = '',
    own = false; // a change of ours, which the watcher lets pass

  const button = (cls, icon, label, run) => {
    const b = el('button', cls);
    b.type = 'button';
    b.innerHTML = icon;
    b.setAttribute('aria-label', label);
    b.dataset.tip = label;
    b.addEventListener('mousedown', (e) => e.preventDefault());
    b.addEventListener('click', () => {
      sound();
      run(b);
    });
    return b;
  };

  // the card: the family's floating card, as Find has it, centred over the text
  const card = el('div', 'cfind eqcard');
  card.setAttribute('role', 'group');
  card.setAttribute('aria-label', '编辑公式');
  const row = el('div', 'f-row');
  const fi = el('span', 'fi');
  const input = document.createElement('input');
  input.type = 'text';
  input.spellcheck = false;
  input.autocomplete = 'off';
  input.placeholder = 'x^2+y^2=r^2';
  input.setAttribute('aria-label', '公式');
  fi.appendChild(input);
  fieldInk(input);
  const bCopy = button('f-b', ICON.copy, COPY_EQ(), (b) => copyWord(getView().nodeDOM(at), b));
  const bDone = button('f-b', ICON.check, os({ windows: '完成 · Enter', mac: '完成 · ↩' }), () => finish(true, true));
  row.append(el('span', 'eq-lab', '公式'), fi, bCopy, bDone);
  card.appendChild(row);
  parent.appendChild(card);

  // the tools, in place of the format bar's while an equation is open
  const tools = el('div', 'eq-tools');
  const tb = (icon, label, run) => button('tb', icon, label, run);
  const grp = (...bs) => {
    const g = el('div', 'grp');
    g.append(...bs);
    return g;
  };
  const menu = (list) => (b) => {
    const s = input.selectionStart,
      e = input.selectionEnd;
    const items = list.map((x) => (x ? { value: x[0], label: x[0], hint: x[1] } : { sep: true }));
    openPop(b, items, null, (v) => {
      input.setSelectionRange(s, e);
      put(v + '|');
      // the menu gives the focus back to the page after a pick: take it back
      setTimeout(() => {
        const c = input.selectionStart;
        input.focus();
        input.setSelectionRange(c, c);
      });
    });
  };
  tools.append(
    grp(
      // a fraction takes everything touching it, so one put after a letter is kept apart by a space
      tb(ICON.frac, '分式', () => {
        const before = input.value[input.selectionStart - 1] || '';
        const gap = /[\p{L}\p{N})\]}]/u.test(before) ? ' ' : '';
        put(gap + (input.selectionStart !== input.selectionEnd ? '($)/(|)' : '(|)/()'));
      }),
      tb(ICON.sup, '上标', () => put('^($|)')),
      tb(ICON.sub, '下标', () => put('_($|)')),
      tb(ICON.root, '根号', () => put('√($|)'))
    ),
    el('i', 'sep'),
    grp(
      tb(ICON.sum, '求和', () => put('∑_($|)^() ')),
      tb(ICON.integral, '积分', () => put('∫_($|)^() ')),
      tb(ICON.paren, '括号', () => put('($|)')),
      tb(ICON.matrix, '矩阵', () => put('[■($|&@&)]'))
    ),
    el('i', 'sep'),
    grp(tb(ICON.greek, '希腊字母', menu(GREEK)), tb(ICON.signs, '运算符号', menu(SIGNS)))
  );

  // a new equation, from the format bar or Alt+= as in Word
  const insert = () => {
    const v = getView();
    const tr = v.state.tr.replaceSelectionWith(v.state.schema.nodes.math.create({ src: '' }), false);
    const pos = tr.selection.from - 1;
    tr.setSelection(NodeSelection.create(tr.doc, pos));
    v.dispatch(tr.scrollIntoView());
    return true;
  };

  // what's typed goes into the card's line, then into the page
  function put(tpl) {
    const s = input.selectionStart,
      e = input.selectionEnd,
      sel = input.value.slice(s, e);
    const [pre, post = ''] = tpl.split('|');
    const head = pre.replace('$', sel),
      text = head + post.replace('$', sel);
    input.value = input.value.slice(0, s) + text + input.value.slice(e);
    input.focus();
    input.setSelectionRange(s + head.length, s + head.length);
    // as if typed: the field's ink settles it in, and the page follows
    input.dispatchEvent(new InputEvent('input', { inputType: 'insertText', data: text }));
  }
  input.addEventListener('input', () => {
    const fixed = autocorrect(input.value, input.selectionStart);
    if (fixed) {
      input.value = fixed.text;
      input.setSelectionRange(fixed.caret, fixed.caret);
    }
    setSrc(input.value, false);
  });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      finish(true, true);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      finish(false, true);
    }
  });

  // `keep`: the equation stays selected (while it is being edited); otherwise the page's selection is left alone
  function setSrc(src, toHistory, keep = true) {
    const v = getView();
    const node = v.state.doc.nodeAt(at);
    const tr = v.state.tr.setNodeMarkup(at, null, { ...node.attrs, src });
    if (keep) tr.setSelection(NodeSelection.create(tr.doc, at));
    if (!toHistory) tr.setMeta('addToHistory', false);
    own = true;
    v.dispatch(tr);
    own = false;
  }

  function open(pos) {
    at = pos;
    orig = getView().state.doc.nodeAt(pos).attrs.src;
    input.value = orig;
    card.classList.add('on');
    root.classList.add('eq-editing');
    // typing goes to the card at once: in the page it would replace the selected equation
    input.focus();
    input.setSelectionRange(orig.length, orig.length);
    requestAnimationFrame(() => {
      // the equation stays in sight below the card
      const dom = getView().nodeDOM(at);
      if (!dom) return;
      const r = dom.getBoundingClientRect(),
        top = card.getBoundingClientRect().bottom + 24;
      if (r.top < top) scroller.scrollBy({ top: r.top - top, behavior: reduce ? 'auto' : 'smooth' });
    });
  }

  // done (commit) or given up; `focus` puts the caret back after the equation
  function finish(commit, focus) {
    if (at < 0) return false;
    const v = getView(),
      pos = at,
      src = settle(input.value.trim());
    if (!commit) setSrc(orig, false, false);
    else if (src !== orig) {
      // one step for the whole edit, for undo
      setSrc(orig, false, false);
      if (src) setSrc(src, true, false);
    }
    at = -1;
    card.classList.remove('on');
    root.classList.remove('eq-editing');
    own = true;
    const tr = v.state.tr;
    // an equation left empty is no equation
    if (!(commit ? src : orig)) tr.delete(pos, pos + 1);
    else if (focus) tr.setSelection(TextSelection.create(tr.doc, pos + 1));
    if (tr.docChanged || focus) v.dispatch(tr);
    own = false;
    if (focus) v.focus();
    return true;
  }

  // the page's selection opens and closes the card; an equation the line can't hold all of only says so
  const watcher = new Plugin({
    key,
    view: () => ({
      update(v) {
        if (own || app.switching) return;
        const sel = v.state.selection;
        const onMath = sel instanceof NodeSelection && sel.node.type.name === 'math';
        if (onMath && sel.from === at) return;
        queueMicrotask(() => {
          if (at >= 0) finish(true, false);
          const now = getView().state.selection;
          if (!(now instanceof NodeSelection && now.node.type.name === 'math')) return;
          if (now.node.attrs.fixed) say(T('该公式暂不支持编辑。'));
          else open(now.from);
        });
      },
    }),
  });

  async function copyWord(eq, btn) {
    const math = eq && eq.querySelector('math');
    if (!math) return;
    try {
      await navigator.clipboard.writeText(mathForWord(math));
    } catch {
      return;
    }
    if (!btn) {
      say(T(COPIED_EQ()));
      return;
    }
    btn.innerHTML = ICON.check;
    btn.dataset.tip = T(COPIED_EQ());
    clearTimeout(btn.back);
    btn.back = setTimeout(() => {
      btn.innerHTML = ICON.copy;
      btn.dataset.tip = T(COPY_EQ());
    }, 1400);
  }

  return {
    plugins: [lines, watcher],
    insert,
    tools,
    card,
    copyWord,
    /** Another document is shown: the card goes, with nothing written into the new one. */
    reset: () => {
      at = -1;
      card.classList.remove('on');
      root.classList.remove('eq-editing');
    },
  };
}
