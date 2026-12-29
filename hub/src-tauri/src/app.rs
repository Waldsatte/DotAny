//! DotAny itself: the family's home. It lists the files every tool opened, starts the tool for one, makes new files in
//! them, converts files into another format, and holds the settings every tool follows. It never opens a file itself:
//! a double-click still goes straight to the tool.
//!
//! One DotAny runs at a time. `dotany.exe --convert a.png b.png` (the right-click menu) opens only the converter, in a
//! small window of its own; `--autostart` (Windows starting) gets the window ready without showing it.

#[cfg(windows)]
use crate::tray;
use crate::update::Problem;
use crate::update::{self, Status};
use crate::{convert, feedback, notice, system};
use dotany_base::RunFamily;
use dotany_base::members::{FAMILY, Member, ext_of, member, member_for, member_for_ext};
use dotany_base::{Base, Tool, WindowSpec, family, file_name};
use serde::Serialize;
use serde_json::json;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::time::Instant;
use tauri::{AppHandle, Emitter, Manager, State, WebviewWindow};

fn any_bytes(_: &Path) -> bool {
    true
}

fn nothing(_: &AppHandle) {}

/// Every name the family's files go by; the converter decides which of them it takes. Not "db": the converter takes a
/// SQLite .db dropped on it, but Thumbs.db and many programs' own .db files would get a right-click entry too.
const KNOWN: &[&str] = &[
    "png", "jpg", "jpeg", "jfif", "webp", "tif", "tiff", "bmp", "gif", "ico", "mp3", "flac", "wav", "aif", "aiff",
    "ogg", "oga", "xlsx", "xlsm", "xls", "xlsb", "ods", "fods", "dbf", "sqlite", "sqlite3", "csv", "tsv", "tab",
    "pptx", "ppsx", "potx", "pdf", "docx", "doc", "rtf", "odt", "md", "markdown", "txt", "glb", "gltf", "obj", "stl",
    "3mf", "fbx", "zip", "7z", "tar", "tgz", "rar", "gz", "bz2", "tbz2", "tbz", "xz", "txz", "zst", "tzst", "lzh",
    "lha", "cpio", "ar", "deb", "rpm", "tga", "qoi", "pbm", "pgm", "ppm", "pnm", "pam", "ff", "farbfeld", "pcx", "iff",
    "ilbm", "lbm", "ply", "off",
];

/// Every kind of file the converter really takes in this build, for the right-click menu and the open dialog: what
/// `convert::targets` offers something for, file by file.
fn convertible() -> &'static [&'static str] {
    static LIST: std::sync::OnceLock<Vec<&'static str>> = std::sync::OnceLock::new();
    LIST.get_or_init(|| {
        KNOWN.iter().copied().filter(|e| convert::targets(&[PathBuf::from(format!("x.{e}"))]).is_ok()).collect()
    })
}

fn can_convert(path: &str) -> bool {
    convert::targets(&[PathBuf::from(path)]).is_ok()
}

static ALL_EXTS: std::sync::OnceLock<Vec<&'static str>> = std::sync::OnceLock::new();

pub static TOOL: Tool = Tool {
    name: "DotAny",
    folder: "Hub",
    data_env: "DOTANY_HUB_DATA",
    user_dir: "Documents",
    opens_files: false,
    extensions: &[],
    sniff: any_bytes,
    size: (1180.0, 800.0),
    min_size: (640.0, 480.0),
    on_close: nothing,
};

/// Where the tools are: beside DotAny, or DOTANY_HUB_TOOLS_DIR in a build for tests (`dotany_base::TEST_BUILD`). A
/// released DotAny starts programs from its own folder alone.
fn tools_dir() -> PathBuf {
    if let Some(d) = test_tools_dir() {
        return d;
    }
    std::env::current_exe().ok().and_then(|p| p.parent().map(Path::to_path_buf)).unwrap_or_default()
}

fn test_tools_dir() -> Option<PathBuf> {
    dotany_base::TEST_BUILD.then(|| std::env::var_os("DOTANY_HUB_TOOLS_DIR")).flatten().map(PathBuf::from)
}

#[cfg(windows)]
fn exe_of(m: &Member) -> Option<PathBuf> {
    let p = tools_dir().join(format!("{}.exe", m.exe));
    // one that can't be looked at right now (a virus scanner has it) is there all the same
    match std::fs::metadata(&p) {
        Ok(f) => f.is_file().then_some(p),
        Err(e) => (e.kind() != std::io::ErrorKind::NotFound).then_some(p),
    }
}

/// The Mac: the tool's `.app` in DotAny's folder, or its program beside DotAny's in a build (the family's
/// `sibling_tool`); a test's folder holds plain programs.
#[cfg(not(windows))]
fn exe_of(m: &Member) -> Option<PathBuf> {
    if test_tools_dir().is_some() {
        let p = tools_dir().join(m.exe);
        return p.is_file().then_some(p);
    }
    dotany_base::platform::sibling_tool(m.exe)
}

/// The Mac's New: a tool installed as an `.app` is handed its own address (`dotany-sheets://new?format=xlsx`, as its
/// Info.plist names it after its program) by the system, through `open -a`, so the copy already open takes it (or the one
/// beside DotAny starts with it) and starts the new document in a window. A build that is no `.app`
/// is started with `--new`, as on Windows.
#[cfg(not(windows))]
fn new_on_mac(m: &Member, exe: &Path, ext: &str) -> Option<bool> {
    if !exe.extension().is_some_and(|e| e == "app") {
        return None;
    }
    let address = format!("{}://new?format={}", m.exe, ext.trim_start_matches('.'));
    Some(std::process::Command::new("/usr/bin/open").arg("-a").arg(exe).arg(address).spawn().is_ok())
}

// ---------- the windows ----------

#[derive(Default)]
struct Windows {
    /// the converter window that may still take more files from the same right-click, and since when its page has been
    /// ready (none while it is still loading: it takes every file that comes until then)
    fresh: Mutex<Option<(String, Option<Instant>)>>,
    /// files that came for a window, kept until its page takes them: one may come before the page is there to hear it
    waiting: Mutex<Vec<(String, Vec<String>)>>,
    count: AtomicUsize,
}

/// What a start asks for: `--convert` and the files after it, `--autostart`, `--update` (a tool's Update, under its top
/// bar: DotAny on its Tools page, installing the version waiting as the notification area's Update does), or just
/// DotAny.
fn act(app: &AppHandle, args: &[String]) {
    if args.iter().any(|a| a == "--update") {
        show_main(app, Some(()));
        let app = app.clone();
        std::thread::spawn(move || tray_update(&app));
        return;
    }
    if let Some(at) = args.iter().position(|a| a == "--convert") {
        let files: Vec<String> = args[at + 1..]
            .iter()
            .filter(|a| !a.starts_with("--"))
            .map(|a| std::path::absolute(a).map(|p| p.to_string_lossy().into_owned()).unwrap_or_else(|_| a.clone()))
            .collect();
        if !files.is_empty() {
            open_converter(app, files);
            return;
        }
    }
    let quiet = args.iter().any(|a| a == "--autostart");
    // a click on the update notification: DotAny on its Tools page
    let place = args.iter().any(|a| a.starts_with(system::TOOLS_LINK)).then_some("tools");
    // the Mac: started at login, DotAny keeps out of the Dock until it shows a window
    #[cfg(target_os = "macos")]
    let _ = app.set_activation_policy(if quiet {
        tauri::ActivationPolicy::Accessory
    } else {
        tauri::ActivationPolicy::Regular
    });
    let files: Vec<String> = args
        .iter()
        .filter(|a| !a.starts_with("--") && !a.starts_with(system::TOOLS_LINK) && Path::new(a).is_file())
        .map(|a| std::path::absolute(a).map(|p| p.to_string_lossy().into_owned()).unwrap_or_else(|_| a.clone()))
        .collect();
    // the program a file was opened with, when a tool was started on it and handed it over (dotany-base's tabs.rs)
    let program = args.iter().find_map(|a| a.strip_prefix(dotany_base::tabs::OPENED_WITH)).map(str::to_string);
    if let Some(w) = app.get_webview_window("main") {
        // whichever tab is showing comes forward, with the files that came as tabs beside it
        if crate::tabs::on() || !files.is_empty() {
            if !files.is_empty() {
                crate::tabs::open(files, program);
            } else if let Some(p) = place {
                crate::tabs::home();
                let _ = w.emit("go", p);
            } else if !quiet {
                crate::tabs::raise();
            }
            return;
        }
        if !quiet {
            let _ = w.show();
            let _ = w.unminimize();
            let _ = w.set_focus();
            dotany_base::shown(&w);
            if let Some(p) = place {
                let _ = w.emit("go", p);
            }
        }
        return;
    }
    // started for a file: its tab is the window that shows. One whose tool isn't installed is for DotAny's page to say
    let (files, missing): (Vec<String>, Vec<String>) = files.into_iter().partition(|f| {
        let named = program.as_deref().and_then(|p| FAMILY.iter().find(|m| m.exe == p));
        named.or_else(|| member_for(f)).and_then(exe_of).is_some()
    });
    let (hidden, missing) = (quiet || !files.is_empty(), missing.into_iter().next());
    let opened = open_main(app, hidden, place, missing);
    if opened && !files.is_empty() {
        crate::tabs::open(files, program);
    }
}

