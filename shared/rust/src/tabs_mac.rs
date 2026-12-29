//! Tabs on the Mac: a window that is one of DotAny's.
//!
//! As on Windows (tabs.rs): every file stays a program of its own with its own window, the windows of one group stand at
//! one place, one of them shows, and every page draws the same line of tabs. DotAny (the hub) keeps the list and says
//! which window shows. What differs is the system's side of it:
//!
//! - The programs talk in JSON, a message a line, over a socket in the person's own temporary folder. A window is known
//!   by its window number, which the system uses across programs.
//! - A tool in a tab is an accessory (no Dock icon, no menu bar), and the hub is the one ordinary program: the menu bar
//!   and the Dock keep showing DotAny whichever tab is in front, since an accessory in front leaves the menu bar with the
//!   ordinary program before it. What is chosen there goes to the tab in front (`menu`).
//! - A window that is to show stands behind the one it follows, clear to see through, while its page draws: a page in a
//!   window that is ordered out draws nothing.

#[path = "tabs/common.rs"]
mod common;
#[path = "tabs/half_mac.rs"]
pub mod half;

pub use common::{ENV, OPENED_WITH, Place};

use crate::platform::{self, ns_of};
use crate::{lock, members};
use block2::RcBlock;
use common::{Hear, TOUCH, base64, ease, page_script};
use objc2::rc::Retained;
use objc2::runtime::{AnyClass, AnyObject};
use objc2::{MainThreadMarker, msg_send, sel};
use objc2_app_kit::{
    NSApplication, NSApplicationActivationPolicy, NSBitmapImageFileType, NSBitmapImageRep, NSEventType, NSImage,
    NSRunningApplication, NSWindow, NSWindowOrderingMode, NSWorkspace,
};
use objc2_foundation::{NSArray, NSDictionary, NSError, NSPoint, NSRect, NSSize, NSString};
use objc2_web_kit::{WKSnapshotConfiguration, WKWebView};
use serde_json::{Value, json};
use std::collections::HashMap;
use std::ffi::c_void;
use std::io::{BufRead, BufReader, Write};
use std::os::fd::AsRawFd;
use std::os::unix::net::{UnixListener, UnixStream};
use std::path::{Path, PathBuf};
use std::ptr::NonNull;
use std::sync::atomic::{AtomicBool, AtomicIsize, AtomicU32, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager, WebviewWindow};

enum Side {
    /// A tool in a tab: which one it is, and the hub's process.
    Member { id: u32, hub: i32 },
    /// The hub: what its own window says goes straight to it.
    Host(Hear),
}

static SIDE: OnceLock<Side> = OnceLock::new();
/// A tool's line to the hub.
static LINE: Mutex<Option<UnixStream>> = Mutex::new(None);
/// The window that is the tab: the program's first; its label is known before it is made.
static LABEL: Mutex<Option<String>> = Mutex::new(None);
static WINDOW: Mutex<Option<WebviewWindow>> = Mutex::new(None);
static NUMBER: AtomicIsize = AtomicIsize::new(0);
/// What the hub said before there was a window.
static EARLY: Mutex<Vec<Value>> = Mutex::new(Vec::new());
/// In the group, or a window of its own now.
static GROUPED: AtomicBool = AtomicBool::new(true);
/// The next close is this tab's alone (its cross, ⌘W), not the whole window's.
static CLOSING: AtomicBool = AtomicBool::new(false);
/// The hub has shown another tab in this one's place: it can go.
static GO: AtomicBool = AtomicBool::new(false);
/// Kept ready with nothing in it, until the hub gives it a file: nobody has seen its window.
static SPARE: AtomicBool = AtomicBool::new(false);
/// The window is there for its page only, clear to see through.
static UNSEEN: AtomicBool = AtomicBool::new(false);
/// Where the group's window is as this one is made.
static FIRST: Mutex<Option<[i32; 4]>> = Mutex::new(None);
/// The show waiting for its page to have drawn the row, 0 for none.
static DRAWING: AtomicU64 = AtomicU64::new(0);
static NEXT: Mutex<Option<Show>> = Mutex::new(None);
/// Shut, but kept as it is for a moment: its file may be asked for again.
static KEPT: AtomicBool = AtomicBool::new(false);
/// Counts the times it was kept: the one that waits to go learns of it even when the window is in use again already.
static KEEPS: AtomicU64 = AtomicU64::new(0);
/// A window that hides once the one over it is all there: 1 it waits, 2 its page is being pictured meanwhile; 3 it goes
/// itself, from over the one that shows again.
static HIDING: AtomicU64 = AtomicU64::new(0);
/// Counts the hides: a new one, or a show, ends the one before it.
static HIDES: AtomicU64 = AtomicU64::new(0);
/// Counts the moves of the window, to know when one is over.
static MOVES: AtomicU64 = AtomicU64::new(0);
/// The window number of the hub's tab in front when that is a tool's, and its process (the hub's side).
static FRONT: AtomicIsize = AtomicIsize::new(0);

struct Show {
    n: u64,
    /// not to be seen before this
    after: Instant,
    /// a window this one comes up under, without taking the keyboard (0: it comes to the front)
    under: isize,
    /// how long it takes to come up over the one before it
    fade: u32,
    /// it comes over a window that stays for a moment
    over: bool,
    /// it is still there, under the one that was to take its place: that one goes
    back: bool,
    /// the window in front until now
    from: isize,
}

// ---------- who is who ----------

/// The program was started as a tab: read before any window is made.
pub(crate) fn join() {
    let Some(v) = std::env::var(ENV).ok() else { return };
    if v == TOUCH {
        // SAFETY: nothing of the program runs yet that would have to be put away
        unsafe { libc::_exit(0) };
    }
    // SAFETY: before the program starts any thread of its own
    unsafe { std::env::remove_var(ENV) };
    let mut parts = v.split(':');
    let mut next = || parts.next().and_then(|p| p.parse::<i64>().ok());
    let (Some(hub), Some(pid), Some(id)) = (next(), next(), next()) else { return };
    let Ok(line) = UnixStream::connect(socket(hub as isize)) else { return };
    let Ok(ears) = line.try_clone() else { return };
    let _ = line.set_write_timeout(Some(Duration::from_millis(400)));
    *lock(&LINE) = Some(line);
    let _ = SIDE.set(Side::Member { id: id as u32, hub: pid as i32 });
    SPARE.store(next() == Some(1), Ordering::SeqCst);
    if let (Some(l), Some(t), Some(r), Some(b)) = (next(), next(), next(), next()) {
        *lock(&FIRST) = Some([l as i32, t as i32, r as i32, b as i32]);
    }
    stay_out_of_the_dock();
    std::thread::spawn(move || {
        for text in BufReader::new(ears).lines().map_while(Result::ok) {
            if let Ok(msg) = serde_json::from_str(&text) {
                post(msg);
            }
        }
        // the hub has gone, and one with nothing in it goes too
        if SPARE.load(Ordering::SeqCst) || KEPT.load(Ordering::SeqCst) {
            std::process::exit(0);
        }
        // a window still in the group stands on its own
        post(json!({ "do": "alone" }));
    });
}

/// A tab has no icon of its own in the Dock, from the first moment: the Dock would show the program's start before the
/// program could say that it is an accessory. The system reads this from the bundle's Info.plist as it is loaded, when
/// AppKit starts, which is after this.
fn stay_out_of_the_dock() {
    // SAFETY: the main bundle's own dictionary, which Foundation keeps as a mutable one; nothing else runs yet
    unsafe {
        let Some(class) = AnyClass::get(c"NSBundle") else { return };
        let bundle: *mut AnyObject = msg_send![class, mainBundle];
        let info: *mut AnyObject = msg_send![bundle, infoDictionary];
        let mutable =
            AnyClass::get(c"NSMutableDictionary").is_some_and(|c| !info.is_null() && msg_send![info, isKindOfClass: c]);
        if mutable {
            let (yes, key) = (NSString::from_str("1"), NSString::from_str("LSUIElement"));
            let _: () = msg_send![info, setObject: &*yes, forKey: &*key];
        }
    }
}

/// Whether this program was started as one of DotAny's tabs.
pub(crate) fn member() -> bool {
    matches!(SIDE.get(), Some(Side::Member { .. }))
}

/// Files reach a program on the Mac as an event, never as an argument (`outside`).
pub(crate) fn hand_off(_tool: &crate::Tool) -> bool {
    false
}

