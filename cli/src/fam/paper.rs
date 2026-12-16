//! Papers: typesetting LaTeX and Typst with DotAny Academic's own engines, and citing works from the Zotero library on
//! this computer.
//!
//! Typesetting goes through Academic's engine crate, the same calls Academic makes when it saves a PDF, with its kit
//! and package cache found where Academic keeps them; a package that isn't cached yet is fetched as Academic fetches it.
//! A TeX distribution or a Typst installed on this computer sets the paper instead, as in Academic, unless Academic's
//! settings turn them off; an installed TeX uses its own packages and never the network.
//! Citing asks the Zotero program on this computer (127.0.0.1); a DOI the library doesn't have, or any DOI when Zotero
//! can't be asked, is looked up at doi.org as Academic does when a DOI is pasted. Only the DOI is sent.

use crate::fail::{Fail, What};
use dotany_academic_engine::doi::Lookup;
use dotany_academic_engine::logs::{Stopped, Warning};
use dotany_academic_engine::prepare::EpsKind;
use dotany_academic_engine::project::{self, Found};
use dotany_academic_engine::zotero::{self, Status, Work};
use dotany_academic_engine::{Answer, Engine, File, Near, Request, engines};
use std::fs;
use std::path::{Path, PathBuf};

/// The id the engine keeps this run's project under.
const PROJECT: &str = "dotany";

pub fn typeset(p: &Path, pdf: &Path) -> Result<Vec<String>, Fail> {
    let ext = project::ext_of(&p.to_string_lossy());
    if !["tex", "ltx", "typ"].contains(&ext.as_str()) {
        return Err(Fail::at(p, What::NotFor("Only LaTeX (.tex, .ltx) and Typst (.typ) files are typeset.".into())));
    }
    if !p.is_file() {
        return Err(Fail::at(p, What::Missing));
    }
    let data = engines::data_dir();
    if !engines::ready(&data) {
        return Err(Fail::at(p, What::NoTool("Academic")));
    }
    let found = project::read(p).ok_or_else(|| Fail::at(p, What::Unreadable))?;
    let main = main_of(&found);
    let root = PathBuf::from(&found.root);
    let mut files: Vec<File> = found
        .files
        .iter()
        .map(|f| File { name: f.name.clone(), bytes: f.text.replace("\r\n", "\n").replace('\r', "\n").into_bytes() })
        .collect();
    for a in &found.assets {
        if let Some(bytes) = project::inside(&root, &a.name).and_then(|at| fs::read(at).ok()) {
            files.push(File { name: a.name.clone(), bytes });
        }
    }
    let names = files.iter().map(|f| f.name.clone()).collect();
    // a folder of this run's own: the engine empties the one it is given
    let work = std::env::temp_dir().join(format!("dotany-typeset-{}", std::process::id()));
    let mut engine = Engine::new(engines::setup(&data, work.clone()));
    // DotAny's offline mode holds for the command too: only packages already on this computer are used
    engine.set_without_network(engines::offline_mode());
    let answer = engine.typeset(Request {
        project: PROJECT.into(),
        main: main.clone(),
        names,
        changed: files,
        final_copy: true,
    });
    let bytes = match &answer {
        Answer::Ok { run, .. } => engine.pdf(PROJECT, *run),
        _ => None,
    };
    drop(engine);
    let _ = fs::remove_dir_all(&work);
    let at = root.join(&main);
    match answer {
        Answer::Ok { near, warnings, .. } => {
            let bytes = bytes.ok_or_else(|| Fail::at(&at, What::Failed("the engine made no PDF".into())))?;
            fs::write(pdf, bytes).map_err(|_| Fail::at(pdf, What::Unwritable))?;
            Ok(near_sentences(&near).into_iter().chain(warnings.iter().map(warning_sentence)).collect())
        }
        Answer::Stopped { at: stop, .. } => Err(Fail::at(&at, What::Typeset(stop_sentence(&stop, &main)))),
        Answer::Offline { package } => Err(Fail::at(&at, What::Typeset(offline_sentence(&package)))),
        Answer::Uninstalled { package, manager } => {
            Err(Fail::at(&at, What::Typeset(uninstalled_sentence(&package, &manager))))
        }
        Answer::NoEngine { .. } => Err(Fail::at(&at, What::NoTool("Academic"))),
        Answer::Resend => Err(Fail::at(&at, What::Failed("the engine lost the paper's files".into()))),
    }
}

