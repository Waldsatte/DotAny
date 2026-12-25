//! Tabs: a window that is one of DotAny's.
//!
//! Every file stays a program of its own, with its own window. The windows of one group stand at one place and one of
//! them shows; every page draws the same line of tabs over its top bar (shared/web/tabs). DotAny (the hub) keeps the
//! list, says which window shows, and starts the tools; it gives each one `DOTANY_TABS`, and with it this module makes
//! the tool's first window a tab: made hidden, shown when the hub says so, exactly where the window before it was.
//!
//! The two sides talk in JSON over WM_COPYDATA: `say` to the hub, `tell` to a window. A program that hangs holds up
//! nobody: a message to it is given up after a moment. If the hub ends while a tool is still in the group, the tool's
//! window shows by itself, so nothing unsaved is ever left in a window nobody can reach.

pub mod half;

use crate::{lock, platform};
use serde_json::{Value, json};
use std::ffi::c_void;
use std::path::Path;
use std::sync::atomic::{AtomicBool, AtomicIsize, AtomicU64, Ordering};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter, Manager, WebviewWindow};
use windows_sys::Win32::Foundation::{CloseHandle, HWND, LPARAM, LRESULT, POINT, RECT, WPARAM};
use windows_sys::Win32::Graphics::Dwm::{
    DWMWA_CLOAK, DWMWA_TRANSITIONS_FORCEDISABLED, DwmFlush, DwmSetWindowAttribute,
};
use windows_sys::Win32::System::Threading::{
    INFINITE, OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION, QueryFullProcessImageNameW, WaitForSingleObject,
};
use windows_sys::Win32::UI::Input::KeyboardAndMouse::{GetAsyncKeyState, ReleaseCapture, VK_LBUTTON, VK_RBUTTON};
use windows_sys::Win32::UI::Shell::{DefSubclassProc, ExtractIconExW, RemoveWindowSubclass, SetWindowSubclass};
use windows_sys::Win32::UI::WindowsAndMessaging::*;

/// The variable a tool started as a tab gets: `<the hub's receiving window>:<the hub's process>:<the tab>:<1 for one
/// kept ready with nothing in it>:<left>:<top>:<right>:<bottom>`, the last four where the group's window is.
pub const ENV: &str = "DOTANY_TABS";
/// What a tool starts the hub with, before the file it was started on: `--opened-with=dotany-text`.
pub const OPENED_WITH: &str = "--opened-with=";
/// A property on the window of a tool kept ready with nothing in it: the installer ends such a program itself, rather
/// than asking the person to close a window they can't see (installer/src-tauri/src/system.rs).
const IDLE: &str = "DotAny.Idle";
/// Marks our WM_COPYDATA among any other program's.
const MARK: usize = 0x446F_7454;
/// A message taken in WM_COPYDATA is handled once the sender has its answer: a boxed `Value`.
const HANDLE: u32 = WM_APP + 0x54;
const SUBCLASS: usize = 0x7461;
const PRESENT: usize = 0x7462;
const HIDE: usize = 0x7463;
/// The taskbar's one button for the group, and for a window that has left it.
const GROUP: &str = "DotAny.Tabs";
/// The class of the hub's receiving window.
pub const HUB_CLASS: &str = "DotAnyTabs";

const SCRIPT: &str = include_str!("../../web/tabs/tabs.js");
const STYLE: &str = include_str!("../../web/tabs/tabs.css");

/// WM_COPYDATA's COPYDATASTRUCT.
#[repr(C)]
struct CopyData {
    mark: usize,
    len: u32,
    data: *const c_void,
}

type Hear = Box<dyn Fn(u32, Value) + Send + Sync>;

enum Side {
    /// A tool in a tab: where the hub hears it, and which tab it is.
    Member { hub: isize, id: u32 },
    /// The hub: what its own window says goes straight to it.
    Host(Hear),
}

static SIDE: OnceLock<Side> = OnceLock::new();
/// The window that is the tab: the program's first.
static WINDOW: Mutex<Option<String>> = Mutex::new(None);
static HWND_: AtomicIsize = AtomicIsize::new(0);
/// In the group, or a window of its own now.
static GROUPED: AtomicBool = AtomicBool::new(true);
/// The next close is this tab's alone (its cross), not the whole window's.
static CLOSING: AtomicBool = AtomicBool::new(false);
/// The hub has shown another tab in this one's place: it can go.
static GO: AtomicBool = AtomicBool::new(false);
/// Kept ready with nothing in it, until the hub gives it a file: nobody has seen its window.
static SPARE: AtomicBool = AtomicBool::new(false);
/// The window is shown to its page only, not to the person (`unseen`).
static UNSEEN: AtomicBool = AtomicBool::new(false);
/// Where the group's window is as this one is made.
static FIRST: Mutex<Option<[i32; 4]>> = Mutex::new(None);
/// The show waiting for its page to have drawn the row, 0 for none.
static DRAWING: AtomicU64 = AtomicU64::new(0);
static NEXT: Mutex<Option<Show>> = Mutex::new(None);
/// Shut, but kept as it is for a moment: its file may be asked for again.
static KEPT: AtomicBool = AtomicBool::new(false);
/// A window that hides once the one over it is all there: 1 it waits, 2 its page is being pictured meanwhile.
static HIDING: AtomicU64 = AtomicU64::new(0);
/// Counts the fades: a new one ends the one before it.
static FADES: AtomicU64 = AtomicU64::new(0);
/// Whether the window can be seen through now (WS_EX_LAYERED): only while it comes up, or is held over a half. At
/// rest it is an ordinary window, which the screen can show without putting it together with what lies under it.
static SHEER: AtomicBool = AtomicBool::new(false);
/// Whether it ever may.
static FADING: AtomicBool = AtomicBool::new(false);
/// The tool's own icon, while its window has DotAny's.
static OWN_ICON: AtomicIsize = AtomicIsize::new(0);

