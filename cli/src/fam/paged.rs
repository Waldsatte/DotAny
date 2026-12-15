//! Kinds whose reading and drawing live in their tool's page (PDF, Slides, Books, 3D, Molecule, Academic): the tool
//! is asked through a job (`crate::job`), and what it answers is put in the command's own shape here, the same for
//! every tool. A long document comes a part at a time with a note saying how to read on.

use crate::answer::Answer;
use crate::args::Call;
use crate::fail::{Fail, What};
use crate::job::{self, Ask};
use crate::kind::Tool;
use crate::place;
use crate::range::Pages;
use serde_json::{Value, json};
use std::path::{Path, PathBuf};

/// Pages, slides and chapters read at once when none are named.
pub const READ_PAGES: u32 = 20;
pub const READ_CHAPTERS: u32 = 3;
/// Pictures made at once when no pages are named.
pub const LOOK_PAGES: u32 = 5;
/// The most text one answer carries; past it the answer stops at a part's end.
pub const MOST_TEXT: usize = 120_000;

const LIMIT_READ: u64 = 180;
const LIMIT_SAVE: u64 = 600;

/// The unit a tool reads in: what `--pages` or `--chapters` counts.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Unit {
    Page,
    Slide,
    Chapter,
}

impl Unit {
    fn of(s: &str) -> Unit {
        match s {
            "slide" => Unit::Slide,
            "chapter" => Unit::Chapter,
            _ => Unit::Page,
        }
    }
    fn word(self, many: bool) -> &'static str {
        match (self, many) {
            (Unit::Page, false) => "Page",
            (Unit::Page, true) => "Pages",
            (Unit::Slide, false) => "Slide",
            (Unit::Slide, true) => "Slides",
            (Unit::Chapter, false) => "Chapter",
            (Unit::Chapter, true) => "Chapters",
        }
    }
    fn option(self) -> &'static str {
        if self == Unit::Chapter { "chapters" } else { "pages" }
    }
}

fn base_args(call: &Call) -> serde_json::Map<String, Value> {
    let mut m = serde_json::Map::new();
    if let Some(p) = call.password() {
        m.insert("password".into(), p.into());
    }
    m
}

/// One part as the answer shows it: a heading saying which, then the part.
fn part_text(unit: Unit, p: &Value) -> String {
    let n = p["n"].as_u64().unwrap_or(0);
    let title = p["title"].as_str().map(str::trim).filter(|t| !t.is_empty());
    let mut head = match (unit, title) {
        (Unit::Chapter, Some(t)) => format!("## {t}"),
        (_, Some(t)) => format!("## {} {n}: {t}", unit.word(false)),
        _ => format!("## {} {n}", unit.word(false)),
    };
    if p["hidden"].as_bool() == Some(true) {
        head.push_str(" (hidden)");
    }
    let body = p["markdown"].as_str().unwrap_or("").trim();
    let body = if body.is_empty() && unit == Unit::Page { "*(no words on this page)*" } else { body };
    format!("{head}\n\n{body}\n")
}

/// The tool's answer to `read` as Markdown: the parts in order, cut at a part's end past `MOST_TEXT`, and a note when
/// more remains. `asked` is whether the person named the parts.
pub fn compose(value: &Value, asked: bool) -> String {
    let unit = Unit::of(value["unit"].as_str().unwrap_or("page"));
    let total = value["total"].as_u64().unwrap_or(0) as u32;
    let parts = value["parts"].as_array().cloned().unwrap_or_default();
    let mut out = String::new();
    let mut last = 0u32;
    let mut first = None;
    for (i, p) in parts.iter().enumerate() {
        let t = part_text(unit, p);
        if i > 0 && out.len() + t.len() > MOST_TEXT {
            break;
        }
        out.push_str(&t);
        out.push('\n');
        let n = p["n"].as_u64().unwrap_or(0) as u32;
        first.get_or_insert(n);
        last = n;
    }
    if parts.is_empty() {
        return format!("{} {total}, with no words to read.\n", unit.word(true));
    }
    let cut = out.len() < parts.iter().map(|p| part_text(unit, p).len() + 1).sum::<usize>();
    if (cut || (!asked && last < total)) && last < total {
        let next_to = (last + if unit == Unit::Chapter { READ_CHAPTERS } else { READ_PAGES }).min(total);
        out.push_str(&format!(
            "---\n{} {} of {total} shown. Read on with --{} {}.\n",
            unit.word(first != Some(last)),
            Pages::span(first.unwrap_or(1), last).replace('-', "\u{2013}"),
            unit.option(),
            Pages::span(last + 1, next_to)
        ));
    }
    out
}

