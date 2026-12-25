//! DotAny's tabs: which files are open in its window, which of them shows, and what a tab's page asks for.
//!
//! Every tab is a tool's own program with its own window (dotany-base's `tabs` is that side). One thread here keeps the
//! list and does everything in turn; the windows are only ever told, and answer in their own time. Tab 0 is DotAny's own
//! page.

use dotany_base::tabs::half::{self, Half, Side};
use dotany_base::tabs::{ENV, HUB_CLASS, Place, heard, host, pointer};
use serde_json::{Value, json};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicIsize, Ordering};
use std::sync::mpsc::{Receiver, RecvTimeoutError, Sender, channel};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};
use windows_sys::Win32::Foundation::{HWND, LPARAM, LRESULT, WPARAM};
use windows_sys::Win32::System::LibraryLoader::GetModuleHandleW;
use windows_sys::Win32::UI::WindowsAndMessaging::*;

enum Event {
    /// A tab says something.
    From(u32, Value),
    /// A tool's program has ended.
    Gone(u32),
    /// Files, and the program they were started for (None: the one that opens their kind).
    Open(Vec<String>, Option<String>),
    New(String, String),
    /// A tool is likely to be wanted next.
    Warm(String),
    /// DotAny was started again with nothing to open: its window comes forward.
    Raise,
    /// DotAny's own page is wanted.
    Home,
    /// The window is closed: every tab, one after another. `true`: DotAny ends too, rather than going to the
    /// notification area.
    Leave(bool),
    /// Tabs turned on, or off: every file in a window of its own.
    Mode(bool),
}

