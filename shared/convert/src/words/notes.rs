//! What Word to Markdown leaves out but a reader of the document needs: the comments, each with the words it is on, and
//! the tracked changes. Written after the document as two Markdown sections, in the file's order.

use dotany_words::docx::{Block, Comment, Para, Revision};

fn para_text(p: &Para) -> String {
    p.runs.iter().map(|r| r.t.as_str()).collect()
}

fn chars(s: &str, from: usize, to: usize) -> String {
    s.chars().skip(from).take(to.saturating_sub(from)).collect()
}

/// Every paragraph of the body, tables' cells included, in reading order.
fn paras<'a>(blocks: &'a [Block], out: &mut Vec<&'a Para>) {
    for b in blocks {
        match b {
            Block::Para(p) => out.push(p),
            Block::Table { rows, .. } => {
                for row in rows {
                    for cell in &row.cells {
                        out.extend(cell.paras.iter());
                    }
                }
            }
            _ => {}
        }
    }
}

fn one_line(s: &str) -> String {
    s.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn quoted(s: &str) -> String {
    format!("\"{}\"", one_line(s).replace('"', "\\\""))
}

fn who(author: &str, date: &str) -> String {
    let date = date.trim_end_matches('Z');
    let date = date.get(..10).unwrap_or(date);
    match (author.is_empty(), date.is_empty()) {
        (true, true) => String::new(),
        (false, true) => format!("**{author}**"),
        (true, false) => format!("({date})"),
        (false, false) => format!("**{author}** ({date})"),
    }
}

/// The comments section: each comment with what it is on, its replies under it.
pub fn comments(blocks: &[Block], all: &[Comment]) -> String {
    if all.is_empty() {
        return String::new();
    }
    let mut on: Vec<(u32, String)> = Vec::new();
    let mut ps = Vec::new();
    paras(blocks, &mut ps);
    for p in ps {
        let text = para_text(p);
        for s in &p.comments {
            let part = chars(&text, s.from, s.to);
            match on.iter_mut().find(|o| o.0 == s.id) {
                Some(o) => {
                    o.1.push(' ');
                    o.1.push_str(&part);
                }
                None => on.push((s.id, part)),
            }
        }
    }
    let mut out = String::from("\n## Comments\n\n");
    let mut n = 0;
    for c in all.iter().filter(|c| c.parent.is_none()) {
        n += 1;
        let by = who(&c.author, &c.date);
        let sep = if by.is_empty() { "" } else { ": " };
        out.push_str(&format!("{n}. {by}{sep}{}", one_line(&c.text)));
        if c.done {
            out.push_str(" (resolved)");
        }
        out.push('\n');
        if let Some((_, words)) = on.iter().find(|o| o.0 == c.id).filter(|o| !o.1.trim().is_empty()) {
            out.push_str(&format!("   On: {}\n", quoted(words)));
        }
        for r in all.iter().filter(|r| r.parent == Some(c.id)) {
            let by = who(&r.author, &r.date);
            let sep = if by.is_empty() { "" } else { ": " };
            out.push_str(&format!("   - Reply {by}{sep}{}\n", one_line(&r.text)));
        }
    }
    out
}

fn change_line(text: &str, r: &Revision) -> String {
    let what = if r.kind == "del" { "Deleted" } else { "Inserted" };
    let by = match (&r.author, &r.date) {
        (Some(a), d) => format!(" by {}", who(a, d.as_deref().unwrap_or(""))),
        (None, Some(d)) => format!(" {}", who("", d)),
        (None, None) => String::new(),
    };
    format!("- {what}{by}: {}\n", quoted(&chars(text, r.at, r.at + r.len)))
}

/// A paragraph's words, those taken out included, and its tracked changes over them: each run of words in one change
/// is one change.
fn changes_of(p: &Para) -> (String, Vec<Revision>) {
    let mut text = String::new();
    let mut out: Vec<Revision> = Vec::new();
    let mut at = 0usize;
    let mut last: Option<&dotany_words::docx::Rev> = None;
    for r in &p.runs {
        let n = r.t.chars().count();
        text.push_str(&r.t);
        match (&r.rev, out.last_mut()) {
            (Some(v), Some(o)) if last == Some(v) && o.at + o.len == at => o.len += n,
            (Some(v), _) => {
                out.push(Revision { kind: v.kind.clone(), at, len: n, author: v.author.clone(), date: v.date.clone() })
            }
            _ => {}
        }
        last = r.rev.as_ref();
        at += n;
    }
    (text, out)
}

/// The tracked changes section: what each change put in or took out. The document above shows the words as they would
/// read with every change accepted.
pub fn changes(blocks: &[Block]) -> String {
    let mut out = String::new();
    for b in blocks {
        match b {
            Block::Locked { text, revisions, .. } => {
                for r in revisions {
                    out.push_str(&change_line(text, r));
                }
            }
            Block::Para(p) => {
                let (text, revisions) = changes_of(p);
                for r in &revisions {
                    out.push_str(&change_line(&text, r));
                }
            }
            _ => {}
        }
    }
    if out.is_empty() { out } else { format!("\n## Tracked changes\n\n{out}") }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn comment(id: u32, text: &str, parent: Option<u32>) -> Comment {
        Comment {
            id,
            author: "Lin".into(),
            initials: String::new(),
            date: "2024-05-06T10:00:00Z".into(),
            text: text.into(),
            parent,
            done: false,
            fixed: false,
        }
    }

    #[test]
    fn a_comment_names_its_words_and_its_replies() {
        let para: Para = serde_json::from_value(serde_json::json!({
            "runs": [{"t": "The budget is final."}],
            "comments": [{"id": 1, "from": 4, "to": 10}],
        }))
        .unwrap();
        let blocks = vec![Block::Para(para)];
        let all = vec![comment(1, "Which year?", None), comment(2, "2025", Some(1))];
        let s = comments(&blocks, &all);
        assert!(s.contains("1. **Lin** (2024-05-06): Which year?"), "{s}");
        assert!(s.contains("On: \"budget\""), "{s}");
        assert!(s.contains("- Reply **Lin** (2024-05-06): 2025"), "{s}");
    }

    #[test]
    fn no_comments_no_section() {
        assert_eq!(comments(&[], &[]), "");
        assert_eq!(changes(&[]), "");
    }

    #[test]
    fn a_change_says_what_it_put_in_or_took_out() {
        let r = Revision { kind: "del".into(), at: 4, len: 3, author: Some("Ana".into()), date: None };
        assert_eq!(change_line("the old plan", &r), "- Deleted by **Ana**: \"old\"\n");
    }
}
