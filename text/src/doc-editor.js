// The article view: ProseMirror with the drawn caret, the bars over a selection and a table, and A4 sheets for Word.
import { DOMParser as PMParser, Fragment, Slice } from 'prosemirror-model';
import { EditorState, Plugin, PluginKey, Selection, TextSelection, AllSelection } from 'prosemirror-state';
import { EditorView, Decoration, DecorationSet } from 'prosemirror-view';
import { baseKeymap, toggleMark, chainCommands } from 'prosemirror-commands';
import { history, undo, redo } from 'prosemirror-history';
import { keymap } from 'prosemirror-keymap';
import { wrapInList, liftListItem, splitListItem, sinkListItem } from 'prosemirror-schema-list';
import {
  tableEditing,
  addRowAfter,
  addColumnAfter,
  deleteRow,
  deleteColumn,
  deleteTable,
  mergeCells,
  splitCell,
  isInTable,
  goToNextCell,
  TableMap,
} from 'prosemirror-tables';
import { FOLLOW, REST, FRESH, glideStep, farJump } from '@dotany/web/core.js';
import { app, el, root, reduce, sound } from '@dotany/web/shared.js';
import { os, platform } from '@dotany/web/keys.js';
import { T, lang } from './i18n.js';
import * as be from './backend.js';
import { ICON } from './icons.js';
import {
  schema,
  pxOfPt,
  ptOfPx,
  getBodySize,
  DEFAULT_LH,
  ALERT_TITLE,
  columnShares,
  getBodyFont,
  HIGHLIGHT_CSS,
  bordersDom,
} from './schema.js';
import { docFindPlugin } from './doc-find.js';
import { picturesToRead, filePath, restyle, keepStored } from './doc-edit.js';
import { commentsPlugin, canComment, startComment, changeSigner } from './doc-comments.js';
import { linkRanges } from './markdown.js';
import { setupEquations, MathView, mathForWord, COPY_EQ, COPIED_EQ } from './equations.js';
import { setupNotes } from './notes.js';
import { setupFonts } from './fonts.js';
import { heavierPlugin, fontsListed } from './heavier.js';
import { setupMargins } from './margins.js';
import { setupToc } from './toc.js';
import { outlinePlugin } from './outline.js';
import { tableFormatPlugin } from './table-format.js';
import { setTocPages, shownBetween } from './docx-view.js';
import { setupChanges, SETTLING } from './changes.js';
import { trackChanges } from './track.js';
import { setupStructures } from './structures.js';
import {
  chrome,
  bar,
  seg,
  pill,
  pop,
  stage,
  scroller,
  editorHost,
  sels,
  lastNo,
  countEl,
  pageBtn,
  appEl,
  makeBtn,
  openPop,
  closePop,
  popOpenFor,
  shell,
} from './shell.js';

const M = schema.marks,
  N = schema.nodes;
// each kind of document allows only what its format can keep
const RICH = ['doc', 'md'],
  WORD = ['doc'];
const only = (kinds, cmd) => (s, d, v) => (kinds.includes(app.kind) ? cmd(s, d, v) : true);
export let view;
// ---------- commands ----------
const eachBlock = (state, fn) => {
  const { from, to } = state.selection;
  state.doc.nodesBetween(from, to, (n, pos, parent, index) => {
    if (n.isTextblock) {
      fn(n, pos, parent, index);
      return false;
    }
    return true;
  });
};
const blockKind = (state) => {
  const p = state.selection.$from.parent;
  return p.type === N.heading ? 'h' + p.attrs.level : p.type === N.paragraph ? 'p' : '';
};
const setBlock = (kind) => (view) => {
  const { state } = view,
    tr = state.tr,
    target = blockKind(state) === kind ? 'p' : kind;
  eachBlock(state, (n, pos, parent, index) => {
    const type = target === 'p' ? N.paragraph : N.heading;
    if (!parent.canReplaceWith(index, index + 1, type)) return;
    const base = { align: n.attrs.align, lh: n.attrs.lh };
    restyle(tr, pos, type, target === 'p' ? base : { ...base, level: +target[1] });
  });
  if (tr.docChanged) view.dispatch(keepStored(state, tr));
  return true;
};
const setBlockAttr = (key, value) => (view) => {
  const { state } = view,
    tr = state.tr;
  eachBlock(state, (n, pos) => tr.setNodeMarkup(pos, null, { ...n.attrs, [key]: value }));
  if (tr.docChanged) view.dispatch(keepStored(state, tr));
  return true;
};
// where Markdown can keep a line break: in a paragraph (a list item's too), not in a heading or a table cell
const breaksHere = (state) => {
  const { $from, $to } = state.selection;
  if ($from.parent.type !== N.paragraph || !$from.sameParent($to)) return false;
  for (let d = $from.depth; d > 0; d--) if ($from.node(d).type.spec.tableRole) return false;
  return true;
};
const markActive = (state, type) => {
  const { from, $from, to, empty } = state.selection;
  if (empty) return !!type.isInSet(state.storedMarks || $from.marks());
  return state.doc.rangeHasMark(from, to, type);
};
const markValue = (state, type, attr) => {
  const { $from, empty, from } = state.selection;
  const marks = empty
    ? state.storedMarks || $from.marks()
    : state.doc.resolve(from + 1 <= state.doc.content.size ? from + 1 : from).marks();
  const m = type.isInSet(marks);
  return m ? m.attrs[attr] : null;
};
const setValueMark = (type, attrs) => (view) => {
  const { state } = view,
    { from, to, empty } = state.selection;
  const tr = state.tr;
  if (empty) {
    attrs ? tr.addStoredMark(type.create(attrs)) : tr.removeStoredMark(type);
  } else {
    tr.removeMark(from, to, type);
    if (attrs) tr.addMark(from, to, type.create(attrs));
  }
  view.dispatch(tr);
  return true;
};
// a highlighter colour, or none: either takes the place of the grey a note's marked words came with. Code keeps its own
const CODE_FILL = 'E2E0DA';
const setHighlight = (c) => (view) => {
  const { state } = view,
    { from, to, empty } = state.selection;
  if (empty || !WORD.includes(app.kind)) return setValueMark(M.hl, c ? { c } : null)(view);
  const tr = state.tr.removeMark(from, to, M.hl);
  state.doc.nodesBetween(from, to, (n, pos) => {
    const shade = n.isText && M.shd.isInSet(n.marks);
    if (shade && shade.attrs.c !== CODE_FILL) tr.removeMark(Math.max(from, pos), Math.min(to, pos + n.nodeSize), shade);
    return true;
  });
  if (c) tr.addMark(from, to, M.hl.create({ c }));
  view.dispatch(tr);
  return true;
};
// superscript or subscript, or back to the line when it is already that
const toggleVert = (v) => (view) => setValueMark(M.vert, markValue(view.state, M.vert, 'v') === v ? null : { v })(view);
const inList = (state, type) => {
  const { $from } = state.selection;
  for (let d = $from.depth; d > 0; d--) if ($from.node(d).type === type) return true;
  return false;
};
const toggleList = (type) => (view) => {
  const { state } = view,
    dispatch = (tr) => view.dispatch(keepStored(state, tr));
  if (inList(state, type)) return liftListItem(N.list_item)(state, dispatch);
  if (inList(state, type === N.bullet_list ? N.ordered_list : N.bullet_list)) {
    let done = false;
    const { $from } = state.selection;
    for (let d = $from.depth; d > 0 && !done; d--) {
      const n = $from.node(d);
      if (n.type === N.bullet_list || n.type === N.ordered_list) {
        const tr = state.tr.setNodeMarkup($from.before(d), type);
        // Markdown keeps tasks in a bulleted list only, so a numbered one drops their boxes
        if (type === N.ordered_list)
          n.forEach((item, off) => {
            if (item.attrs.task != null)
              tr.setNodeMarkup($from.before(d) + 1 + off, null, { ...item.attrs, task: null });
          });
        dispatch(tr);
        done = true;
      }
    }
    return done;
  }
  return wrapInList(type)(state, dispatch);
};
// Where a table or picture asked for at the caret goes when it can't sit there. After the table it is in: a
// picture always (a cell holds words), a table in a Markdown file. After the list it is in, in a Markdown file: the
// article view reads a list item's words and the lists inside it, but no other block. Null: at the caret.
function blockPlace(state, outOfTables) {
  const { $from } = state.selection;
  if (outOfTables) for (let d = $from.depth; d > 0; d--) if ($from.node(d).type === N.table) return $from.after(d);
  if (app.kind === 'md')
    for (let d = 1; d <= $from.depth; d++) {
      const t = $from.node(d).type;
      if (t === N.bullet_list || t === N.ordered_list) return $from.after(d);
    }
  return null;
}
export function insertTable(view) {
  const cell = (head, t) =>
    (head ? N.table_header : N.table_cell).create(null, N.paragraph.create(null, t ? schema.text(t) : null));
  const heads = ['事项', '详情', '附注'].map(T);
  const rows = [
    N.table_row.create(
      null,
      heads.map((h) => cell(true, h))
    ),
    N.table_row.create(
      null,
      heads.map(() => cell(false))
    ),
    N.table_row.create(
      null,
      heads.map(() => cell(false))
    ),
  ];
  const table = N.table.create(null, rows),
    place = blockPlace(view.state, app.kind === 'md');
  const tr = place == null ? view.state.tr.replaceSelectionWith(table) : view.state.tr.insert(place, table);
  const after = place == null ? tr.mapping.map(view.state.selection.to) : place + table.nodeSize;
  if (after >= tr.doc.content.size - 1 && tr.doc.lastChild.type !== N.paragraph)
    tr.insert(tr.doc.content.size, N.paragraph.create());
  view.dispatch(tr.scrollIntoView());
}
// A picture as the document keeps it: a data URL Word takes as it is (PNG, JPEG, GIF), anything else drawn into a PNG,
// with its size in pixels. Null for one the page can't draw.
function keepablePicture(dataUrl) {
  return new Promise((done) => {
    const pic = new Image();
    pic.onload = () => {
      let src = dataUrl;
      if (!/^data:image\/(png|jpeg|gif)/.test(src)) {
        const c = el('canvas');
        c.width = pic.naturalWidth;
        c.height = pic.naturalHeight;
        c.getContext('2d').drawImage(pic, 0, 0);
        src = c.toDataURL('image/png');
      }
      done({ src, w: pic.naturalWidth, h: pic.naturalHeight });
    };
    pic.onerror = () => done(null);
    pic.src = dataUrl;
  });
}
const readAsDataUrl = (file) =>
  new Promise((done) => {
    const r = new FileReader();
    r.onload = () => done(String(r.result));
    r.onerror = () => done(null);
    r.readAsDataURL(file);
  });
