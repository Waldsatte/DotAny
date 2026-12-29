//! The Tauri side of DotAny Recorder: what makes this tool itself, and its commands. Everything else is dotany-base.
//! A take is a WAV in the recordings folder, written while it is recorded (the engine, `dotany_recorder_engine`). The open
//! file is the take being listened to; Save As copies it out as WAV, FLAC or MP3 (encode.rs).
//!
//! Recorder keeps a file per window (`dotany_base::builder_per_window`): on the Mac one program shows each take in a
//! window of its own; on Windows each is a program of its own, with one window. There is one
//! recording at a time for the whole program, made by the window that started it: only that window pauses, marks or
//! stops it, and it ends whole when that window closes or the program quits. Another window meanwhile lists, plays,
//! marks, saves and deletes finished takes; it can't start a second recording (`Busy`), nor stop, cut or delete the one
//! being made, nor open its file while it is being written.

use crate::encode::{self, Kind, Quality};
use crate::stream;
use dotany_base::RunFamily;
use dotany_base::atomic::{WriteError, WriteFailure, atomic_produce};
use dotany_base::{FileWindows, PerWindow, Tool, file_name, lock};
use dotany_recorder_engine::record::{self, Failed, Live, Recording};
use dotany_recorder_engine::takes::{self, Mark, Source, Track};
use dotany_recorder_engine::watch::{self, News, Program, Watch};
use dotany_recorder_engine::{Mic, hears_programs, mics, wav};
use serde::Serialize;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, OnceLock};
use tauri::ipc::Channel;
use tauri::{AppHandle, Manager, State, WebviewWindow};

/// Where takes go: the user's Music folder, where they can find them. Tests move the settings folder, and the takes with
/// it.
fn folder(app: &AppHandle) -> PathBuf {
    let base = app.state::<dotany_base::Base>();
    let dir = if std::env::var_os(TOOL.data_env).is_some() {
        base.data_dir.join("takes")
    } else {
        dotany_base::platform::user_dir("Music").join("DotAny Recorder")
    };
    let _ = std::fs::create_dir_all(&dir);
    dir
}

/// Is this file one of ours, in the recordings folder?
fn is_take(app: &AppHandle, path: &Path) -> bool {
    path.parent().is_some_and(|p| dotany_base::same_file(p, &folder(app)))
        && path.extension().is_some_and(|e| e.eq_ignore_ascii_case("wav"))
}

fn is_pcm_wav(path: &Path) -> bool {
    wav::open_info(path).is_some()
}

/// The window's take is put down: the player lets go of it. A window that has gone takes its row with it, and a
/// recording it was making ends there, whole, as it does when the program ends.
fn forget(app: &AppHandle, label: &str) {
    if app.get_webview_window(label).is_none() {
        let gone = app.state::<Docs>().0.remove(label);
        drop(gone);
        let mine = lock(&app.state::<Rec>().0).take_if(|t| t.by == label);
        if let Some(t) = mine {
            let _ = t.recording.finish();
        }
        return;
    }
    if let Some(doc) = app.state::<Docs>().0.get(label) {
        *lock(&doc.0) = None;
    }
}

/// Recorder keeps a take per window and says so in `FileWindows` (`forget`); this is never called.
fn nothing(_: &AppHandle) {}

pub static TOOL: Tool = Tool {
    name: "DotAny Recorder",
    folder: "Recorder",
    data_env: "DOTANY_RECORDER_DATA",
    user_dir: "Music",
    opens_files: true,
    extensions: &["wav"],
    sniff: is_pcm_wav,
    size: (1180.0, 800.0),
    min_size: (480.0, 420.0),
    on_close: nothing,
};

/// The file being listened to. `gen` changes with every open, so the player never plays an earlier file from its cache.
struct Open {
    path: PathBuf,
    gen: u64,
}

/// What one window is listening to, and what it watches the sources with; another window of the program (the Mac) has
/// its own.
#[derive(Default)]
struct Doc(Mutex<Option<Open>>, Mutex<Option<Watch>>);

#[derive(Default)]
struct Docs(PerWindow<Doc>);

impl Docs {
    fn of(&self, window: &WebviewWindow) -> std::sync::Arc<Doc> {
        self.0.of(window.label())
    }
}

/// The take being recorded and the window recording it.
struct Taking {
    by: String,
    recording: Recording,
}

/// The take being recorded, if any: one for the whole program.
#[derive(Default)]
struct Rec(Mutex<Option<Taking>>);

