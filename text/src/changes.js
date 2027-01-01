// A Word document's tracked changes. In a paragraph that can be edited they are marks on its words (what was put in,
// what was taken out) and on its end (`mark`: the paragraph's end put in or taken out). A paragraph whose changes the
// editor can't hold as marks (words moved, looks changed) is shown with them and can't be typed in. The right-click
// menu accepts or rejects a paragraph's changes, or every change in the document at once; that is one step to undo.
import { T } from './i18n.js';
import { schema } from './schema.js';
import { settledNodes } from './docx-view.js';
import { clipRow } from './clip-menu.js';
import { openPop } from './shell.js';
import { hasChanges, settleBlock } from './track.js';

const N = schema.nodes;

/** The transaction meta that lets a locked paragraph go: it is coming back as the paragraph it settles into. */
export const SETTLING = 'settling-changes';

export function setupChanges({ getView, say }) {
  // the paragraphs with changes, locked and editable, last first so earlier places stay put as each is settled
  const all = (doc) => {
    const out = [];
    doc.descendants((n, pos) => {
      if (n.type === N.doc_locked && n.attrs.revisions) out.push({ n, pos });
      else if (hasChanges(n)) out.push({ n, pos });
      return !n.isTextblock && n.type !== N.doc_locked;
    });
    return out.reverse();
  };
  function settle(list, accept) {
    const v = getView(),
      tr = v.state.tr;
    let done = 0,
      left = 0;
    for (const { n, pos } of list) {
      if (n.type === N.doc_locked) {
        const b = accept ? n.attrs.accepted : n.attrs.rejected;
        if (!b) {
          left++;
          continue;
        }
        tr.replaceWith(pos, pos + n.nodeSize, settledNodes(b, T));
      } else settleBlock(tr, pos, accept);
      done++;
    }
    if (done) v.dispatch(tr.setMeta(SETTLING, true).scrollIntoView());
    if (left) say(T('有 {n} 段修订暂不支持处理。', { n: left }));
    v.focus();
  }

  // the paragraph with changes under the pointer: a locked one, or the editable paragraph the pointer is in
  function under(e, v) {
    const box = e.target.closest && e.target.closest('.doc-locked.has-rev');
    if (box) {
      const at = v.posAtDOM(box, 0),
        pos = [at, at - 1].find((p) => p >= 0 && v.state.doc.nodeAt(p)?.type === N.doc_locked) ?? at,
        n = v.state.doc.nodeAt(pos);
      return n && n.type === N.doc_locked ? { n, pos } : null;
    }
    const hit = v.posAtCoords({ left: e.clientX, top: e.clientY });
    if (!hit) return null;
    const $p = v.state.doc.resolve(hit.pos);
    for (let d = $p.depth; d > 0; d--) {
      const n = $p.node(d);
      if (n.isTextblock) return hasChanges(n) ? { n, pos: $p.before(d) } : null;
    }
    return null;
  }

  /** Right-click on a paragraph with changes: its own choices, and the whole document's. */
  function menu(e) {
    const v = getView();
    const hit = under(e, v);
    if (!hit) return false;
    e.preventDefault();
    const { n, pos } = hit;
    const many = all(v.state.doc).length > 1;
    const items = [];
    const locked = n.type === N.doc_locked;
    if (!locked || n.attrs.accepted) items.push({ value: 'yes', label: '接受修订' });
    if (!locked || n.attrs.rejected) items.push({ value: 'no', label: '拒绝修订' });
    if (many) items.push({ value: 'all-yes', label: '接受所有修订' }, { value: 'all-no', label: '拒绝所有修订' });
    if (!items.length) {
      say(T('当前段落的修订暂不支持处理。'));
      return true;
    }
    const clip = clipRow(v);
    const point = {
      getBoundingClientRect: () => ({ left: e.clientX, width: 0, top: e.clientY, bottom: e.clientY }),
      contains: () => false,
    };
    openPop(point, [...clip.items, ...items], null, (k) => {
      if (clip.run(k)) return;
      if (k === 'yes' || k === 'no') settle([{ n, pos }], k === 'yes');
      else settle(all(getView().state.doc), k === 'all-yes');
    });
    return true;
  }

  return { menu };
}
