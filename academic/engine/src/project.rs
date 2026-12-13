//! A paper or thesis as its writer keeps it: the folder its main file is in, read whole when one of its files is
//! opened, and written back file by file when it is saved.
//!
//! The page decides which file is the main one and what the files mean; this side only finds the folder, reads what
//! TeX or Typst could use from it, and writes, renames and puts away files inside it. How a file is written is the
//! caller's (`put`): the program writes each one whole or not at all.

use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::fs;
use std::io;
use std::path::{Component, Path, PathBuf};

/// Files read as text: sources, bibliographies and the template's own style files.
pub const TEXT: [&str; 13] =
    ["tex", "ltx", "typ", "sty", "cls", "bib", "bst", "bbx", "cbx", "lbx", "cfg", "def", "clo"];
/// Files kept as they are and handed to the engine when it runs: pictures and fonts.
pub const BINARY: [&str; 8] = ["png", "jpg", "jpeg", "pdf", "eps", "otf", "ttf", "ttc"];
/// Other files a document reads while it is typeset, also handed to the engine as they are: data that pgfplots or
/// pgfplotstable draws (`\addplot table {data.csv}`), code that listings sets (`\lstinputlisting{code/demo.py}`),
/// TikZ and PGF pictures kept in files of their own, and the other picture formats XeTeX reads. Not build output
/// (.aux, .log, .bbl): a stale one from another TeX would be read by this one's run.
pub const DATA: [&str; 47] = [
    "csv", "tsv", "dat", "txt", "json", "xml", "yaml", "yml", "table", "tikz", "pgf", "mps", "gp", "gnuplot", "bmp",
    "gif", "tif", "tiff", "ist", "py", "m", "r", "jl", "c", "h", "cpp", "hpp", "cc", "cs", "java", "js", "ts", "go",
    "rs", "rb", "sh", "bat", "ps1", "sql", "html", "css", "lua", "pl", "f90", "v", "vhd", "asm",
];

/// A folder that is someone's whole Documents is not read to the end: a project is far smaller than this.
const MAX_FILES: usize = 4000;
const MAX_DEPTH: usize = 6;
const MAX_TEXT: u64 = 8 << 20;
const MAX_BINARY: u64 = 64 << 20;

pub fn ext_of(name: &str) -> String {
    Path::new(name).extension().map(|e| e.to_string_lossy().to_ascii_lowercase()).unwrap_or_default()
}

/// Folders that are never part of a document: hidden ones (.git), and what other programs leave behind.
fn skipped(name: &str) -> bool {
    name.starts_with('.') || name == "node_modules" || name == "__MACOSX"
}

/// A name in the project as a path under `root`: no drive, no root, no "..".
pub fn inside(root: &Path, name: &str) -> Option<PathBuf> {
    let p = Path::new(name);
    let plain = !name.is_empty() && p.components().all(|c| matches!(c, Component::Normal(_) | Component::CurDir));
    plain.then(|| root.join(p))
}

/// A file's name in the project: its path under `root`, with forward slashes on every system.
fn name_in(root: &Path, p: &Path) -> Option<String> {
    let rel = p.strip_prefix(root).ok()?;
    Some(rel.components().map(|c| c.as_os_str().to_string_lossy()).collect::<Vec<_>>().join("/"))
}

#[derive(Serialize)]
pub struct TextFile {
    pub name: String,
    pub text: String,
    /// the file's encoding when it is not UTF-8 ("GB18030"); a save writes it back in the same one
    #[serde(skip_serializing_if = "Option::is_none")]
    pub encoding: Option<&'static str>,
}

/// A text file's words. UTF-8 when the bytes are UTF-8; otherwise GB18030 (which reads GBK and GB2312 too, what
/// Chinese editors saved before UTF-8) when they are that without a fault, with the encoding said; otherwise UTF-8
/// with the faults replaced, as before. Reading GBK as UTF-8 would turn every Chinese character into a replacement
/// character, and a save would then write those over the original.
pub fn decode(bytes: &[u8]) -> (String, Option<&'static str>) {
    if let Ok(s) = std::str::from_utf8(bytes) {
        return (s.to_string(), None);
    }
    if let Some(s) = encoding_rs::GB18030.decode_without_bom_handling_and_without_replacement(bytes) {
        return (s.into_owned(), Some("GB18030"));
    }
    (String::from_utf8_lossy(bytes).into_owned(), None)
}

