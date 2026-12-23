//! The Tauri side of DotAny Sheets: what makes this tool itself, and its commands. Everything else is dotany-base.
//!
//! A file is looked at here first: its format by its bytes, not only its name. XLSX and XLSM reach the page as bytes and
//! the page reads them (src/xlsx.js), keeping each cell's own XML so a save rewrites only what changed. XLS, XLSB, ODS
//! and FODS are read here by calamine (`legacy`, with an XLS's formatting from `biff`), DBF tables by `dbf` and SQLite
//! databases by `sqlite`, and all of them are only ever viewed. Two kinds of "xls" that are really text are read here
//! too and can be edited, then saved as XLSX: a web page holding the tables (`html`, what many systems export as
//! .xls) and Excel 2003's XML Spreadsheet (`xml2003`). CSV and TSV are decoded here (`text`), so the encoding that
//! reads them is the one that writes them back. Those modules and `package` are dotany-table's (`shared/table`), which
//! the hub's converter uses too.
//!
//! A second workbook can be held beside the open one, read the same way, for the page to compare with (`compare_*`),
//! and the page keeps a copy of unsaved work in the program's data folder while it is being edited (`journal_*`), so a
//! crash or a power cut doesn't lose it.
//!
//! Sheets keeps a file per window (`dotany_base::builder_per_window`): on the Mac one program shows each workbook in a
//! window of its own; on Windows each workbook is a program of its own, with one window.

