// This tool's own commands. The family's are in @dotany/web/backend.js.
import { invoke } from '@dotany/web/backend.js';

/** The PDF's bytes, whole, as an ArrayBuffer. Rejects with 'missing', 'refused' or 'damaged'. */
export const readPdf = (path) => invoke('read_pdf', { path });
/** The same file once its password is known, without the page numbers DotAny wrote: the page draws those itself. Null when
 *  it has none. */
export const readUnnumbered = (password) => invoke('read_unnumbered', { password }).catch(() => null);
/** The page has read it (with this password, if it needed one): now it's the open file. Answers what the file allows. */
export const adoptPdf = (path, password) => invoke('adopt_pdf', { path, password: password || null });
/** The system's open dialog for PDFs and pictures to add as pages: [{ id, name, kind: 'pdf' | 'image' | 'refused', size }] */
export const pickSources = (label) => invoke('pick_sources', { label });
export const addSources = (paths) => invoke('add_sources', { paths });
export const readSource = (id) => invoke('read_source', { id });
export const sourcePassword = (id, password) => invoke('source_password', { id, password });
/** The open file's permissions password, when it is that: answers what the file allows now, or null for a wrong one. */
export const permissionsPassword = (password) => invoke('permissions_password', { password });
/** A picture of a signature, chosen in the system's open dialog. Rejects with 'none' when nothing was chosen. */
export const pickPicture = (label) => invoke('pick_picture', { label });
/** Bytes the page drew for a save, kept under an id until the window lets go of the file. */
export const stash = (id, bytes) => invoke('stash', bytes, { headers: { id: encodeURIComponent(id) } });
export const dropStash = () => invoke('drop_stash');
export const putFont = (name, bytes) => invoke('put_font', bytes, { headers: { name } });
export const fontsHeld = () => invoke('fonts_held');
/** A face of a font the program carries for a family the system hasn't got (ArrayBuffer); rejects for any other. */
export const carriedFont = (family, bold) => invoke('carried_font', { family, bold });
/** The file a plan makes: its size, then written. */
export const estimatePdf = (plan) => invoke('estimate_pdf', { plan: JSON.stringify(plan) });
export const savePdf = (path, plan) => invoke('save_pdf', { path, plan: JSON.stringify(plan) });
/** How the paragraphs about to be edited on page `page` of PDF `src` (0: the open file) were written: [{ fonts, size,
 * color, bold, bold_face, stroke, tc, tw } | null], one per paragraph ({ x, y, w, h, text } in the page's coordinates
 * at scale 1). */
export const paragraphStyle = (src, page, vt, h, paras) => invoke('paragraph_style', { src, page, vt, h, paras });
/** The font families installed on this computer that may be embedded: [{ name, local: { zh, 'zh-Hant', ja, ko },
 * cjk, bold }], `name` being the one CSS finds the family by. */
export const installedFonts = () => invoke('installed_fonts');
/** The fonts PDF `src` (0: the open file) uses: [{ name, embedded, installed: a family as installedFonts gives it | null }]. */
export const docFonts = (src) => invoke('doc_fonts', { src });
/** The page's horizontal rules, [x0, y, x1, thickness] in its coordinates at scale 1: no paragraph spans one. */
export const pageRules = (src, page, vt, h) => invoke('page_rules', { src, page, vt, h });
/** One page as a save would write it, as a PDF of its own (ArrayBuffer): the plan of a save with that one page. */
export const previewPage = (plan) => invoke('preview_page', { plan: JSON.stringify(plan) });
export const saveDocx = (path, book) => invoke('save_docx', { path, book: JSON.stringify(book) });
/** A picture of a page, written whole. */
export const saveBytes = (path, bytes) => invoke('save_bytes', bytes, { headers: { path: encodeURIComponent(path) } });
export const memory = () => invoke('memory');
/** A web address from the file, to the system's browser: http and https only, checked again on the Rust side. */
export const openWebLink = (url) => invoke('open_web_link', { url });