/// The bytes a save writes for `text` at `p`: in GB18030 when the file there is in it now (GB18030 encodes every
/// character, so nothing typed is lost), in UTF-8 otherwise.
fn encode_for(p: &Path, text: &str) -> Vec<u8> {
    let was_gb = fs::read(p).ok().is_some_and(|b| decode(&b).1.is_some());
    if was_gb {
        let (bytes, _, _) = encoding_rs::GB18030.encode(text);
        bytes.into_owned()
    } else {
        text.as_bytes().to_vec()
    }
}

#[derive(Serialize)]
pub struct Asset {
    pub name: String,
    pub size: u64,
}

/// What was read: the folder, the opened file's name in it, its text files and the names of the rest.
#[derive(Serialize)]
pub struct Found {
    pub root: String,
    pub opened: String,
    pub files: Vec<TextFile>,
    pub assets: Vec<Asset>,
    /// the folder held more than is read: what is here is the part nearest the top
    pub cut: bool,
}

/// The lines of a source that pull another file in, LaTeX's and Typst's.
fn pulls(line: &str) -> bool {
    let code = line.split('%').next().unwrap_or("");
    ["\\input", "\\include", "\\subfile", "\\import", "\\subimport"].iter().any(|k| code.contains(k))
        || line.trim_start().starts_with("#include")
}

/// Whether a source directly in `dir` pulls in `file` (a chapter in a folder of its own, its main file one or two
/// folders up).
fn pulled_in_from(dir: &Path, file: &Path) -> bool {
    let Some(rel) = name_in(dir, file) else { return false };
    let stem = rel.rsplit_once('.').map(|(s, _)| s.to_string()).unwrap_or(rel);
    let Ok(list) = fs::read_dir(dir) else { return false };
    list.flatten().any(|e| {
        let p = e.path();
        let ext = ext_of(&p.to_string_lossy());
        if !p.is_file() || !["tex", "ltx", "typ"].contains(&ext.as_str()) {
            return false;
        }
        if e.metadata().map(|m| m.len() > MAX_TEXT).unwrap_or(true) {
            return false;
        }
        let text = fs::read(&p).map(|b| decode(&b).0).unwrap_or_default();
        text.lines().any(|l| pulls(l) && l.contains(stem.as_str()))
    })
}

/// The project's folder: the opened file's own, or the folder up to three levels above whose main file pulls it in.
pub fn root_of(file: &Path) -> PathBuf {
    let dir = file.parent().map(Path::to_path_buf).unwrap_or_else(|| PathBuf::from("."));
    if ext_of(&file.to_string_lossy()) == "bib" {
        return dir;
    }
    let mut up = dir.clone();
    for _ in 0..3 {
        let Some(p) = up.parent() else { break };
        up = p.to_path_buf();
        if pulled_in_from(&up, file) {
            return up;
        }
    }
    dir
}

/// Reads the project the file belongs to. Returns None when the file itself can't be read.
pub fn read(file: &Path) -> Option<Found> {
    let root = root_of(file);
    let opened = name_in(&root, file)?;
    let mut found = Found {
        root: root.to_string_lossy().into_owned(),
        opened: opened.clone(),
        files: vec![],
        assets: vec![],
        cut: false,
    };
    // a bibliography opened on its own is a project of one
    if ext_of(&opened) == "bib" {
        let (text, encoding) = decode(&fs::read(file).ok()?);
        found.files.push(TextFile { name: opened, text, encoding });
        return Some(found);
    }
    let mut seen = 0;
    walk(&root, &root, 0, &mut seen, &mut found);
    // the opened file is always there, however much the folder held
    if !found.files.iter().any(|f| f.name == opened) {
        let (text, encoding) = decode(&fs::read(file).ok()?);
        found.files.push(TextFile { name: opened, text, encoding });
    }
    found.files.sort_by(|a, b| a.name.cmp(&b.name));
    found.assets.sort_by(|a, b| a.name.cmp(&b.name));
    Some(found)
}

/// Reads a folder dropped on the window as a project; the page finds its main file.
pub fn read_folder(dir: &Path) -> Found {
    let mut found = Found {
        root: dir.to_string_lossy().into_owned(),
        opened: String::new(),
        files: vec![],
        assets: vec![],
        cut: false,
    };
    let mut seen = 0;
    walk(dir, dir, 0, &mut seen, &mut found);
    found.files.sort_by(|a, b| a.name.cmp(&b.name));
    found.assets.sort_by(|a, b| a.name.cmp(&b.name));
    found
}

