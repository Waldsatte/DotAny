//! `dotany edit`: a change made to the file itself, the way the person would make it in the file's own tool, saved in
//! the same format over the original. The tool writes the edited file into a hidden folder beside the original; the
//! original then goes to the Recycle Bin (the Trash on macOS), so the previous version can be put back, and the edited
//! file takes its name (`place::replace_original`).

use crate::answer::Answer;
use crate::args::Call;
use crate::fail::{Fail, What};
use crate::fam::{picture, sound, video};
use crate::job::{self, Ask};
use crate::kind::{self, Kind, PDF, SHEETS, SLIDES, TEXT, Tool};
use crate::place::{self, Work};
use crate::range;
use serde_json::{Map, Value, json};
use std::path::Path;

/// Seconds a tool may take over an edit: as long as a save.
const LIMIT: u64 = 600;

/// Which kinds take each option, and what to call them when one is given for another kind.
const ONLY_FOR: &[(&[&str], &[Kind], &str)] = &[
    (&["find", "replace"], &[Kind::Pdf, Kind::Words, Kind::Slides], "PDFs, Word documents and slide decks"),
    (&["redact", "fill", "add-pages", "after", "shrink", "keep-pages", "delete-pages"], &[Kind::Pdf], "PDFs"),
    (&["comment-on", "comment", "append"], &[Kind::Words], "Word documents"),
    (&["sheet", "set", "sort"], &[Kind::Sheets], "workbooks"),
    (&["notes"], &[Kind::Slides], "slide decks"),
    (&["pages"], &[Kind::Pdf, Kind::Slides], "PDFs and slide decks"),
    (&["rotate"], &[Kind::Picture, Kind::Pdf], "images and PDFs"),
    (&["crop", "width", "height", "quality", "adjust", "draw"], &[Kind::Picture], "images"),
    (&["trim", "title", "cover"], &[Kind::Sound, Kind::Video], "audio files and videos"),
    (&["fade-in", "fade-out", "normalize", "artist", "album", "reverb"], &[Kind::Sound], "audio files"),
];

fn usage_at(file: &Path, s: impl Into<String>) -> Fail {
    Fail::at(file, What::Usage(s.into()))
}

/// `NAME=VALUE`, split at the first `=`.
fn pair<'a>(file: &Path, option: &str, s: &'a str) -> Result<(&'a str, &'a str), Fail> {
    s.split_once('=')
        .filter(|(k, _)| !k.trim().is_empty())
        .map(|(k, v)| (k.trim(), v))
        .ok_or_else(|| usage_at(file, format!("--{option} takes NAME=VALUE, not \u{201c}{s}\u{201d}.")))
}

/// `X,Y` as two numbers.
fn point(s: &str) -> Option<Value> {
    let (x, y) = s.split_once(',')?;
    Some(json!([x.trim().parse::<f64>().ok()?, y.trim().parse::<f64>().ok()?]))
}

/// One `--draw`: a JSON object as it is, or the short form (`arrow 10,20 300,40 #ff0000 8`, `box 10,10,200,80`,
/// `text 20,20 Look here`) made into one.
fn mark(file: &Path, s: &str) -> Result<Value, Fail> {
    let bad = || {
        usage_at(
            file,
            format!(
                "--draw takes \u{201c}line X,Y X,Y\u{201d}, \u{201c}arrow X,Y X,Y\u{201d}, \u{201c}box X,Y,W,H\u{201d}, \
             \u{201c}pen X,Y X,Y ...\u{201d} or \u{201c}text X,Y words\u{201d}, or a JSON object, not \u{201c}{s}\u{201d}."
            ),
        )
    };
    let s = s.trim();
    if s.starts_with('{') {
        return serde_json::from_str::<Value>(s).ok().filter(Value::is_object).ok_or_else(bad);
    }
    let mut words = s.split_whitespace();
    let kind = words.next().unwrap_or("").to_lowercase();
    if kind == "text" {
        let at = words.next().and_then(point).ok_or_else(bad)?;
        let words: Vec<&str> = words.collect();
        if words.is_empty() {
            return Err(bad());
        }
        return Ok(json!({ "kind": "text", "x": at[0], "y": at[1], "text": words.join(" ") }));
    }
    let rest: Vec<&str> = words.collect();
    // the points, then an optional colour and width
    let n = rest.iter().take_while(|w| w.contains(',')).count();
    let (coords, style) = rest.split_at(n);
    let mut m = match (kind.as_str(), coords) {
        ("line" | "arrow", [a, b]) => {
            json!({ "kind": kind, "from": point(a).ok_or_else(bad)?, "to": point(b).ok_or_else(bad)? })
        }
        ("box", [r]) => {
            let v: Vec<f64> = r.split(',').map(|p| p.trim().parse()).collect::<Result<_, _>>().map_err(|_| bad())?;
            let [x, y, w, h] = v[..] else { return Err(bad()) };
            json!({ "kind": "box", "x": x, "y": y, "w": w, "h": h })
        }
        ("pen", pts) if pts.len() >= 2 => {
            json!({ "kind": "pen", "points": pts.iter().map(|p| point(p)).collect::<Option<Vec<_>>>().ok_or_else(bad)? })
        }
        _ => return Err(bad()),
    };
    for w in style {
        if w.starts_with('#') && w.len() == 7 && w[1..].chars().all(|c| c.is_ascii_hexdigit()) {
            m["color"] = (*w).into();
        } else if let Ok(n) = w.parse::<u32>() {
            m["width"] = n.into();
        } else {
            return Err(bad());
        }
    }
    Ok(m)
}

