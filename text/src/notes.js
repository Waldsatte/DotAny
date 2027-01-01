// Links and footnotes in a Word document. A link is a mark on its words; a footnote is a number among them, its words
// listed at the end of the document. Clicking either opens the equations' edit card over the text, and the page follows
// as you type; the whole edit is one step to undo. Ctrl+K makes a link and Ctrl+Alt+F a footnote, as in Word; a web
// address pasted onto selected words links them; Ctrl+click opens a link in the browser.
import { Plugin, NodeSelection, TextSelection } from 'prosemirror-state';
import { app, el, reduce, sound } from '@dotany/web/shared.js';
import { os, keyLabel, platform } from '@dotany/web/keys.js';
import { inkfall as fieldInk } from '@dotany/web/inkfall-input.js';
import { T } from './i18n.js';
import { ICON } from './icons.js';
import { clipRow } from './clip-menu.js';
import { openPop } from './shell.js';
import { openWebLink } from './backend.js';
import { openLink as askLink } from '@dotany/web/link-ask.js';

// the shortcut key and the word for a click, as the keyboard names it: Ctrl+Click, ⌘Click
const modClick = () => keyLabel('Mod') + (platform === 'mac' ? '' : '+') + T('点击');

// what the family opens in a browser: http and https only (as dotany_base::links::web_address)
const isWeb = (s) => /^https?:\/\/[^/\s]/i.test(s);
const isUrl = (s) => /^(https?:\/\/|www\.)\S+$/i.test(s.trim());
// an address as typed, made one a link can go to: dotany.app is a web address, a@b.c a mail one
const tidyUrl = (s) => {
  s = s.trim();
  if (!s || s.startsWith('#') || /^[a-z][a-z0-9+.-]*:/i.test(s)) return s;
  if (/^[^\s@/]+@[^\s@/]+\.\w+$/.test(s)) return 'mailto:' + s;
  return /\.\w/.test(s) ? 'https://' + s.replace(/^\/+/, '') : s;
};

// the words around `pos` that carry one link, as [from, to, mark]
function linkAt(state, pos) {
  const type = state.schema.marks.link,
    $p = state.doc.resolve(pos),
    start = $p.start();
  const kids = [];
  $p.parent.forEach((n, o) => kids.push({ n, o }));
  let found = -1;
  for (let i = 0; i < kids.length; i++) {
    const { n, o } = kids[i];
    if (start + o <= pos && pos <= start + o + n.nodeSize && type.isInSet(n.marks)) {
      found = i;
      if (pos < start + o + n.nodeSize) break;
    }
  }
  if (found < 0) return null;
  const mark = type.isInSet(kids[found].n.marks);
  let a = found,
    b = found;
  while (a > 0 && mark.isInSet(kids[a - 1].n.marks)) a--;
  while (b < kids.length - 1 && mark.isInSet(kids[b + 1].n.marks)) b++;
  return [start + kids[a].o, start + kids[b].o + kids[b].n.nodeSize, mark];
}

/**
 * The card, the footnote list and the editor's plugins for links and footnotes. `parent` holds the card; `host` holds
 * the editor, the list goes after it; `isWord` says whether the document shown is a Word one; `say` speaks a short note.
 */
