//! Where things go. New files go beside the original under a free name, by the converter's own rule (a hidden part
//! file, then a move that never replaces anything). An edit takes the original's own place, once the original has gone
//! to the Recycle Bin (the Trash on macOS), so the previous version can always be put back. Pictures to look at, and a
//! job's working files, go in DotAny's folder among the system's temporary files, never beside the original.

use crate::fail::{Fail, What, from_reason};
use dotany_convert::parts::Outputs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

static SEQ: AtomicU64 = AtomicU64::new(0);

/// FNV-1a: a short name that is the same for the same file on every run (std's hasher may change between builds).
fn fnv(bytes: &[u8]) -> u64 {
    bytes.iter().fold(0xcbf29ce484222325u64, |h, b| (h ^ *b as u64).wrapping_mul(0x100000001b3))
}

fn temp_root() -> PathBuf {
    std::env::temp_dir().join("DotAny")
}

/// The folder a file's pictures go in: the same for the same file, a new one once the file changes.
pub fn look_dir(file: &Path) -> Result<PathBuf, Fail> {
    let full = std::path::absolute(file).unwrap_or_else(|_| file.to_path_buf());
    let meta = std::fs::metadata(file).map_err(|_| Fail::at(file, What::Missing))?;
    let stamp =
        meta.modified().ok().and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok()).map_or(0, |d| d.as_nanos());
    let key = format!("{}|{}|{}", full.display(), meta.len(), stamp);
    let stem: String = dotany_convert::parts::stem_of(file)
        .chars()
        .filter(|c| !"<>:\"/\\|?*()[]".contains(*c))
        .map(|c| if c.is_whitespace() { '-' } else { c })
        .take(40)
        .collect();
    let dir = temp_root().join("look").join(format!("{stem}-{:08x}", fnv(key.as_bytes()) as u32));
    std::fs::create_dir_all(&dir)
        .map_err(|_| Fail::at(file, What::Failed("couldn't make a temporary folder".into())))?;
    Ok(dir)
}

/// A folder of our own for one piece of work, gone when dropped.
pub struct Work {
    pub dir: PathBuf,
}

impl Work {
    pub fn new() -> Result<Work, Fail> {
        let n = SEQ.fetch_add(1, Ordering::Relaxed);
        let dir = temp_root().join("work").join(format!("{}-{n}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).map_err(|_| {
            Fail::usage(
                "Couldn't make a temporary folder. Check there is free space on the system drive, then try again.",
            )
        })?;
        Ok(Work { dir })
    }

    /// The same, made beside `near` so what is made in it can be moved, not copied, beside the original. Hidden, and
    /// gone when dropped.
    pub fn beside(near: &Path) -> Result<Work, Fail> {
        let parent = near.parent().filter(|p| !p.as_os_str().is_empty()).unwrap_or(Path::new("."));
        let n = SEQ.fetch_add(1, Ordering::Relaxed);
        let dir = parent.join(format!(".~dotany-{}-{n}.part", std::process::id()));
        std::fs::create_dir(&dir).map_err(|_| Fail::at(near, What::Unwritable))?;
        hide(&dir);
        Ok(Work { dir })
    }
}

impl Drop for Work {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.dir);
    }
}

#[cfg(windows)]
fn hide(p: &Path) {
    use std::os::windows::ffi::OsStrExt;
    let wide: Vec<u16> = p.as_os_str().encode_wide().chain(Some(0)).collect();
    // FILE_ATTRIBUTE_HIDDEN
    unsafe {
        windows::Win32::Storage::FileSystem::SetFileAttributesW(
            windows::core::PCWSTR(wide.as_ptr()),
            windows::Win32::Storage::FileSystem::FILE_ATTRIBUTE_HIDDEN,
        )
        .ok();
    }
}

#[cfg(not(windows))]
fn hide(_: &Path) {}

