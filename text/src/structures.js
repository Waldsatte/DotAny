// Chemical structures in a Word document, drawn in DotAny Molecule. A ChemDraw object of the file is edited from the
// right-click menu or by a double-click; a new one is inserted from the menu of the words. The drawing goes to Molecule
// (src-tauri/src/structures.rs); when it comes back, the block shows the new picture and holds the new drawing (its
// `obj`), which the save writes as ChemDraw's own object. Changing an object's `obj` is one step to undo, which brings
// the file's own object back.
import { NodeSelection } from 'prosemirror-state';
import { T } from './i18n.js';
import { schema } from './schema.js';
import * as be from './backend.js';
import { openPop } from './shell.js';

const N = schema.nodes;
/** The program a new structure is written as, and every ChemDraw object a file holds is drawn by. */
export const CHEMDRAW = 'ChemDraw.Document.6.0';
const isChemDraw = (prog) => /^ChemDraw\.Document/i.test(prog || '');

export function setupStructures({ getView, isWord, say, place }) {
  // Molecule beside Text: without it, nothing here is offered
  let tool = false;
  be.invoke('structure_tool')
    .then((v) => (tool = !!v))
    .catch(() => {});
  // the hand-offs still out, by key: the block each one is for (its id in the file, or the drawing it started from
  // for one drawn here and not opened from the file) and the document it was asked in
  const out = new Map();
  let shown = 0;

  const usable = () => tool && isWord() && getView().editable;
  const drawable = (n) => n && n.type === N.doc_locked && n.attrs.kind === 'object' && isChemDraw(n.attrs.prog);

  // the object in the document for a hand-off: the same id, or the same drawing
  function find(doc, want) {
    let at = null;
    doc.forEach((n, pos) => {
      if (at != null || !drawable(n)) return;
      if (want.lid != null ? n.attrs.lid === want.lid : n.attrs.obj === want.obj) at = { n, pos };
    });
    return at;
  }

  async function start(n) {
    const want = n ? { lid: n.attrs.lid, obj: n.attrs.obj } : null;
    try {
      const key = await be.invoke('start_structure', {
        lid: n && n.attrs.lid != null ? n.attrs.lid : null,
        data: n && n.attrs.obj ? n.attrs.obj.data : null,
        title: document.title || '',
      });
      out.set(key, { want, doc: shown });
    } catch (e) {
      say(String(e) === 'missing' ? T('未安装 DotAny Molecule。') : T('无法启动 DotAny Molecule。'));
    }
  }

  be.on('structure-back', (r) => {
    const asked = out.get(r.key);
    out.delete(r.key);
    // another document is shown now, or the hand-off isn't this window's
    if (!asked || asked.doc !== shown) return;
    const obj = { data: r.data, src: r.src, width: r.width, height: r.height };
    const v = getView();
    if (asked.want) {
      // the object was taken out meanwhile: nothing comes back
      const hit = find(v.state.doc, asked.want);
      if (!hit) return;
      v.dispatch(v.state.tr.setNodeMarkup(hit.pos, null, { ...hit.n.attrs, obj }).scrollIntoView());
      return;
    }
    const node = N.doc_locked.create({
      lid: null,
      kind: 'object',
      prog: CHEMDRAW,
      obj,
      plain: T('暂不支持渲染的元素'),
    });
    // a chosen block (an object of the file, say) stays: the new structure goes after it, not in its place
    const sel = v.state.selection;
    const at = sel instanceof NodeSelection && sel.node.isBlock ? sel.to : place(v.state);
    const tr = at == null ? v.state.tr.replaceSelectionWith(node) : v.state.tr.insert(at, node);
    v.dispatch(tr.scrollIntoView());
  });

  // the object under the pointer
  function at(e) {
    const box = e.target.closest && e.target.closest('.doc-locked.object');
    if (!box) return null;
    const v = getView(),
      pos = v.posAtDOM(box, 0),
      hit = [pos, pos - 1].find((p) => p >= 0 && drawable(v.state.doc.nodeAt(p)));
    return hit == null ? null : v.state.doc.nodeAt(hit);
  }

  return {
    /** Right-click on a ChemDraw object: edit it in Molecule. */
    menu(e) {
      if (!usable()) return false;
      const n = at(e);
      if (!n) return false;
      e.preventDefault();
      const point = {
        getBoundingClientRect: () => ({ left: e.clientX, width: 0, top: e.clientY, bottom: e.clientY }),
        contains: () => false,
      };
      openPop(point, [{ value: 'edit', label: '在 Molecule 中编辑' }], null, () => start(n));
      return true;
    },
    /** A double-click on a ChemDraw object edits it too. */
    open(e) {
      if (!usable()) return false;
      const n = at(e);
      if (!n) return false;
      e.preventDefault();
      start(n);
      return true;
    },
    /** The menu of the words: a new structure, where Molecule is installed. */
    items: () => (usable() ? [{ value: 'structure', label: '插入结构式…', run: () => start(null) }] : []),
    /** Another document is shown: what comes back for the one before goes nowhere. */
    reset() {
      shown++;
    },
  };
}
