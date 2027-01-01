//! The Tauri side of DotAny Text: windows, one open document per window, and the commands the page calls. The window
//! itself, settings and recent files, the watcher, fonts, atomic saves and the platform layer are dotany-base. Text is
//! the one program of the family with several windows in one process, so it keeps each window's document itself and
//! tells the family only what it opened and saved (`dotany_base::remember_recent`). Word files (`docx`) and the doc, rtf
//! and odt it only reads (`import`) are dotany-words' (`shared/words`), which the hub's converter uses too.

use crate::art;
use crate::document::{self, Eol, EolStyle, Loaded, Overrides};
use crate::encoding::{self, TextEncoding};
use crate::long::{FindHit, Level, Line, LongDoc};
use dotany_base::RunFamily;
use dotany_base::atomic::{WriteFailure, atomic_write};
use dotany_base::print_pdf;
use dotany_base::watcher::{self, FileWatch};
use dotany_base::{Base, PerWindow, Tool, WindowSpec, lock, platform};
use dotany_words::docx::{self, Block, Docx};
use dotany_words::import;
use serde::Serialize;
use std::collections::HashMap;
use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::SystemTime;
use tauri::{AppHandle, Emitter, Manager, State, WebviewWindow, WindowEvent};

fn any_bytes(_: &Path) -> bool {
    true
}

fn nothing_to_drop(_: &AppHandle) {}

/// What makes Text itself, for the family. Text answers opening, its dialogs and closing a file per window, itself.
pub static TOOL: Tool = Tool {
    name: "DotAny Text",
    folder: "Text",
    data_env: "DOTANY_TEXT_DATA",
    user_dir: "Documents",
    opens_files: true,
    extensions: &[],
    sniff: any_bytes,
    size: (1120.0, 780.0),
    min_size: (480.0, 420.0),
    on_close: nothing_to_drop,
};

/// Above this a file only opens in the long scroll.
pub const SIZE_LIMIT: u64 = 20 * 1024 * 1024;
const SAMPLE: u64 = 4 * 1024 * 1024;

type Meta = (u64, Option<SystemTime>);

#[derive(Default)]
struct Doc {
    path: Option<PathBuf>,
    loaded: Option<Loaded>,
    long: Option<Arc<LongDoc>>,
    docx: Option<Docx>,
    /// The Word file's password, when it has one: `docx` holds the package inside, and a save locks it again.
    password: Option<String>,
    /// A doc, rtf or odt file's own bytes: shown through `docx`, never written.
    source: Option<Vec<u8>>,
    baseline: Option<Meta>,
    /// Told the page about an outside change and have not heard back yet.
    announced: Option<Meta>,
    must_write: bool,
    watch: Option<FileWatch>,
}

struct AppState {
    /// Each window's document, by the window's label (the family's `PerWindow`, as a tool with a file per window keeps
    /// its own state). Text keeps where the file is and the watcher itself (`Doc`), not in the family's table.
    docs: PerWindow<Mutex<Doc>>,
    seq: AtomicU64,
}

impl AppState {
    fn doc(&self, label: &str) -> Arc<Mutex<Doc>> {
        self.docs.of(label)
    }
}

fn meta_of(path: &Path) -> Option<Meta> {
    fs::metadata(path).ok().map(|m| (m.len(), m.modified().ok()))
}

// ---------- what a command sends back ----------

#[derive(Serialize)]
#[serde(tag = "status", rename_all = "lowercase")]
enum Opened {
    Text {
        path: String,
        name: String,
        text: String,
        encoding: String,
        certain: bool,
        lossy: bool,
        eol: String,
        size: u64,
    },
    Long {
        path: String,
        name: String,
        encoding: String,
        certain: bool,
        eol: String,
        size: u64,
        large: bool,
    },
    Docx {
        path: String,
        name: String,
        size: u64,
        #[serde(flatten)]
        doc: docx::Opened,
        /// The font set for new documents, when this one was to be made in it and it isn't installed.
        #[serde(skip_serializing_if = "Option::is_none")]
        missing_font: Option<String>,
    },
    /// DOS text art (.nfo, .diz, .ans), read from code page 437: shown, never written back (`art`).
    Art {
        path: String,
        name: String,
        text: String,
        /// "nfo" or "ans"
        kind: String,
        size: u64,
    },
    Binary,
    /// A format Text reads, but this file can't be read: damaged, or not what its name says.
    Damaged,
    /// A Word file with a password (ECMA-376 Agile or Standard Encryption): asked for, then `wrong` until it opens it.
    Password {
        wrong: bool,
    },
    /// A Word file encrypted some other way (a certificate in place of a password, an unknown cipher).
    Encrypted,
    Missing,
    Failed {
        detail: String,
    },
}

#[derive(Serialize)]
#[serde(tag = "status", rename_all = "lowercase")]
enum Saved {
    Saved { path: String, name: String, encoding: String, eol: String },
    Nochange { path: String, name: String, encoding: String, eol: String },
    Unmappable { chars: Vec<String>, encoding: String },
    Conflict { deleted: bool },
    Exists,
    Copied,
    Exported,
    Nopath,
    Written { path: String, name: String, assigned: Vec<(u32, u32)> },
    Unchanged { path: String, name: String },
    Failed { kind: WriteFailure, detail: String },
}

fn file_name(path: &Path) -> String {
    path.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default()
}

// ---------- opening ----------

fn is_log(path: &Path) -> bool {
    path.extension().map(|e| e.eq_ignore_ascii_case("log")).unwrap_or(false)
}

fn is_word(path: &Path) -> bool {
    path.extension().map(|e| e.eq_ignore_ascii_case("docx")).unwrap_or(false)
}

/// doc, rtf and odt: opened read-only; a change is saved as a new Word file.
fn read_only_format(path: &Path) -> Option<String> {
    let ext = path.extension()?.to_string_lossy().to_lowercase();
    import::is_read_only_format(&ext).then_some(ext)
}

fn start_watch(app: &AppHandle, label: &str, path: &Path) -> Option<FileWatch> {
    let (app, label) = (app.clone(), label.to_string());
    watcher::watch(path, move || file_touched(&app, &label))
}

fn scan_long(app: &AppHandle, label: &str, doc: Arc<LongDoc>) {
    let (app, label) = (app.clone(), label.to_string());
    std::thread::spawn(move || {
        let _ = doc.scan(|p| {
            let _ = app.emit_to(label.as_str(), "long-progress", p);
        });
    });
}

fn read_head(path: &Path, len: u64) -> std::io::Result<Vec<u8>> {
    let mut buf = Vec::new();
    fs::File::open(path)?.take(len).read_to_end(&mut buf)?;
    Ok(buf)
}

/// A Word file with a password, opened with the one given: its package, or what to answer instead.
fn unlocked(bytes: Vec<u8>, password: Option<&str>) -> Result<Vec<u8>, Opened> {
    if !dotany_office_lock::is_locked(&bytes) {
        return Ok(bytes);
    }
    let Some(password) = password else { return Err(Opened::Password { wrong: false }) };
    dotany_office_lock::unlock(&bytes, password).map_err(|e| match e {
        dotany_office_lock::Error::Password => Opened::Password { wrong: true },
        dotany_office_lock::Error::Unsupported => Opened::Encrypted,
        dotany_office_lock::Error::Damaged => Opened::Damaged,
    })
}

/// The bytes a Word document is written as: locked with its password when it has one.
fn word_bytes<'a>(bytes: &'a [u8], password: Option<&str>, locked: &'a mut Vec<u8>) -> Result<&'a [u8], String> {
    match password.filter(|p| !p.is_empty()) {
        Some(p) => {
            *locked = dotany_office_lock::lock(bytes, p)?;
            Ok(locked.as_slice())
        }
        None => Ok(bytes),
    }
}

