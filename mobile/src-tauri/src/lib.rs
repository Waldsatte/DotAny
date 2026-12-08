//! DotAny for phones: one app that opens a file in the look of its kind. The pages under `src/` do the showing; this side
//! writes what a page changed back into the file, reads the archives a page can't read by itself, cuts films without
//! encoding them again, and makes a PDF of pictures. Files arrive from the system (open with, share, the file picker) through the Android
//! side, which copies each one into the app's own folder first, so every path here is a plain file path.

use std::fs;
use std::io::Write;
use std::path::PathBuf;

mod archive;
mod pdf;
mod pictures;
mod word;
// The PDF tool's writer and what it uses, the same files as the desktop's
#[path = "../../../pdf/src-tauri/src/embed.rs"]
#[allow(dead_code)]
mod embed;
#[path = "../../../pdf/src-tauri/src/fontnames.rs"]
#[allow(dead_code)]
mod fontnames;
#[path = "../../../pdf/src-tauri/src/geom.rs"]
#[allow(dead_code)]
mod geom;
#[path = "../../../pdf/src-tauri/src/save.rs"]
#[allow(dead_code)]
mod save;
#[path = "../../../pdf/src-tauri/src/shrink.rs"]
#[allow(dead_code)]
mod shrink;
#[path = "../../../pdf/src-tauri/src/textcut.rs"]
#[allow(dead_code)]
mod textcut;
// Video's reading of MP4 and MKV and its lossless cut, the same files as the desktop's; film.rs asks them
mod film;
#[path = "../../../video/src-tauri/src/formats.rs"]
#[allow(dead_code)]
mod formats;
#[path = "../../../video/src-tauri/src/media.rs"]
#[allow(dead_code)]
mod media;
#[path = "../../../video/src-tauri/src/mkv.rs"]
#[allow(dead_code)]
mod mkv;
#[path = "../../../video/src-tauri/src/mp4.rs"]
#[allow(dead_code)]
mod mp4;

// Every command runs off the main thread (`async`), so a large file being written never holds up the screen.

/// Writes text into a file the app owns, through a temporary file so a cut-off write never leaves half a file.
#[tauri::command(async)]
fn write_text(path: String, text: String) -> Result<(), String> {
    write_all(&path, text.as_bytes())
}

/// The same for bytes (an edited picture, a file taken out of an archive), sent a part at a time, base64-encoded: on
/// Android the bridge carries only text, and one large string would be held several times over on the way. The first
/// part starts a temporary file beside the target, each part is added to it, and the last puts it in the target's place.
#[tauri::command(async)]
fn write_part(path: String, data: String, first: bool, last: bool) -> Result<(), String> {
    let bytes = decode_base64(&data).ok_or("not base64")?;
    let tmp = temp_of(&path);
    let result = (|| -> std::io::Result<()> {
        if first {
            if let Some(dir) = PathBuf::from(&path).parent() {
                fs::create_dir_all(dir)?;
            }
        }
        let mut f = fs::OpenOptions::new().create(true).write(true).append(!first).truncate(first).open(&tmp)?;
        f.write_all(&bytes)?;
        if last {
            f.sync_all()?;
            drop(f);
            fs::rename(&tmp, &path)?;
        }
        Ok(())
    })();
    if result.is_err() {
        let _ = fs::remove_file(&tmp);
    }
    result.map_err(|e| e.to_string())
}

/// Renames a file the app owns inside its own folder; returns the new path.
#[tauri::command(async)]
fn rename_file(path: String, name: String) -> Result<String, String> {
    if name.is_empty() || name.contains(['/', '\\']) {
        return Err("bad name".into());
    }
    let from = PathBuf::from(&path);
    let to = from.with_file_name(&name);
    if to.exists() {
        return Err("exists".into());
    }
    fs::rename(&from, &to).map_err(|e| e.to_string())?;
    Ok(to.to_string_lossy().into_owned())
}

/// Removes a file the app owns.
#[tauri::command(async)]
fn delete_file(path: String) -> Result<(), String> {
    fs::remove_file(path).map_err(|e| e.to_string())
}

/// A new, empty Markdown file in the app's folder, named 未命名.md, 未命名 2.md and so on.
#[tauri::command(async)]
fn new_document(dir: String) -> Result<String, String> {
    let dir = PathBuf::from(dir);
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let mut n = 1;
    loop {
        let name = if n == 1 { "未命名.md".to_string() } else { format!("未命名 {n}.md") };
        let p = dir.join(name);
        if !p.exists() {
            fs::write(&p, b"").map_err(|e| e.to_string())?;
            return Ok(p.to_string_lossy().into_owned());
        }
        n += 1;
    }
}