/// One count for the whole program, so a take's address names one take anywhere.
static GEN: AtomicU64 = AtomicU64::new(0);
/// Takes a stopped-short run left behind are brought back once, by the first list any window asks for.
static RECOVERED: OnceLock<Vec<String>> = OnceLock::new();

fn live_path(rec: &Rec) -> Option<PathBuf> {
    lock(&rec.0).as_ref().map(|t| t.recording.path.clone())
}

/// The window recording the take at `path`, if `path` is the take being recorded.
fn recording_by(rec: &Rec, path: &Path) -> Option<String> {
    lock(&rec.0).as_ref().filter(|t| dotany_base::same_file(&t.recording.path, path)).map(|t| t.by.clone())
}

// ---------- opening ----------

#[derive(Serialize)]
#[serde(tag = "status", rename_all = "lowercase")]
enum Opened {
    Ok {
        path: String,
        dir: String,
        name: String,
        size: u64,
        /// The take's own name, which can differ from its file's.
        title: String,
        rate: u32,
        channels: u16,
        frames: u64,
        /// The drawn line: left and right of every bar, 0 to 1000.
        bars: Bars,
        /// The computer's part and the microphone's, when the take has both.
        parts: Option<[Bars; 2]>,
        marks: Vec<Mark>,
        sources: Vec<Source>,
        created: u64,
        take: bool,
        live: bool,
        gen: u64,
    },
    Refused,
    Missing,
    Damaged,
}

type Bars = Vec<[u16; 2]>;

fn bars(line: Vec<[f32; 2]>) -> Bars {
    line.into_iter().map(|b| b.map(|v| (v * 1000.0).round() as u16)).collect()
}

fn open_at(window: &WebviewWindow, path: &Path) -> Opened {
    let (app, label) = (window.app_handle(), window.label());
    let rec = app.state::<Rec>();
    let take = is_take(app, path);
    let meta = if take { takes::read_meta(path) } else { None };
    let dir = path.parent().map(|d| d.to_string_lossy().into_owned()).unwrap_or_default();
    match recording_by(&rec, path) {
        Some(by) if by == label => {
            // the take being recorded: what the page needs to show it, without reading a file that's still growing
            let r = lock(&rec.0);
            let Some(t) = r.as_ref() else { return Opened::Missing };
            return Opened::Ok {
                path: path.to_string_lossy().into_owned(),
                dir,
                name: file_name(path),
                size: 0,
                title: t.recording.meta.name.clone(),
                rate: t.recording.rate,
                channels: 2,
                frames: 0,
                bars: Vec::new(),
                parts: None,
                marks: Vec::new(),
                sources: Vec::new(),
                created: t.recording.meta.created,
                take: true,
                live: true,
                gen: 0,
            };
        }
        Some(by) => {
            // another window is recording it (the Mac): it can't be read while it grows, and that window comes forward
            if let Some(w) = app.get_webview_window(&by) {
                let _ = w.unminimize();
                let _ = w.set_focus();
            }
            return Opened::Damaged;
        }
        None => {}
    }
    let Ok((info, line)) = wav::line(path) else { return Opened::Damaged };
    let part = |t| wav::line(&takes::track_path(path, t)).map(|(_, l)| bars(l)).ok();
    let parts = (take && meta.as_ref().is_some_and(|m| m.two()) && takes::has_tracks(path))
        .then(|| Some([part(Track::Computer)?, part(Track::Mic)?]))
        .flatten();
    let gen = GEN.fetch_add(1, Ordering::Relaxed) + 1;
    *lock(&app.state::<Docs>().of(window).0) = Some(Open { path: path.to_path_buf(), gen });
    dotany_base::opened_in(app, label, path);
    let fallback = path.file_stem().map(|s| s.to_string_lossy().into_owned()).unwrap_or_default();
    Opened::Ok {
        path: path.to_string_lossy().into_owned(),
        dir,
        name: file_name(path),
        size: std::fs::metadata(path).map(|m| m.len()).unwrap_or(0),
        title: meta.as_ref().map_or(fallback, |m| m.name.clone()),
        rate: info.rate,
        channels: info.channels,
        frames: info.frames(),
        bars: bars(line),
        parts,
        marks: meta.as_ref().map_or_else(Vec::new, |m| m.marks()),
        sources: meta.as_ref().map_or_else(Vec::new, |m| m.sources.clone()),
        created: meta.as_ref().map_or(0, |m| m.created),
        take,
        live: false,
        gen,
    }
}