fn open_into(app: &AppHandle, state: &AppState, label: &str, path: PathBuf, password: Option<&str>) -> Opened {
    let Ok(meta) = fs::metadata(&path) else { return Opened::Missing };
    if !meta.is_file() {
        return Opened::Missing;
    }
    let size = meta.len();
    let path_text = path.to_string_lossy().into_owned();
    let name = file_name(&path);
    let reply;
    let mut new_doc =
        Doc { path: Some(path.clone()), baseline: Some((size, meta.modified().ok())), ..Default::default() };
    if is_word(&path) {
        let bytes = match fs::read(&path) {
            Ok(b) => b,
            Err(e) => return Opened::Failed { detail: e.to_string() },
        };
        let locked = dotany_office_lock::is_locked(&bytes);
        let bytes = match unlocked(bytes, password) {
            Ok(b) => b,
            Err(answer) => return answer,
        };
        if locked {
            new_doc.password = password.map(str::to_string);
        }
        // an empty file, as Explorer's New > Word document makes, is a blank document; it's written as a whole one when saved
        let mut missing_font = None;
        let opened = if bytes.is_empty() {
            blank_word(app).map(|(word, doc, missing)| {
                missing_font = missing;
                (word, doc)
            })
        } else {
            docx::open(bytes).map_err(|_| String::new())
        };
        let Ok((word, doc)) = opened else { return Opened::Damaged };
        new_doc.docx = Some(word);
        reply = Opened::Docx { path: path_text.clone(), name, size, doc, missing_font };
    } else if let Some(ext) = read_only_format(&path) {
        let bytes = match fs::read(&path) {
            Ok(b) => b,
            Err(e) => return Opened::Failed { detail: e.to_string() },
        };
        let Some((word, doc)) = import::open(&bytes, &ext) else {
            return if import::is_unsupported_kind(&bytes) { Opened::Binary } else { Opened::Damaged };
        };
        new_doc.docx = Some(word);
        new_doc.source = Some(bytes);
        reply = Opened::Docx { path: path_text.clone(), name, size, doc, missing_font: None };
    } else if let Some(kind) = art::kind_of(&path).filter(|_| size <= SIZE_LIMIT) {
        let bytes = match fs::read(&path) {
            Ok(b) => b,
            Err(e) => return Opened::Failed { detail: e.to_string() },
        };
        reply = Opened::Art {
            path: path_text.clone(),
            name,
            text: art::decode(&bytes, kind),
            kind: kind.to_string(),
            size,
        };
    } else if size > SIZE_LIMIT || is_log(&path) {
        let head = match read_head(&path, SAMPLE) {
            Ok(h) => h,
            Err(e) => return Opened::Failed { detail: e.to_string() },
        };
        let Some(found) = encoding::detect(&head, size <= SAMPLE) else { return Opened::Binary };
        let (raw, _) = encoding::decode(&head, found.encoding);
        let long = LongDoc::new(&path, found.encoding, size);
        new_doc.long = Some(long.clone());
        reply = Opened::Long {
            path: path_text.clone(),
            name,
            encoding: found.encoding.label(),
            certain: found.certain,
            eol: document::eol_style(&raw).label().to_string(),
            size,
            large: size > SIZE_LIMIT,
        };
        scan_long(app, label, long);
    } else {
        let bytes = match fs::read(&path) {
            Ok(b) => b,
            Err(e) => return Opened::Failed { detail: e.to_string() },
        };
        let Some(mut loaded) = document::load(bytes) else { return Opened::Binary };
        let text = std::mem::take(&mut loaded.text);
        reply = Opened::Text {
            path: path_text.clone(),
            name,
            text,
            encoding: loaded.encoding.label(),
            certain: loaded.certain,
            lossy: loaded.lossy,
            eol: loaded.eol.label().to_string(),
            size,
        };
        new_doc.loaded = Some(loaded);
    }
    new_doc.watch = start_watch(app, label, &path);
    let slot = state.doc(label);
    let mut doc = lock(&slot);
    if let Some(old) = &doc.long {
        old.stop();
    }
    *doc = new_doc;
    drop(doc);
    remember(app, state, &path_text);
    reply
}

/// First on the family's recent list (DotAny's Recent too) and on Text's own; every window hears it.
fn remember(app: &AppHandle, _state: &AppState, path: &str) {
    dotany_base::remember_recent(app, Path::new(path));
}

#[tauri::command(async)]
fn open_path(
    app: AppHandle,
    window: WebviewWindow,
    state: State<AppState>,
    path: String,
    password: Option<String>,
) -> Opened {
    let path = std::path::absolute(&path).unwrap_or_else(|_| PathBuf::from(&path));
    open_into(&app, &state, window.label(), path, password.as_deref())
}

/// The open dialog, with no filter: Text opens any file that is text. It starts where this window's file is.
#[tauri::command(async)]
fn pick_open(window: WebviewWindow, state: State<AppState>, base: State<Base>) -> Option<String> {
    // the Mac: the family's open panel, as the window's sheet like every other tool's (and a test's answer in its place)
    #[cfg(target_os = "macos")]
    {
        let (tx, rx) = std::sync::mpsc::channel();
        dotany_base::platform::open_panel(Some(&window), &[], start_folder(&state, &base, window.label()), move |p| {
            let _ = tx.send(p);
        });
        rx.recv().ok().flatten().map(|p| p.to_string_lossy().into_owned())
    }
    #[cfg(not(target_os = "macos"))]
    {
        let mut dialog = rfd::FileDialog::new().set_parent(&window);
        if let Some(dir) = start_folder(&state, &base, window.label()) {
            dialog = dialog.set_directory(dir);
        }
        dialog.pick_file().map(|p| p.to_string_lossy().into_owned())
    }
}

/// The open dialog with several files chosen at once (on the Mac the panel takes one, as `pick_open`).
#[tauri::command(async)]
fn pick_open_many(window: WebviewWindow, state: State<AppState>, base: State<Base>) -> Vec<String> {
    #[cfg(target_os = "macos")]
    {
        pick_open(window, state, base).into_iter().collect()
    }
    #[cfg(not(target_os = "macos"))]
    {
        let mut dialog = rfd::FileDialog::new().set_parent(&window);
        if let Some(dir) = start_folder(&state, &base, window.label()) {
            dialog = dialog.set_directory(dir);
        }
        dialog.pick_files().unwrap_or_default().into_iter().map(|p| p.to_string_lossy().into_owned()).collect()
    }
}

fn start_folder(state: &AppState, base: &Base, label: &str) -> Option<PathBuf> {
    if let Some(p) = lock(&state.doc(label)).path.clone() {
        return p.parent().map(Path::to_path_buf);
    }
    base.recents().first().and_then(|p| Path::new(p).parent().map(Path::to_path_buf))
}

/// Where Save As starts: this window's file's folder, else the last file's folder, else Documents.
#[tauri::command(async)]
fn default_folder(window: WebviewWindow, state: State<AppState>, base: State<Base>) -> String {
    if let Some(dir) = start_folder(&state, &base, window.label()).filter(|d| d.is_dir()) {
        return dir.to_string_lossy().into_owned();
    }
    platform::user_dir(TOOL.user_dir).to_string_lossy().into_owned()
}

/// A blank document that exists nowhere yet.
#[tauri::command]
fn new_document(window: WebviewWindow, state: State<AppState>) {
    let slot = state.doc(window.label());
    let mut doc = lock(&slot);
    if let Some(old) = &doc.long {
        old.stop();
    }
    *doc = Doc { loaded: Some(document::fresh_document()), ..Default::default() };
}

#[tauri::command]
fn close_document(window: WebviewWindow, state: State<AppState>) {
    let slot = state.doc(window.label());
    let mut doc = lock(&slot);
    if let Some(old) = &doc.long {
        old.stop();
    }
    *doc = Doc::default();
}

// ---------- reading again: another encoding, or the new version ----------

#[derive(Serialize)]
struct Redecoded {
    text: String,
    encoding: String,
    lossy: bool,
    eol: String,
}

/// Always decodes the original bytes, so trying a wrong encoding costs nothing.
#[tauri::command(async)]
fn reopen_as(
    app: AppHandle,
    window: WebviewWindow,
    state: State<AppState>,
    label: String,
) -> Result<Option<Redecoded>, String> {
    let enc = TextEncoding::from_label(&label).ok_or("unknown encoding")?;
    let slot = state.doc(window.label());
    let mut doc = lock(&slot);
    if let Some(old) = doc.long.clone() {
        old.stop();
        let path = old.path.clone();
        let size = fs::metadata(&path).map(|m| m.len()).unwrap_or(0);
        let long = LongDoc::new(&path, enc, size);
        doc.long = Some(long.clone());
        scan_long(&app, window.label(), long);
        return Ok(None);
    }
    let old = doc.loaded.as_ref().ok_or("nothing open")?;
    let mut loaded = document::read_as(old.bytes.clone(), enc, false);
    let text = std::mem::take(&mut loaded.text);
    let reply = Redecoded { text, encoding: enc.label(), lossy: loaded.lossy, eol: loaded.eol.label().to_string() };
    doc.loaded = Some(loaded);
    Ok(Some(reply))
}

#[tauri::command(async)]
fn reload_document(app: AppHandle, window: WebviewWindow, state: State<AppState>) -> Opened {
    // read again with the password it was opened with
    let (path, password) = {
        let slot = state.doc(window.label());
        let doc = lock(&slot);
        (doc.path.clone(), doc.password.clone())
    };
    match path {
        Some(p) => open_into(&app, &state, window.label(), p, password.as_deref()),
        None => Opened::Missing,
    }
}

