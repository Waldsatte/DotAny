//! The Tauri side of DotAny Academic: what makes this tool itself, the project a window opens, and typesetting. The
//! engines (Tectonic for LaTeX, Typst, biber for biblatex bibliographies) are the typesetting kit the program downloads
//! the first time it opens (`kit`); dotany-academic-engine runs them. Each window keeps its own project and its own folder for the engine's runs
//! (shared/README.md, "A file per window").
//!
//! Opening a file opens the paper it belongs to: the folder of its main file, read by the engine crate's `project`. The page holds
//! the text files while they are written; a save sends back the ones that changed, and what was renamed or deleted.
//! Pictures stay on disk until the engine needs them; a picture pasted in is held here until the next save.
//!
//! The page sends the text files that changed since the engine's last run as raw bytes (`stage_file`), then asks for
//! a run (`typeset`), which adds the pictures the engine hasn't had yet; the PDF comes back on its own (`typeset_pdf`)
//! rather than inside the answer.

use crate::kit;
use dotany_academic_engine::project::{self, Changes, Failed, Found};
use dotany_academic_engine::zotero;
use dotany_academic_engine::engines;
use dotany_academic_engine::{Answer, Engine, File, Request as RunRequest};
use dotany_base::RunFamily;
use dotany_base::atomic::{WriteFailure, atomic_write};
use dotany_base::watcher::{self, FileWatch};
use dotany_base::{FileWindows, PerWindow, Tool, file_name, lock};
use serde::Serialize;
use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use tauri::ipc::{InvokeBody, Request, Response};
use tauri::{AppHandle, Emitter, Manager, State, WebviewWindow};

/// A LaTeX or Typst source is text; what is in it is the engine's to judge.
fn any_bytes(_: &Path) -> bool {
    true
}

/// The window's file closed, or the window went: what it held goes, and its project's folder with it.
fn forget(app: &AppHandle, label: &str) {
    app.state::<Wins>().remove(label);
    lock(&app.state::<Staged>()).remove(label);
    if let Some(engine) = ENGINE.get() {
        lock(engine).forget(label);
    }
}

/// Academic keeps a file per window and says so in `FileWindows` (`forget`); this is never called.
fn nothing(_: &AppHandle) {}

pub static TOOL: Tool = Tool {
    name: "DotAny Academic",
    folder: "Academic",
    data_env: "DOTANY_ACADEMIC_DATA",
    user_dir: "Documents",
    opens_files: true,
    extensions: &["tex", "ltx", "typ", "bib"],
    sniff: any_bytes,
    size: (1280.0, 860.0),
    min_size: (640.0, 480.0),
    on_close: nothing,
};

/// A window's project, as far as this side keeps it.
#[derive(Default)]
struct Win {
    /// the project's folder, once its files are on disk
    root: Option<PathBuf>,
    /// the file the window opened, or the main file it was last saved as
    path: Option<PathBuf>,
    /// the folder's files that aren't text (pictures, fonts), by name: the engine reads them from disk
    on_disk: HashSet<String>,
    /// pictures the page added that aren't on disk yet, by name
    added: HashMap<String, Vec<u8>>,
    /// the pictures already handed to the engine for this window's project
    sent: HashSet<String>,
    /// the project's .bib files, watched for another program writing them (Zotero's Better BibTeX keeps one up to
    /// date as the library changes)
    bib_watch: Vec<FileWatch>,
}

type Wins = PerWindow<Mutex<Win>>;
/// Text files sent for the window's next run and not yet handed to the engine.
type Staged = Mutex<HashMap<String, Vec<File>>>;

/// One engine for the program: runs go one at a time, each window's project in a folder of its own.
static ENGINE: OnceLock<Mutex<Engine>> = OnceLock::new();

/// The engine, once there is one: until the kit is in, runs answer that there is no engine and the page sets the
/// paper itself (LaTeX.js).
fn engine() -> Option<&'static Mutex<Engine>> {
    if let Some(e) = ENGINE.get() {
        return Some(e);
    }
    let data = dotany_base::settings::data_dir(&TOOL);
    if kit::status(&data).state != "ready" {
        return None;
    }
    Some(ENGINE.get_or_init(|| {
        Mutex::new(Engine::new(engines::setup(&data, std::env::temp_dir().join("dotany-academic"))))
    }))
}

