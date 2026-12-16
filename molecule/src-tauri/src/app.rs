//! The Tauri side of DotAny Molecule: what makes this tool itself, reading a structure file's bytes for the page, and
//! writing what the page made. Reading and writing the formats themselves happens in the page (`src/molecules.js`);
//! everything else is dotany-base. Molecule keeps a file per window (`dotany_base::builder_per_window`): on the Mac one
//! program shows each structure in a window of its own, each drawn by its own page; on Windows each structure is a
//! program of its own, with one window.

use dotany_base::RunFamily;
use dotany_base::atomic::{WriteFailure, atomic_write};
use dotany_base::{FileWindows, Tool, file_name};
use serde::Serialize;
use std::fs;
use std::path::{Path, PathBuf};
use tauri::ipc::{InvokeBody, Request, Response};
use tauri::{AppHandle, Manager, WebviewWindow};

fn any_bytes(_: &Path) -> bool {
    true
}

/// Molecule keeps nothing of a window's file on this side: the page holds the structure, so there is nothing to drop
/// when a file closes or a window goes.
fn forget(_: &AppHandle, _: &str) {}

/// Molecule keeps a file per window and says so in `FileWindows` (`forget`); this is never called.
fn nothing(_: &AppHandle) {}

/// The structure formats, by extension, with ChemDraw's drawings (`cdx`, `cdxml`) last. Each may also come gzipped, as
/// the Protein Data Bank serves them (`1abc.cif.gz`).
const STRUCTURES: &[&str] = &["pdb", "ent", "pdbqt", "cif", "mmcif", "sdf", "sd", "mol", "mol2", "xyz", "cdx", "cdxml"];

pub static TOOL: Tool = Tool {
    name: "DotAny Molecule",
    folder: "Molecule",
    data_env: "DOTANY_MOLECULE_DATA",
    user_dir: "Documents",
    opens_files: true,
    // the family looks only at what follows the last dot, so a gzipped structure (`1abc.cif.gz`) is let through as
    // "gz"; `read_molecule` then asks for a structure extension in front of it (`structure_name`), and the page asks
    // the same before anything unsaved is asked about
    extensions: &["pdb", "ent", "pdbqt", "cif", "mmcif", "sdf", "sd", "mol", "mol2", "xyz", "cdx", "cdxml", "gz"],
    sniff: any_bytes,
    size: (1180.0, 800.0),
    min_size: (480.0, 420.0),
    on_close: nothing,
};

/// A name Molecule reads: a structure extension, or a structure extension followed by `.gz`. A gzipped file of any
/// other kind (`photos.tar.gz`) is not one.
fn structure_name(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    let inner = lower.strip_suffix(".gz").unwrap_or(&lower);
    inner.rsplit_once('.').is_some_and(|(stem, ext)| !stem.is_empty() && STRUCTURES.contains(&ext))
}

/// The structure file's bytes, whole, straight to the page; a gzipped one as it is (the page unpacks it). Answers
/// "missing", "refused" or "damaged" when it can't.
#[tauri::command(async)]
fn read_molecule(path: String) -> Result<Response, String> {
    let path = std::path::absolute(&path).unwrap_or_else(|_| PathBuf::from(&path));
    if !path.is_file() {
        return Err("missing".into());
    }
    if !structure_name(&file_name(&path)) {
        return Err("refused".into());
    }
    let bytes = fs::read(&path).map_err(|_| "damaged".to_string())?;
    Ok(Response::new(bytes))
}

#[derive(Serialize)]
struct Opened {
    status: &'static str,
    path: String,
    dir: String,
    name: String,
    size: u64,
}

/// The page has read the structure: it's now the window's open file, watched, and first in the recent list.
#[tauri::command(async)]
fn adopt_molecule(window: WebviewWindow, path: String) -> Opened {
    let path = std::path::absolute(&path).unwrap_or_else(|_| PathBuf::from(&path));
    dotany_base::opened_in(window.app_handle(), window.label(), &path);
    Opened {
        status: "ok",
        dir: path.parent().map(|d| d.to_string_lossy().into_owned()).unwrap_or_default(),
        name: file_name(&path),
        size: fs::metadata(&path).map(|m| m.len()).unwrap_or(0),
        path: path.to_string_lossy().into_owned(),
    }
}

