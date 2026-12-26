//! The tabs on the Mac: other programs' windows by their numbers, the tools' lines to the hub, and starting programs.

use super::{Event, STILL, on, send, tell};
use dotany_base::tabs;
use serde_json::json;
use std::path::Path;
use std::sync::mpsc::Sender;
use std::time::Duration;

/// The window's buttons are at its left, out of the row's way (tabs.css).
pub const BUTTONS: f64 = 0.0;
/// How long a window stays under one that comes over it at once, in milliseconds: each program's own step reaches the
/// screen in its own time, and with neither there what lies under them would be seen.
pub const OVERLAP: u64 = 40;
/// Memory to spare: more tools stand ready.
pub const AMPLE: u64 = 6 << 30;
/// With less memory free than this, none: those that stand ready go as well, one at a look. The Mac gives a page's memory
/// back in other ways than Windows (it compresses what isn't in use), so less has to be free.
pub const ROOM: u64 = 3 << 29;
/// And none is started below this: one that went doesn't come back at once.
pub const MAKE: u64 = 2 << 30;

/// Where the tools' lines come in; `ready` gets the hub's number, which they are started with.
pub fn receive(ready: Sender<isize>) {
    let me = std::env::current_exe().unwrap_or_default();
    // the .app, as the tools beside it name it
    let hub = dotany_base::platform::own_bundle().unwrap_or(me);
    let number = tabs::hub_number(&hub);
    tabs::listen(number, |id, mut msg| {
        let Some(path) = msg["outside"].as_str() else {
            send(Event::From(id, msg.take()));
            return true;
        };
        if on() {
            send(Event::Open(vec![path.to_string()], msg["program"].as_str().map(str::to_string)));
        }
        on()
    });
    let _ = ready.send(number);
}

pub fn answers(hwnd: isize) -> bool {
    tabs::answers(hwnd)
}

/// Whether DotAny's own window (the only one asked about) is there to be seen.
pub fn visible(_hwnd: isize) -> bool {
    tabs::shows()
}

pub fn minimized(hwnd: isize) -> bool {
    tabs::off_screen(hwnd)
}

/// Everything is counted in points here, as the pages count.
pub fn scale(_hwnd: isize) -> f64 {
    1.0
}

pub fn shift(hwnd: isize, x: i32, y: i32) {
    tell(hwnd, &json!({ "do": "move", "x": x, "y": y }));
}

/// The one that comes takes the place in front by itself.
pub fn put_below(_hwnd: isize, _over: isize) {}

/// A window can only be hidden by its own program.
pub fn hide_now(_hwnd: isize) {}

pub fn still() -> bool {
    tabs::still()
}

pub fn run(
    exe: &Path,
    arg: Option<&str>,
    tab: &str,
    _quiet: bool,
    gone: impl FnOnce() + Send + 'static,
) -> Option<u32> {
    tabs::run(exe, arg, tab, gone)
}

/// Gets the wait of a tool's first start over with. One from before 1.7.1 doesn't know what is asked of it, and would
/// open.
pub fn touch(exe: &Path) {
    let number = |v: String| -> Vec<u32> { v.split('.').filter_map(|p| p.parse().ok()).collect() };
    if crate::system::version_of(exe).map(number).is_some_and(|v| v >= vec![1, 7, 1]) {
        tabs::touch(exe);
    }
}

/// Starts a tool in a window of its own.
pub fn run_alone(exe: &Path, arg: &str) {
    let _ = std::process::Command::new(exe).arg(arg).spawn();
}

pub fn hands_still() -> bool {
    tabs::hands_still_for() >= STILL
}

pub fn end_program(pid: u32) {
    tabs::end_program(pid);
}

/// What could be had without another program feeling it: the system's own estimate, a percentage of all memory. Asked
/// at most once a second.
pub fn free_memory() -> u64 {
    use std::sync::Mutex;
    use std::time::Instant;
    static LAST: Mutex<Option<(Instant, u64)>> = Mutex::new(None);
    let mut last = dotany_base::lock(&LAST);
    if let Some((at, free)) = *last {
        if at.elapsed() < Duration::from_secs(1) {
            return free;
        }
    }
    let free = number(c"hw.memsize") / 100 * number(c"kern.memorystatus_level");
    *last = Some((Instant::now(), free));
    free
}

fn number(name: &std::ffi::CStr) -> u64 {
    extern "C" {
        fn sysctlbyname(
            name: *const std::ffi::c_char,
            old: *mut u8,
            size: *mut usize,
            new: *const u8,
            new_size: usize,
        ) -> i32;
    }
    let (mut out, mut size) = ([0u8; 8], 8usize);
    // SAFETY: up to eight bytes into an array of eight; a shorter number leaves the rest zero (little-endian)
    unsafe { sysctlbyname(name.as_ptr(), out.as_mut_ptr(), &mut size, std::ptr::null(), 0) };
    u64::from_le_bytes(out)
}
