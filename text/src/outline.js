// An article's outline: the headings of a Markdown or Word file in the family's side panel, laid out as DotAny Books
// lists a book's contents. A click goes to the heading and puts the caret at its end; the heading being read is the one
// on the pill. It follows the text as it is written, a moment after each change.
import { Plugin, TextSelection } from 'prosemirror-state';
import { app, el, reduce, root, sound } from '@dotany/web/shared.js';
import { schema } from './schema.js';
import { T } from './i18n.js';

const N = schema.nodes;
let panel = null,
  button = null,
  list = null,
  pill = null,
  getView = () => null,
  scroller = null,
  rows = [],
  shown = '',
  redrawTimer = 0,
  markFrame = 0,
  // the row a click is going to: the pill waits there while the page scrolls to it, instead of passing every row on the way
  steering = null,
  steerTimer = 0;

const isOpen = () => !!panel && panel.classList.contains('on');
// the outline is for the files that have headings: Markdown and Word
const fits = () =>
  !root.classList.contains('code') && !root.classList.contains('reading') && (app.kind === 'md' || app.kind === 'doc');

/** Every heading that has words: its level, its words, where it is. */
function headingsOf(doc) {
  const out = [];
  doc.descendants((n, pos) => {
    if (n.type === N.heading) {
      const text = n.textContent.replace(/\s+/g, ' ').trim();
      if (text) out.push({ level: n.attrs.level, text, pos });
      return false;
    }
    return !n.isTextblock;
  });
  return out;
}

function draw() {
  const v = getView();
  if (!v || !isOpen()) return;
  const heads = headingsOf(v.state.doc),
    key = JSON.stringify(heads.map((h) => [h.level, h.text, h.pos]));
  if (key === shown) return markSoon();
  shown = key;
  const top = Math.min(...heads.map((h) => h.level)),
    keep = list.scrollTop;
  list.textContent = '';
  pill = el('i', 'toc-pl');
  list.appendChild(pill);
  if (!heads.length) list.appendChild(el('p', 'outline-none dyn', T('添加标题后，目录将显示于此。')));
  rows = heads.map((h) => {
    const b = el('button', 'toc-row');
    b.type = 'button';
    // a level under the top one steps in, at most three steps
    b.style.paddingLeft = 12 + Math.min(h.level - top, 3) * 14 + 'px';
    b.textContent = h.text;
    b.addEventListener('mousedown', (e) => e.preventDefault());
    b.addEventListener('click', () => go(h.pos, b));
    list.appendChild(b);
    return { b, pos: h.pos };
  });
  list.scrollTop = keep;
  mark();
}

// the heading being read: the last one whose top is above the top of the text under the glass
function mark() {
  const v = getView();
  if (!v || !rows.length) return place(null);
  // at the end of the text the last headings can't reach the top: the last one in sight is the one being read
  const box = scroller.getBoundingClientRect(),
    end = scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 2,
    line = end ? box.bottom - 24 : box.top + chromeH() + 48;
  let on = rows[0];
  for (const r of rows) {
    const dom = v.nodeDOM(r.pos);
    if (dom && dom.getBoundingClientRect && dom.getBoundingClientRect().top <= line) on = r;
  }
  place(on);
}
const markSoon = () => {
  if (steering) return;
  cancelAnimationFrame(markFrame);
  markFrame = requestAnimationFrame(mark);
};
function place(on) {
  rows.forEach((r) => r.b.setAttribute('aria-current', String(r === on)));
  if (!pill) return;
  pill.style.opacity = on ? 1 : 0;
  if (!on) return;
  pill.style.transform = `translateY(${on.b.offsetTop}px)`;
  pill.style.height = on.b.offsetHeight + 'px';
  // the pill stays in sight in a long outline
  const box = list.getBoundingClientRect(),
    b = on.b.getBoundingClientRect();
  if (b.top < box.top || b.bottom > box.bottom) list.scrollTop += b.top - box.top - box.height / 2;
}
const chromeH = () => parseFloat(getComputedStyle(root).getPropertyValue('--chrome-h')) || 0;

function go(pos, b) {
  const v = getView(),
    n = v && v.state.doc.nodeAt(pos);
  if (!n || n.type !== N.heading) return;
  sound();
  const from = scroller.scrollTop;
  v.dispatch(v.state.tr.setSelection(TextSelection.create(v.state.doc, pos + 1 + n.content.size)));
  v.focus();
  // the page goes from where it was straight to the heading, not by way of the caret
  scroller.scrollTop = from;
  const row = rows.find((r) => r.b === b);
  place(row);
  const dom = v.nodeDOM(pos);
  if (!dom || !dom.getBoundingClientRect) return;
  // the heading just under the glass, a little higher than the line that counts it as being read
  const top = from + dom.getBoundingClientRect().top - scroller.getBoundingClientRect().top - chromeH() - 24;
  steering = row;
  clearTimeout(steerTimer);
  steerTimer = setTimeout(() => stopSteering(), 1200);
  scroller.scrollTo({ top: Math.max(0, top), behavior: reduce ? 'auto' : 'smooth' });
}
// when the page stops, the clicked heading stays the one being read if it is in sight (near the end of the text it
// can't reach the top); a turn of the wheel hands back to the page at once
function stopSteering(e) {
  if (!steering) return;
  const row = steering,
    dom = getView() && getView().nodeDOM(row.pos);
  steering = null;
  clearTimeout(steerTimer);
  const box = scroller.getBoundingClientRect(),
    top = dom && dom.getBoundingClientRect ? dom.getBoundingClientRect().top : -1;
  if (e && e.type !== 'scrollend') mark();
  else if (top >= box.top + chromeH() && top < box.bottom) place(row);
  else mark();
}

/** Redraws the outline a moment after the text changes, while it is open. */
export const outlinePlugin = new Plugin({
  view: () => ({
    update(v, prev) {
      if (!isOpen() || v.state.doc === prev.doc) return;
      clearTimeout(redrawTimer);
      redrawTimer = setTimeout(draw, 150);
    },
  }),
});

/** The panel and its top-bar button, made once. */
export function createOutline(opts) {
  getView = opts.getView;
  scroller = opts.scroller;
  panel = opts.shell.sidePanel('outline', 'toc', '目录');
  panel.classList.add('outline');
  list = el('div', 'toc-list');
  const title = el('h3', 'dyn', T('目录'));
  panel.append(title, list);
  button = document.getElementById('outlineBtn');
  button.classList.add('doc-only', 'outline-only');
  button.dataset.tip = '目录';
  // the page makes room for the panel while it is open
  new MutationObserver(() => {
    const on = isOpen();
    root.classList.toggle('outline-open', on);
    shown = '';
    if (on) draw();
  }).observe(panel, { attributes: true, attributeFilter: ['class'] });
  // a file without headings (plain text, code) has no outline: the panel closes with it
  new MutationObserver(() => {
    if (isOpen() && !fits()) {
      panel.classList.remove('on');
      button.setAttribute('aria-pressed', 'false');
    }
  }).observe(root, { attributes: true, attributeFilter: ['class'] });
  scroller.addEventListener('scroll', () => isOpen() && markSoon(), { passive: true });
  scroller.addEventListener('scrollend', stopSteering);
  // a turn of the wheel or a drag of the bar takes over from a click
  scroller.addEventListener('wheel', stopSteering, { passive: true });
  scroller.addEventListener('pointerdown', stopSteering);
  return {
    redraw: () => ((shown = ''), draw()),
    // the title follows the language even while the panel is closed and not drawn
    relabel: () => (title.textContent = T('目录')),
  };
}