use dotany_base::RunFamily;
use dotany_base::atomic::{WriteFailure, atomic_write};
use dotany_base::{Base, FileWindows, PerWindow, Tool, file_name, lock, same_file};
use dotany_table::{base64, dbf, html, legacy, package, sqlite, text, xml2003};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::{BTreeMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::{AppHandle, Manager, State, WebviewWindow};

fn any_bytes(_: &Path) -> bool {
    true
}

/// The window's workbook closed, or the window went: the file it was read from, and one being opened, go with it.
fn forget(app: &AppHandle, label: &str) {
    app.state::<Docs>().remove(label);
}

/// Sheets keeps a file per window and says so in `FileWindows` (`forget`); this is never called.
fn nothing(_: &AppHandle) {}

pub static TOOL: Tool = Tool {
    name: "DotAny Sheets",
    folder: "Sheets",
    data_env: "DOTANY_SHEETS_DATA",
    user_dir: "Documents",
    opens_files: true,
    extensions: &["xlsx", "csv", "tsv", "xlsm", "xls", "ods", "xlsb", "fods", "dbf", "sqlite", "sqlite3", "db"],
    sniff: any_bytes,
    size: (1180.0, 800.0),
    min_size: (480.0, 420.0),
    on_close: nothing,
};

/// A file as read from disk, and what it turned out to be.
#[derive(Clone)]
struct Held {
    bytes: Arc<Vec<u8>>,
    kind: &'static str,
    model: Option<Arc<Value>>,
}

/// A window's open file, and the one being opened: it becomes the open one only once the page has read it. Another
/// window of the program (the Mac) has its own; nothing here is seen by it.
#[derive(Default)]
struct Doc {
    open: Mutex<Option<Held>>,
    pending: Mutex<Option<(PathBuf, Held)>>,
    /// a workbook held beside the open one to compare with (`compare_open`)
    compare: Mutex<Option<Held>>,
}

/// Each window's `Doc`, by its label.
type Docs = PerWindow<Doc>;

#[derive(Serialize)]
#[serde(tag = "status", rename_all = "lowercase")]
enum Opened {
    Ok {
        path: String,
        dir: String,
        name: String,
        size: u64,
        kind: &'static str,
        readonly: bool,
    },
    Refused,
    Missing,
    Damaged,
    /// A workbook encrypted in a way Sheets can't open (a certificate in place of a password, an unknown cipher).
    Locked,
    /// A workbook with a password (ECMA-376 Agile or Standard Encryption): asked for, then `wrong` until it opens it.
    Password {
        wrong: bool,
    },
}

/// A workbook with a password, opened with the one given: its package, or what to answer instead.
fn unlocked(bytes: Vec<u8>, password: Option<&str>) -> Result<Vec<u8>, Opened> {
    if !dotany_office_lock::is_locked(&bytes) {
        return Ok(bytes);
    }
    let Some(password) = password else { return Err(Opened::Password { wrong: false }) };
    dotany_office_lock::unlock(&bytes, password).map_err(|e| match e {
        dotany_office_lock::Error::Password => Opened::Password { wrong: true },
        dotany_office_lock::Error::Unsupported => Opened::Locked,
        dotany_office_lock::Error::Damaged => Opened::Damaged,
    })
}

fn ext_of(name: &str) -> String {
    name.rsplit_once('.').map(|(_, e)| e.to_ascii_lowercase()).unwrap_or_default()
}

const CFB: [u8; 8] = [0xD0, 0xCF, 0x11, 0xE0, 0xA1, 0xB1, 0x1A, 0xE1];

/// An encrypted Office file is a compound file holding "EncryptionInfo" (its name is in UTF-16 in the directory).
fn encrypted(bytes: &[u8]) -> bool {
    let needle: Vec<u8> = "EncryptionInfo".encode_utf16().flat_map(|u| u.to_le_bytes()).collect();
    bytes.starts_with(&CFB) && bytes.windows(needle.len()).any(|w| w == needle.as_slice())
}

/// What the bytes are, whatever the name says. Read-only is the name's or the bytes' old format, whichever applies.
pub fn judge(name: &str, bytes: &[u8]) -> Result<(&'static str, bool), &'static str> {
    let ext = ext_of(name);
    let old_name = matches!(ext.as_str(), "xls" | "ods" | "xlsm");
    // encrypted in a way Sheets can't open (`unlocked` opens what it can); a compound file that only names
    // EncryptionInfo, with nothing behind it, has no password to ask for and is damaged
    if encrypted(bytes) {
        return Err(if dotany_office_lock::is_locked(bytes) { "locked" } else { "damaged" });
    }
    // a database: only under a database's name (.db is also Windows' thumbnail cache and many programs' own files)
    if sqlite::looks(bytes) {
        return if is_database(&ext) { Ok(("sqlite", true)) } else { Err("damaged") };
    }
    if bytes.starts_with(b"PK\x03\x04") {
        return match package::look(bytes) {
            package::Package::Xlsx { macros } if macros || ext == "xlsm" => Ok(("xlsm", true)),
            package::Package::Xlsx { .. } if matches!(ext.as_str(), "xlsx" | "xls") => Ok(("xlsx", old_name)),
            package::Package::Xlsb if matches!(ext.as_str(), "xlsb" | "xlsx" | "xls") => Ok(("xlsb", true)),
            package::Package::Ods if ext == "ods" => Ok(("ods", true)),
            _ => Err("damaged"),
        };
    }
    if ext == "dbf" {
        return if dbf::looks(bytes) { Ok(("dbf", true)) } else { Err("damaged") };
    }
    if ext == "fods" {
        return if legacy::looks_fods(bytes) { Ok(("fods", true)) } else { Err("damaged") };
    }
    if bytes.starts_with(&CFB) {
        return if ext == "xls" { Ok(("xls", true)) } else { Err("damaged") };
    }
    // text that is a workbook: Excel 2003's XML Spreadsheet, or a web page of tables (both often named .xls)
    if matches!(ext.as_str(), "xls" | "xlsx") {
        if xml2003::looks(bytes) {
            return Ok(("xml2003", false));
        }
        if html::looks(bytes) {
            return Ok(("html", false));
        }
    }
    // text: CSV and TSV, and the many "xls" files that systems export as plain tab- or comma-separated text
    if matches!(ext.as_str(), "csv" | "tsv" | "xls") {
        let head = &bytes[..bytes.len().min(65536)];
        let utf16 = head.starts_with(&[0xFF, 0xFE]) || head.starts_with(&[0xFE, 0xFF]);
        if !utf16 && head.iter().filter(|b| **b == 0).count() > head.len() / 100 + 2 {
            return Err("damaged");
        }
        let tabs = head.iter().filter(|b| **b == b'\t').count();
        let commas = head.iter().filter(|b| **b == b',').count();
        let kind = if ext == "tsv" || (ext == "xls" && tabs >= commas) { "tsv" } else { "csv" };
        return Ok((kind, old_name));
    }
    Err("damaged")
}

fn is_database(ext: &str) -> bool {
    matches!(ext, "sqlite" | "sqlite3" | "db")
}

/// Whether a file's first bytes say it is a SQLite database, without reading the rest.
fn database_at(path: &Path) -> bool {
    use std::io::Read;
    let mut head = [0u8; 16];
    fs::File::open(path).and_then(|mut f| f.read_exact(&mut head)).is_ok() && sqlite::looks(&head)
}

/// A file read from disk and judged: what `open_file` and `compare_open` hold for the page.
struct Loaded {
    path: PathBuf,
    name: String,
    size: u64,
    readonly: bool,
    held: Held,
}

impl Loaded {
    fn answer(&self) -> Opened {
        Opened::Ok {
            dir: self.path.parent().map(|d| d.to_string_lossy().into_owned()).unwrap_or_default(),
            name: self.name.clone(),
            path: self.path.to_string_lossy().into_owned(),
            size: self.size,
            kind: self.held.kind,
            readonly: self.readonly,
        }
    }
}

/// A file beside a web page that the page refers to (the sheets of a workbook saved as a web page are in a folder
/// next to it, `Book_files/sheet001.htm`): `rel` is relative to the page's folder and never leaves it.
fn beside_file(dir: &Path, rel: &str) -> Option<Vec<u8>> {
    let mut path = dir.to_path_buf();
    for part in rel.split('/') {
        if part.is_empty() || part == "." || part == ".." || part.contains([':', '\\']) {
            return None;
        }
        path.push(part);
    }
    // a page's own files are small; anything larger isn't one of them
    if fs::metadata(&path).ok()?.len() > 64 << 20 {
        return None;
    }
    fs::read(&path).ok()
}

/// Reads and judges the file at `path` (with the `password` of an encrypted workbook), and reads it into cells where
/// this side does the reading.
fn load(path: &str, password: Option<&str>) -> Result<Loaded, Opened> {
    let path = std::path::absolute(path).unwrap_or_else(|_| PathBuf::from(path));
    if !path.is_file() {
        return Err(Opened::Missing);
    }
    let name = file_name(&path);
    if !TOOL.allowed_name(&name) {
        return Err(Opened::Refused);
    }
    // a database is read where it is, a table at a time and only so much of each (sqlite.rs), never all into memory
    let database = is_database(&ext_of(&name)) && database_at(&path);
    let Ok(bytes) = (if database { Ok(Vec::new()) } else { fs::read(&path) }) else { return Err(Opened::Damaged) };
    // a workbook with a password is held as the package inside it: the page reads that, and a save locks it again
    let bytes = unlocked(bytes, password)?;
    let judged = if database { Ok(("sqlite", true)) } else { judge(&name, &bytes) };
    let (kind, readonly) = match judged {
        Ok(k) => k,
        Err("locked") => return Err(Opened::Locked),
        Err(_) => return Err(Opened::Damaged),
    };
    let stem = name.rsplit_once('.').map_or(name.as_str(), |(s, _)| s);
    let model = match kind {
        "xls" | "ods" | "xlsb" | "fods" => legacy::workbook(kind, bytes.clone()),
        "html" => {
            let dir = path.parent().map(Path::to_path_buf).unwrap_or_default();
            let beside = move |rel: &str| beside_file(&dir, rel);
            html::workbook(&bytes, stem, &beside)
        }
        "xml2003" => xml2003::workbook(&bytes),
        "dbf" => {
            let memo = dbf::memo_beside(&path).and_then(|m| fs::read(m).ok());
            dbf::workbook(&bytes, memo.as_deref(), stem)
        }
        "sqlite" => sqlite::workbook(&path, sqlite::VIEW),
        _ => Ok(Value::Null),
    };
    let model = match model {
        Ok(Value::Null) => None,
        Ok(m) => Some(Arc::new(m)),
        Err(_) => return Err(Opened::Damaged),
    };
    let size = if database { fs::metadata(&path).map(|m| m.len()).unwrap_or(0) } else { bytes.len() as u64 };
    Ok(Loaded { path, name, size, readonly, held: Held { bytes: Arc::new(bytes), kind, model } })
}

#[tauri::command(async)]
fn open_file(window: WebviewWindow, docs: State<Docs>, path: String, password: Option<String>) -> Opened {
    let loaded = match load(&path, password.as_deref()) {
        Ok(l) => l,
        Err(answer) => return answer,
    };
    // the window went while its file was being read: nothing keeps it
    if window.app_handle().get_webview_window(window.label()).is_none() {
        return Opened::Missing;
    }
    let answer = loaded.answer();
    *lock(&docs.of(window.label()).pending) = Some((loaded.path, loaded.held));
    answer
}

fn held(docs: &Docs, window: &WebviewWindow) -> Option<Held> {
    let doc = docs.get(window.label())?;
    if let Some((_, h)) = lock(&doc.pending).as_ref() {
        return Some(h.clone());
    }
    let open = lock(&doc.open).clone();
    open
}

/// The workbook being opened, as bytes, for the page to read (XLSX, XLSM).
#[tauri::command(async)]
fn sheet_bytes(window: WebviewWindow, docs: State<Docs>) -> tauri::ipc::Response {
    tauri::ipc::Response::new(held(&docs, &window).map(|h| h.bytes.as_ref().clone()).unwrap_or_default())
}

/// The workbook being opened, as cells (XLS, XLSB, ODS, FODS, DBF, SQLite).
#[tauri::command(async)]
fn sheet_model(window: WebviewWindow, docs: State<Docs>) -> Value {
    held(&docs, &window).and_then(|h| h.model).map(|m| m.as_ref().clone()).unwrap_or(Value::Null)
}

/// The text being opened, or the open one read again in another encoding (CSV, TSV).
#[tauri::command(async)]
fn sheet_text(window: WebviewWindow, docs: State<Docs>, enc: Option<String>) -> Option<text::Decoded> {
    held(&docs, &window).map(|h| text::decode(&h.bytes, enc.as_deref()))
}

/// A workbook to compare the open one with: read as `open_file` reads one, and held beside it (one at a time) until
/// `compare_close`. Its contents come as the open file's do: `compare_bytes`, `compare_model`, `compare_text`.
#[tauri::command(async)]
fn compare_open(window: WebviewWindow, docs: State<Docs>, path: String, password: Option<String>) -> Opened {
    let loaded = match load(&path, password.as_deref()) {
        Ok(l) => l,
        Err(answer) => return answer,
    };
    if window.app_handle().get_webview_window(window.label()).is_none() {
        return Opened::Missing;
    }
    let answer = loaded.answer();
    *lock(&docs.of(window.label()).compare) = Some(loaded.held);
    answer
}

fn compared(docs: &Docs, window: &WebviewWindow) -> Option<Held> {
    let doc = docs.get(window.label())?;
    let held = lock(&doc.compare).clone();
    held
}

#[tauri::command(async)]
fn compare_bytes(window: WebviewWindow, docs: State<Docs>) -> tauri::ipc::Response {
    tauri::ipc::Response::new(compared(&docs, &window).map(|h| h.bytes.as_ref().clone()).unwrap_or_default())
}

#[tauri::command(async)]
fn compare_model(window: WebviewWindow, docs: State<Docs>) -> Value {
    compared(&docs, &window).and_then(|h| h.model).map(|m| m.as_ref().clone()).unwrap_or(Value::Null)
}

#[tauri::command(async)]
fn compare_text(window: WebviewWindow, docs: State<Docs>, enc: Option<String>) -> Option<text::Decoded> {
    compared(&docs, &window).map(|h| text::decode(&h.bytes, enc.as_deref()))
}

#[tauri::command(async)]
fn compare_close(window: WebviewWindow, docs: State<Docs>) {
    if let Some(doc) = docs.get(window.label()) {
        *lock(&doc.compare) = None;
    }
}

/// The system's open dialog, for a workbook to compare with: its path, or nothing when it was closed. `label` names
/// the kinds of file in the dialog's filter.
#[tauri::command(async)]
fn compare_pick(window: WebviewWindow, label: String) -> Option<String> {
    #[cfg(target_os = "macos")]
    let path = {
        let _ = &label;
        dotany_base::platform::ask_open(&window, TOOL.extensions, None, dotany_base::platform::Pick::File)
            .into_iter()
            .next()?
    };
    #[cfg(not(target_os = "macos"))]
    let path = rfd::FileDialog::new().set_parent(&window).add_filter(label, TOOL.extensions).pick_file()?;
    Some(path.to_string_lossy().into_owned())
}

/// The kinds of picture a sheet can show (the webview draws them) and a workbook can hold.
const PICTURES: &[&str] = &["png", "jpg", "jpeg", "gif", "bmp", "webp"];
/// Larger pictures are not read: a workbook carries every picture it shows.
const PICTURE_MAX: u64 = 32 * 1024 * 1024;

/// The system's open dialog, for a picture to put on the sheet: its bytes, or nothing (no bytes) when the dialog was
/// closed, the file could not be read, or it is larger than `PICTURE_MAX`. `label` names the kinds of file in the
/// dialog's filter.
#[tauri::command(async)]
fn picture_pick(window: WebviewWindow, label: String) -> tauri::ipc::Response {
    #[cfg(target_os = "macos")]
    let path = {
        let _ = &label;
        dotany_base::platform::ask_open(&window, PICTURES, None, dotany_base::platform::Pick::File).into_iter().next()
    };
    #[cfg(not(target_os = "macos"))]
    let path = rfd::FileDialog::new().set_parent(&window).add_filter(label, PICTURES).pick_file();
    let bytes = path
        .filter(|p| std::fs::metadata(p).map(|m| m.len() <= PICTURE_MAX).unwrap_or(false))
        .and_then(|p| std::fs::read(p).ok())
        .unwrap_or_default();
    tauri::ipc::Response::new(bytes)
}

/// The page has read it: it's the open file now, watched and on the recent list.
#[tauri::command(async)]
fn sheet_opened(window: WebviewWindow, docs: State<Docs>, path: String) {
    let Some(doc) = docs.get(window.label()) else { return };
    let mut pending = lock(&doc.pending);
    if let Some((p, h)) = pending.take() {
        if p.to_string_lossy() == path {
            *lock(&doc.open) = Some(h);
            dotany_base::opened_in(window.app_handle(), window.label(), &p);
        }
    }
}

/// The page couldn't read it: nothing changes.
#[tauri::command(async)]
fn sheet_failed(window: WebviewWindow, docs: State<Docs>) {
    if let Some(doc) = docs.get(window.label()) {
        *lock(&doc.pending) = None;
    }
}

/// A new workbook: nothing on disk yet, nothing to copy from.
#[tauri::command(async)]
fn sheet_new(window: WebviewWindow, docs: State<Docs>) {
    let doc = docs.of(window.label());
    *lock(&doc.pending) = None;
    *lock(&doc.open) = Some(Held { bytes: Arc::new(Vec::new()), kind: "new", model: None });
}

#[derive(Serialize)]
#[serde(tag = "status", rename_all = "lowercase")]
enum Saved {
    Saved { path: String, name: String, size: u64 },
    Nothing,
    Failed { kind: String, detail: String },
}

fn failed(kind: WriteFailure, detail: String) -> Saved {
    let kind =
        serde_json::to_value(&kind).ok().and_then(|v| v.as_str().map(str::to_string)).unwrap_or_else(|| "other".into());
    Saved::Failed { kind, detail }
}

/// Writes `bytes` to `path`; `adopt` then makes the written file the window's own (recent list, open file, watcher). A
/// copy of the filtered and sorted view (`export`) is only written: the window stays on the file it has open.
fn put(path: String, bytes: &[u8], export: bool, adopt: impl FnOnce(&Path)) -> Saved {
    let target = PathBuf::from(&path);
    if let Err(e) = atomic_write(&target, bytes) {
        return failed(e.kind, e.detail);
    }
    if !export {
        adopt(&target);
    }
    Saved::Saved { name: file_name(&target), path, size: bytes.len() as u64 }
}

fn write(window: &WebviewWindow, path: String, bytes: &[u8], export: bool) -> Saved {
    let (app, label) = (window.app_handle(), window.label());
    put(path, bytes, export, |target| {
        dotany_base::saved_in(app, label, target);
        // the window moves to what was written; the watcher with it
        let state = app.state::<Base>();
        if !state.current_in(label).is_some_and(|p| same_file(&p, target)) {
            dotany_base::opened_in(app, label, target);
        }
    })
}

/// XLSX: the parts the page rewrote, over the file it was opened from (`fresh`: a new package, nothing to copy;
/// `export`: a copy of the filtered and sorted view, which is not the open file). `media`: binary parts (pictures),
/// base64 by part name. With a `password` the package is
/// written encrypted (Agile Encryption, AES-256), as Excel writes one; without, as it is.
#[tauri::command(async)]
fn save_xlsx(
    window: WebviewWindow,
    docs: State<Docs>,
    path: String,
    parts: BTreeMap<String, String>,
    remove: Vec<String>,
    fresh: bool,
    export: Option<bool>,
    password: Option<String>,
    media: Option<BTreeMap<String, String>>,
) -> Saved {
    let Some(doc) = docs.get(window.label()) else { return Saved::Nothing };
    let Some(h) = lock(&doc.open).clone() else { return Saved::Nothing };
    let base = if fresh || !matches!(h.kind, "xlsx" | "xlsm") { None } else { Some(h.bytes.as_slice()) };
    let remove: HashSet<String> = remove.into_iter().collect();
    let mut binary = BTreeMap::new();
    for (name, data) in media.unwrap_or_default() {
        let Some(bytes) = base64::decode(&data) else {
            return Saved::Failed { kind: "other".into(), detail: format!("{name}: not base64") };
        };
        binary.insert(name, bytes);
    }
    let built = package::build_with_media(base, &parts, &remove, &binary).and_then(|bytes| {
        match password.filter(|p| !p.is_empty()) {
            Some(p) => dotany_office_lock::lock(&bytes, &p),
            None => Ok(bytes),
        }
    });
    match built {
        Ok(bytes) => write(&window, path, &bytes, export == Some(true)),
        Err(detail) => Saved::Failed { kind: "other".into(), detail },
    }
}

/// CSV, TSV: the text in the encoding asked for. A character that encoding can't hold stops the save. `export`: as for
/// `save_xlsx`.
#[tauri::command(async)]
fn save_text(window: WebviewWindow, path: String, text: String, enc: String, bom: bool, export: Option<bool>) -> Saved {
    match text::encode(&text, &enc, bom) {
        Ok(bytes) => write(&window, path, &bytes, export == Some(true)),
        Err(()) => Saved::Failed { kind: "encoding".into(), detail: enc },
    }
}

// ---------- unsaved work ----------

/// A copy of unsaved work as the page left it: under the program's data folder, `journal/<hash of key>.json`. `key` is
/// the page's name for the work (the file's path, or one of its own for a workbook not saved yet); `mtime` is the
/// file's modification time when the copy was written, so the page can tell whether the file changed since.
#[derive(Serialize, Deserialize)]
struct Journal {
    key: String,
    text: String,
    wrote: u64,
    mtime: Option<u64>,
}

/// How long a copy is kept that nobody came back for.
const JOURNAL_DAYS: u64 = 30;

fn now_ms() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0)
}

