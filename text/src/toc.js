// A Word document's table of contents. It is drawn from the headings as they are now, so it is never out of date; in
// page view each entry shows the page its heading is on. Clicking an entry goes to that heading. It is added from the
// right-click menu, and the file gets Word's own table of contents, which Word can update too.
import { Plugin, TextSelection } from 'prosemirror-state';
import { el, sound } from '@dotany/web/shared.js';
import { T } from './i18n.js';
import { schema } from './schema.js';
import { tocHeadings } from './docx-view.js';

const N = schema.nodes;

/** `pageOf(pos)` is the page a place is on while page view is on, none otherwise. */
export function setupToc({ getView, pageOf }) {
  class TocView {
    constructor(node) {
      this.node = node;
      this.dom = el('div', 'toc');
      this.dom.contentEditable = 'false';
      this.shown = '';
      this.dom.addEventListener('mousedown', (e) => {
        if (e.target.closest('.toc-e')) e.preventDefault();
      });
      this.dom.addEventListener('click', (e) => {
        const row = e.target.closest('.toc-e');
        if (row) go(+row.dataset.pos);
      });
      draw(this);
    }
    update(node) {
      if (node.type !== N.toc) return false;
      this.node = node;
      draw(this);
      return true;
    }
    // a click on an entry is the entry's, not the editor's
    stopEvent(e) {
      return !!(e.target.closest && e.target.closest('.toc-e'));
    }
    ignoreMutation() {
      return true;
    }
  }

  const views = new Set();
  function draw(tv) {
    views.add(tv);
    const doc = getView() ? getView().state.doc : null;
    const list = doc ? tocHeadings(doc) : [];
    const rows = list.map((h) => ({ ...h, page: pageOf(h.pos) }));
    const key = JSON.stringify([tv.node.attrs.title, rows.map((r) => [r.level, r.text, r.pos, r.page])]);
    if (key === tv.shown) return;
    tv.shown = key;
    tv.dom.textContent = '';
    if (tv.node.attrs.title) tv.dom.appendChild(el('div', 'toc-title', tv.node.attrs.title));
    if (!rows.length) tv.dom.appendChild(el('div', 'toc-none', T('添加标题后，目录将显示于此。')));
    for (const r of rows) {
      const row = el('div', 'toc-e l' + r.level);
      row.dataset.pos = String(r.pos);
      row.appendChild(el('span', 'tx', r.text));
      if (r.page) row.appendChild(el('span', 'pg', String(r.page)));
      tv.dom.appendChild(row);
    }
  }

  function go(pos) {
    const v = getView(),
      n = v.state.doc.nodeAt(pos);
    if (!n || n.type !== N.heading) return;
    sound();
    v.dispatch(v.state.tr.setSelection(TextSelection.create(v.state.doc, pos + 1 + n.content.size)).scrollIntoView());
    v.focus();
  }

  const plugin = new Plugin({
    view: () => ({
      update() {
        for (const tv of views) {
          if (!tv.dom.isConnected) views.delete(tv);
          else draw(tv);
        }
      },
    }),
  });

  return {
    plugins: [plugin],
    nodeView: (node) => new TocView(node),
    /** A table of contents where the caret is: before the block it is in, or in place of an empty paragraph. */
    insert() {
      const v = getView(),
        { $from } = v.state.selection;
      const node = N.toc.create({ title: T('目录') });
      const top = $from.depth ? $from.before(1) : $from.pos;
      const here = $from.depth ? v.state.doc.child($from.index(0)) : null;
      const tr =
        here && here.type === N.paragraph && !here.content.size
          ? v.state.tr.replaceWith(top, top + here.nodeSize, node)
          : v.state.tr.insert(top, node);
      v.dispatch(tr.scrollIntoView());
      v.focus();
    },
  };
}