fn walk(root: &Path, dir: &Path, depth: usize, seen: &mut usize, found: &mut Found) {
    let Ok(list) = fs::read_dir(dir) else { return };
    let mut list: Vec<_> = list.flatten().collect();
    // files before folders, so what is at the top is read first when the folder is cut
    list.sort_by_key(|e| (e.path().is_dir(), e.file_name()));
    for e in list {
        if *seen >= MAX_FILES {
            found.cut = true;
            return;
        }
        let p = e.path();
        let file_name = e.file_name().to_string_lossy().into_owned();
        if p.is_dir() {
            if depth < MAX_DEPTH && !skipped(&file_name) {
                walk(root, &p, depth + 1, seen, found);
            }
            continue;
        }
        let ext = ext_of(&file_name);
        let Some(name) = name_in(root, &p) else { continue };
        let size = e.metadata().map(|m| m.len()).unwrap_or(0);
        if TEXT.contains(&ext.as_str()) && size <= MAX_TEXT {
            if let Ok(bytes) = fs::read(&p) {
                *seen += 1;
                let (text, encoding) = decode(&bytes);
                found.files.push(TextFile { name, text, encoding });
            }
        } else if (BINARY.contains(&ext.as_str()) || DATA.contains(&ext.as_str())) && size <= MAX_BINARY {
            *seen += 1;
            found.assets.push(Asset { name, size });
        }
    }
}

/// A text file to write, by its name in the project.
#[derive(Deserialize)]
pub struct Write {
    pub name: String,
    pub text: String,
}

/// What a save does to the folder.
#[derive(Deserialize, Default)]
pub struct Changes {
    /// text files whose words changed, or every text file when the project goes to a new folder
    pub files: Vec<Write>,
    /// files renamed since the last save: from, to
    #[serde(default)]
    pub renamed: Vec<(String, String)>,
    /// files deleted since the last save; they go to the Recycle Bin (the Trash)
    #[serde(default)]
    pub removed: Vec<String>,
}

/// Why a save stopped: the system's error, or a name that points outside the project.
#[derive(Debug)]
pub enum Failed<E> {
    Io(io::Error),
    Outside(String),
    /// the caller's own write failed
    Put(E),
}

fn outside<E>(name: &str) -> Failed<E> {
    Failed::Outside(name.to_string())
}

/// Writes a save into `root`: renames first, then the text files, then the files the page added (`added`, by name),
/// then the files of `from` (the folder the project was in before a Save As, and the names of its files to bring
/// along) that `root` doesn't have, then what was deleted is put away. `put` writes one file.
pub fn write<E>(
    root: &Path,
    changes: &Changes,
    added: &HashMap<String, Vec<u8>>,
    from: Option<(&Path, &[String])>,
    put: &mut dyn FnMut(&Path, &[u8]) -> Result<(), E>,
) -> Result<(), Failed<E>> {
    for (old, new) in &changes.renamed {
        let (a, b) = (inside(root, old).ok_or_else(|| outside(old))?, inside(root, new).ok_or_else(|| outside(new))?);
        if a.exists() && !b.exists() {
            if let Some(dir) = b.parent() {
                fs::create_dir_all(dir).map_err(Failed::Io)?;
            }
            fs::rename(&a, &b).map_err(Failed::Io)?;
        }
    }
    let mut one = |name: &str, bytes: &[u8]| -> Result<(), Failed<E>> {
        let p = inside(root, name).ok_or_else(|| outside(name))?;
        if let Some(dir) = p.parent() {
            fs::create_dir_all(dir).map_err(Failed::Io)?;
        }
        put(&p, bytes).map_err(Failed::Put)
    };
    for f in &changes.files {
        let bytes =
            inside(root, &f.name).map(|p| encode_for(&p, &f.text)).unwrap_or_else(|| f.text.as_bytes().to_vec());
        one(&f.name, &bytes)?;
    }
    for (name, bytes) in added {
        one(name, bytes)?;
    }
    if let Some((old_root, keep)) = from {
        if old_root != root {
            for name in keep {
                let (Some(a), Some(b)) = (inside(old_root, name), inside(root, name)) else { continue };
                if a.is_file() && !b.exists() {
                    let bytes = fs::read(&a).map_err(Failed::Io)?;
                    one(name, &bytes)?;
                }
            }
        }
    }
    for name in &changes.removed {
        let p = inside(root, name).ok_or_else(|| outside(name))?;
        if p.is_file() {
            put_away(&p).map_err(Failed::Io)?;
        }
    }
    Ok(())
}