/// Files made elsewhere, put beside `original` under free names. `named`: each file's name without its extension
/// (`None` takes the original's), and its extension.
pub fn keep_beside(original: &Path, made: &[(PathBuf, Option<String>, String)]) -> Result<Vec<PathBuf>, Fail> {
    let mut out = Outputs::new(original);
    for (from, stem, ext) in made {
        let stem = stem.clone().unwrap_or_else(|| out.stem().to_string());
        let mut f = out.file_named(&stem, ext).map_err(|r| from_reason(original, &r))?;
        let mut src = std::fs::File::open(from)
            .map_err(|_| Fail::at(original, What::Failed("a made file went missing".into())))?;
        std::io::copy(&mut src, &mut f).map_err(|_| Fail::at(original, What::Unwritable))?;
    }
    Ok(out.commit())
}

/// A folder made in a `Work::beside` folder, moved beside `original` under `name`, or a free name if that is taken.
pub fn move_dir_beside(original: &Path, made: &Path, name: &str) -> Result<PathBuf, Fail> {
    let parent = original.parent().filter(|p| !p.as_os_str().is_empty()).unwrap_or(Path::new("."));
    for n in 1..10_000 {
        let candidate = if n == 1 { parent.join(name) } else { parent.join(format!("{name} ({n})")) };
        if candidate.exists() {
            continue;
        }
        match std::fs::rename(made, &candidate) {
            Ok(()) => return Ok(candidate),
            Err(_) if candidate.exists() => continue,
            Err(_) => return Err(Fail::at(original, What::Unwritable)),
        }
    }
    Err(Fail::at(original, What::Unwritable))
}

/// An edited file taking the original's place. `made` is in a `Work::beside` folder, so on the original's drive and
/// moved, not copied. The original goes to the Recycle Bin first and only if the bin will keep it: a drive without one
/// (a network share), a bin that deletes outright, or a file larger than the bin allows would lose the previous
/// version, so then nothing changes.
pub fn replace_original(original: &Path, made: &Path) -> Result<(), Fail> {
    let meta = std::fs::metadata(original).map_err(|_| Fail::at(original, What::Missing))?;
    if meta.permissions().readonly() {
        return Err(Fail::at(
            original,
            What::Edit(
                "The file is read-only, so it wasn't changed. Clear its read-only setting, then try again.".into(),
            ),
        ));
    }
    // a program that holds the file open for itself (Word, Excel) refuses a writer; find out before anything moves
    if std::fs::OpenOptions::new().write(true).open(original).is_err() {
        return Err(Fail::at(original, What::InUse));
    }
    if !trash::keeps(original, meta.len()) {
        return Err(Fail::at(original, What::NoTrash));
    }
    trash::put(original).map_err(|_| Fail::at(original, What::InUse))?;
    if std::fs::rename(made, original).is_ok() {
        return Ok(());
    }
    // the original is already in the bin and its name could not be taken: keep the edit under a free name instead
    let bin = if cfg!(target_os = "macos") { "the Trash" } else { "the Recycle Bin" };
    let stem = dotany_convert::parts::stem_of(original);
    let ext = original.extension().map(|e| format!(".{}", e.to_string_lossy())).unwrap_or_default();
    let parent = original.parent().filter(|p| !p.as_os_str().is_empty()).unwrap_or(Path::new("."));
    for n in 2..10_000 {
        let candidate = parent.join(format!("{stem} ({n}){ext}"));
        if !candidate.exists() && std::fs::rename(made, &candidate).is_ok() {
            return Err(Fail::at(
                original,
                What::Swap(format!(
                    "The previous version is in {bin}, but the edited file couldn't take its name, so it was saved as {}.",
                    candidate.display()
                )),
            ));
        }
    }
    Err(Fail::at(
        original,
        What::Swap(format!(
            "The previous version is in {bin}, and the edited file couldn't be saved beside it. Put the previous version \
         back from {bin}."
        )),
    ))
}

