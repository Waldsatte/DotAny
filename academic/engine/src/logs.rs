//! What the engines say, read: where a run stopped and why, what TeX warned of, which fonts were stood in for.
//! Tectonic writes its own lines ("error: chapters/model:5: Undefined control sequence", "warning: a:3: Overfull
//! \hbox …") beside TeX's transcript ("! Undefined control sequence.", "l.5   I_D = \fracc"); the .log has the
//! warnings LaTeX writes about references and labels. Typst writes one line a problem with the file's full path:
//! "\\?\C:\…\ch.typ:2:12: error: unclosed delimiter".

use serde::Serialize;

/// Where a run stopped. `file` is the project's own name for the file, or empty when it isn't one of them.
#[derive(Debug, Clone, Default, PartialEq, Serialize)]
pub struct Stopped {
    pub file: String,
    pub line: u32,
    /// TeX's message, or "font" when fontspec found no font of the name in `font`
    pub message: String,
    /// the words of the line up to where TeX stopped
    pub context: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub font: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(tag = "kind", rename_all = "lowercase")]
pub enum Warning {
    /// a \ref to a label no file sets
    Ref { key: String },
    /// a \cite of a key no bibliography has
    Cite { key: String },
    /// a label set twice
    Twice { key: String },
    /// a line wider than the text block, by `pt`
    Wide { file: String, line: u32, pt: f64 },
}

/// A file name as the project knows it: Tectonic leaves .tex off.
fn own_name(name: &str, names: &[String]) -> String {
    if names.iter().any(|n| n == name) {
        return name.to_string();
    }
    let with = format!("{name}.tex");
    if names.iter().any(|n| *n == with) { with } else { String::new() }
}

/// "error: <file>:<line>: <message>" or "warning: …" on a line of its own: the file, line and the rest.
fn located<'a>(line: &'a str, lead: &str) -> Option<(&'a str, u32, &'a str)> {
    let rest = line.strip_prefix(lead)?;
    // the file may hold a colon itself (a drive letter); the line number is the last ":<digits>: " in it
    let mut at = 0;
    while let Some(k) = rest[at..].find(": ") {
        let end = at + k;
        let head = &rest[..end];
        if let Some(colon) = head.rfind(':') {
            if let Ok(n) = head[colon + 1..].parse::<u32>() {
                return Some((&head[..colon], n, &rest[end + 2..]));
            }
        }
        at = end + 2;
    }
    None
}

/// Whether TeX stopped while reading what an earlier pass wrote down, not the source: in a .bbl or .toc it names
/// ("error: main.bbl:26: ..."), or in an .aux cut off mid-line, which TeX blames on the \begin{document} line that
/// reads it while naming one of the commands only an .aux holds.
pub fn stopped_in_notes(out: &str) -> bool {
    const NOTES: [&str; 6] = [".aux", ".toc", ".lof", ".lot", ".bbl", ".out"];
    const AUX_ONLY: [&str; 6] = ["\\@newl@bel", "\\@writefile", "\\@input", "\\bibcite", "\\@setckpt", "\\@testdef"];
    out.lines().filter_map(|l| l.strip_prefix("error: ")).any(|r| {
        let in_notes = r.split_once(':').is_some_and(|(file, rest)| {
            NOTES.iter().any(|e| file.ends_with(e))
                && rest.split(':').next().is_some_and(|n| !n.is_empty() && n.chars().all(|c| c.is_ascii_digit()))
        });
        in_notes
            || AUX_ONLY
                .iter()
                .any(|c| r.split(c).nth(1).is_some_and(|after| !after.starts_with(|ch: char| ch.is_ascii_alphabetic())))
    })
}