function insertImage(view) {
  const input = el('input');
  input.type = 'file';
  input.accept = 'image/*';
  input.addEventListener('change', async () => {
    const f = input.files && input.files[0];
    if (!f) return;
    const url = await readAsDataUrl(f);
    const pic = url && (await keepablePicture(url));
    if (!pic) return;
    const image = N.image.create({ src: pic.src, alt: f.name, w: pic.w, h: pic.h });
    const place = blockPlace(view.state, true);
    const tr = place == null ? view.state.tr.replaceSelectionWith(image) : view.state.tr.insert(place, image);
    view.dispatch(tr.scrollIntoView());
    view.focus();
  });
  input.click();
}

// ---------- pictures that come with a paste ----------
// Pasted words bring their pictures as addresses: a web page's (https://…), or a file Word or WPS put in the temporary
// folder (file:///C:/…/clip_image001.png). The page shows neither, and a Word file can't be saved with them, so after
// the paste each is read in as a data URL, as a picture inserted from the toolbar is: the file from this computer, the
// web one fetched once from its address. One that can't be read is taken out. When the clipboard also holds picture
// bytes (a browser's Copy Image), they stand in for the one web picture the words point to if it can't be fetched.
const pasted = { srcs: new Set(), files: [] };
// how many pictures are read at once
const PICTURE_READS = 4;
function pictureFiles(data) {
  return [...((data && data.files) || [])].filter((f) => /^image\//.test(f.type));
}
// a paste or a drop goes through here; the pictures are read once it is in the document
function notePastedPictures(fragment) {
  const before = pasted.srcs.size;
  for (const src of picturesToRead(fragment)) pasted.srcs.add(src);
  if (pasted.srcs.size > before) setTimeout(() => settlePastedPictures(view), 0);
}
async function pictureFor(src, spare) {
  const path = filePath(src, platform === 'mac');
  let url = null;
  if (path) url = await be.pastePicture(path).catch(() => null);
  else if (/^data:/.test(src)) url = src;
  else if (/^https?:/i.test(src)) {
    url = await be.fetchPicture(src).catch(() => null);
    if (!url && spare.length) url = await readAsDataUrl(spare.shift());
  }
  return url ? keepablePicture(url) : null;
}
async function settlePastedPictures(v) {
  const srcs = [...pasted.srcs],
    files = pasted.files;
  pasted.srcs = new Set();
  pasted.files = [];
  if (!srcs.length) return;
  const spare = srcs.length === 1 ? files : [];
  const found = new Map();
  let next = 0;
  const reader = async () => {
    while (next < srcs.length) {
      const src = srcs[next++];
      found.set(src, await pictureFor(src, spare));
    }
  };
  await Promise.all(Array.from({ length: Math.min(PICTURE_READS, srcs.length) }, reader));
  const tr = v.state.tr;
  const hits = [];
  tr.doc.descendants((n, pos) => {
    if (n.type === N.image && found.has(n.attrs.src)) hits.push([pos, n]);
    return true;
  });
  // from the end, so the places before stay where they are
  for (const [pos, n] of hits.reverse()) {
    const pic = found.get(n.attrs.src);
    if (pic) tr.setNodeMarkup(pos, null, { ...n.attrs, src: pic.src, w: pic.w, h: pic.h });
    else tr.delete(pos, pos + n.nodeSize);
  }
  // it finishes the paste: undoing the paste takes the pictures with it
  if (tr.docChanged) v.dispatch(tr.setMeta('addToHistory', false));
}
// Pictures put in from files, each below the one before: under `after`, a part of the page, or at the document's end. The
// page stays where it is when the place is one that is seen.
app.putPictures = async (paths, after) => {
  if (!RICH.includes(app.kind) || !view.editable) return;
  let at = null;
  if (after && after.isConnected && after.parentNode === view.dom) {
    let pos = 0;
    for (let i = 0; i < view.state.doc.childCount; i++) {
      const size = view.state.doc.child(i).nodeSize;
      if (view.nodeDOM(pos) === after) at = pos + size;
      pos += size;
    }
  }
  const seen = at != null;
  for (const p of paths) {
    const url = await be.pastePicture(p).catch(() => null);
    const pic = url && (await keepablePicture(url));
    if (!pic) continue;
    const place = Math.min(at ?? Infinity, view.state.doc.content.size),
      image = N.image.create({ src: pic.src, alt: p.split(/[\\/]/).pop(), w: pic.w, h: pic.h });
    const tr = view.state.tr.insert(place, image);
    // where the next one goes
    at = tr.mapping.map(place, 1);
    view.dispatch(seen ? tr : tr.setSelection(Selection.atEnd(tr.doc)).scrollIntoView());
  }
};
// pictures alone on the clipboard (a screenshot, a browser's Copy Image): put in as the toolbar puts one
async function pastePictureFiles(v, files) {
  for (const f of files) {
    const url = await readAsDataUrl(f);
    const pic = url && (await keepablePicture(url));
    if (!pic) continue;
    const image = N.image.create({ src: pic.src, alt: f.name === 'image.png' ? '' : f.name, w: pic.w, h: pic.h });
    const place = blockPlace(v.state, true);
    const tr = place == null ? v.state.tr.replaceSelectionWith(image) : v.state.tr.insert(place, image);
    v.dispatch(tr.scrollIntoView());
  }
}

function pastePictures(v, e) {
  if (!RICH.includes(app.kind) || !e.clipboardData) return false;
  const files = pictureFiles(e.clipboardData),
    html = e.clipboardData.getData('text/html');
  if (files.length && !/<img[\s>]/i.test(html) && !e.clipboardData.getData('text/plain').trim()) {
    pastePictureFiles(v, files);
    return true;
  }
  // the paste itself happens after this, and transformPasted notes its pictures
  pasted.files = files;
  return false;
}

// ---------- letters settling in ----------
const freshKey = new PluginKey('fresh');
let composing = false,
  compStart = -1,
  freshTimer = 0;
const freshDrop = (view) => {
  clearTimeout(freshTimer);
  freshTimer = setTimeout(
    () => view.dispatch(view.state.tr.setMeta(freshKey, { drop: performance.now() })),
    FRESH + 20
  );
};
const freshPlugin = new Plugin({
  key: freshKey,
  state: {
    init: () => [],
    apply(tr, list) {
      let out = tr.docChanged
        ? list
            .map((f) => ({ from: tr.mapping.map(f.from, 1), to: tr.mapping.map(f.to, -1), t: f.t }))
            .filter((f) => f.to > f.from)
        : list;
      const m = tr.getMeta(freshKey);
      if (m && m.add) out = [...out, m.add];
      if (m && m.drop) out = out.filter((f) => m.drop - f.t < FRESH);
      return out;
    },
  },
  props: {
    // the age goes in as a negative delay, so a line redrawn mid-way does not start the fade again
    decorations(state) {
      const list = freshKey.getState(state);
      if (!list.length || composing) return null;
      const now = performance.now();
      return DecorationSet.create(
        state.doc,
        list.map((f) =>
          Decoration.inline(f.from, f.to, { class: 'fresh', style: `animation-delay:-${Math.round(now - f.t)}ms` })
        )
      );
    },
    handleTextInput(view, from, to, text) {
      if (composing || view.composing || reduce) return false;
      const tr = view.state.tr.insertText(text, from, to);
      // the caret follows the letter, even if a click's new place has not reached the editor's state yet
      tr.setSelection(TextSelection.create(tr.doc, from + text.length));
      tr.setMeta(freshKey, { add: { from, to: from + text.length, t: performance.now() } });
      view.dispatch(tr.scrollIntoView());
      freshDrop(view);
      return true;
    },
    // what an input method commits settles in as one piece
    handleDOMEvents: {
      compositionstart(view) {
        composing = true;
        compStart = view.state.selection.from;
        return false;
      },
      compositionend(view) {
        composing = false;
        const from = compStart;
        compStart = -1;
        if (from < 0 || reduce) return false;
        setTimeout(() => {
          const to = view.state.selection.head;
          if (to > from) {
            view.dispatch(view.state.tr.setMeta(freshKey, { add: { from, to, t: performance.now() } }));
            freshDrop(view);
          }
        }, 0);
        return false;
      },
    },
  },
});

// ---------- Markdown links stay the text they are; they only read as links ----------
const linksKey = new PluginKey('mdLinks');
const linkDecorations = (doc) => {
  const list = [];
  doc.descendants((node, pos) => {
    if (!node.isTextblock) return true;
    // a code block's words are code, links included
    if (node.type.spec.code) return false;
    const text = node.textContent;
    if (text.includes('[') || text.includes('http'))
      for (const [a, b] of linkRanges(text))
        // inside inline code it is code, not a link
        if (!doc.rangeHasMark(pos + 1 + a, pos + 1 + b, M.code))
          list.push(Decoration.inline(pos + 1 + a, pos + 1 + b, { class: 'md-link' }));
    return false;
  });
  return DecorationSet.create(doc, list);
};
const linksPlugin = new Plugin({
  key: linksKey,
  state: {
    init: (_, s) => (s.doc ? linkDecorations(s.doc) : DecorationSet.empty),
    apply: (tr, set) => (tr.docChanged ? linkDecorations(tr.doc) : set),
  },
  props: { decorations: (s) => (app.kind === 'md' ? linksKey.getState(s) : null) },
});

// ---------- page view: a gap opens between blocks at each A4 sheet's end ----------
const pageKey = new PluginKey('pages');
const SHEET = 1123,
  MARGIN_Y = 96,
  GAP = 28,
  BODY = SHEET - MARGIN_Y * 2;
const breakWidget = (b) =>
  Decoration.widget(
    b.pos,
    () => {
      const d = el('div', 'pb'),
        gap = el('div', 'pb-gap'),
        no = el('div', 'pb-no', String(b.page));
      d.style.height = b.height + 'px';
      // a sheet's edge is the sheet's, even when the words here are indented
      gap.style.left = -(77 + b.indent) + 'px';
      no.style.left = -b.indent + 'px';
      d.contentEditable = 'false';
      d.append(no, gap);
      // a Word document's footer at this sheet's foot and header at the next one's head (margins.js fills them)
      if (WORD.includes(app.kind)) {
        const foot = el('div', 'mg mg-foot pb-foot'),
          head = el('div', 'mg mg-head pb-head');
        foot.dataset.page = String(b.page);
        head.dataset.page = String(b.page + 1);
        foot.style.left = head.style.left = -b.indent + 'px';
        d.append(foot, head);
      }
      return d;
    },
    { side: -1, key: `pb-${b.page}-${b.pos}-${b.height}-${b.indent}`, ignoreSelection: true }
  );
// the file's locked blocks; a structure drawn here (no lid) is not the file's and can go
const lockedIds = (doc) => {
  const ids = [];
  doc.forEach((n) => {
    if (n.type === N.doc_locked && n.attrs.lid != null) ids.push(n.attrs.lid);
  });
  return ids;
};
const keepLocked = new Plugin({
  filterTransaction(tr, state) {
    if (!tr.docChanged || app.switching || app.kind !== 'doc') return true;
    // a paragraph's tracked changes settled: it goes, as the paragraph it settles into
    if (tr.getMeta(SETTLING)) return true;
    const before = lockedIds(state.doc);
    if (!before.length) return true;
    const after = new Set(lockedIds(tr.doc));
    const fine = before.every((id) => after.has(id));
    if (!fine) sound();
    return fine;
  },
});
const pagePlugin = new Plugin({
  key: pageKey,
  state: {
    init: () => DecorationSet.empty,
    apply(tr, set) {
      const m = tr.getMeta(pageKey);
      if (m) return m.breaks.length ? DecorationSet.create(tr.doc, m.breaks.map(breakWidget)) : DecorationSet.empty;
      return tr.docChanged ? set.map(tr.mapping, tr.doc) : set;
    },
  },
  props: { decorations: (s) => pageKey.getState(s) },
});

// Sizes in points, as Word counts them and as a set piece of writing asks for them; on a Chinese screen each with the
// name Chinese typesetting gives it
const SIZES = [9, 10.5, 12, 14, 15, 16, 18, 22, 24, 26];
const SIZE_NAMES = {
  zh: ['小五', '五号', '小四', '四号', '小三', '三号', '小二', '二号', '小一', '一号'],
  'zh-Hant': ['小五', '五號', '小四', '四號', '小三', '三號', '小二', '二號', '小一', '一號'],
};
const COLORS = [
  { value: '', label: '墨黑（默认）', swatch: 'var(--text)' },
  { value: 'gray', label: '石墨灰', swatch: 'var(--c-gray)' },
  { value: 'red', label: '朱砂红', swatch: 'var(--c-red)' },
  { value: 'blue', label: '群青蓝', swatch: 'var(--c-blue)' },
  { value: 'green', label: '森林绿', swatch: 'var(--c-green)' },
];
const LHS = [1.2, 1.5, 1.7, 2, 2.5];
const ALIGN_ICONS = { left: ICON.left, center: ICON.center, right: ICON.right, justify: ICON.justify };
const ALIGNS = [
  { value: 'left', label: '左对齐', icon: ALIGN_ICONS.left },
  { value: 'center', label: '居中对齐', icon: ALIGN_ICONS.center },
  { value: 'right', label: '右对齐', icon: ALIGN_ICONS.right },
  { value: 'justify', label: '两端对齐', icon: ALIGN_ICONS.justify },
];
const BOLD = ICON.bold;
const ITALIC = ICON.italic;
const UNDER = ICON.underline;
const mark = (type) => () => toggleMark(type)(view.state, view.dispatch);
const curLh = () => view.state.selection.$from.parent.attrs.lh || DEFAULT_LH;
const curAlign = () => view.state.selection.$from.parent.attrs.align || 'left';
const curColor = () => markValue(view.state, M.color, 'c') || '';
// the size of words that name none: a heading's own, else the body's (a Word file's own body size)
const HEADING_PX = { h1: 40, h2: 26, h3: 20, h5: 15, h6: 15 };
const plainSize = () => HEADING_PX[blockKind(view.state)] || pxOfPt(getBodySize() / 2);
// the size at the caret, in points to the half point, as the bar and the menu show it
const curPt = () => Math.round(ptOfPx(markValue(view.state, M.size, 'px') || plainSize()) * 2) / 2;
// the colour menu, the highlighter's colours under the words' own
const HIGHLIGHTS = [
  { title: '突出显示' },
  { value: 'hl:yellow', label: '荧光黄', swatch: HIGHLIGHT_CSS.yellow },
  { value: 'hl:green', label: '荧光绿', swatch: HIGHLIGHT_CSS.green },
  { value: 'hl:cyan', label: '天青', swatch: HIGHLIGHT_CSS.cyan },
  { value: 'hl:magenta', label: '品红', swatch: HIGHLIGHT_CSS.magenta },
  { value: 'hl:', label: '无突出显示' },
];
const openColor = (b) =>
  openPop(b, WORD.includes(app.kind) ? [...COLORS, { sep: true }, ...HIGHLIGHTS] : COLORS, curColor(), (v) =>
    String(v).startsWith('hl:') ? setHighlight(v.slice(3))(view) : setValueMark(M.color, v ? { c: v } : null)(view)
  );

const segs = [
  ['p', '正文'],
  ['h1', 'H1'],
  ['h2', 'H2'],
  ['h3', 'H3'],
].map(([k, t]) => {
  const b = makeBtn('sg', t, { '正文': '正文段落', H1: '一级标题', H2: '二级标题', H3: '三级标题' }[t], null, () =>
    setBlock(k)(view)
  );
  b.dataset.k = k;
  seg.appendChild(b);
  return b;
});
const bBold = makeBtn('tb', BOLD, '加粗', '加粗 · {Mod+B}', mark(M.strong));
const bItalic = makeBtn('tb', ITALIC, '斜体', '斜体 · {Mod+I}', mark(M.em));
const bUnder = makeBtn('tb', UNDER, '下划线', '下划线 · {Mod+U}', mark(M.underline));
// a size not in the list (a file's 11 pt body) is listed too, in its place, so the menu shows where the caret is
const bSize = makeBtn('tb', '<span>12</span>', '字号大小', '字号', (b) => {
  const now = curPt(),
    names = SIZE_NAMES[lang] || [];
  const list = SIZES.includes(now) ? SIZES : [...SIZES, now].sort((x, y) => x - y);
  const plain = Math.round(ptOfPx(plainSize()) * 2) / 2;
  openPop(
    b,
    list.map((s) => ({ value: s, label: String(s), hint: names[SIZES.indexOf(s)] })),
    now,
    (v) => setValueMark(M.size, v === plain ? null : { px: pxOfPt(v) })(view)
  );
});
const bColor = makeBtn('tb', ICON.color, '文字色彩', '文字色彩', openColor);
// a Word document's fonts: the computer's own, as PDF lists them
const fonts = setupFonts({
  getView: () => view,
  font: M.font,
  bodyFont: getBodyFont,
  onList: (list) => fontsListed(view, list),
});
const bFont = fonts.button;
const bAlign = makeBtn('tb', ALIGN_ICONS.left, '对齐方式', '对齐方式', (b) =>
  openPop(b, ALIGNS, curAlign(), (v) => setBlockAttr('align', v === 'left' ? null : v)(view))
);
const bLh = makeBtn('tb', ICON.lineHeight + '<span>1.7</span>', '段落行距', '行距', (b) =>
  openPop(
    b,
    LHS.map((v) => ({ value: v, label: v.toFixed(1) })),
    curLh(),
    (v) => setBlockAttr('lh', v === DEFAULT_LH ? null : v)(view)
  )
);
const bUl = makeBtn('tb', ICON.list, '无序列表', '无序列表', () => toggleList(N.bullet_list)(view));
const bOl = makeBtn('tb', ICON.ordered, '有序列表', '有序列表', () => toggleList(N.ordered_list)(view));
const bImg = makeBtn('tb', ICON.image, '插入图片', '插入图片', () => insertImage(view));
const bTable = makeBtn('tb', ICON.table, '插入表格', '插入表格', () => insertTable(view));
// equations, Word's own: the card that edits one, and the tools that stand in the bar's place meanwhile
const equations = setupEquations({ getView: () => view, parent: appEl, scroller, say: (s) => shell.say(s) });
const bEq = makeBtn('tb', ICON.pi, '插入公式', '插入公式 · Alt+=', () => equations.insert());
// a Word document's header and footer, in page view: the same card
const margins = setupMargins({
  getView: () => view,
  parent: appEl,
  stage,
  isWord: () => WORD.includes(app.kind),
  paged: () => root.classList.contains('paged'),
  lastPage: () => pages,
  say: (s) => shell.say(s),
});
// links and footnotes, Word's own: the same card; new ones come from the right-click menu and Word's keys
const notes = setupNotes({
  getView: () => view,
  parent: appEl,
  host: editorHost,
  scroller,
  isWord: () => WORD.includes(app.kind),
  say: (s) => shell.say(s),
  more: () => {
    const some = !view.state.selection.empty;
    const looks = some
      ? [
          { value: 'strike', label: '删除线', run: () => toggleMark(M.strike)(view.state, view.dispatch) },
          // Word's Ctrl+= and Ctrl+Shift+= zoom the page here, as in every tool of the family
          { value: 'sup', label: '上标', run: () => toggleVert('superscript')(view) },
          { value: 'sub', label: '下标', run: () => toggleVert('subscript')(view) },
        ]
      : [];
    return [...looks, { value: 'toc', label: '插入目录', run: () => toc.insert() }, ...structures.items()];
  },
});
// a Word document's table of contents, with the pages page view finds
let breaks = [];
const pageOf = (pos) => (root.classList.contains('paged') ? 1 + breaks.filter((b) => b.pos <= pos).length : null);
setTocPages(pageOf);
const toc = setupToc({ getView: () => view, pageOf });
// a Word document's tracked changes, settled from the right-click menu
const changes = setupChanges({ getView: () => view, say: (s) => shell.say(s) });
// a Word document's chemical structures, drawn in DotAny Molecule: placed as a picture is
const structures = setupStructures({
  getView: () => view,
  isWord: () => WORD.includes(app.kind),
  say: (s) => shell.say(s),
  place: (state) => blockPlace(state, true),
});
const group = (items) => {
  const g = el('div', 'grp');
  g.append(...items);
  return g;
};
// a Word document's font and size, as Word puts them: before the looks
const fontGroup = group([bFont, bSize]),
  fontSep = el('i', 'sep'),
  // alignment and line spacing, which a Markdown file has no way to keep
  paraGroup = group([bAlign, bLh]),
  paraSep = el('i', 'sep');
bar.append(
  seg,
  el('i', 'sep'),
  fontGroup,
  fontSep,
  group([bBold, bItalic, bUnder, bColor]),
  paraSep,
  paraGroup,
  el('i', 'sep'),
  group([bUl, bOl]),
  el('i', 'sep'),
  group([bImg, bTable, bEq]),
  equations.tools
);
[bUnder, fontGroup, fontSep, paraSep, paraGroup, bColor, bEq].forEach((b) => b.classList.add('word-only'));
shell.translates(equations.tools);
shell.translates(equations.card);
shell.translates(notes.card);
shell.translates(margins.card);

// ---------- what the bar lights up ----------
let placed = '';
function syncBar() {
  const s = view.state,
    kind = blockKind(s);
  segs.forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.k === kind)));
  const on = segs.find((b) => b.dataset.k === kind);
  const at = on ? on.offsetLeft + ',' + on.offsetWidth : '';
  if (at !== placed) {
    placed = at;
    pill.style.opacity = on ? 1 : 0;
    if (on) {
      pill.style.transform = `translateX(${on.offsetLeft}px)`;
      pill.style.width = on.offsetWidth + 'px';
    }
  }
  bBold.setAttribute('aria-pressed', String(markActive(s, M.strong)));
  bItalic.setAttribute('aria-pressed', String(markActive(s, M.em)));
  bUnder.setAttribute('aria-pressed', String(markActive(s, M.underline)));
  bSize.lastChild.textContent = curPt();
  if (WORD.includes(app.kind)) fonts.sync();
  const c = curColor();
  bColor.querySelector('.bar').style.stroke = c ? `var(--c-${c})` : '';
  bAlign.innerHTML = ALIGN_ICONS[curAlign()];
  bLh.lastChild.textContent = (+curLh()).toFixed(1);
  bUl.setAttribute('aria-pressed', String(inList(s, N.bullet_list)));
  bOl.setAttribute('aria-pressed', String(inList(s, N.ordered_list)));
}
const countWords = (t) => {
  const cjk = (t.match(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/gu) || []).length;
  const latin = (
    t.replace(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/gu, ' ').match(/[\p{L}\p{N}]+/gu)
    || []
  ).length;
  return cjk + latin;
};
let pages = 1;
function syncCount() {
  const n = countWords(shownBetween(view.state.doc, 0, view.state.doc.content.size, ' ', ' '));
  const paged = root.classList.contains('paged');
  countEl.textContent = paged ? T('{n} 字 · 共 {pages} 页', { n, pages }) : T('{n} 字', { n });
}

