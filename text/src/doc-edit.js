// Changing a document's words step by step on an editor transaction: finding words across a paragraph's formatting
// (the find bar), replacing every match (its Replace All), putting a comment's mark on words (the comment panel), and
// Markdown added at the end as the converter reads it, and which pasted pictures still have to be read in. The window and the `dotany` command's edit job (edit-job.js)
// both use these. Pure, so it can be tested under Node.
import { schema } from './schema.js';
import { parseMarkdown, parseText } from './markdown.js';

const N = schema.nodes,
  M = schema.marks;

// what stands for an inline node that isn't words, when a search treats it as a character (see `leaves`)
const OBJECT = '￼';

/**
 * Every match of `query`, as document positions; a match may span several bold or coloured runs within one paragraph,
 * never two paragraphs. `matchCase`: letters must match in case. `leaves`: a line break counts as '\n' and an
 * equation, footnote or field as U+FFFC, so a match can't step over them unseen (without it they are skipped, as the
 * find bar skips them). `tables`: false leaves the words in tables out.
 */
export function findAll(doc, query, { matchCase = false, leaves = false, tables = true } = {}) {
  const out = [];
  if (!query) return out;
  const needle = matchCase ? query : query.toLowerCase();
  doc.descendants((node, pos) => {
    if (!tables && node.type === N.table) return false;
    if (!node.isTextblock) return true;
    let text = '';
    const map = [];
    node.forEach((child, offset) => {
      if (child.isText) {
        for (let i = 0; i < child.text.length; i++) map.push(pos + 1 + offset + i);
        text += child.text;
      } else if (leaves) {
        map.push(pos + 1 + offset);
        text += child.type === N.hard_break ? '\n' : OBJECT;
      }
    });
    const hay = matchCase ? text : text.toLowerCase();
    for (let at = hay.indexOf(needle); at >= 0; at = hay.indexOf(needle, at + needle.length)) {
      out.push({ from: map[at], to: map[at + needle.length - 1] + 1 });
    }
    return false;
  });
  return out;
}

/**
 * Replace All: every match of `find` (exact, letters in their case) becomes `by`, in the formatting of the words the
 * match starts in, as typing over a selection keeps it. A match that was all of its paragraph's words, replaced by
 * nothing, takes the paragraph with it (a list item or list it was all of goes too; a table cell keeps one).
 * Answers how many were replaced.
 */
export function replaceAll(tr, find, by) {
  const matches = findAll(tr.doc, find, { matchCase: true, leaves: true });
  // last first, so the places of the earlier ones stay put: each change is inside its own paragraph, after its start
  for (let i = matches.length - 1; i >= 0; i--) {
    const { from, to } = matches[i],
      block = tr.doc.resolve(from).before();
    tr.insertText(by, from, to);
    // emptied: the last of its words were replaced by nothing (an earlier match in it would have left words)
    if (!by && tr.doc.nodeAt(block).content.size === 0) dropBlock(tr, block);
  }
  return matches.length;
}

// what is left with nothing in it when the paragraph it held goes
const WRAPPERS = new Set([N.list_item, N.bullet_list, N.ordered_list, N.blockquote]);
/** The block at `pos` taken out, with the list items, lists and quotes it was all of; kept where its place needs it. */
function dropBlock(tr, pos) {
  const $p = tr.doc.resolve(pos);
  let d = $p.depth,
    from = pos,
    to = pos + tr.doc.nodeAt(pos).nodeSize;
  while (d > 0 && $p.node(d).childCount === 1 && WRAPPERS.has($p.node(d).type)) {
    from = $p.before(d);
    to = $p.after(d);
    d--;
  }
  // a table cell, a list item's first paragraph before a list inside it, a document's only block: they stay, empty
  const i = $p.index(d);
  if ($p.node(d).canReplace(i, i + 1)) tr.delete(from, to);
}

/**
 * The same in the header's and footer's words, where they can be edited (one the window says it can't edit is left as
 * it is). Answers how many were replaced.
 */
export function replaceInMargins(tr, find, by) {
  if (!find) return 0;
  let n = 0;
  for (const key of ['head', 'foot']) {
    const m = tr.doc.attrs[key];
    if (!m || m.fixed || !m.text) continue;
    const parts = m.text.split(find);
    if (parts.length < 2) continue;
    n += parts.length - 1;
    tr.setDocAttribute(key, { ...m, text: parts.join(by) });
  }
  return n;
}

/**
 * Where a comment on `on` goes: its first match with words in it outside a table, as { from, to }. 'table' when it is
 * only found in tables, where a comment can't be put; null when it isn't found.
 */
export function commentPlace(doc, on) {
  const opts = { matchCase: true, leaves: true };
  const hasWords = (m) => {
    let words = false;
    doc.nodesBetween(m.from, m.to, (n) => {
      if (n.isText) words = true;
      return !words;
    });
    return words;
  };
  const outside = findAll(doc, on, { ...opts, tables: false }).find(hasWords);
  if (outside) return outside;
  return findAll(doc, on, opts).some(hasWords) ? 'table' : null;
}

/** A comment's mark on every inline node between `from` and `to`, outside tables, as the comment panel puts it. */
export function markWords(tr, from, to, mark) {
  tr.doc.nodesBetween(from, to, (n, pos) => {
    if (n.type === N.table) return false;
    if (n.isInline) tr.addMark(Math.max(pos, from), Math.min(pos + n.nodeSize, to), mark);
    return !n.isInline;
  });
}

