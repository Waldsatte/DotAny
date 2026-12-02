//! DotAny for phones: one app that opens a file in the look of its kind. The pages under `src/` do the showing; this side
//! writes what a page changed back into the file. Files arrive from the system (open with, share, the file picker) through
//! the Android side, which copies each one into the app's own folder first, so every path here is a plain file path.

use std::fs;
use std::path::PathBuf;

mod pdf;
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

/// Writes text into a file the app owns, through a temporary file so a cut-off write never leaves half a file.
#[tauri::command]
fn write_text(path: String, text: String) -> Result<(), String> {
    write_all(&path, text.as_bytes())
}

/// The same for bytes: an edited picture, a file taken out of an archive. The page sends them base64-encoded.
#[tauri::command]
fn write_base64(path: String, data: String) -> Result<(), String> {
    let bytes = decode_base64(&data).ok_or("not base64")?;
    write_all(&path, &bytes)
}

/// Renames a file the app owns inside its own folder; returns the new path.
#[tauri::command]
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
#[tauri::command]
fn delete_file(path: String) -> Result<(), String> {
    fs::remove_file(path).map_err(|e| e.to_string())
}

/// A new, empty Markdown file in the app's folder, named 未命名.md, 未命名 2.md and so on.
#[tauri::command]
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
#[tauri::command]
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

fn write_all(path: &str, bytes: &[u8]) -> Result<(), String> {
    let p = PathBuf::from(path);
    // a file taken out of an archive lands in a folder of its own, which may not exist yet
    if let Some(dir) = p.parent() {
        fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    }
    let tmp = p.with_extension("dotany-tmp");
    fs::write(&tmp, bytes).map_err(|e| e.to_string())?;
    fs::rename(&tmp, &p).map_err(|e| e.to_string())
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
        .invoke_handler(tauri::generate_handler![write_text, write_base64, rename_file, delete_file, new_document, file_info, pdf::pdf_save, word::word_open, word::word_save])
        .run(tauri::generate_context!())
        .expect("error while running DotAny");
}
