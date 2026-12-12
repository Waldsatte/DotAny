//! Word's tracked changes in a paragraph: words put in (`w:ins`, `w:moveTo`) and taken out (`w:del`, `w:moveFrom`).
//!
//! Such a paragraph can't be edited as it is: it is shown with its changes, and each way of settling them (all accepted,
//! all rejected) is read here as the paragraph it would be, so taking one is an ordinary edit. A way that can't be
//! written as one paragraph (a paragraph mark put in or taken out joins two paragraphs; a change of look needs the look
//! it had) is not offered.

use super::xml::{El, Node};
use serde::{Deserialize, Serialize};

/// A change in a paragraph's words as they are shown: `len` characters (code points) from `at`, put in or taken out.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Revision {
    /// `ins` or `del`.
    pub kind: String,
    pub at: usize,
    pub len: usize,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub author: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub date: Option<String>,
}

const INS: [&str; 2] = ["w:ins", "w:moveTo"];
const DEL: [&str; 2] = ["w:del", "w:moveFrom"];

/// Whether the paragraph holds a tracked change of any kind, its own mark's included.
pub(crate) fn has_revisions(p: &El) -> bool {
    p.has_deep("w:ins")
        || p.has_deep("w:del")
        || p.has_deep("w:moveTo")
        || p.has_deep("w:moveFrom")
        || p.has_deep("w:rPrChange")
        || p.has_deep("w:pPrChange")
}

/// The paragraph's words with what was taken out still among them, and where the changes are. None for a paragraph with
/// pictures, equations or objects among its words, which are shown as they are drawn instead.
pub(crate) fn shown(p: &El, src: &str) -> Option<(String, Vec<Revision>)> {
    if ["w:drawing", "w:pict", "w:object", "m:oMath", "m:oMathPara"].iter().any(|n| p.has_deep(n)) {
        return None;
    }
    let mut text = String::new();
    let mut at = 0usize;
    let mut revs: Vec<Revision> = Vec::new();
    walk(p, src, None, &mut text, &mut at, &mut revs);
    Some((text, revs))
}

