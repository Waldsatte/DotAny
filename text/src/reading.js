// Reading mode for Markdown: the file drawn as a finished document (md-read.js), to read and not to edit. It is a page
// of its own over the editor, which stays as it was underneath: the caret, the selection, the undo history and any
// unsaved work are kept, and nothing in the file changes. Switching keeps the reader's place: the block at the top of
// the window in one view is put at the same height in the other. Leaving without having scrolled puts the editor back
// exactly as it was.
//
// In and out: the top line's button and {Mod+E}; Esc also goes back to editing. Find goes back to
// editing and opens there.
import { TextSelection } from 'prosemirror-state';
import { app, el, root, reduce, sound, EASE } from '@dotany/web/shared.js';
import { modKey, os, used } from '@dotany/web/keys.js';
import { openLink } from '@dotany/web/link-ask.js';
import { isAbsolute, isRemotePath, onSameShare, joinPath } from '@dotany/web/paths.js';
import { underGlass } from '@dotany/web/under-glass.js';
import { T } from './i18n.js';
import { ICON } from './icons.js';
import { ALERT_TITLE } from './schema.js';
import * as be from './backend.js';
import { renderMarkdown } from './md-read.js';
import { blockLines } from './markdown.js';
import { cur, currentText, isEdited, localImage, setState, isCodeLoaded } from './files.js';
import { view } from './doc-editor.js';
import { shell, appEl, chrome, head, scroller, closePop, readBtn, wrapBtn } from './shell.js';

const host = el('div', 'mdhost');
host.tabIndex = -1;
host.setAttribute('role', 'document');
const stage = el('div', 'rd-stage');
const page = el('article', 'rd');
stage.appendChild(page);
host.appendChild(stage);
appEl.insertBefore(host, chrome);
underGlass(host, chrome);

let on = false,
  // where the editor was when reading began, and where the reading view was put then
  before = null,
  placedAt = 0;

/** A Markdown file that is open as text: in the article view, or in the code view (a long log never is). */
const canRead = () =>
  !!cur.kind && !cur.long && (cur.kind === 'md' || (root.classList.contains('code') && cur.lang === 'Markdown'));
const inArticle = () => cur.kind === 'md';
const code = () => (isCodeLoaded() ? app.code : null);

// the height at which "the place" is measured: just under the top line, which both views have (the format bar is the
// editor's alone), so what stood there stays where it was
const placeY = () => head.getBoundingClientRect().bottom + 24;
const clamp01 = (v) => Math.max(0, Math.min(1, v));

// ---------- the place in each view ----------
// the reading view's top-level blocks carry their lines: [data-line, data-end)
const readBlocks = () => [...page.querySelectorAll('[data-end]')];
function readPlace() {
  const y = placeY();
  for (const b of readBlocks()) {
    const r = b.getBoundingClientRect();
    if (r.bottom > y)
      return { line: +b.dataset.line, end: +b.dataset.end, frac: clamp01((y - r.top) / (r.height || 1)) };
  }
  return null;
}
function showReadPlace(p) {
  if (!p) return;
  const y = placeY();
  let best = null;
  for (const b of readBlocks()) {
    if (+b.dataset.line > p.line) break;
    best = b;
  }
  if (!best) return;
  const r = best.getBoundingClientRect();
  // the same share of the block, or, where the block's lines are known in both, the same line
  const s = +best.dataset.line,
    e = +best.dataset.end;
  const frac = p.byLine && e > s ? clamp01((p.line + p.frac - s) / (e - s)) : p.frac;
  host.scrollTop += r.top + frac * r.height - y;
}
function articlePlace() {
  const doc = view.state.doc,
    lines = blockLines(doc, cur.sources),
    y = placeY();
  let place = null;
  doc.forEach((node, offset, i) => {
    if (place || !lines[i]) return;
    const d = view.nodeDOM(offset);
    if (!d || !d.getBoundingClientRect) return;
    const r = d.getBoundingClientRect();
    if (r.bottom > y) place = { line: lines[i][0], end: lines[i][1], frac: clamp01((y - r.top) / (r.height || 1)) };
  });
  return place;
}
function showArticlePlace(p, caret) {
  const doc = view.state.doc,
    lines = blockLines(doc, cur.sources);
  let best = null;
  doc.forEach((node, offset, i) => {
    if (lines[i] && lines[i][0] <= p.line) best = { offset, node };
  });
  if (!best) return;
  const d = view.nodeDOM(best.offset);
  if (!d || !d.getBoundingClientRect) return;
  const r = d.getBoundingClientRect();
  scroller.scrollTop += r.top + p.frac * r.height - placeY();
  if (caret) {
    const sel = TextSelection.near(doc.resolve(Math.min(doc.content.size, best.offset + 1)));
    view.dispatch(view.state.tr.setSelection(sel));
  }
}
function codePlace() {
  const c = code(),
    at = c && c.lineAt(placeY());
  return at ? { line: at.line, end: at.line + 1, frac: at.frac, byLine: true } : null;
}
function showCodePlace(p, caret) {
  const c = code();
  if (!c) return;
  const exact = p.line + p.frac * (p.end - p.line);
  c.showLine(Math.floor(exact), exact - Math.floor(exact), placeY(), caret);
}