/// `read`: the parts asked for, or the first few.
pub fn read(tool: Tool, file: &Path, call: &Call) -> Result<Answer, Fail> {
    let mut args = base_args(call);
    let (opt, default) = if call.has("chapters") || tool == crate::kind::BOOKS {
        ("chapters", READ_CHAPTERS)
    } else {
        ("pages", READ_PAGES)
    };
    let asked = call.get(opt).map(str::to_string);
    args.insert(opt.into(), asked.clone().unwrap_or_else(|| format!("1-{default}")).into());
    let a = job::run(Ask { tool, what: "read", file, more: &[], args: args.into(), limit: LIMIT_READ })?;
    Ok(Answer::Text(compose(&a.value, asked.is_some())))
}

/// `info`: the tool's facts as they are.
pub fn info(tool: Tool, file: &Path, call: &Call) -> Result<Answer, Fail> {
    let a = job::run(Ask { tool, what: "info", file, more: &[], args: base_args(call).into(), limit: LIMIT_READ })?;
    Ok(Answer::Json(a.value))
}

/// The pictures a `look` job wrote, by the names it gave them.
fn pictures_of(a: &job::Answer) -> Vec<(u32, String, PathBuf)> {
    a.value["files"]
        .as_array()
        .map(|f| {
            f.iter()
                .filter_map(|e| {
                    let path = job::made(a, e["path"].as_str()?)?;
                    let name = e["name"]
                        .as_str()
                        .map(str::to_string)
                        .or_else(|| Some(path.file_name()?.to_string_lossy().into_owned()))?;
                    Some((e["n"].as_u64().unwrap_or(0) as u32, name, path))
                })
                .collect()
        })
        .unwrap_or_default()
}

fn plain_name(name: &str) -> bool {
    !name.is_empty() && !name.contains(['/', '\\', ':']) && !name.starts_with('.')
}

/// `look`: the tool draws the pages asked for (or the first few); they go in the file's own folder of pictures.
pub fn look(tool: Tool, file: &Path, call: &Call, shown_as: &Path) -> Result<Answer, Fail> {
    let mut args = base_args(call);
    let asked = call.get("pages").map(str::to_string);
    args.insert("pages".into(), asked.clone().unwrap_or_else(|| format!("1-{LOOK_PAGES}")).into());
    let a = job::run(Ask { tool, what: "look", file, more: &[], args: args.into(), limit: LIMIT_SAVE })?;
    let dir = place::look_dir(shown_as)?;
    let mut out = Vec::new();
    for (_, name, from) in pictures_of(&a) {
        if !plain_name(&name) {
            continue;
        }
        let to = dir.join(&name);
        if std::fs::rename(&from, &to).is_err() {
            std::fs::copy(&from, &to).map_err(|_| Fail::at(file, What::Failed("couldn't keep a picture".into())))?;
        }
        out.push(to);
    }
    let total = a.value["total"].as_u64();
    let note = match (asked, total) {
        (None, Some(t)) if t as u32 > LOOK_PAGES && out.len() as u32 == LOOK_PAGES => Some(format!(
            "Pages 1\u{2013}{LOOK_PAGES} of {t} shown. See more with --pages {}.",
            Pages::span(LOOK_PAGES + 1, (2 * LOOK_PAGES).min(t as u32))
        )),
        _ => None,
    };
    Ok(Answer::Pictures(out, note))
}

/// The tool's own Save As, into a new file beside the original.
pub fn save(tool: Tool, file: &Path, call: &Call, format: &str, options: Value) -> Result<Vec<PathBuf>, Fail> {
    let mut args = base_args(call);
    let name = format!("out.{format}");
    args.insert("format".into(), format.into());
    args.insert("name".into(), name.clone().into());
    args.insert("options".into(), options);
    let a = job::run(Ask { tool, what: "save", file, more: &[], args: args.into(), limit: LIMIT_SAVE })?;
    let made = a.out().join(&name);
    if !made.is_file() {
        return Err(Fail::at(file, What::Failed(format!("DotAny {} saved nothing", tool.name))));
    }
    place::keep_beside(file, &[(made, None, format.to_string())])
}