/// Two lists given together (`--find` with `--replace`), item by item.
fn zipped(file: &Path, call: &Call, a: &str, b: &str, ka: &str, kb: &str) -> Result<Option<Value>, Fail> {
    let (xs, ys) = (call.list(a), call.list(b));
    if xs.is_empty() && ys.is_empty() {
        return Ok(None);
    }
    if xs.len() != ys.len() {
        return Err(usage_at(
            file,
            format!("Give one --{b} for each --{a}, in the same order ({} --{a}, {} --{b}).", xs.len(), ys.len()),
        ));
    }
    Ok(Some(Value::Array(xs.iter().zip(&ys).map(|(x, y)| json!({ ka: x, kb: y })).collect())))
}

fn full(p: &str) -> String {
    std::path::absolute(p).unwrap_or_else(|_| p.into()).to_string_lossy().into_owned()
}

/// What the tool is asked, from the options: the same keys whichever tool does it.
pub fn ask_of(file: &Path, call: &Call) -> Result<Map<String, Value>, Fail> {
    let mut m = Map::new();
    let text = |m: &mut Map<String, Value>, opt: &str, key: &str| {
        if let Some(v) = call.get(opt) {
            m.insert(key.into(), v.into());
        }
    };
    text(&mut m, "password", "password");
    text(&mut m, "pages", "pages");
    text(&mut m, "sheet", "sheet");
    text(&mut m, "keep-pages", "keep");
    text(&mut m, "delete-pages", "delete");
    if let Some(v) = zipped(file, call, "find", "replace", "find", "with")? {
        m.insert("replace".into(), v);
    }
    let redact = call.list("redact");
    if !redact.is_empty() {
        m.insert("redact".into(), json!(redact));
    }
    let mut fill = Vec::new();
    for f in call.list("fill") {
        let (k, v) = pair(file, "fill", f)?;
        fill.push(json!({ "field": k, "value": v }));
    }
    if !fill.is_empty() {
        m.insert("fill".into(), Value::Array(fill));
    }
    let images = call.list("add-pages");
    if !images.is_empty() {
        let mut add = json!({ "images": images.iter().map(|p| full(p)).collect::<Vec<_>>() });
        if let Some(n) = call.number("after") {
            add["after"] = n.into();
        }
        m.insert("addPages".into(), add);
    } else if call.has("after") {
        return Err(usage_at(file, "--after says where --add-pages go; give the pictures with --add-pages."));
    }
    text(&mut m, "shrink", "compress");
    if let Some(v) = zipped(file, call, "comment-on", "comment", "on", "text")? {
        m.insert("comment".into(), v);
    }
    text(&mut m, "append", "append");
    let mut set = Vec::new();
    for s in call.list("set") {
        let (cell, value) = pair(file, "set", s)?;
        set.push(json!({ "cell": cell.to_uppercase(), "value": value }));
    }
    if !set.is_empty() {
        m.insert("set".into(), Value::Array(set));
    }
    if let Some(s) = call.get("sort") {
        let mut words = s.split_whitespace();
        let column = words.next().unwrap_or("").to_uppercase();
        let descending = match words.next().map(str::to_lowercase).as_deref() {
            None | Some("asc") => false,
            Some("desc") => true,
            Some(_) => {
                return Err(usage_at(
                    file,
                    format!(
                        "--sort takes a column and asc or desc, like \u{201c}C desc\u{201d}, not \u{201c}{s}\u{201d}."
                    ),
                ));
            }
        };
        if column.is_empty() || !column.chars().all(|c| c.is_ascii_alphabetic()) {
            return Err(usage_at(
                file,
                format!(
                    "--sort takes a column letter, like \u{201c}C\u{201d} or \u{201c}C desc\u{201d}, not \u{201c}{s}\u{201d}."
                ),
            ));
        }
        // whether the first row is a header is left to Sheets, which tells as its window does
        m.insert("sort".into(), json!({ "column": column, "descending": descending }));
    }
    let mut notes = Vec::new();
    for n in call.list("notes") {
        let (slide, text) = pair(file, "notes", n)?;
        let slide: u32 = slide.parse().ok().filter(|n| *n >= 1).ok_or_else(|| {
            usage_at(file, format!("--notes takes a slide number, then = and the notes, not \u{201c}{n}\u{201d}."))
        })?;
        notes.push(json!({ "slide": slide, "text": text }));
    }
    if !notes.is_empty() {
        m.insert("notes".into(), Value::Array(notes));
    }
    for o in ["rotate", "width", "height", "quality"] {
        if let Some(n) = call.number(o) {
            m.insert(o.into(), n.into());
        }
    }
    text(&mut m, "crop", "crop");
    if let Some(a) = call.get("adjust") {
        let mut adjust = Map::new();
        for part in a.split(',').map(str::trim).filter(|p| !p.is_empty()) {
            let (k, v) = pair(file, "adjust", part)?;
            let n: i32 = v.trim().parse().ok().filter(|n: &i32| (-100..=100).contains(n)).ok_or_else(|| {
                usage_at(
                    file,
                    format!(
                        "--adjust takes whole numbers from -100 to 100, like exposure=20, not \u{201c}{part}\u{201d}."
                    ),
                )
            })?;
            adjust.insert(k.to_lowercase(), n.into());
        }
        m.insert("adjust".into(), Value::Object(adjust));
    }
    let mut marks = Vec::new();
    for d in call.list("draw") {
        marks.push(mark(file, d)?);
    }
    if !marks.is_empty() {
        m.insert("marks".into(), Value::Array(marks));
    }
    if let Some(t) = call.get("trim") {
        match range::times(t).as_deref() {
            Some([from, to]) if to > from => {
                m.insert("trim".into(), json!({ "from": from, "to": to }));
            }
            _ => {
                return Err(usage_at(
                    file,
                    format!("--trim takes the start and end to keep, like 0:05,1:30, not \u{201c}{t}\u{201d}."),
                ));
            }
        }
    }
    for (o, key) in [("fade-in", "fadeIn"), ("fade-out", "fadeOut")] {
        if let Some(t) = call.get(o) {
            let s = range::time(t).ok_or_else(|| usage_at(file, format!("--{o} takes seconds, like 2 or 1.5.")))?;
            m.insert(key.into(), s.into());
        }
    }
    if call.flag("normalize") {
        m.insert("normalize".into(), true.into());
    }
    for o in ["title", "artist", "album"] {
        text(&mut m, o, o);
    }
    if let Some(r) = call.get("reverb") {
        let mut words = r.split(|c: char| c.is_whitespace() || c == ':').filter(|w| !w.is_empty());
        let space = words.next().unwrap_or("").to_lowercase();
        let amount = words.next().map(|a| a.trim_end_matches('%').parse::<u32>());
        if !matches!(space.as_str(), "room" | "hall")
            || matches!(amount, Some(Err(_)) | Some(Ok(101..)))
            || words.next().is_some()
        {
            return Err(usage_at(
                file,
                format!(
                    "--reverb takes room or hall, then a strength from 0 to 100 if wanted, like \u{201c}hall 70\u{201d}, not \u{201c}{r}\u{201d}."
                ),
            ));
        }
        m.insert(
            "reverb".into(),
            match amount {
                Some(Ok(a)) => json!({ "space": space, "amount": a }),
                _ => json!(space),
            },
        );
    }
    if let Some(c) = call.get("cover") {
        m.insert("cover".into(), full(c).into());
    }
    Ok(m)
}

