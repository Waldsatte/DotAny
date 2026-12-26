//! Two files side by side in the group's window, on the Mac.
//!
//! As on Windows (half.rs), the left one's window stays as large as the group's: it has the frame, the shadow, the
//! corners and the three buttons. Only its page ends at the cut. The right one's window lies over the rest of it, with
//! no frame of its own, its two outer corners rounded as the system rounds a window's. A window of one program can't be
//! made a part of another's, so each tells the other where it has gone.

pub use super::common::{Half, LEAST, Side, WIDE, cut, place};
use super::{main_height, put, say, seen, tell, tie};
use crate::lock;
use objc2::runtime::AnyObject;
use objc2::{MainThreadMarker, msg_send};
use objc2_app_kit::{NSColor, NSWindow, NSWindowOrderingMode, NSWindowStyleMask};
use objc2_foundation::{NSPoint, NSRect, NSSize};
use serde_json::{Value, json};
use std::sync::Mutex;
use std::sync::atomic::{AtomicBool, Ordering};
use tauri::WebviewWindow;

/// The corner of a window with a top bar as tall as the family's.
const CORNER: f64 = 16.0;

static HALF: Mutex<Half> = Mutex::new(Half { side: Side::Whole, other: 0, k: 0.5 });
/// The page is in full screen: the halves stand still until it is back.
static FULL: AtomicBool = AtomicBool::new(false);
/// Both halves together, as the right one knows it.
static WHOLE: Mutex<[i32; 4]> = Mutex::new([0; 4]);
/// Where this window was put, or was last seen: a move that ends elsewhere is the person's.
static LAST: Mutex<[i32; 4]> = Mutex::new([0; 4]);
/// What a window was before it was a right half: its style, and the least size of its inside.
static WAS: Mutex<Option<(usize, (f64, f64))>> = Mutex::new(None);

pub fn now() -> Half {
    *lock(&HALF)
}

pub fn is_right() -> bool {
    now().side == Side::Right
}

/// The right half of a window, on the screen.
pub fn right_of(hwnd: isize, k: f64) -> Option<[i32; 4]> {
    super::Place::of(hwnd).map(|p| right(p.rect, k))
}

fn right([l, t, r, b]: [i32; 4], k: f64) -> [i32; 4] {
    [l + cut(r - l, k, 1.0), t, r, b]
}

/// A window just made is whole, whatever the one it was made in place of was.
pub(super) fn anew() {
    *lock(&HALF) = Half::default();
    *lock(&WAS) = None;
    FULL.store(false, Ordering::SeqCst);
}

fn rect(ns: &NSWindow) -> [i32; 4] {
    let f = ns.frame();
    let top = main_height() - f.origin.y - f.size.height;
    let r = [f.origin.x, top, f.origin.x + f.size.width, top + f.size.height];
    r.map(|x| x.round() as i32)
}

/// Says something to the other half's window: at once where its line ends here, by way of the hub otherwise.
pub(super) fn send(msg: Value) {
    let other = now().other;
    if other == 0 || (tie(other).is_some() && tell(other, &msg)) {
        return;
    }
    say(json!({ "to": other as i64, "msg": msg }));
}

/// This window's half is another one now. A window on its way in or out of the right half is out of sight.
pub(super) fn set(_window: &WebviewWindow, ns: &NSWindow, v: &Value) {
    let (next, was) = (Half::read(v), now());
    *lock(&HALF) = next;
    if (was.side == Side::Right) != (next.side == Side::Right) {
        dress(ns, next.side == Side::Right);
    }
    if next.side == Side::Right {
        let [l, t, r, b] = rect(ns);
        *lock(&LAST) = [l, t, r, b];
        // the left one's width follows from this one's
        let whole = super::Place::of(next.other).map_or([l, t, r, b], |p| p.rect);
        *lock(&WHOLE) = whole;
    }
    if was != next {
        page(ns);
        follow(ns);
    }
}

/// The right half's window is no window of its own to the eye: no shadow, no buttons, no corners but the group's.
fn dress(ns: &NSWindow, right: bool) {
    if right {
        let least = ns.contentMinSize();
        *lock(&WAS) = Some((ns.styleMask().0, (least.width, least.height)));
        ns.setStyleMask(NSWindowStyleMask::Borderless | NSWindowStyleMask::Resizable);
        ns.setContentMinSize(NSSize::new(LEAST, least.height));
        ns.setHasShadow(false);
        ns.setOpaque(false);
        ns.setBackgroundColor(Some(&NSColor::clearColor()));
    } else if let Some((style, (w, h))) = lock(&WAS).take() {
        ns.setStyleMask(NSWindowStyleMask(style));
        ns.setContentMinSize(NSSize::new(w, h));
        ns.setOpaque(true);
        ns.setBackgroundColor(Some(&NSColor::windowBackgroundColor()));
        ns.setHasShadow(true);
    }
    let Some(view) = ns.contentView() else { return };
    view.setWantsLayer(true);
    // SAFETY: the view's own CALayer, on the main thread; kCALayerMaxXMinYCorner | kCALayerMaxXMaxYCorner
    unsafe {
        let layer: *mut AnyObject = msg_send![&*view, layer];
        if !layer.is_null() {
            let _: () = msg_send![layer, setCornerRadius: if right { CORNER } else { 0.0 }];
            let _: () = msg_send![layer, setMaskedCorners: if right { 2usize | 8 } else { 15 }];
            let _: () = msg_send![layer, setMasksToBounds: right];
        }
    }
    // a window whose style changes forgets where the typing goes
    if let Some(web) = view.subviews().firstObject() {
        ns.makeFirstResponder(Some(&web));
    }
}