/// Files opened from outside DotAny (the Finder starts the tool on them, or hands them to one that is open) become tabs:
/// the hub is told, or started where it isn't running. True once it has taken them. False with tabs turned off, without a
/// hub beside this program, or when it can't be reached: then they open here, in windows of their own.
pub(crate) fn outside(tool: &crate::Tool, paths: &[PathBuf]) -> bool {
    if member() || crate::job::running() || !tool.opens_files || paths.is_empty() {
        return false;
    }
    // under test a tool is itself, unless the test is about this
    if (crate::TEST_BUILD || crate::testing()) && std::env::var_os("DOTANY_TABS_OUTSIDE").is_none() {
        return false;
    }
    let (Some(hub), Some(me)) = (platform::sibling_tool("dotany"), own_name()) else { return false };
    if let Ok(line) = UnixStream::connect(socket(hub_number(&hub))) {
        return paths.iter().all(|p| ask(&line, &json!({ "outside": p.to_string_lossy(), "program": me })));
    }
    let data = std::env::var_os("DOTANY_HUB_DATA").map(Into::into).unwrap_or_else(|| platform::data_dir("Hub"));
    if !members::tabs_on(&crate::settings::load(&data).values) {
        return false;
    }
    let opened = format!("{OPENED_WITH}{me}");
    let mut start = if hub.extension().is_some_and(|e| e == "app") {
        let mut open = std::process::Command::new("/usr/bin/open");
        open.arg("-a").arg(&hub).arg("--args");
        open
    } else {
        std::process::Command::new(&hub)
    };
    start.arg(opened).args(paths).spawn().is_ok()
}

fn own_name() -> Option<String> {
    let me = std::env::current_exe().ok()?;
    Some(me.file_stem()?.to_string_lossy().into_owned())
}

/// Says one thing to the hub and waits for its yes.
fn ask(line: &UnixStream, msg: &Value) -> bool {
    let _ = line.set_read_timeout(Some(Duration::from_millis(1500)));
    let _ = line.set_write_timeout(Some(Duration::from_millis(400)));
    let mut out = line;
    if out.write_all(format!("{}\n", json!({ "from": 0, "msg": msg })).as_bytes()).is_err() {
        return false;
    }
    let mut said = String::new();
    BufReader::new(line).read_line(&mut said).is_ok() && said.trim() == "yes"
}

/// The hub: its main window is the group's first tab, and `hear` gets what every tab says (0 is the hub's own page).
/// `on`: whether it starts with tabs.
pub fn host(on: bool, hear: impl Fn(u32, Value) + Send + Sync + 'static) {
    GROUPED.store(on, Ordering::SeqCst);
    let _ = SIDE.set(Side::Host(Box::new(hear)));
}

fn my_id() -> Option<u32> {
    match SIDE.get()? {
        Side::Member { id, .. } => Some(*id),
        Side::Host(_) => Some(0),
    }
}

/// Whether this new window is the tab: a tool's first, or the hub's main one.
pub(crate) fn takes(label: &str) -> bool {
    let Some(side) = SIDE.get() else { return false };
    let mut window = lock(&LABEL);
    match (&*window, side) {
        (Some(l), _) => l == label,
        (None, Side::Host(_)) if label != "main" => false,
        (None, _) => {
            *window = Some(label.to_string());
            true
        }
    }
}

fn is_tab(label: &str) -> bool {
    lock(&LABEL).as_deref() == Some(label)
}

/// A tool's tab is made hidden; the hub's window shows as it always has.
pub(crate) fn starts_hidden() -> bool {
    member()
}

pub(crate) fn script(name: &str) -> String {
    page_script(my_id(), name, !GROUPED.load(Ordering::SeqCst))
}

// ---------- talking ----------

/// Where the hub numbered `hub` listens. Only this person's programs can open anything in their temporary folder.
fn socket(hub: isize) -> PathBuf {
    std::env::temp_dir().join(format!("dotany-tabs-{hub:x}.sock"))
}

/// The hub's own number: another copy of DotAny, or one with other settings, is another hub.
pub fn hub_number(hub: &Path) -> isize {
    let hub = std::fs::canonicalize(hub).unwrap_or_else(|_| hub.to_path_buf());
    let data = std::env::var_os("DOTANY_HUB_DATA").unwrap_or_default();
    let bytes = hub.as_os_str().as_encoded_bytes().iter().chain(data.as_encoded_bytes());
    // FNV-1a: the same in every program and version
    let hash = bytes.fold(0xcbf2_9ce4_8422_2325u64, |h, b| (h ^ *b as u64).wrapping_mul(0x0100_0000_01b3));
    (hash >> 1) as isize
}

/// A tool's line, as the hub has it.
#[derive(Clone)]
struct Tie {
    out: Arc<UnixStream>,
    pid: i32,
    /// the last answer to "are you there"
    pong: Arc<AtomicU64>,
}

static TIES: Mutex<Option<HashMap<isize, Tie>>> = Mutex::new(None);

fn tie(hwnd: isize) -> Option<Tie> {
    lock(&TIES).as_ref()?.get(&hwnd).cloned()
}

/// The hub listens for its tools: `hear` gets the tab and what it says; for a file opened from outside, whether the hub
/// takes it.
pub fn listen(hub: isize, hear: impl Fn(u32, Value) -> bool + Send + Sync + 'static) -> bool {
    let at = socket(hub);
    // one left by a hub that was killed
    if UnixStream::connect(&at).is_err() {
        let _ = std::fs::remove_file(&at);
    }
    let Ok(door) = UnixListener::bind(&at) else { return false };
    let hear = Arc::new(hear);
    std::thread::spawn(move || {
        for line in door.incoming().flatten() {
            let hear = hear.clone();
            std::thread::spawn(move || heard(line, &*hear));
        }
    });
    true
}

fn heard(line: UnixStream, hear: &(dyn Fn(u32, Value) -> bool + Send + Sync)) {
    let Ok(ears) = line.try_clone() else { return };
    let _ = line.set_write_timeout(Some(Duration::from_millis(400)));
    let mut pid = 0i32;
    let mut size = std::mem::size_of::<i32>() as libc::socklen_t;
    // SAFETY: the socket's own option (SOL_LOCAL, LOCAL_PEERPID), into an i32
    unsafe { libc::getsockopt(line.as_raw_fd(), 0, 2, (&raw mut pid).cast(), &mut size) };
    let me = Tie { out: Arc::new(line), pid, pong: Arc::default() };
    let mut mine = 0isize;
    for text in BufReader::new(ears).lines().map_while(Result::ok) {
        let Ok(mut v) = serde_json::from_str::<Value>(&text) else { continue };
        let msg = v["msg"].take();
        if msg.get("outside").is_some() {
            let taken = hear(0, msg);
            let _ = (&*me.out).write_all(if taken { b"yes\n" } else { b"no\n" });
            continue;
        }
        if let Some(n) = msg["pong"].as_u64() {
            me.pong.store(n, Ordering::SeqCst);
            continue;
        }
        // for the other half's window, straight to it: it keeps up with this one
        if let Some(to) = msg["to"].as_i64() {
            tell(to as isize, &msg["msg"]);
            continue;
        }
        if let Some(n) = msg["hwnd"].as_i64() {
            let mut ties = lock(&TIES);
            let ties = ties.get_or_insert_default();
            ties.remove(&mine);
            mine = n as isize;
            ties.insert(mine, me.clone());
        }
        hear(v["from"].as_u64().unwrap_or(0) as u32, msg);
    }
    if let Some(ties) = lock(&TIES).as_mut() {
        ties.remove(&mine);
    }
}

/// A message to one of our windows, in this program or (the hub's) another. False when it isn't there.
pub fn tell(hwnd: isize, msg: &Value) -> bool {
    if hwnd == 0 {
        return false;
    }
    if hwnd == NUMBER.load(Ordering::SeqCst) {
        post(msg.clone());
        return true;
    }
    // one write, so that two threads' messages never mix
    tie(hwnd).is_some_and(|t| (&*t.out).write_all(format!("{msg}\n").as_bytes()).is_ok())
}

/// Whether the program of a window answers (or has gone).
pub fn answers(hwnd: isize) -> bool {
    static ASKED: AtomicU64 = AtomicU64::new(0);
    let Some(t) = tie(hwnd) else { return true };
    let n = ASKED.fetch_add(1, Ordering::SeqCst) + 1;
    if !tell(hwnd, &json!({ "do": "ping", "n": n })) {
        return false;
    }
    (0..50).any(|_| {
        std::thread::sleep(Duration::from_millis(20));
        t.pong.load(Ordering::SeqCst) >= n
    })
}

/// Says something to the hub.
pub fn say(msg: Value) -> bool {
    match SIDE.get() {
        Some(Side::Member { id, .. }) => {
            let text = format!("{}\n", json!({ "from": id, "msg": msg }));
            lock(&LINE).as_mut().is_some_and(|l| l.write_all(text.as_bytes()).is_ok())
        }
        Some(Side::Host(hear)) => {
            match msg["to"].as_i64() {
                Some(to) => return tell(to as isize, &msg["msg"]),
                None => hear(0, msg),
            }
            true
        }
        None => false,
    }
}

/// A file another program of the family would be started for opens as a tab instead. False without a hub.
pub(crate) fn open(path: &Path, program: Option<&str>) -> bool {
    here() && say(json!({ "open": [path.to_string_lossy()], "program": program }))
}