/// The keys of an ask that change something (a password, a page scope or a sheet name alone change nothing).
fn changes(ask: &Map<String, Value>) -> bool {
    ask.keys().any(|k| !matches!(k.as_str(), "password" | "pages" | "sheet"))
}

/// What a tool's own `edit` job made, in `dir`: the tool writes it under the name it was given.
fn by_job(tool: Tool, file: &Path, mut ask: Map<String, Value>, work: &Work, name: &str) -> Result<Value, Fail> {
    ask.insert("name".into(), name.into());
    let a = job::run_into(Ask { tool, what: "edit", file, more: &[], args: ask.into(), limit: LIMIT }, &work.dir)?;
    let made = a.out().join(name);
    if a.value["saved"].as_bool() == Some(true) {
        if !made.is_file() {
            return Err(Fail::at(file, What::Failed(format!("DotAny {} saved nothing", tool.name))));
        }
        std::fs::rename(&made, work.dir.join(name)).map_err(|_| Fail::at(file, What::Unwritable))?;
    }
    Ok(a.value)
}

/// How each change is counted in the answer.
fn said(op: &str, n: u64) -> String {
    let (one, many) = match op {
        "replace" => ("replacement", "replacements"),
        "redact" => ("redaction", "redactions"),
        "fill" => ("form field filled", "form fields filled"),
        "addPages" => ("page added", "pages added"),
        "comment" => ("comment added", "comments added"),
        "append" => ("block added at the end", "blocks added at the end"),
        "marks" => ("mark drawn", "marks drawn"),
        "adjust" => ("colour setting changed", "colour settings changed"),
        "resize" => return "resized".into(),
        "crop" => return "cropped".into(),
        "quality" | "lossless" => return format!("{op} set"),
        "set" => ("cell set", "cells set"),
        "sort" => ("row moved", "rows moved"),
        "notes" => ("slide's notes set", "slides' notes set"),
        "keep" | "delete" => ("page removed", "pages removed"),
        "rotate" => ("page turned", "pages turned"),
        "compress" => return "made smaller".into(),
        "trim" => return "trimmed".into(),
        "fadeIn" => return "faded in".into(),
        "fadeOut" => return "faded out".into(),
        "normalize" => return "loudness evened out".into(),
        "reverb" => return "reverb added".into(),
        "cover" => return "cover set".into(),
        "title" | "artist" | "album" => return format!("{op} set"),
        _ => return op.to_string(),
    };
    format!("{n} {}", if n == 1 { one } else { many })
}