/// The file the paper is set from, as Academic picks it: the file named when it begins a document (or, in Typst, no
/// other file includes it), else the one in its folder that does, the shallowest, one named like a main file, then
/// the one that pulls in the most others.
fn main_of(found: &Found) -> String {
    let opened = found.opened.clone();
    let texts: Vec<(&str, &str)> = found.files.iter().map(|f| (f.name.as_str(), f.text.as_str())).collect();
    if project::ext_of(&opened) == "typ" {
        let typs: Vec<_> = texts.iter().filter(|(n, _)| project::ext_of(n) == "typ").collect();
        let pulled: Vec<String> =
            typs.iter().flat_map(|(n, t)| t.lines().filter_map(|l| typst_include(l, n)).collect::<Vec<_>>()).collect();
        if !pulled.contains(&opened) {
            return opened;
        }
        let depth = |n: &str| n.matches('/').count();
        let is_main = |n: &str| n.rsplit('/').next().is_some_and(|f| f.eq_ignore_ascii_case("main.typ"));
        let mut free: Vec<&str> = typs.iter().map(|(n, _)| *n).filter(|n| !pulled.iter().any(|p| p == n)).collect();
        free.sort_by_key(|n| (depth(n), !is_main(n)));
        return free.first().map_or(opened, |n| n.to_string());
    }
    let opened_text = texts.iter().find(|(n, _)| *n == opened).map_or("", |(_, t)| t);
    if tex_score(&opened, opened_text).is_some() {
        return opened;
    }
    texts
        .iter()
        .filter(|(n, _)| matches!(project::ext_of(n).as_str(), "tex" | "ltx"))
        .filter_map(|(n, t)| tex_score(n, t).map(|s| (s, *n)))
        .min()
        .map_or(opened, |(_, n)| n.to_string())
}

/// How a LaTeX file ranks as the main one, lowest first; None when it doesn't begin a document.
fn tex_score(name: &str, text: &str) -> Option<i64> {
    let body: Vec<&str> = text.lines().map(uncommented).collect();
    let joined = body.join("\n");
    let class = joined.find("\\documentclass")?;
    joined.find("\\begin{document}")?;
    let after = &joined[class + "\\documentclass".len()..];
    let after = if after.trim_start().starts_with('[') { after.split_once(']').map_or("", |x| x.1) } else { after };
    let kind = after.trim_start().strip_prefix('{').and_then(|a| a.split_once('}')).map_or("", |x| x.0.trim());
    if kind == "standalone" || kind == "subfiles" {
        return None;
    }
    let depth = name.matches('/').count() as i64;
    let file = name.rsplit('/').next().unwrap_or(name).to_ascii_lowercase();
    let named = ["main", "thesis", "paper", "manuscript", "report", "article", "document"]
        .iter()
        .any(|m| file == format!("{m}.tex"));
    let pulls = body
        .iter()
        .filter(|l| ["\\input", "\\include", "\\subfile", "\\import", "\\subimport"].iter().any(|k| l.contains(k)))
        .count() as i64;
    Some(depth * 1000 - if named { 100 } else { 0 } - pulls)
}

/// A LaTeX line without its comment (a `%` not escaped).
fn uncommented(line: &str) -> &str {
    let b = line.as_bytes();
    let cut = (0..b.len()).find(|&i| b[i] == b'%' && (i == 0 || b[i - 1] != b'\\'));
    &line[..cut.unwrap_or(line.len())]
}