// ---------- the drawn caret and selection, plus the small bars ----------
// A line break that starts its own line (an empty line made with Shift+Enter) is measured by Chromium at the far
// end of that line, and ProseMirror places a caret in front of it by that measurement. On such a line the caret's
// x is taken from where the line's words would start instead: the block's inner edge, or its middle when centred.
function emptyLineX(v, $pos) {
  const after = $pos.nodeAfter,
    before = $pos.nodeBefore;
  if (!after || after.type !== N.hard_break || (before && before.type !== N.hard_break)) return null;
  const block = $pos.depth ? v.nodeDOM($pos.before()) : null;
  if (!block || !block.getBoundingClientRect) return null;
  const cs = getComputedStyle(block),
    r = block.getBoundingClientRect(),
    // the first line alone is indented
    indent = before ? 0 : parseFloat(cs.textIndent) || 0,
    left = r.left + parseFloat(cs.borderLeftWidth) + parseFloat(cs.paddingLeft) + indent,
    right = r.right - parseFloat(cs.borderRightWidth) - parseFloat(cs.paddingRight);
  if (cs.textAlign === 'center') return (left + right) / 2;
  if (cs.textAlign === 'right' || cs.textAlign === 'end') return right;
  return left;
}
// A selection that is drawn and gets the floating bar: a run of text, or the whole document (Ctrl+A, which ProseMirror
// makes an AllSelection rather than a TextSelection). The system's own highlight is hidden, so one that is not drawn here
// is not seen at all.
const spans = (s) => !s.empty && (s instanceof TextSelection || s instanceof AllSelection);
class Motion {
  constructor(v) {
    this.view = v;
    this.dom = el('div', 'caret is-off');
    this.dom.setAttribute('aria-hidden', 'true');
    this.bub = el('div', 'bub');
    this.bub.setAttribute('role', 'toolbar');
    this.bub.setAttribute('aria-label', '浮动格式栏');
    this.bBold = makeBtn('tb', BOLD, '加粗', null, mark(M.strong));
    this.bItalic = makeBtn('tb', ITALIC, '斜体', null, mark(M.em));
    this.bUnder = makeBtn('tb', UNDER, '下划线', null, mark(M.underline));
    this.bColor = makeBtn('tb', ICON.color, '文字色彩', null, openColor);
    // a Word comment on the selected words, written in the comments panel
    this.bComment = makeBtn('tb', ICON.commentAdd, '添加批注', '添加批注', () => {
      this.hideBub();
      startComment();
    });
    this.bUnder.classList.add('word-only');
    this.bColor.classList.add('word-only');
    this.bComment.classList.add('word-only');
    this.bub.append(this.bBold, this.bItalic, this.bUnder, this.bColor, this.bComment);
    this.tbl = el('div', 'bub tblbar');
    this.tbl.setAttribute('role', 'toolbar');
    this.tbl.setAttribute('aria-label', '表格工具栏');
    const tc = (cmd) => () => cmd(view.state, view.dispatch);
    [
      ['插入行', addRowAfter],
      ['插入列', addColumnAfter],
      ['删除当前行', deleteRow],
      ['删除当前列', deleteColumn],
      ['合并单元格', mergeCells],
      ['拆分单元格', splitCell],
      ['删除表格', deleteTable],
    ].forEach(([t, c]) => {
      this.tbl.appendChild(makeBtn('tb', t, t, null, tc(c)));
    });
    // a Word table's borders and shading, in the side panel (table-format.js); Markdown keeps neither
    this.tblFormat = makeBtn('tb', '边框与底纹', '边框与底纹', null, (b) => app.tableFormat.toggle(b));
    this.tblFormat.classList.add('word-only');
    this.tblFormat.setAttribute('aria-pressed', 'false');
    this.tbl.insertBefore(this.tblFormat, this.tbl.lastChild);
    // merging and splitting only where they can be done (cells picked across, a merged cell), and only in a Word
    // document: a Markdown table has no merged cells
    this.tblMerge = [...this.tbl.children].slice(4, 6).map((b, i) => [b, i ? splitCell : mergeCells]);
    this.tblMerge.forEach(([b]) => b.classList.add('word-only'));
    stage.append(this.dom, this.bub, this.tbl);
    this.cur = null;
    this.until = 0;
    this.raf = 0;
    this.last = 0;
    this.movedAt = 0;
    this.drag = false;
    this.shown = false;
    this.timer = 0;
    this.tblOn = false;
    // until when the table bar is moved with the table every frame (while the page moves under it)
    this.tblFollow = 0;
    this.frame = this.frame.bind(this);
    this.down = (e) => {
      if (e.button === 0 && v.dom.contains(e.target)) {
        this.drag = true;
        this.hideBub();
      }
    };
    this.up = () => {
      if (this.drag) {
        this.drag = false;
        this.later(10);
      }
    };
    document.addEventListener('pointerdown', this.down);
    document.addEventListener('pointerup', this.up);
    this.kick(true);
  }
  update(v, prev) {
    const docChanged = !prev.doc.eq(v.state.doc),
      selChanged = !prev.selection.eq(v.state.selection);
    if (docChanged || selChanged) {
      this.kick(false);
      this.drawSelection();
      syncBar();
      if (docChanged) {
        syncCount();
        app.noteEdit();
        schedulePages();
      }
      this.placeTable();
      if (docChanged && selChanged && v.state.selection.empty) this.hideBub();
      this.later(this.shown ? 0 : 150);
    }
  }
  kick(snap, length = FOLLOW) {
    if (snap) this.cur = null;
    this.until = Math.max(this.until, performance.now() + length);
    if (!this.raf) {
      this.last = performance.now();
      this.raf = requestAnimationFrame(this.frame);
    }
  }
  target() {
    const v = this.view,
      s = v.state.selection;
    if (!s.empty || !(s instanceof TextSelection) || !v.hasFocus()) return null;
    // a letter that is still rising must not carry the caret with it
    root.classList.add('measuring');
    let c;
    try {
      c = v.coordsAtPos(s.head, 1);
    } catch {
      c = null;
    }
    root.classList.remove('measuring');
    if (!c) return null;
    const box = stage.getBoundingClientRect();
    const x = emptyLineX(v, s.$head) ?? c.left;
    return { x: x - box.left, y: c.top - box.top, h: c.bottom - c.top };
  }
  frame(now) {
    this.raf = 0;
    // the page is moving (the page view coming or going, the window resized): the table bar stays on its table
    // the whole way, and the selection's bar is placed again where the page came to rest
    if (this.tblFollow) {
      if (now < this.tblFollow) this.placeTable(true);
      else {
        this.tblFollow = 0;
        this.tbl.classList.remove('jump');
        this.placeTable();
        if (this.shown) this.placeBub();
      }
    }
    const dt = Math.min(64, now - this.last);
    this.last = now;
    const t = this.target();
    if (!t) {
      this.dom.classList.add('is-off');
      if (now < this.until) this.raf = requestAnimationFrame(this.frame);
      return;
    }
    let c = this.cur,
      moving = false;
    // far jumps land at once; the glide is for writing and stepping
    if (reduce || farJump(c, t, t.h) || this.dom.classList.contains('is-off')) c = { ...t };
    else ({ pos: c, moving } = glideStep(c, t, dt));
    if (!this.cur || moving || c.x !== this.cur.x || c.y !== this.cur.y) this.movedAt = now;
    this.cur = c;
    this.dom.classList.remove('is-off');
    this.dom.style.transform = `translate(${c.x}px, ${c.y}px)`;
    this.dom.style.height = c.h + 'px';
    // it blinks only once it has been still a while
    this.dom.classList.toggle('is-blink', now - this.movedAt > REST);
    if (moving || now < this.until) this.raf = requestAnimationFrame(this.frame);
    else if (!this.dom.classList.contains('is-blink'))
      setTimeout(() => this.kick(false), REST - (now - this.movedAt) + 20);
  }
  // the selection's rectangles, line by line; existing ones are reused so they stretch
  drawSelection() {
    const v = this.view,
      s = v.state.selection,
      rects = [];
    if (spans(s)) {
      const box = stage.getBoundingClientRect();
      v.state.doc.nodesBetween(s.from, s.to, (n, pos) => {
        if (!n.isText) return true;
        const from = Math.max(s.from, pos),
          to = Math.min(s.to, pos + n.nodeSize);
        if (to <= from) return false;
        const a = v.domAtPos(from),
          b = v.domAtPos(to),
          r = document.createRange();
        try {
          r.setStart(a.node, a.offset);
          r.setEnd(b.node, b.offset);
        } catch {
          return false;
        }
        root.classList.add('measuring');
        for (const q of r.getClientRects())
          if (q.width > 0.5) rects.push({ l: q.left - box.left, t: q.top - box.top, w: q.width, h: q.height });
        root.classList.remove('measuring');
        return false;
      });
    }
    const lines = [];
    for (const r of rects) {
      const line = lines.find((m) => r.t < m.t + m.h - 2 && r.t + r.h > m.t + 2);
      if (line) {
        const right = Math.max(line.l + line.w, r.l + r.w),
          bottom = Math.max(line.t + line.h, r.t + r.h);
        line.l = Math.min(line.l, r.l);
        line.t = Math.min(line.t, r.t);
        line.w = right - line.l;
        line.h = bottom - line.t;
      } else lines.push({ ...r });
    }
    while (sels.children.length > lines.length) sels.lastChild.remove();
    while (sels.children.length < lines.length) sels.appendChild(el('i'));
    lines.forEach((m, i) => {
      const d = sels.children[i].style;
      d.left = m.l + 'px';
      d.top = m.t + 'px';
      d.width = m.w + 'px';
      d.height = m.h + 'px';
    });
  }
  later(ms) {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.placeBub(), ms);
  }
  placeBub() {
    const v = this.view,
      s = v.state.selection;
    if (this.drag || !spans(s) || !v.hasFocus()) {
      if (!popOpenFor()) this.hideBub();
      return;
    }
    let a, b;
    try {
      a = v.coordsAtPos(s.from, 1);
      b = v.coordsAtPos(Math.min(s.to, s.$from.end()), -1);
    } catch {
      this.hideBub();
      return;
    }
    this.bBold.setAttribute('aria-pressed', String(markActive(v.state, M.strong)));
    this.bItalic.setAttribute('aria-pressed', String(markActive(v.state, M.em)));
    this.bUnder.setAttribute('aria-pressed', String(markActive(v.state, M.underline)));
    const c = curColor();
    this.bColor.querySelector('.bar').style.stroke = c ? `var(--c-${c})` : '';
    this.bComment.hidden = !canComment(v.state);
    const box = stage.getBoundingClientRect(),
      w = this.bub.offsetWidth,
      h = this.bub.offsetHeight;
    // over several lines it stands at the selection's start, where the eye already is
    const mid = Math.abs(a.top - b.top) < 4 ? (a.left + b.right) / 2 : a.left + w / 2;
    let x = Math.max(8, Math.min(stage.clientWidth - w - 8, mid - box.left - w / 2));
    let y = a.top - box.top - h - 10;
    const below = a.top - chrome.getBoundingClientRect().bottom < h + 16;
    this.bub.classList.toggle('below', below);
    if (below) y = b.bottom - box.top + 10;
    // it rises in where it first appears, then follows the selection
    if (!this.shown) this.bub.classList.add('jump');
    this.bub.style.setProperty('--x', x + 'px');
    this.bub.style.setProperty('--y', y + 'px');
    if (!this.shown) {
      void this.bub.offsetWidth;
      this.bub.classList.remove('jump');
      this.shown = true;
      requestAnimationFrame(() => this.bub.classList.add('on'));
    }
  }
  hideBub() {
    clearTimeout(this.timer);
    if (!this.shown) return false;
    this.shown = false;
    this.bub.classList.remove('on');
    return true;
  }
  // follow: put at once, without the bar's own glide, so it moves with the table frame by frame
  placeTable(follow = false) {
    const v = this.view,
      on = isInTable(v.state) && v.hasFocus();
    if (!on) {
      if (this.tblOn) {
        this.tblOn = false;
        this.tbl.classList.remove('on');
      }
      return;
    }
    for (const [b, cmd] of this.tblMerge) b.style.display = cmd(v.state) ? '' : 'none';
    const { $from } = v.state.selection;
    let d = $from.depth;
    while (d > 0 && $from.node(d).type !== N.table) d--;
    if (!d) return;
    const dom = v.nodeDOM($from.before(d));
    if (!dom) return;
    const box = stage.getBoundingClientRect(),
      r = dom.getBoundingClientRect();
    if (!this.tblOn || follow) this.tbl.classList.add('jump');
    this.tbl.style.setProperty('--x', r.right - box.left - this.tbl.offsetWidth + 'px');
    this.tbl.style.setProperty('--y', r.top - box.top - this.tbl.offsetHeight - 8 + 'px');
    if (!this.tblOn) {
      void this.tbl.offsetWidth;
      this.tbl.classList.remove('jump');
      this.tblOn = true;
      requestAnimationFrame(() => this.tbl.classList.add('on'));
    }
  }
  relayout(length) {
    this.tblFollow = performance.now() + length;
    this.kick(false, length);
    this.drawSelection();
    this.placeTable();
    this.later(0);
  }
  // the bars go with the view; the next view makes its own
  destroy() {
    cancelAnimationFrame(this.raf);
    this.dom.remove();
    this.bub.remove();
    this.tbl.remove();
  }
}
let motion,
  wordBars = null;