#[tauri::command(async)]
fn open_file(window: WebviewWindow, rec: State<Rec>, path: String) -> Opened {
    let path = std::path::absolute(&path).unwrap_or_else(|_| PathBuf::from(&path));
    if !path.is_file() {
        return Opened::Missing;
    }
    if !TOOL.allowed_name(&file_name(&path)) {
        return Opened::Refused;
    }
    if !is_pcm_wav(&path) && recording_by(&rec, &path).is_none() {
        return Opened::Refused;
    }
    open_at(&window, &path)
}

// ---------- the list ----------

#[derive(Serialize)]
struct Takes {
    folder: String,
    rows: Vec<takes::Row>,
}

/// Every take, newest first. The first time, takes a stopped-short run left behind are brought back first.
#[tauri::command(async)]
fn list_takes(app: AppHandle, rec: State<Rec>) -> Takes {
    let dir = folder(&app);
    RECOVERED.get_or_init(|| takes::recover(&dir));
    let rows = takes::list(&dir, live_path(&rec).as_deref());
    Takes { folder: dir.to_string_lossy().into_owned(), rows }
}

/// The window that has the take at `path` open, if any.
fn open_in(app: &AppHandle, path: &Path) -> Option<String> {
    let docs = app.state::<Docs>();
    let has = |l: &String| {
        let doc = docs.0.get(l);
        doc.is_some_and(|d| lock(&d.0).as_ref().is_some_and(|o| dotany_base::same_file(path, &o.path)))
    };
    app.webview_windows().into_keys().find(has)
}

/// Puts takes in the recycle bin, and answers those that went. Never the one being recorded, nor one another window has
/// open (the Mac), nor a file outside the recordings folder: those stay in the list, as a take another program holds
/// does.
#[tauri::command(async)]
fn delete_takes(window: WebviewWindow, rec: State<Rec>, docs: State<Docs>, paths: Vec<String>) -> Vec<String> {
    let app = window.app_handle();
    let live = live_path(&rec);
    let mut gone = Vec::new();
    for path in paths {
        let p = Path::new(&path);
        let holder = open_in(app, p);
        if !is_take(app, p)
            || live.as_deref().is_some_and(|l| dotany_base::same_file(l, p))
            || holder.as_ref().is_some_and(|l| l != window.label())
        {
            continue;
        }
        // the player lets go of a take before it goes
        if holder.is_some() {
            *lock(&docs.of(&window).0) = None;
        }
        if takes::remove(p) {
            gone.push(path);
        }
    }
    gone
}

/// A take of the list renamed, its file and all that belongs to it. `name` has no extension. Answers the new path, or
/// fails with "exists" or "refused".
#[tauri::command(async)]
fn rename_take(window: WebviewWindow, rec: State<Rec>, path: String, name: String) -> Result<String, String> {
    let (app, from) = (window.app_handle(), PathBuf::from(&path));
    if !is_take(app, &from) || recording_by(&rec, &from).is_some() {
        return Err("refused".into());
    }
    let name = format!("{name}.wav");
    // the open one as Rename… in the file menu does it, so its window goes on with the new name
    if let Some(label) = open_in(app, &from) {
        return dotany_base::rename_open_in(app, &label, &name)
            .map(|p| p.to_string_lossy().into_owned())
            .map_err(str::to_string);
    }
    let to = dotany_base::rename_target(&from, &name)?;
    if takes::taken(&from, &to) {
        return Err("exists".into());
    }
    if to != from {
        std::fs::rename(&from, &to).map_err(|e| dotany_base::rename_failed(&e))?;
        dotany_base::renamed_recent(app, &from, &to);
    }
    takes::follow(&from, &to);
    Ok(to.to_string_lossy().into_owned())
}

// ---------- what can be recorded ----------

#[tauri::command(async)]
fn list_mics() -> Vec<Mic> {
    mics()
}

/// Starts telling this window's page what can be recorded and how loud each is, while `set_watch` says so. Answers
/// whether programs and the whole computer can be recorded here.
#[tauri::command(async)]
fn watch_sources(window: WebviewWindow, docs: State<Docs>, on_data: Channel<News>) -> bool {
    let watch = Watch::start(Box::new(move |n| drop(on_data.send(n))));
    *lock(&docs.of(&window).1) = Some(watch);
    hears_programs()
}

