// The `dotany` command's edit job (@dotany/web/job.js) on a Word document: the find bar's Replace All, the comment
// panel's new comment and Markdown added at the end, applied to the open document in that order as the window applies
// them, then saved under the job's name the way Save As writes the document's own format.
//
// job.args: { name, replace: [{ find, with }], comment: [{ on, text }], append: '<markdown>' }; each of the three is
// optional. Answers { saved, done: { replace, comment, append }, notFound }, `notFound` being the finds and anchors
// that matched nothing; when nothing would change, nothing is written and `saved` is false.
import { app } from '@dotany/web/shared.js';
import { JobError } from '@dotany/web/job.js';
import { view } from './doc-editor.js';
import { cur } from './files.js';
import { addComment } from './doc-comments.js';
import { formatsFor } from './save-as.js';
import { shell } from './shell.js';
import { replaceAll, replaceInMargins, commentPlace, markdownNodes, appendNodes } from './doc-edit.js';

const no = (detail) => new JobError('unsupported', detail);

// why the window opened the file read-only, as the reader says it
const READ_ONLY = {
  tracking:
    'This document has Track Changes turned on, so it can only be read here; turn Track Changes off in Word and try again.',
  protected: 'This document is protected against editing; remove the protection in Word and try again.',
};
const READ_ONLY_OTHER =
  'This Word document can only be read here, because it could not be written back without changing it; edit it in Word instead.';

/** Refuses what the window would not let a person edit. */
function editable() {
  if (cur.kind !== 'doc') throw no('This is a plain text file; edit it directly.');
  if (cur.source) {
    const convert = `dotany convert "${cur.name}" --to docx`;
    throw no(`A .${cur.source} file can only be read here; convert it to .docx first (${convert}) and edit the .docx.`);
  }
  if (cur.readOnly) throw no(READ_ONLY[cur.readReason] || READ_ONLY_OTHER);
}

const listOf = (v, what) => {
  if (v == null) return [];
  if (!Array.isArray(v)) throw no(`"${what}" must be a list.`);
  return v;
};

/** One step on the window's own editor, so its rules (paragraphs with tracked changes stay as they are) hold. */
function apply(tr) {
  if (!tr.docChanged) return;
  const was = view.state;
  view.dispatch(tr);
  if (view.state === was) throw new JobError('failed', 'the editor refused the change');
}

app.editJob = async (job, kit) => {
  editable();
  const a = job.args || {};
  if (typeof a.name !== 'string' || !a.name) throw new JobError('failed', 'no file name to write');
  const replace = listOf(a.replace, 'replace'),
    comment = listOf(a.comment, 'comment'),
    append = a.append == null ? null : String(a.append);
  for (const r of replace)
    if (!r || typeof r.find !== 'string' || !r.find) throw no('Each replacement needs some text to find.');
  for (const c of comment) {
    if (!c || typeof c.on !== 'string' || !c.on) throw no('Each comment needs some text to be placed on.');
    if (typeof c.text !== 'string' || !c.text.trim()) throw no('Each comment needs some text of its own.');
  }

  const before = view.state.doc,
    done = {},
    notFound = [];
  if (replace.length) {
    const tr = view.state.tr;
    let n = 0;
    for (const r of replace) {
      const by = r.with == null ? '' : String(r.with);
      const k = replaceAll(tr, r.find, by) + replaceInMargins(tr, r.find, by);
      if (!k) notFound.push(r.find);
      n += k;
    }
    apply(tr);
    done.replace = n;
  }
  if (comment.length) {
    let n = 0;
    for (const c of comment) {
      const at = commentPlace(view.state.doc, c.on);
      if (at === 'table') {
        const why = "comments can't be placed in tables; choose words outside one.";
        throw no(`"${c.on}" is only found in a table, and ${why}`);
      }
      if (!at) {
        notFound.push(c.on);
        continue;
      }
      if (!(await addComment(at.from, at.to, c.text.trim()))) throw new JobError('failed', 'the comment was refused');
      n++;
    }
    done.comment = n;
  }
  if (append != null) {
    const tr = view.state.tr;
    done.append = appendNodes(tr, markdownNodes(append));
    apply(tr);
  }

  if (view.state.doc.eq(before)) return { saved: false, done: {}, notFound };
  const r = await app.saveTo(kit.path(a.name), formatsFor()[0], shell);
  if (!r || r.status !== 'saved') throw new JobError('failed', r?.kind || r?.status || '');
  return { saved: true, done, notFound };
};
