//! The family's programs and what each opens: DotAny (the hub) opens files by this table, and a tool given a file that
//! another one opens hands it over (`hand_over`).

use crate::{Base, file_name, platform, tabs};
use std::io::Read;
use std::path::Path;
use tauri::State;

/// One of the family's programs, as DotAny knows it: its exe beside DotAny's, its settings folder (the name it writes on
/// the shared recent list), and the kinds of file it opens.
pub struct Member {
    pub key: &'static str,
    pub name: &'static str,
    pub exe: &'static str,
    pub folder: &'static str,
    /// The kinds of file it opens that Default Apps lists, one chip each.
    pub exts: &'static [&'static str],
    /// The rare formats it opens too (each also in its `formats` in installer/payload.json): a dropped or chosen file
    /// goes to it, and the open dialog offers them, but Default Apps has no chip for them.
    pub rare: &'static [&'static str],
}

pub const FAMILY: &[Member] = &[
    Member {
        key: "text",
        name: "Text",
        exe: "dotany-text",
        folder: "Text",
        exts: &["docx", "doc", "rtf", "odt", "md", "txt", "json", "srt"],
        rare: &["nfo", "diz", "ans"],
    },
    Member {
        key: "image",
        name: "Image",
        exe: "dotany-image",
        folder: "Image",
        exts: &["png", "jpg", "jpeg", "webp", "gif", "svg", "bmp", "tiff", "ico"],
        rare: &["tga", "qoi", "pbm", "pgm", "ppm", "pnm", "pam", "ff", "farbfeld", "pcx", "iff", "ilbm", "lbm"],
    },
    Member {
        key: "video",
        name: "Video",
        exe: "dotany-video",
        folder: "Video",
        exts: &["mp4", "mkv", "mov", "webm", "avi", "wmv"],
        rare: &[],
    },
    Member {
        key: "audio",
        name: "Audio",
        exe: "dotany-audio",
        folder: "Audio",
        exts: &["mp3", "flac", "wav", "aiff", "ogg", "m4a"],
        rare: &["mod", "xm", "s3m", "it", "au", "snd", "voc"],
    },
    Member { key: "pdf", name: "PDF", exe: "dotany-pdf", folder: "PDF", exts: &["pdf"], rare: &[] },
    Member {
        key: "archive",
        name: "Archive",
        exe: "dotany-archive",
        folder: "Archive",
        exts: &["zip", "7z", "rar", "tar", "gz"],
        rare: &["tgz", "bz2", "tbz2", "tbz", "xz", "txz", "zst", "tzst", "lzh", "lha", "cpio", "ar", "deb", "rpm"],
    },
    Member {
        key: "sheets",
        name: "Sheets",
        exe: "dotany-sheets",
        folder: "Sheets",
        exts: &["xlsx", "csv", "tsv", "xls", "ods"],
        rare: &["xlsm", "xlsb", "fods", "dbf", "sqlite", "sqlite3", "db"],
    },
    Member {
        key: "slides",
        name: "Slides",
        exe: "dotany-slides",
        folder: "Slides",
        exts: &["pptx", "ppsx", "potx"],
        rare: &["pptm", "ppsm", "potm"],
    },
    Member { key: "recorder", name: "Recorder", exe: "dotany-recorder", folder: "Recorder", exts: &[], rare: &[] },
    Member {
        key: "books",
        name: "Books",
        exe: "dotany-books",
        folder: "Books",
        exts: &["epub", "fb2", "cbz", "djvu", "mobi"],
        rare: &["azw3", "cbt", "cb7", "fbz"],
    },
    Member {
        key: "model",
        name: "3D",
        exe: "dotany-model",
        folder: "3D",
        exts: &["glb", "gltf", "obj", "stl", "fbx", "3mf"],
        rare: &["ply", "off", "gcode", "gco", "vox"],
    },
    Member {
        key: "molecule",
        name: "Molecule",
        exe: "dotany-molecule",
        folder: "Molecule",
        exts: &["pdb", "cif", "sdf", "mol", "mol2", "xyz", "cdxml"],
        rare: &["ent", "pdbqt", "mmcif", "sd", "cdx"],
    },
    Member {
        key: "academic",
        name: "Academic",
        exe: "dotany-academic",
        folder: "Academic",
        exts: &["tex", "typ", "bib"],
        rare: &["ltx"],
    },
];

/// The hub's setting (its own settings file) for files opening as tabs in its window.
pub const TABS: &str = "dotany-hub-tabs";

/// On unless turned off.
pub fn tabs_on(hub: &std::collections::BTreeMap<String, String>) -> bool {
    hub.get(TABS).is_none_or(|v| v != "0")
}

pub fn member(key: &str) -> Option<&'static Member> {
    FAMILY.iter().find(|m| m.key == key)
}