type Change = (&'static str, Option<String>, Option<String>);

fn walk(el: &El, src: &str, now: Option<&Change>, text: &mut String, at: &mut usize, revs: &mut Vec<Revision>) {
    for k in &el.kids {
        let Node::El(e) = k else { continue };
        let name = e.name.as_str();
        let add = |s: &str, text: &mut String, at: &mut usize, revs: &mut Vec<Revision>| {
            let n = s.chars().count();
            if n == 0 {
                return;
            }
            text.push_str(s);
            if let Some((kind, author, date)) = now {
                match revs.last_mut() {
                    Some(r) if r.kind == *kind && r.at + r.len == *at && r.author == *author && r.date == *date => {
                        r.len += n
                    }
                    _ => revs.push(Revision {
                        kind: (*kind).into(),
                        at: *at,
                        len: n,
                        author: author.clone(),
                        date: date.clone(),
                    }),
                }
            }
            *at += n;
        };
        match name {
            "w:pPr" | "w:rPr" | "w:instrText" | "w:delInstrText" | "mc:Fallback" => {}
            "w:t" | "w:delText" => add(&e.text(src), text, at, revs),
            "w:tab" | "w:ptab" => add("\t", text, at, revs),
            "w:br" | "w:cr" => add("\n", text, at, revs),
            _ if INS.contains(&name) || DEL.contains(&name) => {
                let kind = if INS.contains(&name) { "ins" } else { "del" };
                let change = (kind, e.attr("w:author"), e.attr("w:date"));
                walk(e, src, Some(&change), text, at, revs);
            }
            _ => walk(e, src, now, text, at, revs),
        }
    }
}

/// The paragraph's XML with every change accepted (`accept`) or rejected. None where that can't stay one paragraph, or
/// would need a look the file doesn't keep.
pub(crate) fn resolved(p: &El, src: &str, accept: bool) -> Option<String> {
    let mut out = String::new();
    emit(p, src, accept, &mut out)?;
    Some(out)
}

fn emit(el: &El, src: &str, accept: bool, out: &mut String) -> Option<()> {
    let name = el.name.as_str();
    if name == "w:rPrChange" || name == "w:pPrChange" || name == "w:sectPrChange" || name == "w:numberingChange" {
        // accepting keeps the look as it is; rejecting needs the look before, which is written as a whole set of
        // properties and is not taken apart here
        return if accept { Some(()) } else { None };
    }
    if INS.contains(&name) || DEL.contains(&name) {
        let keep = INS.contains(&name) == accept;
        if el.kids.is_empty() {
            // an empty one marks the paragraph mark put in or taken out: a mark put in and kept, or taken out and
            // brought back, is the paragraph as it stands without the marker; the other way would join two paragraphs
            return if keep { Some(()) } else { None };
        }
        if !keep {
            return Some(());
        }
        for k in &el.kids {
            match k {
                Node::El(e) => emit(e, src, accept, out)?,
                Node::Text(a, b) | Node::Other(a, b) => out.push_str(&src[*a..*b]),
            }
        }
        return Some(());
    }
    if name.ends_with("RangeStart") || name.ends_with("RangeEnd") {
        let moved = name.starts_with("w:moveFrom") || name.starts_with("w:moveTo");
        if moved {
            return Some(());
        }
    }
    let renamed = match name {
        "w:delText" => Some("w:t"),
        "w:delInstrText" => Some("w:instrText"),
        _ => None,
    };
    if renamed.is_none() && !needs_change(el) {
        out.push_str(el.raw(src));
        return Some(());
    }
    let tag = renamed.unwrap_or(name);
    if el.inner_start == el.inner_end && el.raw(src).ends_with("/>") {
        out.push_str(&format!("<{tag}{}/>", el.attrs));
        return Some(());
    }
    out.push_str(&format!("<{tag}{}>", el.attrs));
    for k in &el.kids {
        match k {
            Node::El(e) => emit(e, src, accept, out)?,
            Node::Text(a, b) | Node::Other(a, b) => out.push_str(&src[*a..*b]),
        }
    }
    out.push_str(&format!("</{tag}>"));
    Some(())
}

fn needs_change(el: &El) -> bool {
    el.kids.iter().any(|k| match k {
        Node::El(e) => {
            INS.contains(&e.name.as_str())
                || DEL.contains(&e.name.as_str())
                || e.name.ends_with("PrChange")
                || e.name == "w:numberingChange"
                || e.name == "w:delText"
                || e.name == "w:delInstrText"
                || e.name.starts_with("w:moveFrom")
                || e.name.starts_with("w:moveTo")
                || needs_change(e)
        }
        _ => false,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::docx::xml;

    const P: &str = r#"<w:p><w:r><w:t xml:space="preserve">我们 </w:t></w:r><w:ins w:id="1" w:author="李" w:date="2026-01-02T00:00:00Z"><w:r><w:t>今天</w:t></w:r></w:ins><w:del w:id="2" w:author="李"><w:r><w:delText>明天</w:delText></w:r></w:del><w:r><w:t>见</w:t></w:r></w:p>"#;

    #[test]
    fn a_paragraphs_changes_are_shown_where_they_are() {
        let p = xml::parse(P).unwrap();
        let (text, revs) = shown(&p, P).unwrap();
        assert_eq!(text, "我们 今天明天见");
        assert_eq!(revs.len(), 2);
        assert_eq!((revs[0].kind.as_str(), revs[0].at, revs[0].len), ("ins", 3, 2));
        assert_eq!(revs[0].author.as_deref(), Some("李"));
        assert_eq!((revs[1].kind.as_str(), revs[1].at, revs[1].len), ("del", 5, 2));
    }

    #[test]
    fn accepting_keeps_what_was_put_in_and_rejecting_what_was_taken_out() {
        let p = xml::parse(P).unwrap();
        let yes = resolved(&p, P, true).unwrap();
        assert!(yes.contains("今天") && !yes.contains("明天") && !yes.contains("w:ins"), "{yes}");
        let no = resolved(&p, P, false).unwrap();
        assert!(no.contains("<w:t>明天</w:t>") && !no.contains("今天") && !no.contains("w:del"), "{no}");
    }

    #[test]
    fn a_paragraph_mark_put_in_can_be_accepted_but_not_rejected() {
        let src =
            r#"<w:p><w:pPr><w:rPr><w:ins w:id="3" w:author="李"/></w:rPr></w:pPr><w:r><w:t>新段</w:t></w:r></w:p>"#;
        let p = xml::parse(src).unwrap();
        let yes = resolved(&p, src, true).unwrap();
        assert!(!yes.contains("w:ins"), "{yes}");
        assert!(resolved(&p, src, false).is_none());
    }
}