/// The Recycle Bin: whether it will keep a file, and putting one there.
#[cfg(windows)]
mod trash {
    use std::os::windows::ffi::OsStrExt;
    use std::path::Path;
    use windows::Win32::Storage::FileSystem::{
        GetDiskFreeSpaceExW, GetVolumeNameForVolumeMountPointW, GetVolumePathNameW,
    };
    use windows::Win32::System::Registry::{HKEY_CURRENT_USER, RRF_RT_REG_DWORD, RegGetValueW};
    use windows::Win32::UI::Shell::{
        FO_DELETE, FOF_ALLOWUNDO, FOF_NOCONFIRMATION, FOF_NOERRORUI, FOF_SILENT, SHFILEOPSTRUCTW, SHFileOperationW,
        SHQUERYRBINFO, SHQueryRecycleBinW,
    };
    use windows::core::{HSTRING, PCWSTR};

    fn wide(p: &Path) -> Vec<u16> {
        p.as_os_str().encode_wide().chain(Some(0)).collect()
    }

    fn until_nul(w: &[u16]) -> String {
        String::from_utf16_lossy(&w[..w.iter().position(|&c| c == 0).unwrap_or(w.len())])
    }

    /// A number Explorer keeps for the bin of one drive (`NukeOnDelete`, `MaxCapacity` in MB), when it has written it.
    fn setting(volume: &str, name: &str) -> Option<u32> {
        let key =
            HSTRING::from(format!(r"Software\Microsoft\Windows\CurrentVersion\Explorer\BitBucket\Volume\{volume}"));
        let name = HSTRING::from(name);
        let mut v = 0u32;
        let mut size = std::mem::size_of::<u32>() as u32;
        let r = unsafe {
            RegGetValueW(
                HKEY_CURRENT_USER,
                &key,
                &name,
                RRF_RT_REG_DWORD,
                None,
                Some(&mut v as *mut u32 as *mut _),
                Some(&mut size),
            )
        };
        r.is_ok().then_some(v)
    }

    /// Whether the bin of `file`'s drive keeps a file of `size` bytes. Deleting with undo allowed and no questions asked
    /// destroys a file the bin can't take instead of keeping it, so that is ruled out here: no bin (network shares), a
    /// bin set to delete outright, or a file over its largest size (5% of the drive until Explorer has written one).
    pub fn keeps(file: &Path, size: u64) -> bool {
        let w = wide(file);
        let mut root = [0u16; 1024];
        if unsafe { GetVolumePathNameW(PCWSTR(w.as_ptr()), &mut root) }.is_err() {
            return false;
        }
        let mut info = SHQUERYRBINFO { cbSize: std::mem::size_of::<SHQUERYRBINFO>() as u32, ..Default::default() };
        if unsafe { SHQueryRecycleBinW(PCWSTR(root.as_ptr()), &mut info) }.is_err() {
            return false;
        }
        let mut vol = [0u16; 64];
        let guid = match unsafe { GetVolumeNameForVolumeMountPointW(PCWSTR(root.as_ptr()), &mut vol) } {
            // \\?\Volume{…}\ : Explorer files the bin's settings under the braces
            Ok(()) => {
                let v = until_nul(&vol);
                match (v.find('{'), v.find('}')) {
                    (Some(a), Some(b)) if b > a => v[a..=b].to_string(),
                    _ => String::new(),
                }
            }
            Err(_) => String::new(),
        };
        if !guid.is_empty() && setting(&guid, "NukeOnDelete") == Some(1) {
            return false;
        }
        let most = match (!guid.is_empty()).then(|| setting(&guid, "MaxCapacity")).flatten() {
            Some(mb) => mb as u64 * 1024 * 1024,
            None => {
                let mut total = 0u64;
                if unsafe { GetDiskFreeSpaceExW(PCWSTR(root.as_ptr()), None, Some(&mut total), None) }.is_err() {
                    return false;
                }
                total / 20
            }
        };
        size <= most
    }