pub fn stopped(out: &str, names: &[String]) -> Stopped {
    let mut s = Stopped::default();
    let mut tex_message = None;
    if let Some((file, line, message)) = out.lines().find_map(|l| located(l, "error: ")) {
        s.file = own_name(file, names);
        s.line = line;
        tex_message = Some(message.to_string());
    }
    s.context = out
        .lines()
        .find_map(|l| l.strip_prefix("l.").and_then(|r| r.split_once(' ')).map(|(_, words)| words.to_string()))
        .unwrap_or_default();
    // fontspec: 'The font "Foo" cannot be found.', its words sometimes broken over two lines
    let flat = out.split_whitespace().collect::<Vec<_>>().join(" ");
    if let Some(at) = flat.find("The font \"") {
        let rest = &flat[at + 10..];
        if let Some(end) = rest.find('"') {
            if rest[end..].starts_with("\" cannot be found") {
                s.font = Some(rest[..end].to_string());
                s.message = "font".into();
                s.context.clear();
                return s;
            }
        }
    }
    let bang = out.lines().find_map(|l| l.strip_prefix("! ")).map(str::to_string);
    // biber stops with "ERROR - ..." lines, or, when it fails before it can say so, with Perl's own words in what
    // Tectonic quotes as its stderr; Tectonic's own last line then only says that the external tool failed
    let stderr = out.split_once("error: its stderr was:").and_then(|(_, rest)| {
        rest.lines().map(str::trim).find(|l| !l.is_empty() && !l.starts_with("====") && !l.starts_with("error: "))
    });
    let biber = out
        .lines()
        .find_map(|l| l.strip_prefix("ERROR - "))
        .or(stderr)
        .filter(|_| out.contains("external tool"))
        .map(|m| format!("biber: {m}"));
    s.message = bang.or(tex_message).or(biber).unwrap_or_else(|| out.trim().lines().last().unwrap_or("").to_string());
    s
}

/// The LaTeX warning "… `key' on page …" or "… `key' multiply defined": the key between the quotes.
fn quoted_after<'a>(text: &'a str, lead: &str) -> Vec<&'a str> {
    let mut keys = Vec::new();
    let mut from = 0;
    while let Some(k) = text[from..].find(lead) {
        let rest = &text[from + k + lead.len()..];
        from += k + lead.len();
        let Some(open) = rest.chars().next() else { break };
        if !matches!(open, '`' | '\'' | '"') {
            continue;
        }
        let body = &rest[open.len_utf8()..];
        if let Some(end) = body.find(['\'', '"']) {
            keys.push(&body[..end]);
        }
    }
    keys
}

pub fn warnings(out: &str, log: &str, names: &[String]) -> Vec<Warning> {
    let mut list: Vec<Warning> = Vec::new();
    let mut add = |w: Warning| {
        if !list.contains(&w) {
            list.push(w)
        }
    };
    for key in quoted_after(log, "LaTeX Warning: Reference ") {
        add(Warning::Ref { key: key.into() });
    }
    for key in quoted_after(log, "LaTeX Warning: Citation ") {
        add(Warning::Cite { key: key.into() });
    }
    for key in quoted_after(log, "LaTeX Warning: Label ") {
        add(Warning::Twice { key: key.into() });
    }
    for line in out.lines() {
        let Some((file, at, rest)) = located(line, "warning: ") else { continue };
        let Some(wide) = rest.strip_prefix("Overfull \\hbox (") else { continue };
        let Some(pt) = wide.split_once("pt too wide)").and_then(|(n, _)| n.parse::<f64>().ok()) else { continue };
        // the first line of the paragraph, when Tectonic says which lines it spans
        let first = wide
            .split_once("in paragraph at lines ")
            .and_then(|(_, r)| r.split("--").next()?.trim().parse().ok())
            .unwrap_or(at);
        let file = own_name(file, names);
        // under a point is a hair; TeX itself lets 0.1pt go
        if pt >= 1.0 && !file.is_empty() {
            add(Warning::Wide { file, line: first, pt });
        }
    }
    list
}

/// The families `dotany-xetex.sty` swapped for TeX Gyre, as it wrote them into the log.
pub fn swapped_fonts(log: &str) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for l in log.lines() {
        if let Some(f) = l.strip_prefix("DotAny: font ") {
            let f = f.split_whitespace().next().unwrap_or("").to_string();
            if !f.is_empty() && !out.contains(&f) {
                out.push(f);
            }
        }
    }
    out
}

/// Characters a font had no shape for.
pub fn missing_chars(log: &str) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for l in log.lines() {
        if let Some(rest) = l.strip_prefix("Missing character: There is no ") {
            if let Some((c, _)) = rest.split_once(" (") {
                if !out.iter().any(|o| o == c) {
                    out.push(c.to_string());
                }
            }
        }
    }
    out
}