fn quoted(list: &[Value]) -> String {
    list.iter().filter_map(Value::as_str).map(|s| format!("\u{201c}{s}\u{201d}")).collect::<Vec<_>>().join(", ")
}

/// What the person is told: the file, what changed, what wasn't found, and where the previous version is.
fn report(file: &Path, v: &Value) -> String {
    let mut done: Vec<String> = Vec::new();
    if let Some(m) = v["done"].as_object() {
        for (op, n) in m {
            done.push(said(op, n.as_u64().unwrap_or(1)));
        }
    }
    let mut s = format!("Edited {}", file.display());
    if !done.is_empty() {
        s.push_str(&format!(": {}", done.join(", ")));
    }
    s.push_str(".\n");
    if let (Some(from), Some(to)) = (v["trim"]["from"].as_f64(), v["trim"]["to"].as_f64()) {
        s.push_str(&format!("Kept {from:.2}s to {to:.2}s, cut at the nearest keyframes.\n"));
    }
    if let Some(list) = v["notFound"].as_array().filter(|l| !l.is_empty()) {
        s.push_str(&format!("Not found, so left as they were: {}.\n", quoted(list)));
    }
    let bin = if cfg!(target_os = "macos") { "the Trash" } else { "the Recycle Bin" };
    s.push_str(&format!("The previous version is in {bin}.\n"));
    s
}