/// A new file in a window of its own (Text's New while a file is open): a tab. False without a hub.
pub fn make(tool: &str, ext: &str) -> bool {
    here() && say(json!({ "make": tool, "ext": ext }))
}

/// `open`, for a tool that opens its own windows: in the same tool.
pub fn open_path(path: &str) -> bool {
    open(Path::new(path), own_name().as_deref())
}

/// The system hands files to any copy of a program that is open, a tab too: they become tabs.
pub(crate) fn pass_on(tool: &crate::Tool, paths: &[PathBuf]) -> bool {
    if here() {
        return paths.iter().all(|p| open_path(&p.to_string_lossy()));
    }
    outside(tool, paths)
}

/// The tool is asked for a new file, and this copy of it is a tab: another tab. False without a hub.
pub(crate) fn new_one(tool: &crate::Tool, ext: &str) -> bool {
    here() && members::FAMILY.iter().find(|m| m.folder == tool.folder).is_some_and(|m| make(m.key, ext))
}

/// The program was opened again with none of its windows showing. The hub (a click on DotAny in the Dock): the group
/// comes forward. A tab (its tool was opened from the Applications folder): a new tab of the same tool.
pub(crate) fn reopened(tool: &crate::Tool) -> bool {
    if matches!(SIDE.get(), Some(Side::Host(_))) {
        return GROUPED.load(Ordering::SeqCst) && say(json!({ "raise": true }));
    }
    new_one(tool, "")
}

/// Update, in a tab: DotAny's own page, on its tools.
pub(crate) fn update() -> bool {
    here() && say(json!({ "update": true }))
}

/// A page's question about unsaved work was answered Cancel: nothing more closes.
pub(crate) fn stay() {
    if GROUPED.load(Ordering::SeqCst) {
        say(json!({ "stay": true }));
    }
}

/// The hub's own page comes to the front, for something that is DotAny's alone. False when it is no hub, or is there.
pub(crate) fn home() -> bool {
    menu_goes_on() && say(json!({ "activate": 0 }))
}

/// Whether this program's window is one of the group's tabs now.
pub(crate) fn here() -> bool {
    member() && GROUPED.load(Ordering::SeqCst)
}

/// What the page says. `drawn` is for this window alone: the row is drawn, so it can show.
#[tauri::command]
pub fn tabs_say(window: WebviewWindow, msg: Value) {
    if !is_tab(window.label()) {
        return;
    }
    if let Some(n) = msg["drawn"].as_u64() {
        let show = move || {
            if DRAWING.load(Ordering::SeqCst) == n {
                present();
            }
        };
        // a file that opens is over the page before it from its first moment; the others come in through a fade
        if lock(&NEXT).as_ref().is_some_and(|s| s.over && s.fade == 0) {
            on_glass(&window, show);
        } else {
            show();
        }
        return;
    }
    // so is what its small picture shows, and whether it is in full screen
    if let Some(look) = msg.get("look") {
        if look.is_null() {
            on_main(step_back);
        } else {
            picture(&window, msg);
        }
        return;
    }
    if let Some(on) = msg["full"].as_bool() {
        half::full(on);
        return;
    }
    say(msg);
}

/// The window's own buttons over the right half are the whole window's. False when this window does it itself.
pub(crate) fn control(label: &str, action: &str) -> bool {
    is_tab(label) && half::is_right() && action != "close" && say(json!({ "control": action }))
}

pub(crate) fn maximized(_label: &str) -> Option<bool> {
    None
}

pub(crate) fn whole(_label: &str) -> Option<(u32, u32)> {
    None
}

/// The tab's page is ready: the hub shows it when it is its turn. False when the window isn't a hidden tab, and comes to
/// the front itself.
pub(crate) fn ready(label: &str) -> bool {
    if !is_tab(label) || !member() {
        return false;
    }
    // nothing in it yet: out of sight until it gets a file
    if SPARE.load(Ordering::SeqCst) {
        post(json!({ "do": "hide" }));
    }
    say(json!({ "ready": true }));
    true
}

/// The window's red button closes the whole group: the hub asks each tab. ⌘W, and Close in the menu bar, is this tab's
/// alone. False when this window closes by itself.
pub(crate) fn close_all(label: &str) -> bool {
    if !is_tab(label) || !GROUPED.load(Ordering::SeqCst) || CLOSING.swap(false, Ordering::SeqCst) {
        return false;
    }
    if SPARE.load(Ordering::SeqCst) {
        std::process::exit(0);
    }
    // the system ends this program by itself (`platform::guard_system_quit`)
    if member() && platform::quitting() {
        return false;
    }
    if lock(&BY_MENU).take().is_some_and(|t| t.elapsed() < Duration::from_millis(500)) {
        if member() {
            return false;
        }
        // DotAny's own page has nothing to close; the window goes once it is all there is
        say(json!({ "quit": true, "end": false, "lone": true }));
        return true;
    }
    say(json!({ "quit": true, "end": false }))
}

/// Quit (⌘Q, the menu bar's, the Dock's): the hub closes every tab, asking about unsaved work, and ends. False when this
/// program is nobody's tab and quits by itself.
pub(crate) fn quit() -> bool {
    let host = matches!(SIDE.get(), Some(Side::Host(_)));
    (here() || (host && GROUPED.load(Ordering::SeqCst))) && say(json!({ "quit": true, "end": true }))
}

/// The page has closed its file and the window goes: first the hub shows another tab in its place, so there is never a
/// moment with no window there.
pub(crate) fn leave(window: &WebviewWindow) -> bool {
    if !is_tab(window.label()) || !member() {
        return false;
    }
    let grouped = GROUPED.load(Ordering::SeqCst);
    let keeps = KEEPS.load(Ordering::SeqCst);
    if !say(json!({ "closing": true })) || !grouped {
        return false;
    }
    let w = window.clone();
    std::thread::spawn(move || {
        for _ in 0..80 {
            if GO.load(Ordering::SeqCst) || KEEPS.load(Ordering::SeqCst) != keeps {
                break;
            }
            std::thread::sleep(Duration::from_millis(10));
        }
        if KEEPS.load(Ordering::SeqCst) == keeps {
            let _ = w.destroy();
        }
    });
    true
}

// ---------- the window ----------

/// Runs `f` with the tab's window, on the main thread; at once when this is it.
fn on_main(f: impl FnOnce(&WebviewWindow, &NSWindow) + Send + 'static) {
    let Some(w) = lock(&WINDOW).clone() else { return };
    let inner = w.clone();
    let _ = w.run_on_main_thread(move || {
        if let Some(ns) = ns_of(&inner) {
            f(&inner, &ns);
        }
    });
}

fn later(ms: u64, f: impl FnOnce(&WebviewWindow, &NSWindow) + Send + 'static) {
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(ms));
        on_main(f);
    });
}

fn post(msg: Value) {
    {
        let mut early = lock(&EARLY);
        if lock(&WINDOW).is_none() {
            early.push(msg);
            return;
        }
    }
    on_main(move |w, ns| handle(w, ns, msg));
}

/// Once, for the tab's window as it is made.
pub(crate) fn prepare(window: &WebviewWindow) {
    let inner = window.clone();
    let _ = window.run_on_main_thread(move || {
        let Some(ns) = ns_of(&inner) else { return };
        // made anew after its WebView went: nothing the window before it was in the middle of goes on
        half::anew();
        *lock(&NEXT) = None;
        HIDING.store(0, Ordering::SeqCst);
        UNSEEN.store(false, Ordering::SeqCst);
        NUMBER.store(ns.windowNumber(), Ordering::SeqCst);
        // the system lights the window's place up as it orders it in and out: nothing may be seen to move between tabs
        ns.setAnimationBehavior(objc2_app_kit::NSWindowAnimationBehavior::None);
        // the system keeps the windows of a program without an icon in the Dock out of full screen, unless told
        ns.setCollectionBehavior(
            ns.collectionBehavior() | objc2_app_kit::NSWindowCollectionBehavior::FullScreenPrimary,
        );
        // a page that is covered goes on drawing: it is covered while it gets ready to show
        let _ = inner.with_webview(|wv| {
            // SAFETY: the window's own WKWebView, on the main thread; asked first whether it knows this
            if let Some(web) = unsafe { (wv.inner() as *const WKWebView).as_ref() } {
                let covered = sel!(_setWindowOcclusionDetectionEnabled:);
                unsafe {
                    if msg_send![web, respondsToSelector: covered] {
                        let _: () = msg_send![web, _setWindowOcclusionDetectionEnabled: false];
                    }
                }
            }
        });
        if member() {
            // its page draws from the start, at the size it will have
            if let Some(r) = lock(&FIRST).take().filter(|r| r[2] > r[0]) {
                put(&ns, r);
            }
            unseen(&ns);
        }
        watch_activation();
        watch_dock(&ns);
        half::watch_presses();
        *lock(&WINDOW) = Some(inner.clone());
        say(json!({ "hwnd": ns.windowNumber() as i64 }));
        let early = std::mem::take(&mut *lock(&EARLY));
        for msg in early {
            handle(&inner, &ns, msg);
        }
    });
}