/// Whether the page is looking (`on`), and whether it wants to hear the microphone: that opens it, which the system shows
/// the person. On the Mac it would also ask them, before they have begun anything, so there it stays shut.
#[tauri::command(async)]
fn set_watch(window: WebviewWindow, docs: State<Docs>, on: bool, hear: bool, mic: Option<String>) {
    let hear = hear && (cfg!(not(target_os = "macos")) || dotany_recorder_engine::tones());
    if let Some(w) = lock(&docs.of(&window).1).as_ref() {
        w.set(on, hear.then_some(mic));
    }
}

/// The names and icons of the programs in a take, which may no longer be running.
#[tauri::command(async)]
fn programs(ids: Vec<String>) -> Vec<Program> {
    ids.iter().map(|id| watch::program(id)).collect()
}

// ---------- recording ----------

#[derive(Serialize)]
#[serde(tag = "status", rename_all = "lowercase")]
enum Started {
    Ok {
        path: String,
        title: String,
        rate: u32,
        created: u64,
    },
    /// No microphone to record from, or it couldn't be opened.
    Nomic,
    /// A recording is already being made, in this window or another (the Mac).
    Busy,
    /// The Mac's answer to whether this program may hear the microphone is no (`mic_mac`).
    #[cfg_attr(not(target_os = "macos"), allow(dead_code))]
    Denied,
    Failed {
        detail: String,
    },
}

#[tauri::command(async)]
fn start_recording(
    window: WebviewWindow,
    rec: State<Rec>,
    docs: State<Docs>,
    name: String,
    lit: Vec<Source>,
    mic: Option<String>,
    on_data: Channel<Live>,
) -> Started {
    let (app, label) = (window.app_handle(), window.label());
    // the Mac asks the person first (the first time), and a no means silence: the take doesn't start
    #[cfg(target_os = "macos")]
    if !dotany_recorder_engine::tones() && lock(&rec.0).is_none() && !crate::mic_mac::allowed() {
        return Started::Denied;
    }
    let mut slot = lock(&rec.0);
    if slot.is_some() {
        return Started::Busy;
    }
    // what was open in this window is put down: it now shows the take being made. The recording hears the microphone from
    // here on, so the watch lets go of it
    dotany_base::close_file_in(app, label);
    if let Some(w) = lock(&docs.of(&window).1).as_ref() {
        w.set(true, None);
    }
    let path = takes::new_path(&folder(app), &name);
    // a name already there is numbered, and the take is called what its file is
    let name = path.file_stem().map_or(name, |s| s.to_string_lossy().into_owned());
    match record::start(path, name, lit, mic, Box::new(move |l| drop(on_data.send(l)))) {
        Ok(r) => {
            let out = Started::Ok {
                path: r.path.to_string_lossy().into_owned(),
                title: r.meta.name.clone(),
                rate: r.rate,
                created: r.meta.created,
            };
            *slot = Some(Taking { by: label.to_string(), recording: r });
            out
        }
        Err(Failed::NoMic) => Started::Nomic,
        Err(Failed::NoSource) => Started::Failed { detail: "no source".into() },
        Err(Failed::Disk(detail)) => Started::Failed { detail },
    }
}

/// What the recording takes in from now on, from the window making it only.
#[tauri::command(async)]
fn light_sources(window: WebviewWindow, rec: State<Rec>, lit: Vec<Source>) {
    if let Some(t) = lock(&rec.0).as_ref().filter(|t| t.by == window.label()) {
        t.recording.light(lit);
    }
}

/// Pauses or resumes the recording, from the window making it only.
#[tauri::command(async)]
fn pause_recording(window: WebviewWindow, rec: State<Rec>, paused: bool) -> u64 {
    let slot = lock(&rec.0);
    let Some(t) = slot.as_ref().filter(|t| t.by == window.label()) else { return 0 };
    t.recording.pause(paused);
    t.recording.frames()
}

/// Changes the marks of the take this window is recording, or of the one it has open, and answers them as they are kept.
/// `at` is how far the recording is, in seconds.
fn change_marks(
    window: &WebviewWindow,
    rec: &Rec,
    docs: &Docs,
    change: impl FnOnce(Option<f64>, &mut Vec<Mark>),
) -> Option<Vec<Mark>> {
    if let Some(t) = lock(&rec.0).as_mut().filter(|t| t.by == window.label()) {
        let mut marks = t.recording.meta.marks();
        change(Some(t.recording.seconds()), &mut marks);
        t.recording.set_marks(marks);
        return Some(t.recording.meta.marks());
    }
    let path = lock(&docs.of(window).0).as_ref().map(|o| o.path.clone())?;
    if !is_take(window.app_handle(), &path) {
        return None;
    }
    let mut meta = takes::read_meta(&path)?;
    let mut marks = meta.marks();
    change(None, &mut marks);
    meta.set_marks(marks);
    takes::write_meta(&path, &meta).ok()?;
    Some(meta.marks())
}