/// Makes DotAny's own window; `hidden`: ready, but out of sight. `place`: the page it starts on. `open`: a file whose
/// tool isn't installed, for the page to say so. False when it can't be made, or is there already.
fn open_main(app: &AppHandle, hidden: bool, place: Option<&str>, open: Option<String>) -> bool {
    let opened = dotany_base::open_window_as(
        app,
        WindowSpec {
            label: "main",
            page: "index.html",
            size: TOOL.size,
            min_size: TOOL.min_size,
            visible: !hidden,
            extra: json!({ "view": "main", "hidden": hidden, "place": place, "packaged": packaged(), "open": open }),
        },
    );
    #[cfg(windows)]
    if let Ok(w) = &opened {
        tray::keep_on_close(w);
    }
    opened.is_ok()
}

/// DotAny's window brought back (the notification area's icon or its Open DotAny, a tool's Update), on its Tools page
/// with `tools`.
pub(crate) fn show_main(app: &AppHandle, tools: Option<()>) {
    let args: Vec<String> = tools.map(|_| system::TOOLS_LINK.to_string()).into_iter().collect();
    act(app, &args);
}

/// Windows: the main window's close button puts DotAny in the notification area (it keeps running; the icon's Quit
/// DotAny ends it). False when it can't (the converter's window, the Mac, no icon yet): then the window closes as before.
/// With files open as tabs, they close first, each asking about what isn't saved, as from any tab. Alt+F4 and the
/// taskbar's Close do the same (`tray::keep_on_close`); an installer ending DotAny to update it still ends it.
#[tauri::command]
fn hub_to_tray(window: WebviewWindow) -> bool {
    #[cfg(windows)]
    if window.label() == "main" && tray::is_shown(window.app_handle()) {
        if crate::tabs::on() {
            crate::tabs::leave(false);
            return true;
        }
        return window.hide().is_ok();
    }
    let _ = window;
    false
}

/// The notification area's Quit DotAny: files open as tabs close first, asking about what isn't saved.
#[cfg(windows)]
pub(crate) fn quit(app: &AppHandle) {
    if crate::tabs::on() { crate::tabs::leave(true) } else { app.exit(0) }
}

/// The notification area's words, in the person's language: the page sends them as it starts and when the language
/// changes. Nothing on the Mac.
#[tauri::command]
fn hub_tray_words(app: AppHandle, words: serde_json::Value) {
    #[cfg(windows)]
    if let Ok(w) = serde_json::from_value(words) {
        tray::set_words(&app, w);
    }
    #[cfg(not(windows))]
    let _ = (app, words);
}

/// The Mac's notification delegate, on a click: DotAny on its Tools page, as the link does on Windows.
#[cfg(target_os = "macos")]
pub(crate) fn open_tools(app: &AppHandle) {
    act(app, &[system::TOOLS_LINK.to_string()]);
}

/// The right-click menu starts one DotAny per chosen file: those that come within a moment of the first join its window.
fn open_converter(app: &AppHandle, files: Vec<String>) {
    // the Mac's Quick Action reaching a DotAny started at login: it takes its place in the Dock with the window
    #[cfg(target_os = "macos")]
    let _ = app.set_activation_policy(tauri::ActivationPolicy::Regular);
    let wins = app.state::<Windows>();
    let mut fresh = wins.fresh.lock().unwrap();
    if let Some((label, ready)) = fresh.as_ref() {
        if ready.map_or(true, |at| at.elapsed().as_millis() < 2500) {
            if let Some(w) = app.get_webview_window(label) {
                wins.waiting.lock().unwrap().push((label.clone(), files));
                let _ = w.emit_to(label.as_str(), "convert-add", ());
                return;
            }
        }
    }
    let label = format!("convert-{}", wins.count.fetch_add(1, Ordering::Relaxed) + 1);
    if let Ok(w) = dotany_base::open_window_as(
        app,
        WindowSpec {
            label: &label,
            page: "index.html",
            size: (560.0, 384.0),
            min_size: (440.0, 340.0),
            visible: true,
            extra: json!({ "view": "convert", "files": files }),
        },
    ) {
        let _ = w.set_focus();
        *fresh = Some((label, None));
    }
}

/// The converter window's page is ready: the files that came for it meanwhile, and from now a moment more for others.
#[tauri::command]
fn convert_waiting(window: WebviewWindow, wins: State<Windows>, ready: bool) -> Vec<String> {
    let label = window.label().to_string();
    if ready {
        if let Some((l, at)) = wins.fresh.lock().unwrap().as_mut() {
            if *l == label && at.is_none() {
                *at = Some(Instant::now());
            }
        }
    }
    let mut waiting = wins.waiting.lock().unwrap();
    let mine = waiting.iter().filter(|(l, _)| *l == label).flat_map(|(_, f)| f.clone()).collect();
    waiting.retain(|(l, _)| *l != label);
    mine
}

// ---------- the family: who is installed, and the shared recent list ----------

#[derive(Serialize)]
struct Installed {
    key: &'static str,
    name: &'static str,
    exts: &'static [&'static str],
    rare: &'static [&'static str],
    installed: bool,
    version: Option<String>,
}

#[tauri::command(async)]
fn hub_tools() -> Vec<Installed> {
    FAMILY
        .iter()
        .map(|m| {
            let exe = exe_of(m);
            Installed {
                key: m.key,
                name: m.name,
                exts: m.exts,
                rare: m.rare,
                installed: exe.is_some(),
                version: exe.as_deref().and_then(system::version_of),
            }
        })
        .collect()
}

#[derive(Serialize)]
struct RecentFile {
    path: String,
    name: String,
    /// the tool that opened it last, by DotAny's key; "" when that tool isn't one DotAny knows
    tool: String,
    at: u64,
    size: u64,
    gone: bool,
    /// the converter takes it: the row offers Convert
    convertible: bool,
}

#[tauri::command(async)]
fn hub_recents(state: State<Base>) -> Vec<RecentFile> {
    family::recents(&state.family_dir)
        .files
        .into_iter()
        .map(|r| {
            let meta = std::fs::metadata(&r.path).ok().filter(|m| m.is_file());
            let tool = FAMILY
                .iter()
                .find(|m| m.folder == r.tool)
                .or_else(|| member_for_ext(&ext_of(&r.path)))
                .map(|m| m.key)
                .unwrap_or("");
            RecentFile {
                name: file_name(Path::new(&r.path)),
                tool: tool.to_string(),
                at: r.at,
                size: meta.as_ref().map_or(0, |m| m.len()),
                gone: meta.is_none(),
                convertible: can_convert(&r.path),
                path: r.path,
            }
        })
        .collect()
}