/// A job of the tool's own that writes `out.<ext>` (PDF's page changes and merging, Audio's edits), kept beside the
/// original.
pub fn make(
    tool: Tool,
    what: &str,
    file: &Path,
    more: &[PathBuf],
    args: Value,
    ext: &str,
) -> Result<Vec<PathBuf>, Fail> {
    let a = job::run(Ask { tool, what, file, more, args, limit: LIMIT_SAVE })?;
    let made = a.out().join(format!("out.{ext}"));
    if !made.is_file() {
        return Err(Fail::at(file, What::Failed(format!("DotAny {} made nothing", tool.name))));
    }
    place::keep_beside(file, &[(made, None, ext.to_string())])
}

/// Every page or slide as a picture beside the original: `name 1.png`, `name 2.png`…, or `name.png` for one, as the
/// converter names a PDF's pages.
pub fn pictures_beside(tool: Tool, file: &Path, call: &Call) -> Result<Vec<PathBuf>, Fail> {
    let mut args = base_args(call);
    args.insert("pages".into(), call.get("pages").unwrap_or("1-").into());
    let a = job::run(Ask { tool, what: "look", file, more: &[], args: args.into(), limit: LIMIT_SAVE })?;
    let pics = pictures_of(&a);
    let stem = dotany_convert::parts::stem_of(file);
    let one = pics.len() == 1;
    let made: Vec<(PathBuf, Option<String>, String)> = pics
        .into_iter()
        .map(|(n, _, p)| (p, Some(if one { stem.clone() } else { format!("{stem} {n}") }), "png".to_string()))
        .collect();
    if made.is_empty() {
        return Err(Fail::at(file, What::Edit("No pages to render.".into())));
    }
    place::keep_beside(file, &made)
}

/// A page range written for a tool: as the person wrote it.
pub fn range_arg(call: &Call, name: &str) -> Option<Value> {
    call.get(name).map(|s| json!(s))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn pages(n: u32, total: u32) -> Value {
        let parts: Vec<Value> = (1..=n).map(|i| json!({ "n": i, "markdown": format!("Words of page {i}.") })).collect();
        json!({ "unit": "page", "total": total, "parts": parts })
    }

    #[test]
    fn the_first_pages_say_how_to_read_on() {
        let s = compose(&pages(20, 85), false);
        assert!(s.starts_with("## Page 1\n\nWords of page 1.\n"), "{s}");
        assert!(s.ends_with("Pages 1\u{2013}20 of 85 shown. Read on with --pages 21-40.\n"), "{s}");
    }

    #[test]
    fn pages_asked_for_say_nothing_more_when_all_came() {
        let s = compose(&pages(3, 3), true);
        assert!(!s.contains("Read on"), "{s}");
        let s = compose(&pages(20, 20), false);
        assert!(!s.contains("Read on"), "{s}");
    }

    #[test]
    fn slides_carry_their_titles_and_hidden_ones_say_so() {
        let v = json!({ "unit": "slide", "total": 2, "parts": [
            { "n": 1, "title": "Plan", "markdown": "### Plan" },
            { "n": 2, "markdown": "", "hidden": true },
        ]});
        let s = compose(&v, true);
        assert!(s.contains("## Slide 1: Plan\n"), "{s}");
        assert!(s.contains("## Slide 2 (hidden)\n"), "{s}");
    }

    #[test]
    fn a_long_answer_stops_at_a_part_end() {
        let big = "x".repeat(MOST_TEXT / 3);
        let parts: Vec<Value> = (1..=5).map(|i| json!({ "n": i, "markdown": big })).collect();
        let s = compose(&json!({ "unit": "chapter", "total": 5, "parts": parts }), true);
        assert!(s.contains("Chapters 1\u{2013}2 of 5 shown. Read on with --chapters 3-5."), "{}", &s[s.len() - 80..]);
    }

    #[test]
    fn only_plain_names_are_kept() {
        assert!(plain_name("page-3.png"));
        assert!(!plain_name("../x.png"));
        assert!(!plain_name(".hidden.png"));
    }
}