// each opened document makes its own bars; settings words them as they are made, in the language on screen
export const onBars = (f) => {
  wordBars = f;
};
const motionPlugin = new Plugin({
  view(v) {
    motion = new Motion(v);
    if (wordBars) wordBars(motion);
    return motion;
  },
  props: {
    handleDOMEvents: {
      focus() {
        if (motion) {
          motion.kick(false);
          motion.placeTable();
          motion.later(0);
        }
        return false;
      },
      blur() {
        if (motion) {
          motion.kick(false);
          setTimeout(() => motion.placeTable(), 0);
        }
        return false;
      },
    },
  },
});

// ---------- computing the sheets ----------
let pageTimer = 0;
function schedulePages() {
  if (!root.classList.contains('paged')) return;
  clearTimeout(pageTimer);
  pageTimer = setTimeout(computePages, 80);
}
function computePages() {
  const { state } = view,
    list = [];
  let pageStart = null,
    page = 1,
    lastBottom = 0;
  const base = view.dom.getBoundingClientRect();
  // positions as if no gap were open, so the answer does not depend on the gaps already there
  const open = [...view.dom.querySelectorAll('.pb')].map((w) => ({
    top: w.getBoundingClientRect().top,
    h: parseFloat(w.style.height) || 0,
  }));
  const natural = (y) => {
    let shift = 0;
    for (const w of open) if (w.top < y - 0.5) shift += w.h;
    return y - base.top - shift;
  };
  const gapAt = (pos, atTop, left) => {
    const rest = BODY - (atTop - pageStart);
    list.push({
      pos,
      page,
      indent: Math.round(left - base.left),
      height: Math.round(rest + MARGIN_Y + GAP + MARGIN_Y),
    });
    page++;
    pageStart = atTop;
  };
  // the lines of a block of words, as they lie on screen
  const linesOf = (dom) => {
    const r = document.createRange();
    r.selectNodeContents(dom);
    const lines = [];
    for (const q of r.getClientRects()) {
      if (q.width <= 0) continue;
      const line = lines.find((l) => q.top < l.bottom - 2 && q.bottom > l.top + 2);
      if (line) {
        line.top = Math.min(line.top, q.top);
        line.bottom = Math.max(line.bottom, q.bottom);
        line.left = Math.min(line.left, q.left);
      } else lines.push({ top: q.top, bottom: q.bottom, left: q.left });
    }
    return lines.sort((x, y) => x.top - y.top);
  };
  // a heading stays with what follows it, as Word keeps its headings: when the sheet would end right after one, the
  // sheet ends before it instead (unless it is already the first thing on its sheet)
  let heading = null;
  const breakAt = (pos, atTop, left) => {
    if (heading && heading.top > pageStart + 0.5) gapAt(heading.pos, heading.top, heading.left);
    else gapAt(pos, atTop, left);
  };
  const place = (node, pos, dom, atomic) => {
    const r = dom.getBoundingClientRect();
    const top = natural(r.top),
      bottom = natural(r.bottom);
    if (pageStart == null) pageStart = top;
    if (bottom - pageStart > BODY) {
      if (atomic) {
        if (top > pageStart) breakAt(pos, top, r.left);
      } else {
        // words fill the sheet to its last line that fits, and go on at the top of the next
        for (const line of linesOf(dom)) {
          const lineTop = natural(line.top),
            lineBottom = natural(line.bottom);
          if (lineBottom - pageStart <= BODY) continue;
          if (lineTop <= pageStart) continue;
          const found = view.posAtCoords({ left: line.left + 1, top: line.top + 1 });
          const at = found ? Math.max(pos + 1, Math.min(pos + node.content.size + 1, found.pos)) : pos + 1;
          // the block's first line not fitting: the heading before it goes too
          if (at <= pos + 1) breakAt(at, lineTop, r.left);
          else gapAt(at, lineTop, r.left);
        }
      }
    }
    heading = node.type === N.heading ? { pos, top, left: r.left } : null;
    lastBottom = bottom + (parseFloat(getComputedStyle(dom).marginBottom) || 0);
  };
  state.doc.descendants((node, pos, parent) => {
    if (node.isTextblock) {
      const dom = view.nodeDOM(pos);
      if (dom && dom.getBoundingClientRect) place(node, pos, dom, false);
      return false;
    }
    // a table and a picture stay whole on their sheet
    if (node.type === N.table || node.isAtom) {
      const dom = view.nodeDOM(pos);
      if (dom && dom.getBoundingClientRect) place(node, pos, dom, true);
      return false;
    }
    return true;
  });
  pages = page;
  stage.style.setProperty('--foot', Math.max(MARGIN_Y, BODY - (lastBottom - (pageStart || 0)) + MARGIN_Y) + 'px');
  lastNo.textContent = String(page);
  breaks = list;
  view.dispatch(view.state.tr.setMeta(pageKey, { breaks: list }).setMeta('addToHistory', false));
  syncCount();
  if (motion) motion.relayout(FOLLOW);
}
let leaving = 0;
function setPaged(on) {
  clearTimeout(leaving);
  pageBtn.setAttribute('aria-pressed', String(on));
  if (on) {
    root.classList.remove('leaving');
    root.classList.add('paged');
    computePages();
    if (motion) motion.relayout(560);
  } else {
    root.classList.add('leaving');
    if (motion) motion.relayout(560);
    leaving = setTimeout(
      () => {
        root.classList.remove('leaving', 'paged');
        breaks = [];
        view.dispatch(view.state.tr.setMeta(pageKey, { breaks: [] }).setMeta('addToHistory', false));
        syncCount();
        if (motion) motion.relayout(560);
      },
      reduce ? 0 : 200
    );
  }
  syncCount();
}
pageBtn.addEventListener('mousedown', (e) => e.preventDefault());
pageBtn.addEventListener('click', () => {
  sound();
  setPaged(pageBtn.getAttribute('aria-pressed') !== 'true');
  view.focus();
});