#[tauri::command(async)]
fn hub_forget(state: State<Base>, path: String) {
    family::forget_recent(&state.family_dir, &path);
}

#[tauri::command(async)]
fn hub_clear(state: State<Base>) {
    family::clear_recents(&state.family_dir);
}

/// Starts `tool` (by key; by the file's kind when empty) on `path`. The tool puts it on the recent list itself.
#[tauri::command(async)]
fn hub_open(path: String, tool: String) -> &'static str {
    if !Path::new(&path).is_file() {
        return "missing";
    }
    let Some(m) = member(&tool).or_else(|| member_for(&path)) else { return "refused" };
    let Some(exe) = exe_of(m) else { return "uninstalled" };
    // a tab in DotAny's window. Otherwise a window of its own; on the Mac an .app is opened the system's way (`open -a`),
    // so a tool already open takes the file
    let started = if crate::tabs::on() {
        crate::tabs::open(vec![path], None);
        true
    } else {
        dotany_base::platform::launch(&exe, Path::new(&path))
    };
    if started { "ok" } else { "failed" }
}

/// Starts `tool` on a new file: `--new=xlsx`. A tool that makes new files starts one; any other opens empty.
#[tauri::command(async)]
fn hub_new(tool: String, ext: String) -> &'static str {
    let Some(m) = member(&tool) else { return "refused" };
    let Some(exe) = exe_of(m) else { return "uninstalled" };
    if crate::tabs::on() {
        crate::tabs::make(&tool, &ext);
        return "ok";
    }
    #[cfg(not(windows))]
    if let Some(started) = new_on_mac(m, &exe, &ext) {
        return if started { "ok" } else { "failed" };
    }
    let arg = if ext.is_empty() { "--new".to_string() } else { format!("--new={}", ext.trim_start_matches('.')) };
    if std::process::Command::new(exe).arg(arg).spawn().is_ok() { "ok" } else { "failed" }
}

/// The tabs, told which tool opens what.
fn start_tabs(app: &AppHandle) {
    fn with_exe(m: &'static Member) -> Option<(&'static str, PathBuf)> {
        // the Mac: a tab is started as the program it is, inside its .app, for it to hear whose tab it is
        let inside = |e: PathBuf| match e.extension() {
            Some(x) if x == "app" => e.join("Contents").join("MacOS").join(m.exe),
            _ => e,
        };
        exe_of(m).map(|e| (m.key, inside(e)))
    }
    let on = tabs_on(app);
    let (page, recent, aside, own, tools) = (app.clone(), app.clone(), app.clone(), app.clone(), app.clone());
    let app = app.clone();
    let family = crate::tabs::Family {
        tool_for: |path, program| {
            let named = program.and_then(|p| FAMILY.iter().find(|m| m.exe == p));
            named.or_else(|| member_for(path)).and_then(with_exe)
        },
        tool: |key| member(key).and_then(with_exe),
        exts: || FAMILY.iter().flat_map(|m| m.exts.iter().chain(m.rare.iter()).copied()).collect(),
        likely: Box::new(move || {
            let files = family::recents(&recent.state::<Base>().family_dir).files;
            let mut keys: Vec<&'static str> = Vec::new();
            let used = files.iter().filter_map(|r| FAMILY.iter().find(|m| m.folder == r.tool)).map(|m| m.key);
            used.chain(["text"]).for_each(|k| {
                if !keys.contains(&k) {
                    keys.push(k);
                }
            });
            keys
        }),
        page: Box::new(move || {
            let app = own.clone();
            std::thread::spawn(move || open_main(&app, true, None, None));
        }),
        missing: Box::new(move |path| {
            let _ = page.emit_to("main", "open-file", path);
        }),
        tools: Box::new(move || {
            let _ = tools.emit_to("main", "go", "tools");
        }),
        aside: Box::new(move || {
            // the Mac: DotAny stays in the Dock without a window, as every program there does
            #[cfg(windows)]
            if !tray::is_shown(&aside) {
                return false;
            }
            aside.get_webview_window("main").is_some_and(|w| w.hide().is_ok())
        }),
        #[cfg(target_os = "macos")]
        end: Box::new(move || dotany_base::platform::end(&app)),
        #[cfg(not(target_os = "macos"))]
        end: Box::new(move || app.exit(0)),
    };
    crate::tabs::start(family, on);
}

/// The system's open dialog, for any kind of file the family opens.
#[tauri::command(async)]
fn hub_pick(window: WebviewWindow, label: String, many: bool) -> Vec<String> {
    let exts = ALL_EXTS.get_or_init(|| {
        let mut v: Vec<&str> = FAMILY
            .iter()
            .flat_map(|m| m.exts.iter().chain(m.rare.iter()).copied())
            .chain(convertible().iter().copied())
            .collect();
        v.sort();
        v.dedup();
        v
    });
    // the Mac: the family's open panel, as the hub window's sheet (and a test's answer in its place)
    #[cfg(target_os = "macos")]
    let picked = {
        use dotany_base::platform::{Pick, ask_open, user_dir};
        let _ = label;
        ask_open(&window, exts.as_slice(), Some(user_dir("Documents")), if many { Pick::Files } else { Pick::File })
    };
    #[cfg(not(target_os = "macos"))]
    let picked = {
        let mut dialog = rfd::FileDialog::new().set_parent(&window).add_filter(label, exts);
        if let Some(dir) = dotany_base::platform::user_dir("Documents").to_str() {
            dialog = dialog.set_directory(dir);
        }
        if many { dialog.pick_files().unwrap_or_default() } else { dialog.pick_file().into_iter().collect() }
    };
    picked.into_iter().map(|p| p.to_string_lossy().into_owned()).collect()
}

#[derive(Serialize)]
struct FileInfo {
    path: String,
    name: String,
    size: u64,
}

#[tauri::command(async)]
fn hub_files(paths: Vec<String>) -> Vec<FileInfo> {
    paths
        .into_iter()
        .filter(|p| Path::new(p).is_file())
        .map(|p| FileInfo {
            name: file_name(Path::new(&p)),
            size: std::fs::metadata(&p).map_or(0, |m| m.len()),
            path: p,
        })
        .collect()
}

// ---------- the converter ----------

fn paths(list: &[String]) -> Vec<PathBuf> {
    list.iter().map(PathBuf::from).collect()
}

#[tauri::command(async)]
fn convert_targets(files: Vec<String>) -> serde_json::Value {
    match convert::targets(&paths(&files)) {
        Ok(t) => json!({ "family": t.family, "formats": t.formats }),
        Err(r) => json!({ "refused": r }),
    }
}

/// Which of these files the converter takes (the recent list's Convert).
#[tauri::command(async)]
fn convert_takes(files: Vec<String>) -> Vec<bool> {
    files.iter().map(|f| can_convert(f)).collect()
}

#[tauri::command(async)]
fn convert_estimate(files: Vec<String>, target: String, quality: u8, tone: String, pack: String) -> u64 {
    convert::estimate(&paths(&files), &target, &convert::options(quality, &tone, &pack, "", ""))
}