/**
 * Markdown as blocks for a Word document, read the way the converter reads a Markdown file into Word: as Text's article
 * view when it is one, else one paragraph per line. Nothing but blank lines gives none.
 */
export function markdownNodes(md) {
  const src = String(md).replace(/\r\n?/g, '\n');
  const parsed = parseMarkdown(src);
  const doc = parsed ? parsed.doc : parseText(src);
  const nodes = [];
  doc.forEach((n) => nodes.push(n));
  return nodes.every((n) => n.type === N.paragraph && n.content.size === 0) ? [] : nodes;
}

/** Blocks added at the end of the document; a document that is one empty paragraph takes them in its place. */
export function appendNodes(tr, nodes) {
  if (!nodes.length) return 0;
  const doc = tr.doc,
    only = doc.childCount === 1 ? doc.firstChild : null;
  if (only && only.type === N.paragraph && only.content.size === 0) tr.replaceWith(0, doc.content.size, nodes);
  else tr.insert(doc.content.size, nodes);
  return nodes.length;
}

// ---------- a paragraph made a heading, or a heading body text ----------
const sizeOf = (marks) => {
  const m = M.size.isInSet(marks);
  return m ? m.attrs.px : null;
};
/** The size every word of a block is set in, in px; null when they name none or differ. */
function oneSize(block) {
  let size = null,
    first = true,
    same = true;
  block.forEach((n) => {
    if (!n.isText) return;
    const px = sizeOf(n.marks);
    if (first) size = px;
    else if (px !== size) same = false;
    first = false;
  });
  return same ? size : null;
}
/** The size this level's headings are set in: the nearest one with words before `pos`, else the first after it. */
function headingSize(doc, level, pos) {
  let near = null;
  doc.descendants((n, at) => {
    if (near && at >= pos) return false;
    if (n.type === N.heading && n.attrs.level === level && at !== pos && n.textContent) near = n;
    return !n.isTextblock;
  });
  return near ? oneSize(near) : null;
}
/**
 * The block at `pos` made a `type` with `attrs`. Its words take the new kind's size, as Word applies a style: a size set
 * on most of them goes, one set on a few of them stays. A heading takes the size the document's other headings of its
 * level were given, so that a level looks the same all through. An empty block has the size ready for what is typed.
 */
export function restyle(tr, pos, type, attrs) {
  const was = tr.doc.nodeAt(pos);
  if (was.type === type && was.attrs.level === attrs.level) return;
  const from = pos + 1,
    to = from + was.content.size;
  let sized = 0,
    all = 0;
  was.forEach((n) => {
    if (!n.isText) return;
    all += n.text.length;
    if (sizeOf(n.marks) != null) sized += n.text.length;
  });
  const px = type === N.heading ? headingSize(tr.doc, attrs.level, pos) : null;
  tr.setNodeMarkup(pos, type, attrs);
  if (sized * 2 > all) tr.removeMark(from, to, M.size);
  if (px == null) return;
  const plain = [];
  tr.doc.nodesBetween(from, to, (n, at) => {
    if (n.isInline && sizeOf(n.marks) == null) plain.push([at, at + n.nodeSize]);
  });
  for (const [a, b] of plain) tr.addMark(a, b, M.size.create({ px }));
}
/**
 * The looks chosen for what is typed next (a font picked on an empty line), kept through a change of the paragraph they
 * wait in: a step drops them. A paragraph that became a heading, or body text again, has its new kind's size instead.
 */
export function keepStored(state, tr) {
  const { $from, empty } = state.selection,
    now = tr.selection.$from.parent;
  if (!empty) return tr;
  const kind = (n) => n.type.name + (n.attrs.level || '');
  const changed = kind(now) !== kind($from.parent);
  let marks = state.storedMarks;
  if (changed) {
    if (marks) marks = M.size.removeFromSet(marks);
    const px =
      now.type === N.heading && !now.content.size
        ? headingSize(tr.doc, now.attrs.level, tr.selection.$from.before())
        : null;
    if (px != null) marks = M.size.create({ px }).addToSet(marks || []);
  }
  return marks ? tr.setStoredMarks(marks) : tr;
}

// The pictures in pasted words that the document can't keep as they are: any but a data URL, a picture of the Word
// file itself (docx:) or one beside the file (a relative path), each address once.
export function picturesToRead(fragment) {
  const out = new Set();
  fragment.descendants((n) => {
    const src = n.type === N.image ? n.attrs.src : '';
    if (src && !/^(data|docx):/i.test(src) && /^([a-z][a-z0-9+.-]*:|[\\/]{2})/i.test(src)) out.add(src);
    return true;
  });
  return [...out];
}

// The path on this computer that a pasted picture's file: address (or bare drive path) names; null for any other
// address. file://server/share/… comes back as //server/share/…, another computer's, which the backend refuses.
// On the Mac (`mac`) a path starts at the disk's root, after three slashes, or four as Word for Mac writes it.
export function filePath(src, mac = false) {
  let s = src;
  try {
    s = decodeURIComponent(src);
  } catch {
    /* as written */
  }
  const m = /^file:(\/\/)?(.*)$/i.exec(s);
  if (!m) return /^[a-z]:[\\/]/i.test(s) ? s : null;
  const rest = m[2];
  if (/^\/[a-z]:[\\/]/i.test(rest)) return rest.slice(1);
  if (/^[a-z]:[\\/]/i.test(rest)) return rest;
  if (mac && rest.startsWith('/')) return rest.replace(/^\/+/, '/');
  return m[1] ? '//' + rest : rest;
}
