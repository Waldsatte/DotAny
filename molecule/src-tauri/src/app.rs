//! The Tauri side of DotAny Molecule: what makes this tool itself, the bytes of a structure straight to the page, and
//! the picture the page made. Reading PDB happens in the page, with three.js; everything else is dotany-base.
//! Molecule keeps a file per window (builder_per_window), like 3D and the rest of the family.

use dotany_base::RunFamily;
use dotany_base::atomic::{WriteFailure, atomic_write};
use dotany_base::{FileWindows, PerWindow, Tool, file_name, lock};
use serde::Serialize;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use tauri::ipc::{InvokeBody, Request, Response};
use tauri::{AppHandle, Manager, State, WebviewWindow};

fn any_bytes(_: &Path) -> bool {
    true
}

/// The window's structure is closed: a window that has gone takes its row with it.
fn forget(app: &AppHandle, label: &str) {
    let docs = app.state::<Docs>();
    if app.get_webview_window(label).is_none() {
        let gone = docs.0.remove(label);
        drop(gone);
        return;
    }
    if let Some(doc) = docs.0.get(label) {
        *lock(&doc.0) = None;
    }
}

/// Molecule keeps a file per window and says so in FileWindows (forget); this is never called.
fn nothing(_: &AppHandle) {}

pub static TOOL: Tool = Tool {
    name: "DotAny Molecule",
    folder: "Molecule",
    data_env: "DOTANY_MOLECULE_DATA",
    user_dir: "Documents",
    opens_files: true,
    // .gz is here because a PDB is often stored as one: the page opens what is inside it
    extensions: &["pdb", "ent", "gz", "dcd", "trj", "xtc", "trr", "nc"],
    sniff: any_bytes,
    size: (1180.0, 800.0),
    min_size: (480.0, 420.0),
    on_close: nothing,
};

/// The folder of the structure a window is showing. Nothing is read beside it today; the type is here so the window's
/// row is kept and dropped the way the family expects.
#[derive(Default)]
struct Doc(Mutex<Option<PathBuf>>);

/// Each window's structure; another window of the program (the Mac) has its own.
#[derive(Default)]
struct Docs(PerWindow<Doc>);

/// The structure's bytes, whole, straight to the page. Answers missing, refused or damaged when it can't.
#[tauri::command(async)]
fn read_structure(window: WebviewWindow, docs: State<Docs>, path: String) -> Result<Response, String> {
    let path = std::path::absolute(&path).unwrap_or_else(|_| PathBuf::from(&path));
    if !path.is_file() {
        return Err("missing".into());
    }
    if !TOOL.allowed_name(&file_name(&path)) {
        return Err("refused".into());
    }
    let bytes = fs::read(&path).map_err(|_| "damaged".to_string())?;
    *lock(&docs.0.of(window.label()).0) = path.parent().map(Path::to_path_buf);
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
fn adopt_structure(window: WebviewWindow, path: String) -> Opened {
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

/// The bytes the page made, written whole to the path in the path header. A picture isn't a file this tool opens, so
/// it doesn't go on the recent list (header picture: 1).
#[tauri::command(async)]
fn save_picture(window: WebviewWindow, request: Request) -> Saved {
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

pub fn run() {
    dotany_base::builder_per_window(&TOOL, FileWindows { forget, extra: dotany_base::no_extra })
        .manage(Docs::default())
        .invoke_handler(dotany_base::handler![read_structure, adopt_structure, save_picture])
        .run_family(tauri::generate_context!())
        .expect("error while running DotAny Molecule");
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names_are_accepted_and_unescaped() {
        assert!(TOOL.allowed_name("1crn.pdb"));
        assert!(TOOL.allowed_name("1crn.ent"));
        assert!(TOOL.allowed_name("1crn.pdb.gz"));
        assert!(!TOOL.allowed_name("1crn.pdbx"));
        assert_eq!(unescape("a%20b%2Fc%25"), "a b/c%");
    }
}
