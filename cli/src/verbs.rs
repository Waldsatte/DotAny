//! Each command, for each kind of file: which tool's reading or writing does it, or what to use instead.

use crate::answer::{self, Answer};
use crate::args::Call;
use crate::fail::{Fail, What};
use crate::fam::{archive, paged, paper, picture, sheets, sound, video, words};
use crate::kind::{self, ACADEMIC, BOOKS, Kind, MODEL, MOLECULE, PDF, SLIDES};
use serde_json::{Value, json};
use std::path::{Path, PathBuf};

/// What a command gives back, and the files it couldn't do.
pub struct Outcome {
    pub answer: Option<Answer>,
    pub failed: Vec<Fail>,
}

pub fn run(call: &Call) -> Outcome {
    let one = |r: Result<Answer, Fail>| match r {
        Ok(a) => Outcome { answer: Some(a), failed: Vec::new() },
        Err(f) => Outcome { answer: None, failed: vec![f] },
    };
    match call.verb.name {
        "read" => one(on_one(call, read)),
        "info" => one(on_one(call, info)),
        "look" => one(on_one(call, look)),
        "convert" => {
            let mut done = Vec::new();
            let mut failed = Vec::new();
            for f in &call.files {
                match convert(f, call) {
                    Ok(made) => done.push(Answer::Made(made)),
                    Err(e) => failed.push(e),
                }
            }
            let answer = (!done.is_empty()).then(|| answer::join(done));
            Outcome { answer, failed }
        }
        "edit" => {
            let mut done = Vec::new();
            let mut failed = Vec::new();
            for f in &call.files {
                match crate::edit::one(f, call) {
                    Ok(a) => done.push(a),
                    Err(e) => failed.push(e),
                }
            }
            let answer = (!done.is_empty()).then(|| answer::join(done));
            Outcome { answer, failed }
        }
        "merge" => one(merge(call)),
        "extract" => one(archive::extract(&call.files[0], call)),
        "compress" => one(archive::compress(&call.files, call)),
        "cite" => one(paper::cite(&call.query).map(Answer::Text)),
        _ => one(Err(Fail::usage("`dotany mcp` serves the commands; it is started by an MCP client."))),
    }
}

type Each = fn(&Path, &Path, &Call) -> Result<Answer, Fail>;

/// A command on one file, or on one entry of an archive (`--entry`): the entry is read out to a folder of our own and
/// taken as a file of its own kind. `each` is given the file to work on and the file the person named.
fn on_one(call: &Call, each: Each) -> Result<Answer, Fail> {
    let file = &call.files[0];
    if !file.exists() {
        return Err(Fail::at(file, What::Missing));
    }
    match call.get("entry") {
        Some(entry) if kind::of(file) == Some(Kind::Archive) => {
            let (_held, inner) = archive::entry(file, entry, call.password())?;
            let shown = PathBuf::from(format!("{} \u{203a} {entry}", file.display()));
            each(&inner, &inner, call).map_err(|f| Fail { file: Some(shown.display().to_string()), ..f })
        }
        Some(_) => Err(Fail::at(file, What::Usage("--entry is for a file inside an archive.".into()))),
        // a Word, Excel or PowerPoint file with a password: the package inside it, opened with --password
        None if crate::locked::has_password(file) => {
            let work = crate::place::Work::new()?;
            match crate::locked::open(file, call, &work)? {
                Some(o) => each(&o.file, file, call).map_err(crate::locked::of(file)),
                None => each(file, file, call),
            }
        }
        None => each(file, file, call),
    }
}

fn unknown(file: &Path) -> Fail {
    Fail::at(file, What::Unknown)
}

fn not_for(file: &Path, s: &str) -> Fail {
    Fail::at(file, What::NotFor(s.into()))
}

fn read(file: &Path, _shown: &Path, call: &Call) -> Result<Answer, Fail> {
    match kind::of(file).ok_or_else(|| unknown(file))? {
        Kind::Words => words::read(file, call),
        Kind::Plain | Kind::Paper => words::read_plain(file, call),
        Kind::Sheets => sheets::read(file, call),
        Kind::Slides => paged::read(SLIDES, file, call),
        Kind::Pdf => paged::read(PDF, file, call),
        Kind::Books => paged::read(BOOKS, file, call),
        Kind::Video => video::read(file).map(Answer::Text),
        Kind::Archive => archive::list(file, call),
        Kind::Picture => Err(not_for(
            file,
            "A picture has no words to read. Use `dotany info` for its facts, or `dotany look` to see it.",
        )),
        Kind::Sound => {
            Err(not_for(file, "An audio file has no text to read. Use `dotany info` for its length and tags."))
        }
        Kind::Model => Err(not_for(
            file,
            "A 3D model has no words to read. Use `dotany info` for its size and parts, or `dotany look` to see it.",
        )),
        Kind::Molecule => {
            Err(not_for(file, "Use `dotany info` for what the molecule is made of, or `dotany look` to see it."))
        }
    }
}

