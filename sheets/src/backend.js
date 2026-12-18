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
// password: the workbook is written encrypted with it (null: as it is)
export const saveXlsx = (path, parts, remove, fresh, exported, password) =>
  invoke('save_xlsx', { path, parts, remove, fresh, export: exported, password });
export const saveText = (path, text, enc, bom, exported) =>
  invoke('save_text', { path, text, enc, bom, export: exported });
