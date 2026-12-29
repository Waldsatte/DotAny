// Everything the page asks of the Rust side: the family's commands (shared/web/backend.js, from dotany-base), then Text's
// own. A Text window keeps its own document, so opening and the open dialog are Text's.
import { invoke } from '@dotany/web/backend.js';

export * from '@dotany/web/backend.js';

export const windowLabel = window.__TAURI_INTERNALS__.metadata.currentWindow.label;

// a Word file with a password answers { status: 'password', wrong } until it is given the right one
export const openPath = (path, password) => invoke('open_path', { path, password });
/** The window's file renamed where it is (its whole name): answers the new path; rejects with 'exists' or 'refused'. */
export const renameDocument = (name) => invoke('rename_document', { name });
export const pickOpen = () => invoke('pick_open');
export const newDocument = () => invoke('new_document');
export const newWordDocument = () => invoke('new_word_document');
export const commentAuthor = () => invoke('comment_author');
export const saveWord = (blocks, comments, margins = {}) =>
  invoke('save_word', { blocks, comments, header: margins.header ?? null, footer: margins.footer ?? null });
// password: the document is written encrypted with it and keeps it from then on (null: as it is)
export const saveWordAs = (path, blocks, overwrite, comments, margins = {}, password = null) =>
  invoke('save_word_as', {
    path,
    blocks,
    comments,
    overwrite,
    header: margins.header ?? null,
    footer: margins.footer ?? null,
    password,
  });
export const exportWord = (path, blocks, overwrite, base) => invoke('export_word', { path, blocks, overwrite, base });
/** A Markdown note as a new Word document, set from its words (`note` in shared/words). `titles`: what a callout with no
 * title of its own is called, by kind. */
export const exportNote = (path, text, titles, overwrite, base) =>
  invoke('export_note', { path, text, titles, overwrite, base });
export const saveConvertedAs = (path, overwrite) => invoke('save_converted_as', { path, overwrite });
export const exportText = (path, text, overwrite) => invoke('export_text', { path, text, overwrite });
/** Word as Markdown: its pictures written beside it under `<name> 图1.png`… and linked from the text. */
export const exportMarkdown = (path, text, pictures, word, overwrite) =>
  invoke('export_markdown', { path, text, pictures, word, overwrite });
/** A Markdown file's pictures put in by the editor (data URLs), written beside it at `path` (null: the window's own
 * file) before it is saved: { status: 'kept', names, links } or a failure. `kept`: names an earlier save gave them. */
export const keepPictures = (path, pictures, kept, word) => invoke('keep_pictures', { path, pictures, kept, word });
export const pastePicture = (path) => invoke('paste_picture', { path });
export const fetchPicture = (url) => invoke('fetch_picture', { url });
/** The page's print layout as a PDF at `path`, printed with no panel; this window stays on its file. */
export const exportPdf = (path, overwrite) => invoke('export_pdf', { path, overwrite });
export const reopenAs = (name) => invoke('reopen_as', { label: name });
export const reloadDocument = () => invoke('reload_document');
export const saveDocument = (text, encoding, eol) => invoke('save_document', { text, encoding, eol });
export const saveDocumentAs = (path, text, overwrite, encoding, eol) =>
  invoke('save_document_as', { path, text, overwrite, encoding, eol });
export const copyLongAs = (path, overwrite) => invoke('copy_long_as', { path, overwrite });
export const allowImages = (paths) => invoke('allow_images', { paths });
// a link's web address, in the system's browser (http and https only)
export const openWebLink = (url) => invoke('open_web_link', { url });
/** The families installed on this computer: [{ name, local: { zh, 'zh-Hant', ja, ko }, cjk, bold }]. */
export const installedFonts = () => invoke('installed_fonts');
export const newWindow = (format, path) => invoke('new_window', { format, path });
export const long = {
  lines: (start, count) => invoke('long_lines', { start, count }),
  state: () => invoke('long_state'),
  filter: (level) => invoke('long_filter', { level }),
  find: (seq, query, matchCase, wholeWord, regex) => invoke('long_find', { seq, query, matchCase, wholeWord, regex }),
  step: (from, forward, current) => invoke('long_find_step', { from, forward, current }),
  text: () => invoke('long_text'),
};