/// The modification time of the file `key` names, if it names one.
fn mtime_ms(key: &str) -> Option<u64> {
    let t = fs::metadata(key).ok()?.modified().ok()?;
    t.duration_since(UNIX_EPOCH).ok().map(|d| d.as_millis() as u64)
}

/// FNV-1a: a short, stable file name for any key.
fn fnv64(s: &str) -> u64 {
    s.bytes().fold(0xcbf2_9ce4_8422_2325, |h, b| (h ^ b as u64).wrapping_mul(0x100_0000_01b3))
}

fn journal_path(dir: &Path, key: &str) -> PathBuf {
    dir.join(format!("{:016x}.json", fnv64(key)))
}

fn journal_put(dir: &Path, key: &str, text: String) -> bool {
    let entry = Journal { key: key.to_string(), text, wrote: now_ms(), mtime: mtime_ms(key) };
    let Ok(json) = serde_json::to_vec(&entry) else { return false };
    fs::create_dir_all(dir).is_ok() && atomic_write(&journal_path(dir, key), &json).is_ok()
}

fn journal_load(path: &Path) -> Option<Journal> {
    serde_json::from_slice(&fs::read(path).ok()?).ok()
}

fn journal_get(dir: &Path, key: &str) -> Option<Value> {
    let j = journal_load(&journal_path(dir, key)).filter(|j| j.key == key)?;
    let now = mtime_ms(key);
    Some(serde_json::json!({
        "text": j.text, "wrote": j.wrote, "mtime": now, "then": j.mtime, "changed": now != j.mtime,
    }))
}