/// "Keep mine": what is on disk now is accepted as the thing we will overwrite.
#[tauri::command(async)]
fn keep_mine(window: WebviewWindow, state: State<AppState>) {
    let slot = state.doc(window.label());
    let mut doc = lock(&slot);
    doc.baseline = doc.path.as_deref().and_then(meta_of);
    doc.announced = None;
    // an unchanged-looking save must still write, because the disk now holds someone else's text
    doc.must_write = true;
}

/// Rename…: the window's file renamed where it is, to `name` (its whole name). Text keeps the file and its watcher
/// itself, so it renames here, with the family's checks (`dotany_base::rename_target`), and the recent lists follow. A
/// long file is read by its path a stretch at a time as it scrolls, so it keeps its name while it is open.
#[tauri::command(async)]
fn rename_document(window: WebviewWindow, state: State<AppState>, name: String) -> Result<String, String> {
    let (app, label) = (window.app_handle(), window.label());
    let slot = state.doc(label);
    let from = {
        let doc = lock(&slot);
        match (&doc.path, &doc.long) {
            (Some(p), None) => p.clone(),
            _ => return Err("refused".into()),
        }
    };
    let to = dotany_base::rename_target(&from, &name).map_err(str::to_string)?;
    if to == from {
        return Ok(to.to_string_lossy().into_owned());
    }
    // watched under the new name from the moment it has it: the old watcher's look waits for the lock held across the
    // rename, then finds the file under the new name, unchanged. A watcher stops outside the lock (its look takes it).
    let mut watch = start_watch(app, label, &to);
    let done = {
        let mut doc = lock(&slot);
        if doc.path.as_deref() != Some(from.as_path()) {
            Err("refused")
        } else if let Err(e) = fs::rename(&from, &to) {
            Err(dotany_base::rename_failed(&e))
        } else {
            doc.path = Some(to.clone());
            Ok(std::mem::replace(&mut doc.watch, watch.take()))
        }
    };
    // the new watcher, when the rename failed
    drop(watch);
    match done {
        Ok(old) => drop(old),
        Err(e) => return Err(e.into()),
    }
    dotany_base::renamed_recent(app, &from, &to);
    Ok(to.to_string_lossy().into_owned())
}

// ---------- another program changed the file ----------

fn file_touched(app: &AppHandle, label: &str) {
    let state = app.state::<AppState>();
    let slot = state.doc(label);
    let mut doc = lock(&slot);
    let Some(path) = doc.path.clone() else { return };
    let now = meta_of(&path);
    if now == doc.baseline || (now.is_some() && now == doc.announced) {
        return;
    }
    if let Some(long) = doc.long.clone() {
        let Some((size, _)) = now else { return };
        doc.baseline = now;
        if size >= long.progress().scanned {
            // a growing log: read the new part
            scan_long(app, label, long);
            let _ = app.emit_to(label, "long-grew", ());
        } else {
            long.stop();
            let fresh = LongDoc::new(&path, long.encoding(), size);
            doc.long = Some(fresh.clone());
            scan_long(app, label, fresh);
            let _ = app.emit_to(label, "long-reset", ());
        }
        return;
    }
    let known = doc.loaded.as_ref().map(|l| &l.bytes).or(doc.source.as_ref()).or(doc.docx.as_ref().map(|w| &w.bytes));
    if let (Some(_), Some(known)) = (now, known) {
        // touched but not changed
        if fs::read(&path).map(|b| &b == known).unwrap_or(false) {
            doc.baseline = now;
            doc.announced = None;
            return;
        }
    }
    if doc.announced.is_some() && now.is_none() {
        return;
    }
    doc.announced = now.or(Some((0, None)));
    let _ = app.emit_to(label, "file-changed", now.is_none());
}

// ---------- saving ----------

fn saved_reply(doc: &Doc, changed: bool) -> Saved {
    let path = doc.path.as_deref().unwrap_or(Path::new(""));
    let loaded = doc.loaded.as_ref();
    let (path, name, encoding, eol) = (
        path.to_string_lossy().into_owned(),
        file_name(path),
        loaded.map(|l| l.encoding.label()).unwrap_or_default(),
        loaded.map(|l| l.eol.label().to_string()).unwrap_or_default(),
    );
    if changed { Saved::Saved { path, name, encoding, eol } } else { Saved::Nochange { path, name, encoding, eol } }
}

fn overrides(encoding: Option<String>, eol: Option<String>) -> Overrides {
    Overrides {
        encoding: encoding.as_deref().and_then(TextEncoding::from_label),
        eol: eol.as_deref().and_then(Eol::from_label),
    }
}

fn after_write(doc: &mut Doc, path: &Path, bytes: Vec<u8>, over: Overrides) {
    let enc = over.encoding.or(doc.loaded.as_ref().map(|l| l.encoding)).unwrap_or(TextEncoding::UTF8);
    let mut fresh = document::read_as(bytes, enc, true);
    fresh.text = String::new();
    if let EolStyle::None = fresh.eol {
        if let Some(old) = doc.loaded.as_ref() {
            fresh.eol = old.eol;
        }
    }
    doc.loaded = Some(fresh);
    doc.baseline = meta_of(path);
    doc.announced = None;
    doc.must_write = false;
}

#[tauri::command(async)]
fn save_document(
    window: WebviewWindow,
    state: State<AppState>,
    text: String,
    encoding: Option<String>,
    eol: Option<String>,
) -> Saved {
    let slot = state.doc(window.label());
    let mut doc = lock(&slot);
    let Some(path) = doc.path.clone() else { return Saved::Nopath };
    let Some(loaded) = doc.loaded.as_ref() else { return Saved::Nopath };
    let over = overrides(encoding, eol);
    let bytes = match document::render(loaded, &text, over) {
        Ok(b) => b,
        Err(chars) => {
            return Saved::Unmappable {
                chars: chars.into_iter().map(String::from).collect(),
                encoding: over.encoding.unwrap_or(loaded.encoding).label(),
            };
        }
    };
    let disk = meta_of(&path);
    if disk != doc.baseline {
        let same = fs::read(&path).map(|b| b == loaded.bytes).unwrap_or(false);
        if !same {
            return Saved::Conflict { deleted: disk.is_none() };
        }
    }
    if disk.is_some() && bytes == loaded.bytes && !doc.must_write {
        // nothing would change: the disk is not touched at all
        return saved_reply(&doc, false);
    }
    match atomic_write(&path, &bytes) {
        Ok(()) => {
            after_write(&mut doc, &path, bytes, over);
            saved_reply(&doc, true)
        }
        Err(e) => Saved::Failed { kind: e.kind, detail: e.detail },
    }
}

#[tauri::command(async)]
#[allow(clippy::too_many_arguments)]
fn save_document_as(
    app: AppHandle,
    window: WebviewWindow,
    state: State<AppState>,
    path: String,
    text: String,
    overwrite: bool,
    encoding: Option<String>,
    eol: Option<String>,
) -> Saved {
    let target = PathBuf::from(&path);
    let slot = state.doc(window.label());
    let mut doc = lock(&slot);
    let is_same = doc.path.as_deref().map(|p| same_file(p, &target)).unwrap_or(false);
    if target.exists() && !overwrite && !is_same {
        return Saved::Exists;
    }
    let Some(loaded) = doc.loaded.as_ref() else { return Saved::Nopath };
    let over = overrides(encoding, eol);
    let bytes = match document::render(loaded, &text, over) {
        Ok(b) => b,
        Err(chars) => {
            return Saved::Unmappable {
                chars: chars.into_iter().map(String::from).collect(),
                encoding: over.encoding.unwrap_or(loaded.encoding).label(),
            };
        }
    };
    if let Err(e) = atomic_write(&target, &bytes) {
        return Saved::Failed { kind: e.kind, detail: e.detail };
    }
    doc.path = Some(target.clone());
    after_write(&mut doc, &target, bytes, over);
    doc.watch = start_watch(&app, window.label(), &target);
    let reply = saved_reply(&doc, true);
    drop(doc);
    remember(&app, &state, &path);
    reply
}

fn same_file(a: &Path, b: &Path) -> bool {
    match (fs::canonicalize(a), fs::canonicalize(b)) {
        (Ok(x), Ok(y)) => x == y,
        _ => false,
    }
}

// ---------- Word ----------

/// The setting that names the font new Word documents are set in, as `installed_fonts` names it.
const NEW_FONT: &str = "dotany-doc-font";

