//! A chemical structure in a Word file, drawn in DotAny Molecule and put back. Each hand-off gets a folder of its own in
//! the system's temporary folder; Text writes the drawing and `hand-off.json` there and starts Molecule on the drawing.
//! When the person puts it back, Molecule writes, in this order, `结构式-new.cdx`, `结构式-new.png`, `结构式-new.json`
//! (`{"width": points, "height": points}`) and last an empty `done`, then closes. Text looks for `done` while the
//! window that asked is open, reads the three files, removes the folder and tells the page (`structure-back`).

use dotany_base::platform;
use serde::Serialize;
use std::fs;
use std::hash::{BuildHasher, Hasher};
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime};
use tauri::{AppHandle, Emitter, Manager};

/// Molecule's program, beside Text's.
const MOLECULE: &str = "dotany-molecule";
/// The folder in the system's temporary folder that holds every hand-off.
const FOLDER: &str = "DotAny Structures";
/// How often a hand-off's folder is looked at.
const EVERY: Duration = Duration::from_millis(400);
/// A hand-off older than this is one nobody will put back: its folder goes when the next one starts.
const STALE: Duration = Duration::from_secs(7 * 24 * 3600);
/// The largest drawing or picture read back.
const LARGEST: u64 = 64 << 20;
/// An empty drawing, for a new structure.
const EMPTY: &str = r#"<?xml version="1.0" encoding="UTF-8"?><CDXML><page id="1"/></CDXML>"#;

/// What the page is told when a structure comes back: the key `start` gave it, the drawing (CDX, base64), its picture
/// (a PNG data URL) and its size in points.
#[derive(Serialize, Clone)]
struct Back {
    key: String,
    data: String,
    src: String,
    width: f64,
    height: f64,
}

/// Molecule beside Text, where it is installed; Word files embed ChemDraw objects only on Windows.
pub fn molecule() -> Option<PathBuf> {
    if cfg!(windows) { platform::sibling_tool(MOLECULE) } else { None }
}

/// Hands a drawing to Molecule: `cdx` is the structure to edit, none a new one. `from` is the document's name, which
/// Molecule shows. Returns the hand-off's key, which the page gets back with the structure; "missing" when Molecule is
/// not installed.
pub fn start(app: &AppHandle, label: &str, cdx: Option<Vec<u8>>, from: &str) -> Result<String, String> {
    let tool = molecule().ok_or("missing")?;
    let root = std::env::temp_dir().join(FOLDER);
    sweep(&root);
    let key = fresh_key();
    let dir = root.join(&key);
    fs::create_dir_all(&dir).map_err(|e| e.to_string())?;
    let written = (|| {
        let note = serde_json::to_vec(&serde_json::json!({ "from": from })).map_err(|e| e.to_string())?;
        fs::write(dir.join("hand-off.json"), note).map_err(|e| e.to_string())?;
        let drawing = match &cdx {
            Some(bytes) => {
                let file = dir.join("结构式.cdx");
                fs::write(&file, bytes).map_err(|e| e.to_string())?;
                file
            }
            None => {
                let file = dir.join("结构式.cdxml");
                fs::write(&file, EMPTY).map_err(|e| e.to_string())?;
                file
            }
        };
        if platform::launch(&tool, &drawing) { Ok(()) } else { Err("Molecule could not start".to_string()) }
    })();
    if let Err(e) = written {
        let _ = fs::remove_dir_all(&dir);
        return Err(e);
    }
    watch(app.clone(), label.to_string(), key.clone(), dir);
    Ok(key)
}

/// A name no other hand-off has: the time and the process's random hash seed, in hex.
fn fresh_key() -> String {
    let mut h = std::collections::hash_map::RandomState::new().build_hasher();
    let now = SystemTime::now().duration_since(SystemTime::UNIX_EPOCH).unwrap_or_default();
    h.write_u128(now.as_nanos());
    h.write_u32(std::process::id());
    format!("{:016x}", h.finish())
}

/// Removes the hand-offs nobody put back.
fn sweep(root: &Path) {
    let Ok(entries) = fs::read_dir(root) else { return };
    for e in entries.flatten() {
        let old =
            e.metadata().and_then(|m| m.modified()).ok().and_then(|t| t.elapsed().ok()).is_some_and(|age| age > STALE);
        if old && e.path().is_dir() {
            let _ = fs::remove_dir_all(e.path());
        }
    }
}

