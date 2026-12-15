//! Documents and text: Word, rtf, odt, doc, Markdown, plain text and code, as DotAny Text reads them (the hub's
//! converter's readers, from the dotany-words crate Text builds from). Saving as PDF and the pages' pictures are Text's
//! own Save As, then PDF's own drawing.

use crate::answer::Answer;
use crate::args::Call;
use crate::fail::{Fail, What, from_reason};
use crate::fam::paged;
use crate::kind::{PDF, TEXT};
use crate::place;
use serde_json::json;
use std::path::Path;

/// The most text in one part of a document without pages.
pub const PART: usize = 60_000;

/// A long text cut into parts at paragraph ends (a blank line), none longer than `most` unless one paragraph is.
pub fn parts(text: &str, most: usize) -> Vec<&str> {
    let mut out = Vec::new();
    let mut start = 0;
    while text.len() - start > most {
        let window = &text[start..];
        let mut cut = window.char_indices().take_while(|(i, _)| *i <= most).last().map_or(window.len(), |(i, _)| i);
        cut = window[..cut]
            .rfind("\n\n")
            .map(|i| i + 2)
            .filter(|&i| i > 0)
            .unwrap_or_else(|| window[..cut].rfind('\n').map(|i| i + 1).filter(|&i| i > 0).unwrap_or(cut));
        if cut == 0 {
            cut = window.len();
        }
        out.push(&window[..cut]);
        start += cut;
    }
    out.push(&text[start..]);
    out
}

/// The part asked for (from 1), with a note when there is more.
fn paged_text(text: &str, call: &Call) -> Result<Answer, Fail> {
    let all = parts(text, PART);
    let n = call.number("part").unwrap_or(1) as usize;
    if n == 0 || n > all.len() {
        return Err(Fail::usage(format!(
            "This document has {} part{}: use --part 1{}.",
            all.len(),
            if all.len() == 1 { "" } else { "s" },
            if all.len() > 1 { format!(" to {}", all.len()) } else { String::new() }
        )));
    }
    let mut s = all[n - 1].to_string();
    if all.len() > 1 {
        if !s.ends_with('\n') {
            s.push('\n');
        }
        let more = if n < all.len() { format!(" Read on with --part {}.", n + 1) } else { String::new() };
        s.push_str(&format!("---\nPart {n} of {} shown.{more}\n", all.len()));
    }
    Ok(Answer::Text(s))
}

/// Pictures in a Word file are saved in the file's folder of pictures and linked by their full paths.
fn markdown(file: &Path, pictures: &mut u32) -> Result<String, Fail> {
    let dir = place::look_dir(file)?;
    let mut n = 0u32;
    let text = dotany_convert::parts::words::read_markdown(file, "en", &mut |ext, bytes| {
        n += 1;
        let to = dir.join(format!("picture-{n}.{ext}"));
        std::fs::write(&to, bytes).ok()?;
        Some(to.to_string_lossy().replace('\\', "/"))
    })
    .map_err(|r| from_reason(file, &r))?;
    *pictures = n;
    Ok(text)
}

pub fn read(file: &Path, call: &Call) -> Result<Answer, Fail> {
    let text = markdown(file, &mut 0)?;
    paged_text(&text, call)
}

fn plain_text(file: &Path) -> Result<String, Fail> {
    let bytes = std::fs::read(file)
        .map_err(|_| Fail::at(file, if file.exists() { What::Unreadable } else { What::Missing }))?;
    Ok(dotany_convert::parts::decode_text(&bytes))
}

/// Code, data and other text: the words as they are.
pub fn read_plain(file: &Path, call: &Call) -> Result<Answer, Fail> {
    paged_text(&plain_text(file)?, call)
}

fn counts(text: &str) -> serde_json::Value {
    json!({
        "characters": text.chars().filter(|c| !c.is_whitespace()).count(),
        "words": text.split_whitespace().count(),
        "lines": text.lines().count(),
    })
}

/// How many items a section written after the document lists (comments, tracked changes).
fn section_items(text: &str, heading: &str, item: fn(&str) -> bool) -> usize {
    let Some(at) = text.find(&format!("\n## {heading}\n")) else { return 0 };
    let rest = &text[at + heading.len() + 5..];
    let end = rest.find("\n## ").unwrap_or(rest.len());
    rest[..end].lines().filter(|l| item(l)).count()
}