export function setupNotes({ getView, parent, host, scroller, isWord, say, more = () => [] }) {
  let own = false;
  const quiet = (tr) => {
    own = true;
    getView().dispatch(tr);
    own = false;
  };
  const LINK = () => getView().state.schema.marks.link,
    FN = () => getView().state.schema.nodes.footnote;

  // ---------- the card: the equations' card, with a line for words ----------
  const card = el('div', 'cfind eqcard');
  card.setAttribute('role', 'group');
  const row = el('div', 'f-row'),
    lab = el('span', 'eq-lab dyn'),
    fi = el('span', 'fi'),
    input = document.createElement('input');
  lab.id = 'note-lab';
  card.setAttribute('aria-labelledby', lab.id);
  input.setAttribute('aria-labelledby', lab.id);
  input.type = 'text';
  input.className = 'plain';
  input.spellcheck = false;
  input.autocomplete = 'off';
  fi.appendChild(input);
  fieldInk(input);
  const fb = (icon, label, run) => {
    const b = el('button', 'f-b');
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
  // the card shows the address being opened: the browser takes it straight away
  const bOpen = fb(ICON.openLink, '打开链接', () => openHref(tidyUrl(input.value), false));
  const bUnlink = fb(ICON.unlink, '移除链接', () => finish('remove', true));
  const bDelete = fb(ICON.trash, '删除脚注', () => finish('remove', true));
  const bDone = fb(ICON.check, os({ windows: '完成 · Enter', mac: '完成 · ↩' }), () => finish('commit', true));
  row.append(lab, fi, bOpen, bUnlink, bDelete, bDone);
  card.appendChild(row);
  parent.appendChild(card);

  // what is open: { kind: 'link', from, to, orig, mark, mirror } or { kind: 'fn', at, orig, fresh }. `mark` is the
  // link as it was, its tag with it: an address that ends as it was keeps it
  let ed = null;

  function show() {
    const link = ed.kind === 'link';
    lab.textContent = link ? T('链接') : T('脚注') + ' ' + fnNumber(ed.at);
    // the family translates a placeholder from what it remembers here
    input.dataset.ph = link ? '输入网址或邮箱' : '输入脚注';
    input.placeholder = T(input.dataset.ph);
    bOpen.hidden = bUnlink.hidden = !link;
    bDelete.hidden = link;
    input.value = ed.orig;
    bOpen.disabled = !isWeb(tidyUrl(input.value));
    card.classList.add('on');
    const take = () => {
      input.focus();
      input.setSelectionRange(input.value.length, input.value.length);
    };
    take();
    // a menu gives the focus back to the page after a pick: take it again
    setTimeout(() => ed && take());
    requestAnimationFrame(() => {
      // what is being edited stays in sight below the card
      const v = getView(),
        pos = link ? ed && ed.from : ed && ed.at;
      if (pos == null) return;
      const r = v.coordsAtPos(Math.min(pos, v.state.doc.content.size)),
        top = card.getBoundingClientRect().bottom + 24;
      if (r.top < top) scroller.scrollBy({ top: r.top - top, behavior: reduce ? 'auto' : 'smooth' });
    });
  }

  // ---------- links ----------
  function openLink(from, to, mark, mirror) {
    if (ed) finish('commit');
    ed = { kind: 'link', from, to, orig: mark ? mark.attrs.href : '', mark, mirror };
    show();
  }
  // the link's words and address as `href`, without a step to undo
  function setLink(href) {
    const tr = getView().state.tr;
    if (ed.mirror) {
      // a link made where nothing was selected: its words are its address, as in Word
      if (ed.to > ed.from) tr.delete(ed.from, ed.to);
      if (href) tr.insertText(href, ed.from);
      ed.to = ed.from + href.length;
    }
    if (ed.to > ed.from) {
      tr.removeMark(ed.from, ed.to, LINK());
      if (href) tr.addMark(ed.from, ed.to, linkMark(href, ed.mark));
    }
    tr.setMeta('addToHistory', false);
    quiet(tr);
  }
  // the link as it was, where the address is the one it had: its tag goes with it
  const linkMark = (href, orig) => (orig && href === orig.attrs.href ? orig : LINK().create({ href }));

  // ---------- footnotes ----------
  let nextId = 1;
  const fnNumber = (at) => {
    let n = 0,
      k = 0;
    getView().state.doc.descendants((node, pos) => {
      if (node.type === FN()) {
        n++;
        if (pos === at) k = n;
      }
    });
    return k;
  };
  function openFn(at) {
    if (ed) finish('commit');
    const node = getView().state.doc.nodeAt(at);
    if (node.attrs.fixed) {
      say(T('该脚注暂不支持编辑。'));
      return;
    }
    ed = { kind: 'fn', at, orig: node.attrs.text, fresh: at === freshAt };
    freshAt = -1;
    show();
  }
  function setFn(text, toHistory) {
    const v = getView(),
      node = v.state.doc.nodeAt(ed.at);
    const tr = v.state.tr.setNodeMarkup(ed.at, null, { ...node.attrs, text });
    tr.setSelection(NodeSelection.create(tr.doc, ed.at));
    if (!toHistory) tr.setMeta('addToHistory', false);
    quiet(tr);
  }
  // a new footnote goes in for undo only once it has words, so one undo takes it away whole
  let freshAt = -1;
  const addFootnote = () => {
    const v = getView(),
      end = v.state.selection.to;
    const tr = v.state.tr.insert(end, FN().create({ id: nextId++, text: '' }));
    tr.setSelection(NodeSelection.create(tr.doc, end)).setMeta('addToHistory', false);
    freshAt = end;
    v.dispatch(tr.scrollIntoView());
    return true;
  };

  // ---------- the card's line, as it is typed ----------
  input.addEventListener('input', () => {
    if (!ed) return;
    bOpen.disabled = !isWeb(tidyUrl(input.value));
    if (ed.kind === 'link') setLink(input.value.trim());
    else setFn(input.value, false);
  });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      finish('commit', true);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      finish('cancel', true);
    }
  });

  // commit: one step to undo; cancel: as it was; remove: the link's words stay, the footnote goes
  function finish(how, focus) {
    if (!ed) return false;
    const e = ed,
      v = getView();
    card.classList.remove('on');
    let caret;
    if (e.kind === 'link') {
      const href = how === 'remove' ? '' : how === 'cancel' ? e.orig : tidyUrl(input.value);
      setLink(e.orig); // back to how it was, then the change as one step
      ed = null;
      const tr = v.state.tr;
      if (href !== e.orig || e.mirror) {
        if (e.mirror) {
          if (href) tr.insertText(href, e.from).addMark(e.from, e.from + href.length, LINK().create({ href }));
          caret = e.from + href.length;
        } else {
          tr.removeMark(e.from, e.to, LINK());
          if (href) tr.addMark(e.from, e.to, linkMark(href, e.mark));
          caret = e.to;
        }
      } else caret = e.to;
      if (focus) tr.setSelection(TextSelection.create(tr.doc, Math.min(caret, tr.doc.content.size)));
      if (tr.docChanged || focus) quiet(tr);
    } else {
      const text = how === 'cancel' ? e.orig : input.value.trim();
      setFn(e.orig, false);
      ed = null;
      if (e.fresh) {
        // taken out again without a trace, then put in with its words as one step
        const node = v.state.doc.nodeAt(e.at);
        quiet(v.state.tr.delete(e.at, e.at + 1).setMeta('addToHistory', false));
        const tr = v.state.tr;
        if (how === 'commit' && text) {
          tr.insert(e.at, FN().create({ ...node.attrs, text }));
          if (focus) tr.setSelection(TextSelection.create(tr.doc, e.at + 1));
        } else if (focus) tr.setSelection(TextSelection.create(tr.doc, e.at));
        quiet(tr);
        if (focus) v.focus();
        return true;
      }
      const tr = v.state.tr;
      if (how === 'remove' || !text) tr.delete(e.at, e.at + 1);
      else {
        if (text !== e.orig) tr.setNodeMarkup(e.at, null, { ...v.state.doc.nodeAt(e.at).attrs, text });
        if (focus) tr.setSelection(TextSelection.create(tr.doc, e.at + 1));
      }
      if (tr.docChanged || focus) quiet(tr);
    }
    if (focus) v.focus();
    return true;
  }

  // the address goes to the browser once the link card has asked (`ask`), or at once where it is on screen already
  const openHref = (href, ask = true) => {
    if (!isWeb(href)) return;
    if (ask) askLink(href, openWebLink);
    else openWebLink(href);
  };

  // Ctrl+K: a link on the selected words, the one the caret is in, or a new one written as its address
  const makeLink = () => {
    const v = getView(),
      { from, to, empty } = v.state.selection;
    const at = linkAt(v.state, from);
    if (at && (empty || (from >= at[0] && to <= at[1]))) openLink(at[0], at[1], at[2], false);
    else if (empty) openLink(from, from, '', true);
    else openLink(from, to, '', false);
    return true;
  };

  // ---------- the footnotes, listed at the end ----------
  const list = el('section', 'fn-list');
  list.hidden = true;
  const drawNotes = (state) => {
    // after the editor, which mounts after this is set up
    if (host.lastElementChild !== list) host.appendChild(list);
    list.setAttribute('aria-label', T('脚注'));
    const notes = [];
    if (isWord())
      state.doc.descendants((n, pos) => {
        if (n.type === FN()) notes.push({ n, pos });
      });
    list.hidden = !notes.length;
    list.replaceChildren(
      ...notes.map(({ n, pos }, i) => {
        const b = el('button', 'fn-item');
        b.type = 'button';
        const words = el('span', 'fn-t', n.attrs.text || T('（空）'));
        words.dataset.raw = '';
        b.append(el('span', 'fn-k', String(i + 1)), words);
        b.addEventListener('click', () => {
          sound();
          const v = getView();
          v.dispatch(v.state.tr.setSelection(NodeSelection.create(v.state.doc, pos)).scrollIntoView());
        });
        return b;
      })
    );
    if (ed && ed.kind === 'fn') lab.textContent = T('脚注') + ' ' + fnNumber(ed.at);
  };

  // each footnote has an id of its own: a copy pasted in, or one from another document, takes the next free one
  const ids = new Plugin({
    appendTransaction(trs, _, state) {
      if (!trs.some((t) => t.docChanged)) return null;
      const seen = new Set(),
        again = [];
      state.doc.descendants((n, pos) => {
        if (n.type !== FN()) return;
        if (seen.has(n.attrs.id) || !(n.attrs.id > 0)) again.push(pos);
        else seen.add(n.attrs.id);
        nextId = Math.max(nextId, n.attrs.id + 1);
      });
      if (!again.length) return null;
      const tr = state.tr;
      for (const pos of again) tr.setNodeMarkup(pos, null, { ...state.doc.nodeAt(pos).attrs, id: nextId++ });
      return tr.setMeta('addToHistory', false);
    },
  });

  // ---------- into the editor ----------
  const plugin = new Plugin({
    props: {
      handleKeyDown(v, e) {
        if (!isWord()) return false;
        const mod = os({ windows: e.ctrlKey, mac: e.metaKey });
        if (mod && !e.altKey && !e.shiftKey && e.code === 'KeyK') {
          e.preventDefault();
          return makeLink();
        }
        if (mod && e.altKey && !e.shiftKey && e.code === 'KeyF') {
          e.preventDefault();
          return addFootnote();
        }
        return false;
      },
      // a web address pasted onto selected words links them
      handlePaste(v, e) {
        if (!isWord()) return false;
        const text = e.clipboardData && e.clipboardData.getData('text/plain');
        const { from, to, empty } = v.state.selection;
        if (empty || !text || !isUrl(text)) return false;
        v.dispatch(v.state.tr.removeMark(from, to, LINK()).addMark(from, to, LINK().create({ href: tidyUrl(text) })));
        return true;
      },
      handleClick(v, pos, e) {
        const a = e.target.closest && e.target.closest('a.lk');
        if (!a || !isWord()) return false;
        if (os({ windows: e.ctrlKey, mac: e.metaKey })) {
          openHref(a.getAttribute('href'));
          return true;
        }
        const at = linkAt(v.state, pos);
        if (at) queueMicrotask(() => openLink(at[0], at[1], at[2], false));
        return false;
      },
    },
    view: () => ({
      update(v, prev) {
        if (v.state.doc !== prev.doc) drawNotes(v.state);
        if (own || app.switching) return;
        const sel = v.state.selection;
        const onFn = sel instanceof NodeSelection && sel.node.type === FN();
        if (ed && ed.kind === 'fn' && onFn && sel.from === ed.at) return;
        queueMicrotask(() => {
          // a link's card stays while its line has the focus (the click that opened it moves the caret too)
          if (ed && !(ed.kind === 'link' && document.activeElement === input)) finish('commit');
          const now = getView().state.selection;
          if (now instanceof NodeSelection && now.node.type === FN()) openFn(now.from);
        });
      },
    }),
  });

  // right-click in a Word document's words: cut, copy and paste, a link and a footnote from here; on a link, its own
  // choices
  const menu = (e) => {
    if (!isWord() || (e.target.closest && e.target.closest('.eq, .doc-locked'))) return false;
    const v = getView(),
      a = e.target.closest && e.target.closest('a.lk');
    const point = {
      getBoundingClientRect: () => ({ left: e.clientX, width: 0, top: e.clientY, bottom: e.clientY }),
      contains: () => false,
    };
    e.preventDefault();
    const clip = clipRow(v);
    if (a) {
      const at = linkAt(v.state, v.posAtDOM(a, 0) + 1);
      const href = a.getAttribute('href');
      const items = [...clip.items, { value: 'edit', label: '编辑链接' }];
      if (isWeb(href)) items.push({ value: 'open', label: '打开链接', hint: modClick() });
      items.push({ value: 'off', label: '移除链接' });
      openPop(point, items, null, (k) => {
        if (clip.run(k)) return;
        if (k === 'open') return openHref(href);
        if (!at) return;
        if (k === 'edit') openLink(at[0], at[1], at[2], false);
        else v.dispatch(v.state.tr.removeMark(at[0], at[1], LINK()));
      });
      return true;
    }
    const extra = more();
    openPop(
      point,
      [
        ...clip.items,
        { value: 'link', label: '添加链接', hint: os({ windows: 'Ctrl+K', mac: '⌘K' }) },
        { value: 'fn', label: '添加脚注', hint: os({ windows: 'Ctrl+Alt+F', mac: '⌥⌘F' }) },
        ...extra.map(({ value, label, hint }) => ({ value, label, hint })),
      ],
      null,
      (k) => {
        if (clip.run(k)) return;
        const other = extra.find((x) => x.value === k);
        if (other) other.run();
        else if (k === 'link') makeLink();
        else addFootnote();
      }
    );
    return true;
  };

  return {
    plugins: [plugin, ids],
    card,
    menu,
    /** Another document is shown: the card goes, and new footnotes take ids from `next`. */
    reset(next) {
      ed = null;
      freshAt = -1;
      card.classList.remove('on');
      nextId = Math.max(1, next || 1);
      drawNotes(getView().state);
    },
    /** The language changed: the list's label follows it. */
    relabel() {
      list.setAttribute('aria-label', T('脚注'));
    },
  };
}