/// The file a Typst line includes (`#include "chapters/intro.typ"`), as a name in the project: relative to the
/// including file's folder, or to the project's root when it starts with "/".
fn typst_include(line: &str, from: &str) -> Option<String> {
    let rest = line.trim_start().strip_prefix("#include")?.trim_start().strip_prefix('"')?;
    let target = &rest[..rest.find('"')?];
    let base = if target.starts_with('/') { "" } else { from.rsplit_once('/').map_or("", |x| x.0) };
    let mut parts: Vec<&str> = base.split('/').filter(|s| !s.is_empty()).collect();
    for s in target.split('/') {
        match s {
            "" | "." => {}
            ".." => {
                parts.pop();
            }
            s => parts.push(s),
        }
    }
    Some(parts.join("/"))
}

/// Where the engine stopped and why, as one sentence: `chapters/intro.tex:12: Undefined control sequence.`
fn stop_sentence(s: &Stopped, main: &str) -> String {
    let file = if s.file.is_empty() { main } else { s.file.as_str() };
    let place = if s.line > 0 { format!("{file}:{}", s.line) } else { file.to_string() };
    let why = if s.message == "font" {
        format!("The font {} isn't installed on this computer.", s.font.as_deref().unwrap_or("named here"))
    } else {
        let m = s.message.trim().trim_start_matches("! ").trim();
        let m = if m.is_empty() { "The document can't be typeset here" } else { m };
        let mut why = m.to_string();
        if !why.ends_with(['.', '?', '!']) {
            why.push('.');
        }
        let context = s.context.trim();
        if !context.is_empty() {
            why.push_str(&format!(" The line reads: {context}"));
        }
        why
    };
    format!("Typesetting stopped at {place}: {why}")
}

fn offline_sentence(package: &str) -> String {
    if engines::offline_mode() {
        return format!(
            "The package {package} isn't on this computer, and DotAny's offline mode is on, so it isn't downloaded. \
             Turn offline mode off in DotAny's settings, then try again."
        );
    }
    format!(
        "The package {package} isn't on this computer and couldn't be fetched: there's no connection to the internet. \
         Connect, then try again."
    )
}

fn uninstalled_sentence(package: &str, manager: &str) -> String {
    format!(
        "The TeX installed on this computer doesn't have {package}. Install it with {manager}, or turn off \
         \"Use installed TeX and Typst\" in DotAny Academic's settings to typeset with Academic's own engine."
    )
}

/// Academic's name for a TeX Gyre face that stood in for a font of a pdfLaTeX template.
fn face_of(gyre: &str) -> &str {
    match gyre {
        "termes" => "Times",
        "pagella" => "Palatino",
        "heros" => "Helvetica",
        "cursor" => "Courier",
        "bonum" => "Bookman",
        "schola" => "New Century Schoolbook",
        "adventor" => "Avant Garde",
        g => g,
    }
}

/// What was stood in for, as Academic says it under the pages.
fn near_sentences(near: &Near) -> Vec<String> {
    let mut out = Vec::new();
    // the body face first; the sans and mono faces swapped with it aren't worth a mention of their own
    if let Some(g) = near.fonts.first() {
        let mut gyre = g.clone();
        if let Some(c) = gyre.get_mut(0..1) {
            c.make_ascii_uppercase();
        }
        out.push(format!("{} substituted with TeX Gyre {gyre}.", face_of(g)));
    }
    let preview = near.eps.iter().filter(|(_, k)| matches!(k, EpsKind::Preview)).count();
    let frame = near.eps.len() - preview;
    let images = |n: usize| if n == 1 { "1 EPS image".to_string() } else { format!("{n} EPS images") };
    if preview > 0 {
        out.push(format!("{} showing preview only.", images(preview)));
    }
    if frame > 0 {
        out.push(format!(
            "{} shown as {} only.",
            images(frame),
            if frame == 1 { "placeholder" } else { "placeholders" }
        ));
    }
    if !near.missing.is_empty() {
        out.push(format!("Missing glyphs in font: {}.", near.missing.join(" ")));
    }
    out
}