/// Where a window is and is to be, as Windows keeps it: its place when neither maximized nor minimized, and where it is
/// now (they differ while it is snapped).
#[derive(Clone, Copy, Default, Debug)]
pub struct Place {
    pub normal: [i32; 4],
    pub rect: [i32; 4],
    pub max: bool,
}

impl Place {
    pub fn json(self) -> Value {
        json!({ "normal": self.normal, "rect": self.rect, "max": self.max })
    }

    fn read(v: &Value) -> Option<Place> {
        let four = |k: &str| -> Option<[i32; 4]> {
            let a = v.get(k)?.as_array()?;
            let n = |i: usize| a.get(i).and_then(Value::as_i64).map(|x| x as i32);
            Some([n(0)?, n(1)?, n(2)?, n(3)?])
        };
        Some(Place { normal: four("normal")?, rect: four("rect")?, max: v["max"].as_bool().unwrap_or(false) })
    }

    /// Another window's place (minimized: where it comes back to).
    pub fn of(hwnd: isize) -> Option<Place> {
        unsafe {
            let mut p: WINDOWPLACEMENT = std::mem::zeroed();
            p.length = std::mem::size_of::<WINDOWPLACEMENT>() as u32;
            if GetWindowPlacement(hwnd as HWND, &mut p) == 0 {
                return None;
            }
            let four = |r: RECT| [r.left, r.top, r.right, r.bottom];
            let low = IsIconic(hwnd as HWND) != 0;
            let mut r: RECT = std::mem::zeroed();
            GetWindowRect(hwnd as HWND, &mut r);
            let normal = four(p.rcNormalPosition);
            let max = IsZoomed(hwnd as HWND) != 0 || (low && p.flags & WPF_RESTORETOMAXIMIZED != 0);
            Some(Place { normal, rect: if low { normal } else { four(r) }, max })
        }
    }
}

struct Show {
    n: u64,
    /// not to be seen before this
    after: Instant,
    /// a window this one comes up under, without taking the keyboard (0: it comes to the front)
    under: isize,
    /// how long it takes to come up over the one before it
    fade: u32,
}

// ---------- who is who ----------

/// The program was started as a tab: read before any window is made.
pub(crate) fn join() {
    let Some(v) = std::env::var(ENV).ok() else { return };
    // SAFETY: before the program starts any thread of its own
    unsafe { std::env::remove_var(ENV) };
    let mut parts = v.split(':');
    let mut next = || parts.next().and_then(|p| p.parse::<i64>().ok());
    let (Some(hub), Some(pid), Some(id)) = (next(), next(), next()) else { return };
    let _ = SIDE.set(Side::Member { hub: hub as isize, id: id as u32 });
    SPARE.store(next() == Some(1), Ordering::SeqCst);
    if let (Some(l), Some(t), Some(r), Some(b)) = (next(), next(), next(), next()) {
        *lock(&FIRST) = Some([l as i32, t as i32, r as i32, b as i32]);
    }
    std::thread::spawn(move || unsafe {
        const SYNCHRONIZE: u32 = 0x0010_0000;
        let hub = OpenProcess(SYNCHRONIZE, 0, pid as u32);
        if !hub.is_null() {
            WaitForSingleObject(hub, INFINITE);
            CloseHandle(hub);
        }
        // one with nothing in it goes too
        if SPARE.load(Ordering::SeqCst) || KEPT.load(Ordering::SeqCst) {
            std::process::exit(0);
        }
        // the hub has gone: a window still in the group stands on its own
        while HWND_.load(Ordering::SeqCst) == 0 {
            std::thread::sleep(Duration::from_millis(50));
        }
        post(json!({ "do": "alone" }));
    });
}

/// A file opened from outside DotAny (File Explorer starts the tool on it) becomes a tab: the hub is told, or started
/// where it isn't running. True once it has taken it, and this program has nothing left to do. False with tabs turned
/// off, without a hub beside this program, or when the hub can't be reached: then the file opens here, in a window of
/// its own.
pub(crate) fn hand_off(tool: &crate::Tool) -> bool {
    let mut args = std::env::args_os().skip(1);
    // on one file and nothing else: any other start says more precisely what it is for
    let (Some(path), None) = (args.next(), args.next()) else { return false };
    let asked = SIDE.get().is_some() || crate::job::running() || !tool.opens_files;
    // under test a tool is itself, unless the test is about this
    if asked || (crate::TEST_BUILD && std::env::var_os("DOTANY_TABS_OUTSIDE").is_none()) {
        return false;
    }
    let Some(path) = std::path::absolute(&path).ok().filter(|p| p.is_file()) else { return false };
    let (Some(hub), Some(me)) = (platform::sibling_tool("dotany"), std::env::current_exe().ok()) else { return false };
    let Some(me) = me.file_stem().and_then(|n| n.to_str()) else { return false };
    let Some(file) = path.to_str() else { return false };
    if let Some(inbox) = running_hub(&hub) {
        unsafe { AllowSetForegroundWindow(ASFW_ANY) };
        return tell(inbox, &json!({ "from": 0, "msg": { "outside": file, "program": me } }));
    }
    let data = std::env::var_os("DOTANY_HUB_DATA").map(Into::into).unwrap_or_else(|| platform::data_dir("Hub"));
    crate::members::tabs_on(&crate::settings::load(&data).values)
        && std::process::Command::new(hub).arg(format!("{OPENED_WITH}{me}")).arg(&path).spawn().is_ok()
}