pub fn info(file: &Path) -> Result<Answer, Fail> {
    let mut pictures = 0;
    let text = markdown(file, &mut pictures)?;
    let size = std::fs::metadata(file).map(|m| m.len()).unwrap_or(0);
    let mut v = counts(&text);
    v["format"] = crate::kind::ext(file).into();
    v["size"] = size.into();
    v["headings"] =
        text.lines().filter(|l| l.starts_with('#') && l.trim_start_matches('#').starts_with(' ')).count().into();
    v["parts"] = parts(&text, PART).len().into();
    if pictures > 0 {
        v["pictures"] = pictures.into();
    }
    let comments =
        section_items(&text, "Comments", |l| l.split_once(". ").is_some_and(|(n, _)| n.parse::<u32>().is_ok()));
    let changes =
        section_items(&text, "Tracked changes", |l| l.starts_with("- Inserted") || l.starts_with("- Deleted"));
    if comments > 0 {
        v["comments"] = comments.into();
    }
    if changes > 0 {
        v["trackedChanges"] = changes.into();
    }
    Ok(Answer::Json(v))
}

pub fn info_plain(file: &Path) -> Result<Answer, Fail> {
    let text = plain_text(file)?;
    let mut v = counts(&text);
    v["format"] = crate::kind::ext(file).into();
    v["size"] = std::fs::metadata(file).map(|m| m.len()).unwrap_or(0).into();
    Ok(Answer::Json(v))
}

/// Text's own Save As to PDF, into a folder of our own; the PDF's path.
fn as_pdf(file: &Path) -> Result<(crate::job::Answer, std::path::PathBuf), Fail> {
    let args = json!({ "format": "pdf", "name": "out.pdf", "options": {} });
    let a = crate::job::run(crate::job::Ask { tool: TEXT, what: "save", file, more: &[], args, limit: 600 })?;
    let pdf = a.out().join("out.pdf");
    if !pdf.is_file() {
        return Err(Fail::at(file, What::Failed("DotAny Text saved nothing".into())));
    }
    Ok((a, pdf))
}

/// The document's pages as pictures: Text lays it out as a PDF, and PDF draws the pages.
pub fn look(file: &Path, call: &Call) -> Result<Answer, Fail> {
    let (_held, pdf) = as_pdf(file)?;
    paged::look(PDF, &pdf, call, file)
}

pub fn convert(file: &Path, call: &Call, to: &str) -> Result<Vec<std::path::PathBuf>, Fail> {
    match to {
        "pdf" => paged::save(TEXT, file, call, "pdf", json!({})),
        "docx" | "md" | "txt" if crate::kind::of(file) == Some(crate::kind::Kind::Words) => {
            if crate::kind::ext(file) == to || (to == "md" && crate::kind::ext(file) == "markdown") {
                return Err(Fail::at(file, What::NotFor(format!("The file is already {to}."))));
            }
            let opts =
                dotany_convert::Options { lang: "en".into(), picture: "Figure {n}".into(), ..Default::default() };
            dotany_convert::convert(&[file.to_path_buf()], to, &opts, |_| {})
                .map_err(|e| from_reason(&e.file, &e.reason))
        }
        _ => {
            let can: &[&str] = if crate::kind::of(file) == Some(crate::kind::Kind::Words) {
                &["pdf", "docx", "md", "txt"]
            } else {
                &["pdf"]
            };
            Err(Fail::at(
                file,
                What::CantMake {
                    to: to.into(),
                    can: can.iter().filter(|c| **c != crate::kind::ext(file)).map(|s| s.to_string()).collect(),
                },
            ))
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parts_end_at_a_paragraph() {
        let text = "aaaa\n\nbbbb\n\ncccc\n";
        let p = parts(text, 7);
        assert_eq!(p, vec!["aaaa\n\n", "bbbb\n\n", "cccc\n"]);
        assert_eq!(p.concat(), text);
        assert_eq!(parts("short", 100), vec!["short"]);
    }

    #[test]
    fn a_paragraph_longer_than_a_part_is_cut_at_a_line_or_where_it_must() {
        let text = "x".repeat(25);
        let p = parts(&text, 10);
        assert_eq!(p.concat(), text);
        assert!(p.iter().all(|s| s.len() <= 11));
    }

    #[test]
    fn the_comments_section_is_counted() {
        let text = "Body\n\n## Comments\n\n1. **A**: one\n   On: \"x\"\n2. **B**: two\n\n## Tracked changes\n\n- Inserted: \"y\"\n";
        assert_eq!(
            section_items(text, "Comments", |l| l.split_once(". ").is_some_and(|(n, _)| n.parse::<u32>().is_ok())),
            2
        );
        assert_eq!(section_items(text, "Tracked changes", |l| l.starts_with("- Inserted")), 1);
    }
}
