//! Two files side by side in the group's window.
//!
//! The left one's window stays as large as the group's: it has the frame, the shadow and the corners, and is what the
//! person moves, sizes and maximizes. Only its page ends at the cut (WM_NCCALCSIZE). The right one's window lies over the
//! rest of it, exactly on the frame's inside. Neither window owns the other, for Windows ends an owned window with its
//! owner, and with it unsaved work: they keep together by placing each other, side by side in the order of windows.

use super::{Place, say, seen, tell};
use crate::lock;
use serde_json::{Value, json};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{Sender, channel};
use std::sync::{Mutex, OnceLock};
use windows_sys::Win32::Foundation::{HWND, LPARAM, LRESULT, POINT, RECT, WPARAM};
use windows_sys::Win32::Graphics::Dwm::{
    DWMNCRP_DISABLED, DWMNCRP_USEWINDOWSTYLE, DWMWA_NCRENDERING_POLICY, DwmSetWindowAttribute,
};
use windows_sys::Win32::Graphics::Gdi::{ClientToScreen, CreateRoundRectRgn, SetWindowRgn};
use windows_sys::Win32::UI::Input::KeyboardAndMouse::ReleaseCapture;
use windows_sys::Win32::UI::Shell::DefSubclassProc;
use windows_sys::Win32::UI::WindowsAndMessaging::*;

#[link(name = "user32")]
unsafe extern "system" {
    fn GetDpiForWindow(hwnd: HWND) -> u32;
    fn IsWindowArranged(hwnd: HWND) -> i32;
}

/// The least a half is, in the page's pixels.
pub const LEAST: f64 = 290.0;
/// The least the window is for two halves.
pub const WIDE: f64 = 2.0 * LEAST + 20.0;
/// Windows 11's corner.
const CORNER: f64 = 8.0;

#[derive(Clone, Copy, PartialEq, Default, Debug)]
pub enum Side {
    #[default]
    Whole,
    Left,
    Right,
}

#[derive(Clone, Copy, PartialEq, Default, Debug)]
pub struct Half {
    pub side: Side,
    /// the other half's window
    pub other: isize,
    /// how much of the width is the left one's
    pub k: f64,
}

impl Half {
    pub fn json(self) -> Value {
        json!({ "side": match self.side { Side::Whole => "", Side::Left => "l", Side::Right => "r" }, "other": self.other as i64, "k": self.k })
    }

    fn read(v: &Value) -> Half {
        let side = match v["side"].as_str() {
            Some("l") => Side::Left,
            Some("r") => Side::Right,
            _ => Side::Whole,
        };
        Half { side, other: v["other"].as_i64().unwrap_or(0) as isize, k: v["k"].as_f64().unwrap_or(0.5) }
    }
}

static HALF: Mutex<Half> = Mutex::new(Half { side: Side::Whole, other: 0, k: 0.5 });
/// The page is in full screen: the halves stand still until it is back.
static FULL: AtomicBool = AtomicBool::new(false);
/// The inside of the left one's frame, both halves of it, on the screen.
static INSIDE: Mutex<[i32; 4]> = Mutex::new([0; 4]);
/// What the right one's shape was made for: width, height, corner.
static SHAPE: Mutex<(i32, i32, i32)> = Mutex::new((0, 0, 0));

pub fn now() -> Half {
    *lock(&HALF)
}

pub fn is_right() -> bool {
    now().side == Side::Right
}

/// Whether the window of the group is maximized, for the page of the right half.
pub fn maximized() -> Option<bool> {
    let h = now();
    (h.side == Side::Right).then(|| unsafe { IsZoomed(h.other as HWND) != 0 })
}

pub fn scale(hwnd: HWND) -> f64 {
    let dpi = unsafe { GetDpiForWindow(hwnd) };
    if dpi == 0 { 1.0 } else { dpi as f64 / 96.0 }
}

/// Where the left half ends, from the left, of `width`.
pub fn cut(width: i32, k: f64, scale: f64) -> i32 {
    let least = LEAST * scale;
    let w = width as f64;
    if w < 2.0 * least { (w / 2.0) as i32 } else { (w * k).round().clamp(least, w - least) as i32 }
}

/// The right half of a window, on the screen, as `INSIDE` will have it once that window is cut.
pub fn right_of(hwnd: isize, k: f64) -> Option<[i32; 4]> {
    let [l, t, r, b] = inside(hwnd)?;
    Some([l + cut(r - l, k, scale(hwnd as HWND)), t, r, b])
}