fn info(file: &Path, _shown: &Path, call: &Call) -> Result<Answer, Fail> {
    match kind::of(file).ok_or_else(|| unknown(file))? {
        Kind::Words => words::info(file),
        Kind::Plain => words::info_plain(file),
        Kind::Sheets => sheets::info(file),
        Kind::Slides => paged::info(SLIDES, file, call),
        Kind::Pdf => paged::info(PDF, file, call),
        Kind::Books => paged::info(BOOKS, file, call),
        Kind::Model => paged::info(MODEL, file, call),
        Kind::Molecule => paged::info(MOLECULE, file, call),
        Kind::Paper => paged::info(ACADEMIC, file, call),
        Kind::Picture => picture::info(file),
        Kind::Sound => sound::info(file),
        Kind::Video => video::info(file).map(Answer::Json),
        Kind::Archive => archive::info(file, call),
    }
}

/// Frames of a film when no moments are named: five, spread over it.
fn spread(seconds: f64) -> Vec<f64> {
    (0..5).map(|i| ((seconds * (0.1 + 0.2 * i as f64)) * 10.0).round() / 10.0).collect()
}

fn look(file: &Path, shown: &Path, call: &Call) -> Result<Answer, Fail> {
    match kind::of(file).ok_or_else(|| unknown(file))? {
        Kind::Words => words::look(file, call),
        Kind::Slides => paged::look(SLIDES, file, call, shown),
        Kind::Pdf => paged::look(PDF, file, call, shown),
        Kind::Books => paged::look(BOOKS, file, call, shown),
        Kind::Model => paged::look(MODEL, file, call, shown),
        Kind::Molecule => paged::look(MOLECULE, file, call, shown),
        Kind::Picture => picture::look(file),
        Kind::Paper if kind::ext(file) == "bib" => {
            Err(not_for(file, "A bibliography has no pages. Use `dotany read` for its entries."))
        }
        Kind::Paper => {
            let work = crate::place::Work::new()?;
            let pdf = work.dir.join("paper.pdf");
            paper::typeset(file, &pdf)?;
            paged::look(PDF, &pdf, call, shown)
        }
        Kind::Video => {
            let at = match call.get("at") {
                Some(t) => crate::range::times(t).unwrap_or_default(),
                None => spread(video::info(file)?["seconds"].as_f64().unwrap_or(0.0)),
            };
            let dir = crate::place::look_dir(shown)?;
            video::frames(file, &at, &dir).map(|p| Answer::Pictures(p, None))
        }
        Kind::Sheets => Err(not_for(file, "A table has no pages to look at. Use `dotany read` for its cells.")),
        Kind::Sound => {
            Err(not_for(file, "An audio file has nothing to render. Use `dotany info` for its length and tags."))
        }
        Kind::Plain => Err(not_for(file, "Use `dotany read` for the text.")),
        Kind::Archive => Err(not_for(file, "Name a file inside it with --entry, or use `dotany read` to list them.")),
    }
}

/// Options that only some kinds take, checked against the file's kind so a wrong one is never silently ignored.
fn only_for(file: &Path, call: &Call, k: Kind) -> Result<(), Fail> {
    let groups: &[(&[&str], &[Kind], &str)] = &[
        (&["width", "height", "crop"], &[Kind::Picture], "images"),
        (&["quality"], &[Kind::Picture], "images"),
        (&["rotate"], &[Kind::Picture, Kind::Pdf], "images and PDFs"),
        (&["keep-pages", "delete-pages"], &[Kind::Pdf], "PDFs"),
        (&["trim", "fade-in", "fade-out", "normalize", "title", "artist", "album"], &[Kind::Sound], "audio files"),
    ];
    for (names, kinds, said) in groups {
        if let Some(n) = names.iter().find(|n| call.has(n)) {
            if !kinds.contains(&k) {
                return Err(Fail::at(file, What::Usage(format!("--{n} is for {said}, not {}.", kind::called(k)))));
            }
        }
    }
    if call.has("pages") && !matches!(k, Kind::Pdf | Kind::Slides) {
        return Err(Fail::at(
            file,
            What::Usage(format!("--pages is for PDFs and slide decks, not {}.", kind::called(k))),
        ));
    }
    Ok(())
}