/// What new documents are set in, looked up among the computer's fonts: a font with Chinese, Japanese or Korean
/// characters sets everything, another only the letters. One that isn't installed any more isn't written into the
/// document, which would name a font nobody sees: the document is made in the usual fonts and the name is answered, so
/// the page can say so. The setting stays, and holds again once the font is back.
fn new_font(name: Option<&str>, installed: &[dotany_base::sysfonts::Listed]) -> (docx::Font, Option<String>) {
    let Some(name) = name.map(str::trim).filter(|n| !n.is_empty()) else { return Default::default() };
    match installed.iter().find(|f| f.name.eq_ignore_ascii_case(name)) {
        Some(f) => (docx::Font { latin: Some(f.name.clone()), east: f.cjk.then(|| f.name.clone()) }, None),
        // no fonts at all is a list that couldn't be read, not fonts that were removed
        None if installed.is_empty() => Default::default(),
        None => (docx::Font::default(), Some(name.to_string())),
    }
}

/// A blank Word document in the font set for new ones, and that font's name when it isn't installed.
fn blank_word(app: &AppHandle) -> Result<(Docx, docx::Opened, Option<String>), String> {
    let name = lock(&app.state::<Base>().settings).values.get(NEW_FONT).cloned();
    // the fonts are looked at only when one is set
    let installed = match &name {
        Some(_) => std::panic::catch_unwind(dotany_base::sysfonts::listing).unwrap_or_default(),
        None => Vec::new(),
    };
    let (font, missing) = new_font(name.as_deref(), &installed);
    let (word, opened) =
        if font == docx::Font::default() { docx::blank() } else { docx::blank_in(&font).or_else(|_| docx::blank()) }?;
    Ok((word, opened, missing))
}

#[derive(Serialize)]
struct NewWord {
    #[serde(flatten)]
    doc: docx::Opened,
    #[serde(skip_serializing_if = "Option::is_none")]
    missing_font: Option<String>,
}

#[tauri::command(async)]
fn new_word_document(app: AppHandle, window: WebviewWindow, state: State<AppState>) -> Result<NewWord, String> {
    let (word, opened, missing_font) = blank_word(&app)?;
    let slot = state.doc(window.label());
    let mut doc = lock(&slot);
    if let Some(old) = &doc.long {
        old.stop();
    }
    *doc = Doc { docx: Some(word), ..Default::default() };
    Ok(NewWord { doc: opened, missing_font })
}

#[tauri::command(async)]
fn save_word(
    window: WebviewWindow,
    state: State<AppState>,
    blocks: Vec<Block>,
    comments: Option<Vec<docx::CommentIn>>,
    header: Option<docx::MarginIn>,
    footer: Option<docx::MarginIn>,
) -> Saved {
    let slot = state.doc(window.label());
    let mut doc = lock(&slot);
    let Some(path) = doc.path.clone() else { return Saved::Nopath };
    let Some(word) = doc.docx.as_ref() else { return Saved::Nopath };
    if word.read_only.is_some() {
        return Saved::Failed { kind: WriteFailure::Other, detail: "read only".into() };
    }
    let disk = meta_of(&path);
    if disk != doc.baseline {
        // a file with a password is the same when its package is
        let same = fs::read(&path)
            .map(|b| match &doc.password {
                Some(p) => dotany_office_lock::unlock(&b, p).is_ok_and(|b| b == word.bytes),
                None => b == word.bytes,
            })
            .unwrap_or(false);
        if !same {
            return Saved::Conflict { deleted: disk.is_none() };
        }
    }
    let base = path.parent().map(Path::to_path_buf);
    let done = match word.prepare_all(&blocks, comments.as_deref(), header.as_ref(), footer.as_ref(), base.as_deref()) {
        Ok(d) => d,
        Err(e) => return Saved::Failed { kind: WriteFailure::Other, detail: e },
    };
    let name = file_name(&path);
    let text = path.to_string_lossy().into_owned();
    if !done.changed && disk.is_some() && !doc.must_write {
        // nothing would change: the disk is not touched at all
        doc.docx = Some(done.next);
        return Saved::Unchanged { path: text, name };
    }
    let mut locked = Vec::new();
    let bytes = match word_bytes(&done.next.bytes, doc.password.as_deref(), &mut locked) {
        Ok(b) => b,
        Err(e) => return Saved::Failed { kind: WriteFailure::Other, detail: e },
    };
    match atomic_write(&path, bytes) {
        Ok(()) => {
            doc.docx = Some(done.next);
            doc.baseline = meta_of(&path);
            doc.announced = None;
            doc.must_write = false;
            Saved::Written { path: text, name, assigned: done.assigned }
        }
        Err(e) => Saved::Failed { kind: e.kind, detail: e.detail },
    }
}

/// Whether a structure in a Word file can be drawn in DotAny Molecule here: Molecule is installed beside Text.
#[tauri::command]
fn structure_tool() -> bool {
    crate::structures::molecule().is_some()
}

/// Hands a structure to DotAny Molecule (`structures`). `lid` names a locked object of the file; `data` is one drawn
/// anew since (base64 CDX), which wins; neither is a new structure. `title` names the document when it has no file yet.
/// Returns the hand-off's key, or "missing" when Molecule is not installed.
#[tauri::command(async)]
fn start_structure(
    app: AppHandle,
    window: WebviewWindow,
    state: State<AppState>,
    lid: Option<u32>,
    data: Option<String>,
    title: String,
) -> Result<String, String> {
    let (cdx, from) = {
        let slot = state.doc(window.label());
        let doc = lock(&slot);
        let cdx = match (data, lid) {
            (Some(d), _) => Some(crate::structures::base64_decode(&d).ok_or("not a drawing")?),
            (None, Some(id)) => Some(doc.docx.as_ref().and_then(|w| w.object_data(id)).ok_or("not a structure")?),
            (None, None) => None,
        };
        (cdx, doc.path.as_deref().map(file_name).unwrap_or(title))
    };
    crate::structures::start(&app, window.label(), cdx, &from)
}

/// The same document under another name; this window follows it. With a `password` it is written encrypted (Agile
/// Encryption, AES-256), as Word writes one, and keeps that password from then on; without, as it is.
#[tauri::command(async)]
fn save_word_as(
    app: AppHandle,
    window: WebviewWindow,
    state: State<AppState>,
    path: String,
    blocks: Vec<Block>,
    comments: Option<Vec<docx::CommentIn>>,
    header: Option<docx::MarginIn>,
    footer: Option<docx::MarginIn>,
    overwrite: bool,
    password: Option<String>,
) -> Saved {
    let target = PathBuf::from(&path);
    let password = password.filter(|p| !p.is_empty());
    let slot = state.doc(window.label());
    let mut doc = lock(&slot);
    let is_same = doc.path.as_deref().map(|p| same_file(p, &target)).unwrap_or(false);
    if target.exists() && !overwrite && !is_same {
        return Saved::Exists;
    }
    let Some(word) = doc.docx.as_ref() else { return Saved::Nopath };
    let base = target.parent().map(Path::to_path_buf);
    let done = match word.prepare_all(&blocks, comments.as_deref(), header.as_ref(), footer.as_ref(), base.as_deref()) {
        Ok(d) => d,
        Err(e) => return Saved::Failed { kind: WriteFailure::Other, detail: e },
    };
    let mut locked = Vec::new();
    let bytes = match word_bytes(&done.next.bytes, password.as_deref(), &mut locked) {
        Ok(b) => b,
        Err(e) => return Saved::Failed { kind: WriteFailure::Other, detail: e },
    };
    if let Err(e) = atomic_write(&target, bytes) {
        return Saved::Failed { kind: e.kind, detail: e.detail };
    }
    doc.docx = Some(done.next);
    doc.password = password;
    doc.path = Some(target.clone());
    doc.baseline = meta_of(&target);
    doc.announced = None;
    doc.must_write = false;
    doc.watch = start_watch(&app, window.label(), &target);
    drop(doc);
    remember(&app, &state, &path);
    Saved::Written { name: file_name(&target), path, assigned: done.assigned }
}

/// A new Word file from a document in another format. This window stays on the file it has.
#[tauri::command(async)]
fn export_word(
    app: AppHandle,
    state: State<AppState>,
    path: String,
    blocks: Vec<Block>,
    overwrite: bool,
    base: Option<String>,
) -> Saved {
    export_made(&app, &state, &path, overwrite, || {
        let (blank, _) = docx::blank()?;
        Ok(blank.prepare(&blocks, base.as_deref().map(Path::new))?.next.bytes)
    })
}

/// A new Word file from a Markdown note's words, wherever the page shows them. `titles`: what a callout with no title of
/// its own is called, by kind. This window stays on the file it has.
#[tauri::command(async)]
fn export_note(
    app: AppHandle,
    state: State<AppState>,
    path: String,
    text: String,
    titles: HashMap<String, String>,
    overwrite: bool,
    base: Option<String>,
) -> Saved {
    export_made(&app, &state, &path, overwrite, || {
        let title = |kind: &str| titles.get(kind).cloned().unwrap_or_default();
        dotany_words::note::to_word(&text, base.as_deref().map(Path::new), &title)
    })
}