// ---------- the document ----------
const COPY = () => os({ windows: '复制', mac: '拷贝' }),
  COPIED = () => os({ windows: '已复制', mac: '已拷贝' });
function finish() {
  // an alert's title: its icon and its name, as the article view draws them
  page.querySelectorAll('blockquote.alert > .alert-t').forEach((t) => {
    const kind = t.parentElement.dataset.alert;
    t.innerHTML = ICON[kind] || '';
    const s = el('span', '', T(ALERT_TITLE[kind]));
    s.dataset.label = ALERT_TITLE[kind];
    t.appendChild(s);
  });
  // a code block's copy button, where its language's name gives way on hover
  page.querySelectorAll('pre.rd-code').forEach((pre) => {
    const b = el('button', 'f-b cp');
    b.type = 'button';
    b.innerHTML = ICON.copy;
    b.dataset.tipKey = COPY();
    b.dataset.tip = T(COPY());
    b.addEventListener('mousedown', (e) => e.preventDefault());
    b.addEventListener('click', async () => {
      sound();
      try {
        await navigator.clipboard.writeText(pre.querySelector('code').textContent);
      } catch {}
      b.innerHTML = ICON.check;
      b.dataset.tipKey = COPIED();
      b.dataset.tip = T(COPIED());
      clearTimeout(b.back);
      b.back = setTimeout(() => {
        b.innerHTML = ICON.copy;
        b.dataset.tipKey = COPY();
        b.dataset.tip = T(COPY());
      }, 2000);
    });
    pre.appendChild(b);
  });
  return pictures();
}
// a picture's words, where the picture itself is not shown: one on the web (nothing is fetched), on another computer,
// or missing
function asWords(img) {
  const alt = img.getAttribute('alt') || '';
  if (!alt) {
    img.remove();
    return;
  }
  img.replaceWith(el('span', 'rd-alt', alt));
}
function picturePath(src) {
  let s = src;
  try {
    s = decodeURIComponent(src);
  } catch {
    /* the address is what it is */
  }
  // a new file has no folder yet for a relative path to start from
  if (!isAbsolute(s) && !cur.dir) return null;
  return localImage(src);
}
async function pictures() {
  const local = [];
  page.querySelectorAll('img[data-src]').forEach((img) => {
    const src = img.dataset.src;
    if (/^data:image\//i.test(src)) img.src = src;
    else if (!src || /^https?:/i.test(src)) asWords(img);
    else {
      const path = picturePath(src);
      if (path) local.push([img, path]);
      else asWords(img);
    }
  });
  if (!local.length) return;
  await be.allowImages(local.map(([, p]) => p));
  for (const [img, path] of local) {
    img.addEventListener('error', () => asWords(img), { once: true });
    img.src = be.fileSrc(path);
  }
}
/** Redraws the words the view draws itself, in the language now on screen. */
function relabel() {
  page.querySelectorAll('[data-label]').forEach((e) => (e.textContent = T(e.dataset.label)));
  page.querySelectorAll('[data-tip-key]').forEach((e) => (e.dataset.tip = T(e.dataset.tipKey)));
}
shell.onLang(relabel);

// ---------- links: a web address asks first (link-ask.js), a place in this file scrolls, another file opens ----------
function scrollToId(id) {
  let target = null;
  for (const cand of ['h-' + id.toLowerCase(), id, 'user-' + id]) {
    target = page.querySelector('#' + CSS.escape(cand));
    if (target) break;
  }
  if (!target) return;
  host.scrollTo({
    top: host.scrollTop + target.getBoundingClientRect().top - placeY(),
    behavior: reduce ? 'auto' : 'smooth',
  });
}
function follow(href) {
  if (href.startsWith('#')) {
    let id = href.slice(1);
    try {
      id = decodeURIComponent(id);
    } catch {}
    scrollToId(id);
    return;
  }
  if (/^https?:\/\//i.test(href)) {
    openLink(href, be.openWebLink);
    return;
  }
  if (/^[a-z][a-z0-9+.-]+:/i.test(href) && !/^[a-z]:[\\/]/i.test(href)) return;
  // a file beside this one (docs/setup.md), and perhaps a place in it
  const [file, hash] = href.split('#');
  let name = file.split('?')[0];
  try {
    name = decodeURIComponent(name);
  } catch {}
  if (!name) return;
  if (!isAbsolute(name) && !cur.dir) return;
  const path = isAbsolute(name) ? name : joinPath(cur.dir, name);
  if (isRemotePath(path) && !onSameShare(path, cur.path)) return;
  if (cur.path && path.replace(/\\/g, '/').toLowerCase() === cur.path.replace(/\\/g, '/').toLowerCase()) {
    if (hash) follow('#' + hash);
    return;
  }
  sound();
  be.newWindow(null, path);
}
host.addEventListener('click', (e) => {
  const a = e.target.closest('a');
  if (!a || !page.contains(a)) return;
  e.preventDefault();
  if (a.dataset.href) follow(a.dataset.href);
});

// ---------- in and out ----------
// the button is down while reading. The editor's own buttons in the top line stay where they are, switched off: were they
// to go, the button would move from under the pointer
function syncButtons() {
  readBtn.setAttribute('aria-pressed', String(on));
  for (const b of [wrapBtn, document.getElementById('outlineBtn')]) if (b) b.disabled = on;
}
async function enter() {
  if (on || !canRead()) return;
  closePop();
  app.closeSaveAs(true);
  app.docFind.close();
  const c = code();
  if (c && !inArticle()) {
    c.closeTransient();
    c.leave();
  }
  const place = inArticle() ? articlePlace() : codePlace();
  before = { top: inArticle() ? scroller.scrollTop : c ? c.scrollTop : 0, place };
  const { html } = renderMarkdown(currentText());
  page.innerHTML = html;
  const loading = finish();
  on = true;
  root.classList.add('reading');
  syncButtons();
  host.scrollTop = 0;
  showReadPlace(place);
  placedAt = host.scrollTop;
  host.focus({ preventScroll: true });
  // pictures arriving can move what's below them: the place is kept while they come in
  await loading;
}
/** Back to editing. `quiet`: the file is going away (another opens, the window empties), so no place is kept. */
function leave(quiet = false) {
  if (!on) return;
  const moved = Math.abs(host.scrollTop - placedAt) > 2;
  const place = quiet || !moved ? null : readPlace();
  on = false;
  root.classList.remove('reading');
  syncButtons();
  page.textContent = '';
  if (quiet) return;
  setState(isEdited() ? '未保存' : '');
  const c = code();
  if (inArticle()) {
    if (place) showArticlePlace(place, true);
    else scroller.scrollTop = before.top;
  } else if (c) {
    if (place) showCodePlace(place, true);
    else c.scrollTop = before.top;
  }
  const back = inArticle() ? scroller : c && c.host;
  if (back && !reduce) back.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 240, easing: EASE });
  app.focus();
}
const toggle = () => (on ? leave() : enter());

app.reader = {
  get on() {
    return on;
  },
  leave,
};
readBtn.addEventListener('click', () => {
  sound();
  toggle();
});

const keys = app.keys;
app.keys = (e) => {
  if (modKey(e) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'e' && canRead()) {
    used(e);
    sound();
    toggle();
    return;
  }
  if (on && e.key === 'Escape') {
    used(e);
    sound();
    leave();
    return;
  }
  keys(e);
};
// typing while reading: a word on where editing is
host.addEventListener('keydown', (e) => {
  if (e.key.length === 1 && !modKey(e) && !e.altKey) setState('当前为阅读模式；按 Esc 返回编辑。');
});
const focus = app.focus;
app.focus = () => {
  if (on) host.focus({ preventScroll: true });
  else focus();
};