/// Where a running hub started from `exe` hears the tools: another copy's hub isn't this one's.
fn running_hub(exe: &Path) -> Option<isize> {
    let class: Vec<u16> = HUB_CLASS.encode_utf16().chain([0]).collect();
    let exe = std::fs::canonicalize(exe).ok()?;
    let mut at: HWND = std::ptr::null_mut();
    loop {
        at = unsafe { FindWindowExW(HWND_MESSAGE, at, class.as_ptr(), std::ptr::null()) };
        if at.is_null() {
            return None;
        }
        let mut pid = 0;
        unsafe { GetWindowThreadProcessId(at, &mut pid) };
        if program_of(pid).and_then(|p| std::fs::canonicalize(p).ok()).is_some_and(|p| p == exe) {
            return Some(at as isize);
        }
    }
}

/// The path of a running program.
fn program_of(pid: u32) -> Option<std::path::PathBuf> {
    unsafe {
        let process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
        if process.is_null() {
            return None;
        }
        let mut name = [0u16; 1024];
        let mut len = name.len() as u32;
        let ok = QueryFullProcessImageNameW(process, 0, name.as_mut_ptr(), &mut len) != 0;
        CloseHandle(process);
        ok.then(|| String::from_utf16_lossy(&name[..len as usize]).into())
    }
}

/// Says to the installer, or takes back, that nobody has seen this window.
fn idle(hwnd: HWND, on: bool) {
    let name: Vec<u16> = IDLE.encode_utf16().chain([0]).collect();
    unsafe {
        if on {
            SetPropW(hwnd, name.as_ptr(), std::ptr::without_provenance_mut(1));
        } else {
            RemovePropW(hwnd, name.as_ptr());
        }
    }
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
    let mut window = lock(&WINDOW);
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
    lock(&WINDOW).as_deref() == Some(label)
}

/// A tool's tab is made hidden; the hub's window shows as it always has.
pub(crate) fn starts_hidden() -> bool {
    matches!(SIDE.get(), Some(Side::Member { .. }))
}

/// What the tab's page runs before its own scripts.
pub(crate) fn script(name: &str) -> String {
    // a test build can take them from a folder, so a change to them needs no new build
    let from = |file: &str, own: &str| {
        let dir = if crate::TEST_BUILD { std::env::var_os("DOTANY_TABS_PAGE") } else { None };
        dir.and_then(|d| std::fs::read_to_string(Path::new(&d).join(file)).ok()).unwrap_or_else(|| own.to_string())
    };
    let boot =
        json!({ "id": my_id(), "name": name, "off": !GROUPED.load(Ordering::SeqCst), "css": from("tabs.css", STYLE) });
    format!("window.__DOTANY_TABS__={boot};{}", from("tabs.js", SCRIPT))
}

// ---------- talking ----------

/// A message to one of our windows, in this program or another. False when it isn't there or doesn't answer.
pub fn tell(hwnd: isize, msg: &Value) -> bool {
    let text = msg.to_string();
    let data = CopyData { mark: MARK, len: text.len() as u32, data: text.as_ptr().cast() };
    let mut out = 0usize;
    unsafe {
        SendMessageTimeoutW(
            hwnd as HWND,
            WM_COPYDATA,
            0,
            &data as *const CopyData as LPARAM,
            SMTO_ABORTIFHUNG,
            400,
            &mut out,
        ) != 0
            && out == 1
    }
}

/// What a WM_COPYDATA holds, when it is one of ours.
///
/// # Safety
/// `l` is the message's own LPARAM.
pub unsafe fn heard(l: LPARAM) -> Option<Value> {
    let d = unsafe { &*(l as *const CopyData) };
    if d.mark != MARK || d.data.is_null() || d.len > 4 << 20 {
        return None;
    }
    serde_json::from_slice(unsafe { std::slice::from_raw_parts(d.data.cast::<u8>(), d.len as usize) }).ok()
}

/// Says something to the hub. The program in front lets the hub, and the window it shows next, come to the front.
pub fn say(msg: Value) -> bool {
    unsafe { AllowSetForegroundWindow(ASFW_ANY) };
    match SIDE.get() {
        Some(Side::Member { hub, id }) => tell(*hub, &json!({ "from": id, "msg": msg })),
        Some(Side::Host(hear)) => {
            hear(0, msg);
            true
        }
        None => false,
    }
}

/// A file another program of the family would be started for opens as a tab instead. False without a hub.
pub(crate) fn open(path: &Path, program: Option<&str>) -> bool {
    matches!(SIDE.get(), Some(Side::Member { .. }))
        && say(json!({ "open": [path.to_string_lossy()], "program": program }))
}

/// A new file in a window of its own (Text's New while a file is open): a tab. False without a hub.
pub fn make(tool: &str, ext: &str) -> bool {
    matches!(SIDE.get(), Some(Side::Member { .. })) && say(json!({ "make": tool, "ext": ext }))
}

/// `open`, for a tool that opens its own windows: in the same tool.
pub fn open_path(path: &str) -> bool {
    let me = std::env::current_exe().ok();
    open(Path::new(path), me.as_deref().and_then(|e| e.file_stem()).and_then(|n| n.to_str()))
}

/// Whether this program's window is one of the group's tabs now.
pub(crate) fn here() -> bool {
    starts_hidden() && GROUPED.load(Ordering::SeqCst)
}

/// What the page says. `drawn` is for this window alone: the row is drawn, so it can show.
#[tauri::command]
pub fn tabs_say(window: WebviewWindow, msg: Value) {
    if !is_tab(window.label()) {
        return;
    }
    if let Some(n) = msg["drawn"].as_u64() {
        if DRAWING.load(Ordering::SeqCst) == n {
            present(&window);
        }
        return;
    }
    // so is what its small picture shows, and whether it is in full screen
    if let Some(look) = msg.get("look") {
        if look.is_null() {
            step_back(&window, HWND_.load(Ordering::SeqCst) as HWND);
        } else {
            picture(&window, msg);
        }
        return;
    }
    if let Some(on) = msg["full"].as_bool() {
        half::full(HWND_.load(Ordering::SeqCst) as HWND, on);
        return;
    }
    say(msg);
}