/// Moves a file to the Recycle Bin, where it can be brought back.
#[cfg(windows)]
fn put_away(p: &Path) -> io::Result<()> {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::UI::Shell::{
        FO_DELETE, FOF_ALLOWUNDO, FOF_NOCONFIRMATION, FOF_NOERRORUI, FOF_SILENT, SHFILEOPSTRUCTW, SHFileOperationW,
    };
    // the shell's list of paths ends with two nulls
    let full = std::path::absolute(p)?;
    let mut from: Vec<u16> = full.as_os_str().encode_wide().collect();
    from.extend([0, 0]);
    let mut op = SHFILEOPSTRUCTW {
        hwnd: std::ptr::null_mut(),
        wFunc: FO_DELETE,
        pFrom: from.as_ptr(),
        pTo: std::ptr::null(),
        fFlags: (FOF_ALLOWUNDO | FOF_NOCONFIRMATION | FOF_NOERRORUI | FOF_SILENT) as u16,
        fAnyOperationsAborted: 0,
        hNameMappings: std::ptr::null_mut(),
        lpszProgressTitle: std::ptr::null(),
    };
    // SAFETY: `op` points at `from`, which lives until the call returns; no window is given
    let r = unsafe { SHFileOperationW(&mut op) };
    if r != 0 || op.fAnyOperationsAborted != 0 {
        return Err(io::Error::other(format!("the Recycle Bin refused the file ({r})")));
    }
    Ok(())
}