/// Writes the new files beside the originals, never over anything, telling the window how far it is. The new files go
/// on the shared recent list under the tool that opens them, those finished before a stop included.
#[tauri::command(async)]
fn convert_run(
    window: WebviewWindow,
    state: State<Base>,
    files: Vec<String>,
    target: String,
    quality: u8,
    tone: String,
    pack: String,
    picture: Option<String>,
    lang: Option<String>,
) -> serde_json::Value {
    let label = window.label().to_string();
    let result = convert::convert(
        &paths(&files),
        &target,
        &convert::options(quality, &tone, &pack, picture.as_deref().unwrap_or(""), lang.as_deref().unwrap_or("")),
        |p| {
            let _ = window.emit_to(label.as_str(), "convert-progress", p);
        },
    );
    let remember = |out: &[PathBuf]| -> Vec<String> {
        let out: Vec<String> = out.iter().map(|p| p.to_string_lossy().into_owned()).collect();
        for p in out.iter().rev() {
            let folder = member_for_ext(&ext_of(p)).map_or("", |m| m.folder);
            family::add_recent(&state.family_dir, folder, p);
        }
        out
    };
    match result {
        Ok(out) => json!({ "status": "done", "files": remember(&out) }),
        // the reason is the crate's own ({ kind, detail }); the page says it in the family's words
        Err(e) => {
            json!({ "status": "failed", "reason": e.reason, "file": file_name(&e.file), "files": remember(&e.done) })
        }
    }
}

// ---------- settings the system holds: starting with it, the file manager's menu, default apps ----------

#[tauri::command(async)]
fn autostart_get() -> bool {
    system::autostart()
}

#[tauri::command(async)]
fn autostart_set(on: bool) -> bool {
    system::set_autostart(on);
    system::autostart()
}

#[tauri::command(async)]
fn shell_menu_get() -> bool {
    system::shell_menu(convertible())
}

#[tauri::command(async)]
fn shell_menu_set(on: bool, label: String) -> bool {
    system::set_shell_menu(convertible(), on, &label);
    system::shell_menu(convertible())
}

/// Which kinds of file a DotAny program opens now, as Windows has it.
#[tauri::command(async)]
fn default_apps() -> serde_json::Map<String, serde_json::Value> {
    FAMILY.iter().flat_map(|m| m.exts.iter()).map(|e| (e.to_string(), system::opens_with_dotany(e).into())).collect()
}

/// The Mac lets DotAny choose: each of `exts` is opened by its tool from now on (`on`), or by the program that opened it
/// before. Answers what the system says now for every kind, as `default_apps` does. Windows changes nothing here (its
/// page sends the person to Windows' own settings) and only answers.
#[tauri::command(async)]
fn default_set(state: State<Base>, exts: Vec<String>, on: bool) -> serde_json::Map<String, serde_json::Value> {
    #[cfg(target_os = "macos")]
    for ext in &exts {
        let Some(m) = FAMILY.iter().find(|m| m.exts.contains(&ext.as_str())) else { continue };
        system::set_default(exe_of(m).as_deref(), ext, on, &state.data_dir);
    }
    #[cfg(not(target_os = "macos"))]
    let _ = (state, exts, on);
    default_apps()
}

/// The name a tool goes by in Windows' Default apps: `DotAny <name>`, as the installer registers it in
/// RegisteredApplications (installer/src-tauri/src/reg.rs, with its component's name in installer/payload.json).
/// The three must agree: for a name that is not registered, Windows shows its whole list instead of the tool's page.
fn registered(m: &Member) -> String {
    format!("DotAny {}", m.name)
}

/// Windows' Default apps: one tool's own page (by its key), or the whole list. A tool that isn't installed has nothing
/// registered, so it never gets a page that would only be the whole list under its name.
#[tauri::command(async)]
fn open_default_apps(tool: Option<String>) -> String {
    let m = tool.as_deref().and_then(member).filter(|m| !m.exts.is_empty() && exe_of(m).is_some());
    // a packaged DotAny's programs are known to Windows by their ids in its manifest, not by registered names
    #[cfg(windows)]
    if dotany_base::platform::packaged() {
        return system::open_packaged_default_apps(m.map(|m| m.key));
    }
    system::open_default_apps(m.map(registered).as_deref())
}

// ---------- the Microsoft Store's DotAny beside one from the website ----------
//
// Two DotAnys on one computer show every program twice in Open with and in the right-click menu. The first time the
// packaged DotAny opens beside one that DotAny-Setup.exe installed, it asks once whether to uninstall that one; the
// settings are one file both read, so they stay either way.

/// The Microsoft Store's DotAny, once no DotAny from DotAny-Setup.exe is here: every kind of file the person had chosen
/// that one for opens with the package's tool again (`system::restore_chosen`). At each start, so a person who
/// uninstalled the other one themselves gets their choices back too.
#[cfg(windows)]
fn restore_chosen() {
    if !dotany_base::platform::packaged() || system::installed_copy().is_some() {
        return;
    }
    // the kinds as the package's manifest has them (every one each tool opens), each tool's ProgIDs named as
    // DotAny-Setup.exe names them, by the tool's name
    let kinds: Vec<(String, String, String)> = system::package_file_types()
        .into_iter()
        .filter_map(|(exe, exts)| {
            let m = FAMILY.iter().find(|m| format!("{}.exe", m.exe).eq_ignore_ascii_case(&exe))?;
            Some(exts.into_iter().map(move |e| (format!("DotAny.{}.{e}", m.name.replace(' ', "")), e, exe.clone())))
        })
        .flatten()
        .collect();
    system::restore_chosen(&kinds);
}

/// Set when the person has said no. Not set when the other copy was removed: a copy installed from the website again
/// later is asked about again. (An earlier name of this flag, "dotany-hub-other-copy-answered", was also set after a
/// removal, so it is left unread.)
const OTHER_COPY_DECLINED: &str = "dotany-hub-other-copy-declined";

/// The other copy's folder, when this DotAny is the Store's, one from the website is there, and the person hasn't
/// said no.
#[tauri::command(async)]
fn other_copy(app: AppHandle) -> Option<String> {
    #[cfg(windows)]
    {
        if !dotany_base::platform::packaged()
            || app.state::<Base>().settings.lock().unwrap().values.contains_key(OTHER_COPY_DECLINED)
        {
            return None;
        }
        system::installed_copy().map(|r| r.display().to_string())
    }
    #[cfg(not(windows))]
    {
        let _ = app;
        None
    }
}

/// The person's answer: `remove` uninstalls the other copy (true once it is gone). Not asked again after a no; asked
/// again at the next start when the uninstall couldn't finish, and whenever a copy from the website is there again.
#[tauri::command(async)]
fn other_copy_answer(app: AppHandle, remove: bool) -> bool {
    #[cfg(windows)]
    let done = !remove
        || system::installed_copy().is_some_and(|root| {
            system::remove_installed_copy(&root, &app.state::<Base>().data_dir.join("other-copy.log"))
        });
    #[cfg(windows)]
    if done && remove {
        restore_chosen();
    }
    #[cfg(not(windows))]
    let done = !remove;
    if !remove {
        let state = app.state::<Base>();
        let mut settings = state.settings.lock().unwrap();
        settings.values.insert(OTHER_COPY_DECLINED.into(), "1".into());
        dotany_base::settings::store(&state.data_dir, &settings);
    }
    done && remove
}

// ---------- feedback (feedback.rs does the work) ----------

/// Send: the text goes to the receiver; the page gets "sent", or why it was not ("offline", "many", "later", "long",
/// "refused", or "offline-mode": offline mode is on and nothing was tried) and keeps the text, which also waits in
/// DotAny's folder until it is sent.
#[tauri::command(async)]
fn send_feedback(app: AppHandle, state: State<Base>, text: String, lang: String) -> &'static str {
    if family::offline_in(&state.family_dir) {
        return "offline-mode";
    }
    let version = app.package_info().version.to_string();
    let agent = format!("DotAny/{version}");
    feedback::send_and_keep(&feedback::Place::from_env(), &agent, &state.data_dir, &text, &version, &lang).word()
}

/// The text a press of Send could not send, to put back in the box.
#[tauri::command(async)]
fn feedback_draft(state: State<Base>) -> Option<String> {
    feedback::draft(&state.data_dir)
}

// ---------- notices: the Notices page (notice.rs does the work) ----------
//
// The list is fetched at most once a day while DotAny runs (`daily_notices`) and again whenever the page asks for it;
// each fetch that brings a list sends it to the page as the `notices` event. Pressing an emoji or picking an option is
// sent at once, and the answer brings that notice's numbers back.