pub fn ext_of(p: &str) -> String {
    Path::new(p).extension().map(|e| e.to_string_lossy().to_ascii_lowercase()).unwrap_or_default()
}

pub fn member_for_ext(ext: &str) -> Option<&'static Member> {
    FAMILY.iter().find(|m| m.exts.contains(&ext)).or_else(|| FAMILY.iter().find(|m| m.rare.contains(&ext)))
}

/// The tool for a file: by its name, or Text for any other file with nothing but text in it (code, logs, settings).
pub fn member_for(path: &str) -> Option<&'static Member> {
    member_for_ext(&ext_of(path)).or_else(|| is_text(Path::new(path)).then(|| member("text")).flatten())
}

/// Whether the file's start reads as text: UTF-16 by its mark, or no zero byte.
fn is_text(path: &Path) -> bool {
    let mut head = Vec::new();
    let read = std::fs::File::open(path).and_then(|f| f.take(8192).read_to_end(&mut head));
    read.is_ok() && !head.is_empty() && (matches!(head[..], [0xFF, 0xFE, ..] | [0xFE, 0xFF, ..]) || !head.contains(&0))
}

/// Files given to a tool's window (dropped on it, or chosen in its Open…) that another tool opens go to that one; the
/// answer is the ones left for this window. `refused`: this tool has said it can't open them.
///
/// A tool keeps every kind it opens itself, whoever else opens it too (a .txt in Books). Text takes any file at all, so
/// for it the kind's own tool comes first; in windows without tabs only for a file that isn't text, which Text would
/// refuse: there, code dropped on Text (an .svg, a .csv) is meant to be read as text.
#[tauri::command(async)]
pub fn hand_over(state: State<Base>, paths: Vec<String>, refused: bool) -> Vec<String> {
    let me = state.tool;
    paths.into_iter().filter(|p| !(Path::new(p).is_file() && another_takes(me, p, refused))).collect()
}

fn another_takes(me: &crate::Tool, path: &str, refused: bool) -> bool {
    let Some(m) = theirs(me, path, refused, tabs::here()) else { return false };
    if let Some(exe) = platform::sibling_tool(m.exe) {
        return platform::launch(&exe, Path::new(path));
    }
    // not installed: DotAny offers to install it
    platform::sibling_tool("dotany").is_some_and(|hub| platform::launch(&hub, Path::new(path)))
}

fn theirs(me: &crate::Tool, path: &str, refused: bool, in_tabs: bool) -> Option<&'static Member> {
    let m = member_for(path).filter(|m| m.folder != me.folder)?;
    let mine = if me.extensions.is_empty() {
        !in_tabs && is_text(Path::new(path))
    } else {
        me.allowed_name(&file_name(Path::new(path)))
    };
    (refused || !mine).then_some(m)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tool(folder: &'static str, extensions: &'static [&'static str]) -> crate::Tool {
        crate::Tool {
            name: "DotAny Test",
            folder,
            data_env: "DOTANY_TEST_DATA",
            user_dir: "Documents",
            opens_files: true,
            extensions,
            sniff: |_| true,
            size: (0.0, 0.0),
            min_size: (0.0, 0.0),
            on_close: |_| {},
        }
    }

    #[test]
    fn a_file_goes_to_the_tool_that_opens_it() {
        let dir = std::env::temp_dir().join(format!("dotany-members-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let file = |name: &str, bytes: &[u8]| {
            let p = dir.join(name);
            std::fs::write(&p, bytes).unwrap();
            p.to_string_lossy().into_owned()
        };
        let (text, image) = (tool("Text", &[]), tool("Image", &["png", "jpg"]));
        let books = tool("Books", &["epub", "txt"]);
        let to = |t: &crate::Tool, p: &str, refused, tabs| theirs(t, p, refused, tabs).map(|m| m.key);
        let (pdf, svg) = (file("a.pdf", b"%PDF\0"), file("a.svg", b"<svg/>"));
        assert_eq!(to(&image, &pdf, true, true), Some("pdf"));
        assert_eq!(to(&text, &pdf, false, false), Some("pdf"));
        assert_eq!(to(&text, &svg, false, true), Some("image"));
        assert_eq!(to(&text, &svg, false, false), None, "code dropped on Text is read as text");
        assert_eq!(to(&image, &file("a.PNG", b"x\0"), true, true), None, "its own kind, refused by its bytes");
        assert_eq!(to(&books, &file("a.txt", b"x"), false, true), None, "what Books opens too stays in Books");
        assert_eq!(to(&image, &file("run.py", b"print(1)"), true, true), Some("text"));
        assert_eq!(to(&image, &file("utf16.log", &[0xFF, 0xFE, 65, 0]), true, true), Some("text"));
        assert_eq!(to(&image, &file("a.bin", b"x\0y"), true, true), None);
        std::fs::remove_dir_all(dir).unwrap();
    }
}
