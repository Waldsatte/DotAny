// A Word document's header and footer, in page view: drawn faintly in each sheet's top and bottom margin, the page number
// in its place. Clicking one opens the equations' edit card over the text; the page follows as you type, and the whole
// edit is one step to undo. The page number is a field Word fills in: in the card's line it reads as {页码}, and the
// card's # button puts it in or takes it out. A header or footer that can't be edited here says so instead.
import { Plugin } from 'prosemirror-state';
import { app, el, sound } from '@dotany/web/shared.js';
import { inkfall as fieldInk } from '@dotany/web/inkfall-input.js';
import { os } from '@dotany/web/keys.js';
import { T } from './i18n.js';
import { icon, ICON, p } from './icons.js';

const PAGE = '￼';
const HASH = icon(p('M4 9h16', 'M4 15h16', 'M10 3 8 21', 'M16 3l-2 18'));

/**
 * The card and the plugin. `parent` holds the card, `stage` the page's first header and last footer, `isWord` says
 * whether the document shown is a Word one, `paged` whether page view is on, `lastPage` the number of the last sheet,
 * `say` speaks a short note.
 */
export function setupMargins({ getView, parent, stage, isWord, paged, lastPage, say }) {
  const token = () => '{' + T('页码') + '}';
  const shown = (text) => (text || '').replace(PAGE, token());
  const fromLine = (s) => {
    const t = token(),
      i = s.indexOf(t);
    return i < 0 ? s : s.slice(0, i) + PAGE + s.slice(i + t.length);
  };

  // ---------- the lines on the sheets ----------
  const firstHead = el('div', 'mg mg-head first-head'),
    lastFoot = el('div', 'mg mg-foot last-foot');
  stage.append(firstHead, lastFoot);
  const words = (m, page, which) => {
    if (!m) return '';
    const text = page === 1 && m.first != null ? m.first : m.text;
    return (text || '').replace(PAGE, String(page)).replace(/\t/g, '    ');
  };
  const fill = (e, m, page, which) => {
    const text = words(m, page, which);
    e.textContent = text || T(which === 'head' ? '页眉' : '页脚');
    e.classList.toggle('empty', !text);
    e.classList.toggle('fixed', !!(m && m.fixed));
    e.style.textAlign = (m && m.align) || 'left';
    e.dataset.which = which;
  };
  function draw() {
    if (!isWord() || !paged()) return;
    const { head, foot } = getView().state.doc.attrs;
    fill(firstHead, head, 1, 'head');
    fill(lastFoot, foot, lastPage(), 'foot');
    for (const e of getView().dom.querySelectorAll('.pb-foot')) fill(e, foot, +e.dataset.page, 'foot');
    for (const e of getView().dom.querySelectorAll('.pb-head')) fill(e, head, +e.dataset.page, 'head');
  }

  // ---------- the card ----------
  const card = el('div', 'cfind eqcard');
  card.setAttribute('role', 'group');
  const row = el('div', 'f-row'),
    lab = el('span', 'eq-lab'),
    fi = el('span', 'fi'),
    input = document.createElement('input');
  lab.id = 'margin-lab';
  card.setAttribute('aria-labelledby', lab.id);
  input.setAttribute('aria-labelledby', lab.id);
  input.type = 'text';
  input.className = 'plain';
  input.spellcheck = false;
  input.autocomplete = 'off';
  fi.appendChild(input);
  fieldInk(input);
  const fb = (html, label, run) => {
    const b = el('button', 'f-b');
    b.type = 'button';
    b.innerHTML = html;
    b.setAttribute('aria-label', label);
    b.dataset.tip = label;
    b.addEventListener('mousedown', (e) => e.preventDefault());
    b.addEventListener('click', () => {
      sound();
      run();
    });
    return b;
  };
  const bPage = fb(HASH, '显示页码', () => {
    const t = token();
    let v = input.value;
    if (v.includes(t))
      v = v
        .replace(' ' + t, '')
        .replace(t + ' ', '')
        .replace(t, '');
    else v = v.trim() ? v.replace(/\s*$/, ' ') + t : t;
    input.value = v;
    input.dispatchEvent(new Event('input'));
    input.focus();
  });
  const bDone = fb(ICON.check, os({ windows: '完成 · Enter', mac: '完成 · ↩' }), () => finish(true));
  row.append(lab, fi, bPage, bDone);
  card.appendChild(row);
  parent.appendChild(card);

  // what is open: { key: 'head' | 'foot', orig }
  let ed = null;
  const attr = (key, text, toHistory) => {
    const v = getView(),
      m = v.state.doc.attrs[key];
    const tr = v.state.tr.setDocAttribute(key, { ...(m || {}), text });
    if (!toHistory) tr.setMeta('addToHistory', false);
    v.dispatch(tr);
  };
  function open(key) {
    const m = getView().state.doc.attrs[key];
    if (!m) return;
    if (m.fixed) {
      say(T(key === 'head' ? '该页眉暂不支持编辑。' : '该页脚暂不支持编辑。'));
      return;
    }
    if (ed) finish(false);
    ed = { key, orig: m.text || '' };
    lab.textContent = T(key === 'head' ? '页眉' : '页脚');
    input.dataset.ph = key === 'head' ? '输入页眉' : '输入页脚';
    input.placeholder = T(input.dataset.ph);
    input.value = shown(ed.orig);
    sync();
    card.classList.add('on');
    input.focus();
    input.setSelectionRange(input.value.length, input.value.length);
  }
  // the card goes with the focus, keeping what was typed
  input.addEventListener('blur', () =>
    setTimeout(() => {
      if (ed && document.activeElement !== input) finish(false);
    })
  );
  const sync = () => bPage.setAttribute('aria-pressed', String(input.value.includes(token())));
  input.addEventListener('input', () => {
    if (!ed) return;
    sync();
    attr(ed.key, fromLine(input.value), false);
  });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      finish(true);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      cancel();
    }
  });
  // what was typed becomes one step to undo
  function finish(focus) {
    if (!ed) return;
    const { key, orig } = ed,
      text = fromLine(input.value).replace(/\s+$/, '');
    ed = null;
    card.classList.remove('on');
    attr(key, orig, false);
    if (text !== orig) attr(key, text, true);
    if (focus) getView().focus();
  }
  function cancel() {
    if (!ed) return;
    const { key, orig } = ed;
    ed = null;
    card.classList.remove('on');
    attr(key, orig, false);
    getView().focus();
  }

  // a click on a sheet's header or footer opens it
  const onClick = (e) => {
    const m = e.target.closest && e.target.closest('.mg');
    if (!m || !isWord() || !paged()) return;
    e.preventDefault();
    sound();
    open(m.dataset.which);
  };
  // the editor never sees the press: a sheet's margin is not a place in the words
  stage.addEventListener(
    'mousedown',
    (e) => {
      if (!(e.target.closest && e.target.closest('.mg'))) return;
      e.preventDefault();
      e.stopPropagation();
    },
    true
  );
  stage.addEventListener('click', onClick);

  const plugin = new Plugin({
    view: () => ({
      update() {
        draw();
      },
    }),
  });

  return {
    plugins: [plugin],
    card,
    draw,
    /** Another document is shown: the card goes. */
    reset() {
      ed = null;
      card.classList.remove('on');
    },
  };
}