/// A header's value as the page wrote it with `encodeURIComponent`: headers carry only ASCII, and a path may not be.
fn unescape(s: &str) -> String {
    let b = s.as_bytes();
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        let hex = |c: u8| (c as char).to_digit(16).map(|d| d as u8);
        if b[i] == b'%' && i + 2 < b.len() {
            if let (Some(h), Some(l)) = (hex(b[i + 1]), hex(b[i + 2])) {
                out.push(h * 16 + l);
                i += 3;
                continue;
            }
        }
        out.push(b[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

#[derive(Serialize)]
#[serde(tag = "status", rename_all = "lowercase")]
enum Saved {
    Saved { path: String, name: String, size: u64 },
    Failed { kind: WriteFailure, detail: String },
}

/// The bytes the page made, written whole to the path in the `path` header, through a temporary file beside it so a
/// failed save never damages the file that was there. A picture of the structure isn't a file this tool opens, so it
/// doesn't go on the recent list (header `picture: 1`).
#[tauri::command(async)]
fn save_molecule(window: WebviewWindow, request: Request) -> Saved {
    let header = |k: &str| request.headers().get(k).and_then(|v| v.to_str().ok()).map(unescape);
    let Some(path) = header("path") else {
        return Saved::Failed { kind: WriteFailure::Other, detail: "no path".into() };
    };
    let InvokeBody::Raw(bytes) = request.body() else {
        return Saved::Failed { kind: WriteFailure::Other, detail: "no bytes".into() };
    };
    let target = PathBuf::from(&path);
    if let Err(e) = atomic_write(&target, bytes) {
        return Saved::Failed { kind: e.kind, detail: e.detail };
    }
    if header("picture").as_deref() != Some("1") {
        dotany_base::saved_in(window.app_handle(), window.label(), &target);
    }
    Saved::Saved { name: file_name(&target), path, size: bytes.len() as u64 }
}

// ---------- a drawing handed over by another program, to be edited and handed back ----------
// The other program (DotAny Text, for a structure in a Word document) makes a folder of its own, writes HAND_OFF in it
// with the name of the document the drawing comes from, puts the drawing beside it and opens that here. Handing back
// writes the new drawing, its picture and its size into the same folder under the names the other program reads, and
// `done` last, which tells it everything is there.
const HAND_OFF: &str = "hand-off.json";
const HANDED_BACK: [&str; 4] = ["结构式-new.cdx", "结构式-new.png", "结构式-new.json", "done"];

#[derive(Serialize)]
struct HandOff {
    from: String,
}

/// The document a drawing was handed over from, when the folder it was opened from holds a hand-off.
#[tauri::command(async)]
fn hand_off(path: String) -> Option<HandOff> {
    let dir = Path::new(&path).parent()?;
    let text = fs::read_to_string(dir.join(HAND_OFF)).ok()?;
    let v: serde_json::Value = serde_json::from_str(&text).ok()?;
    Some(HandOff { from: v.get("from").and_then(|f| f.as_str()).unwrap_or_default().to_string() })
}

/// One file of a drawing handed back, written whole (through a temporary file, so the other program never reads half
/// of it) into the hand-off folder of the drawing at the `path` header. Only the names the other program reads are
/// written, and only into a folder that holds a hand-off.
#[tauri::command(async)]
fn hand_back(request: Request) -> bool {
    let header = |k: &str| request.headers().get(k).and_then(|v| v.to_str().ok()).map(unescape);
    let (Some(path), Some(name)) = (header("path"), header("name")) else { return false };
    let InvokeBody::Raw(bytes) = request.body() else { return false };
    handed_back(Path::new(&path), &name, bytes)
}

fn handed_back(drawing: &Path, name: &str, bytes: &[u8]) -> bool {
    let Some(dir) = drawing.parent() else { return false };
    if !HANDED_BACK.contains(&name) || !dir.join(HAND_OFF).is_file() {
        return false;
    }
    atomic_write(&dir.join(name), bytes).is_ok()
}

pub fn run() {
    dotany_base::builder_per_window(&TOOL, FileWindows { forget, extra: dotany_base::no_extra })
        .invoke_handler(dotany_base::handler![read_molecule, adopt_molecule, save_molecule, hand_off, hand_back])
        .run_family(tauri::generate_context!())
        .expect("error while running DotAny Molecule");
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_drawing_is_handed_back_only_into_its_hand_off_folder() {
        let dir = std::env::temp_dir().join(format!("dotany-molecule-hand-off-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let drawing = dir.join("结构式.cdx");
        fs::write(&drawing, b"VjCD0100").unwrap();
        assert!(hand_off(drawing.to_string_lossy().into_owned()).is_none(), "no hand-off yet");
        assert!(!handed_back(&drawing, "done", b""), "nothing is written beside a drawing that wasn't handed over");
        fs::write(dir.join(HAND_OFF), r#"{"from":"实验报告.docx"}"#).unwrap();
        assert_eq!(hand_off(drawing.to_string_lossy().into_owned()).unwrap().from, "实验报告.docx");
        assert!(handed_back(&drawing, "结构式-new.cdx", b"VjCD0100"));
        assert!(!handed_back(&drawing, "../elsewhere.cdx", b"x"), "only the names the other program reads");
        assert!(handed_back(&drawing, "done", b""));
        assert!(dir.join("done").is_file());
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn structure_names() {
        for n in ["1crn.pdb", "pdb1crn.ent", "lig.pdbqt", "1hsg.cif", "1HSG.CIF", "x.mmcif", "caffeine.sdf", "a.sd"] {
            assert!(structure_name(n), "{n}");
        }
        for n in [
            "benzene.mol",
            "x.mol2",
            "water.xyz",
            "1hsg.cif.gz",
            "1crn.PDB.GZ",
            "a.b.sdf.gz",
            "scheme.cdx",
            "Suzuki.CDXML",
        ] {
            assert!(structure_name(n), "{n}");
        }
        for n in ["photos.tar.gz", "notes.txt", "x.gz", ".pdb", ".pdb.gz", "pdb", "cif.gz", "x.gz.cif.gz.zip"] {
            assert!(!structure_name(n), "{n}");
        }
        // what the family lets through is a wider net: every structure name passes it
        for n in ["1hsg.cif.gz", "1crn.pdb", "photos.tar.gz"] {
            assert!(TOOL.allowed_name(n), "{n}");
        }
        assert_eq!(unescape("my%20protein.cif"), "my protein.cif");
        assert_eq!(unescape("%E4%B8%AD.pdb"), "中.pdb");
    }
}