/// A file made from the open one, written at `path`.
fn export_made(
    app: &AppHandle,
    state: &State<AppState>,
    path: &str,
    overwrite: bool,
    made: impl FnOnce() -> Result<Vec<u8>, String>,
) -> Saved {
    let target = PathBuf::from(path);
    if target.exists() && !overwrite {
        return Saved::Exists;
    }
    let bytes = match made() {
        Ok(b) => b,
        Err(e) => return Saved::Failed { kind: WriteFailure::Other, detail: e },
    };
    if let Err(e) = atomic_write(&target, &bytes) {
        return Saved::Failed { kind: e.kind, detail: e.detail };
    }
    remember(app, state, path);
    Saved::Exported
}

/// The document as a PDF: the page's print layout (`@media print` in styles.css) printed with no panel. On Windows the
/// sheet is A4 with the same margins as the page's `@page` rule (25 mm top and bottom, 20 mm at the sides); the Mac
/// prints on the paper Print… uses, with those margins. A PDF isn't a file Text opens, so it doesn't go on the recent
/// list. This window stays on the file it has.
#[tauri::command(async)]
fn export_pdf(window: WebviewWindow, path: String, overwrite: bool) -> Saved {
    const MM: f64 = 1.0 / 25.4;
    let target = PathBuf::from(&path);
    if target.exists() && !overwrite {
        return Saved::Exists;
    }
    let a4 = print_pdf::Sheet {
        width: 210.0 * MM,
        height: 297.0 * MM,
        top: 25.0 * MM,
        right: 20.0 * MM,
        bottom: 25.0 * MM,
        left: 20.0 * MM,
    };
    match print_pdf::print_pdf(&window, &target, a4) {
        Ok(_) => Saved::Exported,
        Err(e) => Saved::Failed { kind: e.kind, detail: e.detail },
    }
}

/// A doc, rtf or odt file as a Word document: the one shown, exactly. The original is never the target.
#[tauri::command(async)]
fn save_converted_as(
    app: AppHandle,
    window: WebviewWindow,
    state: State<AppState>,
    path: String,
    overwrite: bool,
) -> Saved {
    let target = PathBuf::from(&path);
    let slot = state.doc(window.label());
    let doc = lock(&slot);
    let (Some(word), Some(_)) = (doc.docx.as_ref(), doc.source.as_ref()) else { return Saved::Nopath };
    if doc.path.as_deref().is_some_and(|p| same_file(p, &target) || p == target) {
        return Saved::Failed { kind: WriteFailure::Other, detail: "the original file".into() };
    }
    if target.exists() && !overwrite {
        return Saved::Exists;
    }
    if let Err(e) = atomic_write(&target, &word.bytes) {
        return Saved::Failed { kind: e.kind, detail: e.detail };
    }
    drop(doc);
    remember(&app, &state, &path);
    Saved::Exported
}

/// A new text file from a document in another format, in UTF-8.
#[tauri::command(async)]
fn export_text(app: AppHandle, state: State<AppState>, path: String, text: String, overwrite: bool) -> Saved {
    let target = PathBuf::from(&path);
    if target.exists() && !overwrite {
        return Saved::Exists;
    }
    if let Err(e) = atomic_write(&target, text.as_bytes()) {
        return Saved::Failed { kind: e.kind, detail: e.detail };
    }
    remember(&app, &state, &path);
    Saved::Exported
}

/// A Word document as Markdown, with its pictures. `text` is the page's Markdown, each picture still written with the
/// address the page shows it by (`docx:rId5`, or a data URL for one pasted in); `pictures` are those addresses, each once,
/// in the document's order. Each is written beside the Markdown as `<its name> 图1.png`… (`word` is the language's
/// `图{n}`), under a name nothing has, and the Markdown links to it by that name (`dotany_base::beside`, as the hub's
/// converter does). A picture that can't be read is left as it was. This window stays on the file it has.
#[tauri::command(async)]
#[allow(clippy::too_many_arguments)]
fn export_markdown(
    app: AppHandle,
    window: WebviewWindow,
    state: State<AppState>,
    path: String,
    text: String,
    pictures: Vec<String>,
    word: String,
    overwrite: bool,
) -> Saved {
    use dotany_base::beside;
    let target = PathBuf::from(&path);
    if target.exists() && !overwrite {
        return Saved::Exists;
    }
    if target.parent().is_none() {
        return Saved::Nopath;
    }
    let found: Vec<beside::Picture> = {
        let slot = state.doc(window.label());
        let doc = lock(&slot);
        pictures
            .into_iter()
            .filter_map(|src| {
                let (bytes, kind) = if let Some(rel) = src.strip_prefix("docx:") {
                    doc.docx.as_ref()?.media(rel)?
                } else if src.starts_with("data:") {
                    docx::data_url(&src)?
                } else {
                    return None;
                };
                Some(beside::Picture { ext: beside::picture_ext(&kind)?, src, bytes })
            })
            .collect()
    };
    match beside::write_markdown(&target, &text, &found, &word, atomic_write) {
        Ok(_) => {}
        Err(beside::WriteError::Picture(e)) => {
            return Saved::Failed { kind: platform::write_failure(&e), detail: e.to_string() };
        }
        Err(beside::WriteError::Markdown(e)) => return Saved::Failed { kind: e.kind, detail: e.detail },
    }
    remember(&app, &state, &path);
    Saved::Exported
}

#[derive(Serialize)]
#[serde(tag = "status", rename_all = "lowercase")]
enum Beside {
    /// For each picture, its file's name and the link the Markdown gives it now; None for one that can't be read (it
    /// stays as it was).
    Kept {
        names: Vec<Option<String>>,
        links: Vec<Option<String>>,
    },
    Failed {
        kind: WriteFailure,
        detail: String,
    },
    Nopath,
}

