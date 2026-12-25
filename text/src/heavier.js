// A Word document's bold words in fonts without a bold face, marked for the page to draw heavier itself
// (@dotany/web/heavier.js says why). Only the letters such a font draws are marked: in 仿宋 with Times New Roman the
// characters are, the Latin letters have a bold of their own.
import { Plugin, PluginKey } from 'prosemirror-state';
import { Decoration, DecorationSet } from 'prosemirror-view';
import { learnFonts, madeUpRuns } from '@dotany/web/heavier.js';
import { schema, isBodyFont, getDrawnFont } from './schema.js';

const M = schema.marks,
  N = schema.nodes;
const key = new PluginKey('heavier');
// told apart from the marks drawn before it (see compositionend below)
let drawn = 0;

/** The marks for one paragraph's or heading's words, `pos` being where it starts; `bold`: all of it is. */
function marksOf(block, pos, bold) {
  const out = [];
  block.forEach((n, offset) => {
    if (!n.isText || !(bold || M.strong.isInSet(n.marks))) return;
    const mark = M.font.isInSet(n.marks),
      own = mark && !isBodyFont(mark.attrs) ? mark.attrs : null,
      body = getDrawnFont();
    // body text is drawn in the family's own face, which has a bold, unless the document has a font of its own for it
    if (!own && !body) return;
    const latin = (own && own.latin) || (body && body.latin) || null,
      east = (own && own.east) || (body && body.east) || null,
      at = pos + 1 + offset;
    for (const r of madeUpRuns(n.text, [latin, east])) {
      out.push(Decoration.inline(at + r.from, at + r.to, { class: 'heavier' }, { drawn }));
    }
  });
  return out;
}

// the paragraphs and headings that `from` to `to` touches, each with its marks
function eachBlock(doc, from, to, fn) {
  doc.nodesBetween(Math.max(0, from - 1), Math.min(doc.content.size, to + 1), (n, pos, parent) => {
    if (!n.isTextblock) return true;
    fn(n, pos, marksOf(n, pos, n.type === N.heading || (parent && parent.type.spec.tableRole === 'header_cell')));
    return false;
  });
}
function allOf(doc) {
  const out = [];
  eachBlock(doc, 0, doc.content.size, (n, pos, marks) => out.push(...marks));
  return DecorationSet.create(doc, out);
}

// The parts of the new document a transaction changed. A step that only sets or takes off a look moves nothing, so its
// place comes from comparing the two documents.
function changed(tr) {
  const out = [];
  tr.mapping.maps.forEach((map, i) => {
    const rest = tr.mapping.slice(i + 1);
    map.forEach((a, b, from, to) => out.push([rest.map(from, -1), rest.map(to, 1)]));
  });
  const start = tr.doc.content.findDiffStart(tr.before.content);
  if (start != null) {
    const { a, b } = tr.doc.content.findDiffEnd(tr.before.content);
    // where words repeat, the two ends can pass each other
    out.push([Math.min(start, a), Math.max(start, a) + Math.max(0, start - Math.min(a, b))]);
  }
  return out;
}

export const heavierPlugin = new Plugin({
  key,
  state: {
    init: (_, state) => allOf(state.doc),
    apply(tr, set) {
      const asked = tr.getMeta(key);
      if (asked === 'all') return allOf(tr.doc);
      if (!tr.docChanged && !asked) return set;
      let next = set.map(tr.mapping, tr.doc);
      for (const [from, to] of asked ? [asked] : changed(tr))
        eachBlock(tr.doc, from, to, (n, pos, marks) => {
          const old = next.find(pos, pos + n.nodeSize);
          if (old.length) next = next.remove(old);
          if (marks.length) next = next.add(tr.doc, marks);
        });
      return next;
    },
  },
  props: {
    decorations: (s) => key.getState(s),
    handleDOMEvents: {
      // An input method started while the last letters still fade in: the pieces of the line are joined around the text
      // it holds, and the marks' elements can go from the page while the editor counts them as drawn. New marks, unlike
      // the old ones, are drawn again.
      compositionend(view) {
        setTimeout(() => {
          if (view.isDestroyed || view.composing) return;
          const { $from } = view.state.selection;
          if (!$from.depth || !key.getState(view.state).find($from.start(), $from.end()).length) return;
          drawn++;
          view.dispatch(view.state.tr.setMeta(key, [$from.start(), $from.end()]).setMeta('addToHistory', false));
        }, 30);
        return false;
      },
    },
  },
});

/** The computer's fonts are known, or known anew: the document's bold words are looked at again. */
export function fontsListed(view, list) {
  learnFonts(list);
  view.dispatch(view.state.tr.setMeta(key, 'all').setMeta('addToHistory', false));
}