/// The inside of another window's frame, on the screen, whether its page is cut or not: the frame is as thick at the
/// right as at the left.
fn inside(hwnd: isize) -> Option<[i32; 4]> {
    let hwnd = hwnd as HWND;
    unsafe {
        let (mut c, mut w): (RECT, RECT) = (std::mem::zeroed(), std::mem::zeroed());
        let mut p = POINT { x: 0, y: 0 };
        if GetClientRect(hwnd, &mut c) == 0 || GetWindowRect(hwnd, &mut w) == 0 || ClientToScreen(hwnd, &mut p) == 0 {
            return None;
        }
        Some([p.x, p.y, w.right - (p.x - w.left), p.y + c.bottom])
    }
}

/// How large the left one's page is without the cut; None for any other window.
pub fn whole(hwnd: isize) -> Option<(u32, u32)> {
    let [l, t, r, b] = inside(hwnd).filter(|_| now().side == Side::Left)?;
    Some(((r - l).max(0) as u32, (b - t).max(0) as u32))
}

/// A window just made is whole, whatever the one it was made in place of was.
pub fn anew() {
    *lock(&HALF) = Half::default();
    *lock(&SHAPE) = (0, 0, 0);
    FULL.store(false, Ordering::SeqCst);
}

/// This window's half is another one now. A window on its way in or out of the right half has to be out of sight.
pub fn set(hwnd: HWND, v: &Value) {
    let (next, was) = (Half::read(v), now());
    *lock(&HALF) = next;
    if (was.side == Side::Right) != (next.side == Side::Right) {
        dress(hwnd, next.side == Side::Right);
    }
    if next.side == Side::Right {
        shape(hwnd);
        // it was out of the picture with a left half that was minimized: another one is there now
        let shown = unsafe { IsIconic(next.other as HWND) } == 0;
        if was.side == Side::Right && was.other != next.other && shown && super::waits() {
            super::cloak(hwnd, false);
        }
    }
    if was != next {
        let flags = SWP_FRAMECHANGED | SWP_NOACTIVATE | SWP_NOZORDER | SWP_NOMOVE | SWP_NOSIZE;
        unsafe { SetWindowPos(hwnd, std::ptr::null_mut(), 0, 0, 0, 0, flags) };
    }
}

/// The right half's window is no window of its own to the eye: no shadow, no corners but the group's, no button on the
/// taskbar. All of it is asked of a hidden window (the taskbar looks when a window shows).
fn dress(hwnd: HWND, right: bool) {
    unsafe {
        super::still(hwnd, || {
            let flags = SWP_HIDEWINDOW | SWP_NOACTIVATE | SWP_NOZORDER | SWP_NOMOVE | SWP_NOSIZE;
            SetWindowPos(hwnd, std::ptr::null_mut(), 0, 0, 0, 0, flags);
        });
        let ex = GetWindowLongPtrW(hwnd, GWL_EXSTYLE);
        let tool = WS_EX_TOOLWINDOW as isize;
        SetWindowLongPtrW(hwnd, GWL_EXSTYLE, if right { ex | tool } else { ex & !tool });
        let policy = if right { DWMNCRP_DISABLED } else { DWMNCRP_USEWINDOWSTYLE };
        DwmSetWindowAttribute(hwnd, DWMWA_NCRENDERING_POLICY as u32, (&raw const policy).cast(), 4);
        if !right {
            *lock(&SHAPE) = (0, 0, 0);
            SetWindowRgn(hwnd, std::ptr::null_mut(), 1);
        }
    }
}

/// The right half's two outer corners are the group's window's.
fn shape(hwnd: HWND) {
    let h = now();
    unsafe {
        let mut r: RECT = std::mem::zeroed();
        GetWindowRect(hwnd, &mut r);
        let other = h.other as HWND;
        let square = FULL.load(Ordering::SeqCst) || IsZoomed(other) != 0 || IsWindowArranged(other) != 0;
        let corner = if square { 0 } else { (CORNER * scale(hwnd)).round() as i32 };
        let next = (r.right - r.left, r.bottom - r.top, corner);
        if std::mem::replace(&mut *lock(&SHAPE), next) == next {
            return;
        }
        let region = if corner == 0 {
            std::ptr::null_mut()
        } else {
            CreateRoundRectRgn(-2 * corner, 0, next.0 + 1, next.1 + 1, 2 * corner, 2 * corner)
        };
        SetWindowRgn(hwnd, region, 1);
    }
}

/// What a half asks of the other half's window.
#[derive(Clone, Copy)]
enum Ask {
    Move([i32; 4]),
    /// under a window, or 0 for the front
    Raise(isize),
    Duck(bool),
    /// to the front, then a message of the frame
    Press(u32, WPARAM, LPARAM),
}