/// The pictures put into a Markdown file in the editor (data URLs), written beside the file before the Markdown is saved,
/// as `<its name> 图1.png`… under names nothing has (`dotany_base::beside::keep_beside`, as Word as Markdown names
/// them), so the file links to them instead of holding their bytes: a file holding them grows past what the article
/// view takes and other Markdown programs rarely show them. `path` is where the Markdown goes (Save As), or None for
/// the window's own file. `kept[i]` is the name `pictures[i]` was written under by an earlier save into the same folder.
#[tauri::command(async)]
fn keep_pictures(
    app: AppHandle,
    window: WebviewWindow,
    state: State<AppState>,
    path: Option<String>,
    pictures: Vec<String>,
    kept: Vec<Option<String>>,
    word: String,
) -> Beside {
    use dotany_base::beside;
    let target = match path {
        Some(p) => PathBuf::from(p),
        None => match lock(&state.doc(window.label())).path.clone() {
            Some(p) => p,
            None => return Beside::Nopath,
        },
    };
    let Some(dir) = target.parent().map(Path::to_path_buf) else { return Beside::Nopath };
    let found: Vec<Option<(Vec<u8>, &'static str)>> = pictures
        .iter()
        .map(|src| {
            let (bytes, kind) = docx::data_url(src)?;
            Some((bytes, beside::picture_ext(&kind)?))
        })
        .collect();
    let names = match beside::keep_beside(&target, &found, &kept, &word) {
        Ok(names) => names,
        Err(e) => return Beside::Failed { kind: platform::write_failure(&e), detail: e.to_string() },
    };
    // the page shows them from where they are now
    for name in names.iter().flatten() {
        let _ = app.asset_protocol_scope().allow_file(dir.join(name));
    }
    let links = names.iter().map(|n| n.as_deref().map(beside::link)).collect();
    Beside::Kept { names, links }
}

/// Save As from the long scroll: a straight copy of the bytes, however large the file is.
#[tauri::command(async)]
fn copy_long_as(window: WebviewWindow, state: State<AppState>, path: String, overwrite: bool) -> Saved {
    let target = PathBuf::from(&path);
    let Some(from) = lock(&state.doc(window.label())).path.clone() else { return Saved::Nopath };
    if same_file(&from, &target) {
        return Saved::Copied;
    }
    if target.exists() && !overwrite {
        return Saved::Exists;
    }
    let Some(dir) = target.parent() else { return Saved::Nopath };
    let temp = dir.join(format!("{}{}.tmp", dotany_base::atomic::TEMP_PREFIX, std::process::id()));
    if let Err(e) = fs::copy(&from, &temp).and_then(|_| fs::rename(&temp, &target)) {
        let _ = fs::remove_file(&temp);
        return Saved::Failed { kind: platform::write_failure(&e), detail: e.to_string() };
    }
    Saved::Copied
}

// ---------- the long scroll ----------

fn long_of(state: &AppState, label: &str) -> Option<Arc<LongDoc>> {
    lock(&state.doc(label)).long.clone()
}

#[tauri::command(async)]
fn long_lines(window: WebviewWindow, state: State<AppState>, start: u64, count: u64) -> Result<Vec<Line>, String> {
    let doc = long_of(&state, window.label()).ok_or("no long document")?;
    doc.fetch(start, count.min(2000)).map_err(|e| e.to_string())
}

#[tauri::command(async)]
fn long_state(window: WebviewWindow, state: State<AppState>) -> Result<crate::long::Progress, String> {
    Ok(long_of(&state, window.label()).ok_or("no long document")?.progress())
}

#[tauri::command(async)]
fn long_filter(app: AppHandle, window: WebviewWindow, state: State<AppState>, level: String) -> Result<(), String> {
    let doc = long_of(&state, window.label()).ok_or("no long document")?;
    let level = match level.as_str() {
        "warn" => Level::Warn,
        "error" => Level::Error,
        _ => Level::All,
    };
    let label = window.label().to_string();
    std::thread::spawn(move || {
        let _ = doc.apply_filter(level, |p| {
            let _ = app.emit_to(label.as_str(), "long-progress", p);
        });
    });
    Ok(())
}

#[tauri::command(async)]
#[allow(clippy::too_many_arguments)]
fn long_find(
    app: AppHandle,
    window: WebviewWindow,
    state: State<AppState>,
    seq: u64,
    query: String,
    match_case: bool,
    whole_word: bool,
    regex: bool,
) -> Result<(), String> {
    let doc = long_of(&state, window.label()).ok_or("no long document")?;
    let label = window.label().to_string();
    std::thread::spawn(move || {
        let _ = doc.start_find(seq, &query, match_case, whole_word, regex, |status| {
            let _ = app.emit_to(label.as_str(), "long-find", status);
        });
    });
    Ok(())
}

#[tauri::command(async)]
fn long_find_step(
    window: WebviewWindow,
    state: State<AppState>,
    from: u64,
    forward: bool,
    current: Option<usize>,
) -> Result<Option<FindHit>, String> {
    Ok(long_of(&state, window.label()).ok_or("no long document")?.find_step(from, forward, current))
}

/// For printing a log that is small enough to hold; a larger one is refused by the page first.
#[tauri::command(async)]
fn long_text(window: WebviewWindow, state: State<AppState>) -> Result<String, String> {
    let doc = long_of(&state, window.label()).ok_or("no long document")?;
    doc.read_all().map_err(|e| e.to_string())
}

// ---------- settings ----------

/// A family setting (appearance, labels, sound, language, autosave) goes to the family, so every program follows it;
/// every setting goes to Text's own file; and Text's other windows hear it at once.
#[tauri::command(async)]
fn set_setting(app: AppHandle, window: WebviewWindow, key: String, value: Option<String>) {
    dotany_base::commands::set_setting(app.state::<Base>(), key.clone(), value.clone());
    let _ = app.emit("setting", serde_json::json!({ "from": window.label(), "key": key, "value": value }));
}

/// Local pictures in a Markdown file are shown through the asset protocol, picture files only (`picture_allowed`). The
/// document's own path is the one this window holds, never one the page sends.
#[tauri::command(async)]
fn allow_images(app: AppHandle, window: WebviewWindow, state: State<AppState>, paths: Vec<String>) {
    const IMAGES: [&str; 8] = ["png", "jpg", "jpeg", "gif", "webp", "svg", "bmp", "avif"];
    let document = lock(&state.doc(window.label())).path.clone();
    for path in paths {
        let p = Path::new(&path);
        let is_image = p.extension().map(|e| IMAGES.iter().any(|x| e.eq_ignore_ascii_case(x))).unwrap_or(false);
        if is_image && picture_allowed(&path, document.as_deref()) {
            let _ = app.asset_protocol_scope().allow_file(p);
        }
    }
}

/// The largest picture a paste reads in.
const PASTED_PICTURE_MAX: u64 = 40 << 20;

/// What a picture's first bytes say it is, for the types the page can draw.
fn picture_mime(bytes: &[u8]) -> Option<&'static str> {
    Some(match bytes {
        [0x89, b'P', b'N', b'G', ..] => "image/png",
        [0xFF, 0xD8, 0xFF, ..] => "image/jpeg",
        [b'G', b'I', b'F', b'8', ..] => "image/gif",
        [b'B', b'M', ..] => "image/bmp",
        [b'R', b'I', b'F', b'F', _, _, _, _, b'W', b'E', b'B', b'P', ..] => "image/webp",
        _ => return None,
    })
}

fn picture_data_url(bytes: &[u8]) -> Option<String> {
    Some(format!("data:{};base64,{}", picture_mime(bytes)?, base64(bytes)))
}

/// A picture that pasted words point to by its path on this computer (Word and WPS put their pictures in the system's
/// temporary folder and paste `file:///C:/…/clip_image001.png`), read in as a data URL so the document holds it, as it
/// holds one inserted from the toolbar. None for anything else: not a picture the page can draw, too large, missing, or
/// a path to another computer or a device (`names_another_machine`: merely reading one signs in to that server).
#[tauri::command(async)]
fn paste_picture(path: String) -> Option<String> {
    if names_another_machine(&path) {
        return None;
    }
    let meta = fs::metadata(&path).ok()?;
    if !meta.is_file() || meta.len() > PASTED_PICTURE_MAX {
        return None;
    }
    picture_data_url(&fs::read(&path).ok()?)
}

/// A picture that pasted words point to on the web (a page copied from a browser), fetched with the system's own HTTP
/// stack and read in as a data URL, as `paste_picture` reads a file. It is asked for once, when the paste happens, and
/// only by the address the pasted words carry, and only over https, redirects included (no user name in the address). None when it can't be fetched or isn't a picture the page can draw.
#[tauri::command(async)]
fn fetch_picture(url: String) -> Option<String> {
    use dotany_base::net;
    let mut bytes = Vec::new();
    let wait = net::Patience { connect_ms: 10_000, idle_ms: 15_000 };
    net::get("DotAny Text", &url, &|u| u.secure, PASTED_PICTURE_MAX, wait, &mut |piece, _| {
        bytes.extend_from_slice(piece);
        true
    })
    .ok()?;
    picture_data_url(&bytes)
}

/// Standard base64 with padding, as a data URL holds it.
pub(crate) fn base64(bytes: &[u8]) -> String {
    const ABC: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(bytes.len().div_ceil(3) * 4);
    for chunk in bytes.chunks(3) {
        let n =
            (chunk[0] as u32) << 16 | (*chunk.get(1).unwrap_or(&0) as u32) << 8 | *chunk.get(2).unwrap_or(&0) as u32;
        for (i, shift) in [18, 12, 6, 0].into_iter().enumerate() {
            out.push(if i <= chunk.len() { ABC[(n >> shift & 63) as usize] as char } else { '=' });
        }
    }
    out
}

/// A picture on this computer always; one on another computer (`names_another_machine`) only when the document itself
/// was opened from a network share and the picture lies on that same `\\server\share`: the person chose that share, so
/// reading from it again tells no one anything new. Never a device or verbatim path (`\\?\`, `\\.\`, `\??\`).
fn picture_allowed(picture: &str, document: Option<&Path>) -> bool {
    if !names_another_machine(picture) {
        return true;
    }
    match (share_of(picture), document.and_then(|d| share_of(&d.to_string_lossy()))) {
        (Some(a), Some(b)) => a == b,
        _ => false,
    }
}

/// `\\server\share` of a path on a network share, lower-cased, as Windows reads the path once it is made absolute
/// (either slash; `..` never climbs above the share). The server part is compared whole, so `server@SSL` and
/// `server@80` are servers of their own. None for anything else, device and verbatim paths included; and on other
/// systems, where `//server/share` is not a network path.
#[cfg(windows)]
fn share_of(path: &str) -> Option<(String, String)> {
    let b = path.as_bytes();
    let sep = |c: u8| c == b'\\' || c == b'/';
    // two separators first (`\??\` has one), and not `\\?\` or `\\.\`
    let two = b.len() >= 2 && sep(b[0]) && sep(b[1]);
    let device = b.len() >= 4 && matches!(b[2], b'?' | b'.') && sep(b[3]);
    if !two || device {
        return None;
    }
    let abs = std::path::absolute(path).ok()?;
    match abs.components().next() {
        Some(std::path::Component::Prefix(p)) => match p.kind() {
            std::path::Prefix::UNC(server, share) => {
                Some((server.to_string_lossy().to_lowercase(), share.to_string_lossy().to_lowercase()))
            }
            _ => None,
        },
        _ => None,
    }
}