/// The window's own buttons over the right half are the whole window's. False when this window does it itself.
pub(crate) fn control(label: &str, action: &str) -> bool {
    is_tab(label) && half::is_right() && matches!(action, "minimize" | "toggle") && say(json!({ "control": action }))
}

/// Whether the window counts as maximized for its page, when that isn't its own to say.
pub(crate) fn maximized(label: &str) -> Option<bool> {
    if is_tab(label) { half::maximized() } else { None }
}

/// How large the page is when the window has only the left half of it, as it is with the whole window.
pub(crate) fn whole(label: &str) -> Option<(u32, u32)> {
    if is_tab(label) { half::whole(HWND_.load(Ordering::SeqCst)) } else { None }
}

/// The tab's page is ready: the hub shows it when it is its turn. False when the window isn't a hidden tab, and comes to
/// the front itself.
pub(crate) fn ready(label: &str) -> bool {
    if !is_tab(label) || !starts_hidden() {
        return false;
    }
    // nothing in it yet: out of sight until it gets a file
    if SPARE.load(Ordering::SeqCst) {
        post(json!({ "do": "hide" }));
    }
    say(json!({ "ready": true }));
    true
}

/// The system's close (Alt+F4, the window's own button) on a window with tabs is the whole group's: the hub asks each
/// tab. False when this window closes by itself.
pub(crate) fn close_all(label: &str) -> bool {
    // one kept ready is nobody's window: it goes alone, at once (the installer closes programs this way)
    if is_tab(label) && SPARE.load(Ordering::SeqCst) {
        std::process::exit(0);
    }
    is_tab(label)
        && GROUPED.load(Ordering::SeqCst)
        && !CLOSING.swap(false, Ordering::SeqCst)
        // asked of DotAny's own window by another program (the installer, before it replaces it), DotAny itself ends: its
        // close button and Alt+F4 don't come this way
        && say(json!({ "quit": true, "end": !starts_hidden() }))
}

/// The page has closed its file and the window goes: first the hub shows another tab in its place, so there is never a
/// moment with no window there.
pub(crate) fn leave(window: &WebviewWindow) -> bool {
    if !is_tab(window.label()) || !starts_hidden() {
        return false;
    }
    let grouped = GROUPED.load(Ordering::SeqCst);
    if !say(json!({ "closing": true })) || !grouped {
        return false;
    }
    let w = window.clone();
    std::thread::spawn(move || {
        for _ in 0..80 {
            if GO.load(Ordering::SeqCst) || KEPT.load(Ordering::SeqCst) {
                break;
            }
            std::thread::sleep(Duration::from_millis(10));
        }
        if !KEPT.load(Ordering::SeqCst) {
            let _ = w.destroy();
        }
    });
    true
}

// ---------- the window ----------

fn post(msg: Value) {
    let data = Box::into_raw(Box::new(msg));
    unsafe {
        if PostMessageW(HWND_.load(Ordering::SeqCst) as HWND, HANDLE, 0, data as LPARAM) == 0 {
            drop(Box::from_raw(data));
        }
    }
}

/// Once, for the tab's window as it is made.
pub(crate) fn prepare(window: &WebviewWindow) {
    let inner = window.clone();
    let _ = window.run_on_main_thread(move || unsafe {
        let Ok(hwnd) = inner.hwnd() else { return };
        let hwnd = hwnd.0 as HWND;
        HWND_.store(hwnd as isize, Ordering::SeqCst);
        // made anew after its WebView went: nothing the window before it was in the middle of goes on
        half::anew();
        *lock(&NEXT) = None;
        HIDING.store(0, Ordering::SeqCst);
        SHEER.store(false, Ordering::SeqCst);
        UNSEEN.store(false, Ordering::SeqCst);
        let data = Box::into_raw(Box::new(inner));
        SetWindowSubclass(hwnd, Some(proc), SUBCLASS, data as usize);
        OWN_ICON.store(SendMessageW(hwnd, WM_GETICON, ICON_BIG as usize, 0), Ordering::SeqCst);
        if GROUPED.load(Ordering::SeqCst) {
            dress(hwnd, true);
            // a film stays with the screen's own way of showing it, which a window that fades doesn't have
            FADING.store((*data).state::<crate::Base>().tool.folder != "Video", Ordering::SeqCst);
        }
        if SPARE.load(Ordering::SeqCst) {
            idle(hwnd, true);
        }
        if starts_hidden() {
            // its page draws from the start, at the size it will have
            if let Some(r) = lock(&FIRST).take().filter(|r| r[2] > r[0]) {
                put(hwnd, r, 0);
            }
            unseen(hwnd);
        }
        say(json!({ "hwnd": hwnd as isize as i64 }));
    });
}