/// Where the typesetting kit is (`kit::Status`): ready, or how far its download has come.
#[tauri::command]
fn kit_status() -> kit::Status {
    kit::status(&dotany_base::settings::data_dir(&TOOL))
}

/// Starts downloading the typesetting kit, unless it is there or on its way; again after it stopped.
#[tauri::command]
fn kit_start() -> kit::Status {
    kit::start(&dotany_base::settings::data_dir(&TOOL))
}

#[derive(Serialize)]
#[serde(tag = "status", rename_all = "lowercase")]
enum Opened {
    Ok { path: String, dir: String, name: String, size: u64, project: Found },
    Refused,
    Missing,
    Damaged,
}

#[tauri::command(async)]
fn open_file(window: WebviewWindow, wins: State<Wins>, path: String) -> Opened {
    let path = std::path::absolute(&path).unwrap_or_else(|_| PathBuf::from(&path));
    // a folder dropped on the window: the page finds its main file and names it with `adopt`, and only then is it the
    // window's paper, so a folder with no main file leaves the open one as it was
    if path.is_dir() {
        let found = project::read_folder(&path);
        return Opened::Ok {
            dir: path.to_string_lossy().into_owned(),
            name: file_name(&path),
            path: path.to_string_lossy().into_owned(),
            size: 0,
            project: found,
        };
    }
    if !path.is_file() {
        return Opened::Missing;
    }
    if !TOOL.allowed_name(&file_name(&path)) {
        return Opened::Refused;
    }
    let size = fs::metadata(&path).map(|m| m.len()).unwrap_or(0);
    let Some(found) = project::read(&path) else { return Opened::Damaged };
    *lock(&wins.of(window.label())) = Win {
        root: Some(PathBuf::from(&found.root)),
        path: Some(path.clone()),
        on_disk: found.assets.iter().map(|a| a.name.clone()).collect(),
        ..Win::default()
    };
    dotany_base::opened_in(window.app_handle(), window.label(), &path);
    Opened::Ok {
        dir: path.parent().map(|d| d.to_string_lossy().into_owned()).unwrap_or_default(),
        name: file_name(&path),
        path: path.to_string_lossy().into_owned(),
        size,
        project: found,
    }
}

/// A dropped folder (`dir`) becomes the window's paper, with the main file the page found in it (`name`). Returns the
/// main file's path.
#[tauri::command(async)]
fn adopt(window: WebviewWindow, wins: State<Wins>, dir: String, name: String) -> Option<String> {
    let root = PathBuf::from(&dir);
    let path = project::inside(&root, &name).filter(|p| p.is_file())?;
    let found = project::read_folder(&root);
    *lock(&wins.of(window.label())) = Win {
        root: Some(root),
        path: Some(path.clone()),
        on_disk: found.assets.into_iter().map(|a| a.name).collect(),
        ..Win::default()
    };
    dotany_base::opened_in(window.app_handle(), window.label(), &path);
    Some(path.to_string_lossy().into_owned())
}

/// A picture dropped from outside onto an open paper, to be added to it.
#[tauri::command(async)]
fn dropped_bytes(path: String) -> Result<Response, String> {
    let p = PathBuf::from(&path);
    let ext = project::ext_of(&path);
    if !project::BINARY.contains(&ext.as_str()) {
        return Err("not a picture".into());
    }
    fs::read(p).map(Response::new).map_err(|e| e.to_string())
}

/// A new paper that isn't on disk yet: nothing of an earlier one is kept.
#[tauri::command(async)]
fn new_project(window: WebviewWindow, wins: State<Wins>) {
    *lock(&wins.of(window.label())) = Win::default();
}

/// A picture the page added (pasted, dropped, chosen), held until the next save writes it into the folder.
#[tauri::command(async)]
fn add_asset(window: WebviewWindow, wins: State<Wins>, request: Request) -> bool {
    let (Some(name), InvokeBody::Raw(bytes)) = (header(&request, "name"), request.body()) else { return false };
    if project::inside(Path::new(""), &name).is_none() {
        return false;
    }
    let win = wins.of(window.label());
    let mut win = lock(&win);
    win.sent.remove(&name);
    win.added.insert(name, bytes.clone());
    true
}