fn warning_sentence(w: &Warning) -> String {
    match w {
        Warning::Ref { key } => format!("Label {key} not found."),
        Warning::Cite { key } => format!("Reference {key} not found."),
        Warning::Twice { key } => format!("Duplicate label {key}."),
        Warning::Wide { file, line, pt } => {
            let place = if *line > 0 {
                format!("{file}:{line}: ")
            } else if file.is_empty() {
                String::new()
            } else {
                format!("{file}: ")
            };
            format!("{place}Overflows margin by {:.1} mm.", pt * 25.4 / 72.27)
        }
    }
}

// ---------- citing ----------

fn library(sentence: impl Into<String>) -> Fail {
    Fail { file: None, what: What::Library(sentence.into()) }
}

/// The DOI in what was typed, as Zotero keeps it: bare (`10.1038/nature14539`), with any `doi:` or doi.org address
/// in front taken off. None when it isn't a DOI.
fn doi_of(typed: &str) -> Option<String> {
    let t = typed.trim();
    let lower = t.to_ascii_lowercase();
    let mut bare = t;
    for front in
        ["https://doi.org/", "http://doi.org/", "https://dx.doi.org/", "http://dx.doi.org/", "doi.org/", "doi:"]
    {
        if lower.starts_with(front) {
            bare = t[front.len()..].trim_start();
            break;
        }
    }
    let (prefix, suffix) = bare.split_once('/')?;
    let registrant = prefix.strip_prefix("10.")?;
    let ok = !registrant.is_empty()
        && registrant.chars().all(|c| c.is_ascii_digit() || c == '.')
        && !suffix.is_empty()
        && !bare.contains(char::is_whitespace);
    ok.then(|| bare.to_string())
}

/// An entry as the paper cites it: under the key its writer gave it in Zotero, and with the DOI Zotero has when the
/// export left it out.
fn as_cited(entry: &str, w: &Work) -> String {
    let mut e = entry.trim().to_string();
    if !w.cite_key.is_empty() {
        if let (Some(open), Some(comma)) = (e.find('{'), e.find(',')) {
            if open < comma {
                e.replace_range(open + 1..comma, &w.cite_key);
            }
        }
    }
    let has_doi = e.lines().any(|l| l.trim_start().to_ascii_lowercase().starts_with("doi"));
    if !w.doi.is_empty() && !has_doi {
        if let Some(end) = e.rfind('}') {
            let body = e[..end].trim_end();
            let sep = if body.ends_with(',') { "" } else { "," };
            e = format!("{body}{sep}\n\tdoi = {{{}}}\n}}", w.doi);
        }
    }
    e
}

fn zotero_home() -> PathBuf {
    std::env::var_os(if cfg!(windows) { "USERPROFILE" } else { "HOME" }).map(PathBuf::from).unwrap_or_default()
}

pub fn cite(query: &str) -> Result<String, Fail> {
    let query = query.trim();
    if query.is_empty() {
        return Err(Fail::usage("Say what to cite: an author, a title, a year, or a DOI."));
    }
    let doi = doi_of(query);
    let from_zotero = in_zotero(query, doi.as_deref());
    let Some(doi) = doi else { return from_zotero };
    match from_zotero {
        Ok(found) => Ok(found),
        // DotAny's offline mode: doi.org isn't asked
        Err(why) if engines::offline_mode() => {
            Err(library(format!("{} DotAny's offline mode is on, so the DOI isn't looked up online.", why.sentence())))
        }
        Err(why) => match dotany_academic_engine::doi::look_up(&doi) {
            Lookup::Found(entry) => Ok(entry + "\n"),
            Lookup::Missing => Err(library(format!(
                "No work has the DOI {doi}, in the Zotero library or at doi.org. Check it and try again."
            ))),
            // doi.org couldn't be reached: what Zotero said, and that the lookup online failed too
            Lookup::Offline => Err(library(format!(
                "{} Looking the DOI up online didn't work either: there's no connection to doi.org.",
                why.sentence()
            ))),
        },
    }
}