/// Looks for `done` while the window is open and the folder is there.
fn watch(app: AppHandle, label: String, key: String, dir: PathBuf) {
    std::thread::spawn(move || {
        loop {
            std::thread::sleep(EVERY);
            if app.get_webview_window(&label).is_none() || !dir.is_dir() {
                return;
            }
            if !dir.join("done").is_file() {
                continue;
            }
            let back = read_back(&dir, &key);
            let _ = fs::remove_dir_all(&dir);
            if let Some(back) = back {
                let _ = app.emit_to(label.as_str(), "structure-back", back);
            }
            return;
        }
    });
}

fn read_capped(path: &Path) -> Option<Vec<u8>> {
    if fs::metadata(path).ok()?.len() > LARGEST {
        return None;
    }
    fs::read(path).ok()
}

/// The structure Molecule put back, or none when a file is missing or isn't what it should be.
fn read_back(dir: &Path, key: &str) -> Option<Back> {
    let cdx = read_capped(&dir.join("结构式-new.cdx")).filter(|b| !b.is_empty())?;
    let png = read_capped(&dir.join("结构式-new.png")).filter(|b| b.starts_with(b"\x89PNG\r\n\x1a\n"))?;
    let size: serde_json::Value = serde_json::from_slice(&read_capped(&dir.join("结构式-new.json"))?).ok()?;
    let width = size.get("width")?.as_f64()?;
    let height = size.get("height")?.as_f64()?;
    if !(width.is_finite() && height.is_finite() && width > 0.0 && height > 0.0) {
        return None;
    }
    Some(Back {
        key: key.to_string(),
        data: crate::app::base64(&cdx),
        src: format!("data:image/png;base64,{}", crate::app::base64(&png)),
        width,
        height,
    })
}

/// Standard base64 back into bytes; none for anything else.
pub fn base64_decode(text: &str) -> Option<Vec<u8>> {
    let value = |c: u8| -> Option<u32> {
        Some(match c {
            b'A'..=b'Z' => c - b'A',
            b'a'..=b'z' => c - b'a' + 26,
            b'0'..=b'9' => c - b'0' + 52,
            b'+' => 62,
            b'/' => 63,
            _ => return None,
        } as u32)
    };
    let text = text.trim_end_matches('=').as_bytes();
    if text.len() % 4 == 1 {
        return None;
    }
    let mut out = Vec::with_capacity(text.len() * 3 / 4);
    for chunk in text.chunks(4) {
        let mut n = 0u32;
        for (i, c) in chunk.iter().enumerate() {
            n |= value(*c)? << (18 - 6 * i);
        }
        out.extend_from_slice(&n.to_be_bytes()[1..chunk.len()]);
    }
    Some(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn base64_goes_both_ways() {
        for bytes in [&b""[..], b"a", b"ab", b"abc", b"abcd", b"VjCD0100\x00\xff\x10"] {
            assert_eq!(base64_decode(&crate::app::base64(bytes)).unwrap(), bytes);
        }
        assert!(base64_decode("a").is_none());
        assert!(base64_decode("ab!c").is_none());
    }

    #[test]
    fn a_structure_comes_back_only_whole() {
        let dir = std::env::temp_dir().join(format!("dotany-structure-test-{}", fresh_key()));
        fs::create_dir_all(&dir).unwrap();
        fs::write(dir.join("结构式-new.cdx"), b"VjCD0100").unwrap();
        assert!(read_back(&dir, "k").is_none(), "no picture yet");
        fs::write(dir.join("结构式-new.png"), b"\x89PNG\r\n\x1a\nrest").unwrap();
        fs::write(dir.join("结构式-new.json"), br#"{"width": 120.5, "height": 0}"#).unwrap();
        assert!(read_back(&dir, "k").is_none(), "no size a page holds");
        fs::write(dir.join("结构式-new.json"), br#"{"width": 120.5, "height": 80}"#).unwrap();
        let back = read_back(&dir, "k").unwrap();
        assert_eq!((back.key.as_str(), back.width, back.height), ("k", 120.5, 80.0));
        assert_eq!(base64_decode(&back.data).unwrap(), b"VjCD0100");
        assert!(back.src.starts_with("data:image/png;base64,iVBORw0KGg"));
        fs::remove_dir_all(&dir).unwrap();
    }
}