fn handle(window: &WebviewWindow, ns: &NSWindow, msg: Value) {
    let page = |m: &Value| {
        let _ = window.emit_to(window.label(), "tabs", m);
    };
    match msg["do"].as_str().unwrap_or_default() {
        "ping" => drop(say(json!({ "pong": msg["n"] }))),
        "state" => {
            // tabs turned on or off changes DotAny's own window, which nothing shows anew
            if !member() {
                let grouped = !msg["state"]["apart"].as_bool().unwrap_or(false);
                if GROUPED.swap(grouped, Ordering::SeqCst) != grouped {
                    colour(ns, grouped && ns.isMainWindow());
                }
            }
            page(&msg);
        }
        // a spare gets a file, or a new one to make: its page says it is ready once that is there. One shut a moment
        // ago gets its file anew, and its page begins again
        "take" => {
            let again = KEPT.swap(false, Ordering::SeqCst);
            // the hub gives it again when it had no answer in time
            if !again && !SPARE.swap(false, Ordering::SeqCst) {
                return;
            }
            if again {
                // it may still be on its way out
                HIDES.fetch_add(1, Ordering::SeqCst);
                HIDING.store(0, Ordering::SeqCst);
                away(window, ns);
            }
            crate::shown(window);
            unseen(ns);
            // overtaken by another file, it is not asked to show: it doesn't stay there unseen
            later(3000, |_, ns| {
                if UNSEEN.load(Ordering::SeqCst) && lock(&NEXT).is_none() {
                    ns.orderOut(None);
                }
            });
            if again {
                crate::begin_again(window, &msg["path"]);
                return;
            }
            // with the shared settings as they are now: one may have changed while its page was still loading
            let mut msg = msg;
            msg["settings"] = crate::shared_values(&window.state::<crate::Base>());
            let _ = window.emit_to(window.label(), "tabs-take", &msg);
        }
        // the page has the row as the window before it has it, and is drawn, before this one comes over that one
        "show" => {
            let n = msg["show"].as_u64().unwrap_or(1);
            let apart = msg["state"]["apart"].as_bool().unwrap_or(false);
            if GROUPED.swap(!apart, Ordering::SeqCst) == apart {
                dress(!apart);
            }
            // asked for again while it was on its way out, or after it was shut
            KEPT.store(false, Ordering::SeqCst);
            GO.store(false, Ordering::SeqCst);
            HIDES.fetch_add(1, Ordering::SeqCst);
            let mut back = false;
            if HIDING.swap(0, Ordering::SeqCst) != 0 {
                let _ = window.emit_to(window.label(), "tabs-looked", ());
                back = !OUT.load(Ordering::SeqCst) && ns.isVisible() && !apart;
            }
            OUT.store(false, Ordering::SeqCst);
            ns.setIgnoresMouseEvents(false);
            if ns.isMiniaturized() {
                ns.deminiaturize(None);
            }
            unseen(ns);
            if let Some(p) = Place::read(&msg["place"]) {
                put(ns, p.rect);
            }
            half::set(window, ns, &msg["half"]);
            let hold = msg["hold"].as_u64().unwrap_or(0);
            let fade = msg["fade"].as_u64().unwrap_or(0) as u32;
            let over = fade > 0 || msg["covered"].as_bool().unwrap_or(false);
            let under = msg["under"].as_i64().unwrap_or(0) as isize;
            let from = msg["from"].as_i64().unwrap_or(0) as isize;
            let back = back && under == 0 && from != 0;
            *lock(&NEXT) =
                Some(Show { n, after: Instant::now() + Duration::from_millis(hold), under, fade, over, back, from });
            DRAWING.store(n, Ordering::SeqCst);
            // a page that takes too long shows as it is
            later(300 + hold, move |_, _| {
                if DRAWING.load(Ordering::SeqCst) == n {
                    present();
                }
            });
            page(&msg);
        }
        // the page gives way to a file that is opening, or has its place again
        // (at once: another window lies over it, which on the screen may be a moment later)
        "cover" => {
            static COVERS: AtomicU64 = AtomicU64::new(0);
            let n = COVERS.fetch_add(1, Ordering::SeqCst) + 1;
            if msg["on"].as_bool() == Some(false) && msg["now"].as_bool() == Some(true) {
                later(3 * OVERLAP, move |w, _| {
                    if COVERS.load(Ordering::SeqCst) == n {
                        let _ = w.emit_to(w.label(), "tabs-cover", &msg);
                    }
                });
            } else {
                let _ = window.emit_to(window.label(), "tabs-cover", &msg);
            }
        }
        "drag" => drop(window.emit_to(window.label(), "tabs-drag", &msg)),
        // the one under it is to show again: this one goes the way it came, and tells that one when it has gone
        "back" => {
            OUT.store(true, Ordering::SeqCst);
            HIDES.fetch_add(1, Ordering::SeqCst);
            HIDING.store(3, Ordering::SeqCst);
            ns.setIgnoresMouseEvents(true);
            ns.setHasShadow(false);
            let to = msg["to"].clone();
            fade(ns, 0.0, msg["fade"].as_u64().unwrap_or(0), move |w, ns| {
                HIDING.store(0, Ordering::SeqCst);
                OUT.store(false, Ordering::SeqCst);
                away(w, ns);
                ns.setIgnoresMouseEvents(false);
                flush();
                say(json!({ "to": to, "msg": { "do": "alone-there" } }));
            });
        }
        "alone-there" => {
            if seen(ns) && HIDING.load(Ordering::SeqCst) == 0 && lock(&NEXT).is_none() {
                ns.orderFrontRegardless();
                ns.makeKeyWindow();
                half::shadow(ns);
                take_the_dock();
                come_forward();
            }
        }
        "hide" => {
            let after = msg["after"].as_u64().unwrap_or(0);
            if msg["keep"].as_bool().unwrap_or(false) {
                KEPT.store(true, Ordering::SeqCst);
                KEEPS.fetch_add(1, Ordering::SeqCst);
                lock(&window.state::<crate::Base>().closing).remove(window.label());
                let _ = window.emit_to(window.label(), "tabs-kept", ());
            }
            if after == 0 {
                // one still on its way to show doesn't come after all
                *lock(&NEXT) = None;
                away(window, ns);
            } else {
                HIDING.store(if msg["look"].as_bool().unwrap_or(false) { 1 } else { 2 }, Ordering::SeqCst);
                step_back_in(after);
            }
        }
        // two side by side: this one's half, and the other one's window
        "half" => half::set(window, ns, &msg["half"]),
        "along" => half::along(ns, &msg),
        "over" => half::over(ns),
        "below" => half::below(ns, msg["of"].as_i64().unwrap_or(0) as isize),
        // with a left half that is in the Dock, or in full screen
        "duck" => {
            let on = msg["on"].as_bool().unwrap_or(false);
            if half::is_right() && UNSEEN.load(Ordering::SeqCst) != on && lock(&NEXT).is_none() {
                UNSEEN.store(on, Ordering::SeqCst);
                if on {
                    ns.orderOut(None)
                } else {
                    ns.orderWindow_relativeTo(NSWindowOrderingMode::Above, half::now().other)
                }
            }
        }
        "control" => {
            crate::commands::window_control(window.clone(), msg["action"].as_str().unwrap_or_default().to_string());
        }
        // a window that would go into the other one's half shows what lies under it
        "faint" => ns.setAlphaValue(if msg["on"].as_bool().unwrap_or(false) { 0.4 } else { 1.0 }),
        // what only the page does: a place for what is carried, the other half's page, a small picture of another tab
        "ghost" | "peer" | "peek" | "held" | "put" => drop(window.emit_to(window.label(), "tabs-page", &msg)),
        // kept long enough
        "end" => drop(window.destroy()),
        // a hidden tab is kept at the size of the one showing
        "place" => {
            if let Some(p) = Place::read(&msg["place"]).filter(|_| !seen(ns) && !half::is_right()) {
                put(ns, p.rect);
            }
        }
        // held by the pointer, which the hub follows
        "move" => {
            let at = |k: &str| msg[k].as_i64().unwrap_or(0) as f64;
            ns.setFrameTopLeftPoint(NSPoint::new(at("x"), main_height() - at("y")));
        }
        "raise" => {
            if ns.isMiniaturized() {
                ns.deminiaturize(None);
            }
            ns.makeKeyAndOrderFront(None);
            come_forward();
        }
        "stop-moving" => let_go_of(ns),
        "close" => {
            CLOSING.store(true, Ordering::SeqCst);
            let _ = window.close();
        }
        "stay" => platform::quit_called_off(),
        "hide-app" => {
            if let Some(mtm) = MainThreadMarker::new() {
                NSApplication::sharedApplication(mtm).hide(None);
            }
        }
        // (the one over it may still be on its way to be all there)
        "go" => match msg["after"].as_u64().unwrap_or(0) {
            0 => GO.store(true, Ordering::SeqCst),
            ms => later(ms, |_, _| GO.store(true, Ordering::SeqCst)),
        },
        "pick" => pick(window),
        "menu" => menu_here(window.app_handle(), msg["item"].as_str().unwrap_or_default()),
        // the hub has gone
        "alone" => {
            page(&json!({ "state": { "tabs": [], "active": my_id(), "seen": [], "apart": true, "alone": true } }));
            half::set(window, ns, &Value::Null);
            if GROUPED.swap(false, Ordering::SeqCst) || !seen(ns) {
                dress(false);
                UNSEEN.store(false, Ordering::SeqCst);
                colour(ns, false);
                settle(ns, 1.0);
                ns.makeKeyAndOrderFront(None);
                crate::shown(window);
            }
        }
        _ => {}
    }
}