#[derive(Default)]
struct Notices {
    /// the kept list and what this person did are read and written one at a time
    files: Mutex<()>,
    /// presses are sent one at a time, each once the one before it is answered: a change of vote names the option it
    /// takes the vote from, which is known only then
    sending: Mutex<()>,
    /// a fetch is under way: a second one is not started
    busy: AtomicBool,
}

fn notice_agent(app: &AppHandle) -> String {
    format!("DotAny/{}", app.package_info().version)
}

/// What the page is given: the list as kept, and what this person did (their emoji, their votes, the newest notice
/// they have seen).
fn notice_payload(data_dir: &Path) -> serde_json::Value {
    let mine = notice::mine(data_dir);
    json!({ "notices": notice::kept_feed(data_dir).notices, "mine": { "reacts": mine.reacts, "votes": mine.votes, "seen": mine.seen } })
}

/// Fetches the list once, if none is being fetched and offline mode is off; a list that came is kept and sent to the
/// page. A failed fetch leaves the kept list as it is.
fn refresh_notices(app: &AppHandle) {
    if offline(app) {
        return;
    }
    let state = app.state::<Notices>();
    if state.busy.swap(true, Ordering::SeqCst) {
        return;
    }
    let got = notice::fetch(&notice::Place::from_env(), &notice_agent(app));
    let data_dir = app.state::<Base>().data_dir.clone();
    if let Ok(feed) = got {
        let _held = state.files.lock().unwrap();
        notice::keep_feed(&data_dir, &feed);
        let mut mine = notice::mine(&data_dir);
        mine.trim(&feed);
        mine.fetched = family::now_ms();
        notice::keep_mine(&data_dir, &mine);
        let _ = app.emit("notices", notice_payload(&data_dir));
    }
    state.busy.store(false, Ordering::SeqCst);
}

/// The list as kept, at once; with `fetch`, a fetch follows in the background and comes as the `notices` event.
#[tauri::command(async)]
fn notice_list(app: AppHandle, fetch: bool) -> serde_json::Value {
    let data_dir = app.state::<Base>().data_dir.clone();
    let notices = app.state::<Notices>();
    let now = {
        let _held = notices.files.lock().unwrap();
        notice_payload(&data_dir)
    };
    if fetch {
        let a = app.clone();
        std::thread::spawn(move || refresh_notices(&a));
    }
    now
}

/// One press of an emoji on a notice; the answer is `{ result, reacts }`.
#[tauri::command(async)]
fn notice_react(app: AppHandle, id: String, emoji: String, on: bool) -> serde_json::Value {
    if offline(&app) {
        return json!({ "result": "offline-mode" });
    }
    let notices = app.state::<Notices>();
    let _turn = notices.sending.lock().unwrap();
    let answer = notice::react(&notice::Place::from_env(), &notice_agent(&app), &id, &emoji, on);
    let data_dir = app.state::<Base>().data_dir.clone();
    let _held = notices.files.lock().unwrap();
    let mut feed = notice::kept_feed(&data_dir);
    let mut mine = notice::mine(&data_dir);
    match &answer {
        notice::Answer::Reacts(_) => mine.set_pressed(&id, &emoji, on),
        notice::Answer::Gone => feed.notices.retain(|n| n.id != id),
        _ => {}
    }
    notice::apply(&mut feed, &id, &answer);
    notice::keep_feed(&data_dir, &feed);
    mine.trim(&feed);
    notice::keep_mine(&data_dir, &mine);
    let reacts = feed.notices.iter().find(|n| n.id == id).map(|n| n.reacts.clone()).unwrap_or_default();
    json!({ "result": answer.word(), "reacts": reacts })
}

/// One vote on a notice's poll, or a change of it; the answer is `{ result, votes }`.
#[tauri::command(async)]
fn notice_vote(app: AppHandle, id: String, option: usize) -> serde_json::Value {
    if offline(&app) {
        return json!({ "result": "offline-mode" });
    }
    let notices = app.state::<Notices>();
    let _turn = notices.sending.lock().unwrap();
    let data_dir = app.state::<Base>().data_dir.clone();
    let from = notice::mine(&data_dir).votes.get(&id).copied();
    if from == Some(option) {
        return json!({ "result": "ok" });
    }
    let answer = notice::vote(&notice::Place::from_env(), &notice_agent(&app), &id, option, from);
    let _held = notices.files.lock().unwrap();
    let mut feed = notice::kept_feed(&data_dir);
    let mut mine = notice::mine(&data_dir);
    match &answer {
        notice::Answer::Votes(_) => {
            mine.votes.insert(id.clone(), option);
        }
        notice::Answer::Gone => feed.notices.retain(|n| n.id != id),
        _ => {}
    }
    notice::apply(&mut feed, &id, &answer);
    notice::keep_feed(&data_dir, &feed);
    mine.trim(&feed);
    notice::keep_mine(&data_dir, &mine);
    let votes = feed.notices.iter().find(|n| n.id == id).and_then(|n| n.votes.clone());
    json!({ "result": answer.word(), "votes": votes })
}

/// The newest notice this person has seen, for the mark beside Notices in the side bar.
#[tauri::command(async)]
fn notice_seen(app: AppHandle, id: String) {
    let data_dir = app.state::<Base>().data_dir.clone();
    let notices = app.state::<Notices>();
    let _held = notices.files.lock().unwrap();
    let mut mine = notice::mine(&data_dir);
    if mine.seen != id {
        mine.seen = id;
        notice::keep_mine(&data_dir, &mine);
    }
}

/// At most once a day while DotAny runs, starting a little after it does; in a packaged DotAny too (the Store's
/// updates don't bring notices). Never in a test unless a test receiver is set.
fn daily_notices(app: &AppHandle) {
    if dotany_base::testing() && std::env::var_os("DOTANY_NOTICE_URL").is_none() {
        return;
    }
    let first = std::env::var("DOTANY_NOTICE_FIRST_MS").ok().and_then(|v| v.parse().ok()).unwrap_or(25_000);
    let app = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(std::time::Duration::from_millis(first));
        loop {
            let fetched = notice::mine(&app.state::<Base>().data_dir).fetched;
            if family::now_ms().saturating_sub(fetched) >= DAY_MS {
                refresh_notices(&app);
            }
            std::thread::sleep(std::time::Duration::from_secs(3600));
        }
    });
}

// ---------- updates: Check for Updates and Install (update.rs does the work) ----------
//
// Once a check finds a newer version, it is downloaded and checked in the background and waits as `ready`
// (Update ready to install) until the person presses Update; nothing is ever installed without that press. With
// Auto-download updates turned off a check only checks, and Update downloads and installs in one go.

#[derive(Default)]
struct Updates {
    status: Mutex<Status>,
    /// a check or a download is under way: a second one waits for nothing and gets the state as it is
    busy: AtomicBool,
    /// what was downloaded and checked by itself, waiting for Update (the state is then `ready`): Windows' installer,
    /// the Mac's package
    ready: Mutex<Option<PathBuf>>,
}

/// Auto-download updates: on unless turned off.
const AUTO_DOWNLOAD: &str = "dotany-hub-auto-download";

fn auto_download(app: &AppHandle) -> bool {
    app.state::<Base>().settings.lock().unwrap().values.get(AUTO_DOWNLOAD).map_or(true, |v| v != "0")
}

#[tauri::command(async)]
fn auto_download_get(app: AppHandle) -> bool {
    auto_download(&app)
}

#[tauri::command(async)]
fn auto_download_set(app: AppHandle, on: bool) -> bool {
    {
        let state = app.state::<Base>();
        let mut settings = state.settings.lock().unwrap();
        settings.values.insert(AUTO_DOWNLOAD.into(), if on { "1" } else { "0" }.into());
        dotany_base::settings::store(&state.data_dir, &settings);
    }
    fetch_quietly(&app);
    auto_download(&app)
}

