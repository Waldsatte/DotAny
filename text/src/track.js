// Word's Track Changes, in a document that has it on: words typed are marked as put in by the one editing, and words
// taken out stay where they were, struck through, until the change is accepted or rejected. A paragraph split or
// joined is recorded on its end (the paragraph's `mark`), as Word records it. Words the same person put in and takes
// out again simply go, as in Word. Changes of look (bold, size, colour) are made as they are, untracked.
import { Plugin, PluginKey, TextSelection } from 'prosemirror-state';
import { Mapping, ReplaceStep } from 'prosemirror-transform';
import { Fragment, Slice } from 'prosemirror-model';
import { schema } from './schema.js';

const M = schema.marks;

/** The transaction meta for a change that is not an edit to record (a change settled, the file's own bookkeeping). */
export const UNTRACKED = 'untracked';
export const trackKey = new PluginKey('track-changes');

const isChange = (m) => m.type === M.ins || m.type === M.del;
const changeIn = (marks) => marks.find(isChange) || null;

/** The words and nodes of a fragment with every tracked change's mark taken off. */
export function withoutChanges(fragment) {
  const out = [];
  fragment.forEach((n) => {
    if (n.isText) out.push(n.mark(n.marks.filter((m) => !isChange(m))));
    else {
      const attrs =
        n.type.spec.attrs && 'mark' in n.type.spec.attrs && n.attrs.mark ? { ...n.attrs, mark: null } : null;
      const kids = n.content.size ? withoutChanges(n.content) : n.content;
      out.push(attrs || kids !== n.content ? n.type.create(attrs || n.attrs, kids, n.marks) : n);
    }
  });
  return Fragment.fromArray(out);
}

/** Textblocks whose end lies within [from, to) of `doc`, with where each starts. */
function endsWithin(doc, from, to) {
  const out = [];
  if (to <= from) return out;
  doc.nodesBetween(Math.max(0, from - 1), Math.min(doc.content.size, to + 1), (n, pos) => {
    if (!n.isTextblock) return true;
    const end = pos + n.nodeSize - 1;
    if (end >= from && end < to) out.push({ node: n, pos });
    return false;
  });
  return out;
}

/**
 * The plugin. `on()`: whether the open document tracks its changes; `signer()`: { author, date } to sign them with.
 */