/// Goes on once what the page has drawn is in its window. The page's own next frame is no sign of it: the drawing goes
/// through this program's main thread, which has its hands full with a first file, and until then the window has the
/// picture before.
fn on_glass(window: &WebviewWindow, then: impl FnOnce() + Send + 'static) {
    let after = sel!(_doAfterNextPresentationUpdate:);
    let _ = window.with_webview(move |wv| {
        // SAFETY: on the main thread, with a live WKWebView, which is asked first whether it knows this
        unsafe {
            let web = &*wv.inner().cast::<AnyObject>();
            let knows: bool = msg_send![web, respondsToSelector: after];
            if !knows {
                return then();
            }
            let then = std::cell::Cell::new(Some(then));
            let done = RcBlock::new(move || {
                if let Some(then) = then.take() {
                    then();
                }
            });
            let _: () = msg_send![web, _doAfterNextPresentationUpdate: &*done];
        }
    });
}

/// The row is drawn (or has taken too long): the window shows, in its place.
fn present() {
    on_main(|window, ns| {
        let mut next = lock(&NEXT);
        let early = next.as_ref().map(|s| s.after.saturating_duration_since(Instant::now())).unwrap_or_default();
        if !early.is_zero() {
            later(early.as_millis() as u64 + 1, |_, _| present());
            return;
        }
        let Some(show) = next.take() else { return };
        drop(next);
        DRAWING.store(0, Ordering::SeqCst);
        UNSEEN.store(false, Ordering::SeqCst);
        colour(ns, GROUPED.load(Ordering::SeqCst));
        if show.back {
            // to the front only once the other has gone: coming there now it would cut that one off
            half::below(ns, show.from);
            crate::shown(window);
            let _ = window.emit_to(window.label(), "tabs-seen", ());
            say(json!({ "front": show.n, "back": true }));
            return;
        }
        if show.under == 0 {
            // two shadows one over the other would be seen to darken: this one's waits until the other has gone
            if show.over {
                ns.setHasShadow(false);
            }
            if show.fade == 0 {
                settle(ns, 1.0);
            }
            // its other half is there already, and stays over it
            let other = half::now();
            if other.side == half::Side::Left && !off_screen(other.other) {
                ns.orderWindow_relativeTo(NSWindowOrderingMode::Below, other.other);
                ns.makeKeyWindow();
            } else {
                // at once, not only when the system has this program in front: until then it would lie under the other
                ns.orderFrontRegardless();
                ns.makeKeyWindow();
            }
            flush();
            if show.fade > 0 {
                fade(ns, 1.0, show.fade as u64, |_, _| ());
            }
            take_the_dock();
            come_forward();
            if show.over {
                let n = HIDES.load(Ordering::SeqCst);
                later(show.fade as u64 + OVERLAP, move |_, ns| {
                    if HIDES.load(Ordering::SeqCst) == n || seen(ns) {
                        half::shadow(ns);
                    }
                });
            } else {
                half::shadow(ns);
            }
        } else {
            settle(ns, 1.0);
            half::shadow(ns);
            ns.orderWindow_relativeTo(NSWindowOrderingMode::Below, show.under);
        }
        crate::shown(window);
        // what is over a page that opened goes once the program is done with coming to the front, some 50 ms of its main
        // thread, which the page's frames go through as well
        let busy = if show.over && show.fade == 0 { 60 } else { 0 };
        later(busy, |w, _| drop(w.emit_to(w.label(), "tabs-seen", ())));
        say(json!({ "front": show.n }));
    });
}

/// How long the window before this one stays under it once this one is all there, in milliseconds: the two are different
/// programs', and what each does to its window reaches the screen in its own time.
const OVERLAP: u64 = 40;

/// The fade that is on its way (a new one, or a hide, ends it) and how far the window is there, 0 to 1.
static FADES: Mutex<(u64, f64)> = Mutex::new((0, 1.0));
/// The window goes the way it came, from over the one that stays: it fades out.
static OUT: AtomicBool = AtomicBool::new(false);

/// The window comes up over the one before it, which stays until it is all there, on the family's curve. AppKit's own
/// animation of a window runs on the main thread, which is busy just then (the program comes to the front, its page is
/// told so), and would skip most of its steps: a thread of its own asks the window server for each of them instead.
///
/// It goes on from where the window is: one that turns back halfway takes as much less time. `then` runs once it is over,
/// unless another has taken its place.
fn fade(ns: &NSWindow, to: f64, ms: u64, then: impl FnOnce(&WebviewWindow, &NSWindow) + Send + 'static) {
    // SAFETY: looked up by their names; both have been in every macOS there is
    let (alpha, me) = unsafe {
        type Alpha = unsafe extern "C" fn(i32, u32, f32) -> i32;
        type Me = unsafe extern "C" fn() -> i32;
        let find = |name: &std::ffi::CStr| libc::dlsym(libc::RTLD_DEFAULT, name.as_ptr());
        let (alpha, me) = (find(c"CGSSetWindowAlpha"), find(c"CGSMainConnectionID"));
        if alpha.is_null() || me.is_null() {
            settle(ns, to);
            return on_main(then);
        }
        (std::mem::transmute::<*mut c_void, Alpha>(alpha), std::mem::transmute::<*mut c_void, Me>(me)())
    };
    let window = ns.windowNumber() as u32;
    let (n, from) = {
        let mut fades = lock(&FADES);
        fades.0 += 1;
        *fades
    };
    let ms = ms as f64 * (to - from).abs();
    std::thread::spawn(move || {
        // SAFETY: this thread's own class of work: what the person is looking at
        unsafe { libc::pthread_set_qos_class_self_np(libc::qos_class_t::QOS_CLASS_USER_INTERACTIVE, 0) };
        let start = Instant::now();
        loop {
            let t = if ms > 0.0 { start.elapsed().as_secs_f64() * 1000.0 / ms } else { 1.0 };
            {
                let mut fades = lock(&FADES);
                if fades.0 != n {
                    return;
                }
                fades.1 = if t >= 1.0 { to } else { from + (to - from) * ease(t) };
                // SAFETY: this program's own window, by its number; one that has gone is only refused
                unsafe { alpha(me, window, fades.1 as f32) };
            }
            if t >= 1.0 {
                break;
            }
            // several times a frame, so that every frame has the step of its moment
            std::thread::sleep(Duration::from_millis(4));
        }
        on_main(move |w, ns| {
            if lock(&FADES).0 == n {
                settle(ns, to);
                then(w, ns);
            }
        });
    });
}

/// The window can't be seen through any more, or is clear, whatever a fade was at.
fn settle(ns: &NSWindow, alpha: f64) {
    {
        let mut fades = lock(&FADES);
        *fades = (fades.0 + 1, alpha);
    }
    // AppKit doesn't pass on what it takes to be so already
    ns.setAlphaValue(if alpha > 0.5 { 0.999 } else { 0.001 });
    ns.setAlphaValue(alpha);
}

/// What this program has done to its windows goes to the screen now, not when the main thread is next idle.
fn flush() {
    if let Some(c) = AnyClass::get(c"CATransaction") {
        // SAFETY: Core Animation's own class, on the main thread
        unsafe { msg_send![c, flush] }
    }
}

/// The group's window has its red, yellow and green buttons in colour as long as one of the group's programs is in front,
/// not only while its own is: between two tabs they would turn grey and back.
fn colour(ns: &NSWindow, on: bool) {
    let force = sel!(_setForceMainAppearance:);
    // SAFETY: asked first whether it knows this
    unsafe {
        if msg_send![ns, respondsToSelector: force] {
            let _: () = msg_send![ns, _setForceMainAppearance: on];
        }
    }
}