/// Files open as tabs in DotAny's window: on unless turned off.
fn tabs_on(app: &AppHandle) -> bool {
    dotany_base::members::tabs_on(&app.state::<Base>().settings.lock().unwrap().values)
}

#[tauri::command(async)]
fn tabs_get(app: AppHandle) -> bool {
    tabs_on(&app)
}

/// Something `tool` opens is pressed, or a file it opens is carried in: it is started beforehand, for a tab.
#[tauri::command(async)]
fn hub_warm(tool: String) {
    crate::tabs::warm(&tool);
}

#[tauri::command(async)]
fn tabs_set(app: AppHandle, on: bool) -> bool {
    {
        let state = app.state::<Base>();
        let mut settings = state.settings.lock().unwrap();
        settings.values.insert(dotany_base::members::TABS.into(), if on { "1" } else { "0" }.into());
        dotany_base::settings::store(&state.data_dir, &settings);
    }
    crate::tabs::set_on(on);
    tabs_on(&app)
}

/// Offline mode (`family::OFFLINE`, set on the Settings page and followed by every tool): no check, no download. An
/// update already downloaded and checked can still go in: that needs nothing from the internet.
fn offline(app: &AppHandle) -> bool {
    family::offline_in(&app.state::<Base>().family_dir)
}

/// A check has found a newer version and Auto-download updates is on: the download starts by itself, in the background.
fn fetch_quietly(app: &AppHandle) {
    if packaged() || offline(app) {
        return;
    }
    let s = app.state::<Updates>().status.lock().unwrap().clone();
    if !update::fetch_by_itself(&s, auto_download(app)) {
        return;
    }
    let app = app.clone();
    std::thread::spawn(move || {
        fetch(&app, None, false);
    });
}

const DAY_MS: u64 = 86_400_000;
const CHECKED: &str = "dotany-hub-update-checked";

/// What is installed, as the release names it: DotAny itself as "hub", each tool by its key.
fn installed(app: &AppHandle) -> Vec<(String, String)> {
    let mut list = vec![("hub".to_string(), app.package_info().version.to_string())];
    list.extend(
        FAMILY.iter().filter_map(|m| exe_of(m).and_then(|e| system::version_of(&e)).map(|v| (m.key.to_string(), v))),
    );
    list
}

fn kept_manifest(app: &AppHandle) -> PathBuf {
    app.state::<Base>().data_dir.join("update-manifest.json")
}

fn set_status(app: &AppHandle, s: Status) {
    *app.state::<Updates>().status.lock().unwrap() = s.clone();
    tell_tools(app, &s);
    let _ = app.emit("update", s);
    #[cfg(windows)]
    tray::status(app);
}

/// The tools hear what waits, too, each under its top bar (`family::UpdateReady`): a version downloaded and checked is
/// written for the tools it brings newer versions of, and taken away once the newest is installed or another one is
/// found. Every other state leaves it as it is: a check that couldn't get through says nothing about what is already
/// downloaded, and an update going in ends with the tools on the new version, which no longer counts as newer.
fn tell_tools(app: &AppHandle, s: &Status) {
    let dir = &app.state::<Base>().family_dir;
    match s.state.as_str() {
        "ready" => {
            let tools = s.newer.iter().filter_map(|n| member(&n.id).map(|m| (m.folder.to_string(), n.to.clone())));
            family::set_update_ready(
                dir,
                Some(&family::UpdateReady { version: s.version.clone(), tools: tools.collect() }),
            );
        }
        "latest" | "newer" => family::set_update_ready(dir, None),
        _ => {}
    }
}

/// The update's state as it is now (the notification area's icon follows it).
pub(crate) fn update_now(app: &AppHandle) -> Status {
    app.state::<Updates>().status.lock().unwrap().clone()
}

/// The notification area's second line. Update (there is a newer version): straight in, as the Tools page's Update
/// does: the downloaded one, or downloaded now and then installed. Check for Updates: DotAny opens on its Tools page,
/// which shows the check and what it finds.
pub(crate) fn tray_update(app: &AppHandle) {
    let s = update_now(app);
    // offline: the Tools page, which says why nothing is checked or downloaded
    if offline(app) && s.state != "ready" {
        show_main(app, Some(()));
        return;
    }
    if s.state == "ready" || !s.newer.is_empty() {
        update_get(app.clone(), None);
    } else {
        show_main(app, Some(()));
        run_check(app, false);
    }
}

/// The last check's answer, kept with DotAny's settings, read again against what is installed now: within a day of it,
/// a new start knows what that check found without asking again.
fn recall(app: &AppHandle) {
    // a packaged DotAny shares its settings folder with one from DotAny-Setup.exe; that one's kept answer isn't its own
    if packaged() {
        return;
    }
    let state = app.state::<Base>();
    let checked: u64 = state.settings.lock().unwrap().values.get(CHECKED).and_then(|v| v.parse().ok()).unwrap_or(0);
    let Some(m) = std::fs::read(kept_manifest(app)).ok().and_then(|b| update::read_manifest(&b).ok()) else { return };
    if checked > 0 {
        *app.state::<Updates>().status.lock().unwrap() = update::status_of(&m, &installed(app), checked);
    }
}

/// One check, if none is under way. A quiet one (the daily one) leaves the last good answer standing when it fails.
/// None in offline mode: the state stays as it is.
fn run_check(app: &AppHandle, quiet: bool) -> Status {
    if offline(app) {
        return update_now(app);
    }
    let ups = app.state::<Updates>();
    if ups.busy.swap(true, Ordering::SeqCst) {
        return ups.status.lock().unwrap().clone();
    }
    let was = ups.status.lock().unwrap().clone();
    if !quiet {
        set_status(app, Status { state: "checking".into(), ..was.clone() });
    }
    let now = family::now_ms();
    if packaged() {
        let next = store_check(app, &was, now);
        set_status(app, next.clone());
        ups.busy.store(false, Ordering::SeqCst);
        return next;
    }
    let result = update::check(&update::Source::from_env(), &installed(app), now);
    let next = match result {
        Ok(found) => {
            let state = app.state::<Base>();
            let mut settings = state.settings.lock().unwrap();
            settings.values.insert(CHECKED.into(), now.to_string());
            dotany_base::settings::store(&state.data_dir, &settings);
            let _ = dotany_base::atomic::atomic_write(&kept_manifest(app), &found.manifest);
            found.status
        }
        Err(_) if quiet => was.clone(),
        Err(p) => Status { state: p.state().into(), ..was.clone() },
    };
    // a version already downloaded and waiting stays waiting while it is still the newest
    let next = update::after_check(&was, next);
    // which tools were open is the answer to one Update; a check after it doesn't repeat it
    #[cfg(target_os = "macos")]
    let next = Status { open: Vec::new(), ..next };
    if next.state != "ready" {
        *ups.ready.lock().unwrap() = None;
    }
    set_status(app, next.clone());
    ups.busy.store(false, Ordering::SeqCst);
    fetch_quietly(app);
    next
}

/// Whether this DotAny is the Microsoft Store's (a package), which the Store keeps up to date. Never on the Mac.
fn packaged() -> bool {
    dotany_base::platform::packaged()
}

/// Check for Updates in a packaged DotAny: the Store is asked. Its package is DotAny and every tool together, so a
/// newer one is newer for each installed part; Update then opens DotAny's page in the Store (`update_get`). A Store
/// that can't be asked is said as an answer that couldn't be read: it isn't GitHub that was out of reach.
fn store_check(app: &AppHandle, was: &Status, now: u64) -> Status {
    #[cfg(windows)]
    let found = system::store_update();
    #[cfg(not(windows))]
    let found: Result<Option<String>, ()> = Ok(None);
    match found {
        Ok(to) => {
            let newer = match &to {
                Some(to) => {
                    installed(app).into_iter().map(|(id, from)| update::Newer { id, from, to: to.clone() }).collect()
                }
                None => Vec::new(),
            };
            Status {
                state: if newer.is_empty() { "latest" } else { "newer" }.into(),
                checked: now,
                version: to.unwrap_or_default(),
                newer,
                ..Status::default()
            }
        }
        Err(_) => Status { state: "unreadable".into(), ..was.clone() },
    }
}