/// The works in the Zotero library on this computer that match, as BibTeX.
fn in_zotero(query: &str, doi: Option<&str>) -> Result<String, Fail> {
    let code = zotero::ask(zotero::BASE, "2").map(|(code, _)| code);
    match zotero::status_of(code, zotero::installed(&zotero_home())) {
        Status::Ready => {}
        Status::Off => {
            return Err(library(
                "Zotero doesn't let other programs read its library yet. In Zotero, open Settings › Advanced and \
                 turn on \"Allow other applications on this computer to communicate with Zotero\", then try again.",
            ));
        }
        Status::Old => return Err(library("This Zotero is too old to be read. Update to Zotero 7, then try again.")),
        Status::Closed | Status::None => return Err(library("Zotero isn't open. Open Zotero, then try again.")),
    }
    let url = match doi {
        Some(d) => zotero::doi_search_url(d),
        None => zotero::search_url(query),
    };
    let url = url.ok_or_else(|| Fail::usage("Say what to cite: an author, a title, a year, or a DOI."))?;
    let (code, body) =
        zotero::ask(&url, "4").ok_or_else(|| library("Zotero isn't open. Open Zotero, then try again."))?;
    if !(200..300).contains(&code) {
        return Err(library("Zotero didn't answer the search. Try again in a moment."));
    }
    let mut works = zotero::works(&body);
    if let Some(d) = doi {
        works.retain(|w| w.doi.eq_ignore_ascii_case(d));
    }
    let mut entries = Vec::new();
    for w in &works {
        let Some(url) = zotero::bibtex_url(&w.key) else { continue };
        let Some((200..=299, body)) = zotero::ask(&url, "8") else { continue };
        if let Some(entry) = zotero::bibtex(&body) {
            entries.push(as_cited(&entry, w));
        }
    }
    if entries.is_empty() {
        let what = if doi.is_some() { "this DOI" } else { "it" };
        return Err(library(format!(
            "Nothing in the Zotero library matches \"{query}\". Add {what} to Zotero, then try again."
        )));
    }
    Ok(entries.join("\n\n") + "\n")
}

#[cfg(test)]
mod tests {
    use super::*;
    use dotany_academic_engine::project::TextFile;

    fn found(opened: &str, files: &[(&str, &str)]) -> Found {
        Found {
            root: ".".into(),
            opened: opened.into(),
            files: files
                .iter()
                .map(|(n, t)| TextFile { name: n.to_string(), text: t.to_string(), encoding: None })
                .collect(),
            assets: vec![],
            cut: false,
        }
    }

    const DOC: &str = "\\documentclass{article}\n\\begin{document}\n\\input{chapters/intro}\n\\end{document}\n";

    #[test]
    fn a_chapter_is_set_from_the_paper_it_belongs_to() {
        let f =
            found("chapters/intro.tex", &[("chapters/intro.tex", "Hello."), ("thesis.tex", DOC), ("notes.tex", "x")]);
        assert_eq!(main_of(&f), "thesis.tex");
        // a document named is set from itself, whatever else is in its folder
        let f = found("draft.tex", &[("draft.tex", DOC), ("main.tex", DOC)]);
        assert_eq!(main_of(&f), "draft.tex");
        // a standalone picture isn't a paper; a commented-out class doesn't count
        let f = found("fig.tex", &[("fig.tex", "\\documentclass{standalone}\n\\begin{document}x\\end{document}")]);
        assert_eq!(main_of(&f), "fig.tex");
        assert_eq!(tex_score("a.tex", "% \\documentclass{article}\n\\begin{document}"), None);
    }

    #[test]
    fn a_typst_chapter_is_set_from_the_file_that_includes_it() {
        let f = found(
            "parts/one.typ",
            &[("parts/one.typ", "= One"), ("main.typ", "#include \"parts/one.typ\""), ("other.typ", "x")],
        );
        assert_eq!(main_of(&f), "main.typ");
        assert_eq!(typst_include("#include \"../a/b.typ\"", "x/y/c.typ").as_deref(), Some("x/a/b.typ"));
        assert_eq!(typst_include("#include \"/top.typ\"", "x/c.typ").as_deref(), Some("top.typ"));
    }