// ---------- the editor ----------
// A Word table's columns keep the proportions of its grid across the page; a table whose columns no longer match its
// grid (one was put in or taken out) shares the page equally, as Word is then told to.
class TableView {
  constructor(node) {
    this.node = node;
    this.dom = document.createElement('table');
    this.cols = this.dom.appendChild(document.createElement('colgroup'));
    this.contentDOM = this.dom.appendChild(document.createElement('tbody'));
    this.paint();
    this.layout();
  }
  // this view draws the table itself, so the borders in the node's attrs (schema.js bordersDom) are put on it here
  paint() {
    const b = bordersDom(this.node.attrs.bd, this.node.attrs.hh) || {};
    for (const name of ['data-bd', 'data-hh', 'style'])
      if (b[name] == null) this.dom.removeAttribute(name);
      else if (this.dom.getAttribute(name) !== b[name]) this.dom.setAttribute(name, b[name]);
  }
  layout() {
    const shares = columnShares(this.node.attrs.grid, TableMap.get(this.node).width) || [];
    const key = shares.join();
    if (key === this.key) return;
    this.key = key;
    this.cols.replaceChildren(
      ...shares.map((s) => {
        const col = document.createElement('col');
        col.style.width = s * 100 + '%';
        return col;
      })
    );
  }
  update(node) {
    if (node.type !== this.node.type) return false;
    this.node = node;
    this.paint();
    this.layout();
    return true;
  }
  ignoreMutation(m) {
    return m.target === this.dom ? m.type === 'attributes' : this.cols.contains(m.target);
  }
}