/// At most once a day while DotAny runs, starting a little after it does; never in a test unless a test release is set.
fn daily_check(app: &AppHandle) {
    if dotany_base::testing() && std::env::var_os("DOTANY_UPDATE_URL").is_none() {
        return;
    }
    // the Microsoft Store updates a packaged DotAny by itself; looking for DotAny-Setup.exe would only offer a second
    // install
    if packaged() {
        return;
    }
    let first = std::env::var("DOTANY_UPDATE_FIRST_MS").ok().and_then(|v| v.parse().ok()).unwrap_or(20_000);
    let app = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(std::time::Duration::from_millis(first));
        loop {
            let checked: u64 = app
                .state::<Base>()
                .settings
                .lock()
                .unwrap()
                .values
                .get(CHECKED)
                .and_then(|v| v.parse().ok())
                .unwrap_or(0);
            if family::now_ms().saturating_sub(checked) >= DAY_MS {
                run_check(&app, true);
            } else {
                // a newer version an earlier check found (kept from before this start) is fetched too
                fetch_quietly(&app);
            }
            std::thread::sleep(std::time::Duration::from_secs(3600));
        }
    });
}

/// The version the update notification was last shown for: one notification per version, however often DotAny starts.
const TOLD: &str = "dotany-hub-update-told";

/// Says that an update is downloaded and checked, once per version, as a system notification in the page's words.
/// Only while the update is `ready`; true when it was shown now.
#[tauri::command(async)]
fn update_notify(app: AppHandle, title: String, body: String) -> bool {
    let s = app.state::<Updates>().status.lock().unwrap().clone();
    if s.state != "ready" || s.version.is_empty() {
        return false;
    }
    let state = app.state::<Base>();
    if state.settings.lock().unwrap().values.get(TOLD) == Some(&s.version) {
        return false;
    }
    if !system::notify(&app, &state.data_dir, &title, &body) {
        return false;
    }
    let mut settings = state.settings.lock().unwrap();
    settings.values.insert(TOLD.into(), s.version);
    dotany_base::settings::store(&state.data_dir, &settings);
    true
}

#[tauri::command]
fn update_status(ups: State<Updates>) -> Status {
    ups.status.lock().unwrap().clone()
}

#[tauri::command(async)]
fn update_check(app: AppHandle) -> Status {
    run_check(&app, false)
}

/// Install (`tool`: one not installed yet) or Update (none) pressed: download, check, and install. A version already
/// downloaded and waiting goes in straight away.
#[tauri::command(async)]
fn update_get(app: AppHandle, tool: Option<String>) -> Status {
    // a packaged DotAny has every tool already, and is updated by the Store: Update opens its page there
    if packaged() {
        #[cfg(windows)]
        system::open_store_page();
        return update_now(&app);
    }
    let waiting = app.state::<Updates>().ready.lock().unwrap().is_some();
    if tool.is_none() && waiting {
        return install(&app);
    }
    if offline(&app) {
        return update_now(&app);
    }
    fetch(&app, tool, true)
}

/// Update once the new version is ready.
#[tauri::command(async)]
fn update_install(app: AppHandle) -> Status {
    install(&app)
}

/// Downloads and checks the release; then installs it when the person asked (`then_install`), or keeps it `ready`.
fn fetch(app: &AppHandle, tool: Option<String>, then_install: bool) -> Status {
    if offline(app) {
        return update_now(app);
    }
    let ups = app.state::<Updates>();
    if ups.busy.swap(true, Ordering::SeqCst) {
        return ups.status.lock().unwrap().clone();
    }
    let was = ups.status.lock().unwrap().clone();
    let add: Vec<String> = tool.into_iter().filter(|t| member(t).is_some()).collect();
    let mut parts: Vec<String> =
        if add.is_empty() { was.newer.iter().map(|n| n.id.clone()).collect() } else { add.clone() };
    // the installer brings every installed part up to the release's version, so those that are behind move too
    for n in &was.newer {
        if !parts.contains(&n.id) {
            parts.push(n.id.clone());
        }
    }
    let base = Status { pct: 0.0, parts: parts.clone(), ..was.clone() };
    set_status(app, Status { state: "downloading".into(), ..base.clone() });
    let src = update::Source::from_env();
    let have = installed(app);
    let a = app.clone();
    let progress_base = base.clone();
    let result = update::download(&src, &have, !add.is_empty(), &update::folder(), &mut |pct| {
        set_status(&a, Status { state: "downloading".into(), pct, ..progress_base.clone() });
    });
    let next = match result {
        Ok(got) if !then_install => {
            *ups.ready.lock().unwrap() = Some(got);
            Status { state: "ready".into(), pct: 1.0, ..base }
        }
        Ok(got) => {
            ups.busy.store(false, Ordering::SeqCst);
            *ups.ready.lock().unwrap() = Some(got);
            return install_with(app, &add);
        }
        Err(p) => Status { state: p.state().into(), pct: 0.0, ..base },
    };
    set_status(app, next.clone());
    ups.busy.store(false, Ordering::SeqCst);
    next
}

fn install(app: &AppHandle) -> Status {
    install_with(app, &[])
}

/// What is downloaded and checked goes in. Windows: the installer starts in its update mode (it asks the person to close
/// the open DotAny programs, closes DotAny and opens it again). The Mac: unless a tool runs from one of the .apps to be
/// replaced (then it waits, still `ready`, naming them: `open`), the .apps are replaced (`update::mac::install`) and
/// DotAny opens again.
fn install_with(app: &AppHandle, add: &[String]) -> Status {
    let ups = app.state::<Updates>();
    let Some(got) = ups.ready.lock().unwrap().clone() else { return ups.status.lock().unwrap().clone() };
    if ups.busy.swap(true, Ordering::SeqCst) {
        return ups.status.lock().unwrap().clone();
    }
    // what waited as ready may be gone or changed since its check (the system empties its temporary folder now and
    // then): it is downloaded and checked again, then goes in, instead of failing
    if !update::still_as_checked(&got) {
        *ups.ready.lock().unwrap() = None;
        ups.busy.store(false, Ordering::SeqCst);
        return fetch(app, add.first().cloned(), true);
    }
    let was = ups.status.lock().unwrap().clone();
    #[cfg(not(target_os = "macos"))]
    let next = {
        if update::launch(&got, &tools_dir(), add) {
            *ups.ready.lock().unwrap() = None;
            Status { state: "installing".into(), pct: 1.0, ..was }
        } else {
            // not started (it changed after its check, and is gone): Update downloads it again rather than retrying it
            *ups.ready.lock().unwrap() = None;
            Status { state: Problem::Failed.state().into(), pct: 0.0, ..was }
        }
    };
    #[cfg(target_os = "macos")]
    let next = {
        let _ = add;
        // the .app where the person put it, also when the system runs it from a temporary copy (App Translocation)
        match dotany_base::platform::own_bundle() {
            // a DotAny not run from its .app (a build folder) has nothing to replace
            None => Status { state: "failed".into(), ..was },
            Some(hub) => {
                let hub = hub.as_path();
                let was = Status { open: Vec::new(), ..was };
                set_status(app, Status { state: "installing".into(), ..was.clone() });
                let root = hub.parent().unwrap_or(Path::new("/"));
                let name = hub.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
                crate::tabs::clear();
                // those take a moment to be gone from the system's list
                let still_open = |apps: &[PathBuf]| {
                    let since = std::time::Instant::now();
                    loop {
                        let open = system::open_from(apps);
                        if open.is_empty() || since.elapsed() > std::time::Duration::from_millis(1500) {
                            return open;
                        }
                        std::thread::sleep(std::time::Duration::from_millis(100));
                    }
                };
                let done = update::mac::install(&got, root, &name, &still_open);
                // in or not, what was downloaded goes (a failed one is fetched again next time); kept while tools that
                // it would replace are open, for Update once they are closed
                if !matches!(done, Err(Problem::Open(_))) {
                    let _ = std::fs::remove_file(&got);
                    *ups.ready.lock().unwrap() = None;
                }
                match done {
                    Ok(_) => {
                        if update::mac::reopen(&root.join(&name)) {
                            // a moment for the page to say Installing…, then this DotAny ends and the new one opens
                            let a = app.clone();
                            std::thread::spawn(move || {
                                std::thread::sleep(std::time::Duration::from_millis(600));
                                a.exit(0);
                            });
                        }
                        Status { state: "installing".into(), pct: 1.0, ..was }
                    }
                    // nothing replaced, nothing quit: the person closes them, then Update again
                    Err(Problem::Open(names)) => Status { state: "ready".into(), open: names, ..was },
                    Err(p) => Status { state: p.state().into(), ..was },
                }
            }
        }
    };
    set_status(app, next.clone());
    ups.busy.store(false, Ordering::SeqCst);
    next
}

