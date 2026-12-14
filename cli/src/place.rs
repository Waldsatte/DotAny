//! Where things go. New files go beside the original under a free name, by the converter's own rule (a hidden part
//! file, then a move that never replaces anything). Pictures to look at, and a job's working files, go in DotAny's
//! folder among the system's temporary files, never beside the original.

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
    let stamp = meta.modified().ok().and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok()).map_or(0, |d| d.as_nanos());
    let key = format!("{}|{}|{}", full.display(), meta.len(), stamp);
    let stem: String = dotany_convert::parts::stem_of(file).chars()
        .filter(|c| !"<>:\"/\\|?*()[]".contains(*c))
        .map(|c| if c.is_whitespace() { '-' } else { c })
        .take(40)
        .collect();
    let dir = temp_root().join("look").join(format!("{stem}-{:08x}", fnv(key.as_bytes()) as u32));
    std::fs::create_dir_all(&dir).map_err(|_| Fail::at(file, What::Failed("couldn't make a temporary folder".into())))?;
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
        std::fs::create_dir_all(&dir).map_err(|_| Fail::usage("Couldn't make a temporary folder. Check there is free space on the system drive, then try again."))?;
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
        let mut src = std::fs::File::open(from).map_err(|_| Fail::at(original, What::Failed("a made file went missing".into())))?;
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