fn pdf_edits(call: &Call) -> Option<Value> {
    let mut m = serde_json::Map::new();
    if let Some(p) = paged::range_arg(call, "keep-pages") {
        m.insert("keep".into(), p);
    }
    if let Some(p) = paged::range_arg(call, "delete-pages") {
        m.insert("delete".into(), p);
    }
    if let Some(deg) = call.number("rotate") {
        let mut r = json!({ "degrees": deg });
        if let Some(p) = paged::range_arg(call, "pages") {
            r["pages"] = p;
        }
        m.insert("rotate".into(), r);
    }
    if let Some(p) = call.password() {
        m.insert("password".into(), p.into());
    }
    (m.keys().any(|k| k != "password")).then_some(Value::Object(m))
}

fn convert(file: &Path, call: &Call) -> Result<Vec<PathBuf>, Fail> {
    if !file.exists() {
        return Err(Fail::at(file, What::Missing));
    }
    // a Word, Excel or PowerPoint file with a password: converted from the package inside it, opened with --password
    // beside it, and what that makes put beside the file itself
    if crate::locked::has_password(file) {
        let work = crate::place::Work::beside(file)?;
        let Some(o) = crate::locked::open(file, call, &work)? else { return convert_from(file, call) };
        let made = convert_from(&o.file, call).map_err(crate::locked::of(file))?;
        let (dirs, files): (Vec<PathBuf>, Vec<PathBuf>) = made.into_iter().partition(|p| p.is_dir());
        let named: Vec<(PathBuf, Option<String>, String)> = files
            .into_iter()
            .map(|p| {
                let stem = p.file_stem().map(|s| s.to_string_lossy().into_owned());
                let ext = kind::ext(&p);
                (p, stem, ext)
            })
            .collect();
        let mut kept = crate::place::keep_beside(file, &named)?;
        for d in dirs {
            let name = d.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
            kept.push(crate::place::move_dir_beside(file, &d, &name)?);
        }
        return Ok(kept);
    }
    convert_from(file, call)
}