// ---------- the start ----------

// Windows has no first-start step: starting with Windows is the installer's to set first (on, unless the person turned
// it off at its last step or the quiet install was told `--no-autostart`) and the person's from then on, in Settings.
// Turning it on here would undo an install that left it off, and a hub started from a build folder has no install
// behind it to decide anything.

/// The Mac has no installer, so there the first start is the first decision: whether it turns the login item (Open
/// DotAny at login) on. The system then tells the person once that DotAny was added to the login items.
#[cfg(any(target_os = "macos", test))]
fn login_item_wanted(started_before: bool, runs_from_app: bool) -> bool {
    // only a DotAny that runs from its .app can be a login item, so a start from a build folder is left unmarked and
    // the first start from the .app decides; once marked, it never decides again, whatever the person has done since
    !started_before && runs_from_app
}

/// The Mac: the first start from the .app turns the login item on and marks it did. With `DOTANY_TEST` set, the Mac's
/// login items are left alone unless `DOTANY_TEST_FIRST_START` is set as well; whoever sets it takes the item away
/// again itself.
#[cfg(target_os = "macos")]
fn first_start(app: &AppHandle) {
    if dotany_base::testing() && std::env::var_os("DOTANY_TEST_FIRST_START").is_none() {
        return;
    }
    let state = app.state::<Base>();
    let mut settings = state.settings.lock().unwrap();
    let started = settings.values.contains_key("dotany-hub-started");
    if !login_item_wanted(started, dotany_base::quickaction::this_app().is_some()) {
        return;
    }
    system::set_autostart(true);
    settings.values.insert("dotany-hub-started".into(), "1".into());
    dotany_base::settings::store(&state.data_dir, &settings);
}

/// What the notification area keeps; nothing on the Mac.
#[cfg(windows)]
fn tray_state() -> tray::Tray {
    tray::Tray::default()
}
#[cfg(not(windows))]
fn tray_state() {}

pub fn run() {
    #[cfg(windows)]
    tray::allow_dark_menus();
    let args: Vec<String> = std::env::args_os().skip(1).map(|a| a.to_string_lossy().into_owned()).collect();
    // a tool asked for through DotAny's command-line alias, the package's only one: started, and nothing else
    #[cfg(windows)]
    if let Some(code) = system::open_with(&args) {
        std::process::exit(code);
    }
    let data_dir = dotany_base::settings::data_dir(&TOOL);
    // the Microsoft Store's DotAny and one from DotAny-Setup.exe can both run (system::single): each has its own inbox
    let inbox = data_dir.join(if dotany_base::platform::packaged() { "inbox-package" } else { "inbox" });
    // another DotAny is running: it has been told what this start was for
    let Ok(single) = system::single(&data_dir, &inbox, &args) else { return };
    let single = std::sync::Arc::new(single);
    // the family calls this again on the Mac when the Dock icon is clicked with no window left (`reopen`): then only the
    // window comes back; the start's own work (the first start, the last check, the daily check, the knocks) is done once
    static STARTED: AtomicBool = AtomicBool::new(false);
    dotany_base::builder_with(&TOOL, move |app, _| {
        let first = !STARTED.swap(true, Ordering::SeqCst);
        if first {
            #[cfg(target_os = "macos")]
            system::listen_for_notices(app);
            #[cfg(target_os = "macos")]
            first_start(app);
            start_tabs(app);
            recall(app);
            daily_check(app);
            daily_notices(app);
            #[cfg(windows)]
            std::thread::spawn(restore_chosen);
        }
        // the Mac opened DotAny as a login item (asked while it starts, as the event that started it is still the
        // current one), or Windows started a packaged DotAny's startup task, which passes no `--autostart`: it gets
        // ready without showing itself, as `--autostart` does
        let args: Vec<String> =
            args.iter().cloned().chain(system::started_at_login().then(|| "--autostart".to_string())).collect();
        act(app, &args);
        if !first {
            return Ok(());
        }
        let (app, single, inbox) = (app.clone(), single.clone(), inbox.clone());
        std::thread::spawn(move || {
            while system::wait_for_knock(&single) {
                let mut knocks: Vec<PathBuf> = std::fs::read_dir(&inbox)
                    .map(|d| d.flatten().map(|e| e.path()).filter(|p| !file_name(p).starts_with('~')).collect())
                    .unwrap_or_default();
                knocks.sort();
                for k in knocks {
                    let asked: Vec<String> =
                        std::fs::read(&k).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default();
                    let _ = std::fs::remove_file(&k);
                    act(&app, &asked);
                }
            }
        });
        Ok(())
    })
    .manage(Windows::default())
    .manage(Updates::default())
    .manage(Notices::default())
    .manage(tray_state())
    .invoke_handler(dotany_base::handler![
        hub_tools,
        hub_recents,
        hub_forget,
        hub_clear,
        hub_open,
        hub_new,
        hub_pick,
        hub_files,
        convert_targets,
        convert_estimate,
        convert_run,
        autostart_get,
        autostart_set,
        shell_menu_get,
        shell_menu_set,
        default_apps,
        default_set,
        open_default_apps,
        other_copy,
        other_copy_answer,
        send_feedback,
        feedback_draft,
        notice_list,
        notice_react,
        notice_vote,
        notice_seen,
        convert_waiting,
        convert_takes,
        update_status,
        update_notify,
        update_check,
        update_get,
        update_install,
        hub_to_tray,
        hub_tray_words,
        auto_download_get,
        auto_download_set,
        hub_warm,
        tabs_get,
        tabs_set
    ])
    .run_family_with(tauri::generate_context!(), |app, paths| {
        // files handed to DotAny itself on the Mac (dropped on its Dock icon, or the converter's Quick Action) go to the
        // converter, as `--convert` and the files after it do on Windows
        let mut args = vec!["--convert".to_string()];
        args.extend(paths.iter().map(|p| p.to_string_lossy().into_owned()));
        act(app, &args);
    })
    .expect("error while running DotAny");
}

#[cfg(test)]
mod tests {
    use super::login_item_wanted;

    /// The Mac's first start decides once, and only from the .app: never again after it has, and never from a build
    /// folder, whatever the person did to the login item in between.
    #[test]
    fn the_login_item_is_decided_once_from_the_app() {
        assert!(login_item_wanted(false, true));
        assert!(!login_item_wanted(true, true), "the person's later choice stands");
        assert!(!login_item_wanted(false, false), "a build folder can't be a login item, and stays undecided");
        assert!(!login_item_wanted(true, false));
    }
}