/// Another program came to the front, one of the group's or not.
fn recolour(app: &NSRunningApplication) {
    let pid = app.processIdentifier();
    let hub = match SIDE.get() {
        Some(Side::Member { hub, .. }) => *hub,
        _ => std::process::id() as i32,
    };
    // a tool in a tab is an accessory; one in a window of its own is not
    let ours = pid == hub
        || (app.activationPolicy() == NSApplicationActivationPolicy::Accessory
            && app.bundleIdentifier().is_some_and(|id| id.to_string().starts_with("com.dotany.")));
    let on = ours && GROUPED.load(Ordering::SeqCst);
    on_main(move |_, ns| colour(ns, on));
}

fn step_back_in(ms: u64) {
    let n = HIDES.fetch_add(1, Ordering::SeqCst) + 1;
    later(ms, move |w, ns| {
        if HIDES.load(Ordering::SeqCst) == n {
            step_back(w, ns);
        }
    });
}

/// The window over this one is all there: this one hides, after its page has been pictured for a look at its tab.
fn step_back(window: &WebviewWindow, ns: &NSWindow) {
    if HIDING.compare_exchange(1, 2, Ordering::SeqCst, Ordering::SeqCst).is_ok() {
        // nothing of it shows any more: its shadow least of all
        ns.setHasShadow(false);
        let _ = window.emit_to(window.label(), "tabs-look", ());
        // a page that doesn't answer is not waited for
        step_back_in(700);
        return;
    }
    if HIDING.swap(0, Ordering::SeqCst) != 0 {
        HIDES.fetch_add(1, Ordering::SeqCst);
        away(window, ns);
        let _ = window.emit_to(window.label(), "tabs-looked", ());
    }
}

fn away(window: &WebviewWindow, ns: &NSWindow) {
    ns.orderOut(None);
    settle(ns, 0.0);
    let _ = window.emit_to(window.label(), "tabs-cover", json!({ "on": false, "now": true }));
}

/// The page has put its bars away and says what of it to show small: its picture goes to the hub, which keeps it in
/// memory as long as the tab is there.
fn picture(window: &WebviewWindow, mut msg: Value) {
    // no larger than it will be shown: a whole page is slow to make a picture of, and this is the main thread
    let (w, k) = (msg["look"]["w"].as_f64().unwrap_or(1200.0), msg["look"]["k"].as_f64().unwrap_or(1.0));
    let wide = (w * k).ceil().max(1.0);
    let done = move |jpeg: Option<Vec<u8>>| {
        if let Some(bytes) = jpeg {
            msg["look"]["src"] = Value::from(format!("data:image/jpeg;base64,{}", base64(&bytes)));
            say(msg);
        }
        if HIDING.load(Ordering::SeqCst) == 2 {
            on_main(step_back);
        }
    };
    let done = Mutex::new(Some(done));
    let _ = window.with_webview(move |wv| {
        // SAFETY: the window's own WKWebView, on the main thread
        let Some(web) = (unsafe { (wv.inner() as *const WKWebView).as_ref() }) else { return };
        let took = RcBlock::new(move |image: *mut NSImage, _: *mut NSError| {
            let Some(done) = lock(&done).take() else { return };
            // SAFETY: the picture is WebKit's, alive in this call
            done(unsafe { image.as_ref() }.and_then(jpeg));
        });
        unsafe {
            let how = WKSnapshotConfiguration::new(MainThreadMarker::new_unchecked());
            how.setAfterScreenUpdates(true);
            let number: *mut AnyObject = msg_send![objc2::class!(NSNumber), numberWithDouble: wide];
            let _: () = msg_send![&*how, setSnapshotWidth: number];
            web.takeSnapshotWithConfiguration_completionHandler(Some(&how), &took);
        }
    });
}

fn jpeg(image: &NSImage) -> Option<Vec<u8>> {
    let data = image.TIFFRepresentation()?;
    let bitmap = NSBitmapImageRep::imageRepWithData(&data)?;
    // SAFETY: no properties: AppKit's own compression
    let data = unsafe { bitmap.representationUsingType_properties(NSBitmapImageFileType::JPEG, &NSDictionary::new()) }?;
    Some(data.to_vec())
}

/// A window the person doesn't see yet, while its page draws: there, for a page in a window that is ordered out draws
/// nothing, but behind the others and clear to see through.
fn unseen(ns: &NSWindow) {
    if !ns.isVisible() {
        UNSEEN.store(true, Ordering::SeqCst);
        settle(ns, 0.0);
        ns.orderWindow_relativeTo(NSWindowOrderingMode::Below, 0);
    }
}

/// Whether the person sees the window.
fn seen(ns: &NSWindow) -> bool {
    ns.isVisible() && !UNSEEN.load(Ordering::SeqCst)
}

#[link(name = "CoreGraphics", kind = "framework")]
extern "C" {
    fn CGMainDisplayID() -> u32;
    fn CGDisplayBounds(display: u32) -> NSRect;
    fn CGWindowListCopyWindowInfo(option: u32, window: u32) -> *mut NSArray<NSDictionary<NSString, AnyObject>>;
    fn CGEventCreate(source: *const c_void) -> *mut c_void;
    fn CGEventGetLocation(event: *const c_void) -> NSPoint;
    fn CGEventSourceButtonState(state: i32, button: u32) -> bool;
    fn CGEventSourceSecondsSinceLastEventType(state: i32, kind: u32) -> f64;
}
#[link(name = "CoreFoundation", kind = "framework")]
extern "C" {
    fn CFRelease(what: *const c_void);
}

/// AppKit counts from the bottom of the main screen, everything here from its top.
fn main_height() -> f64 {
    // SAFETY: only reads
    unsafe { CGDisplayBounds(CGMainDisplayID()).size.height }
}

/// Moves and sizes the window without bringing it forward or giving it the keyboard.
fn put(ns: &NSWindow, r: [i32; 4]) {
    let [l, t, r, b] = r.map(|x| x as f64);
    ns.setFrame_display(NSRect::new(NSPoint::new(l, main_height() - b), NSSize::new(r - l, b - t)), true);
}

impl Place {
    /// Any program's window, by its number.
    pub fn of(hwnd: isize) -> Option<Place> {
        look_up(hwnd).map(|(r, _)| Place { normal: r, rect: r, max: false })
    }
}

/// Where a window is, and whether it is on the screen.
fn look_up(hwnd: isize) -> Option<([i32; 4], bool)> {
    if hwnd <= 0 {
        return None;
    }
    objc2::rc::autoreleasepool(|_| {
        // SAFETY: a copy of the list with this one window (kCGWindowListOptionIncludingWindow), ours to release
        let list = unsafe { Retained::from_raw(CGWindowListCopyWindowInfo(1 << 3, hwnd as u32)) }?;
        let one = list.firstObject()?;
        let number = |path: &str| -> f64 {
            // SAFETY: the numbers the system writes into this dictionary, or nil, which answers 0
            unsafe {
                let v: *mut AnyObject = msg_send![&*one, valueForKeyPath: &*NSString::from_str(path)];
                msg_send![v, doubleValue]
            }
        };
        let of = |k: &str| number(&format!("kCGWindowBounds.{k}")).round() as i32;
        let (l, t, w, h) = (of("X"), of("Y"), of("Width"), of("Height"));
        Some(([l, t, l + w, t + h], number("kCGWindowIsOnscreen") != 0.0))
    })
}

/// Whether a window is in the Dock, or for another reason nowhere on the screen.
pub fn off_screen(hwnd: isize) -> bool {
    look_up(hwnd).is_none_or(|(_, on)| !on)
}

/// The hub's own window: whether the person sees it.
pub fn shows() -> bool {
    static LAST: AtomicBool = AtomicBool::new(false);
    let (tx, rx) = std::sync::mpsc::channel();
    on_main(move |_, ns| {
        let _ = tx.send(seen(ns) || ns.isMiniaturized());
    });
    // busy: as it was
    if let Ok(now) = rx.recv_timeout(Duration::from_millis(500)) {
        LAST.store(now, Ordering::SeqCst);
    }
    LAST.load(Ordering::SeqCst)
}