/// Asked from a thread that has no window. All the programs' windows show pages of one browser, which ties their threads'
/// input together, and between tied threads SetWindowPos waits for the other window even with SWP_ASYNCWINDOWPOS: a page
/// that hangs would take the one beside it along.
fn ask(other: isize, what: Ask) {
    static ASKED: OnceLock<Sender<(isize, Ask)>> = OnceLock::new();
    let asked = ASKED.get_or_init(|| {
        let (tx, rx) = channel::<(isize, Ask)>();
        std::thread::spawn(move || {
            while let Ok(first) = rx.recv() {
                // of places asked for one after another only the last counts
                let mut held = first;
                for next in rx.try_iter() {
                    if !matches!((held, next), ((a, Ask::Move(_)), (b, Ask::Move(_))) if a == b) {
                        carry_out(held);
                    }
                    held = next;
                }
                carry_out(held);
            }
        });
        tx
    });
    let _ = asked.send((other, what));
}

fn carry_out((other, what): (isize, Ask)) {
    let hwnd = other as HWND;
    let flags = SWP_ASYNCWINDOWPOS | SWP_NOACTIVATE;
    unsafe {
        match what {
            Ask::Move([l, t, r, b]) => {
                SetWindowPos(hwnd, std::ptr::null_mut(), l, t, r - l, b - t, flags | SWP_NOZORDER);
            }
            Ask::Raise(over) => {
                SetWindowPos(hwnd, over as HWND, 0, 0, 0, 0, flags | SWP_NOMOVE | SWP_NOSIZE);
            }
            Ask::Duck(on) => {
                tell(other, &json!({ "do": "duck", "on": on }));
            }
            Ask::Press(msg, w, l) => {
                SetForegroundWindow(hwnd);
                PostMessageW(hwnd, msg, w, l);
            }
        }
    }
}

/// The page went into full screen, or came back.
pub fn full(hwnd: HWND, on: bool) {
    if FULL.swap(on, Ordering::SeqCst) == on {
        return;
    }
    match now().side {
        Side::Left => {
            ask(now().other, Ask::Duck(on));
            let flags = SWP_FRAMECHANGED | SWP_NOACTIVATE | SWP_NOZORDER | SWP_NOMOVE | SWP_NOSIZE;
            unsafe { SetWindowPos(hwnd, std::ptr::null_mut(), 0, 0, 0, 0, flags) };
        }
        Side::Right => {
            shape(hwnd);
            if !on {
                say(json!({ "refit": true }));
            }
        }
        Side::Whole => {}
    }
}