/// Size and time of a file, for the recent list and the file card.
#[tauri::command(async)]
fn file_info(path: String) -> Result<serde_json::Value, String> {
    let m = fs::metadata(&path).map_err(|e| e.to_string())?;
    let modified = m
        .modified()
        .ok()
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0);
    Ok(serde_json::json!({ "size": m.len(), "modified": modified }))
}

/// Deletes the files under the given folders that were last changed longer ago than `older_ms` and are not in `keep`,
/// then the folders that are left empty (never the given folders themselves). Paths are compared after resolving
/// links, because the same file can be reached by two spellings of one path (on iPhone, /var and /private/var).
#[tauri::command(async)]
fn sweep(dirs: Vec<String>, keep: Vec<String>, older_ms: u64) -> Result<u32, String> {
    let keep: std::collections::HashSet<PathBuf> = keep.iter().filter_map(|p| fs::canonicalize(p).ok()).collect();
    let cutoff = std::time::SystemTime::now()
        .checked_sub(std::time::Duration::from_millis(older_ms))
        .ok_or("bad age")?;
    let mut removed = 0;
    for dir in dirs {
        let dir = PathBuf::from(dir);
        if dir.is_dir() {
            sweep_in(&dir, &keep, cutoff, &mut removed);
        }
    }
    Ok(removed)
}

// returns whether the folder is empty afterwards
fn sweep_in(dir: &std::path::Path, keep: &std::collections::HashSet<PathBuf>, cutoff: std::time::SystemTime, removed: &mut u32) -> bool {
    let Ok(entries) = fs::read_dir(dir) else { return false };
    let mut empty = true;
    for entry in entries.flatten() {
        let path = entry.path();
        // a link is never followed: only what is really inside these folders is touched
        let Ok(meta) = fs::symlink_metadata(&path) else { empty = false; continue };
        if meta.is_dir() {
            if sweep_in(&path, keep, cutoff, removed) && fs::remove_dir(&path).is_ok() {
                continue;
            }
            empty = false;
            continue;
        }
        let old = meta.modified().map(|t| t < cutoff).unwrap_or(false);
        let held = fs::canonicalize(&path).map(|p| keep.contains(&p)).unwrap_or(true);
        if old && !held && meta.is_file() && fs::remove_file(&path).is_ok() {
            *removed += 1;
        } else {
            empty = false;
        }
    }
    empty
}

fn write_all(path: &str, bytes: &[u8]) -> Result<(), String> {
    let p = PathBuf::from(path);
    // a file taken out of an archive lands in a folder of its own, which may not exist yet
    if let Some(dir) = p.parent() {
        fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    }
    let tmp = temp_of(path);
    let result = (|| -> std::io::Result<()> {
        let mut f = fs::File::create(&tmp)?;
        f.write_all(bytes)?;
        f.sync_all()?;
        drop(f);
        fs::rename(&tmp, &p)
    })();
    if result.is_err() {
        let _ = fs::remove_file(&tmp);
    }
    result.map_err(|e| e.to_string())
}

// the temporary file beside a target: its whole name with a suffix, so a.txt and a.md never share one
fn temp_of(path: &str) -> PathBuf {
    PathBuf::from(format!("{path}.dotany-tmp"))
}

fn decode_base64(s: &str) -> Option<Vec<u8>> {
    const T: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut map = [255u8; 256];
    for (i, c) in T.iter().enumerate() {
        map[*c as usize] = i as u8;
    }
    let mut out = Vec::with_capacity(s.len() * 3 / 4);
    let (mut acc, mut bits) = (0u32, 0u32);
    for c in s.bytes() {
        if c == b'=' || c.is_ascii_whitespace() {
            continue;
        }
        let v = map[c as usize];
        if v == 255 {
            return None;
        }
        acc = (acc << 6) | v as u32;
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            out.push((acc >> bits) as u8);
        }
    }
    Some(out)
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dotany::init())
        .invoke_handler(tauri::generate_handler![write_text, write_part, rename_file, delete_file, new_document, file_info, sweep, pdf::pdf_save, word::word_open, word::word_save, archive::archive_list, archive::archive_extract, archive::archive_stop, film::film_facts, film::film_trim, pictures::pictures_pdf])
        .run(tauri::generate_context!())
        .expect("error while running DotAny");
}
