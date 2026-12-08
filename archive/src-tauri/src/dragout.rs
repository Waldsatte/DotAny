//! Dragging entries out of the window onto the desktop or into a folder. What is dragged is extracted first, into a
//! temporary folder of its own (with the archive's "came from the internet" mark, as any extraction), and those files
//! are then handed to the system's own drag and drop: on Windows the shell's data object for them, the one Explorer
//! makes when its own files are dragged, so every program that takes dropped files takes them, and the shell draws the
//! picture under the pointer; on the Mac a dragging session of their file URLs, as Finder starts for its own files, with
//! each file's icon under the pointer. The drop target copies them from there.
//!
//! The temporary folders are not removed when the drag ends: a drop target may still be copying out of one on a thread
//! of its own after the drag has returned. Each is removed once it is an hour old, when the next drag starts or the
//! program next starts.

use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime};

/// Where every drag's folder is made.
fn home() -> PathBuf {
    std::env::temp_dir().join("DotAny Archive")
}

const PREFIX: &str = "drag-";

/// A new, empty folder for one drag.
pub fn new_folder() -> std::io::Result<PathBuf> {
    let n = SystemTime::now().duration_since(SystemTime::UNIX_EPOCH).map(|d| d.as_nanos()).unwrap_or(0);
    let dir = home().join(format!("{PREFIX}{}-{n}", std::process::id()));
    std::fs::create_dir_all(&dir)?;
    Ok(dir)
}

/// Removes the drag folders that are more than an hour old.
pub fn sweep() {
    let Ok(list) = std::fs::read_dir(home()) else { return };
    let now = SystemTime::now();
    for e in list.flatten() {
        if !e.file_name().to_string_lossy().starts_with(PREFIX) {
            continue;
        }
        let old = e
            .metadata()
            .and_then(|m| m.modified())
            .ok()
            .and_then(|t| now.duration_since(t).ok())
            .is_some_and(|age| age > Duration::from_secs(3600));
        if old {
            let _ = std::fs::remove_dir_all(e.path());
        }
    }
}

/// What a drag folder holds at its top: the items that were dragged.
pub fn items(dir: &Path) -> Vec<PathBuf> {
    let mut out: Vec<PathBuf> =
        std::fs::read_dir(dir).map(|l| l.flatten().map(|e| e.path()).collect()).unwrap_or_default();
    out.sort();
    out
}

/// Runs the system's drag and drop with `paths` from the window `hwnd`, until the button is let go or Escape is
/// pressed. Answers whether something took the files. Must run on the window's own thread: it holds the thread in the
/// system's drag loop, which keeps the window drawn.
#[cfg(windows)]
pub fn drag(hwnd: *mut core::ffi::c_void, paths: &[PathBuf]) -> Result<bool, String> {
    use windows::Win32::Foundation::HWND;
    use windows::Win32::System::Com::IDataObject;
    use windows::Win32::System::Ole::{DROPEFFECT_COPY, DROPEFFECT_NONE, IDropSource};
    use windows::Win32::UI::Shell::Common::ITEMIDLIST;
    use windows::Win32::UI::Shell::{
        BHID_DataObject, ILFree, SHCreateShellItemArrayFromIDLists, SHDoDragDrop, SHParseDisplayName,
    };
    use windows::core::HSTRING;

    /// The shell's names for the items (ID lists), freed when they go.
    struct Ids(Vec<*mut ITEMIDLIST>);
    impl Drop for Ids {
        fn drop(&mut self) {
            for p in &self.0 {
                unsafe { ILFree(Some(*p)) };
            }
        }
    }

    if paths.is_empty() {
        return Ok(false);
    }
    let mut ids = Ids(Vec::with_capacity(paths.len()));
    for p in paths {
        let mut id: *mut ITEMIDLIST = std::ptr::null_mut();
        unsafe { SHParseDisplayName(&HSTRING::from(p.as_os_str()), None, &mut id, 0, None) }
            .map_err(|e| e.to_string())?;
        ids.0.push(id);
    }
    let list: Vec<*const ITEMIDLIST> = ids.0.iter().map(|p| *p as *const ITEMIDLIST).collect();
    let effect = unsafe {
        let items = SHCreateShellItemArrayFromIDLists(&list).map_err(|e| e.to_string())?;
        let data: IDataObject = items.BindToHandler(None, &BHID_DataObject).map_err(|e| e.to_string())?;
        // the files are copies made for this drag: they are only ever copied out, never moved
        SHDoDragDrop(Some(HWND(hwnd)), &data, None::<&IDropSource>, DROPEFFECT_COPY).map_err(|e| e.to_string())?
    };
    Ok(effect != DROPEFFECT_NONE)
}

#[cfg(target_os = "macos")]
pub use mac::drag;

#[cfg(target_os = "macos")]
mod mac {
    use std::cell::{Cell, RefCell};
    use std::path::PathBuf;