/// "warning: failure fetching "chemfig.sty" from network (3/3)": a package is wanted and the network is gone.
pub fn unfetched(out: &str) -> Option<String> {
    let at = out.find("failure fetching \"")?;
    let rest = &out[at + 18..];
    Some(rest[..rest.find('"')?].to_string())
}

/// Tectonic itself stopped on a fault of its own ("thread 'main' (34496) panicked at …"), not TeX on the document.
pub fn panicked(out: &str) -> bool {
    out.lines().any(|l| l.starts_with("thread '") && l.contains(" panicked at "))
}

/// A file TeX looked for and didn't find: "! LaTeX Error: File `foo.sty' not found."
pub fn not_found(out: &str) -> Option<String> {
    let at = out.find("File `")?;
    let rest = &out[at + 6..];
    let end = rest.find('\'')?;
    rest[end..].starts_with("' not found").then(|| rest[..end].to_string())
}

/// Typst's first error, with the file made the project's own name.
pub fn typst_error(out: &str, root: &str, names: &[String]) -> Stopped {
    let root = format!("{}/", root.replace('\\', "/").trim_end_matches('/').to_lowercase());
    for line in out.lines() {
        let line = line.strip_prefix(r"\\?\").unwrap_or(line);
        let Some(at) = line.find(": error: ") else { continue };
        let (place, message) = (&line[..at], &line[at + 9..]);
        // <file>:<line>:<column>
        let mut parts = place.rsplitn(3, ':');
        let (Some(_col), Some(n), Some(file)) = (parts.next(), parts.next(), parts.next()) else { continue };
        let Ok(n) = n.parse::<u32>() else { continue };
        let mut file = file.replace('\\', "/");
        if file.to_lowercase().starts_with(&root) {
            file = file[root.len()..].to_string();
        }
        return Stopped {
            file: if names.contains(&file) { file } else { String::new() },
            line: n,
            message: message.to_string(),
            ..Default::default()
        };
    }
    Stopped { message: out.trim().lines().last().unwrap_or("").to_string(), ..Default::default() }
}

/// The SyncTeX map names files by their full path in the run's folder; the page knows them by the project's names.
pub fn synctex_own_names(map: &str, root: &str) -> String {
    let root = format!("{}/", root.replace('\\', "/").trim_end_matches('/'));
    let mut out = String::with_capacity(map.len());
    for line in map.split_inclusive('\n') {
        if let Some(rest) = line.strip_prefix("Input:") {
            if let Some((n, path)) = rest.split_once(':') {
                let path = path.replace('\\', "/");
                let own = path.strip_prefix(&root).unwrap_or(&path);
                out.push_str(&format!("Input:{n}:{own}"));
                continue;
            }
        }
        out.push_str(line);
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_biber_error_is_said_rather_than_tectonics_last_line() {
        let out = "note: Running external tool biber ...\nERROR - Cannot find 'x.bib'!\nINFO - ERRORS: 1\nerror: the external tool exited with error code 2\n";
        assert_eq!(stopped(out, &[]).message, "biber: Cannot find 'x.bib'!");
    }

    #[test]
    fn a_biber_crash_is_said_in_perls_words() {
        let out = "note: Running external tool biber ...\nerror: the external tool exited with an error code; its stdout was:\n\n\
                   ====\nINFO - This is Biber 2.20\n====\nerror: its stderr was:\n\n====\n\
                   Can't load 'C:/t/par/Encode.xs.dll' for module Encode: Access is denied.\n====\n\
                   error: the external tool exited with error code 255\n";
        assert_eq!(
            stopped(out, &[]).message,
            "biber: Can't load 'C:/t/par/Encode.xs.dll' for module Encode: Access is denied."
        );
    }

    fn names() -> Vec<String> {
        vec!["main.tex".into(), "chapters/model.tex".into()]
    }

    #[test]
    fn reads_where_tex_stopped() {
        let out = "note: Running TeX ...\nerror: chapters/model:5: Undefined control sequence\n! Undefined control sequence.\nl.5   I_D = \\fracc\n";
        let s = stopped(out, &names());
        assert_eq!((s.file.as_str(), s.line), ("chapters/model.tex", 5));
        assert_eq!(s.message, "Undefined control sequence.");
        assert_eq!(s.context, "  I_D = \\fracc");
    }

    #[test]
    fn reads_a_missing_font() {
        let out = "error: main:3: Package fontspec Error: The font \"FooBar\nSerif\" cannot be found.\n";
        let s = stopped(out, &names());
        assert_eq!(s.message, "font");
        assert_eq!(s.font.as_deref(), Some("FooBar Serif"));
        assert_eq!(s.line, 3);
    }

    #[test]
    fn reads_warnings() {
        let log = "LaTeX Warning: Reference `fig:a' on page 2 undefined on input line 4.\nLaTeX Warning: Citation `smith' on page 2 undefined\nLaTeX Warning: Label `eq:1' multiply defined.\nLaTeX Warning: Reference `fig:a' on page 3 undefined";
        let out = "warning: chapters/model:9: Overfull \\hbox (12.3pt too wide) in paragraph at lines 7--9\nwarning: main:2: Overfull \\hbox (0.4pt too wide) in paragraph at lines 2--2\n";
        let w = warnings(out, log, &names());
        assert_eq!(
            w,
            vec![
                Warning::Ref { key: "fig:a".into() },
                Warning::Cite { key: "smith".into() },
                Warning::Twice { key: "eq:1".into() },
                Warning::Wide { file: "chapters/model.tex".into(), line: 7, pt: 12.3 },
            ]
        );
    }

    #[test]
    fn reads_fonts_and_characters() {
        let log = "DotAny: font termes\nMissing character: There is no ă (U+0103) in font x!\nDotAny: font termes\n";
        assert_eq!(swapped_fonts(log), vec!["termes"]);
        assert_eq!(missing_chars(log), vec!["ă"]);
    }

    #[test]
    fn reads_the_network_gone() {
        assert_eq!(
            unfetched("warning: failure fetching \"chemfig.sty\" from network (3/3)").as_deref(),
            Some("chemfig.sty")
        );
        assert_eq!(not_found("! LaTeX Error: File `chemfig.sty' not found.").as_deref(), Some("chemfig.sty"));
    }

    #[test]
    fn tells_tectonic_failing_from_tex_failing() {
        let out = "note: downloading fduthesis.cls\n\nthread 'main' (34496) panicked at crates\\bundles\\src\\ttb_net.rs:185:77:\ncalled `Option::unwrap()` on a `None` value";
        assert!(panicked(out));
        assert!(!panicked("error: main.tex:5: Undefined control sequence\nl.5 the thread 'main' panicked at noon"));
    }

    #[test]
    fn reads_typst() {
        let out = r"\\?\E:\work\p-1\ch.typ:2:12: error: unclosed delimiter";
        let s = typst_error(out, r"E:\work\p-1", &["ch.typ".into()]);
        assert_eq!((s.file.as_str(), s.line, s.message.as_str()), ("ch.typ", 2, "unclosed delimiter"));
    }

    #[test]
    fn synctex_names_are_the_projects() {
        let map = "SyncTeX Version:1\nInput:1:E:\\work\\p-1\\./chapters/a.tex\nInput:2:E:/work/p-1/main.tex\n";
        assert_eq!(
            synctex_own_names(map, r"E:\work\p-1"),
            "SyncTeX Version:1\nInput:1:./chapters/a.tex\nInput:2:main.tex\n"
        );
    }

    #[test]
    fn notes_that_stop_a_pass() {
        assert!(stopped_in_notes(
            "note: Running TeX ...\nerror: main.aux:9: File ended while scanning use of \\@newl@bel.\n"
        ));
        assert!(stopped_in_notes("error: chapters/intro.aux:3: Missing \\endcsname inserted.\n"));
        assert!(stopped_in_notes("error: main.bbl:26: Undefined control sequence\n"));
        assert!(stopped_in_notes("error: main.tex:11: File ended while scanning use of \\@newl@bel\n"));
        assert!(!stopped_in_notes("error: main.tex:9: Undefined control sequence\n"));
        assert!(!stopped_in_notes("warning: main.aux: something\n"));
    }
}