    #[test]
    fn a_stop_names_the_file_and_line_and_why() {
        let s = Stopped {
            file: "chapters/intro.tex".into(),
            line: 12,
            message: "Undefined control sequence".into(),
            context: "Some \\foo".into(),
            font: None,
        };
        assert_eq!(
            stop_sentence(&s, "main.tex"),
            "Typesetting stopped at chapters/intro.tex:12: Undefined control sequence. The line reads: Some \\foo"
        );
        let s = Stopped {
            file: String::new(),
            line: 0,
            message: "font".into(),
            context: String::new(),
            font: Some("SimSun".into()),
        };
        assert_eq!(
            stop_sentence(&s, "main.tex"),
            "Typesetting stopped at main.tex: The font SimSun isn't installed on this computer."
        );
    }

    #[test]
    fn warnings_are_said_as_academic_says_them() {
        assert_eq!(warning_sentence(&Warning::Ref { key: "fig:a".into() }), "Label fig:a not found.");
        assert_eq!(warning_sentence(&Warning::Cite { key: "knuth84".into() }), "Reference knuth84 not found.");
        assert_eq!(warning_sentence(&Warning::Twice { key: "eq:1".into() }), "Duplicate label eq:1.");
        assert_eq!(
            warning_sentence(&Warning::Wide { file: "main.tex".into(), line: 40, pt: 10.0 }),
            "main.tex:40: Overflows margin by 3.5 mm."
        );
        let near = Near {
            fonts: vec!["termes".into(), "heros".into()],
            eps: vec![
                ("a.eps".into(), EpsKind::Preview),
                ("b.eps".into(), EpsKind::Frame),
                ("c.eps".into(), EpsKind::Frame),
            ],
            missing: vec!["龘".into()],
        };
        assert_eq!(
            near_sentences(&near),
            vec![
                "Times substituted with TeX Gyre Termes.",
                "1 EPS image showing preview only.",
                "2 EPS images shown as placeholders only.",
                "Missing glyphs in font: 龘.",
            ]
        );
        assert!(offline_sentence("ctex").starts_with("The package ctex isn't on this computer"));
        assert!(
            uninstalled_sentence("ctex.sty", "tlmgr")
                .starts_with("The TeX installed on this computer doesn't have ctex.sty. Install it with tlmgr")
        );
    }

    #[test]
    fn a_doi_is_told_from_other_words() {
        assert_eq!(doi_of(" 10.1038/nature14539 ").as_deref(), Some("10.1038/nature14539"));
        assert_eq!(doi_of("https://doi.org/10.1145/3065386").as_deref(), Some("10.1145/3065386"));
        assert_eq!(doi_of("doi:10.48550/arXiv.1706.03762").as_deref(), Some("10.48550/arXiv.1706.03762"));
        assert_eq!(doi_of("attention is all you need"), None);
        assert_eq!(doi_of("10.1038"), None);
        assert_eq!(doi_of("10.x/abc"), None);
    }

    #[test]
    fn an_entry_takes_its_writers_key_and_its_doi() {
        let w = Work {
            key: "ABCD1234".into(),
            title: "Deep learning".into(),
            who: "LeCun et al.".into(),
            family: "LeCun".into(),
            year: "2015".into(),
            doi: "10.1038/nature14539".into(),
            cite_key: "lecun2015".into(),
        };
        let entry = "@article{lecun_deep_2015,\n\ttitle = {Deep learning},\n\tyear = {2015}\n}";
        assert_eq!(
            as_cited(entry, &w),
            "@article{lecun2015,\n\ttitle = {Deep learning},\n\tyear = {2015},\n\tdoi = {10.1038/nature14539}\n}"
        );
        let with = "@article{x,\n\tdoi = {10.1038/nature14539}\n}";
        assert_eq!(as_cited(with, &Work { cite_key: String::new(), ..w }), with);
    }
}