#[cfg(not(windows))]
fn share_of(_: &str) -> Option<(String, String)> {
    None
}

/// A path to another computer or to a device rather than to a file on this one: `\\host\share\…` and `//host/share/…`
/// (`\\host@80\…` is WebDAV), `\\?\…`, `\\.\…` and `\??\…`. Anything that so much as looks at such a path makes Windows
/// connect to that server, over SMB or WebDAV, and sign in to it with the user's account: a document that names one
/// would tell whoever sent it that it was opened, and hand over the user's NTLM hash. The scope itself looks at a
/// path when it is allowed (it resolves it), so the refusal comes before. The path is judged as written and again once
/// made absolute, so that `..`, doubled separators or either slash do not turn one into the other. A drive letter
/// mapped to a network share is the user's own doing and is not told apart.
fn names_another_machine(path: &str) -> bool {
    fn starts_remote(s: &str) -> bool {
        let sep = |c: u8| c == b'\\' || c == b'/';
        let b = s.as_bytes();
        (b.len() >= 2 && sep(b[0]) && sep(b[1])) || (b.len() >= 4 && sep(b[0]) && &b[1..3] == b"??" && sep(b[3]))
    }
    if starts_remote(path) {
        return true;
    }
    // on Windows `absolute` is GetFullPathNameW: it reads the text only, and never the disk or the network
    let Ok(abs) = std::path::absolute(path) else { return true };
    if starts_remote(&abs.to_string_lossy()) {
        return true;
    }
    #[cfg(windows)]
    if let Some(std::path::Component::Prefix(p)) = abs.components().next() {
        return !matches!(p.kind(), std::path::Prefix::Disk(_));
    }
    false
}

// ---------- windows ----------

#[derive(Serialize, Default)]
struct StartArgs {
    path: Option<String>,
    format: Option<String>,
}

/// A window of the family's, with a document of its own. `new` is DotAny's New (--new, or --new=md for one format).
fn open_window(app: &AppHandle, start: StartArgs, new: Option<String>) -> tauri::Result<WebviewWindow> {
    let n = app.state::<AppState>().seq.fetch_add(1, Ordering::Relaxed);
    let label = format!("w{n}");
    let extra = serde_json::json!({ "start": start, "new": new });
    // on the Mac cascaded from the window in front, as document windows are; Windows places them as it always has
    dotany_base::open_document_window(
        app,
        WindowSpec {
            label: &label,
            page: "index.html",
            size: TOOL.size,
            min_size: TOOL.min_size,
            visible: true,
            extra,
        },
    )
}

/// A window whose WebView went comes back with the file it had open (dotany-base's `webview`); a new document that was
/// never saved comes back new.
fn reopen(app: &AppHandle, label: &str, extra: &mut serde_json::Value) {
    let state = app.state::<AppState>();
    let slot = state.docs.get(label);
    let path = slot.and_then(|d| lock(&d).path.clone());
    if let (Some(path), Some(extra)) = (path, extra.as_object_mut()) {
        extra.insert(
            "start".into(),
            serde_json::json!(StartArgs { path: Some(path.to_string_lossy().into_owned()), format: None }),
        );
        extra.insert("new".into(), serde_json::Value::Null);
    }
}

/// A window with no document at all: nothing opened, nothing new started in it.
fn holds_nothing(app: &AppHandle, label: &str) -> bool {
    app.state::<AppState>().docs.get(label).map_or(true, |d| {
        let d = lock(&d);
        d.path.is_none() && d.loaded.is_none() && d.docx.is_none() && d.long.is_none()
    })
}

/// New while a file is open starts a new window.
#[tauri::command(async)]
fn new_window(app: AppHandle, format: Option<String>, path: Option<String>) -> Result<(), String> {
    // one of DotAny's tabs: another file is another tab
    let tab = match (&path, &format) {
        (Some(p), _) => dotany_base::tabs::open_path(p),
        (None, f) => dotany_base::tabs::make("text", f.as_deref().unwrap_or_default()),
    };
    if tab {
        return Ok(());
    }
    open_window(&app, StartArgs { path, format }, None).map(|_| ()).map_err(|e| e.to_string())
}

pub fn run() {
    // started by DotAny's New: --new, or --new=md for one of the formats New… offers
    let new = std::env::args_os().skip(1).find_map(|a| {
        let a = a.to_string_lossy();
        if a == "--new" { Some(String::new()) } else { a.strip_prefix("--new=").map(str::to_string) }
    });
    dotany_base::set_reopen(reopen);
    // Paste in the right-click menu of a Word document's words
    dotany_base::set_reads_clipboard();
    dotany_base::builder_with(&TOOL, move |app, path| {
        // the Mac: a file that started Text came before this and has its window already, so no empty one beside it
        // (Windows starts here with no window, always)
        if path.is_none() && new.is_none() && !app.webview_windows().is_empty() {
            return Ok(());
        }
        let format = new.clone().filter(|f| !f.is_empty() && path.is_none());
        open_window(app, StartArgs { path, format }, new.clone()).map(|_| ())
    })
    .manage(AppState { docs: PerWindow::default(), seq: AtomicU64::new(1) })
    // a window's document goes with it
    .on_window_event(|window, event| {
        if let WindowEvent::Destroyed = event {
            let state = window.state::<AppState>();
            let slot = state.docs.remove(window.label());
            if let Some(slot) = slot {
                if let Some(long) = &lock(&slot).long {
                    long.stop();
                }
            }
        }
    })
    // the pictures inside a Word file, for showing. Each window sees only its own document's: the window is the one
    // that asked (the request's webview), never a name in the address
    .register_asynchronous_uri_scheme_protocol("dotmedia", |ctx, request, responder| {
        let app = ctx.app_handle().clone();
        let label = ctx.webview_label().to_string();
        // the page's address encodes the separators inside the picture's path in the file (media/image1.png)
        let rel = request.uri().path().trim_start_matches('/').replace("%2F", "/");
        std::thread::spawn(move || {
            let state = app.state::<AppState>();
            let found = lock(&state.doc(&label)).docx.as_ref().and_then(|d| d.media(&rel));
            // an embedded object's preview is a metafile: drawn into a bitmap here, as no page draws one
            let found = found.and_then(|(bytes, mime)| match mime.as_str() {
                "image/emf" | "image/wmf" => {
                    crate::metafile::bitmap(&bytes, mime == "image/wmf").map(|b| (b, "image/bmp".to_string()))
                }
                _ => Some((bytes, mime)),
            });
            let builder = tauri::http::Response::builder().header("Access-Control-Allow-Origin", "*");
            let response = match found {
                Some((bytes, mime)) => builder.status(200).header("Content-Type", mime).body(bytes).unwrap(),
                None => builder.status(404).body(Vec::new()).unwrap(),
            };
            responder.respond(response);
        });
    })
    // the family's window commands; opening, the open dialog, settings and closing a file are Text's own, per window
    .invoke_handler(tauri::generate_handler![
        dotany_base::tabs::tabs_say,
        dotany_base::members::hand_over,
        dotany_base::commands::forget_recent,
        rename_document,
        dotany_base::commands::pick_save,
        dotany_base::commands::set_frame,
        dotany_base::commands::window_control,
        dotany_base::commands::window_menu,
        dotany_base::commands::open_web_link,
        dotany_base::commands::installed_fonts,
        dotany_base::commands::set_snap_button,
        dotany_base::commands::set_title,
        dotany_base::commands::window_ready,
        dotany_base::commands::startup_done,
        dotany_base::commands::close_window,
        dotany_base::commands::print_window,
        dotany_base::commands::paste_here,
        dotany_base::commands::set_menu_words,
        dotany_base::commands::set_edited,
        new_word_document,
        crate::author::comment_author,
        save_word,
        save_word_as,
        structure_tool,
        start_structure,
        export_word,
        export_note,
        save_converted_as,
        export_text,
        export_markdown,
        keep_pictures,
        paste_picture,
        fetch_picture,
        export_pdf,
        open_path,
        pick_open,
        pick_open_many,
        dotany_base::commands::show_in_folder,
        default_folder,
        new_document,
        close_document,
        reopen_as,
        reload_document,
        keep_mine,
        save_document,
        save_document_as,
        copy_long_as,
        long_lines,
        long_state,
        long_filter,
        long_find,
        long_find_step,
        long_text,
        set_setting,
        allow_images,
        new_window,
        // a job's answer (dotany_base::job): what dotany_base::handler! lists for the other tools
        ::dotany_base::job::job_done,
        ::dotany_base::job::job_failed,
        ::dotany_base::job::job_write
    ])
    .run_family_with(tauri::generate_context!(), |app, paths| {
        // the Mac hands over files opened in Finder: a file already open brings its window forward; an empty window
        // takes one (the window a file starts Text with, or the one the Dock icon opened); every other opens in a
        // window of its own, as New while a file is open
        for p in paths {
            let windows = app.webview_windows();
            let state = app.state::<AppState>();
            let showing = windows.iter().find(|(l, _)| {
                state.docs.get(l).is_some_and(|d| lock(&d).path.as_deref().is_some_and(|q| same_file(q, &p)))
            });
            if let Some((_, w)) = showing {
                let _ = w.unminimize();
                let _ = w.show();
                let _ = w.set_focus();
                continue;
            }
            let empty = windows.keys().find(|l| holds_nothing(app, l)).cloned();
            if empty.is_some_and(|label| dotany_base::hand_over(app, &label, p.clone())) {
                continue;
            }
            let _ = open_window(app, StartArgs { path: Some(p.to_string_lossy().into_owned()), format: None }, None);
        }
    })
    .expect("error while running DotAny Text");
}