// ---------- Markdown's alerts, code blocks and tasks ----------
// words the editor draws itself carry their Chinese in data-label (text) or data-tip-key (hover tip), so a change of
// language can redraw them (relabelBlocks)
const label = (cls, key) => {
  const s = el('span', cls, T(key));
  s.dataset.label = key;
  return s;
};
// an alert's title: an icon in the quote's indent and its name, drawn here, not part of the words
class QuoteView {
  constructor(node) {
    this.node = node;
    this.dom = document.createElement('blockquote');
    if (!node.attrs.alert) {
      this.contentDOM = this.dom;
      return;
    }
    this.dom.className = 'alert';
    this.dom.dataset.alert = node.attrs.alert;
    const title = el('div', 'alert-t');
    title.contentEditable = 'false';
    title.innerHTML = ICON[node.attrs.alert];
    title.append(label('', ALERT_TITLE[node.attrs.alert]));
    this.contentDOM = el('div', 'alert-b');
    this.dom.append(title, this.contentDOM);
  }
  update(node) {
    if (node.type !== this.node.type || node.attrs.alert !== this.node.attrs.alert) return false;
    this.node = node;
    return true;
  }
  ignoreMutation(m) {
    return !this.contentDOM.contains(m.target) || m.target === this.dom;
  }
}
// The language a code block names (the first word after its fence), top right; on hover it gives way to a button that
// copies the code. The copy word is the system's own: 复制 on Windows, 拷贝 on a Mac.
const COPY = () => os({ windows: '复制', mac: '拷贝' }),
  COPIED = () => os({ windows: '已复制', mac: '已拷贝' });