/// A picture of the project as it is now: the one added, or the one on disk.
#[tauri::command(async)]
fn asset_bytes(window: WebviewWindow, wins: State<Wins>, name: String) -> Result<Response, String> {
    let win = wins.of(window.label());
    let win = lock(&win);
    if let Some(b) = win.added.get(&name) {
        return Ok(Response::new(b.clone()));
    }
    let p = win.root.as_deref().and_then(|r| project::inside(r, &name)).ok_or("gone")?;
    fs::read(p).map(Response::new).map_err(|e| e.to_string())
}

#[derive(Serialize)]
#[serde(tag = "status", rename_all = "lowercase")]
enum Saved {
    Saved { path: String, name: String, size: u64 },
    Nothing,
    Failed { kind: WriteFailure, detail: String },
}

/// Writes the project: where it is (`target` empty), or with its main file at `target` and the rest beside it (Save
/// As, and the first save of a new paper). The pictures of the folder it was in come along.
#[tauri::command(async)]
fn save_project(window: WebviewWindow, wins: State<Wins>, target: Option<String>, changes: Changes) -> Saved {
    let win = wins.of(window.label());
    let mut win = lock(&win);
    let (root, path) = match &target {
        Some(t) => {
            let t = PathBuf::from(t);
            (t.parent().map(Path::to_path_buf).unwrap_or_default(), t)
        }
        None => match (&win.root, &win.path) {
            (Some(r), Some(p)) => (r.clone(), p.clone()),
            _ => return Saved::Nothing,
        },
    };
    let keep: Vec<String> = win.on_disk.iter().filter(|n| !changes.removed.contains(n)).cloned().collect();
    let from = win.root.clone();
    let brought = if target.is_some() { from.as_deref().map(|f| (f, keep.as_slice())) } else { None };
    let mut put = |p: &Path, b: &[u8]| atomic_write(p, b);
    if let Err(e) = project::write(&root, &changes, &win.added, brought, &mut put) {
        let (kind, detail) = match e {
            Failed::Io(e) if e.kind() == std::io::ErrorKind::PermissionDenied => (WriteFailure::Denied, e.to_string()),
            Failed::Io(e) => (WriteFailure::Other, e.to_string()),
            Failed::Outside(name) => (WriteFailure::Denied, format!("not inside the project: {name}")),
            Failed::Put(e) => (e.kind, e.detail),
        };
        return Saved::Failed { kind, detail };
    }
    // what is on disk now: the pictures added, under their new names where they were renamed, less the ones deleted
    let added: Vec<String> = win.added.drain().map(|(n, _)| n).collect();
    win.on_disk.extend(added);
    for (old, new) in &changes.renamed {
        if win.on_disk.remove(old) {
            win.on_disk.insert(new.clone());
        }
    }
    for gone in &changes.removed {
        win.on_disk.remove(gone);
    }
    win.root = Some(root);
    win.path = Some(path.clone());
    drop(win);
    dotany_base::saved_in(window.app_handle(), window.label(), &path);
    let size = fs::metadata(&path).map(|m| m.len()).unwrap_or(0);
    Saved::Saved { name: file_name(&path), path: path.to_string_lossy().into_owned(), size }
}

