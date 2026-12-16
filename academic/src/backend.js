// This tool's own commands. The family's are in @dotany/web/backend.js.
import { invoke, on } from '@dotany/web/backend.js';

// Opening a file opens the paper it belongs to: { status: 'ok', path, dir, name, size, project: { root, opened,
// files: [{ name, text }], assets: [{ name, size }], cut } }. A dropped folder answers the same with opened empty: the
// page finds the main file and names it with adopt, which makes the folder the window's paper.
export const openFile = (path) => invoke('open_file', { path });
export const adopt = (dir, name) => invoke('adopt', { dir, name });
export const newProject = () => invoke('new_project');

// Pictures. One added to the paper goes across as raw bytes, its name in the project percent-encoded in a header (a
// header holds ASCII only); it is written with the next save. assetBytes reads one back, added or on disk.
export const addAsset = (name, bytes) => invoke('add_asset', bytes, { headers: { name: encodeURIComponent(name) } });
export const assetBytes = (name) => invoke('asset_bytes', { name });
export const droppedBytes = (path) => invoke('dropped_bytes', { path });

// Saving: target empty saves where the paper is; a path is Save As (the main file there, the rest beside it).
// changes = { files: [{ name, text }], renamed: [[from, to]], removed: [name] }; a removed file goes to the Recycle Bin.
export const saveProject = (target, changes) => invoke('save_project', { target: target || null, changes });

// Typesetting. A file for the next run goes across as raw bytes, its name percent-encoded in a header; then one call
// sets the project. The PDF is fetched on its own, by the run's number.
export const stageFile = (name, bytes) => invoke('stage_file', bytes, { headers: { name: encodeURIComponent(name) } });
export const typeset = (main, names, finalCopy = false) => invoke('typeset', { main, names, finalCopy });
export const typesetPdf = (run) => invoke('typeset_pdf', { run });
export const typesetNoted = () => invoke('typeset_noted');
// a file made on the page (the Word copy, the PDF) written whole to path
export const writeMade = (path, bytes) => invoke('write_made', bytes, { headers: { path: encodeURIComponent(path) } });
// A Word template for the Word copy, chosen in the open dialog (its path, or null), and its bytes, read again each time
export const pickTemplate = (label) => invoke('pick_template', { label });
export const templateBytes = (path) => invoke('template_bytes', { path });
// A work looked up by its DOI at doi.org, as BibTeX: { ok, bibtex } or { ok: false, why: 'offline' | 'offline-mode' |
// 'missing' }
export const lookUpDoi = (doi) => invoke('look_up_doi', { doi });
// The writer's Zotero library, through the Zotero program on this computer: whether it is there to search ('ready',
// 'off' while Zotero doesn't let other programs read it, 'old' for Zotero 6, 'closed' while it isn't running, 'none'),
// the works that match what was typed ([{ key, title, who, family, year, doi, cite_key }]), and one work as BibTeX (or null)
export const zoteroStatus = () => invoke('zotero_status');
export const zoteroSearch = (typed) => invoke('zotero_search', { typed });
export const zoteroBibtex = (key) => invoke('zotero_bibtex', { key });
// The project's .bib files on disk, watched for another program writing them: fn({ name }) hears each change, and
// bibText reads the file as it is now (null when it is gone)
export const watchBibs = (names) => invoke('watch_bibs', { names });
export const bibText = (name) => invoke('bib_text', { name });
export const onBibChanged = (fn) => on('bib-changed', fn);
// a paper of one file renamed from the file menu: answers the new path, or fails with the family's reason ('exists', …)
export const renameMain = (name) => invoke('rename_main', { name });
// DotAny PDF beside this program (true or false), and a saved PDF opened in it
export const pdfTool = () => invoke('pdf_tool');
export const openInPdf = (path) => invoke('open_in_pdf', { path });
// The typesetting kit, downloaded once (src-tauri/src/kit.rs): { state: 'ready' | 'waiting' | 'getting' | 'unpacking' |
// 'stopped', got, total, why: 'offline' | 'offline-mode' | 'space' | 'failed' }. kitStart starts it, or again after it
// stopped.
export const kitStatus = () => invoke('kit_status');
export const kitStart = () => invoke('kit_start');
// The TeX distribution and the Typst installed on the computer: { tex: 'TeX Live 2025' | 'MiKTeX' | null, typst, own }.
// `own` (true or false) first turns their use on or off, as the setting dotany-academic-own now says.
export const typesetter = (own) => invoke('typesetter', { own: own ?? null });