/// A mark: now, in the window recording; at `at` seconds in a window listening to a take.
#[tauri::command(async)]
fn add_mark(window: WebviewWindow, rec: State<Rec>, docs: State<Docs>, at: Option<f64>) -> Option<Vec<Mark>> {
    change_marks(&window, &rec, &docs, |now, marks| {
        marks.extend(now.or(at).map(|at| Mark { at, note: String::new() }));
    })
}

/// What is written at the mark numbered `mark`, from 0.
#[tauri::command(async)]
fn note_mark(
    window: WebviewWindow,
    rec: State<Rec>,
    docs: State<Docs>,
    mark: usize,
    note: String,
) -> Option<Vec<Mark>> {
    change_marks(&window, &rec, &docs, |_, marks| {
        if let Some(m) = marks.get_mut(mark) {
            m.note = note;
        }
    })
}

/// Stops and closes the take with its final header, from the window making it only. The page then opens it to be
/// listened to. Answers its path.
#[tauri::command(async)]
fn stop_recording(window: WebviewWindow, rec: State<Rec>) -> Option<String> {
    let t = lock(&rec.0).take_if(|t| t.by == window.label())?;
    let path = t.recording.path.to_string_lossy().into_owned();
    let _ = t.recording.finish();
    Some(path)
}

/// When the program ends with a take still recording, it's closed properly on the way out.
fn finish_on_exit(app: &AppHandle) {
    if let Some(t) = lock(&app.state::<Rec>().0).take() {
        let _ = t.recording.finish();
    }
}

// ---------- listening: the open take, a stretch at a time, to the page's <audio> ----------

/// The take open in the window whose page asked (`label`, the WebView's own): a window never plays another's. The address
/// is the opening's number, then which part: `computer`, `mic`, or nothing for the whole.
fn take_response(
    app: &AppHandle,
    label: &str,
    path: &str,
    range: Option<&str>,
) -> tauri::http::Response<std::borrow::Cow<'static, [u8]>> {
    // it arrives percent-encoded; only digits, letters and a slash are ever in it
    let path = path.replace("%2F", "/");
    let (gen, part) = path.trim_matches('/').split_once('/').unwrap_or((path.trim_matches('/'), ""));
    let gen = gen.parse::<u64>().ok();
    let doc = app.state::<Docs>().0.get(label);
    let file = doc.and_then(|d| lock(&d.0).as_ref().filter(|o| Some(o.gen) == gen).map(|o| o.path.clone()));
    match file {
        Some(f) => {
            let f = match part {
                "computer" => takes::track_path(&f, Track::Computer),
                "mic" => takes::track_path(&f, Track::Mic),
                _ => f,
            };
            stream::respond(&f, "audio/wav", range)
        }
        None => stream::refused(404),
    }
}

// ---------- saving ----------

#[derive(Serialize)]
#[serde(tag = "status", rename_all = "lowercase")]
enum Saved {
    Saved { path: String, name: String, size: u64 },
    Nothing,
    Failed { kind: WriteFailure, detail: String },
}

#[tauri::command(async)]
fn save_file(window: WebviewWindow, docs: State<Docs>, path: String, fmt: Kind, quality: Quality) -> Saved {
    let Some(from) = lock(&docs.of(&window).0).as_ref().map(|o| o.path.clone()) else { return Saved::Nothing };
    let target = PathBuf::from(&path);
    let done = atomic_produce(&target, |temp| encode::write(&from, temp, fmt, quality).map_err(WriteError::from));
    if let Err(e) = done {
        return Saved::Failed { kind: e.kind, detail: e.detail };
    }
    dotany_base::saved_in(window.app_handle(), window.label(), &target);
    Saved::Saved { name: file_name(&target), size: std::fs::metadata(&target).map(|m| m.len()).unwrap_or(0), path }
}

// ---------- DotAny Audio, for editing ----------