/// Moves a file to the Trash, under a name of its own there when the Trash already has one of the same name.
#[cfg(not(windows))]
fn put_away(p: &Path) -> io::Result<()> {
    let home = std::env::var_os("HOME").ok_or_else(|| io::Error::other("no home folder"))?;
    let trash = PathBuf::from(home).join(".Trash");
    fs::create_dir_all(&trash)?;
    let name = p.file_name().ok_or_else(|| io::Error::other("no file name"))?.to_string_lossy().into_owned();
    let mut target = trash.join(&name);
    let mut n = 2;
    while target.exists() {
        let (stem, ext) = name
            .rsplit_once('.')
            .map(|(s, e)| (s.to_string(), format!(".{e}")))
            .unwrap_or((name.clone(), String::new()));
        target = trash.join(format!("{stem} {n}{ext}"));
        n += 1;
    }
    fs::rename(p, target)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn folder(tag: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("dotany-academic-project-{tag}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&d);
        fs::create_dir_all(&d).unwrap();
        d
    }

    #[test]
    fn a_chapter_opens_with_the_thesis_it_belongs_to() {
        let d = folder("chapter");
        fs::create_dir_all(d.join("chapters")).unwrap();
        fs::create_dir_all(d.join("figures")).unwrap();
        fs::create_dir_all(d.join(".git")).unwrap();
        fs::write(
            d.join("main.tex"),
            "\\documentclass{ctexart}\n\\begin{document}\n\\input{chapters/intro}\n\\end{document}\n",
        )
        .unwrap();
        fs::write(d.join("chapters/intro.tex"), "\\section{引言}\n").unwrap();
        fs::write(d.join("refs.bib"), "@book{a,title={A}}\n").unwrap();
        fs::write(d.join("figures/cat.png"), [137, 80, 78, 71]).unwrap();
        fs::write(d.join(".git/config"), "x").unwrap();
        fs::write(d.join("main.log"), "x").unwrap();
        let found = read(&d.join("chapters/intro.tex")).unwrap();
        assert_eq!(found.opened, "chapters/intro.tex");
        let names: Vec<_> = found.files.iter().map(|f| f.name.as_str()).collect();
        assert_eq!(names, ["chapters/intro.tex", "main.tex", "refs.bib"]);
        assert_eq!(found.assets.iter().map(|a| a.name.as_str()).collect::<Vec<_>>(), ["figures/cat.png"]);
        // the same folder dropped as a whole
        let whole = read_folder(&d);
        assert_eq!(whole.opened, "");
        assert_eq!(whole.files.len(), 3);
        let _ = fs::remove_dir_all(&d);
    }

    #[test]
    fn a_gbk_source_is_read_as_chinese_and_saved_back_in_gbk() {
        let mut plain = plain;
        let d = folder("gbk");
        // "\\section{引言}" in GBK
        let gbk: &[u8] = b"\\section{\xd2\xfd\xd1\xd4}\n";
        fs::write(d.join("main.tex"), gbk).unwrap();
        let found = read_folder(&d);
        let f = &found.files[0];
        assert_eq!(f.text, "\\section{引言}\n");
        assert_eq!(f.encoding, Some("GB18030"));
        // an edit is written back in GBK, a character outside GBK in GB18030's four bytes, nothing lost
        let changes = Changes {
            files: vec![Write { name: "main.tex".into(), text: "\\section{引言 ✓}\n".into() }],
            ..Default::default()
        };
        write(&d, &changes, &HashMap::new(), None, &mut plain).unwrap();
        let back = fs::read(d.join("main.tex")).unwrap();
        assert!(back.starts_with(b"\\section{\xd2\xfd\xd1\xd4 "));
        assert_eq!(decode(&back), ("\\section{引言 ✓}\n".to_string(), Some("GB18030")));
        // a UTF-8 file stays UTF-8
        fs::write(d.join("b.tex"), "中文").unwrap();
        let changes =
            Changes { files: vec![Write { name: "b.tex".into(), text: "中文二".into() }], ..Default::default() };
        write(&d, &changes, &HashMap::new(), None, &mut plain).unwrap();
        assert_eq!(fs::read_to_string(d.join("b.tex")).unwrap(), "中文二");
        let _ = fs::remove_dir_all(&d);
    }

    #[test]
    fn data_and_code_a_document_reads_go_with_it_and_build_output_does_not() {
        let d = folder("data");
        fs::create_dir_all(d.join("code")).unwrap();
        fs::write(d.join("main.tex"), "\\documentclass{article}\n").unwrap();
        fs::write(d.join("energy.csv"), "x,y\n1,2\n").unwrap();
        fs::write(d.join("code/demo.py"), "print(1)\n").unwrap();
        fs::write(d.join("main.aux"), "x").unwrap();
        fs::write(d.join("main.synctex.gz"), "x").unwrap();
        let found = read_folder(&d);
        let assets: Vec<_> = found.assets.iter().map(|a| a.name.as_str()).collect();
        assert_eq!(assets, ["code/demo.py", "energy.csv"]);
        let _ = fs::remove_dir_all(&d);
    }

    #[test]
    fn a_file_no_main_pulls_in_stays_in_its_own_folder() {
        let d = folder("alone");
        fs::create_dir_all(d.join("notes")).unwrap();
        fs::write(d.join("other.tex"), "\\documentclass{article}\n\\begin{document}\n\\end{document}\n").unwrap();
        fs::write(d.join("notes/draft.tex"), "\\documentclass{article}\n\\begin{document}\nx\n\\end{document}\n")
            .unwrap();
        assert_eq!(root_of(&d.join("notes/draft.tex")), d.join("notes"));
        let _ = fs::remove_dir_all(&d);
    }

    #[test]
    fn names_stay_inside_the_project() {
        let r = Path::new("project");
        assert!(inside(r, "chapters/intro.tex").is_some());
        assert!(inside(r, "../secret.tex").is_none());
        assert!(inside(r, "/etc/passwd").is_none());
        assert!(inside(r, "").is_none());
    }

    fn plain(p: &Path, b: &[u8]) -> io::Result<()> {
        fs::write(p, b)
    }

    #[test]
    fn a_save_renames_writes_and_brings_pictures_along() {
        let mut plain = plain;
        let d = folder("save");
        let old = d.join("old");
        let new = d.join("new");
        fs::create_dir_all(old.join("figures")).unwrap();
        fs::write(old.join("figures/cat.png"), [1, 2, 3]).unwrap();
        fs::write(old.join("a.tex"), "a").unwrap();
        // in place: a.tex becomes b.tex, then gets its new words
        let changes = Changes {
            files: vec![Write { name: "b.tex".into(), text: "b".into() }],
            renamed: vec![("a.tex".into(), "b.tex".into())],
            removed: vec![],
        };
        write(&old, &changes, &HashMap::new(), None, &mut plain).unwrap();
        assert!(!old.join("a.tex").exists());
        assert_eq!(fs::read_to_string(old.join("b.tex")).unwrap(), "b");
        // to a new folder, with a picture pasted in and one brought from the old folder
        let mut added = HashMap::new();
        added.insert("figures/dog.png".to_string(), vec![9]);
        let changes =
            Changes { files: vec![Write { name: "main.tex".into(), text: "m".into() }], ..Default::default() };
        write(&new, &changes, &added, Some((&old, &["figures/cat.png".to_string()])), &mut plain).unwrap();
        assert_eq!(fs::read(new.join("figures/cat.png")).unwrap(), [1, 2, 3]);
        assert_eq!(fs::read(new.join("figures/dog.png")).unwrap(), [9]);
        assert_eq!(fs::read_to_string(new.join("main.tex")).unwrap(), "m");
        assert!(
            write(
                &new,
                &Changes { files: vec![Write { name: "../x.tex".into(), text: String::new() }], ..Default::default() },
                &HashMap::new(),
                None,
                &mut plain
            )
            .is_err()
        );
        let _ = fs::remove_dir_all(&d);
    }
}