class CodeView {
  constructor(node) {
    this.node = node;
    this.dom = document.createElement('pre');
    this.lang = el('span', 'lang');
    this.lang.contentEditable = 'false';
    this.copy = el('button', 'f-b cp');
    this.copy.type = 'button';
    this.copy.contentEditable = 'false';
    this.copy.innerHTML = ICON.copy;
    this.copy.dataset.tipKey = COPY();
    this.copy.dataset.tip = T(COPY());
    this.copy.addEventListener('mousedown', (e) => e.preventDefault());
    this.copy.addEventListener('click', () => this.copyCode());
    this.contentDOM = document.createElement('code');
    this.dom.append(this.lang, this.copy, this.contentDOM);
    this.setLang();
  }
  setLang() {
    const name = this.node.attrs.info.split(/\s/)[0];
    this.lang.textContent = name;
    this.dom.classList.toggle('has-lang', !!name);
  }
  async copyCode() {
    sound();
    try {
      await navigator.clipboard.writeText(this.node.textContent);
    } catch {}
    this.copy.innerHTML = ICON.check;
    this.copy.dataset.tipKey = COPIED();
    this.copy.dataset.tip = T(COPIED());
    clearTimeout(this.back);
    this.back = setTimeout(() => {
      this.copy.innerHTML = ICON.copy;
      this.copy.dataset.tipKey = COPY();
      this.copy.dataset.tip = T(COPY());
    }, 2000);
  }
  update(node) {
    if (node.type !== this.node.type) return false;
    const info = node.attrs.info !== this.node.attrs.info;
    this.node = node;
    if (info) this.setLang();
    return true;
  }
  stopEvent(e) {
    return this.copy.contains(e.target);
  }
  ignoreMutation(m) {
    return !this.contentDOM.contains(m.target);
  }
  destroy() {
    clearTimeout(this.back);
  }
}
/** Redraws the words the editor draws itself, in the language now on screen. */
export function relabelBlocks() {
  view.dom.querySelectorAll('[data-label]').forEach((e) => (e.textContent = T(e.dataset.label)));
  view.dom.querySelectorAll('[data-tip-key]').forEach((e) => (e.dataset.tip = T(e.dataset.tipKey)));
  notes.relabel();
}
// A task's box is drawn before its item (styles.css); a click there ticks it or clears it, as long as the file can be
// edited. The click lands on the item itself, left of its words.
const tasksPlugin = new Plugin({
  props: {
    handleDOMEvents: {
      mousedown(v, e) {
        const li = e.target.closest && e.target.closest('li.task');
        if (!li || e.target !== li || e.button !== 0 || !v.editable) return false;
        if (e.clientX >= li.getBoundingClientRect().left) return false;
        const pos = v.posAtDOM(li, 0) - 1,
          node = v.state.doc.nodeAt(pos);
        if (!node || node.type !== N.list_item || node.attrs.task == null) return false;
        e.preventDefault();
        sound();
        v.dispatch(v.state.tr.setNodeMarkup(pos, null, { ...node.attrs, task: node.attrs.task === ' ' ? 'x' : ' ' }));
        return true;
      },
    },
  },
});
// Enter in a Word document carries the words' looks on into the new line, as Word does (its paragraph mark keeps
// them): a size, font or colour set at the end of a line is still set on the next. A link, a comment or a tracked
// change doesn't carry on, nor does a heading's size to the body text after it
const LOOKS = new Set([M.strong, M.em, M.underline, M.strike, M.vert, M.hl, M.shd, M.font, M.size, M.color]);
const keepLooks = (cmd) => (state, dispatch, view) => {
  if (!WORD.includes(app.kind)) return cmd(state, dispatch, view);
  const { $from, $to } = state.selection;
  const leaving = $from.parent.type === N.heading && $to.parentOffset === $to.parent.content.size;
  const looks = (state.storedMarks || ($to.parentOffset ? $from.marks() : [])).filter(
    (m) => LOOKS.has(m.type) && !(leaving && m.type === M.size)
  );
  if (!looks.length || !dispatch) return cmd(state, dispatch, view);
  return cmd(state, (tr) => dispatch(tr.ensureMarks(looks)), view);
};
// Enter in a task makes the next one, its box empty; elsewhere in a list it makes a plain item
const listEnter = (state, dispatch) => {
  const { $from } = state.selection;
  for (let d = $from.depth; d > 0; d--)
    if ($from.node(d).type === N.list_item)
      return splitListItem(N.list_item, $from.node(d).attrs.task == null ? null : { task: ' ' })(state, dispatch);
  return false;
};
// In a code block Enter is a new line of code; on a last line left empty it leaves the block, as a second Enter does
// after a list's last item. Backspace at the start of an empty one turns it back into a paragraph.
const inCode = (state) => state.selection.empty && state.selection.$from.parent.type.spec.code;
const codeEnter = (state, dispatch) => {
  if (!inCode(state)) return false;
  const { $from } = state.selection,
    block = $from.parent;
  if ($from.parentOffset !== block.content.size || !block.textContent.endsWith('\n')) return false;
  if (dispatch) {
    const after = $from.after();
    const tr = state.tr.delete($from.pos - 1, $from.pos);
    const at = tr.mapping.map(after);
    tr.insert(at, N.paragraph.create());
    dispatch(tr.setSelection(TextSelection.create(tr.doc, at + 1)).scrollIntoView());
  }
  return true;
};
const codeBackspace = (state, dispatch) => {
  if (!inCode(state)) return false;
  const { $from } = state.selection;
  if ($from.parentOffset > 0) return false;
  if ($from.parent.content.size) return true;
  if (dispatch) dispatch(state.tr.setBlockType($from.before(), $from.after(), N.paragraph).scrollIntoView());
  return true;
};
const codeNewLine = (state, dispatch) => {
  if (!inCode(state)) return false;
  if (dispatch) dispatch(state.tr.insertText('\n').scrollIntoView());
  return true;
};
// ---------- equations ----------
// right-click on an equation, the file's locked ones too: copy it as an equation Word can edit
editorHost.addEventListener('contextmenu', (e) => {
  // Shift and right-click: the system's own menu, with its spelling suggestions
  if (e.shiftKey) return;
  if (changes.menu(e)) return;
  if (structures.menu(e)) return;
  let math = e.target.closest && e.target.closest('.doc-locked math, .eq math');
  // an equation's number copies the equation it numbers
  const num = math && math.closest('.eq-num');
  if (num) math = num.parentElement.querySelector('math');
  if (!math) {
    notes.menu(e);
    return;
  }
  e.preventDefault();
  // Text's menu, under the pointer as it would be under a button
  const at = {
    getBoundingClientRect: () => ({ left: e.clientX, width: 0, top: e.clientY, bottom: e.clientY }),
    contains: () => false,
  };
  openPop(at, [{ value: 'word', label: COPY_EQ() }], null, async () => {
    try {
      await navigator.clipboard.writeText(mathForWord(math));
      shell.say(T(COPIED_EQ()));
    } catch {}
  });
});
// a double-click on a chemical structure edits it in DotAny Molecule, as the right-click menu does
editorHost.addEventListener('dblclick', (e) => structures.open(e));