fn convert_from(file: &Path, call: &Call) -> Result<Vec<PathBuf>, Fail> {
    let k = kind::of(file).ok_or_else(|| unknown(file))?;
    only_for(file, call, k)?;
    let to = call.get("to").map(|t| t.trim_start_matches('.').to_lowercase());
    let to = to.as_deref();
    let need_to = |can: &[&str]| -> Result<String, Fail> {
        to.map(str::to_string)
            .ok_or_else(|| Fail::at(file, What::Usage(format!("Say which format with --to: {}.", can.join(", ")))))
    };
    let cant = |to: &str, can: &[&str]| {
        Fail::at(file, What::CantMake { to: to.into(), can: can.iter().map(|s| s.to_string()).collect() })
    };
    match k {
        Kind::Words | Kind::Plain => words::convert(file, call, &need_to(&["pdf", "docx", "md", "txt"])?),
        // a workbook with macros becomes an .xlsx through Sheets' own Save As, which keeps its styles, charts and pivot
        // tables and leaves out only the macros; the converter would keep the cells alone
        Kind::Sheets if kind::ext(file) == "xlsm" && to == Some("xlsx") => {
            paged::save(crate::kind::SHEETS, file, call, "xlsx", json!({}))
        }
        Kind::Sheets => sheets::convert(file, &need_to(&["xlsx", "csv", "tsv"])?),
        Kind::Picture => picture::convert(file, call, to),
        Kind::Sound => sound::convert(file, call, to),
        Kind::Slides => match need_to(&["pdf", "png"])?.as_str() {
            "pdf" => paged::save(SLIDES, file, call, "pdf", json!({})),
            "png" => paged::pictures_beside(SLIDES, file, call),
            t => Err(cant(t, &["pdf", "png"])),
        },
        Kind::Pdf => match (pdf_edits(call), to) {
            (Some(args), None | Some("pdf")) => paged::make(PDF, "pages", file, &[], args, "pdf"),
            (Some(_), Some(_)) => Err(Fail::at(file, What::Usage(
                "Changes to pages make a new PDF: leave out --to, or convert the new PDF afterwards.".into(),
            ))),
            (None, Some("docx")) => paged::save(PDF, file, call, "docx", json!({})),
            (None, Some("png")) => paged::pictures_beside(PDF, file, call),
            (None, Some(t)) => Err(cant(t, &["docx", "png"])),
            (None, None) => Err(Fail::at(file, What::Usage(
                "Say what to make: --to docx or png, or change pages with --keep-pages, --delete-pages or --rotate.".into(),
            ))),
        },
        Kind::Archive => {
            let t = need_to(&["zip", "7z", "tar"])?;
            if !matches!(t.as_str(), "zip" | "7z" | "tar") {
                return Err(cant(&t, &["zip", "7z", "tar"]));
            }
            dotany_convert::convert(&[file.to_path_buf()], &t, &Default::default(), |_| {})
                .map_err(|e| crate::fail::from_reason(&e.file, &e.reason))
        }
        Kind::Model => {
            let t = need_to(&["glb", "obj", "stl"])?;
            let read_here = matches!(kind::ext(file).as_str(), "glb" | "gltf" | "obj" | "stl" | "3mf" | "ply" | "off");
            if read_here && matches!(t.as_str(), "glb" | "obj" | "stl") {
                dotany_convert::convert(&[file.to_path_buf()], &t, &Default::default(), |_| {})
                    .map_err(|e| crate::fail::from_reason(&e.file, &e.reason))
            } else {
                paged::save(MODEL, file, call, &t, json!({}))
            }
        }
        Kind::Molecule => {
            let t = need_to(&["pdb", "cif", "sdf", "mol", "mol2", "xyz", "png"])?;
            paged::save(MOLECULE, file, call, &t, json!({}))
        }
        Kind::Paper => match (kind::ext(file).as_str(), need_to(&["pdf", "docx"])?.as_str()) {
            ("bib", t) => Err(cant(t, &[])),
            (_, "pdf") => {
                let work = crate::place::Work::new()?;
                let pdf = work.dir.join("paper.pdf");
                paper::typeset(file, &pdf)?;
                crate::place::keep_beside(file, &[(pdf, None, "pdf".into())])
            }
            ("tex" | "ltx", "docx") => paged::save(ACADEMIC, file, call, "docx", json!({})),
            ("typ", "docx") => Err(cant("docx", &["pdf"])),
            (_, t) => Err(cant(t, &["pdf", "docx"])),
        },
        Kind::Video => Err(not_for(file, "DotAny doesn't convert videos. Use `dotany edit` to cut one or change its title or cover.")),
        Kind::Books => Err(not_for(file, "DotAny doesn't change books. Use `dotany read` for the text.")),
    }
}

fn merge(call: &Call) -> Result<Answer, Fail> {
    for f in &call.files {
        if kind::of(f) != Some(Kind::Pdf) {
            return Err(Fail::at(f, What::Usage("`dotany merge` joins PDFs only.".into())));
        }
        if !f.exists() {
            return Err(Fail::at(f, What::Missing));
        }
    }
    let mut args = serde_json::Map::new();
    if let Some(p) = call.password() {
        args.insert("password".into(), p.into());
    }
    paged::make(PDF, "merge", &call.files[0], &call.files[1..], Value::Object(args), "pdf").map(Answer::Made)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::args::{Asked, parse};

    fn call(line: &str) -> Call {
        match parse(&line.split_whitespace().map(String::from).collect::<Vec<_>>()).unwrap() {
            Asked::Run(c) => c,
            _ => unreachable!(),
        }
    }

    #[test]
    fn an_option_for_another_kind_is_refused_not_ignored() {
        let c = call("convert a.mp3 --width 300");
        let e = only_for(Path::new("a.mp3"), &c, Kind::Sound).unwrap_err();
        assert_eq!(e.sentence(), "--width is for images, not an audio file.");
        let c = call("convert a.pdf --rotate 90 --pages 2");
        assert!(only_for(Path::new("a.pdf"), &c, Kind::Pdf).is_ok());
    }

    #[test]
    fn pdf_changes_go_to_the_tool_as_written() {
        let c = call("convert a.pdf --delete-pages 2,5 --rotate 90 --pages 1");
        assert_eq!(pdf_edits(&c).unwrap(), json!({ "delete": "2,5", "rotate": { "degrees": 90, "pages": "1" } }));
        assert!(pdf_edits(&call("convert a.pdf --to png")).is_none());
    }

    #[test]
    fn five_frames_spread_over_a_film() {
        assert_eq!(spread(100.0), vec![10.0, 30.0, 50.0, 70.0, 90.0]);
    }
}