unsafe extern "system" fn proc(hwnd: HWND, msg: u32, w: WPARAM, l: LPARAM, _id: usize, data: usize) -> LRESULT {
    let window = unsafe { &*(data as *const WebviewWindow) };
    if let Some(out) = unsafe { half::hear(hwnd, msg, w, l) } {
        return out;
    }
    match msg {
        // Tauri writes all of these styles anew whenever the window shows, hides or is maximized, without the ones it
        // knows nothing of: they stay
        WM_STYLECHANGING if w as i32 == GWL_EXSTYLE => {
            let to = unsafe { &mut *(l as *mut STYLESTRUCT) };
            if SHEER.load(Ordering::SeqCst) {
                to.styleNew |= WS_EX_LAYERED;
            }
            if half::is_right() {
                to.styleNew |= WS_EX_TOOLWINDOW;
            }
        }
        // which window is in use: the page marks its tab
        WM_ACTIVATE => {
            let on = w & 0xFFFF != 0;
            let _ = window.emit_to(window.label(), "tabs-front", on);
            if on && GROUPED.load(Ordering::SeqCst) {
                say(json!({ "used": true }));
            }
        }
        WM_TIMER if w == HIDE => {
            step_back(window, hwnd);
            return 0;
        }
        WM_COPYDATA => {
            if let Some(v) = unsafe { heard(l) } {
                post(v);
                return 1;
            }
        }
        HANDLE => {
            let v = unsafe { Box::from_raw(l as *mut Value) };
            handle(window, hwnd, *v);
            return 0;
        }
        WM_TIMER if w == PRESENT => {
            present(window);
            return 0;
        }
        // a window of its own on the move may be brought to the group's tabs; one of the group's takes the others along
        WM_MOVING if !GROUPED.load(Ordering::SeqCst) => {
            say(json!({ "moving": true }));
        }
        WM_EXITSIZEMOVE => {
            say(json!({ if GROUPED.load(Ordering::SeqCst) { "moved" } else { "dropped" }: true }));
        }
        WM_SIZE if GROUPED.load(Ordering::SeqCst) && matches!(w as u32, SIZE_MAXIMIZED | SIZE_RESTORED) => {
            // after the window has its new size, not from inside the change; while its edge is dragged, at the end
            if seen(hwnd) {
                post(json!({ "do": "sized" }));
            }
        }
        WM_NCDESTROY => unsafe {
            // unless the window made in its place is there already
            let _ = HWND_.compare_exchange(hwnd as isize, 0, Ordering::SeqCst, Ordering::SeqCst);
            RemoveWindowSubclass(hwnd, Some(proc), SUBCLASS);
            let out = DefSubclassProc(hwnd, msg, w, l);
            drop(Box::from_raw(data as *mut WebviewWindow));
            return out;
        },
        _ => {}
    }
    unsafe { DefSubclassProc(hwnd, msg, w, l) }
}

fn handle(window: &WebviewWindow, hwnd: HWND, msg: Value) {
    let page = |m: &Value| {
        let _ = window.emit_to(window.label(), "tabs", m);
    };
    match msg["do"].as_str().unwrap_or_default() {
        "state" => {
            // tabs turned on or off changes DotAny's own window, which nothing shows anew
            if matches!(SIDE.get(), Some(Side::Host(_))) {
                let grouped = !msg["state"]["apart"].as_bool().unwrap_or(false);
                if GROUPED.swap(grouped, Ordering::SeqCst) != grouped {
                    dress(hwnd, grouped);
                }
            }
            page(&msg);
        }
        // a spare gets a file, or a new one to make: its page says it is ready once that is there
        "take" => {
            // the hub gives it again when it had no answer in time
            if !SPARE.swap(false, Ordering::SeqCst) {
                return;
            }
            idle(hwnd, false);
            crate::shown(window);
            unseen(hwnd);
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
                dress(hwnd, !apart);
            }
            // asked for again while it was on its way out, or after it was shut
            KEPT.store(false, Ordering::SeqCst);
            GO.store(false, Ordering::SeqCst);
            if HIDING.swap(0, Ordering::SeqCst) != 0 {
                unsafe { KillTimer(hwnd, HIDE) };
                let _ = window.emit_to(window.label(), "tabs-looked", ());
            }
            let place = Place::read(&msg["place"]);
            let under = msg["under"].as_i64().unwrap_or(0) as isize;
            half::set(hwnd, &msg["half"]);
            unseen(hwnd);
            if let Some(p) = place {
                stand(hwnd, p, under);
            }
            let hold = msg["hold"].as_u64().unwrap_or(0);
            let fade = msg["fade"].as_u64().unwrap_or(0) as u32;
            *lock(&NEXT) = Some(Show { n, after: Instant::now() + Duration::from_millis(hold), under, fade });
            DRAWING.store(n, Ordering::SeqCst);
            unsafe { SetTimer(hwnd, PRESENT, 300 + hold as u32, None) };
            page(&msg);
        }
        // the page gives way to a file that is opening, or has its place again
        "cover" => {
            let _ = window.emit_to(window.label(), "tabs-cover", &msg);
        }
        "drag" => {
            let _ = window.emit_to(window.label(), "tabs-drag", &msg);
        }
        // without giving the keyboard to the window under it, which may be one that hangs and would hold this one up
        "hide" => {
            let after = msg["after"].as_u64().unwrap_or(0) as u32;
            if msg["keep"].as_bool().unwrap_or(false) {
                KEPT.store(true, Ordering::SeqCst);
                lock(&window.state::<crate::Base>().closing).remove(window.label());
                let _ = window.emit_to(window.label(), "tabs-kept", ());
            }
            if after == 0 {
                // one still on its way to show doesn't come after all
                *lock(&NEXT) = None;
                away(window, hwnd);
            } else {
                HIDING.store(if msg["look"].as_bool().unwrap_or(false) { 1 } else { 2 }, Ordering::SeqCst);
                unsafe { SetTimer(hwnd, HIDE, after, None) };
            }
        }
        // two side by side: this one's half, and the other one's window
        "half" => half::set(hwnd, &msg["half"]),
        // out of the picture while the window it lies over is minimized or in full screen
        "duck" => {
            let on = msg["on"].as_bool().unwrap_or(false);
            if half::is_right() && UNSEEN.load(Ordering::SeqCst) != on && lock(&NEXT).is_none() {
                cloak(hwnd, on);
            }
        }
        "control" => {
            crate::commands::window_control(window.clone(), msg["action"].as_str().unwrap_or_default().to_string());
        }
        // a window that would go into the other one's half shows what lies under it
        "faint" => {
            FADES.fetch_add(1, Ordering::SeqCst);
            sheer(hwnd, msg["on"].as_bool().unwrap_or(false).then_some(102));
        }
        // what only the page does: a place for what is carried, the other half's page, a small picture of another tab
        "ghost" | "peer" | "peek" | "held" | "put" => {
            let _ = window.emit_to(window.label(), "tabs-page", &msg);
        }
        // kept long enough
        "end" => {
            let _ = window.destroy();
        }
        // a hidden tab is kept at the size of the one showing
        "place" => {
            if let Some(p) = Place::read(&msg["place"]).filter(|_| !seen(hwnd) && !half::is_right()) {
                put(hwnd, p.rect, 0);
            }
        }
        "raise" => {
            if unsafe { IsIconic(hwnd) } != 0 {
                let _ = window.unminimize();
            }
            let _ = window.set_focus();
        }
        "stop-moving" => unsafe {
            ReleaseCapture();
            SendMessageW(hwnd, WM_CANCELMODE, 0, 0);
        },
        "close" => {
            CLOSING.store(true, Ordering::SeqCst);
            let _ = window.close();
        }
        "go" => GO.store(true, Ordering::SeqCst),
        "pick" => pick(window.clone(), &msg),
        "sized" => {
            let size_move = unsafe {
                let mut info: GUITHREADINFO = std::mem::zeroed();
                info.cbSize = std::mem::size_of::<GUITHREADINFO>() as u32;
                GetGUIThreadInfo(0, &mut info) != 0 && info.flags & GUI_INMOVESIZE != 0
            };
            if !size_move && seen(hwnd) {
                say(json!({ "moved": true }));
            }
        }
        // the hub has gone
        "alone" => {
            page(&json!({ "state": { "tabs": [], "active": my_id(), "seen": [], "apart": true, "alone": true } }));
            // one that has come back into the row from a window of its own is hidden, and not in the group before it shows
            half::set(hwnd, &Value::Null);
            if GROUPED.swap(false, Ordering::SeqCst) || !seen(hwnd) {
                dress(hwnd, false);
                // Tauri takes one that was hidden without it for a window that shows
                unseen(hwnd);
                let _ = window.show();
                cloak(hwnd, false);
                crate::shown(window);
            }
        }
        _ => {}
    }
}