/// What a half does with its window's messages. None: nothing of its own.
pub unsafe fn hear(hwnd: HWND, msg: u32, w: WPARAM, l: LPARAM) -> Option<LRESULT> {
    let h = now();
    let full = FULL.load(Ordering::SeqCst);
    unsafe {
        match (msg, h.side) {
            (WM_NCCALCSIZE, Side::Left) if !full && IsIconic(hwnd) == 0 => {
                let out = DefSubclassProc(hwnd, msg, w, l);
                // a RECT, or NCCALCSIZE_PARAMS, which begins with one
                let r = &mut *(l as *mut RECT);
                *lock(&INSIDE) = [r.left, r.top, r.right, r.bottom];
                r.right = r.left + cut(r.right - r.left, h.k, scale(hwnd));
                return Some(out);
            }
            // all of it is the page: the frame is the left one's
            (WM_NCCALCSIZE, Side::Right) => return Some(0),
            // brought to the front, it goes right under the other half, which goes to the front
            (WM_WINDOWPOSCHANGING, Side::Left) if !full && seen(hwnd) && IsIconic(hwnd) == 0 => {
                let p = &mut *(l as *mut WINDOWPOS);
                let up = p.flags & SWP_NOZORDER == 0 && p.hwndInsertAfter == HWND_TOP;
                if up && IsWindowVisible(h.other as HWND) != 0 {
                    p.hwndInsertAfter = h.other as HWND;
                    ask(h.other, Ask::Raise(0));
                }
            }
            (WM_WINDOWPOSCHANGED, Side::Left) => {
                let p = &*(l as *const WINDOWPOS);
                let same = SWP_NOMOVE | SWP_NOSIZE;
                let moved = p.flags & same != same || p.flags & SWP_FRAMECHANGED != 0;
                let out = DefSubclassProc(hwnd, msg, w, l);
                if moved && !full && seen(hwnd) && IsIconic(hwnd) == 0 {
                    follow(hwnd, h);
                }
                return Some(out);
            }
            (WM_WINDOWPOSCHANGED, Side::Right) => {
                let p = &*(l as *const WINDOWPOS);
                if p.flags & SWP_NOZORDER == 0 && !full && seen(hwnd) {
                    ask(h.other, Ask::Raise(hwnd as isize));
                }
                let out = DefSubclassProc(hwnd, msg, w, l);
                shape(hwnd);
                return Some(out);
            }
            // (a hidden tab is a left half too, and keeps out of it)
            (WM_SIZE, Side::Left) if !full && seen(hwnd) => {
                if w as u32 == SIZE_MINIMIZED {
                    ask(h.other, Ask::Duck(true));
                } else if matches!(w as u32, SIZE_RESTORED | SIZE_MAXIMIZED) && IsWindowVisible(h.other as HWND) != 0 {
                    ask(h.other, Ask::Duck(false));
                }
            }
            (WM_GETMINMAXINFO, Side::Right) => {
                let out = DefSubclassProc(hwnd, msg, w, l);
                (*(l as *mut MINMAXINFO)).ptMinTrackSize = POINT { x: 0, y: 0 };
                return Some(out);
            }
            (WM_GETMINMAXINFO, Side::Left) => {
                let out = DefSubclassProc(hwnd, msg, w, l);
                let least = &mut (*(l as *mut MINMAXINFO)).ptMinTrackSize;
                least.x = least.x.max((WIDE * scale(hwnd)) as i32);
                return Some(out);
            }
            // The edge between the two is the cut's. By its other edges and its top bar the right half holds the whole
            // window: the press goes to the left one, which Windows then moves or sizes as any window
            (WM_NCLBUTTONDOWN | WM_NCLBUTTONDBLCLK, Side::Left) if !full => {
                let at = match w as u32 {
                    HTRIGHT => {
                        return Some(seam(msg));
                    }
                    HTTOPRIGHT => HTTOP,
                    HTBOTTOMRIGHT => HTBOTTOM,
                    _ => return None,
                };
                return Some(DefSubclassProc(hwnd, msg, at as WPARAM, l));
            }
            (WM_NCLBUTTONDOWN | WM_NCLBUTTONDBLCLK, Side::Right) if !full => {
                let at = match w as u32 {
                    HTLEFT => return Some(seam(msg)),
                    HTTOPLEFT => HTTOP,
                    HTBOTTOMLEFT => HTBOTTOM,
                    other => other,
                };
                ReleaseCapture();
                ask(h.other, Ask::Press(msg, at as WPARAM, l));
                return Some(0);
            }
            (WM_SYSCOMMAND, Side::Right) if !full => {
                let command = w as u32 & 0xFFF0;
                if [SC_MAXIMIZE, SC_MINIMIZE, SC_RESTORE, SC_MOVE, SC_SIZE].contains(&command) {
                    ask(h.other, Ask::Press(msg, w, l));
                    return Some(0);
                }
            }
            _ => {}
        }
    }
    None
}

/// The hub follows the pointer and says where the cut is.
fn seam(msg: u32) -> LRESULT {
    unsafe { ReleaseCapture() };
    say(if msg == WM_NCLBUTTONDBLCLK { json!({ "middle": true }) } else { json!({ "seam": true }) });
    0
}

/// The right half goes where the left one's window has room for it.
fn follow(hwnd: HWND, h: Half) {
    let [l, t, r, b] = *lock(&INSIDE);
    if r <= l || h.other == 0 {
        return;
    }
    let x = l + cut(r - l, h.k, scale(hwnd));
    ask(h.other, Ask::Move([x, t, r, b]));
}

/// The place of a right half, for a window that is about to be one.
pub fn place(r: [i32; 4]) -> Place {
    Place { normal: r, rect: r, max: false }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_half_is_never_too_narrow_for_a_page() {
        assert_eq!(cut(1000, 0.5, 1.0), 500);
        assert_eq!(cut(1000, 0.1, 1.0), 290);
        assert_eq!(cut(1000, 0.9, 1.0), 710);
        assert_eq!(cut(1500, 0.1, 1.5), 435);
        // no room for two: the same for both
        assert_eq!(cut(400, 0.9, 1.0), 200);
    }

    #[test]
    fn a_half_reads_as_it_was_said() {
        let h = Half { side: Side::Left, other: -42, k: 0.37 };
        assert_eq!(Half::read(&h.json()), h);
        assert_eq!(Half::read(&Value::Null).side, Side::Whole);
    }
}