/// One file edited in place.
pub fn one(file: &Path, call: &Call) -> Result<Answer, Fail> {
    if !file.exists() {
        return Err(Fail::at(file, What::Missing));
    }
    let k = kind::of(file).ok_or_else(|| Fail::at(file, What::Unknown))?;
    for (names, kinds, said) in ONLY_FOR {
        if let Some(n) = names.iter().find(|n| call.has(n)) {
            if !kinds.contains(&k) {
                return Err(usage_at(file, format!("--{n} is for {said}, not {}.", kind::called(k))));
            }
        }
    }
    let ask = ask_of(file, call)?;
    if !changes(&ask) {
        return Err(usage_at(file, "Say what to change. See `dotany edit --help` for the options."));
    }
    let name = file.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_else(|| "edited".into());
    let work = Work::beside(file)?;
    let made = work.dir.join(&name);
    // a Word, Excel or PowerPoint file with a password: the package inside it is edited, then locked again
    let opened = crate::locked::open(file, call, &work)?;
    let job_file = opened.as_ref().map_or(file, |o| o.file.as_path());
    let by_job = |tool, ask| by_job(tool, job_file, ask, &work, &name).map_err(crate::locked::of(file));
    let value = match k {
        Kind::Pdf => by_job(PDF, ask)?,
        Kind::Words if kind::ext(file) == "docx" => by_job(TEXT, ask)?,
        Kind::Words if matches!(kind::ext(file).as_str(), "doc" | "rtf" | "odt") => {
            return Err(Fail::at(
                file,
                What::Edit(format!(
                    "DotAny can't save changes to this format. Convert it first with `dotany convert {} --to docx`, then \
                 edit the .docx.",
                    file.display()
                )),
            ));
        }
        Kind::Words | Kind::Plain | Kind::Paper => {
            return Err(Fail::at(file, What::NotFor("This is a plain text file; edit it directly.".into())));
        }
        Kind::Sheets => by_job(SHEETS, ask)?,
        Kind::Slides => by_job(SLIDES, ask)?,
        Kind::Picture => picture::edit(file, &Value::Object(ask), &made)?,
        Kind::Sound => sound::edit(file, &Value::Object(ask), &made)?,
        Kind::Video => video::edit(file, &Value::Object(ask), &made)?,
        Kind::Archive => {
            return Err(Fail::at(file, What::NotFor(
                "To change what's in an archive, extract it with `dotany extract`, change the files, then pack them \
                 again with `dotany compress`."
                    .into(),
            )));
        }
        Kind::Books => return Err(Fail::at(file, What::NotFor("DotAny doesn't change books.".into()))),
        Kind::Model | Kind::Molecule => {
            return Err(Fail::at(
                file,
                What::NotFor(format!(
                    "DotAny doesn't edit {}. Use `dotany convert` for another format.",
                    kind::called(k).trim_start_matches("a ").to_string() + "s"
                )),
            ));
        }
    };
    if value["saved"].as_bool() != Some(true) {
        let missing = value["notFound"].as_array().filter(|l| !l.is_empty()).map(|l| quoted(l));
        let why = match missing {
            Some(m) => format!("Nothing was changed: {m} wasn't found."),
            None => "Nothing was changed: the file already is as asked.".into(),
        };
        return Err(Fail::at(file, What::Edit(why)));
    }
    if !made.is_file() {
        return Err(Fail::at(file, What::Failed("the edited file went missing".into())));
    }
    if let Some(o) = &opened {
        crate::locked::lock_again(&made, o, file)?;
    }
    place::replace_original(file, &made)?;
    drop(work);
    Ok(Answer::Text(report(file, &value)))
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::args::{Asked, parse};

    fn call(args: &[&str]) -> Call {
        match parse(&args.iter().map(|s| s.to_string()).collect::<Vec<_>>()).unwrap() {
            Asked::Run(c) => c,
            _ => unreachable!(),
        }
    }

    #[test]
    fn finds_and_replacements_go_together_in_order() {
        let c = call(&["edit", "a.pdf", "--find", "Alice", "--replace", "Bob", "--find", "2025", "--replace", ""]);
        let ask = ask_of(Path::new("a.pdf"), &c).unwrap();
        assert_eq!(ask["replace"], json!([{ "find": "Alice", "with": "Bob" }, { "find": "2025", "with": "" }]));
        let c = call(&["edit", "a.pdf", "--find", "Alice"]);
        let e = ask_of(Path::new("a.pdf"), &c).unwrap_err();
        assert!(e.sentence().starts_with("Give one --replace for each --find"), "{}", e.sentence());
    }

    #[test]
    fn cells_fields_and_notes_are_split_at_the_first_equals() {
        let c = call(&["edit", "a.xlsx", "--set", "b3==SUM(A1:A3)", "--set", "C1=Total"]);
        let ask = ask_of(Path::new("a.xlsx"), &c).unwrap();
        assert_eq!(ask["set"], json!([{ "cell": "B3", "value": "=SUM(A1:A3)" }, { "cell": "C1", "value": "Total" }]));
        let c = call(&["edit", "a.pptx", "--notes", "2=Say hello"]);
        assert_eq!(ask_of(Path::new("a.pptx"), &c).unwrap()["notes"], json!([{ "slide": 2, "text": "Say hello" }]));
        let c = call(&["edit", "a.pdf", "--fill", "no value"]);
        assert!(ask_of(Path::new("a.pdf"), &c).is_err());
    }

    #[test]
    fn a_sort_names_a_column_and_a_direction() {
        let c = call(&["edit", "a.xlsx", "--sort", "c desc"]);
        assert_eq!(ask_of(Path::new("a.xlsx"), &c).unwrap()["sort"], json!({ "column": "C", "descending": true }));
        let c = call(&["edit", "a.xlsx", "--sort", "C up"]);
        assert!(ask_of(Path::new("a.xlsx"), &c).is_err());
    }

    #[test]
    fn a_trim_keeps_a_span_in_seconds() {
        let c = call(&["edit", "a.mp3", "--trim", "0:05,1:30"]);
        assert_eq!(ask_of(Path::new("a.mp3"), &c).unwrap()["trim"], json!({ "from": 5.0, "to": 90.0 }));
        let c = call(&["edit", "a.mp3", "--trim", "1:30,0:05"]);
        assert!(ask_of(Path::new("a.mp3"), &c).is_err());
    }

    #[test]
    fn reverb_names_a_space_and_maybe_a_strength() {
        let c = call(&["edit", "a.mp3", "--reverb", "Hall 70"]);
        assert_eq!(ask_of(Path::new("a.mp3"), &c).unwrap()["reverb"], json!({ "space": "hall", "amount": 70 }));
        let c = call(&["edit", "a.mp3", "--reverb", "room"]);
        assert_eq!(ask_of(Path::new("a.mp3"), &c).unwrap()["reverb"], json!("room"));
        let c = call(&["edit", "a.mp3", "--reverb", "hall 170"]);
        assert!(ask_of(Path::new("a.mp3"), &c).is_err());
    }

    #[test]
    fn marks_come_short_or_as_json() {
        let c = call(&[
            "edit",
            "a.png",
            "--draw",
            "arrow 10,20 300,40 #ff0000 8",
            "--draw",
            "text 5,6 Look here",
            "--draw",
            "box 1,2,30,40",
            "--draw",
            r#"{"kind":"text","x":1,"y":2,"text":"Hi","bold":true}"#,
        ]);
        let ask = ask_of(Path::new("a.png"), &c).unwrap();
        assert_eq!(
            ask["marks"][0],
            json!({ "kind": "arrow", "from": [10.0, 20.0], "to": [300.0, 40.0], "color": "#ff0000", "width": 8 })
        );
        assert_eq!(ask["marks"][1], json!({ "kind": "text", "x": 5.0, "y": 6.0, "text": "Look here" }));
        assert_eq!(ask["marks"][2], json!({ "kind": "box", "x": 1.0, "y": 2.0, "w": 30.0, "h": 40.0 }));
        assert_eq!(ask["marks"][3]["bold"], json!(true));
        let c = call(&["edit", "a.png", "--draw", "circle 1,2"]);
        assert!(ask_of(Path::new("a.png"), &c).is_err());
        let c = call(&["edit", "a.png", "--adjust", "Exposure=20, contrast=-10"]);
        assert_eq!(ask_of(Path::new("a.png"), &c).unwrap()["adjust"], json!({ "exposure": 20, "contrast": -10 }));
        let c = call(&["edit", "a.png", "--adjust", "exposure=200"]);
        assert!(ask_of(Path::new("a.png"), &c).is_err());
    }

    #[test]
    fn a_scope_alone_changes_nothing() {
        let c = call(&["edit", "a.pdf", "--pages", "2"]);
        assert!(!changes(&ask_of(Path::new("a.pdf"), &c).unwrap()));
    }

    #[test]
    fn the_answer_says_what_changed_and_where_the_old_one_is() {
        let s = report(Path::new("a.pdf"), &json!({ "saved": true, "done": { "replace": 3 }, "notFound": ["Carol"] }));
        assert!(s.starts_with("Edited a.pdf: 3 replacements.\n"), "{s}");
        assert!(s.contains("Not found, so left as they were: \u{201c}Carol\u{201d}."), "{s}");
        assert!(s.contains("The previous version is in"), "{s}");
    }
}