/// The row is drawn (or has taken too long): the window shows, in its place.
fn present(window: &WebviewWindow) {
    let inner = window.clone();
    let _ = window.run_on_main_thread(move || {
        let Ok(hwnd) = inner.hwnd() else { return };
        let hwnd = hwnd.0 as HWND;
        unsafe { KillTimer(hwnd, PRESENT) };
        let mut next = lock(&NEXT);
        let early = next.as_ref().map(|s| s.after.saturating_duration_since(Instant::now())).unwrap_or_default();
        if !early.is_zero() {
            unsafe { SetTimer(hwnd, PRESENT, early.as_millis() as u32 + 1, None) };
            return;
        }
        let Some(next) = next.take() else { return };
        DRAWING.store(0, Ordering::SeqCst);
        still(hwnd, || {
            // through Tauri as well, so its own record of the window stays true
            if next.under == 0 {
                let _ = inner.show();
                if next.fade > 0 {
                    fade_in(&inner, hwnd, next.fade);
                } else {
                    FADES.fetch_add(1, Ordering::SeqCst);
                    sheer(hwnd, None);
                }
                cloak(hwnd, false);
                let _ = inner.set_focus();
            } else {
                put_under(hwnd, next.under);
                let _ = inner.show();
                put_under(hwnd, next.under);
                cloak(hwnd, false);
            }
        });
        crate::shown(&inner);
        let _ = inner.emit_to(inner.label(), "tabs-seen", ());
        say(json!({ "front": next.n }));
    });
}

/// The window comes up over the one before it, which stays until it is all there. A window that can't be seen through
/// (Video's) is there at once.
fn fade_in(whole: &WebviewWindow, hwnd: HWND, ms: u32) {
    let n = FADES.fetch_add(1, Ordering::SeqCst) + 1;
    if !FADING.load(Ordering::SeqCst) {
        return;
    }
    sheer(hwnd, Some(0));
    let (whole, window) = (whole.clone(), hwnd as isize);
    std::thread::spawn(move || {
        let start = Instant::now();
        loop {
            // in step with the screen
            if unsafe { DwmFlush() } < 0 {
                std::thread::sleep(Duration::from_millis(8));
            }
            if FADES.load(Ordering::SeqCst) != n {
                return;
            }
            let t = start.elapsed().as_secs_f64() * 1000.0 / ms as f64;
            let alpha = if t >= 1.0 { 255 } else { (ease(t) * 255.0) as u8 };
            unsafe { SetLayeredWindowAttributes(window as HWND, 0, alpha, LWA_ALPHA) };
            if t >= 1.0 {
                break;
            }
        }
        // on the window's own thread, where the next one would start
        let _ = whole.run_on_main_thread(move || {
            if FADES.load(Ordering::SeqCst) == n {
                sheer(window as HWND, None);
            }
        });
    });
}

/// How much of the window is there, of 255; None makes it an ordinary window again. On the window's own thread.
fn sheer(hwnd: HWND, alpha: Option<u8>) {
    let on = alpha.is_some() && FADING.load(Ordering::SeqCst);
    unsafe {
        if SHEER.swap(on, Ordering::SeqCst) != on {
            let style = GetWindowLongPtrW(hwnd, GWL_EXSTYLE);
            let layered = WS_EX_LAYERED as isize;
            SetWindowLongPtrW(hwnd, GWL_EXSTYLE, if on { style | layered } else { style & !layered });
        }
        if on {
            SetLayeredWindowAttributes(hwnd, 0, alpha.unwrap_or(255), LWA_ALPHA);
        }
    }
}