    use objc2::rc::Retained;
    use objc2::runtime::ProtocolObject;
    use objc2::{AnyThread, DefinedClass, MainThreadMarker, MainThreadOnly, define_class, msg_send};
    use objc2_app_kit::{
        NSDragOperation, NSDraggingContext, NSDraggingItem, NSDraggingSession, NSDraggingSource, NSEvent,
        NSEventModifierFlags, NSEventType, NSPasteboardWriting, NSWindow, NSWorkspace,
    };
    use objc2_foundation::{
        NSArray, NSObject, NSObjectProtocol, NSPoint, NSProcessInfo, NSRect, NSSize, NSString, NSURL,
    };

    /// Starts the system's drag and drop with `paths` from the window `ns_window` (its NSWindow), at the pointer, which
    /// the person is still holding down. Must run on the main thread. The drag goes on in the window's event loop after
    /// this returns; `done` is told whether something took the files once the session ends. When the button was let go
    /// while the files were being extracted, there is nothing to drag: `done` hears no at once.
    pub fn drag(
        ns_window: *mut core::ffi::c_void,
        paths: &[PathBuf],
        done: Box<dyn FnOnce(bool)>,
    ) -> Result<(), String> {
        let mtm = MainThreadMarker::new().ok_or("not on the main thread")?;
        // SAFETY: Tauri hands out the window's own NSWindow, alive while the window is
        let window = unsafe { (ns_window as *const NSWindow).as_ref() }.ok_or("no window")?;
        let view = window.contentView().ok_or("no view")?;
        if paths.is_empty() || NSEvent::pressedMouseButtons() & 1 == 0 {
            done(false);
            return Ok(());
        }
        let at_window = window.mouseLocationOutsideOfEventStream();
        let at = view.convertPoint_fromView(at_window, None);
        let side = 48.0;
        let items: Vec<Retained<NSDraggingItem>> = paths
            .iter()
            .enumerate()
            .map(|(i, p)| {
                let path = NSString::from_str(&p.to_string_lossy());
                let url = NSURL::fileURLWithPath(&path);
                let item = NSDraggingItem::initWithPasteboardWriter(
                    NSDraggingItem::alloc(),
                    ProtocolObject::<dyn NSPasteboardWriting>::from_ref(&*url),
                );
                // each file's own icon, a few points apart, centred on the pointer
                let icon = NSWorkspace::sharedWorkspace().iconForFile(&path);
                let shift = 6.0 * i.min(4) as f64;
                let origin = NSPoint::new(at.x - side / 2.0 + shift, at.y - side / 2.0 - shift);
                unsafe { item.setDraggingFrame_contents(NSRect::new(origin, NSSize::new(side, side)), Some(&icon)) };
                item
            })
            .collect();
        // the session starts from a drag of the button that is down now, where the pointer is
        let event = NSEvent::mouseEventWithType_location_modifierFlags_timestamp_windowNumber_context_eventNumber_clickCount_pressure(
            NSEventType::LeftMouseDragged,
            at_window,
            NSEventModifierFlags::empty(),
            NSProcessInfo::processInfo().systemUptime(),
            window.windowNumber(),
            None,
            0,
            1,
            1.0,
        )
        .ok_or("no event")?;
        let source = Source::new(mtm, done);
        let list = NSArray::from_retained_slice(&items);
        view.beginDraggingSessionWithItems_event_source(&list, &event, ProtocolObject::from_ref(&*source));
        // the session may not keep its source: the last one stays here until the next drag
        SOURCE.with(|s| *s.borrow_mut() = Some(source));
        Ok(())
    }

    thread_local! {
        static SOURCE: RefCell<Option<Retained<Source>>> = const { RefCell::new(None) };
    }

    /// Who is told how the session ended.
    struct Told(Cell<Option<Box<dyn FnOnce(bool)>>>);

    define_class!(
        // SAFETY: NSObject has no subclassing requirements, and Source has no Drop of its own.
        #[unsafe(super(NSObject))]
        #[thread_kind = MainThreadOnly]
        #[name = "DotAnyArchiveDragSource"]
        #[ivars = Told]
        struct Source;

        unsafe impl NSObjectProtocol for Source {}

        /// What answers the session: the files are only ever copied out (they are copies made for this drag), and its
        /// end says whether anything took them.
        unsafe impl NSDraggingSource for Source {
            #[unsafe(method(draggingSession:sourceOperationMaskForDraggingContext:))]
            fn mask(&self, _session: &NSDraggingSession, _context: NSDraggingContext) -> NSDragOperation {
                NSDragOperation::Copy
            }

            #[unsafe(method(draggingSession:endedAtPoint:operation:))]
            fn ended(&self, _session: &NSDraggingSession, _at: NSPoint, operation: NSDragOperation) {
                if let Some(done) = self.ivars().0.take() {
                    done(operation != NSDragOperation::None);
                }
            }
        }
    );

    impl Source {
        fn new(mtm: MainThreadMarker, done: Box<dyn FnOnce(bool)>) -> Retained<Self> {
            let this = Self::alloc(mtm).set_ivars(Told(Cell::new(Some(done))));
            unsafe { msg_send![super(this), init] }
        }
    }
}
