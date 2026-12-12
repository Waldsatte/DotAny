// Rename… (重命名…) in the file menu: the open file renamed where it is, from where its name stands. The name turns into
// the Save As card's underlined field at the top line's size, with the extension beside it as in the card (the extension
// isn't part of what is typed, so the file stays one the tool opens). Enter, or a click elsewhere, renames the file on
// disk; Esc, or a name that can't be used, leaves it as it was.
// cfg read here:
// - canRename(doc): false while this file can't be renamed (Recorder's take being recorded); a file needs a path anyway.
// - rename(name): the tool's own rename, answering the new path, for a tool that keeps its own open files (Text);
//   otherwise the base's rename_open.
// - renamed({ path, name }): the tool's own word that its file has a new path (a tool that holds the path itself).
import * as be from '../backend.js';
import { el } from '../shared.js';
import { T } from '../i18n.js';
import { inkfall } from '../inkfall-input.js';
import { setWindowTitle } from '../window-frame.js';
import { os, platform } from '../keys.js';

/** Takes from ctx: cfg, fileBtn, focusWork, say, syncName; reads and writes ctx.doc and ctx.fileName. Gives
 *  ctx.canRename (whether the file menu offers it) and ctx.renameOpen (its action). */
export function rename(ctx) {
  const { cfg, fileBtn, focusWork } = ctx;
  let open = false;
  const measure = document.createElement('canvas').getContext('2d');
  // the same rules as the Save As card's name
  const problem = (v) => {
    if (!v) return '文件名不能为空。';
    if ((platform === 'mac' ? /[/:]/ : /[\\/:*?"<>|]/).test(v))
      return os({ windows: '文件名不能包含以下字符：\\ / : * ? " < > |', mac: '文件名不能包含「/」或「:」。' });
    return '';
  };
  const canRename = () => !!(ctx.doc && ctx.doc.path && (!cfg.canRename || cfg.canRename(ctx.doc)));
  function renameOpen() {
    const doc = ctx.doc;
    if (open || !canRename() || ctx.saving) return;
    open = true;
    // a compressed file's extension is two (.tar.gz, .cif.gz): both stay, so the file still opens as what it is
    const m = doc.name.match(/(\.[^.\s]{1,8})?\.(gz|bz2|xz|zst|lz4?|z)$/i) || doc.name.match(/\.[^.]+$/),
      ext = m && m.index > 0 ? m[0] : '',
      stem = doc.name.slice(0, doc.name.length - ext.length);
    const field = el('label', 'field rename'),
      fieldIn = el('span', 'field-in'),
      input = el('input');
    input.type = 'text';
    input.id = 'renameIn';
    input.value = stem;
    input.spellcheck = false;
    input.autocomplete = 'off';
    input.setAttribute('aria-label', T('文件名'));
    fieldIn.appendChild(input);
    field.append(fieldIn, el('span', 'ext', ext));
    const fit = () => {
      const cs = getComputedStyle(input);
      measure.font = cs.fontWeight + ' ' + cs.fontSize + ' ' + cs.fontFamily;
      fieldIn.style.width = Math.ceil(measure.measureText(input.value).width) + 3 + 'px';
    };
    fileBtn.hidden = true;
    fileBtn.after(field);
    inkfall(input);
    fit();
    input.focus();
    input.select();
    let done = false;
    const end = async (keep) => {
      if (done) return;
      done = true;
      const v = input.value.trim();
      field.remove();
      fileBtn.hidden = false;
      open = false;
      focusWork();
      if (!keep || v === stem || ctx.doc !== doc) return;
      try {
        const path = await (cfg.rename ? cfg.rename(v + ext) : be.renameOpen(v + ext));
        if (ctx.doc !== doc) return;
        doc.path = path;
        doc.dir = path.replace(/[\\/][^\\/]*$/, '');
        ctx.fileName = doc.name = v + ext;
        ctx.syncName();
        setWindowTitle(doc.name, path);
        if (cfg.renamed) cfg.renamed({ path, name: doc.name });
      } catch (e) {
        ctx.say(T(String(e) === 'exists' ? '该位置已存在同名文件。' : '无法重命名该文件。'));
      }
    };
    input.addEventListener('input', () => {
      fit();
      field.classList.toggle('bad', !!problem(input.value.trim()));
    });
    input.addEventListener('keydown', (e) => {
      // the window's own keys (Esc closing a panel, the tool's shortcuts) stay out of the field
      e.stopPropagation();
      if (e.key === 'Enter' && !e.isComposing) {
        e.preventDefault();
        const p = problem(input.value.trim());
        if (p) ctx.say(T(p));
        else end(true);
      } else if (e.key === 'Escape') {
        e.preventDefault();
        end(false);
      }
    });
    input.addEventListener('blur', () => end(!problem(input.value.trim())));
  }
  Object.assign(ctx, { canRename, renameOpen });
}
