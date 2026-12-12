// A Word document's tracked changes. A paragraph holding some is shown with them marked (what was put in, what was
// taken out) and can't be typed in; the right-click menu accepts or rejects them, here or everywhere at once. Settled,
// it becomes an ordinary paragraph, and that is one step to undo.
import { T } from './i18n.js';
import { schema } from './schema.js';
import { settledNodes } from './docx-view.js';
import { openPop } from './shell.js';

const N = schema.nodes;

/** The transaction meta that lets a locked paragraph go: it is coming back as the paragraph it settles into. */
export const SETTLING = 'settling-changes';

export function setupChanges({ getView, say }) {
  // the locked paragraphs with changes, last first so earlier places stay put as each is replaced
  const all = (doc) => {
    const out = [];
    doc.forEach((n, pos) => {
      if (n.type === N.doc_locked && n.attrs.revisions) out.push({ n, pos });
    });
    return out.reverse();
  };
  function settle(list, accept) {
    const v = getView(),
      tr = v.state.tr;
    let done = 0,
      left = 0;
    for (const { n, pos } of list) {
      const b = accept ? n.attrs.accepted : n.attrs.rejected;
      if (!b) {
        left++;
        continue;
      }
      tr.replaceWith(pos, pos + n.nodeSize, settledNodes(b, T));
      done++;
    }
    if (done) v.dispatch(tr.setMeta(SETTLING, true).scrollIntoView());
    if (left) say(T('有 {n} 段修订暂不支持处理。', { n: left }));
    v.focus();
  }

  /** Right-click on a paragraph with changes: its own choices, and the whole document's. */
  function menu(e) {
    const box = e.target.closest && e.target.closest('.doc-locked.has-rev');
    if (!box) return false;
    e.preventDefault();
    const v = getView(),
      at = v.posAtDOM(box, 0),
      pos = [at, at - 1].find((p) => p >= 0 && v.state.doc.nodeAt(p)?.type === N.doc_locked) ?? at,
      n = v.state.doc.nodeAt(pos);
    if (!n || n.type !== N.doc_locked) return true;
    const many = all(v.state.doc).length > 1;
    const items = [];
    if (n.attrs.accepted) items.push({ value: 'yes', label: '接受修订' });
    if (n.attrs.rejected) items.push({ value: 'no', label: '拒绝修订' });
    if (many) items.push({ value: 'all-yes', label: '接受所有修订' }, { value: 'all-no', label: '拒绝所有修订' });
    if (!items.length) {
      say(T('当前段落的修订暂不支持处理。'));
      return true;
    }
    const point = {
      getBoundingClientRect: () => ({ left: e.clientX, width: 0, top: e.clientY, bottom: e.clientY }),
      contains: () => false,
    };
    openPop(point, items, null, (k) => {
      if (k === 'yes' || k === 'no') settle([{ n, pos }], k === 'yes');
      else settle(all(getView().state.doc), k === 'all-yes');
    });
    return true;
  }

  return { menu };
}