/// How a file, or a new one, is opened: by the caller, who knows the family.
pub struct Family {
    /// The tool for a file: its key and its program. None for a file nobody here opens.
    pub tool_for: fn(path: &str, program: Option<&str>) -> Option<(&'static str, PathBuf)>,
    pub tool: fn(key: &str) -> Option<(&'static str, PathBuf)>,
    pub exts: fn() -> Vec<&'static str>,
    /// The tools used last, the newest first.
    pub likely: Box<dyn Fn() -> Vec<&'static str> + Send>,
    /// Makes DotAny's own window, out of sight: only its converter was started, and a file opens as a tab.
    pub page: Box<dyn Fn() + Send>,
    /// A file whose tool isn't installed: DotAny's page says so.
    pub missing: Box<dyn Fn(&str) + Send>,
    /// The last tab has closed with the window: DotAny's own goes to the notification area. False when it can't.
    pub aside: Box<dyn Fn() -> bool + Send>,
    /// DotAny ends.
    pub end: Box<dyn Fn() + Send>,
}

static EVENTS: OnceLock<Sender<Event>> = OnceLock::new();
static INBOX: OnceLock<isize> = OnceLock::new();
static ON: AtomicBool = AtomicBool::new(true);

/// The window showing, for `listen` to look after.
static FRONT: AtomicIsize = AtomicIsize::new(0);
/// Windows whose programs don't answer: nothing is asked of them until they do again.
static STUCK: Mutex<Vec<isize>> = Mutex::new(Vec::new());

fn stuck(hwnd: isize) -> bool {
    dotany_base::lock(&STUCK).contains(&hwnd)
}

fn tell(hwnd: isize, msg: &Value) -> bool {
    hwnd != 0 && !stuck(hwnd) && dotany_base::tabs::tell(hwnd, msg)
}

/// Asks the window showing for an answer now and then, on a thread of its own: one whose program hangs is sent nothing
/// more until it answers. Its window stays where it is, for Windows to say that it isn't responding and to end it: the
/// WebViews' one browser ties the windows' input together, so another window brought over it would wait for it too.
fn listen() {
    let answers = |hwnd: isize| unsafe {
        let mut out = 0usize;
        IsWindow(hwnd as HWND) == 0
            || SendMessageTimeoutW(hwnd as HWND, WM_NULL, 0, 0, SMTO_NORMAL, 1000, &mut out) != 0
    };
    let mut silent = 0;
    loop {
        std::thread::sleep(Duration::from_millis(1000));
        let known = dotany_base::lock(&STUCK).clone();
        for hwnd in known.into_iter().filter(|h| answers(*h)) {
            dotany_base::lock(&STUCK).retain(|h| *h != hwnd);
        }
        let hwnd = FRONT.load(Ordering::SeqCst);
        if hwnd == 0 || stuck(hwnd) || answers(hwnd) {
            silent = 0;
            continue;
        }
        silent += 1;
        if silent >= 2 && FRONT.load(Ordering::SeqCst) == hwnd {
            silent = 0;
            dotany_base::lock(&STUCK).push(hwnd);
        }
    }
}

fn send(e: Event) {
    if let Some(s) = EVENTS.get() {
        let _ = s.send(e);
    }
}

/// Opens files as tabs, or goes to the tab that has one open. `program`: the tool's, when it isn't the one for their kind.
pub fn open(paths: Vec<String>, program: Option<String>) {
    send(Event::Open(paths, program));
}

/// Starts `tool` on a new file in a tab.
pub fn make(tool: &str, ext: &str) {
    send(Event::New(tool.to_string(), ext.to_string()));
}

/// Has `tool` ready with nothing in it: something it would open is pressed, or a file for it is on its way.
pub fn warm(tool: &str) {
    send(Event::Warm(tool.to_string()));
}

/// Whether files open as tabs; off, each opens in a window of its own and DotAny's window has no row.
pub fn on() -> bool {
    ON.load(Ordering::SeqCst)
}

/// Turned on, the next files are tabs, and windows that were tabs before come back into the row. Turned off, the tabs
/// become windows.
pub fn set_on(on: bool) {
    if ON.swap(on, Ordering::SeqCst) != on {
        send(Event::Mode(on));
    }
}

pub fn raise() {
    send(Event::Raise);
}

/// Shows DotAny's own page, whichever tab is in front.
pub fn home() {
    send(Event::Home);
}

/// Closes the window with all its tabs, asking about what isn't saved; `ends`: DotAny ends after it.
pub fn leave(ends: bool) {
    send(Event::Leave(ends));
}

pub fn start(family: Family, on: bool) {
    ON.store(on, Ordering::SeqCst);
    let (tx, rx) = channel();
    if EVENTS.set(tx).is_err() {
        return;
    }
    let (ready, inbox) = channel();
    std::thread::spawn(move || receive(ready));
    let _ = INBOX.set(inbox.recv().unwrap_or(0));
    host(on, |id, msg| send(Event::From(id, msg)));
    std::thread::spawn(listen);
    std::thread::spawn(move || Tabs::new(family).run(rx));
}

/// The window the tools' messages come to, on a thread of its own: nothing the hub is busy with holds a tool up.
fn receive(ready: Sender<isize>) {
    unsafe extern "system" fn proc(hwnd: HWND, msg: u32, w: WPARAM, l: LPARAM) -> LRESULT {
        if msg == WM_COPYDATA {
            if let Some(mut v) = unsafe { heard(l) } {
                // a file opened from outside: its program ends once this has been said, or shows it itself
                if let Some(path) = v["msg"]["outside"].as_str() {
                    if !on() {
                        return 0;
                    }
                    let program = v["msg"]["program"].as_str().map(str::to_string);
                    send(Event::Open(vec![path.to_string()], program));
                    return 1;
                }
                send(Event::From(v["from"].as_u64().unwrap_or(0) as u32, v["msg"].take()));
                return 1;
            }
        }
        unsafe { DefWindowProcW(hwnd, msg, w, l) }
    }
    unsafe {
        let class: Vec<u16> = HUB_CLASS.encode_utf16().chain([0]).collect();
        let mut info: WNDCLASSW = std::mem::zeroed();
        info.lpfnWndProc = Some(proc);
        info.hInstance = GetModuleHandleW(std::ptr::null());
        info.lpszClassName = class.as_ptr();
        RegisterClassW(&info);
        let none = std::ptr::null_mut();
        let hwnd = CreateWindowExW(
            0,
            class.as_ptr(),
            std::ptr::null(),
            0,
            0,
            0,
            0,
            0,
            HWND_MESSAGE,
            none,
            info.hInstance,
            none,
        );
        let _ = ready.send(hwnd as isize);
        let mut m: MSG = std::mem::zeroed();
        while GetMessageW(&mut m, std::ptr::null_mut(), 0, 0) > 0 {
            DispatchMessageW(&m);
        }
    }
}

#[derive(Default)]
struct Tab {
    hwnd: isize,
    tool: String,
    name: String,
    /// where its file is, as far as it was opened from here
    path: Option<String>,
    edited: bool,
    fresh: bool,
    tight: f64,
    /// its page has its file, and can be shown
    ready: bool,
    apart: bool,
    since: Option<Instant>,
    /// what it was given while it didn't answer, and when it was last tried
    owed: Option<(Value, Instant)>,
    pid: u32,
    spare: Spare,
    /// what its page showed as it was last left, small, for a look at the tab: { src, and what of it to show }
    look: Value,
    /// the tab its file came out of (an archive), and that one's name
    parent: Option<u32>,
    /// its unsaved work was asked about as it closed: that was no slip
    asked: bool,
}

/// Tabs shut a moment ago, their windows kept as they were: one card at the lower right of the window.
struct Shut {
    n: u64,
    name: String,
    tool: String,
    /// each with its place in the row, the first one shut first
    tabs: Vec<(u32, usize)>,
    /// it stood in the right half
    beside: bool,
}

/// A tool started with nothing in it, out of sight, so that a file opens without waiting for a program to start.
#[derive(Default)]
enum Spare {
    #[default]
    No,
    /// On its way; with what it is to do once it is there.
    Starting(Option<Value>),
    Ready,
}

/// How many stand ready: for the tools used last, and those asked for in passing. More where there is memory to spare.
const LIKELY: (usize, usize) = (2, 4);
const POINTED: (usize, usize) = (1, 2);
const AMPLE: u64 = 6 << 30;
fn likely() -> usize {
    if free_memory() < AMPLE { LIKELY.0 } else { LIKELY.1 }
}
fn spares() -> usize {
    if free_memory() < AMPLE { LIKELY.0 + POINTED.0 } else { LIKELY.1 + POINTED.1 }
}
/// The new spares wait until what was asked for is done.
const QUIET: Duration = Duration::from_millis(1500);
/// And until the mouse and the keyboard have been still for this long: a program that starts is felt.
const STILL: Duration = Duration::from_millis(800);
/// With less memory free than this, none: those that stand ready go as well, one at a look.
const ROOM: u64 = 3 << 30;
/// And none is started below this: one that went doesn't come back at once.
const MAKE: u64 = 4 << 30;
/// Not kept ready: starting them does something by itself (Academic gets its typesetting kit, Recorder looks for
/// microphones).
const NEVER: [&str; 2] = ["academic", "recorder"];
/// The page that is to go gives way in this time, before the new one is seen (`--t-1`, family.css).
const COVER: Duration = Duration::from_millis(140);

/// How long a card stays (tabs.js draws it), and how many.
const LIFE: Duration = Duration::from_millis(6000);
const CARDS: usize = 3;
/// Tools that go at once when they are shut: Recorder holds the microphone.
const GONE: [&str; 1] = ["recorder"];
/// From one file to another, and between a file and DotAny's own page (`--t-1` and `--t-2`, family.css).
const FADE: u64 = 140;
const FADE_FAR: u64 = 240;
/// The cut goes to the middle in this time (`--t-2`).
const GLIDE: Duration = Duration::from_millis(240);
/// Pushed this near to a side, that side's page goes.
const PUSHED: f64 = 150.0;

struct Drag {
    id: u32,
    from: (i32, i32),
    /// where on the tab it is held, in the page's pixels
    at: Option<f64>,
    moved: bool,
    /// a window of its own, held by its top: where on it
    window: Option<(i32, i32)>,
    /// the cut between two halves is what is held
    seam: bool,
    /// Windows moves it, not the hub
    led: bool,
    /// over this side of the group's window (true: the right one), where it could stand
    side: Option<bool>,
}

impl Drag {
    fn new() -> Drag {
        Drag { id: 0, from: held_from(), at: None, moved: false, window: None, seam: false, led: false, side: None }
    }
}

/// A tab's window on its way somewhere else, while the one it came from still shows.
enum Way {
    Own(Place),
    Right,
}

/// The window's top line, in the page's pixels, and the room of the window's buttons at its right.
const STRIP: f64 = 52.0;
const BUTTONS: f64 = 124.0;
/// A tool that isn't ready by then shows as it is.
const PATIENCE: Duration = Duration::from_millis(1500);
/// A tool that didn't answer when it was given a file is tried again after this.
const AGAIN: Duration = Duration::from_millis(250);
/// The left half's page has the whole window by then.
const PARTING: Duration = Duration::from_millis(400);
/// A window that doesn't answer in this time is left alone.
const SILENCE: Duration = Duration::from_millis(2500);

struct Tabs {
    family: Family,
    tabs: HashMap<u32, Tab>,
    order: Vec<u32>,
    seen: Vec<u32>,
    active: u32,
    /// the tab whose window shows
    front: u32,
    /// the one asked to show: its number, and since when
    showing: Option<(u32, u64, Instant)>,
    n: u64,
    last: u32,
    scroll: Value,
    place: Option<Place>,
    drag: Option<Drag>,
    /// tabs to close with their unsaved work asked about, one after another; then all the others, and DotAny
    asking: Vec<u32>,
    after: Vec<u32>,
    quit: bool,
    /// tabs whose windows go once another one shows
    leaving: Vec<u32>,
    /// a tab on its way to a window of its own, while the window it came from still shows
    lifting: Option<(u32, Way)>,
    looked: Instant,
    /// the page showing gives way to a file that is opening, since when
    covered: Option<(u32, Instant)>,
    /// the list before the tab showing changed, and when that was (Unix time, ms): a page that shows goes on with the
    /// row's motion where the one before it was
    before: Value,
    changed: u64,
    /// how long the window coming up now takes: the one before it stays that long
    fade: u64,
    /// when to have the spares there again
    refill: Option<Instant>,
    /// the file in the right half, and whether its window is there yet
    mate: Option<u32>,
    there: bool,
    k: f64,
    /// the half in use
    right: bool,
    /// a right half that goes once the left one's page has the whole window: whether its tab stays
    parting: Option<(u32, bool, Instant)>,
    /// the cut on its way to the middle
    glide: Option<(f64, Instant)>,
    shut: Vec<Shut>,
    /// what is left of the cards' time, and since when it runs (not while the pointer is on them)
    life: Duration,
    ticks: Option<Instant>,
    /// the window is closing for good, and DotAny with it
    ends: bool,
    /// tabs being shut together have one card
    together: bool,
    /// a file carried over this tab has brought it up: let go on its page, it goes into the file there
    via: u32,
    /// files open without being gone to
    quiet: bool,
}

impl Tabs {
    fn new(family: Family) -> Tabs {
        let mut tabs = HashMap::new();
        tabs.insert(0, Tab { ready: true, ..Tab::default() });
        Tabs {
            family,
            tabs,
            order: Vec::new(),
            seen: Vec::new(),
            active: 0,
            front: 0,
            showing: None,
            n: 0,
            last: 0,
            scroll: Value::Null,
            place: None,
            drag: None,
            asking: Vec::new(),
            after: Vec::new(),
            quit: false,
            leaving: Vec::new(),
            lifting: None,
            looked: Instant::now(),
            covered: None,
            before: Value::Null,
            changed: 0,
            fade: 0,
            refill: Some(Instant::now() + QUIET),
            mate: None,
            there: false,
            k: 0.5,
            right: false,
            parting: None,
            glide: None,
            shut: Vec::new(),
            life: LIFE,
            ticks: None,
            ends: false,
            together: false,
            via: 0,
            quiet: false,
        }
    }

    fn run(mut self, rx: Receiver<Event>) {
        loop {
            // while a tab is held the pointer is followed; otherwise a look now and then is enough
            let busy = self.drag.is_some() || self.glide.is_some();
            let wait = Duration::from_millis(if busy { 6 } else { 200 });
            match rx.recv_timeout(wait) {
                Ok(e) => self.event(e),
                Err(RecvTimeoutError::Timeout) => {}
                Err(RecvTimeoutError::Disconnected) => return,
            }
            if self.drag.is_some() {
                self.follow();
            }
            self.glide();
            if self.looked.elapsed() > Duration::from_millis(200) {
                self.looked = Instant::now();
                self.look();
            }
        }
    }

    fn hwnd(&self, id: u32) -> isize {
        self.tabs.get(&id).map_or(0, |t| t.hwnd)
    }

    fn event(&mut self, e: Event) {
        match e {
            Event::Open(paths, program) => {
                self.settle();
                if self.hwnd(0) == 0 {
                    (self.family.page)();
                }
                self.open(paths, program.as_deref(), None);
            }
            Event::New(tool, ext) => self.make(&tool, &ext),
            Event::Warm(tool) => self.warm(&tool, true),
            Event::Gone(id) => self.gone(id),
            Event::Raise if self.away() => self.show(self.active),
            Event::Raise => {
                tell(self.hwnd(self.front), &json!({ "do": "raise" }));
            }
            Event::Home => {
                self.settle();
                self.activate(0);
            }
            Event::Leave(ends) => self.leave(ends),
            Event::Mode(true) => self.gather(),
            Event::Mode(false) => self.scatter(),
            Event::From(id, msg) => self.heard(id, msg),
        }
    }

    fn heard(&mut self, id: u32, msg: Value) {
        let has = |k: &str| msg.get(k).is_some();
        let which = |k: &str| msg[k].as_u64().map(|x| x as u32);
        if let Some(h) = msg["hwnd"].as_i64() {
            if let Some(t) = self.tabs.get_mut(&id) {
                t.hwnd = h as isize;
                t.since = Some(Instant::now());
            }
        } else if has("page") {
            self.state_to(id);
            // a tool that had to be started: its file is there in a moment
            if self.active == id && self.front != id {
                self.cover(id);
            }
        } else if has("ready") {
            let spare = self.tabs.get_mut(&id).map(|t| std::mem::take(&mut t.spare));
            match spare {
                // (Ready already: its window was made anew after its WebView went)
                Some(Spare::Starting(None) | Spare::Ready) => {
                    self.tabs.get_mut(&id).unwrap().spare = Spare::Ready;
                    return;
                }
                Some(Spare::Starting(Some(what))) => {
                    self.give(id, what);
                    return;
                }
                _ => {}
            }
            // ready a second time: its window was made anew after its WebView went, and comes back where it was
            let anew = self.tabs.get_mut(&id).is_some_and(|t| std::mem::replace(&mut t.ready, true));
            // tabs were turned off while its file was on its way
            if self.tabs.get(&id).is_some_and(|t| t.apart) {
                let at = self.beside();
                self.show_apart(id, at, 0);
            } else if self.mate == Some(id) {
                self.show_right();
            } else if self.active == id && (self.front != id || anew) {
                self.show(id);
            }
        } else if let Some(n) = msg["front"].as_u64() {
            self.fronted(id, n);
        } else if let Some(f) = msg.get("file") {
            if let Some(t) = self.tabs.get_mut(&id) {
                t.edited = f["edited"].as_bool().unwrap_or(false);
                t.fresh = f["fresh"].as_bool().unwrap_or(false);
                t.tight = f["tight"].as_f64().unwrap_or(0.0);
                // a page with nothing in it yet has no name of its own: the file on its way keeps the tab's
                if let Some(n) = f["name"].as_str().filter(|n| !n.is_empty() && (t.ready || t.path.is_none())) {
                    t.name = n.to_string();
                }
            }
            self.tell_state();
        } else if has("activate") {
            self.settle();
            self.scroll = msg["scroll"].clone();
            self.activate(which("activate").unwrap_or(0));
        } else if let Some(t) = which("grab") {
            self.settle();
            self.scroll = msg["scroll"].clone();
            let at = msg["at"].as_f64();
            self.drag = Some(Drag { id: t, at, ..Drag::new() });
            if self.mate != Some(t) && (self.active != t || self.front != t) {
                self.activate(t);
            }
        } else if let Some(o) = msg["order"].as_array() {
            let mut order: Vec<u32> = o.iter().filter_map(|x| x.as_u64().map(|x| x as u32)).collect();
            order.retain(|x| self.order.contains(x));
            if order.len() == self.order.len() {
                self.order = order;
                self.tell_state();
            }
        } else if let Some(p) = msg["open"].as_array() {
            self.settle();
            let paths: Vec<String> = p.iter().filter_map(|x| x.as_str().map(str::to_string)).collect();
            // what comes out of an archive (a copy in the temporary folder) stands beside it
            let out = std::env::temp_dir();
            let from = self.tabs.get(&id).is_some_and(|t| t.tool == "archive")
                && paths.iter().all(|p| Path::new(p).starts_with(&out));
            if msg["beside"].as_bool().unwrap_or(false) {
                self.open_beside(paths);
            } else {
                self.open(paths, msg["program"].as_str(), from.then_some(id));
            }
        } else if let Some(tool) = msg["make"].as_str() {
            self.settle();
            self.make(tool, msg["ext"].as_str().unwrap_or_default());
        } else if let Some(tool) = msg["warm"].as_str() {
            self.warm(tool, true);
        } else if has("pick") {
            let exts = (self.family.exts)();
            tell(self.hwnd(id), &json!({ "do": "pick", "exts": exts, "label": "DotAny" }));
        } else if let Some(t) = which("close") {
            self.settle();
            self.close(t);
        } else if let Some(t) = which("others") {
            self.settle();
            let others: Vec<u32> = self.all().into_iter().filter(|x| *x != t).collect();
            self.together = true;
            self.close_many(others);
        } else if let Some(t) = which("apart") {
            self.settle();
            self.apart(t);
        } else if let Some(t) = which("join") {
            self.settle();
            self.join(t);
        } else if has("quit") {
            self.leave(msg["end"].as_bool().unwrap_or(false));
        } else if has("closing") {
            self.closing(id);
        } else if has("moved") {
            if id == self.front {
                self.follow_place();
            }
        } else if has("moving") {
            self.brought(id);
        } else if has("dropped") {
            self.stand_beside(id);
        } else {
            self.heard_halves(id, &msg);
        }
    }

    /// What has to do with two side by side, with a tab shut by mistake, and with a file that is carried.
    fn heard_halves(&mut self, id: u32, msg: &Value) {
        let has = |k: &str| msg.get(k).is_some();
        let which = |k: &str| msg[k].as_u64().map(|x| x as u32);
        if has("used") {
            let right = self.mate == Some(id);
            if self.mate.is_some() && self.right != right && (right || id == self.front) {
                self.right = right;
                self.tell_state();
            }
        } else if let Some(t) = which("pair") {
            self.settle();
            self.pair(t);
        } else if has("unpair") {
            self.settle();
            self.unpair(true);
        } else if has("wide") {
            self.parted();
        } else if has("seam") {
            if self.mate.is_some() {
                self.glide = None;
                self.drag = Some(Drag { seam: true, moved: true, ..Drag::new() });
                self.page(json!({ "do": "held", "on": true }));
            }
        } else if has("middle") {
            self.glide = self.mate.map(|_| (self.k, Instant::now()));
        } else if has("refit") {
            self.halves(true);
        } else if let Some(what) = msg["control"].as_str() {
            tell(self.hwnd(self.front), &json!({ "do": "control", "action": what }));
        } else if let Some(peer) = msg.get("peer") {
            let other = if self.mate == Some(id) { self.active } else { self.mate.unwrap_or(0) };
            if other != 0 && (self.mate == Some(id) || id == self.active) {
                tell(self.hwnd(other), &json!({ "do": "peer", "peer": peer }));
            }
        } else if has("look") {
            if let Some(t) = self.tabs.get_mut(&id) {
                t.look = msg["look"].clone();
            }
        } else if let Some(t) = which("peek") {
            if let Some(tab) = self.tabs.get(&t) {
                tell(self.hwnd(id), &json!({ "do": "peek", "id": t, "look": tab.look }));
            }
        } else if let Some(t) = which("put") {
            self.settle();
            self.activate(t);
            tell(self.hwnd(t), &json!({ "do": "put", "paths": msg["paths"] }));
        } else if let Some(t) = which("spring") {
            self.settle();
            self.via = t;
            self.activate(t);
        } else if has("landed") {
            if std::mem::take(&mut self.via) != 0 {
                self.tell_state();
            }
        } else if has("reopen") {
            self.settle();
            self.reopen(msg["reopen"].as_u64());
        } else if let Some(held) = msg["bin"].as_bool() {
            // the pointer is on the card: it stays
            if let Some(t) = self.ticks.take() {
                self.life = self.life.saturating_sub(t.elapsed());
            }
            self.ticks = (!held).then(Instant::now);
        } else if has("bin") {
            self.empty_bin();
        }
    }

    // ---------- the list ----------

    fn state(&self, id: u32) -> Value {
        let apart = if id == 0 { !on() } else { self.tabs.get(&id).is_some_and(|t| t.apart) };
        let list: Vec<Value> = self
            .order
            .iter()
            .filter_map(|i| self.tabs.get(i).map(|t| (i, t)))
            .map(|(i, t)| self.entry(*i, t))
            .collect();
        let mate = self.mate.filter(|_| self.there);
        let half = match mate {
            Some(m) if m == id => "r",
            Some(_) if !apart => "l",
            _ => "",
        };
        let tool = |i: u32| self.tabs.get(&i).map(|t| t.tool.as_str()).filter(|t| !t.is_empty());
        let same = mate.is_some_and(|m| tool(m).is_some() && tool(m) == tool(self.active));
        let of = |i: u32| self.tabs.get(&i).map(|t| self.entry(i, t));
        let cards: Vec<Value> = self
            .shut
            .iter()
            .map(|s| json!({ "n": s.n, "name": s.name, "tool": s.tool, "count": s.tabs.len() }))
            .collect();
        // the right half's row is its own tab
        let own = half == "r";
        json!({
            "tabs": if own { of(id).into_iter().collect() } else { list },
            "active": if own { id } else { self.active },
            "seen": self.seen, "apart": apart,
            // with tabs off there is no row to go back to
            "alone": !on(),
            "half": half, "right": self.right, "same": same, "shut": cards, "via": self.via,
        })
    }

    fn entry(&self, i: u32, t: &Tab) -> Value {
        let from = t.parent.and_then(|p| self.tabs.get(&p)).map(|p| p.name.as_str());
        json!({ "id": i, "tool": t.tool, "name": t.name, "edited": t.edited, "fresh": t.fresh, "tight": t.tight, "path": t.path, "from": from })
    }

    /// Every file of the window, the right half's last.
    fn all(&self) -> Vec<u32> {
        self.order.iter().copied().chain(self.mate).collect()
    }

    /// To the page showing, and the right half's.
    fn page(&self, msg: Value) {
        tell(self.hwnd(self.front), &msg);
        if let Some(m) = self.mate {
            tell(self.hwnd(m), &msg);
        }
    }

    fn state_to(&self, id: u32) {
        tell(self.hwnd(id), &json!({ "do": "state", "state": self.state(id) }));
    }

    /// Every page of the group has the list; the one showing first.
    fn tell_state(&self) {
        self.state_to(self.front);
        for id in self.mate.into_iter().chain([0]).chain(self.order.iter().copied()).filter(|i| *i != self.front) {
            if self.hwnd(id) != 0 {
                self.state_to(id);
            }
        }
    }

    /// Nothing of the group shows: DotAny is in the notification area, or was started without its window.
    fn away(&self) -> bool {
        self.front == 0 && unsafe { IsWindowVisible(self.hwnd(0) as HWND) } == 0
    }

    fn where_now(&mut self) -> Option<Place> {
        // where the group last stood, not where DotAny's own page was left in it
        if self.away() && self.place.is_some() {
            return self.place;
        }
        if let Some(p) = Place::of(self.hwnd(self.front)) {
            self.place = Some(p);
        }
        self.place
    }

    /// The window has a new size: the hidden ones take it too, so that going to one finds it laid out.
    fn follow_place(&mut self) {
        let Some(p) = self.where_now() else { return };
        let all = std::iter::once(0).chain(self.order.iter().copied()).chain(self.spares());
        for id in all.filter(|i| *i != self.front).collect::<Vec<_>>() {
            tell(self.hwnd(id), &json!({ "do": "place", "place": p.json() }));
        }
    }

    // ---------- showing ----------

    /// Something else was asked for: what was being closed one after another stops here.
    fn settle(&mut self) {
        self.asking.clear();
        self.after.clear();
        self.quit = false;
        self.ends = false;
        self.together = false;
    }

    fn activate(&mut self, id: u32) {
        if let Some(t) = self.tabs.get(&id).filter(|t| t.apart) {
            tell(t.hwnd, &json!({ "do": "raise" }));
            return;
        }
        if self.mate == Some(id) {
            tell(self.hwnd(id), &json!({ "do": "raise" }));
            return;
        }
        if id != 0 && !self.order.contains(&id) {
            return;
        }
        if self.via != id {
            self.via = 0;
        }
        if self.active != id {
            self.before = self.state(self.front);
            self.changed = now_ms();
        }
        self.active = id;
        self.seen.retain(|x| *x != id);
        self.seen.push(id);
        self.tell_state();
        if self.covered.is_some_and(|(t, _)| t != id) {
            self.uncover(false);
        }
        if self.front == id && !self.away() {
            // back to the one still showing while another was on its way
            self.showing = None;
            tell(self.hwnd(id), &json!({ "do": "raise" }));
        } else if self.tabs.get(&id).is_some_and(|t| t.ready) {
            self.show(id);
        }
    }

    fn show(&mut self, id: u32) {
        let place = self.where_now();
        self.show_at(id, place, 0);
    }

    fn show_at(&mut self, id: u32, place: Option<Place>, under: isize) {
        if self.away() {
            self.refill = Some(Instant::now() + QUIET);
        }
        self.n += 1;
        self.showing = Some((id, self.n, Instant::now()));
        let place = place.map(Place::json);
        // over a page that has given way it comes in the same way
        let covered = self.covered.filter(|(t, _)| *t == id).map(|(_, since)| COVER.saturating_sub(since.elapsed()));
        // between a file and DotAny's own page there is nothing in common to keep the eye on: the one there now makes
        // way first
        let far = (id == 0) != (self.front == 0) && !self.away();
        let fade = match () {
            _ if covered.is_some() || under != 0 || still() => 0,
            _ if far => FADE_FAR,
            _ => FADE,
        };
        self.fade = fade;
        let msg = json!({
            "do": "show", "show": self.n, "place": place, "under": under as i64, "scroll": self.scroll,
            "state": self.state(id), "before": self.before, "changed": self.changed,
            "covered": covered.is_some(), "hold": covered.unwrap_or_default().as_millis() as u64,
            "fade": fade, "half": self.left_half().json(),
        });
        tell(self.hwnd(id), &msg);
        if fade == FADE_FAR {
            tell(self.hwnd(self.front), &json!({ "do": "cover", "on": true }));
        }
    }

    /// The page showing gives way to the file that opens as tab `id`.
    fn cover(&mut self, id: u32) {
        if self.covered.is_some_and(|(t, _)| t == id) || self.away() {
            return;
        }
        self.covered = Some((id, Instant::now()));
        tell(self.hwnd(self.front), &json!({ "do": "cover", "on": true }));
    }

    /// `now`: another window lies over it already.
    fn uncover(&mut self, now: bool) {
        if self.covered.take().is_some() {
            tell(self.hwnd(self.front), &json!({ "do": "cover", "on": false, "now": now }));
        }
    }

    /// A tab's window shows now, over the one before it: that one hides.
    fn fronted(&mut self, id: u32, n: u64) {
        if self.tabs.get(&id).is_none_or(|t| t.apart) {
            return;
        }
        if self.mate == Some(id) {
            self.beside_now();
            return;
        }
        if id != self.active {
            // overtaken: another tab was asked for meanwhile
            if id != self.front {
                hide(self.hwnd(id), 0);
            }
            if self.front == self.active {
                tell(self.hwnd(self.active), &json!({ "do": "raise" }));
            }
            return;
        }
        if self.showing.is_some_and(|(_, m, _)| m == n) {
            self.showing = None;
        }
        self.uncover(true);
        let away = self.away();
        let before = std::mem::replace(&mut self.front, id);
        // DotAny's own page is this program: there is nothing to ask
        FRONT.store(if id == 0 { 0 } else { self.hwnd(id) }, Ordering::SeqCst);
        let after = if self.fade > 0 { self.fade + 40 } else { 0 };
        let goes = self.lifting.as_ref().is_some_and(|(up, _)| *up == before);
        if before != id
            && !goes
            && self.tabs.get(&before).is_some_and(|t| !t.apart)
            && !self.leaving.contains(&before)
            && self.mate != Some(before)
            && !away
        {
            if after > 0 {
                put_below(self.hwnd(before), self.hwnd(id));
            }
            hide(self.hwnd(before), after);
        }
        for t in std::mem::take(&mut self.leaving) {
            if after > 0 {
                put_below(self.hwnd(t), self.hwnd(id));
            }
            self.let_go(t, after);
        }
        if self.there {
            // the right half keeps to the window that is there now
            self.halves(true);
        }
        match self.lifting.take() {
            Some((up, Way::Own(at))) => self.show_apart(up, at, 0),
            Some((_, Way::Right)) => self.show_right(),
            None => {}
        }
    }

    // ---------- two side by side ----------

    fn left_half(&self) -> Half {
        match self.mate.filter(|_| self.there) {
            Some(m) => Half { side: Side::Left, other: self.hwnd(m), k: self.k },
            None => Half::default(),
        }
    }

    /// Tells the windows where the cut is; `all`: the hidden ones too, which only follow once it stands still.
    fn halves(&self, all: bool) {
        let left = json!({ "do": "half", "half": self.left_half().json() });
        tell(self.hwnd(self.front), &left);
        if let Some(m) = self.mate.filter(|_| self.there) {
            let half = Half { side: Side::Right, other: self.hwnd(self.front), k: self.k };
            tell(self.hwnd(m), &json!({ "do": "half", "half": half.json() }));
        }
        if all {
            for id in std::iter::once(0).chain(self.order.iter().copied()).filter(|i| *i != self.front) {
                tell(self.hwnd(id), &left);
            }
        }
    }

    fn wide_enough(&self) -> bool {
        let hwnd = self.hwnd(self.front);
        Place::of(hwnd).is_some_and(|p| (p.rect[2] - p.rect[0]) as f64 >= half::WIDE * self.scale(hwnd))
    }

    /// Tab `id` goes to the right half, beside what shows (or, when that is the tab itself, beside the one before it).
    fn pair(&mut self, id: u32) {
        if !on() || id == 0 || self.mate == Some(id) || !self.tabs.contains_key(&id) {
            return;
        }
        if !self.wide_enough() {
            self.activate(id);
            return;
        }
        // one there already gives up its place
        if let Some(old) = self.mate.take() {
            self.there = false;
            self.put_back(old);
            hide(self.hwnd(old), 0);
        }
        if let Some((old, stays, _)) = self.parting.take() {
            self.part(old, stays);
        }
        let at = self.order.iter().position(|x| *x == id);
        if let Some(i) = at {
            self.order.remove(i);
        }
        self.seen.retain(|x| *x != id);
        self.tabs.get_mut(&id).unwrap().apart = false;
        self.mate = Some(id);
        (self.there, self.right, self.k) = (false, true, 0.5);
        if self.active == id {
            self.active = self.next(at.unwrap_or(0));
        }
        if self.front == id {
            let place = self.where_now();
            self.lifting = Some((id, Way::Right));
            self.show_at(self.active, place, self.hwnd(id));
        } else if self.tabs[&id].ready {
            self.show_right();
        }
        self.tell_state();
    }

    /// The right half's window comes up over the whole one, which is cut once it is there: nothing is ever empty.
    fn show_right(&mut self) {
        let Some(id) = self.mate else { return };
        let left = self.hwnd(self.front);
        let Some(r) = half::right_of(left, self.k) else { return };
        self.n += 1;
        let half = Half { side: Side::Right, other: left, k: self.k };
        self.there = true;
        let state = self.state(id);
        self.there = false;
        let msg = json!({
            "do": "show", "show": self.n, "place": half::place(r).json(), "under": 0, "state": state,
            "fade": if still() { 0 } else { FADE_FAR }, "half": half.json(),
        });
        tell(self.hwnd(id), &msg);
    }

    fn beside_now(&mut self) {
        if !std::mem::replace(&mut self.there, true) {
            self.halves(true);
            self.tell_state();
        }
    }

    fn put_back(&mut self, id: u32) {
        let at = self.order.iter().position(|x| *x == self.active).map_or(self.order.len(), |i| i + 1);
        self.order.insert(at, id);
        let last = self.seen.len().saturating_sub(1);
        self.seen.insert(last, id);
    }

    /// One page has the whole window again. The right one's tab goes back into the row; `up`: it shows, if it was the
    /// one in use.
    fn unpair(&mut self, up: bool) {
        let Some(id) = self.mate.take() else { return };
        let (there, right) = (std::mem::take(&mut self.there), std::mem::take(&mut self.right));
        self.glide = None;
        self.put_back(id);
        self.halves(true);
        if up && right && there {
            self.activate(id);
        } else if there {
            self.parting = Some((id, true, Instant::now()));
            self.tell_state();
        } else {
            self.tell_state();
        }
    }

    /// The left one's page fills the window: what lay over the rest of it can go.
    fn parted(&mut self) {
        if let Some((id, stays, _)) = self.parting.take() {
            self.part(id, stays);
        }
    }

    fn part(&mut self, id: u32, stays: bool) {
        if !stays {
            self.let_go(id, 0);
        } else if self.front != id && self.active != id && self.mate != Some(id) {
            hide(self.hwnd(id), 0);
        }
    }

    fn glide(&mut self) {
        let Some((from, since)) = self.glide else { return };
        let p = if still() { 1.0 } else { (since.elapsed().as_secs_f64() / GLIDE.as_secs_f64()).min(1.0) };
        self.k = from + (0.5 - from) * (1.0 - (1.0 - p).powi(3));
        if p >= 1.0 {
            self.glide = None;
        }
        self.halves(p >= 1.0);
    }

    /// The pointer holds the cut.
    fn follow_seam(&mut self, x: i32, down: bool) {
        let hwnd = self.hwnd(self.front);
        let Some([l, _, r, _]) = Place::of(hwnd).map(|p| p.rect) else { return };
        let (w, s) = ((r - l) as f64, self.scale(hwnd));
        let near = if ((x - l) as f64) < PUSHED * s {
            Some(false)
        } else if ((r - x) as f64) < PUSHED * s {
            Some(true)
        } else {
            None
        };
        if down {
            let least = half::LEAST * s;
            let k = ((x - l) as f64).clamp(least, (w - least).max(least)) / w;
            if (k - self.k).abs() * w >= 1.0 {
                self.k = k;
                self.halves(false);
            }
            let d = self.drag.as_mut().unwrap();
            if d.side != near {
                d.side = near;
                let gone = near.map(|r| if r { "r" } else { "l" });
                self.page(json!({ "do": "held", "on": true, "gone": gone }));
            }
            return;
        }
        self.drag = None;
        self.page(json!({ "do": "held", "on": false }));
        match near {
            // pushed all the way to a side, that side's page goes
            Some(right) => {
                self.right = !right;
                self.unpair(true);
            }
            None => self.halves(true),
        }
    }

    /// The side of the group's window the pointer is over, where a window it holds could stand.
    fn side_under(&self) -> Option<bool> {
        let hwnd = self.hwnd(self.front);
        if hwnd == 0 || unsafe { IsIconic(hwnd as HWND) } != 0 || !self.wide_enough() {
            return None;
        }
        let [l, t, r, b] = Place::of(hwnd)?.rect;
        let (x, y, _) = pointer();
        let top = t + (STRIP * self.scale(hwnd)) as i32;
        if x <= l || x >= r || y <= top || y >= b {
            return None;
        }
        let at = (x - l) as f64 / (r - l) as f64;
        // where DotAny's own page shows there is only its right side to stand at
        if at > 0.74 { Some(true) } else { (at < 0.22 && self.active != 0).then_some(false) }
    }

    /// Shows the place a held window would take, and lets it be seen through meanwhile.
    fn ghost(&self, id: u32, side: Option<bool>) {
        let side = side.map(|r| if r { "r" } else { "l" });
        self.page(json!({ "do": "ghost", "side": side }));
        tell(self.hwnd(id), &json!({ "do": "faint", "on": side.is_some() }));
    }

    /// A held window was let go over a side: it stands there, beside what shows.
    fn stand(&mut self, id: u32, right: bool) {
        self.ghost(id, None);
        if right || self.active == 0 {
            self.pair(id);
            return;
        }
        // it takes the left; what was there goes to the right
        let was = self.active;
        if let Some(t) = self.tabs.get_mut(&id) {
            t.apart = false;
        }
        let i = self.order.iter().position(|x| *x == was).unwrap_or(0);
        self.order.insert(i, id);
        self.activate(id);
        self.pair(was);
    }

    /// A window of its own, moved by its top bar, was let go.
    fn stand_beside(&mut self, id: u32) {
        if let Some(d) = self.drag.take_if(|d| d.id == id && d.window.is_none() && !d.seam) {
            if let Some(right) = d.side {
                self.stand(id, right);
            }
        }
    }

    // ---------- shut by mistake ----------

    /// A tab's window goes: for good, or out of sight for as long as its card is there.
    fn let_go(&self, id: u32, after: u64) {
        if self.on_card(id) {
            tell(self.hwnd(id), &json!({ "do": "hide", "after": after, "keep": true }));
        } else {
            tell(self.hwnd(id), &json!({ "do": "go" }));
        }
    }

    fn bin(&mut self, id: u32, at: usize, beside: bool) {
        let t = &self.tabs[&id];
        if t.asked || !t.ready || stuck(t.hwnd) || self.quit || !on() || GONE.contains(&t.tool.as_str()) {
            return;
        }
        let (name, tool) = (t.name.clone(), t.tool.clone());
        if let Some(s) = self.shut.last_mut().filter(|_| self.together) {
            s.tabs.push((id, at));
        } else {
            self.n += 1;
            self.shut.push(Shut { n: self.n, name, tool, tabs: vec![(id, at)], beside });
        }
        (self.life, self.ticks) = (LIFE, Some(Instant::now()));
        while self.shut.len() > CARDS {
            let s = self.shut.remove(0);
            self.forget(s);
        }
    }

    fn forget(&self, s: Shut) {
        s.tabs.iter().for_each(|(id, _)| {
            tell(self.hwnd(*id), &json!({ "do": "end" }));
        });
    }

    fn on_card(&self, id: u32) -> bool {
        self.shut.iter().any(|s| s.tabs.iter().any(|(t, _)| *t == id))
    }

    /// The tab is shut for good, and the card goes with the last of its tabs.
    fn off_card(&mut self, id: u32) {
        self.shut.iter_mut().for_each(|s| s.tabs.retain(|(t, _)| *t != id));
        self.shut.retain(|s| !s.tabs.is_empty());
        if self.shut.is_empty() {
            self.ticks = None;
        }
        // its window has a moment yet, and the file is another tab's from now on
        if let Some(t) = self.tabs.get_mut(&id) {
            t.path = None;
        }
        tell(self.hwnd(id), &json!({ "do": "end" }));
        self.tell_state();
    }

    fn empty_bin(&mut self) {
        self.ticks = None;
        for s in std::mem::take(&mut self.shut) {
            self.forget(s);
        }
        self.tell_state();
    }

    /// Card `n`, or the last one: its tabs are back where they were.
    fn reopen(&mut self, n: Option<u64>) {
        let at = match n {
            Some(n) => self.shut.iter().position(|s| s.n == n),
            None => self.shut.len().checked_sub(1),
        };
        let Some(at) = at else { return };
        let s = self.shut.remove(at);
        (self.life, self.ticks) = (LIFE, (!self.shut.is_empty()).then(Instant::now));
        for (id, i) in s.tabs.iter().rev() {
            self.order.insert((*i).min(self.order.len()), *id);
        }
        let Some((first, _)) = s.tabs.first().copied() else { return };
        if s.beside && self.mate.is_none() && self.active != 0 {
            self.pair(first);
        } else {
            self.activate(first);
        }
    }

    // ---------- opening ----------

    /// The first beside what shows, in the right half; the others wait in the row.
    fn open_beside(&mut self, paths: Vec<String>) {
        let left = self.active;
        self.quiet = true;
        self.open(paths.clone(), None, None);
        self.quiet = false;
        let first = paths.first().and_then(|p| self.with_file(p));
        match first {
            Some(id) if id != left => self.pair(id),
            _ => self.tell_state(),
        }
    }

    fn with_file(&self, path: &str) -> Option<u32> {
        self.tabs.iter().find(|(_, t)| t.path.as_deref().is_some_and(|p| same(p, path))).map(|(i, _)| *i)
    }

    /// Where a new tab goes: at the end, or after the one it came out of and what came out of that before.
    fn seat(&mut self, id: u32, from: Option<u32>) {
        let at = from.and_then(|f| self.order.iter().position(|x| *x == f)).map(|i| {
            let more = self.order[i + 1..].iter().take_while(|x| self.tabs[*x].parent == from).count();
            i + 1 + more
        });
        self.tabs.get_mut(&id).unwrap().parent = from;
        self.order.insert(at.unwrap_or(self.order.len()), id);
        if self.quiet {
            // it is not gone to: it only has to be there
            let last = self.seen.len().saturating_sub(1);
            self.seen.insert(last, id);
        } else {
            self.activate(id);
        }
    }

    /// `from`: the tab the files came out of.
    fn open(&mut self, paths: Vec<String>, program: Option<&str>, from: Option<u32>) {
        for path in paths {
            // shut a moment ago: only its card brings it back as it was left. Opened anew, it starts anew
            if let Some(id) = self.with_file(&path).filter(|id| self.on_card(*id)) {
                self.off_card(id);
            }
            if let Some(id) = self.with_file(&path) {
                if !self.quiet {
                    self.activate(id);
                }
                continue;
            }
            let Some((key, exe)) = (self.family.tool_for)(&path, program) else {
                self.activate(0);
                (self.family.missing)(&path);
                continue;
            };
            let name = Path::new(&path).file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
            let what = json!({ "do": "take", "path": path });
            if !self.use_spare(key, what, name.clone(), Some(path.clone()), from) {
                self.launch(key, &exe, &path, name, Some(path.clone()), from);
            }
        }
    }

    fn make(&mut self, tool: &str, ext: &str) {
        let Some((key, exe)) = (self.family.tool)(tool) else { return };
        let ext = ext.trim_start_matches('.');
        if self.use_spare(key, json!({ "do": "take", "new": ext }), String::new(), None, None) {
            return;
        }
        let arg = if ext.is_empty() { "--new".to_string() } else { format!("--new={ext}") };
        self.launch(key, &exe, &arg, String::new(), None, None);
    }

    fn launch(&mut self, key: &str, exe: &Path, arg: &str, name: String, path: Option<String>, from: Option<u32>) {
        if !on() {
            let _ = std::process::Command::new(exe).arg(arg).spawn();
            return;
        }
        if let Some(id) = self.start(key, exe, Some(arg), Spare::No) {
            let t = self.tabs.get_mut(&id).unwrap();
            (t.name, t.path) = (name, path);
            self.seat(id, from);
        }
    }

    fn start(&mut self, key: &str, exe: &Path, arg: Option<&str>, spare: Spare) -> Option<u32> {
        self.last += 1;
        let id = self.last;
        let inbox = INBOX.get().copied().unwrap_or(0);
        let kept = !matches!(spare, Spare::No) as u8;
        let [l, t, r, b] = self.where_now().map(|p| p.rect).unwrap_or_default();
        let tab = format!("{}:{}:{id}:{kept}:{l}:{t}:{r}:{b}", inbox as i64, std::process::id());
        let pid = if kept == 1 {
            start_quietly(exe, &tab, move || send(Event::Gone(id)))?
        } else {
            // a virus scanner may hold a program back for a moment
            let mut child = (0..4).find_map(|n| {
                std::thread::sleep(Duration::from_millis(150 * n));
                std::process::Command::new(exe).args(arg).env(ENV, &tab).spawn().ok()
            })?;
            let pid = child.id();
            std::thread::spawn(move || {
                let _ = child.wait();
                send(Event::Gone(id));
            });
            pid
        };
        self.tabs.insert(id, Tab { tool: key.to_string(), pid, spare, ..Tab::default() });
        self.refill = Some(Instant::now() + QUIET);
        Some(id)
    }

    // ---------- tools kept ready ----------

    /// Those with nothing to do yet: one that is promised a file while it starts is that file's.
    fn spares(&self) -> Vec<u32> {
        let free = |t: &Tab| matches!(t.spare, Spare::Ready | Spare::Starting(None));
        let mut v: Vec<u32> = self.tabs.iter().filter(|(_, t)| free(t)).map(|(i, _)| *i).collect();
        v.sort_unstable();
        v
    }

    fn spare_of(&self, key: &str) -> Option<u32> {
        self.spares().into_iter().find(|i| self.tabs[i].tool == key)
    }

    /// Gives a file, or a new one to make, to the tool that stands ready. False when there is none.
    fn use_spare(&mut self, key: &str, what: Value, name: String, path: Option<String>, from: Option<u32>) -> bool {
        let Some(id) = self.spare_of(key).filter(|_| on()) else { return false };
        let t = self.tabs.get_mut(&id).unwrap();
        (t.name, t.path, t.edited, t.fresh) = (name, path, false, false);
        t.since = Some(Instant::now());
        let now = matches!(t.spare, Spare::Ready);
        if now {
            t.spare = Spare::No;
        } else {
            t.spare = Spare::Starting(Some(what.clone()));
        }
        self.seat(id, from);
        if now {
            self.give(id, what);
            if !self.quiet {
                self.cover(id);
            }
        }
        self.refill = Some(Instant::now() + QUIET);
        true
    }

    /// What a tool kept ready is to open. One that is stuck for a moment (its memory was needed elsewhere, say) gets it
    /// once it answers (`look`): a file is never lost on the way.
    fn give(&mut self, id: u32, what: Value) {
        let heard = tell(self.hwnd(id), &what);
        if let Some(t) = self.tabs.get_mut(&id) {
            t.since = Some(Instant::now());
            t.owed = if heard { None } else { Some((what, Instant::now())) };
        }
    }

    /// `pointed`: this tool is about to be asked for, which comes before the tools used last.
    fn warm(&mut self, key: &str, pointed: bool) {
        if !on()
            || self.away()
            || none_kept()
            || NEVER.contains(&key)
            || self.spare_of(key).is_some()
            || free_memory() < MAKE
        {
            return;
        }
        let Some((key, exe)) = (self.family.tool)(key) else { return };
        let there = self.spares();
        if there.len() >= spares() {
            if !pointed {
                return;
            }
            let used = (self.family.likely)();
            let least = |i: &&u32| !used.iter().take(likely()).any(|k| *k == self.tabs[*i].tool);
            let id = there.iter().find(least).or(there.first()).copied().unwrap_or(0);
            self.dismiss(id);
        }
        self.start(key, &exe, None, Spare::Starting(None));
    }

    fn dismiss(&mut self, id: u32) {
        if let Some(t) = self.tabs.remove(&id) {
            end_program(t.pid);
        }
    }

    // ---------- closing ----------

    /// The whole window, one tab after another.
    fn leave(&mut self, ends: bool) {
        self.settle();
        (self.quit, self.ends) = (true, ends);
        self.close_many(self.all());
    }

    /// Every tab has closed with the window.
    fn left(&mut self) {
        if self.ends || !(self.family.aside)() {
            (self.family.end)();
            return;
        }
        // DotAny's own page may have been on its way to show, over the last tab
        tell(self.hwnd(0), &json!({ "do": "hide" }));
        self.settle();
        // nothing is kept ready while nobody has DotAny in front of them
        self.spares().into_iter().for_each(|id| self.dismiss(id));
        self.refill = None;
        self.tabs.values_mut().filter(|t| !t.apart).for_each(|t| t.path = None);
        (self.front, self.active, self.showing, self.covered) = (0, 0, None, None);
        self.seen.clear();
        FRONT.store(0, Ordering::SeqCst);
        self.tell_state();
    }

    fn close(&mut self, id: u32) {
        let Some(t) = self.tabs.get(&id).filter(|_| id != 0) else { return };
        if !t.ready || stuck(t.hwnd) {
            // its page isn't there yet to be asked, or doesn't answer
            let pid = t.pid;
            self.closing(id);
            end_program(pid);
            return;
        }
        // a question about unsaved work is asked where it can be seen
        if t.edited {
            if self.active != id {
                self.activate(id);
            }
            self.tabs.get_mut(&id).unwrap().asked = true;
        } else {
            self.tabs.get_mut(&id).unwrap().asked = false;
        }
        tell(self.hwnd(id), &json!({ "do": "close" }));
    }

    fn close_many(&mut self, ids: Vec<u32>) {
        let edited = |x: &u32| self.tabs.get(x).is_some_and(|t| t.edited);
        self.asking = ids.iter().copied().filter(edited).collect();
        self.after = ids.iter().copied().filter(|x| !edited(x)).collect();
        self.next_question();
    }

    fn next_question(&mut self) {
        if let Some(id) = self.asking.first().copied() {
            self.close(id);
            return;
        }
        // from the back: the one showing goes last, and nothing else comes up in between
        let front = self.front;
        if self.quit {
            self.empty_bin();
        }
        let mut rest = std::mem::take(&mut self.after);
        rest.sort_by_key(|x| *x == front);
        if self.quit && rest.is_empty() && self.all().is_empty() {
            self.left();
            return;
        }
        rest.into_iter().for_each(|id| self.close(id));
    }

    /// A tab's page has closed: it leaves the row, another takes its place, and then its window goes.
    fn closing(&mut self, id: u32) {
        if self.mate == Some(id) {
            self.asking.retain(|x| *x != id);
            self.mate = None;
            let there = std::mem::take(&mut self.there);
            self.right = false;
            self.glide = None;
            self.drag = None;
            if self.quit {
                tell(self.hwnd(id), &json!({ "do": "go" }));
                self.next_question();
                return;
            }
            self.bin(id, self.order.len(), true);
            if there {
                self.halves(true);
                self.parting = Some((id, false, Instant::now()));
            } else {
                self.let_go(id, 0);
            }
            self.tell_state();
            if !self.asking.is_empty() || !self.after.is_empty() {
                self.next_question();
            }
            return;
        }
        let Some(at) = self.order.iter().position(|x| *x == id) else {
            self.tabs.remove(&id);
            return;
        };
        self.bin(id, at, false);
        self.order.remove(at);
        self.seen.retain(|x| *x != id);
        self.asking.retain(|x| *x != id);
        if self.drag.as_ref().is_some_and(|d| d.id == id) {
            self.drag = None;
        }
        if self.active == id {
            self.active = self.next(at);
        }
        if self.quit && self.asking.is_empty() {
            // nothing comes up in its place: the whole window goes
            tell(self.hwnd(id), &json!({ "do": "go" }));
            self.next_question();
            return;
        }
        if self.front == id {
            self.leaving.push(id);
            let next = self.active;
            self.activate(next);
        } else {
            self.let_go(id, 0);
            self.tell_state();
        }
        if !self.asking.is_empty() || !self.after.is_empty() {
            self.next_question();
        }
    }

    /// A tool's program has ended, asked to or not.
    fn gone(&mut self, id: u32) {
        if self.order.contains(&id) || self.mate == Some(id) {
            // nothing is left of it to come back
            self.tabs.get_mut(&id).unwrap().asked = true;
            self.closing(id);
        }
        let cards = self.shut.len();
        self.shut.iter_mut().for_each(|s| s.tabs.retain(|(t, _)| *t != id));
        self.shut.retain(|s| !s.tabs.is_empty());
        if self.shut.len() != cards {
            self.tell_state();
        }
        self.leaving.retain(|x| *x != id);
        self.tabs.remove(&id);
    }

    /// The tab to show once the one at `at` in the row has gone: the one read before it, else its neighbour, else
    /// DotAny's page. One that isn't ready is passed over: something has to stand there at once.
    fn next(&self, at: usize) -> u32 {
        let near = self.order.get(at.min(self.order.len().max(1) - 1));
        let ready = |x: &&u32| self.tabs.get(x).is_some_and(|t| t.ready);
        self.seen.iter().rev().chain(near).find(ready).copied().unwrap_or(0)
    }

    // ---------- a window of its own, and back ----------

    fn scale(&self, hwnd: isize) -> f64 {
        #[link(name = "user32")]
        unsafe extern "system" {
            fn GetDpiForWindow(hwnd: HWND) -> u32;
        }
        let dpi = unsafe { GetDpiForWindow(hwnd as HWND) };
        if dpi == 0 { 1.0 } else { dpi as f64 / 96.0 }
    }

    /// Where a tab's own window goes: a little smaller than the group's, beside its corner.
    fn beside(&mut self) -> Place {
        let s = self.scale(self.hwnd(self.front));
        let p = self.where_now().unwrap_or_default();
        let [l, t, r, b] = if p.max { p.normal } else { p.rect };
        let off = (40.0 * s) as i32;
        let w = (((r - l) as f64 * 0.82) as i32).max((560.0 * s) as i32);
        let h = (((b - t) as f64 * 0.86) as i32).max((420.0 * s) as i32);
        let rect = [l + off, t + off, l + off + w, t + off + h];
        Place { normal: rect, rect, max: false }
    }

    fn apart(&mut self, id: u32) {
        if self.mate == Some(id) {
            self.unpair(false);
        }
        let at = self.beside();
        self.lift(id, at);
    }

    /// Takes a tab out of the row, to a window of its own at `at`. The window it leaves has the next tab in it first,
    /// under the one that goes, so nothing is ever empty.
    fn lift(&mut self, id: u32, at: Place) {
        let Some(i) = self.order.iter().position(|x| *x == id) else { return };
        let place = self.where_now();
        self.order.remove(i);
        self.seen.retain(|x| *x != id);
        if self.active == id {
            self.active = self.next(i);
        }
        if let Some(t) = self.tabs.get_mut(&id) {
            t.apart = true;
        }
        if self.front == id {
            self.lifting = Some((id, Way::Own(at)));
            self.show_at(self.active, place, self.hwnd(id));
        } else {
            self.show_apart(id, at, 0);
        }
        self.tell_state();
    }

    /// `under`: a window it comes up under (0: to the front).
    fn show_apart(&mut self, id: u32, at: Place, under: isize) {
        let at = self.held_at(id).unwrap_or(at);
        let place = at.json();
        self.n += 1;
        tell(
            self.hwnd(id),
            &json!({ "do": "show", "show": self.n, "place": place, "under": under as i64, "state": self.state(id) }),
        );
    }

    /// Tabs are off: each tab becomes a window of its own, one beside another under the window in front.
    fn scatter(&mut self) {
        self.settle();
        self.uncover(false);
        self.unpair(false);
        // it becomes a window of its own, not one to put away once the left one has all the room
        self.parting = None;
        self.empty_bin();
        self.spares().into_iter().for_each(|id| self.dismiss(id));
        self.drag = None;
        if self.front != 0 {
            self.activate(0);
        }
        self.active = 0;
        self.seen.clear();
        let (front, first) = (self.hwnd(self.front), self.beside());
        let step = (32.0 * self.scale(front)) as i32;
        for (i, id) in std::mem::take(&mut self.order).into_iter().enumerate() {
            let Some(t) = self.tabs.get_mut(&id) else { continue };
            t.apart = true;
            if t.ready && id != self.front {
                let d = step * (i % 8) as i32;
                let r = first.rect;
                let rect = [r[0] + d, r[1] + d, r[2] + d, r[3] + d];
                self.show_apart(id, Place { normal: rect, rect, max: false }, front);
            }
        }
        self.tell_state();
    }

    /// Tabs are on again: the windows that were tabs come back, DotAny's page still showing.
    fn gather(&mut self) {
        self.refill = Some(Instant::now() + QUIET);
        let mut back: Vec<u32> = self.tabs.iter().filter(|(_, t)| t.apart).map(|(i, _)| *i).collect();
        back.sort_unstable();
        for id in &back {
            self.tabs.get_mut(id).unwrap().apart = false;
        }
        self.order.extend(&back);
        self.seen.extend(&back);
        self.active = 0;
        self.tell_state();
        for id in back {
            hide(self.hwnd(id), 0);
        }
    }

    /// Under the pointer that holds it.
    fn held_at(&mut self, id: u32) -> Option<Place> {
        let (dx, dy) = self.drag.as_ref().filter(|d| d.id == id)?.window?;
        let [l, t, r, b] = self.beside().rect;
        let (x, y, _) = pointer();
        let rect = [x - dx, y - dy, x - dx + r - l, y - dy + b - t];
        Some(Place { normal: rect, rect, max: false })
    }

    /// A window of its own comes back into the row.
    fn join(&mut self, id: u32) {
        let Some(t) = self.tabs.get_mut(&id).filter(|t| t.apart) else { return };
        t.apart = false;
        self.order.push(id);
        self.active = id;
        self.seen.push(id);
        self.tell_state();
        self.show(id);
    }

    /// Whether the pointer is on the group's row (with `slack` around it), and how far from the window's left edge.
    fn on_row(&self, slack: f64) -> Option<i32> {
        let hwnd = self.hwnd(self.front);
        if hwnd == 0 || unsafe { IsIconic(hwnd as HWND) } != 0 {
            return None;
        }
        let [l, t, r, _] = Place::of(hwnd)?.rect;
        let (x, y, _) = pointer();
        let s = self.scale(hwnd);
        let (near, tall, buttons) = ((slack * s) as i32, (STRIP * s) as i32, (BUTTONS * s) as i32);
        let right = if slack > 0.0 { r + near } else { r - buttons };
        (x > l - near && x < right && y > t - near && y < t + tall + near).then_some(x - l)
    }

    /// The pointer holds a tab, or the window it has become.
    fn follow(&mut self) {
        let Some(d) = &self.drag else { return };
        let (id, moved, window) = (d.id, d.moved, d.window);
        let (x, y, down) = pointer();
        if d.seam {
            self.follow_seam(x, down);
            return;
        }
        // moved by Windows, which says when it is let go
        if d.led {
            if !down {
                self.stand_beside(id);
            }
            return;
        }
        if !down {
            if let Some(right) = d.side {
                self.drag = None;
                self.stand(id, right);
                return;
            }
            if moved && window.is_none() {
                tell(self.hwnd(self.front), &json!({ "do": "drag", "end": true }));
            }
            self.drag = None;
            return;
        }
        let s = self.scale(self.hwnd(self.front));
        if !moved {
            let d = self.drag.as_mut().unwrap();
            if ((x - d.from.0) as f64).hypot((y - d.from.1) as f64) < 6.0 * s {
                return;
            }
            d.moved = true;
            // the right half's own tab: the window is one again, and shows it
            if self.mate == Some(id) {
                self.right = true;
                self.unpair(true);
                return;
            }
        }
        if let Some((dx, dy)) = window {
            if self.lifting.is_some() {
                return;
            }
            if self.on_row(0.0).is_some() && self.order_can_take() {
                if self.drag.as_ref().is_some_and(|d| d.side.is_some()) {
                    self.ghost(id, None);
                }
                let d = self.drag.as_mut().unwrap();
                d.window = None;
                d.side = None;
                d.at = None;
                self.join(id);
                return;
            }
            let hwnd = self.hwnd(id);
            unsafe {
                SetWindowPos(
                    hwnd as HWND,
                    std::ptr::null_mut(),
                    x - dx,
                    y - dy,
                    0,
                    0,
                    SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE | SWP_ASYNCWINDOWPOS,
                );
            }
            let side = self.side_under();
            if self.drag.as_ref().is_some_and(|d| d.side != side) {
                self.drag.as_mut().unwrap().side = side;
                self.ghost(id, side);
            }
            return;
        }
        // the tab's own window has to be there before it can be held
        if self.front != id || self.showing.is_some() {
            return;
        }
        match self.on_row(22.0) {
            Some(left) => {
                let at = self.drag.as_ref().and_then(|d| d.at);
                tell(self.hwnd(self.front), &json!({ "do": "drag", "id": id, "x": left, "at": at }));
            }
            None => {
                let hold = ((90.0 * s) as i32, (26.0 * s) as i32);
                self.drag.as_mut().unwrap().window = Some(hold);
                tell(self.hwnd(id), &json!({ "do": "drag", "end": true }));
                let at = self.beside();
                self.lift(id, at);
            }
        }
    }

    fn order_can_take(&self) -> bool {
        self.showing.is_none()
    }

    /// A window of its own is being moved by its top bar: over the row it becomes a tab again, still held.
    fn brought(&mut self, id: u32) {
        if self.drag.as_ref().is_some_and(|d| !d.led || d.id != id)
            || self.tabs.get(&id).is_none_or(|t| !t.apart)
            || !pointer().2
        {
            return;
        }
        if self.on_row(0.0).is_none() || !self.order_can_take() {
            // over a side it can stand there; Windows goes on moving it
            let (side, had) = (self.side_under(), self.drag.as_ref().and_then(|d| d.side));
            if side != had {
                self.ghost(id, side);
            }
            self.drag = side.map(|_| Drag { id, moved: true, led: true, side, ..Drag::new() });
            return;
        }
        if self.drag.take().is_some_and(|d| d.side.is_some()) {
            self.ghost(id, None);
        }
        tell(self.hwnd(id), &json!({ "do": "stop-moving" }));
        self.drag = Some(Drag { id, moved: true, ..Drag::new() });
        self.join(id);
    }

    // ---------- now and then ----------

    fn look(&mut self) {
        // other programs need the memory more than a file needs to open sooner
        if free_memory() < ROOM && !none_kept() {
            if let Some(id) = self.spares().first().copied() {
                self.dismiss(id);
            }
        }
        if self.refill.is_some_and(|at| Instant::now() >= at)
            && self.showing.is_none()
            && self.drag.is_none()
            && hands_still()
        {
            self.refill = None;
            let keys = (self.family.likely)();
            // one after another, each once the one before has had its time: all at once they would be felt
            for k in keys.into_iter().filter(|k| !NEVER.contains(k)).take(likely()) {
                let last = self.last;
                self.warm(k, false);
                if self.last != last {
                    break;
                }
            }
        }
        let tried = |t: &Tab| t.owed.as_ref().is_some_and(|(_, at)| at.elapsed() > AGAIN);
        let owed = self.tabs.iter_mut().find(|(_, t)| tried(t)).map(|(id, t)| (*id, t.owed.take()));
        if let Some((id, Some((what, _)))) = owed {
            self.give(id, what);
        }
        // a tool that takes long to have its file shows as it is, rather than nothing happening
        let late = |t: &Tab| !t.ready && t.owed.is_none() && t.since.is_some_and(|s| s.elapsed() > PATIENCE);
        let slow = self.tabs.get(&self.active).is_some_and(late);
        if self.parting.as_ref().is_some_and(|(_, _, since)| since.elapsed() > PARTING) {
            self.parted();
        }
        if self.ticks.is_some_and(|t| t.elapsed() >= self.life) {
            self.empty_bin();
        }
        if slow {
            let id = self.active;
            self.tabs.get_mut(&id).unwrap().ready = true;
            self.show(id);
        }
        // one that was asked to show and doesn't answer: back to the one that does
        if self.showing.is_some_and(|(_, _, since)| since.elapsed() > SILENCE) {
            self.showing = None;
            let front = self.front;
            self.activate(front);
        }
    }
}

/// The window that is to go lies under the one that comes, which would else come up unseen behind it: Windows doesn't
/// let every program bring its window to the top, but any window may be moved down.
fn put_below(hwnd: isize, over: isize) {
    if hwnd == 0 || over == 0 || hwnd == over {
        return;
    }
    let flags = SWP_NOACTIVATE | SWP_NOMOVE | SWP_NOSIZE | SWP_NOOWNERZORDER | SWP_ASYNCWINDOWPOS;
    unsafe { SetWindowPos(hwnd as HWND, over as HWND, 0, 0, 0, 0, flags) };
}

/// Hides a window without waiting for its program; `after`: the milliseconds the one over it takes to be all there,
/// after which it is pictured too.
fn hide(hwnd: isize, after: u64) {
    if !tell(hwnd, &json!({ "do": "hide", "after": after, "look": after > 0 })) {
        unsafe { ShowWindowAsync(hwnd as HWND, SW_HIDE) };
    }
}

/// Windows' own setting: no motion.
fn still() -> bool {
    let mut on = 1i32;
    unsafe { SystemParametersInfoW(SPI_GETCLIENTAREAANIMATION, 0, (&raw mut on).cast(), 0) != 0 && on == 0 }
}

/// A test that counts windows has no spares.
fn none_kept() -> bool {
    dotany_base::TEST_BUILD && std::env::var_os("DOTANY_TABS_NO_SPARES").is_some()
}

/// Nobody has moved the mouse or pressed a key for a moment. A test that says where the pointer is has no hands.
fn hands_still() -> bool {
    #[repr(C)]
    struct LastInput {
        size: u32,
        at: u32,
    }
    #[link(name = "user32")]
    unsafe extern "system" {
        fn GetLastInputInfo(info: *mut LastInput) -> i32;
    }
    if dotany_base::TEST_BUILD && std::env::var_os("DOTANY_TABS_POINTER").is_some() {
        return true;
    }
    let mut last = LastInput { size: std::mem::size_of::<LastInput>() as u32, at: 0 };
    let now = unsafe { windows_sys::Win32::System::SystemInformation::GetTickCount() };
    unsafe { GetLastInputInfo(&mut last) == 0 || now.wrapping_sub(last.at) as u128 >= STILL.as_millis() }
}

/// Starts a program nobody has asked for yet, without the ring Windows puts beside the pointer while one starts. `gone`
/// is told when it has ended.
fn start_quietly(exe: &Path, tab: &str, gone: impl FnOnce() + Send + 'static) -> Option<u32> {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::Foundation::CloseHandle;
    use windows_sys::Win32::System::Threading::{
        CREATE_UNICODE_ENVIRONMENT, CreateProcessW, INFINITE, PROCESS_INFORMATION, STARTF_FORCEOFFFEEDBACK,
        STARTUPINFOW, WaitForSingleObject,
    };
    let wide = |s: &std::ffi::OsStr| s.encode_wide().chain([0]).collect::<Vec<u16>>();
    let program = wide(exe.as_os_str());
    let mut line: Vec<u16> = [34].into_iter().chain(exe.as_os_str().encode_wide()).chain([34, 0]).collect();
    // this program's own surroundings, and the tab it is to be
    let mut around: Vec<u16> = Vec::new();
    for (k, v) in std::env::vars_os().filter(|(k, _)| k != ENV) {
        around.extend(k.encode_wide().chain([61]).chain(v.encode_wide()).chain([0]));
    }
    around.extend(format!("{ENV}={tab}").encode_utf16().chain([0, 0]));
    let mut info: PROCESS_INFORMATION = unsafe { std::mem::zeroed() };
    let ok = unsafe {
        let mut start: STARTUPINFOW = std::mem::zeroed();
        start.cb = std::mem::size_of::<STARTUPINFOW>() as u32;
        start.dwFlags = STARTF_FORCEOFFFEEDBACK;
        let none = std::ptr::null();
        CreateProcessW(
            program.as_ptr(),
            line.as_mut_ptr(),
            none,
            none,
            0,
            CREATE_UNICODE_ENVIRONMENT,
            around.as_ptr().cast(),
            std::ptr::null(),
            &start,
            &mut info,
        )
    };
    if ok == 0 {
        return None;
    }
    unsafe { CloseHandle(info.hThread) };
    let process = info.hProcess as isize;
    std::thread::spawn(move || {
        unsafe {
            WaitForSingleObject(process as _, INFINITE);
            CloseHandle(process as _);
        }
        gone();
    });
    Some(info.dwProcessId)
}

fn free_memory() -> u64 {
    // a test says how much there is, in MB, in this file
    if dotany_base::TEST_BUILD {
        let said = std::env::var_os("DOTANY_TABS_MEMORY").and_then(|f| std::fs::read_to_string(f).ok());
        if let Some(mb) = said.and_then(|t| t.trim().parse::<u64>().ok()) {
            return mb << 20;
        }
    }
    use windows_sys::Win32::System::SystemInformation::{GlobalMemoryStatusEx, MEMORYSTATUSEX};
    unsafe {
        let mut m: MEMORYSTATUSEX = std::mem::zeroed();
        m.dwLength = std::mem::size_of::<MEMORYSTATUSEX>() as u32;
        // what programs may still ask for (memory and page file together) can run out while much of the memory itself
        // is free: a game asks for far more than it uses. Then programs fail, whoever asks next
        if GlobalMemoryStatusEx(&mut m) == 0 { 0 } else { m.ullAvailPhys.min(m.ullAvailPageFile) }
    }
}

fn now_ms() -> u64 {
    dotany_base::family::now_ms()
}

fn held_from() -> (i32, i32) {
    let (x, y, _) = pointer();
    (x, y)
}

fn same(a: &str, b: &str) -> bool {
    a.eq_ignore_ascii_case(b) || dotany_base::same_file(Path::new(a), Path::new(b))
}

fn end_program(pid: u32) {
    use windows_sys::Win32::Foundation::CloseHandle;
    use windows_sys::Win32::System::Threading::{OpenProcess, PROCESS_TERMINATE, TerminateProcess};
    unsafe {
        let p = OpenProcess(PROCESS_TERMINATE, 0, pid);
        if !p.is_null() {
            TerminateProcess(p, 0);
            CloseHandle(p);
        }
    }
}