/// Starts a tool's program as the tab `tab`; `gone` is told when it has ended. The system asks for the microphone, the
/// Documents folder and the like in the name of the program that started another, unless it is told that the new one
/// answers for itself: each tool goes on asking in its own name, with what it was allowed before.
pub fn run(exe: &Path, arg: Option<&str>, tab: &str, gone: impl FnOnce() + Send + 'static) -> Option<u32> {
    use std::ffi::CString;
    use std::os::unix::ffi::{OsStrExt, OsStringExt};
    let text = |b: &[u8]| CString::new(b).ok();
    let path = text(exe.as_os_str().as_bytes())?;
    let mut args = vec![path.clone()];
    if let Some(a) = arg {
        args.push(text(a.as_bytes())?);
    }
    // a test reaches every program at a port of its own: the ones after this one's
    let port = if crate::TEST_BUILD {
        std::env::var("DOTANY_TEST_PORT").ok().and_then(|p| p.parse::<u32>().ok())
    } else {
        None
    };
    static STARTED: AtomicU32 = AtomicU32::new(0);
    let mut env: Vec<CString> = std::env::vars_os()
        .filter(|(k, _)| k != ENV && (port.is_none() || k != "DOTANY_TEST_PORT"))
        .filter_map(|(k, v)| CString::new([k.into_vec(), v.into_vec()].join(&b'=')).ok())
        .collect();
    env.push(text(format!("{ENV}={tab}").as_bytes())?);
    if let Some(port) = port.filter(|_| tab != TOUCH) {
        let next = port + 1 + STARTED.fetch_add(1, Ordering::SeqCst);
        env.push(text(format!("DOTANY_TEST_PORT={next}").as_bytes())?);
    }
    let list = |v: &[CString]| -> Vec<*mut libc::c_char> {
        v.iter().map(|s| s.as_ptr().cast_mut()).chain([std::ptr::null_mut()]).collect()
    };
    let mut pid: libc::pid_t = 0;
    // SAFETY: NUL-terminated strings in NULL-terminated lists, alive across the call. The function that says who answers
    // is looked up by its name: without it the program starts as any other
    let failed = unsafe {
        let mut how: libc::posix_spawnattr_t = std::mem::zeroed();
        libc::posix_spawnattr_init(&mut how);
        let disclaim = libc::dlsym(libc::RTLD_DEFAULT, c"responsibility_spawnattrs_setdisclaim".as_ptr());
        if !disclaim.is_null() {
            type Disclaim = unsafe extern "C" fn(*mut libc::posix_spawnattr_t, libc::c_int) -> libc::c_int;
            std::mem::transmute::<*mut c_void, Disclaim>(disclaim)(&mut how, 1);
        }
        // nothing of this program's open files goes along (POSIX_SPAWN_CLOEXEC_DEFAULT)
        libc::posix_spawnattr_setflags(&mut how, 0x4000);
        let mut files: libc::posix_spawn_file_actions_t = std::mem::zeroed();
        libc::posix_spawn_file_actions_init(&mut files);
        for n in 0..3 {
            libc::posix_spawn_file_actions_addopen(&mut files, n, c"/dev/null".as_ptr(), libc::O_RDWR, 0);
        }
        let done = libc::posix_spawn(&mut pid, path.as_ptr(), &files, &how, list(&args).as_ptr(), list(&env).as_ptr());
        libc::posix_spawn_file_actions_destroy(&mut files);
        libc::posix_spawnattr_destroy(&mut how);
        done
    };
    if failed != 0 {
        return None;
    }
    lock(&RUNNING).push(pid);
    std::thread::spawn(move || {
        let mut status = 0;
        // SAFETY: this program's own child
        while unsafe { libc::waitpid(pid, &mut status, 0) } < 0
            && std::io::Error::last_os_error().kind() == std::io::ErrorKind::Interrupted
        {}
        lock(&RUNNING).retain(|p| *p != pid);
        gone();
    });
    Some(pid as u32)
}

/// macOS looks a program over the first time it starts, which takes it up to half a second, and not again until its file
/// changes. The tool is started for that alone, and ends before it does anything.
pub fn touch(exe: &Path) {
    run(exe, None, TOUCH, || ());
}

/// The programs this one started that haven't ended.
static RUNNING: Mutex<Vec<i32>> = Mutex::new(Vec::new());

/// Ends a program this one started. One that has ended is left alone: its number may be another's by now.
pub fn end_program(pid: u32) {
    if lock(&RUNNING).contains(&(pid as i32)) {
        // SAFETY: a child of this program that hasn't been waited for: the number is still its own
        unsafe { libc::kill(pid as i32, libc::SIGKILL) };
    }
}

/// Nobody has moved the mouse or pressed a key for this long.
pub fn hands_still_for() -> Duration {
    // SAFETY: only asks (the whole session's state, any kind of input)
    Duration::from_secs_f64(unsafe { CGEventSourceSecondsSinceLastEventType(0, u32::MAX) }.max(0.0))
}

/// The person asks the system for less motion.
pub fn still() -> bool {
    // SAFETY: a BOOL property of NSWorkspace
    unsafe { msg_send![&*NSWorkspace::sharedWorkspace(), accessibilityDisplayShouldReduceMotion] }
}

/// The window was moved or sized (the system's own events, many of them while the pointer holds it).
pub(crate) fn moved(label: &str) {
    if !is_tab(label) {
        return;
    }
    let grouped = GROUPED.load(Ordering::SeqCst);
    on_main(move |_, ns| {
        if !seen(ns) || half::moved(ns) {
            return;
        }
        if !grouped && pointer().2 {
            say(json!({ "moving": true }));
        }
        let n = MOVES.fetch_add(1, Ordering::SeqCst) + 1;
        settled(n);
    });
}

/// Once the window has stood still, and nothing holds it, the hidden ones take its place.
fn settled(n: u64) {
    later(120, move |_, ns| {
        if MOVES.load(Ordering::SeqCst) != n || !seen(ns) {
            return;
        }
        if pointer().2 {
            settled(n);
            return;
        }
        say(json!({ if GROUPED.load(Ordering::SeqCst) { "moved" } else { "dropped" }: true }));
    });
}

/// Ends a move the system makes with the window: it takes this for the button coming up.
fn let_go_of(ns: &NSWindow) {
    let Some(mtm) = MainThreadMarker::new() else { return };
    let up = objc2_app_kit::NSEvent::mouseEventWithType_location_modifierFlags_timestamp_windowNumber_context_eventNumber_clickCount_pressure(
        NSEventType::LeftMouseUp,
        ns.mouseLocationOutsideOfEventStream(),
        objc2_app_kit::NSEventModifierFlags::empty(),
        0.0,
        ns.windowNumber(),
        None,
        0,
        1,
        0.0,
    );
    if let Some(up) = up {
        NSApplication::sharedApplication(mtm).postEvent_atStart(&up, true);
    }
}

/// Which window is in use: the page marks its tab.
pub(crate) fn focused(window: &tauri::Window, on: bool) {
    if !is_tab(window.label()) || (on && UNSEEN.load(Ordering::SeqCst)) {
        return;
    }
    let _ = window.emit_to(window.label(), "tabs-front", on);
    if on && GROUPED.load(Ordering::SeqCst) {
        say(json!({ "used": true }));
        on_main(|_, ns| half::together(ns));
    }
}

// ---------- the Dock, the menu bar, the keyboard ----------

/// The group is one program in the Dock, DotAny, whichever tab shows. A window of its own is its tool's again, with the
/// tool's icon and menu bar.
fn dress(grouped: bool) {
    let Some(mtm) = MainThreadMarker::new().filter(|_| member()) else { return };
    let app = NSApplication::sharedApplication(mtm);
    app.setActivationPolicy(match grouped {
        true => NSApplicationActivationPolicy::Accessory,
        false => NSApplicationActivationPolicy::Regular,
    });
    if !grouped {
        platform::use_bundle_icon();
    }
}

/// DotAny started at login keeps out of the Dock until one of the group's windows shows.
fn take_the_dock() {
    let Some(mtm) = MainThreadMarker::new().filter(|_| !member()) else { return };
    let app = NSApplication::sharedApplication(mtm);
    if app.activationPolicy() != NSApplicationActivationPolicy::Regular {
        app.setActivationPolicy(NSApplicationActivationPolicy::Regular);
    }
}

fn come_forward() {
    if let Some(mtm) = MainThreadMarker::new() {
        #[allow(deprecated)]
        NSApplication::sharedApplication(mtm).activateIgnoringOtherApps(true);
    }
}

/// Gives the keyboard, and the place in front, to another program: since macOS 14 the one in front has to let it go.
fn give_way(pid: i32) {
    let Some(mtm) = MainThreadMarker::new() else { return };
    let Some(to) = NSRunningApplication::runningApplicationWithProcessIdentifier(pid) else { return };
    let me = NSApplication::sharedApplication(mtm);
    let from = NSRunningApplication::currentApplication();
    // SAFETY: both exist since macOS 14, and are asked for first
    unsafe {
        if msg_send![&*me, respondsToSelector: sel!(yieldActivationToApplication:)] {
            let _: () = msg_send![&*me, yieldActivationToApplication: &*to];
            let _: bool = msg_send![&*to, activateFromApplication: &*from, options: 0usize];
        } else {
            // NSApplicationActivateIgnoringOtherApps
            let _: bool = msg_send![&*to, activateWithOptions: 2usize];
        }
    }
}

/// The hub says which tool's window is in front of the group; 0: its own.
pub fn front(hwnd: isize) {
    FRONT.store(hwnd, Ordering::SeqCst);
    on_main(move |w, _| {
        if hwnd != 0 {
            take_the_dock();
        }
        platform::refresh_menu(w.app_handle());
    });
}