fn journal_drop(dir: &Path, key: &str) {
    let _ = fs::remove_file(journal_path(dir, key));
}

/// Every copy kept, oldest first; those older than `JOURNAL_DAYS` go instead.
fn journal_all(dir: &Path, now: u64) -> Vec<Value> {
    let Ok(entries) = fs::read_dir(dir) else { return Vec::new() };
    let mut out = Vec::new();
    for e in entries.flatten() {
        let path = e.path();
        if path.extension().is_none_or(|x| x != "json") {
            continue;
        }
        let Some(j) = journal_load(&path) else {
            let _ = fs::remove_file(&path);
            continue;
        };
        if now.saturating_sub(j.wrote) > JOURNAL_DAYS * 24 * 3600 * 1000 {
            let _ = fs::remove_file(&path);
            continue;
        }
        out.push((
            j.wrote,
            serde_json::json!({ "key": j.key, "wrote": j.wrote, "exists": Path::new(&j.key).is_file() }),
        ));
    }
    out.sort_by_key(|(w, _)| *w);
    out.into_iter().map(|(_, v)| v).collect()
}

fn journal_dir(app: &AppHandle) -> PathBuf {
    app.state::<Base>().data_dir.join("journal")
}

/// Keeps `text` as the unsaved work under `key`, over the copy before it. Whether it was written.
#[tauri::command(async)]
fn journal_write(app: AppHandle, key: String, text: String) -> bool {
    journal_put(&journal_dir(&app), &key, text)
}