/// A header's value as the page wrote it: names are percent-encoded, as a header can only hold ASCII.
fn unescape(s: &str) -> String {
    let b = s.as_bytes();
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        let hex = |c: u8| (c as char).to_digit(16).map(|d| d as u8);
        if b[i] == b'%' && i + 2 < b.len() {
            if let (Some(h), Some(l)) = (hex(b[i + 1]), hex(b[i + 2])) {
                out.push(h * 16 + l);
                i += 3;
                continue;
            }
        }
        out.push(b[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

fn header(request: &Request, k: &str) -> Option<String> {
    request.headers().get(k).and_then(|v| v.to_str().ok()).map(unescape)
}

/// One text file of the project for the next run, its path in the `name` header.
#[tauri::command(async)]
fn stage_file(window: WebviewWindow, staged: State<Staged>, request: Request) -> bool {
    let (Some(name), InvokeBody::Raw(bytes)) = (header(&request, "name"), request.body()) else { return false };
    lock(&staged).entry(window.label().to_string()).or_default().push(File { name, bytes: bytes.clone() });
    true
}

/// Sets the window's project: every file's name, its main file, and the files staged since the last run. `final_copy`
/// makes the PDF that is saved.
#[tauri::command(async)]
fn typeset(
    window: WebviewWindow,
    staged: State<Staged>,
    wins: State<Wins>,
    main: String,
    names: Vec<String>,
    final_copy: bool,
) -> Answer {
    let mut changed = lock(&staged).remove(window.label()).unwrap_or_default();
    let win = wins.of(window.label());
    {
        let mut win = lock(&win);
        let has: HashSet<String> = changed.iter().map(|f| f.name.clone()).collect();
        for name in &names {
            if has.contains(name) || win.sent.contains(name) {
                continue;
            }
            let bytes = match win.added.get(name) {
                Some(b) => Some(b.clone()),
                None if win.on_disk.contains(name) => {
                    win.root.as_deref().and_then(|r| project::inside(r, name)).and_then(|p| fs::read(p).ok())
                }
                None => continue,
            };
            if let Some(bytes) = bytes {
                changed.push(File { name: name.clone(), bytes });
                win.sent.insert(name.clone());
            }
        }
    }
    let Some(engine) = engine() else { return Answer::NoEngine { detail: "the typesetting kit isn't in yet".into() } };
    let answer =
        lock(engine).typeset(RunRequest { project: window.label().to_string(), main, names, changed, final_copy });
    // the engine started again and lost the project: every picture goes across again with the page's next run
    if matches!(answer, Answer::Resend) {
        lock(&win).sent.clear();
    }
    answer
}

/// The PDF of the window's run `run`, once.
#[tauri::command(async)]
fn typeset_pdf(window: WebviewWindow, run: u64) -> Result<Response, String> {
    engine().and_then(|e| lock(e).pdf(window.label(), run)).map(Response::new).ok_or_else(|| "gone".into())
}

#[derive(Serialize)]
struct Noted {
    aux: Vec<String>,
    bbl: String,
}

/// What TeX wrote down in the window's last run, for a Word copy that keeps TeX's numbers and reference list.
#[tauri::command(async)]
fn typeset_noted(window: WebviewWindow) -> Noted {
    let (aux, bbl) = engine().map(|e| lock(e).noted(window.label())).unwrap_or_default();
    Noted { aux, bbl }
}

/// The Word templates chosen in the open dialog: the only files `template_bytes` reads.
#[derive(Default)]
struct Templates(Mutex<HashSet<PathBuf>>);

/// A Word template for the Word copy (a school's thesis template), chosen in the open dialog: its path, or nothing
/// when the dialog was closed.
#[tauri::command(async)]
fn pick_template(window: WebviewWindow, templates: State<Templates>, label: String) -> Option<String> {
    const KINDS: &[&str] = &["docx", "dotx"];
    #[cfg(target_os = "macos")]
    let path = {
        let _ = label;
        dotany_base::platform::ask_open(&window, KINDS, None, dotany_base::platform::Pick::File).into_iter().next()?
    };
    #[cfg(not(target_os = "macos"))]
    let path = rfd::FileDialog::new().set_parent(&window).add_filter(label, KINDS).pick_file()?;
    lock(&templates.0).insert(path.clone());
    Some(path.to_string_lossy().into_owned())
}

/// A chosen template's bytes, read again for each copy so a template changed since is taken as it is now.
#[tauri::command(async)]
fn template_bytes(templates: State<Templates>, path: String) -> Result<Response, String> {
    let path = PathBuf::from(path);
    if !lock(&templates.0).contains(&path) {
        return Err("not chosen".into());
    }
    fs::read(&path).map(Response::new).map_err(|e| e.to_string())
}

/// A file the page made (a Word copy, a PDF), written where the save card says.
#[tauri::command(async)]
fn write_made(window: WebviewWindow, request: Request) -> Saved {
    let (Some(path), InvokeBody::Raw(bytes)) = (header(&request, "path"), request.body()) else {
        return Saved::Nothing;
    };
    let target = PathBuf::from(&path);
    if let Err(e) = atomic_write(&target, bytes) {
        return Saved::Failed { kind: e.kind, detail: e.detail };
    }
    dotany_base::remember_recent(window.app_handle(), &target);
    Saved::Saved { name: file_name(&target), path, size: bytes.len() as u64 }
}

/// What doi.org answers for a DOI, asked for as BibTeX: `{ ok, bibtex }`, or `{ ok: false, why }` with why "offline"
/// (no answer at all) or "missing" (doi.org doesn't know it).
#[derive(Serialize)]
struct Work {
    ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    bibtex: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    why: Option<&'static str>,
}

/// A DOI as the web address doi.org reads: the characters an address can't hold as they are, percent-encoded.
fn doi_url(doi: &str) -> Option<String> {
    let doi = doi.trim();
    let (prefix, _) = doi.split_once('/')?;
    let digits = prefix.strip_prefix("10.")?;
    if !(4..=9).contains(&digits.len())
        || !digits.bytes().all(|b| b.is_ascii_digit())
        || doi.chars().any(char::is_whitespace)
    {
        return None;
    }
    let mut url = String::from("https://doi.org/");
    for b in doi.bytes() {
        if b.is_ascii_alphanumeric() || b"-._~/:;()".contains(&b) {
            url.push(b as char);
        } else {
            url.push_str(&format!("%{b:02X}"));
        }
    }
    Some(url)
}

/// Renames a paper of one file on disk, from the file menu: the family's rename of the window's file, after which a save
/// goes to the new name. A paper of several files renames them from its outline instead, where the lines naming a file
/// are changed with it. Errors as the family's rename gives them ("exists", "refused", …).
#[tauri::command(async)]
fn rename_main(window: WebviewWindow, wins: State<Wins>, name: String) -> Result<String, String> {
    let to = dotany_base::rename_open_in(window.app_handle(), window.label(), &name).map_err(str::to_string)?;
    lock(&wins.of(window.label())).path = Some(to.clone());
    Ok(to.to_string_lossy().into_owned())
}

/// Looks a work up by its DOI, only when the person picks that choice: the DOI is all that is sent. The system's own
/// curl asks (Windows 10 and later and macOS carry it), so the program needs no web library of its own.
#[tauri::command(async)]
fn look_up_doi(doi: String) -> Work {
    let missing = Work { ok: false, bibtex: None, why: Some("missing") };
    let offline = Work { ok: false, bibtex: None, why: Some("offline") };
    let Some(url) = doi_url(&doi) else { return missing };
    let mut c = std::process::Command::new("curl");
    c.args([
        "-s",
        "-L",
        "--max-time",
        "20",
        "-H",
        "Accept: application/x-bibtex; charset=utf-8",
        "-w",
        "\n%{http_code}",
        &url,
    ]);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        // CREATE_NO_WINDOW: curl is a console program; without it each lookup flashes a console window
        c.creation_flags(0x0800_0000);
    }
    let Ok(out) = c.output() else { return offline };
    let text = String::from_utf8_lossy(&out.stdout);
    let (body, code) = text.rsplit_once('\n').unwrap_or(("", &text));
    match code.trim() {
        "200" if body.trim_start().starts_with('@') => {
            Work { ok: true, bibtex: Some(body.trim().to_string()), why: None }
        }
        // curl reached nobody: no network, no name lookup, a timeout
        _ if !out.status.success() => offline,
        "000" => offline,
        c if c.starts_with('5') => offline,
        _ => missing,
    }
}

/// A .bib file of the window's project was written by another program (or saved here): the page reads it again with
/// `bib_text` and takes it when it has no changes of its own in that file.
#[derive(Serialize, Clone)]
struct BibChanged {
    name: String,
}

/// Watches the project's .bib files (`names`, as the project names them), in place of the ones watched before.
#[tauri::command(async)]
fn watch_bibs(window: WebviewWindow, wins: State<Wins>, names: Vec<String>) {
    let win = wins.of(window.label());
    let root = lock(&win).root.clone();
    let mut watches = Vec::new();
    if let Some(root) = root {
        for name in names.into_iter().filter(|n| project::ext_of(n) == "bib") {
            let Some(path) = project::inside(&root, &name) else { continue };
            let (app, label) = (window.app_handle().clone(), window.label().to_string());
            let told = BibChanged { name };
            if let Some(w) = watcher::watch(&path, move || {
                let _ = app.emit_to(label.as_str(), "bib-changed", told.clone());
            }) {
                watches.push(w);
            }
        }
    }
    // the old watchers stop outside the lock: a watcher stopping can wait for its callback
    let old = std::mem::replace(&mut lock(&win).bib_watch, watches);
    drop(old);
}

/// A .bib file of the window's project as it is on disk now, read as the project was (UTF-8, or GB18030); None when
/// it is gone or isn't a .bib inside the project.
#[tauri::command(async)]
fn bib_text(window: WebviewWindow, wins: State<Wins>, name: String) -> Option<String> {
    if project::ext_of(&name) != "bib" {
        return None;
    }
    let root = lock(&wins.of(window.label())).root.clone()?;
    let bytes = fs::read(project::inside(&root, &name)?).ok()?;
    Some(project::decode(&bytes).0)
}

/// Whether Zotero is there to search (`zotero::Status`): asked when a citation starts being written.
#[tauri::command(async)]
fn zotero_status() -> zotero::Status {
    let home = std::env::var_os(if cfg!(windows) { "USERPROFILE" } else { "HOME" }).map(PathBuf::from);
    let installed = home.is_some_and(|h| zotero::installed(&h));
    zotero::status_of(zotero::ask(zotero::BASE, "2").map(|(code, _)| code), installed)
}

/// The works in the writer's Zotero library that match what was typed into a citation, at most `zotero::SHOWN`.
#[tauri::command(async)]
fn zotero_search(typed: String) -> Vec<zotero::Work> {
    let Some(url) = zotero::search_url(&typed) else { return Vec::new() };
    match zotero::ask(&url, "4") {
        Some((200, body)) => zotero::works(&body),
        _ => Vec::new(),
    }
}

/// One work of the library as Zotero exports it to BibTeX, picked from the citation menu.
#[tauri::command(async)]
fn zotero_bibtex(key: String) -> Option<String> {
    let url = zotero::bibtex_url(&key)?;
    match zotero::ask(&url, "8") {
        Some((200, body)) => zotero::bibtex(&body),
        _ => None,
    }
}

/// Whether DotAny PDF is installed beside this program: then a PDF copy can be opened in it once saved.
#[tauri::command]
fn pdf_tool() -> bool {
    dotany_base::platform::sibling_tool("dotany-pdf").is_some()
}

/// Opens a PDF just saved in DotAny PDF: only a PDF file that is there.
#[tauri::command(async)]
fn open_in_pdf(path: String) -> bool {
    let path = PathBuf::from(path);
    if !path.extension().is_some_and(|e| e.eq_ignore_ascii_case("pdf")) || !path.is_file() {
        return false;
    }
    let Some(tool) = dotany_base::platform::sibling_tool("dotany-pdf") else { return false };
    dotany_base::platform::launch(&tool, &path)
}

pub fn run() {
    dotany_base::builder_per_window(&TOOL, FileWindows { forget, extra: dotany_base::no_extra })
        .manage(Wins::default())
        .manage(Staged::default())
        .manage(Templates::default())
        .invoke_handler(dotany_base::handler![
            open_file,
            adopt,
            dropped_bytes,
            new_project,
            add_asset,
            asset_bytes,
            save_project,
            stage_file,
            typeset,
            typeset_pdf,
            typeset_noted,
            write_made,
            pick_template,
            template_bytes,
            look_up_doi,
            zotero_status,
            zotero_search,
            zotero_bibtex,
            watch_bibs,
            bib_text,
            rename_main,
            pdf_tool,
            open_in_pdf,
            kit_status,
            kit_start
        ])
        .run_family(tauri::generate_context!())
        .expect("error while running DotAny Academic");
}

#[cfg(test)]
mod tests {
    use super::{doi_url, unescape};

    #[test]
    fn a_doi_becomes_the_address_doi_org_reads() {
        assert_eq!(doi_url("10.1109/JSSC.1974.1050511").as_deref(), Some("https://doi.org/10.1109/JSSC.1974.1050511"));
        assert_eq!(
            doi_url("10.1002/(SICI)1097-0258<2::AID>3.0.CO;2-X").as_deref(),
            Some("https://doi.org/10.1002/(SICI)1097-0258%3C2::AID%3E3.0.CO;2-X")
        );
        assert_eq!(
            doi_url("10.48550/arXiv.2401.00001#x").as_deref(),
            Some("https://doi.org/10.48550/arXiv.2401.00001%23x")
        );
        assert_eq!(doi_url("11.1000/x"), None);
        assert_eq!(doi_url("10.12/x"), None);
        assert_eq!(doi_url("10.1000/a b"), None);
    }

    #[test]
    fn names_come_back_from_headers() {
        assert_eq!(unescape("chapters%2F%E7%BB%AA%E8%AE%BA.tex"), "chapters/绪论.tex");
        assert_eq!(unescape("a%2"), "a%2");
        assert_eq!(unescape("50%"), "50%");
    }
}