    pub fn put(file: &Path) -> Result<(), ()> {
        // the shell takes a list of paths, each ended by a nul and the list by another
        let mut from = wide(&std::path::absolute(file).unwrap_or_else(|_| file.to_path_buf()));
        from.push(0);
        let mut op = SHFILEOPSTRUCTW {
            wFunc: FO_DELETE,
            pFrom: PCWSTR(from.as_ptr()),
            fFlags: (FOF_ALLOWUNDO.0 | FOF_NOCONFIRMATION.0 | FOF_SILENT.0 | FOF_NOERRORUI.0) as u16,
            ..Default::default()
        };
        let r = unsafe { SHFileOperationW(&mut op) };
        if r == 0 && !op.fAnyOperationsAborted.as_bool() && !file.exists() { Ok(()) } else { Err(()) }
    }
}

/// The Trash: `trashItemAtURL` says itself when a drive has none, so nothing is ruled out beforehand.
#[cfg(target_os = "macos")]
mod trash {
    use objc2::msg_send;
    use objc2::rc::Retained;
    use objc2::runtime::{AnyClass, AnyObject, Bool};
    use objc2_foundation::{NSString, NSURL};
    use std::path::Path;

    pub fn keeps(_file: &Path, _size: u64) -> bool {
        true
    }

    pub fn put(file: &Path) -> Result<(), ()> {
        let full = std::path::absolute(file).unwrap_or_else(|_| file.to_path_buf());
        let class = AnyClass::get(c"NSFileManager").ok_or(())?;
        let ok: Bool = unsafe {
            let manager: Retained<AnyObject> = msg_send![class, defaultManager];
            let url = NSURL::fileURLWithPath(&NSString::from_str(&full.to_string_lossy()));
            msg_send![
                &*manager,
                trashItemAtURL: &*url,
                resultingItemURL: std::ptr::null_mut::<*mut AnyObject>(),
                error: std::ptr::null_mut::<*mut AnyObject>()
            ]
        };
        if ok.as_bool() && !file.exists() { Ok(()) } else { Err(()) }
    }
}

/// Elsewhere there is no bin this program knows how to use, so nothing is replaced.
#[cfg(not(any(windows, target_os = "macos")))]
mod trash {
    use std::path::Path;

    pub fn keeps(_file: &Path, _size: u64) -> bool {
        false
    }

    pub fn put(_file: &Path) -> Result<(), ()> {
        Err(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn scratch(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("dotany-cli-test-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        d
    }

    #[test]
    fn a_made_file_never_replaces_one_already_there() {
        let d = scratch("beside");
        let original = d.join("report.docx");
        std::fs::write(&original, b"x").unwrap();
        std::fs::write(d.join("report.pdf"), b"old").unwrap();
        let made = d.join("made.bin");
        std::fs::write(&made, b"new").unwrap();
        let out = keep_beside(&original, &[(made, None, "pdf".into())]).unwrap();
        assert_eq!(out, vec![d.join("report (2).pdf")]);
        assert_eq!(std::fs::read(d.join("report.pdf")).unwrap(), b"old");
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn a_folder_takes_the_next_free_name() {
        let d = scratch("dir");
        let original = d.join("photos.zip");
        std::fs::write(&original, b"x").unwrap();
        std::fs::create_dir(d.join("photos")).unwrap();
        let w = Work::beside(&original).unwrap();
        let made = w.dir.join("photos");
        std::fs::create_dir(&made).unwrap();
        assert_eq!(move_dir_beside(&original, &made, "photos").unwrap(), d.join("photos (2)"));
        drop(w);
        let _ = std::fs::remove_dir_all(&d);
    }

    #[test]
    fn the_same_file_looks_into_the_same_folder() {
        let d = scratch("look");
        let f = d.join("a.png");
        std::fs::write(&f, b"x").unwrap();
        assert_eq!(look_dir(&f).unwrap(), look_dir(&f).unwrap());
        let _ = std::fs::remove_dir_all(&d);
    }
}
