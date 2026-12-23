// This tool's own commands. The family's are in @dotany/web/backend.js.
import { invoke } from '@dotany/web/backend.js';

// a workbook with a password answers { status: 'password', wrong } until it is given the right one
export const openFile = (path, password) => invoke('open_file', { path, password });
// the file being opened, once the Rust side has looked at it: bytes (XLSX, XLSM), cells (XLS, ODS) or text (CSV, TSV)
export const sheetBytes = () => invoke('sheet_bytes');
export const sheetModel = () => invoke('sheet_model');
export const sheetText = (enc) => invoke('sheet_text', { enc });
export const sheetOpened = (path) => invoke('sheet_opened', { path });
export const sheetFailed = () => invoke('sheet_failed');
export const sheetNew = () => invoke('sheet_new');
// password: the workbook is written encrypted with it (null: as it is); media: binary parts (pictures), base64 by
// part name (null: none)
export const saveXlsx = (path, parts, remove, fresh, exported, password, media) =>
  invoke('save_xlsx', { path, parts, remove, fresh, export: exported, password, media: media || null });
export const saveText = (path, text, enc, bom, exported) =>
  invoke('save_text', { path, text, enc, bom, export: exported });

// a second workbook held beside the open one to compare with: opened as openFile opens one, read as the open one is
export const compareOpen = (path, password) => invoke('compare_open', { path, password });
export const comparePick = (label) => invoke('compare_pick', { label });
export const compareBytes = () => invoke('compare_bytes');
export const compareModel = () => invoke('compare_model');
export const compareText = (enc) => invoke('compare_text', { enc });
export const compareClose = () => invoke('compare_close');
// the system's open dialog for a picture to put on the sheet: its bytes (empty when the dialog was closed, or the file
// couldn't be read or is too large)
export const picturePick = (label) => invoke('picture_pick', { label });
// unsaved work kept in the program's data folder while it is edited (key: the file's path, or the page's own name
// for a workbook not saved yet)
export const journalWrite = (key, text) => invoke('journal_write', { key, text });
export const journalRead = (key) => invoke('journal_read', { key });
export const journalClear = (key) => invoke('journal_clear', { key });
export const journalList = () => invoke('journal_list');

// the person signed in to the computer, for signing new comments ('' when the system gives no name)
export const commentAuthor = () => invoke('comment_author');

// the computer's fonts ({ name, local, cjk }), for the format bar's font menu
export const installedFonts = () => invoke('installed_fonts');