#[cfg(test)]
mod tests {
    use super::{
        Opened, base64, docx, names_another_machine, new_font, paste_picture, picture_allowed, unlocked, word_bytes,
    };
    use std::path::Path;

    #[test]
    fn a_word_file_with_a_password_opens_with_it_and_keeps_it() {
        let package = b"PK\x03\x04 the document".to_vec();
        let mut locked = Vec::new();
        let written = word_bytes(&package, Some("pw"), &mut locked).unwrap().to_vec();
        assert!(dotany_office_lock::is_locked(&written));
        assert!(matches!(unlocked(written.clone(), None), Err(Opened::Password { wrong: false })));
        assert!(matches!(unlocked(written.clone(), Some("PW")), Err(Opened::Password { wrong: true })));
        assert_eq!(unlocked(written, Some("pw")).ok(), Some(package.clone()));
        // no password, or an empty one, writes the package as it is
        assert_eq!(word_bytes(&package, None, &mut locked).unwrap(), package.as_slice());
        assert_eq!(word_bytes(&package, Some(""), &mut locked).unwrap(), package.as_slice());
    }

    #[test]
    fn a_local_document_never_gets_a_network_picture() {
        #[cfg(windows)]
        let local = Some(Path::new(r"C:\Docs\notes\a.md"));
        #[cfg(not(windows))]
        let local = Some(Path::new("/Docs/notes/a.md"));
        for doc in [local, None] {
            assert!(picture_allowed("pics/x.png", doc));
            for p in [r"\\nas\docs\x.png", "//nas/docs/x.png", r"\\?\UNC\nas\docs\x.png"] {
                assert!(!picture_allowed(p, doc), "{p} for {doc:?}");
            }
        }
    }

    #[cfg(windows)]
    #[test]
    fn a_document_on_a_share_gets_pictures_from_that_share_only() {
        let doc = Some(Path::new(r"\\nas\docs\notes\a.md"));
        for p in [
            r"\\nas\docs\notes\pics\x.png",
            r"\\NAS\Docs\x.png",
            "//nas/docs/x.png",
            r"\/nas\docs/x.png",
            // `..` stops at the share's root
            r"\\nas\docs\notes\..\..\..\x.png",
            r"C:\Docs\x.png",
        ] {
            assert!(picture_allowed(p, doc), "{p}");
        }
        for p in [
            r"\\other\docs\x.png",
            r"\\nas\private\x.png",
            r"\\nas@SSL\docs\x.png",
            r"\\nas@80\docs\x.png",
            r"\\nas@SSL@443\docs\x.png",
            r"\\?\UNC\nas\docs\x.png",
            r"\\.\UNC\nas\docs\x.png",
            r"\??\UNC\nas\docs\x.png",
        ] {
            assert!(!picture_allowed(p, doc), "{p}");
        }
        // a server with a port or SSL is its own server, the same rule
        let dav = Some(Path::new(r"\\nas@SSL\docs\a.md"));
        assert!(picture_allowed(r"\\NAS@ssl\docs\x.png", dav));
        assert!(!picture_allowed(r"\\nas\docs\x.png", dav));
        // a document opened by a device or verbatim path gets no network picture
        assert!(!picture_allowed(r"\\nas\docs\x.png", Some(Path::new(r"\\?\UNC\nas\docs\a.md"))));
    }

    #[test]
    fn pictures_on_other_computers_and_devices_are_refused() {
        for p in [
            r"\\host\share\x.png",
            "//host/share/x.png",
            r"/\host\share\x.png",
            r"\/host/share/x.png",
            r"\\host@80\dav\x.png",
            r"\\host@SSL@443\dav\x.png",
            r"\\?\C:\x.png",
            r"\\?\UNC\host\share\x.png",
            r"\\.\C:\x.png",
            r"\\.\pipe\x.png",
            r"\??\C:\x.png",
            r"\??\UNC\host\share\x.png",
            "/??/C:/x.png",
            "",
        ] {
            assert!(names_another_machine(p), "{p} is refused");
        }
    }

    #[test]
    fn ordinary_pictures_still_pass() {
        #[cfg(windows)]
        let paths = [
            r"C:\Docs\notes\pics\x.png",
            "C:/Docs/notes/pics/x.png",
            r"C:\docs\..\pics\x.png",
            // `..` stops at the drive's root, and doubled separators count as one: these stay on C:
            r"C:\x\..\..\\host\share\x.png",
            r"C:\x\..\..\\\\host\share\x.png",
            "C:/x/../..//host/share/x.png",
            r"\Docs\notes\x.png",
            r"pics\x.png",
            "../pics/x.png",
        ];
        #[cfg(not(windows))]
        let paths = ["/Docs/notes/pics/x.png", "/Docs/notes/docs/../pics/x.png", "pics/x.png", "../pics/x.png"];
        for p in paths {
            assert!(!names_another_machine(p), "{p} is a file on this computer");
        }
    }

    #[test]
    fn base64_as_data_urls_hold_it() {
        for (bytes, want) in [
            (&b""[..], ""),
            (b"f", "Zg=="),
            (b"fo", "Zm8="),
            (b"foo", "Zm9v"),
            (b"foobar", "Zm9vYmFy"),
            (&[0xFF, 0xFE, 0x00][..], "//4A"),
        ] {
            assert_eq!(base64(bytes), want);
        }
    }

    #[test]
    fn a_pasted_picture_is_read_from_this_computer_only() {
        let d = std::env::temp_dir().join(format!("dotany-text-paste-{}", std::process::id()));
        std::fs::create_dir_all(&d).unwrap();
        let png = d.join("clip_image001.png");
        std::fs::write(&png, b"png").unwrap();
        std::fs::write(d.join("clip_image002.emz"), b"\x1f\x8b\x08").unwrap();
        let read = |p: &Path| paste_picture(p.to_string_lossy().into_owned());
        assert_eq!(read(&png), None, "not a picture inside");
        std::fs::write(&png, b"\x89PNG\r\n").unwrap();
        assert_eq!(read(&png).as_deref(), Some("data:image/png;base64,iVBORw0K"));
        assert_eq!(read(&d.join("clip_image002.emz")), None, "not a picture this can show");
        assert_eq!(read(&d.join("missing.png")), None);
        assert_eq!(read(&d), None, "a folder");
        assert_eq!(paste_picture(r"\\server\share\a.png".into()), None);
        assert_eq!(paste_picture("//server/share/a.png".into()), None);
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn a_font_set_for_new_documents_is_used_only_while_it_is_installed() {
        let listed = |name: &str, cjk: bool| dotany_base::sysfonts::Listed {
            name: name.into(),
            local: Default::default(),
            cjk,
            bold: true,
        };
        let here = [listed("KaiTi", true), listed("Georgia", false)];
        let font = |latin: Option<&str>, east: Option<&str>| docx::Font {
            latin: latin.map(str::to_string),
            east: east.map(str::to_string),
        };
        assert_eq!(new_font(None, &here), (font(None, None), None));
        assert_eq!(new_font(Some(" "), &here), (font(None, None), None));
        assert_eq!(new_font(Some("kaiti"), &here), (font(Some("KaiTi"), Some("KaiTi")), None));
        assert_eq!(new_font(Some("Georgia"), &here), (font(Some("Georgia"), None), None));
        assert_eq!(new_font(Some("Gone"), &here), (font(None, None), Some("Gone".into())));
        assert_eq!(new_font(Some("Gone"), &[]), (font(None, None), None), "a list that couldn't be read");
    }
}