/// The copy kept under `key`: `{ text, wrote, mtime, then, changed }` (`changed`: the file was modified after the
/// copy was written), or nothing.
#[tauri::command(async)]
fn journal_read(app: AppHandle, key: String) -> Option<Value> {
    journal_get(&journal_dir(&app), &key)
}

/// The work under `key` was saved or thrown away: its copy goes.
#[tauri::command(async)]
fn journal_clear(app: AppHandle, key: String) {
    journal_drop(&journal_dir(&app), &key);
}

/// Every copy kept: `[{ key, wrote, exists }]`, oldest first (`exists`: `key` is a file that is still there).
#[tauri::command(async)]
fn journal_list(app: AppHandle) -> Vec<Value> {
    journal_all(&journal_dir(&app), now_ms())
}

/// Rename…: a file with companions beside it under its own name would leave them behind under the old one, so it keeps
/// its name: a SQLite database's journal (its write-ahead log holds changes not yet in the file itself), a DBF table's
/// memo file.
fn rename_check(_: &AppHandle, _: &str, from: &Path, _: &Path) -> Result<(), &'static str> {
    let beside = |suffix: &str| {
        let mut p = from.as_os_str().to_owned();
        p.push(suffix);
        Path::new(&p).exists()
    };
    let memo = ["dbt", "fpt", "DBT", "FPT"].iter().any(|e| from.with_extension(e).exists());
    if memo || ["-wal", "-journal", "-shm"].iter().any(|s| beside(s)) {
        return Err("refused");
    }
    Ok(())
}