/// The family's curve, cubic-bezier(.2, .7, .2, 1): how far a movement is at `t` of its time.
fn ease(t: f64) -> f64 {
    let at = |a: f64, b: f64, s: f64| 3.0 * a * s * (1.0 - s).powi(2) + 3.0 * b * s * s * (1.0 - s) + s.powi(3);
    let (mut lo, mut hi) = (0.0, 1.0);
    for _ in 0..24 {
        let mid = (lo + hi) / 2.0;
        if at(0.2, 0.2, mid) < t { lo = mid } else { hi = mid }
    }
    at(0.7, 1.0, (lo + hi) / 2.0)
}

/// The window over this one is all there: this one hides, after its page has been pictured for a look at its tab.
fn step_back(window: &WebviewWindow, hwnd: HWND) {
    unsafe { KillTimer(hwnd, HIDE) };
    if HIDING.compare_exchange(1, 2, Ordering::SeqCst, Ordering::SeqCst).is_ok() {
        let _ = window.emit_to(window.label(), "tabs-look", ());
        // a page that doesn't answer is not waited for
        unsafe { SetTimer(hwnd, HIDE, 700, None) };
        return;
    }
    if HIDING.swap(0, Ordering::SeqCst) != 0 {
        away(window, hwnd);
        let _ = window.emit_to(window.label(), "tabs-looked", ());
    }
}

fn away(window: &WebviewWindow, hwnd: HWND) {
    still(hwnd, || {
        let flags = SWP_HIDEWINDOW | SWP_NOACTIVATE | SWP_NOZORDER | SWP_NOMOVE | SWP_NOSIZE;
        unsafe { SetWindowPos(hwnd, std::ptr::null_mut(), 0, 0, 0, 0, flags) };
        let _ = window.hide();
    });
    let _ = window.emit_to(window.label(), "tabs-cover", json!({ "on": false, "now": true }));
}

/// The page has put its bars away and says what of it to show small: its picture goes to the hub, which keeps it in
/// memory as long as the tab is there.
fn picture(window: &WebviewWindow, mut msg: Value) {
    let w = window.clone();
    platform::picture(window, move |jpeg| {
        if let Some(bytes) = jpeg {
            msg["look"]["src"] = Value::from(format!("data:image/jpeg;base64,{}", base64(&bytes)));
            say(msg);
        }
        let hwnd = HWND_.load(Ordering::SeqCst) as HWND;
        if HIDING.load(Ordering::SeqCst) == 2 {
            step_back(&w, hwnd);
        }
    });
}

fn base64(bytes: &[u8]) -> String {
    const ABC: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(bytes.len().div_ceil(3) * 4);
    for chunk in bytes.chunks(3) {
        let byte = |i: usize| chunk.get(i).copied().unwrap_or(0) as u32;
        let n = byte(0) << 16 | byte(1) << 8 | byte(2);
        for i in 0..4 {
            out.push(if i <= chunk.len() { ABC[(n >> (18 - 6 * i) & 63) as usize] as char } else { '=' });
        }
    }
    out
}

/// A window the person doesn't see yet, while its page draws: shown, for a page in a hidden window draws nothing, but
/// left out of the picture by Windows.
fn unseen(hwnd: HWND) {
    if unsafe { IsWindowVisible(hwnd) } == 0 {
        cloak(hwnd, true);
        still(hwnd, || {
            let flags = SWP_SHOWWINDOW | SWP_NOACTIVATE | SWP_NOZORDER | SWP_NOMOVE | SWP_NOSIZE;
            unsafe { SetWindowPos(hwnd, std::ptr::null_mut(), 0, 0, 0, 0, flags) };
        });
    }
}

/// Whether it is out of the picture with nothing on its way to show it.
fn waits() -> bool {
    UNSEEN.load(Ordering::SeqCst) && lock(&NEXT).is_none()
}

/// Whether the person sees the window.
fn seen(hwnd: HWND) -> bool {
    unsafe { IsWindowVisible(hwnd) != 0 && !UNSEEN.load(Ordering::SeqCst) }
}

fn cloak(hwnd: HWND, on: bool) {
    UNSEEN.store(on, Ordering::SeqCst);
    let on = on as i32;
    unsafe { DwmSetWindowAttribute(hwnd, DWMWA_CLOAK as u32, (&raw const on).cast(), 4) };
}

/// Puts a window where the group's is, maximized if that is.
fn stand(hwnd: HWND, p: Place, under: isize) {
    if under != 0 {
        put(hwnd, p.rect, under);
    }
    unsafe {
        let mut at: WINDOWPLACEMENT = std::mem::zeroed();
        at.length = std::mem::size_of::<WINDOWPLACEMENT>() as u32;
        GetWindowPlacement(hwnd, &mut at);
        let [left, top, right, bottom] = p.normal;
        at.flags = 0;
        at.rcNormalPosition = RECT { left, top, right, bottom };
        at.showCmd = if p.max { SW_SHOWMAXIMIZED } else { SW_SHOWNOACTIVATE } as u32;
        SetWindowPlacement(hwnd, &at);
    }
    if !p.max {
        put(hwnd, p.rect, 0);
    }
}

/// Moves and sizes a window without bringing it forward or giving it the keyboard; under `under`, unless that is 0.
fn put(hwnd: HWND, r: [i32; 4], under: isize) {
    let flags = SWP_NOACTIVATE | if under == 0 { SWP_NOZORDER } else { 0 };
    unsafe { SetWindowPos(hwnd, under as HWND, r[0], r[1], r[2] - r[0], r[3] - r[1], flags) };
}

fn put_under(hwnd: HWND, under: isize) {
    unsafe { SetWindowPos(hwnd, under as HWND, 0, 0, 0, 0, SWP_NOACTIVATE | SWP_NOMOVE | SWP_NOSIZE) };
}

/// Windows fades a window in as it shows and out as it hides; between two tabs nothing may be seen to move.
fn still(hwnd: HWND, run: impl FnOnce()) {
    let set = |on: i32| unsafe {
        DwmSetWindowAttribute(hwnd, DWMWA_TRANSITIONS_FORCEDISABLED as u32, (&raw const on).cast(), 4);
    };
    set(1);
    run();
    set(0);
}