view = new EditorView(editorHost, {
  nodeViews: {
    table: (node) => new TableView(node),
    blockquote: (node) => new QuoteView(node),
    code_block: (node) => new CodeView(node),
    math: (node) => new MathView(node),
    toc: (node) => toc.nodeView(node),
  },
  // what a paste can bring in is limited to what the open file can keep
  handlePaste: (v, e) => pasteAsText(v, e),
  transformPasted: keepWhatTheFormatCan,
  // the system's own spellcheck underlines misspelt words; its suggestions are in the system's right-click menu
  attributes: { 'aria-label': T('正文编辑区'), spellcheck: 'true' },
  // the glass covers the top of the scroller, so the caret must stop short of it
  scrollMargin: { top: 141, bottom: 80, left: 0, right: 0 },
  scrollThreshold: { top: 141, bottom: 80, left: 0, right: 0 },
  state: EditorState.create({
    schema,
    plugins: [
      history(),
      keymap({
        'Mod-b': only(RICH, toggleMark(M.strong)),
        'Mod-i': only(RICH, toggleMark(M.em)),
        'Mod-u': only(WORD, toggleMark(M.underline)),
        'Mod-z': undo,
        'Mod-y': redo,
        'Mod-Shift-z': redo,
        'Mod-s': () => app.saveByHand(),
        'Mod-f': () => app.docFind.open(false),
        'Mod-h': () => app.docFind.open(true),
        'Mod-Shift-s': () => {
          app.openSaveAs();
          return true;
        },
        'Alt-=': only(WORD, () => equations.insert()),
        'Mod-Alt-0': only(RICH, (s, d, v) => setBlock('p')(v)),
        'Mod-Alt-1': only(RICH, (s, d, v) => setBlock('h1')(v)),
        'Mod-Alt-2': only(RICH, (s, d, v) => setBlock('h2')(v)),
        'Mod-Alt-3': only(RICH, (s, d, v) => setBlock('h3')(v)),
        Enter: chainCommands(codeEnter, keepLooks(listEnter), keepLooks(baseKeymap.Enter)),
        Backspace: codeBackspace,
        // a new line in the same paragraph: Word anywhere; Markdown only in a paragraph's lines, not a heading or a cell.
        // In a code block it is a new line of code, as Enter is.
        'Shift-Enter': only(RICH, (s, dispatch) => {
          if (codeNewLine(s, dispatch)) return true;
          if (app.kind === 'md' && !breaksHere(s)) return true;
          dispatch(s.tr.replaceSelectionWith(N.hard_break.create()).scrollIntoView());
          return true;
        }),
        Tab: chainCommands(goToNextCell(1), sinkListItem(N.list_item), () => true),
        'Shift-Tab': chainCommands(goToNextCell(-1), liftListItem(N.list_item), () => true),
        Escape: () => {
          if (app.docFind && app.docFind.close()) return true;
          if (app.closeSettings()) return true;
          if (popOpenFor()) {
            closePop();
            return true;
          }
          return !!(motion && motion.hideBub());
        },
      }),
      keymap(baseKeymap),
      keepLocked,
      // Word's Track Changes, while the open Word document has it on
      trackChanges({
        on: () => app.kind === 'doc' && !!app.tracking,
        signer: changeSigner,
        skip: () => !!app.switching,
      }),
      tableEditing(),
      tasksPlugin,
      pagePlugin,
      docFindPlugin,
      linksPlugin,
      commentsPlugin,
      outlinePlugin,
      tableFormatPlugin,
      freshPlugin,
      motionPlugin,
      ...equations.plugins,
      ...notes.plugins,
      ...margins.plugins,
      ...toc.plugins,
      heavierPlugin,
    ],
  }),
});

export { motion, syncBar, syncCount, setPaged, computePages, schedulePages };
export const resetBar = () => {
  placed = '';
  syncBar();
};
const STRIP_FOR_MD = ['underline', 'strike', 'vert', 'hl', 'shd', 'size', 'color', 'rx', 'link', 'font'];
// a line break stays one in a paragraph's words (and in words pasted into one); in a heading or a cell it is a space
function cleanForMarkdown(fragment, lines = true) {
  const out = [];
  fragment.forEach((n) => {
    if (n.type === N.hard_break) {
      out.push(lines ? n : schema.text(' '));
      return;
    }
    if (n.isText) {
      out.push(n.mark(n.marks.filter((m) => !STRIP_FOR_MD.includes(m.type.name))));
      return;
    }
    // nor footnotes, nor a table of contents
    if (n.type === N.footnote || n.type === N.toc) return;
    // Markdown has no equations here: one pasted in comes as its line
    if (n.type === N.math) {
      if (n.attrs.src)
        out.push(
          schema.text(
            n.attrs.src,
            n.marks.filter((m) => !STRIP_FOR_MD.includes(m.type.name))
          )
        );
      return;
    }
    // nor Word's fields: one comes as the result it shows
    if (n.type === N.field) {
      if (n.attrs.text)
        out.push(
          schema.text(
            n.attrs.text,
            n.marks.filter((m) => !STRIP_FOR_MD.includes(m.type.name))
          )
        );
      return;
    }
    const attrs = 'align' in n.attrs ? { ...n.attrs, align: null, lh: null } : n.attrs;
    const inner = n.type === N.paragraph || (!n.isTextblock && !n.type.spec.tableRole);
    out.push(n.type.create(attrs, cleanForMarkdown(n.content, inner && lines), n.marks));
  });
  return Fragment.fromArray(out);
}
// Word keeps three heading levels here, and no inline code
const STRIP_FOR_WORD = [M.rx, M.code];
function withoutIds(fragment) {
  const out = [];
  fragment.forEach((n) => {
    // a table of contents pasted is a new one
    if (n.type === N.toc) {
      out.push(n.type.create({ ...n.attrs, tid: null, seen: null }));
      return;
    }
    if (n.isText || (n.isLeaf && n.type !== N.image)) {
      if (n.type !== N.doc_locked) out.push(n.mark(n.marks.filter((m) => !STRIP_FOR_WORD.includes(m.type))));
      return;
    }
    if (n.type === N.image) {
      out.push(n.type.create({ ...n.attrs, iid: null }, null, n.marks));
      return;
    }
    // a quote pastes as its paragraphs, a code block as one paragraph per line, a task as a plain item
    if (n.type === N.blockquote) {
      withoutIds(n.content).forEach((p) => out.push(p));
      return;
    }
    if (n.type === N.code_block) {
      for (const line of n.textContent.split('\n')) out.push(N.paragraph.create(null, line ? schema.text(line) : null));
      return;
    }
    const attrs = { ...n.attrs };
    if (n.type === N.list_item) attrs.task = null;
    for (const k of ['pid', 'tid']) if (k in attrs) attrs[k] = null;
    if (n.type === N.heading) attrs.level = Math.min(attrs.level, 3);
    out.push(n.type.create(attrs, withoutIds(n.content), n.marks));
  });
  return Fragment.fromArray(out);
}
// how deep a fragment's first (side 0) or last (side 1) edge goes
function edgeDepth(fragment, side) {
  let d = 0;
  for (let f = fragment; f.childCount; d++) {
    const n = side ? f.lastChild : f.firstChild;
    if (n.isLeaf) break;
    f = n.content;
  }
  return d;
}
function keepWhatTheFormatCan(slice) {
  notePastedPictures(slice.content);
  // nothing pasted brings a place in the file with it
  if (app.kind === 'doc') {
    // a quote or code block taken apart leaves the pasted edge one level shallower
    const content = withoutIds(slice.content);
    return new Slice(
      content,
      Math.min(slice.openStart, edgeDepth(content, 0)),
      Math.min(slice.openEnd, edgeDepth(content, 1))
    );
  }
  return app.kind === 'md' ? new Slice(cleanForMarkdown(slice.content), slice.openStart, slice.openEnd) : slice;
}
// plain text takes only words, one paragraph per line
function pasteAsText(v, e) {
  if (app.kind !== 'txt' || !e.clipboardData) return pastePictures(v, e);
  const text = e.clipboardData.getData('text/plain').replace(/\r\n?/g, '\n');
  const lines = text.split('\n').map((l) => N.paragraph.create(null, l ? schema.text(l) : null));
  v.dispatch(v.state.tr.replaceSelection(new Slice(Fragment.fromArray(lines), 1, 1)).scrollIntoView());
  return true;
}
/** The lowest id a new footnote can take in the Word document shown, as the file says. */
export const setNextNote = (n) => notes.reset(n);
// a new file or a reloaded one starts with a clean undo history; the editor's plugins stay
export function showDoc(doc) {
  equations.reset();
  structures.reset();
  notes.reset(1);
  margins.reset();
  app.switching = true;
  const next = EditorState.create({ doc, plugins: view.state.plugins });
  view.updateState(next.apply(next.tr.setSelection(TextSelection.atStart(doc))));
  app.switching = false;
  scroller.scrollTop = 0;
  placed = '';
  syncBar();
  syncCount();
  if (motion) motion.relayout(FOLLOW);
}