/// Opens a take in DotAny Audio when it is installed beside this program: `path`, one row of the list (a finished
/// take, never the one being recorded), or with none the one open in this window.
#[tauri::command(async)]
fn open_in_audio(window: WebviewWindow, rec: State<Rec>, docs: State<Docs>, path: Option<String>) -> &'static str {
    let app = window.app_handle();
    let path = match path {
        Some(p) => {
            let p = PathBuf::from(p);
            if !is_take(app, &p) || !p.is_file() || live_path(&rec).is_some_and(|l| dotany_base::same_file(&l, &p)) {
                return "nothing";
            }
            p
        }
        None => match lock(&docs.of(&window).0).as_ref().map(|o| o.path.clone()) {
            Some(p) => p,
            None => return "nothing",
        },
    };
    match dotany_base::platform::sibling_tool("dotany-audio") {
        Some(audio) if dotany_base::platform::launch(&audio, &path) => "ok",
        Some(_) => "failed",
        None => "missing",
    }
}

/// Drags a take of the list out of the window, until it is dropped or the drag is given up. `picture` is what the
/// pointer carries, `at` where it holds it.
#[cfg(any(windows, target_os = "macos"))]
#[tauri::command(async)]
fn drag_take(window: WebviewWindow, rec: State<Rec>, path: String, picture: Vec<u8>, width: u32, at: (i32, i32)) {
    let p = PathBuf::from(path);
    if !is_take(window.app_handle(), &p) || !p.is_file() || recording_by(&rec, &p).is_some() {
        return;
    }
    let (tx, rx) = std::sync::mpsc::channel::<()>();
    let w = window.clone();
    // on the window's own thread, where the system's drag has to run
    let _ = window.run_on_main_thread(move || {
        #[cfg(windows)]
        if let Ok(hwnd) = w.hwnd() {
            let height = if width == 0 { 0 } else { picture.len() as u32 / 4 / width };
            let picture = crate::dragout::Picture { width, height, pixels: picture, at };
            let _ = crate::dragout::drag(hwnd.0, &p, Some(picture));
            drop(tx);
        }
        #[cfg(target_os = "macos")]
        if let Ok(ns) = w.ns_window() {
            let _ = (picture, width, at);
            let _ = crate::dragout::drag(ns, &[p], Box::new(move |_| drop(tx)));
        }
    });
    // answers when the drag is over: everything that could still send is gone
    let _ = rx.recv();
}

/// Rename…: what belongs to a take has its name, and goes with it, so it is refused when something already has the new
/// one.
fn rename_check(_: &AppHandle, _: &str, from: &Path, to: &Path) -> Result<(), &'static str> {
    if takes::read_meta(from).is_some() && takes::taken(from, to) {
        return Err("exists");
    }
    Ok(())
}

/// After Rename…: what belongs to the take goes with it, and the window plays it from its new name.
fn renamed(app: &AppHandle, label: &str, from: &Path, to: &Path) {
    if takes::read_meta(from).is_some() {
        takes::follow(from, to);
    }
    let Some(doc) = app.state::<Docs>().0.get(label) else { return };
    let mut open = lock(&doc.0);
    if let Some(o) = open.as_mut().filter(|o| o.path == from) {
        o.path = to.to_path_buf();
    }
}

pub fn run() {
    takes::set_disk(takes::Disk {
        write: |p, b| dotany_base::atomic::atomic_write(p, b).map_err(|e| e.detail),
        trash: dotany_base::platform::to_trash,
        temp: dotany_base::atomic::TEMP_PREFIX,
    });
    dotany_base::set_rename_hooks(dotany_base::RenameHooks { check: rename_check, done: renamed });
    dotany_base::builder_per_window(&TOOL, FileWindows { forget, extra: dotany_base::no_extra })
        // the asking window's take and nothing else, off the main thread
        .register_asynchronous_uri_scheme_protocol("take", |ctx, request, responder| {
            let path = request.uri().path().to_string();
            let range = request.headers().get("range").and_then(|v| v.to_str().ok()).map(str::to_string);
            let (app, label) = (ctx.app_handle().clone(), ctx.webview_label().to_string());
            std::thread::spawn(move || responder.respond(take_response(&app, &label, &path, range.as_deref())));
        })
        .manage(Docs::default())
        .manage(Rec::default())
        .invoke_handler(dotany_base::handler![
            open_file,
            list_takes,
            delete_takes,
            rename_take,
            list_mics,
            watch_sources,
            set_watch,
            programs,
            start_recording,
            light_sources,
            pause_recording,
            add_mark,
            note_mark,
            stop_recording,
            save_file,
            open_in_audio,
            drag_take
        ])
        .run_family_then(tauri::generate_context!(), finish_on_exit)
        .expect("error while running DotAny Recorder");
}