/// The hub's open dialog, over the tab that is showing: what is chosen goes to the hub.
fn pick(window: WebviewWindow, msg: &Value) {
    let words = |k: &str| msg[k].as_str().unwrap_or_default().to_string();
    let exts: Vec<String> = msg["exts"]
        .as_array()
        .map(|a| a.iter().filter_map(|x| x.as_str().map(str::to_string)).collect())
        .unwrap_or_default();
    let label = words("label");
    std::thread::spawn(move || {
        let mut dialog = rfd::FileDialog::new().set_parent(&window).add_filter(label, &exts);
        let app: &AppHandle = window.app_handle();
        let start = app.state::<crate::Base>().start_folder_in(window.label());
        dialog = dialog.set_directory(start.unwrap_or_else(|| platform::user_dir("Documents")));
        let files: Vec<String> =
            dialog.pick_files().unwrap_or_default().iter().map(|p| p.to_string_lossy().into_owned()).collect();
        if !files.is_empty() {
            say(json!({ "open": files }));
        }
    });
}

// ---------- on the taskbar ----------

/// The group is one program on the taskbar, DotAny, whichever tab shows: its windows share an application id and
/// DotAny's icon. A window of its own has its tool's icon and a button of its own.
fn dress(hwnd: HWND, grouped: bool) {
    let id = if grouped { GROUP.to_string() } else { format!("{GROUP}.{}", my_id().unwrap_or(0)) };
    set_app_id(hwnd, &id);
    unsafe {
        let own = OWN_ICON.load(Ordering::SeqCst);
        let icon = if grouped { hub_icon().unwrap_or(own) } else { own };
        if icon != 0 {
            SendMessageW(hwnd, WM_SETICON, ICON_BIG as usize, icon);
        }
    }
}

fn hub_icon() -> Option<isize> {
    static ICON: OnceLock<Option<isize>> = OnceLock::new();
    *ICON.get_or_init(|| {
        let exe = match SIDE.get()? {
            Side::Host(_) => return None,
            Side::Member { .. } => platform::sibling_tool("dotany")?,
        };
        let path: Vec<u16> = exe.to_string_lossy().encode_utf16().chain([0]).collect();
        let mut big: HICON = std::ptr::null_mut();
        unsafe { ExtractIconExW(path.as_ptr(), 0, &mut big, std::ptr::null_mut(), 1) };
        (!big.is_null()).then_some(big as isize)
    })
}

/// System.AppUserModel.ID on one window (IPropertyStore, by its table: this is its only use here).
fn set_app_id(hwnd: HWND, id: &str) {
    #[repr(C)]
    struct Guid(u32, u16, u16, [u8; 8]);
    #[repr(C)]
    struct Key(Guid, u32);
    #[repr(C)]
    struct Variant {
        kind: u16,
        pad: [u16; 3],
        text: *const u16,
        rest: usize,
    }
    #[repr(C)]
    struct Table {
        query: usize,
        add_ref: usize,
        release: unsafe extern "system" fn(*mut c_void) -> u32,
        count: usize,
        at: usize,
        get: usize,
        set: unsafe extern "system" fn(*mut c_void, *const Key, *const Variant) -> i32,
        commit: unsafe extern "system" fn(*mut c_void) -> i32,
    }
    #[link(name = "shell32")]
    unsafe extern "system" {
        fn SHGetPropertyStoreForWindow(hwnd: HWND, iid: *const Guid, out: *mut *mut c_void) -> i32;
    }
    const STORE: Guid = Guid(0x886d_8eeb, 0x8cf2, 0x4446, [0x8d, 0x02, 0xcd, 0xba, 0x1d, 0xbd, 0xcf, 0x99]);
    const APP_ID: Key = Key(Guid(0x9f4c_2855, 0x9f79, 0x4b39, [0xa8, 0xd0, 0xe1, 0xd4, 0x2d, 0xe1, 0xd5, 0xf3]), 5);
    const VT_LPWSTR: u16 = 31;
    let text: Vec<u16> = id.encode_utf16().chain([0]).collect();
    unsafe {
        let mut store: *mut c_void = std::ptr::null_mut();
        if SHGetPropertyStoreForWindow(hwnd, &STORE, &mut store) < 0 || store.is_null() {
            return;
        }
        let table = &**(store as *mut *const Table);
        let value = Variant { kind: VT_LPWSTR, pad: [0; 3], text: text.as_ptr(), rest: 0 };
        (table.set)(store, &APP_ID, &value);
        (table.commit)(store);
        (table.release)(store);
    }
}

/// Where the pointer is on the screen, and whether the main button is down, whichever side it is on. A test build takes
/// both from a file when `DOTANY_TABS_POINTER` names one ("x y down"): a test's desktop has no pointer of its own.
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
    let mut p = POINT { x: 0, y: 0 };
    unsafe {
        GetCursorPos(&mut p);
        let key = if GetSystemMetrics(SM_SWAPBUTTON) != 0 { VK_RBUTTON } else { VK_LBUTTON };
        (p.x, p.y, GetAsyncKeyState(key as i32) as u16 & 0x8000 != 0)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_curve_starts_ends_and_only_rises() {
        let steps: Vec<f64> = (0..=20).map(|i| ease(i as f64 / 20.0)).collect();
        assert!(steps[0] < 0.001 && steps[20] > 0.999);
        assert!(steps.windows(2).all(|w| w[1] > w[0]));
    }

    #[test]
    fn base64_as_everyone_writes_it() {
        assert_eq!(base64(b""), "");
        assert_eq!(base64(b"M"), "TQ==");
        assert_eq!(base64(b"Ma"), "TWE=");
        assert_eq!(base64(b"Man"), "TWFu");
    }
}
