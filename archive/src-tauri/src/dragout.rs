//! Dragging entries out of the window onto the desktop or into a folder. What is dragged is extracted first, into a
//! temporary folder of its own (with the archive's "came from the internet" mark, as any extraction), and those files
//! are then handed to the system's own drag and drop: on Windows the shell's data object for them, the one Explorer
//! makes when its own files are dragged, so every program that takes dropped files takes them, and the shell draws the
//! picture under the pointer. The drop target copies them from there.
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