fn watch_activation() {
    static ONCE: std::sync::Once = std::sync::Once::new();
    ONCE.call_once(|| {
        // SAFETY: AppKit's own names
        let (active, hides) = unsafe {
            (objc2_app_kit::NSApplicationDidBecomeActiveNotification, objc2_app_kit::NSApplicationDidHideNotification)
        };
        hear_of(active, None, activated);
        let other = RcBlock::new(|n: NonNull<objc2_foundation::NSNotification>| {
            // SAFETY: the notification, alive in this call, holds the program under this name
            let app: Option<Retained<NSRunningApplication>> = unsafe {
                let info: *mut AnyObject = msg_send![n.as_ref(), userInfo];
                msg_send![info, objectForKey: &*NSString::from_str("NSWorkspaceApplicationKey")]
            };
            if let Some(app) = app {
                recolour(&app);
            }
        });
        // SAFETY: the block takes only the notification
        let token = unsafe {
            NSWorkspace::sharedWorkspace().notificationCenter().addObserverForName_object_queue_usingBlock(
                Some(objc2_app_kit::NSWorkspaceDidActivateApplicationNotification),
                None,
                None,
                &other,
            )
        };
        std::mem::forget(token);
        hear_of(hides, None, hidden);
        // Close chosen in this program's own menu bar, or its key: the window is asked to close just as its red button
        // asks it, a moment later
        let chosen = RcBlock::new(|n: NonNull<objc2_foundation::NSNotification>| {
            // SAFETY: the notification, alive in this call, holds the item under this name
            let action = unsafe {
                let info: *mut AnyObject = msg_send![n.as_ref(), userInfo];
                let item: *mut AnyObject = msg_send![info, objectForKey: &*NSString::from_str("MenuItem")];
                let action: Option<objc2::runtime::Sel> = if item.is_null() { None } else { msg_send![item, action] };
                action
            };
            if action == Some(sel!(performClose:)) {
                *lock(&BY_MENU) = Some(Instant::now());
            } else if action == Some(sel!(hideOtherApplications:)) && menu_goes_on() {
                // the tool whose window is in front is another program to the system, and hides with the others
                later(150, |_, _| {
                    let front = tie(FRONT.load(Ordering::SeqCst));
                    if let Some(t) =
                        front.and_then(|t| NSRunningApplication::runningApplicationWithProcessIdentifier(t.pid))
                    {
                        t.unhide();
                        give_way(t.processIdentifier());
                    }
                });
            }
        });
        // SAFETY: the block takes only the notification
        let token = unsafe {
            objc2_foundation::NSNotificationCenter::defaultCenter().addObserverForName_object_queue_usingBlock(
                Some(&NSString::from_str("NSMenuWillSendActionNotification")),
                None,
                None,
                &chosen,
            )
        };
        std::mem::forget(token);
    });
}

/// Runs `f` at every notification of this name, for as long as the program runs.
fn hear_of(name: &NSString, of: Option<&AnyObject>, f: impl Fn() + 'static) {
    let block = RcBlock::new(move |_: NonNull<objc2_foundation::NSNotification>| f());
    // SAFETY: the block takes only the notification
    let token = unsafe {
        objc2_foundation::NSNotificationCenter::defaultCenter().addObserverForName_object_queue_usingBlock(
            Some(name),
            of,
            None,
            &block,
        )
    };
    std::mem::forget(token);
}

/// The window goes to the Dock and comes back: the other half with it.
fn watch_dock(ns: &NSWindow) {
    // SAFETY: AppKit's own names
    let (goes, comes) = unsafe {
        (objc2_app_kit::NSWindowDidMiniaturizeNotification, objc2_app_kit::NSWindowDidDeminiaturizeNotification)
    };
    hear_of(goes, Some(ns), || half::duck(true));
    hear_of(comes, Some(ns), || half::duck(false));
}

/// The group hides as one program does (⌘H, the Dock's Hide): what one of its programs does, the others do too.
fn hidden() {
    match SIDE.get() {
        Some(Side::Host(_)) => {
            tell(FRONT.load(Ordering::SeqCst), &json!({ "do": "hide-app" }));
        }
        Some(Side::Member { hub, .. }) if GROUPED.load(Ordering::SeqCst) => {
            half::send(json!({ "do": "hide-app" }));
            if let Some(hub) = NSRunningApplication::runningApplicationWithProcessIdentifier(*hub) {
                if !hub.isHidden() {
                    hub.hide();
                }
            }
        }
        _ => {}
    }
}

/// This program came to the front. The hub with a tool's window in front (a click in the Dock, ⌘Tab) passes that on. A
/// tool that was clicked while another program was in front has that one's menu bar over it, as accessories do: it goes
/// by way of the hub, which brings DotAny's.
fn activated() {
    match SIDE.get() {
        Some(Side::Host(_)) => {
            let front = FRONT.load(Ordering::SeqCst);
            let own = lock(&WINDOW).clone().and_then(|w| ns_of(&w)).is_some_and(|ns| seen(&ns));
            if let Some(t) = tie(front).filter(|_| !own) {
                give_way(t.pid);
            }
        }
        Some(Side::Member { hub, .. }) if GROUPED.load(Ordering::SeqCst) => {
            static LAST: Mutex<Option<Instant>> = Mutex::new(None);
            let owner = NSWorkspace::sharedWorkspace().menuBarOwningApplication().map(|a| a.processIdentifier());
            let mut last = lock(&LAST);
            // once: a hub that can't take it would send this one back and forth
            if owner != Some(*hub) && last.is_none_or(|t| t.elapsed() > Duration::from_secs(1)) {
                *last = Some(Instant::now());
                drop(last);
                give_way(*hub);
            }
        }
        _ => {}
    }
}

/// Close was chosen in the menu bar: this tab's, as ⌘W.
static BY_MENU: Mutex<Option<Instant>> = Mutex::new(None);

/// Something chosen in the hub's menu bar while a tool's window is in front: `item` is the family's own item or the
/// system's action (`copy:`). False when the hub's own window is in front.
pub(crate) fn menu(item: &str) -> bool {
    let front = FRONT.load(Ordering::SeqCst);
    front != 0 && matches!(SIDE.get(), Some(Side::Host(_))) && tell(front, &json!({ "do": "menu", "item": item }))
}

/// Whether what the menu bar offers is for a tool's window now.
pub(crate) fn menu_goes_on() -> bool {
    FRONT.load(Ordering::SeqCst) != 0
}

fn menu_here(app: &AppHandle, item: &str) {
    if !item.ends_with(':') {
        platform::menu_item(app, item);
        return;
    }
    let Some(mtm) = MainThreadMarker::new() else { return };
    if item == "performClose:" {
        *lock(&BY_MENU) = Some(Instant::now());
    }
    let Ok(name) = std::ffi::CString::new(item) else { return };
    let action = objc2::runtime::Sel::register(&name);
    // SAFETY: an action the menu bar's own items send, to whatever takes it here
    unsafe {
        let _: bool = msg_send![&*NSApplication::sharedApplication(mtm), sendAction: action, to: std::ptr::null::<AnyObject>(), from: std::ptr::null::<AnyObject>()];
    }
}

/// The hub's open panel, a sheet on the tab that is showing: what is chosen goes to the hub.
fn pick(window: &WebviewWindow) {
    static EXTS: OnceLock<Vec<&'static str>> = OnceLock::new();
    let exts =
        EXTS.get_or_init(|| members::FAMILY.iter().flat_map(|m| m.exts.iter().chain(m.rare.iter()).copied()).collect());
    let start = window.app_handle().state::<crate::Base>().start_folder_in(window.label());
    platform::open_panel_for(Some(window), exts, start, platform::Pick::Files, |files| {
        if !files.is_empty() {
            let files: Vec<_> = files.iter().map(|p| p.to_string_lossy().into_owned()).collect();
            say(json!({ "open": files }));
        }
    });
}

/// Where the pointer is on the screen, and whether the main button is down. A test build takes both from a file when
/// `DOTANY_TABS_POINTER` names one ("x y down").
pub fn pointer() -> (i32, i32, bool) {
    if let Some(p) = if crate::TEST_BUILD { std::env::var_os("DOTANY_TABS_POINTER") } else { None } {
        static LAST: Mutex<(i32, i32, bool)> = Mutex::new((0, 0, false));
        let text = std::fs::read_to_string(p).unwrap_or_default();
        let n: Vec<i32> = text.split_whitespace().filter_map(|x| x.parse().ok()).collect();
        // caught while it is being written: as it was
        if let [x, y, down] = n[..] {
            *lock(&LAST) = (x, y, down == 1);
        }
        return *lock(&LAST);
    }
    // SAFETY: an event made only to read where the pointer is, released here
    unsafe {
        let e = CGEventCreate(std::ptr::null());
        if e.is_null() {
            return (0, 0, false);
        }
        let at = CGEventGetLocation(e);
        CFRelease(e);
        (at.x as i32, at.y as i32, CGEventSourceButtonState(0, 0))
    }
}