/// The left one's page ends at the cut; every other page fills its window.
fn page(ns: &NSWindow) {
    let Some(view) = ns.contentView() else { return };
    let h = now();
    let size = view.bounds().size;
    let width = match h.side {
        Side::Left if !FULL.load(Ordering::SeqCst) => cut(size.width.round() as i32, h.k, 1.0) as f64,
        _ => size.width,
    };
    for web in view.subviews().iter() {
        // SAFETY: only asks what class a view is
        let is_page: bool =
            objc2::runtime::AnyClass::get(c"WKWebView").is_some_and(|c| unsafe { msg_send![&*web, isKindOfClass: c] });
        if is_page && web.frame().size.width != width {
            web.setFrame(NSRect::new(NSPoint::new(0.0, 0.0), NSSize::new(width, size.height)));
        }
    }
}

/// A window has its shadow again once it is all there; a right half has none.
pub(super) fn shadow(ns: &NSWindow) {
    ns.setHasShadow(!is_right());
}

/// The right half goes where the left one's window has room for it.
fn follow(ns: &NSWindow) {
    let h = now();
    if h.side == Side::Left && seen(ns) && !FULL.load(Ordering::SeqCst) {
        send(json!({ "do": "along", "whole": rect(ns), "k": h.k }));
    }
}

/// The window has moved or has another size. True when it is a half that keeps this to itself.
pub(super) fn moved(ns: &NSWindow) -> bool {
    let h = now();
    let here = rect(ns);
    let last = std::mem::replace(&mut *lock(&LAST), here);
    if FULL.load(Ordering::SeqCst) {
        return h.side == Side::Right;
    }
    match h.side {
        Side::Whole => false,
        Side::Left => {
            page(ns);
            if here != last {
                follow(ns);
            }
            false
        }
        Side::Right => {
            if here != last {
                // held by its own top bar or an edge: the whole goes along, and at the left edge the cut
                let mut whole = lock(&WHOLE);
                if here[2] - here[0] == last[2] - last[0] && here[3] - here[1] == last[3] - last[1] {
                    let (x, y) = (here[0] - last[0], here[1] - last[1]);
                    *whole = [whole[0] + x, whole[1] + y, whole[2] + x, whole[3] + y];
                } else {
                    *whole = [whole[0], here[1], here[2], here[3]];
                }
                let k = (here[0] - whole[0]) as f64 / (whole[2] - whole[0]).max(1) as f64;
                let msg = json!({ "do": "along", "whole": *whole, "k": k });
                drop(whole);
                lock(&HALF).k = k;
                send(msg);
                say(json!({ "cut": k }));
            }
            true
        }
    }
}

/// The other half has gone somewhere, and this one with it.
pub(super) fn along(ns: &NSWindow, msg: &Value) {
    let four =
        msg["whole"].as_array().map(|a| a.iter().filter_map(Value::as_i64).map(|x| x as i32).collect::<Vec<_>>());
    let Some(whole) = four.and_then(|v| <[i32; 4]>::try_from(v).ok()) else { return };
    let k = msg["k"].as_f64().unwrap_or(0.5);
    let side = now().side;
    lock(&HALF).k = k;
    match side {
        Side::Left => {
            *lock(&LAST) = whole;
            put(ns, whole);
            page(ns);
        }
        // not while the person holds this one
        Side::Right if !ns.inLiveResize() => {
            *lock(&WHOLE) = whole;
            let r = right(whole, k);
            *lock(&LAST) = r;
            put(ns, r);
        }
        _ => {}
    }
}

/// One half is in use: both come before other programs' windows, the right one right over the left.
pub(super) fn together(ns: &NSWindow) {
    match now().side {
        Side::Left if !FULL.load(Ordering::SeqCst) => send(json!({ "do": "over", "of": ns.windowNumber() as i64 })),
        Side::Right => send(json!({ "do": "below", "of": ns.windowNumber() as i64 })),
        _ => {}
    }
}

pub(super) fn over(ns: &NSWindow) {
    if is_right() && seen(ns) {
        ns.orderFrontRegardless();
        together(ns);
    }
}

pub(super) fn below(ns: &NSWindow, of: isize) {
    if ns.isVisible() {
        ns.orderWindow_relativeTo(NSWindowOrderingMode::Below, of);
    }
}

/// A press on the left half would bring its window over the right one for a moment: it is kept where it is, and both
/// come forward once it is in use (`together`).
pub(super) fn watch_presses() {
    static ONCE: std::sync::Once = std::sync::Once::new();
    ONCE.call_once(|| {
        let block = block2::RcBlock::new(|e: std::ptr::NonNull<objc2_app_kit::NSEvent>| {
            if now().side == Side::Left && !FULL.load(Ordering::SeqCst) {
                if let Some(mtm) = MainThreadMarker::new() {
                    objc2_app_kit::NSApplication::sharedApplication(mtm).preventWindowOrdering();
                }
            }
            e.as_ptr()
        });
        // SAFETY: the block hands on the event it is given; the monitor lives as long as the program
        let monitor = unsafe {
            objc2_app_kit::NSEvent::addLocalMonitorForEventsMatchingMask_handler(
                objc2_app_kit::NSEventMask::LeftMouseDown,
                &block,
            )
        };
        std::mem::forget(monitor);
    });
}

/// The left one is in the Dock, or its page in full screen: the right one is out of sight meanwhile.
pub(super) fn duck(on: bool) {
    if now().side == Side::Left {
        send(json!({ "do": "duck", "on": on }));
    }
}

/// The page went into full screen, or came back.
pub(super) fn full(on: bool) {
    if FULL.swap(on, Ordering::SeqCst) == on {
        return;
    }
    super::on_main(move |_, ns| {
        page(ns);
        duck(on);
        if !on {
            follow(ns);
        }
    });
}