pub fn run() {
    dotany_base::set_rename_hooks(dotany_base::RenameHooks { check: rename_check, done: |_, _, _, _| {} });
    // the cell menu's Paste and Paste Special
    dotany_base::set_reads_clipboard();
    dotany_base::builder_per_window(&TOOL, FileWindows { forget, extra: dotany_base::no_extra })
        .manage(Docs::default())
        .invoke_handler(dotany_base::handler![
            open_file,
            sheet_bytes,
            sheet_model,
            sheet_text,
            sheet_opened,
            sheet_failed,
            sheet_new,
            save_xlsx,
            save_text,
            compare_open,
            compare_bytes,
            compare_model,
            compare_text,
            compare_pick,
            compare_close,
            picture_pick,
            journal_write,
            journal_read,
            journal_clear,
            journal_list,
            // the name a new comment is signed with: the person signed in to the computer
            crate::author::comment_author,
            // a cell's link to a web page, opened by the system's browser (http and https only)
            dotany_base::commands::open_web_link,
            // the cell menu's Paste on the Mac
            dotany_base::commands::paste_here,
            // the computer's fonts, for the format bar's font menu
            dotany_base::commands::installed_fonts
        ])
        .run_family(tauri::generate_context!())
        .expect("error while running DotAny Sheets");
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The folder of real workbooks the test below reads, where there is one: otherwise that test ends at once.
    fn real_files() -> Option<PathBuf> {
        let dir = Path::new(env!("CARGO_MANIFEST_DIR")).join("../test/files");
        if dir.is_dir() {
            return Some(dir);
        }
        eprintln!("skipped: {} is not here", dir.display());
        None
    }

    /// A copy of the filtered and sorted view is written and nothing else: the window's file, its watcher and the
    /// recent list are what `adopt` changes, and an export never reaches it. A save of the file itself does.
    #[test]
    fn an_export_is_only_written() {
        let dir = std::env::temp_dir().join(format!("dotany-sheets-export-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let (copy, own) = (dir.join("copy.csv"), dir.join("own.csv"));
        let adopted = std::cell::RefCell::new(Vec::<PathBuf>::new());
        let adopt = |p: &Path| adopted.borrow_mut().push(p.to_path_buf());

        let r = put(copy.to_string_lossy().into_owned(), b"a,b\n", true, adopt);
        assert!(matches!(r, Saved::Saved { size: 4, .. }));
        assert_eq!(fs::read(&copy).unwrap(), b"a,b\n", "the copy is on disk");
        assert!(adopted.borrow().is_empty(), "and the program's idea of the open file is untouched");

        let r = put(own.to_string_lossy().into_owned(), b"1,2\n", false, adopt);
        assert!(matches!(r, Saved::Saved { size: 4, .. }));
        assert_eq!(*adopted.borrow(), [own.clone()], "a save of the file itself is the open file now");

        // a write that fails adopts nothing either way
        let missing = dir.join("no-such-folder").join("x.csv");
        let r = put(missing.to_string_lossy().into_owned(), b"x", false, adopt);
        assert!(matches!(r, Saved::Failed { .. }));
        assert_eq!(adopted.borrow().len(), 1);
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn the_bytes_decide_not_the_name() {
        assert_eq!(judge("a.csv", b"a,b\n1,2\n"), Ok(("csv", false)));
        assert_eq!(judge("a.xls", b"a\tb\n1\t2\n"), Ok(("tsv", true)));
        assert_eq!(judge("a.csv", &[0x50, 0x4B, 0x03, 0x04, 0, 0]), Err("damaged"));
        assert_eq!(judge("a.xlsx", b"just text"), Err("damaged"));
        let mut cfb = CFB.to_vec();
        cfb.extend("EncryptionInfo".encode_utf16().flat_map(|u| u.to_le_bytes()));
        assert_eq!(judge("a.xlsx", &cfb), Err("damaged"), "the name of encryption with nothing behind it");
        assert_eq!(judge("a.xls", &CFB), Ok(("xls", true)));
        // text that is a workbook, under a workbook's name: read, and editable (it is saved as XLSX)
        let page = b"<html xmlns:x=\"urn:schemas-microsoft-com:office:excel\"><body><table><tr><td>1</td></tr></table>";
        assert_eq!(judge("a.xls", page), Ok(("html", false)));
        assert_eq!(judge("a.xlsx", page), Ok(("html", false)));
        let xml = b"<?xml version=\"1.0\"?><?mso-application progid=\"Excel.Sheet\"?><Workbook \
            xmlns=\"urn:schemas-microsoft-com:office:spreadsheet\"><Worksheet ss:Name=\"A\"/></Workbook>";
        assert_eq!(judge("a.xls", xml), Ok(("xml2003", false)));
        // under another name they are still what the name says
        assert_eq!(judge("a.csv", page), Ok(("csv", false)));
    }

    #[test]
    fn a_page_reads_only_beside_itself() {
        let dir = std::env::temp_dir().join(format!("dotany-sheets-beside-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(dir.join("Book_files")).unwrap();
        fs::write(dir.join("Book_files").join("sheet001.htm"), b"x").unwrap();
        assert_eq!(beside_file(&dir, "Book_files/sheet001.htm").as_deref(), Some(&b"x"[..]));
        for bad in ["../secret", "Book_files/../../x", "C:/Windows/win.ini", "", "a//b"] {
            assert!(beside_file(&dir, bad).is_none(), "{bad}");
        }
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn unsaved_work_is_kept_until_cleared() {
        let dir = std::env::temp_dir().join(format!("dotany-sheets-journal-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        let file = std::env::temp_dir().join(format!("dotany-sheets-journal-{}.csv", std::process::id()));
        fs::write(&file, b"a\n").unwrap();
        let key = file.to_string_lossy().into_owned();
        assert!(journal_put(&dir, &key, "work".into()));
        let got = journal_get(&dir, &key).unwrap();
        assert_eq!(got["text"], "work");
        assert_eq!(got["changed"], false);
        assert!(journal_put(&dir, "untitled-1", "new".into()));
        let all = journal_all(&dir, now_ms());
        assert_eq!(all.len(), 2);
        assert!(all.iter().any(|e| e["key"] == "untitled-1" && e["exists"] == false));
        // a month and more later, nobody came back for them
        assert!(journal_all(&dir, now_ms() + (JOURNAL_DAYS + 1) * 24 * 3600 * 1000).is_empty());
        assert!(journal_get(&dir, &key).is_none());
        assert!(journal_put(&dir, &key, "again".into()));
        journal_drop(&dir, &key);
        assert!(journal_get(&dir, &key).is_none());
        let _ = fs::remove_dir_all(&dir);
        let _ = fs::remove_file(&file);
    }

    #[test]
    fn a_workbook_with_a_password_opens_with_it() {
        let package = b"PK\x03\x04 the workbook".to_vec();
        let locked = dotany_office_lock::lock(&package, "pw").unwrap();
        assert_eq!(judge("a.xlsx", &locked), Err("locked"), "never read as anything else while still locked");
        assert!(matches!(unlocked(locked.clone(), None), Err(Opened::Password { wrong: false })));
        assert!(matches!(unlocked(locked.clone(), Some("PW")), Err(Opened::Password { wrong: true })));
        assert_eq!(unlocked(locked, Some("pw")).ok(), Some(package));
        assert_eq!(unlocked(b"a,b\n".to_vec(), None).ok(), Some(b"a,b\n".to_vec()));
    }

    #[test]
    fn new_formats_by_their_bytes() {
        let Some(files) = real_files() else { return };
        let read = |n: &str| fs::read(files.join(n)).unwrap();
        assert_eq!(judge("a.xlsb", &read("excel-binary.xlsb")), Ok(("xlsb", true)));
        assert_eq!(judge("a.fods", &read("excel-saved.fods")), Ok(("fods", true)));
        assert_eq!(judge("a.dbf", &read("dbase-gbk.dbf")), Ok(("dbf", true)));
        for n in ["a.sqlite", "a.sqlite3", "a.db"] {
            assert_eq!(judge(n, &read("sqlite-shop.sqlite")), Ok(("sqlite", true)), "{n}");
        }
        // under another name they are what the name says, and that isn't what they are
        assert_eq!(judge("a.xlsx", &read("sqlite-shop.sqlite")), Err("damaged"));
        assert_eq!(judge("a.ods", &read("excel-binary.xlsb")), Err("damaged"));
        assert_eq!(judge("a.dbf", b"a,b\n1,2\n"), Err("damaged"));
        assert_eq!(judge("a.fods", b"<html></html>"), Err("damaged"));
        // Thumbs.db is a compound file, not a database
        assert_eq!(judge("Thumbs.db", &CFB), Err("damaged"));
        assert!(database_at(&files.join("sqlite-shop.sqlite")));
        assert!(!database_at(&files.join("dbase-gbk.dbf")));
    }
}