export function trackChanges({ on, signer, skip = () => false }) {
  const own = (m, me) => m && m.type === M.ins && (m.attrs.author || null) === (me.author || null);
  const insMark = (me) => M.ins.create({ author: me.author || null, date: me.date || null });
  const delMark = (me) => M.del.create({ author: me.author || null, date: me.date || null });

  // a fragment with the words this person put in left out: those go when taken out
  const lessOwn = (fragment, me) => {
    const out = [];
    fragment.forEach((n) => {
      if (n.isText) {
        if (!own(changeIn(n.marks), me)) out.push(n);
      } else out.push(n.content.size ? n.copy(lessOwn(n.content, me)) : n);
    });
    return Fragment.fromArray(out);
  };
  // whether anything is left to keep: words, or anything that isn't words
  const anything = (fragment) => {
    let found = false;
    fragment.descendants((n) => {
      if (found) return false;
      if (n.isText || (n.isLeaf && !n.isText) || (!n.isTextblock && n.isBlock && n.isAtom)) found = true;
      return !found;
    });
    return found;
  };

  function record(out, step, before, map, me, wasCursor) {
    const { from, to, slice } = step;
    // what was put in: marked as this person's, and any paragraph end in it as put in
    let a = map.map(from, -1),
      b = map.map(from + slice.size, 1);
    a = out.mapping.map(a, -1);
    b = out.mapping.map(b, 1);
    if (b > a) {
      const mine = insMark(me);
      out.doc.nodesBetween(a, b, (n, pos) => {
        if (!n.isText) return true;
        const at = Math.max(a, pos),
          end = Math.min(b, pos + n.nodeSize);
        if (!own(changeIn(n.marks), me) && end > at) {
          out.removeMark(at, end, M.del);
          out.addMark(at, end, mine);
        }
        return false;
      });
      for (const { node, pos } of endsWithin(out.doc, a, b))
        if (!own(node.attrs.mark ? { type: M[node.attrs.mark.kind], attrs: node.attrs.mark } : null, me))
          out.setNodeMarkup(pos, null, { ...node.attrs, mark: { kind: 'ins', ...signed(me) } });
    }
    if (to <= from) return;
    // what was taken out: kept, struck through, unless it is all words and paragraph ends this person put in
    const gone = before.slice(from, to);
    const ends = endsWithin(before, from, to);
    const ownEnd = (n) =>
      n.attrs.mark && n.attrs.mark.kind === 'ins' && (n.attrs.mark.author || null) === (me.author || null);
    const keep = new Slice(lessOwn(gone.content, me), gone.openStart, gone.openEnd);
    const at = out.mapping.map(map.map(from, -1), -1);
    if (!anything(keep.content) && ends.every(({ node }) => ownEnd(node))) {
      // paragraphs this person split joined again: the paragraph ends as the last of them ended
      const $to = before.resolve(to),
        $at = out.doc.resolve(at);
      if (ends.length && $to.parent.isTextblock && $at.parent.isTextblock)
        out.setNodeMarkup($at.before(), null, { ...$at.parent.attrs, mark: $to.parent.attrs.mark });
      return;
    }
    const size = out.doc.content.size;
    out.replace(at, at, keep);
    const back = out.doc.content.size - size;
    if (back <= 0) return;
    const struck = delMark(me);
    out.doc.nodesBetween(at, at + back, (n, pos) => {
      if (!n.isText) return true;
      const s = Math.max(at, pos),
        e = Math.min(at + back, pos + n.nodeSize);
      if (!n.marks.some((m) => m.type === M.del) && e > s) out.addMark(s, e, struck);
      return false;
    });
    for (const { node, pos } of endsWithin(out.doc, at, at + back))
      if (!(node.attrs.mark && node.attrs.mark.kind === 'del'))
        out.setNodeMarkup(pos, null, { ...node.attrs, mark: { kind: 'del', ...signed(me) } });
    // Backspace leaves the caret before what it struck, Delete after it, as in Word
    if (!slice.size && wasCursor === to) out.setSelection(TextSelection.create(out.doc, at));
    else if (!slice.size) out.setSelection(TextSelection.create(out.doc, at + back));
  }

  return new Plugin({
    key: trackKey,
    props: {
      // a paste never brings someone's tracked change along: what it puts in is the one pasting's
      transformPasted: (slice) => new Slice(withoutChanges(slice.content), slice.openStart, slice.openEnd),
    },
    appendTransaction(trs, oldState, state) {
      if (!on() || skip()) return null;
      const me = signer();
      const out = state.tr;
      let selBefore = oldState.selection;
      trs.forEach((tr, k) => {
        const quiet =
          !tr.docChanged
          || tr.getMeta(UNTRACKED)
          || tr.getMeta('history$')
          || tr.getMeta('addToHistory') === false
          || tr.getMeta('appendedTransaction');
        if (!quiet) {
          tr.steps.forEach((step, i) => {
            if (!(step instanceof ReplaceStep)) return;
            // from just after this step to the state as it is now
            const map = new Mapping(tr.mapping.maps.slice(i + 1));
            for (const later of trs.slice(k + 1)) map.appendMapping(later.mapping);
            const cursor = i === 0 && selBefore.empty ? selBefore.head : null;
            record(out, step, tr.docs[i], map, me, cursor);
          });
        }
        selBefore = tr.selection;
      });
      // the caret's next words: this person's, put in, whatever they are typed next to
      const sel = out.selection;
      if (sel.empty) {
        const now = out.storedMarks || sel.$head.marks();
        if (!now.some((m) => own(m, me))) out.setStoredMarks([...now.filter((m) => !isChange(m)), insMark(me)]);
      }
      return out.docChanged || out.storedMarksSet ? out : null;
    },
  });
}

// who and when, as a paragraph end's change keeps them
const signed = (me) => {
  const out = {};
  if (me.author) out.author = me.author;
  if (me.date) out.date = me.date;
  return out;
};

// ---------- settling: a change accepted or rejected ----------

const changeOf = (n) => n.marks.find((m) => m.type === M.ins || m.type === M.del) || null;
/** Whether an editable paragraph holds a tracked change, on its words or on its end. */
export const hasChanges = (n) => {
  if (!n.isTextblock) return false;
  if (n.attrs.mark) return true;
  let found = false;
  n.forEach((c) => {
    if (!found && changeOf(c)) found = true;
  });
  return found;
};

/** Every tracked change in a paragraph that can be edited, settled: its words, then its end. `pos` is the paragraph's. */
export function settleBlock(tr, pos, accept) {
  const node = tr.doc.nodeAt(pos);
  const start = pos + 1;
  const goes = [];
  node.forEach((c, off) => {
    const m = changeOf(c);
    if (!m) return;
    const keep = (m.type === M.ins) === accept;
    if (keep) tr.removeMark(start + off, start + off + c.nodeSize, m.type);
    else goes.push([start + off, start + off + c.nodeSize]);
  });
  for (const [a, b] of goes.reverse()) tr.delete(a, b);
  const now = tr.doc.nodeAt(pos);
  const mark = now.attrs.mark;
  if (!mark) return;
  tr.setNodeMarkup(pos, null, { ...now.attrs, mark: null });
  // an end put in and rejected, or taken out and accepted: the paragraph joins the next one
  if ((mark.kind === 'ins') !== accept) {
    const end = pos + now.nodeSize - 1;
    let next = null;
    tr.doc.nodesBetween(end, tr.doc.content.size, (n, p) => {
      if (next) return false;
      if (n.isTextblock && p > pos) {
        next = p + 1;
        return false;
      }
      return true;
    });
    if (next != null) tr.delete(end, next);
  }
}
