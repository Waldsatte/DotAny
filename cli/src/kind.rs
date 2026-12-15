//! What kind of file a path names, by its extension, and which DotAny tool is its own.

use std::path::Path;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Kind {
    /// Word, rtf, odt, doc, Markdown and plain text: DotAny Text's documents.
    Words,
    /// Other text Text opens: code, data, subtitles.
    Plain,
    Sheets,
    Slides,
    Pdf,
    Books,
    Picture,
    Sound,
    Video,
    Archive,
    Model,
    Molecule,
    Paper,
}

/// A DotAny tool: its program's name and its name in sentences.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Tool {
    pub exe: &'static str,
    pub name: &'static str,
}

pub const TEXT: Tool = Tool { exe: "dotany-text", name: "Text" };
pub const SHEETS: Tool = Tool { exe: "dotany-sheets", name: "Sheets" };
pub const SLIDES: Tool = Tool { exe: "dotany-slides", name: "Slides" };
pub const PDF: Tool = Tool { exe: "dotany-pdf", name: "PDF" };
pub const BOOKS: Tool = Tool { exe: "dotany-books", name: "Books" };
pub const AUDIO: Tool = Tool { exe: "dotany-audio", name: "Audio" };
pub const ARCHIVE: Tool = Tool { exe: "dotany-archive", name: "Archive" };
pub const MODEL: Tool = Tool { exe: "dotany-model", name: "3D" };
pub const MOLECULE: Tool = Tool { exe: "dotany-molecule", name: "Molecule" };
pub const ACADEMIC: Tool = Tool { exe: "dotany-academic", name: "Academic" };

/// The extension in lower case; `.tar.gz` and the like count as one.
pub fn ext(p: &Path) -> String {
    dotany_convert::parts::ext_of(p)
}

pub fn of(p: &Path) -> Option<Kind> {
    Some(match ext(p).as_str() {
        "docx" | "doc" | "rtf" | "odt" | "md" | "markdown" | "txt" => Kind::Words,
        "log" | "json" | "jsonc" | "yaml" | "yml" | "toml" | "ini" | "xml" | "py" | "js" | "mjs" | "ts" | "tsx"
        | "jsx" | "html" | "htm" | "css" | "srt" | "vtt" | "nfo" | "diz" | "ans" => Kind::Plain,
        "xlsx" | "xlsm" | "xls" | "xlsb" | "ods" | "fods" | "csv" | "tsv" | "tab" | "dbf" | "sqlite" | "sqlite3"
        | "db" => Kind::Sheets,
        "pptx" | "ppsx" | "potx" | "pptm" | "ppsm" | "potm" => Kind::Slides,
        "pdf" => Kind::Pdf,
        "epub" | "fb2" | "fbz" | "cbz" | "cbt" | "cb7" | "djvu" | "djv" | "mobi" | "prc" | "azw3" => Kind::Books,
        "jpg" | "jpeg" | "jfif" | "png" | "webp" | "gif" | "bmp" | "ico" | "tif" | "tiff" | "tga" | "qoi" | "pbm"
        | "pgm" | "ppm" | "pnm" | "pam" | "ff" | "farbfeld" | "pcx" | "iff" | "ilbm" | "lbm" => Kind::Picture,
        "mp3" | "flac" | "wav" | "aif" | "aiff" | "ogg" | "oga" | "m4a" | "mod" | "xm" | "s3m" | "it" | "au"
        | "snd" | "voc" => Kind::Sound,
        "mp4" | "m4v" | "mov" | "mkv" | "webm" | "avi" | "wmv" => Kind::Video,
        "zip" | "7z" | "rar" | "tar" | "tar.gz" | "tar.bz2" | "tar.xz" | "tar.zst" | "gz" | "bz2" | "xz" | "zst"
        | "lzh" | "lha" | "cpio" | "ar" | "deb" | "rpm" => Kind::Archive,
        "glb" | "gltf" | "obj" | "stl" | "3mf" | "fbx" | "ply" | "off" | "gcode" | "gco" | "nc" | "vox" => Kind::Model,
        "pdb" | "ent" | "pdbqt" | "cif" | "mmcif" | "sdf" | "sd" | "mol" | "mol2" | "xyz" | "cdx" | "cdxml" => {
            Kind::Molecule
        }
        "tex" | "ltx" | "typ" | "bib" => Kind::Paper,
        _ => return None,
    })
}

/// What people call the kind, in sentences: "an image".
pub fn called(k: Kind) -> &'static str {
    match k {
        Kind::Words | Kind::Plain => "a text file",
        Kind::Sheets => "a table",
        Kind::Slides => "a slide deck",
        Kind::Pdf => "a PDF",
        Kind::Books => "a book",
        Kind::Picture => "an image",
        Kind::Sound => "an audio file",
        Kind::Video => "a video",
        Kind::Archive => "an archive",
        Kind::Model => "a 3D model",
        Kind::Molecule => "a molecule",
        Kind::Paper => "a LaTeX, Typst or BibTeX file",
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A job ends only when the tool's page answers through `job_done`, `job_failed` or `job_write`: a tool that
    /// doesn't list them leaves every job sent to it waiting until its time is up. Each tool's own command list
    /// (its `src-tauri/src/app.rs`) has them, from `dotany_base::handler!` or by name.
    #[test]
    fn every_tool_that_takes_jobs_answers_them() {
        let root = Path::new(env!("CARGO_MANIFEST_DIR")).parent().unwrap();
        for tool in [TEXT, SHEETS, SLIDES, PDF, BOOKS, AUDIO, ARCHIVE, MODEL, MOLECULE, ACADEMIC] {
            let app = root.join(tool.exe.trim_start_matches("dotany-")).join("src-tauri/src/app.rs");
            let src = std::fs::read_to_string(&app).unwrap_or_else(|e| panic!("{}: {e}", app.display()));
            let by_name = ["job::job_done", "job::job_failed", "job::job_write"].iter().all(|c| src.contains(c));
            assert!(src.contains("dotany_base::handler!") || by_name, "{} doesn't answer jobs", tool.name);
        }
    }

    #[test]
    fn kinds_by_extension_in_any_case() {
        assert_eq!(of(Path::new("A.DOCX")), Some(Kind::Words));
        assert_eq!(of(Path::new("x.tar.gz")), Some(Kind::Archive));
        assert_eq!(of(Path::new("p.cif")), Some(Kind::Molecule));
        assert_eq!(of(Path::new("paper.typ")), Some(Kind::Paper));
        assert_eq!(of(Path::new("noext")), None);
    }
}
