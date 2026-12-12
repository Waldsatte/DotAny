//! A document's header and footer: one line of words each, the footer's often with the page number. Each is read from
//! the part the last section's `w:sectPr` names for its pages (`w:headerReference`, `w:footerReference`, of type
//! `default`). One that is a single paragraph of plain words in one look, with at most a `PAGE` field among them, can
//! be edited; editing rewrites only that paragraph's runs, and its field is written back as it was. Anything else (a
//! picture, a table, a second line, other fields, sections of their own, odd and even pages set apart) is shown and kept
//! as it is. A document with neither gets the part when one is first written.

use super::write::Parts;
use super::xml::{self, El, Node, escape_attr, escape_text};
use super::{MATH_CHAR, WML};
use serde::{Deserialize, Serialize};

const HEADER_REL: &str = "http://schemas.openxmlformats.org/officeDocument/2006/relationships/header";
const FOOTER_REL: &str = "http://schemas.openxmlformats.org/officeDocument/2006/relationships/footer";
const HEADER_TYPE: &str = "application/vnd.openxmlformats-officedocument.wordprocessingml.header+xml";
const FOOTER_TYPE: &str = "application/vnd.openxmlformats-officedocument.wordprocessingml.footer+xml";
const R_NS: &str = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";

/// A header or a footer as the page shows it. The page number is one object replacement character (U+FFFC) in `text`.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
pub struct Margin {
    pub text: String,
    /// It can't be edited here: it is shown, and kept as it is.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub fixed: bool,
    /// `center` or `right`; left when absent.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub align: Option<String>,
    /// The first page's own, when the section sets its first page apart (`w:titlePg`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub first: Option<String>,
}

/// What the page sends back for a header or a footer.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct MarginIn {
    pub text: String,
}

/// One of the two, as the file has it.
#[derive(Clone, Debug, Default)]
pub(crate) struct Side {
    /// the part, when the section names one
    part: Option<String>,
    shown: Margin,
    /// where the paragraph that holds the words is in the part, and how to write it
    line: Option<Line>,
}

#[derive(Clone, Debug)]
struct Line {
    /// the paragraph, as it is in the part
    raw: String,
    /// its start tag and properties, then its end tag
    open: String,
    close: String,
    /// the words' run properties
    look: String,
    /// the page number field, as the file has it
    field: Option<String>,
}

#[derive(Clone, Debug, Default)]
pub(crate) struct Margins {
    header: Side,
    footer: Side,
}

impl Margins {
    /// The last section's header and footer. `document` is the main part, `rels` its relationships (id to target).
    pub(crate) fn read(
        bytes: &[u8],
        document: &str,
        rels: &std::collections::HashMap<String, String>,
        settings: &str,
    ) -> Margins {
        let Some(root) = xml::parse(document) else { return Margins::default() };
        let Some(body) = root.child("w:body") else { return Margins::default() };
        let sect = body.els().filter(|e| e.name == "w:sectPr").last();
        // a section of its own anywhere in the body, or odd and even pages set apart: shown, not edited
        let odd_even = xml::parse(settings)
            .and_then(|s| {
                s.child("w:evenAndOddHeaders")
                    .map(|e| !matches!(e.attr("w:val").as_deref(), Some("0" | "false" | "off")))
            })
            .unwrap_or(false);
        let apart = odd_even
            || body.els().any(|p| p.name == "w:p" && p.child("w:pPr").is_some_and(|pr| pr.child("w:sectPr").is_some()));
        let title_pg = sect
            .and_then(|s| s.child("w:titlePg"))
            .is_some_and(|t| !matches!(t.attr("w:val").as_deref(), Some("0" | "false" | "off")));
        let side = |tag: &str| {
            let refs: Vec<&El> = sect.map(|s| s.els().filter(|e| e.name == tag).collect()).unwrap_or_default();
            let part_of = |kind: &str| {
                refs.iter()
                    .find(|r| r.attr("w:type").as_deref().unwrap_or("default") == kind)
                    .and_then(|r| r.attr("r:id"))
                    .and_then(|id| rels.get(&id))
                    .map(|t| match t.strip_prefix('/') {
                        Some(abs) => abs.to_string(),
                        None => format!("word/{t}"),
                    })
            };
            let text_of = |part: &Option<String>| {
                part.as_ref().and_then(|p| super::package::read_part(bytes, p)).and_then(|b| String::from_utf8(b).ok())
            };
            let part = part_of("default");
            let mut s = match text_of(&part) {
                Some(src) => read_part(&src),
                None => Side::default(),
            };
            s.part = part;
            if title_pg {
                let first = part_of("first");
                s.shown.first = Some(text_of(&first).map(|src| read_part(&src).shown.text).unwrap_or_default());
            }
            if apart {
                s.shown.fixed = true;
                s.line = None;
            }
            s
        };
        Margins { header: side("w:headerReference"), footer: side("w:footerReference") }
    }

    pub(crate) fn header(&self) -> Margin {
        self.header.shown.clone()
    }

    pub(crate) fn footer(&self) -> Margin {
        self.footer.shown.clone()
    }

    /// The words wanted for each; a side whose words are as they were is left alone. `document` is the main part as it
    /// is to be written, given back with a reference added for a part made here. `style` gives a paragraph style's id
    /// by Word's name (`header`, `footer`).
    pub(crate) fn write(
        &self,
        header: Option<&MarginIn>,
        footer: Option<&MarginIn>,
        document: &mut String,
        style: &dyn Fn(&str) -> Option<String>,
        parts: &mut Parts,
    ) -> Result<(), String> {
        for (side, wanted, kind) in [(&self.header, header, "header"), (&self.footer, footer, "footer")] {
            let Some(wanted) = wanted else { continue };
            if wanted.text == side.shown.text {
                continue;
            }
            if side.shown.fixed {
                return Err(format!("the {kind} can't be changed here"));
            }
            let text = &wanted.text;
            if text.chars().any(|c| c.is_control() && c != '\t') || text.matches(MATH_CHAR).count() > 1 {
                return Err(format!("the {kind}'s words are not one line"));
            }
            match (&side.part, &side.line) {
                (Some(part), Some(line)) => {
                    let src = parts.current(part).ok_or("a header or footer part is missing")?;
                    let next = format!("{}{}{}", line.open, runs(text, &line.look, line.field.as_deref()), line.close);
                    let at = src.find(&line.raw).ok_or("a header or footer is not where it was")?;
                    let out = format!("{}{}{}", &src[..at], next, &src[at + line.raw.len()..]);
                    parts.set(part, out.into_bytes());
                }
                (Some(_), None) => return Err(format!("the {kind} can't be changed here")),
                (None, _) => {
                    if text.is_empty() {
                        continue;
                    }
                    let (root, rel, ctype, tag) = match kind {
                        "header" => ("w:hdr", HEADER_REL, HEADER_TYPE, "w:headerReference"),
                        _ => ("w:ftr", FOOTER_REL, FOOTER_TYPE, "w:footerReference"),
                    };
                    let mut n = 1;
                    while parts.current(&format!("word/{kind}{n}.xml")).is_some() {
                        n += 1;
                    }
                    let name = format!("{kind}{n}.xml");
                    let pstyle =
                        style(kind).map(|id| format!("<w:pStyle w:val=\"{}\"/>", escape_attr(&id))).unwrap_or_default();
                    let part = format!(
                        "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>\n<{root} xmlns:w=\"{WML}\" xmlns:r=\"{R_NS}\"><w:p><w:pPr>{pstyle}<w:jc w:val=\"center\"/></w:pPr>{}</w:p></{root}>",
                        runs(text, "", None)
                    );
                    parts.set(&format!("word/{name}"), part.into_bytes());
                    parts.content_type_override(&format!("word/{name}"), ctype)?;
                    let id = parts.add_relationship(rel, &name)?;
                    let ns = if document.contains(&format!("xmlns:r=\"{R_NS}\"")) {
                        String::new()
                    } else {
                        format!(" xmlns:r=\"{R_NS}\"")
                    };
                    let reference = format!("<{tag}{ns} w:type=\"default\" r:id=\"{id}\"/>");
                    add_to_section(document, &reference)?;
                }
            }
        }
        Ok(())
    }
}

/// The reference goes first in the last section's properties, where the format wants headers and footers named.
fn add_to_section(document: &mut String, reference: &str) -> Result<(), String> {
    let end = document.rfind("</w:body>").ok_or("no body")?;
    match document[..end].rfind("<w:sectPr") {
        Some(at) => {
            let close = at + document[at..].find('>').ok_or("bad section")?;
            if document[..close].ends_with('/') {
                let attrs = document[at + "<w:sectPr".len()..close - 1].to_string();
                document.replace_range(at..=close, &format!("<w:sectPr{attrs}>{reference}</w:sectPr>"));
            } else {
                document.insert_str(close + 1, reference);
            }
        }
        None => document.insert_str(end, &format!("<w:sectPr>{reference}</w:sectPr>")),
    }
    Ok(())
}

fn runs(text: &str, look: &str, field: Option<&str>) -> String {
    let run = |t: &str| {
        if t.is_empty() {
            return String::new();
        }
        let mut out = format!("<w:r>{look}");
        for (i, piece) in t.split('\t').enumerate() {
            if i > 0 {
                out.push_str("<w:tab/>");
            }
            if !piece.is_empty() {
                out.push_str(&format!("<w:t xml:space=\"preserve\">{}</w:t>", escape_text(piece)));
            }
        }
        out.push_str("</w:r>");
        out
    };
    match text.split_once(MATH_CHAR) {
        None => run(text),
        Some((before, after)) => {
            let page = match field {
                Some(raw) => raw.to_string(),
                None => [
                    "<w:fldChar w:fldCharType=\"begin\"/>",
                    "<w:instrText xml:space=\"preserve\"> PAGE </w:instrText>",
                    "<w:fldChar w:fldCharType=\"separate\"/>",
                    "<w:t>1</w:t>",
                    "<w:fldChar w:fldCharType=\"end\"/>",
                ]
                .iter()
                .map(|k| format!("<w:r>{look}{k}</w:r>"))
                .collect(),
            };
            format!("{}{page}{}", run(before), run(after))
        }
    }
}

/// A header or footer part: what it shows, and its line when it is one that can be edited.
fn read_part(src: &str) -> Side {
    let Some(root) = xml::parse(src) else {
        return Side { shown: Margin { fixed: true, ..Margin::default() }, ..Side::default() };
    };
    // its paragraphs, Word's page number gallery around one included
    let mut paras: Vec<&El> = Vec::new();
    let mut plain = true;
    for e in root.els() {
        match e.name.as_str() {
            "w:p" => paras.push(e),
            "w:sdt" => match e.child("w:sdtContent") {
                Some(c) => {
                    for k in c.els() {
                        if k.name == "w:p" { paras.push(k) } else { plain = false }
                    }
                }
                None => plain = false,
            },
            "w:bookmarkStart" | "w:bookmarkEnd" | "w:proofErr" => {}
            _ => plain = false,
        }
    }
    let read: Vec<Option<Read>> = paras.iter().map(|p| read_para(p, src)).collect();
    let with_words: Vec<usize> =
        (0..paras.len()).filter(|i| read[*i].as_ref().is_none_or(|r| !r.text.is_empty())).collect();
    let shown_text = |i: usize| match &read[i] {
        Some(r) => r.text.clone(),
        None => words_of(paras[i], src),
    };
    let text = with_words.iter().map(|i| shown_text(*i)).collect::<Vec<_>>().join(" ");
    let at = with_words.first().copied().or(if paras.is_empty() { None } else { Some(0) });
    let align = at.and_then(|i| paras[i].child("w:pPr")).and_then(|pr| pr.child("w:jc")).and_then(|j| j.attr("w:val"));
    let align = match align.as_deref() {
        Some("center") => Some("center".to_string()),
        Some("right" | "end") => Some("right".to_string()),
        _ => None,
    };
    let line = match (plain, with_words.len(), at) {
        (true, 0 | 1, Some(i)) => read[i].as_ref().map(|r| {
            let p = paras[i];
            let raw = p.raw(src).to_string();
            let ppr = p.child("w:pPr").map(|e| e.raw(src)).unwrap_or_default();
            let (open, close) = if p.inner_start == p.inner_end && raw.ends_with("/>") {
                (format!("<w:p{}>{ppr}", attrs_of(&raw)), "</w:p>".to_string())
            } else {
                (format!("{}{ppr}", &src[p.start..p.inner_start]), "</w:p>".to_string())
            };
            Line { raw, open, close, look: r.look.clone(), field: r.field.clone() }
        }),
        _ => None,
    };
    let fixed = line.is_none();
    Side { part: None, shown: Margin { text, fixed, align, first: None }, line }
}

fn attrs_of(raw: &str) -> String {
    raw.trim_start_matches("<w:p").trim_end_matches("/>").to_string()
}

struct Read {
    text: String,
    look: String,
    field: Option<String>,
}

/// A run's properties without those that change nothing seen.
fn shown_look(rpr: &str) -> String {
    let Some(el) = super::xml::parse(rpr) else { return rpr.to_string() };
    let mut out = String::new();
    for k in &el.kids {
        let Node::El(e) = k else { continue };
        match e.name.as_str() {
            "w:noProof" | "w:lang" | "w:proofErr" => {}
            "w:rFonts" => {
                let attrs = super::xml_attrs_without(&e.attrs, &["w:hint"]);
                if !attrs.trim().is_empty() {
                    out.push_str(&format!("<w:rFonts{attrs}/>"));
                }
            }
            _ => out.push_str(e.raw(rpr)),
        }
    }
    out
}

/// A paragraph of words in one look and at most one `PAGE` field, read; anything else isn't.
fn read_para(p: &El, src: &str) -> Option<Read> {
    let mut text = String::new();
    let mut look: Option<String> = None;
    let mut field: Option<String> = None;
    // 0: outside a field, 1: its instruction, 2: its result
    let mut state = 0;
    let mut instr = String::new();
    let mut field_start = 0;
    // runs whose looks differ only in what doesn't show (a font hint, proofing, the language) are one look: Word splits
    // its own header and footer runs on those; the words are written in the first run's look
    let mut first: Option<String> = None;
    let mut same = |rpr: &str| {
        let shown = shown_look(rpr);
        match &first {
            Some(l) => *l == shown,
            None => {
                first = Some(shown);
                look = Some(rpr.to_string());
                true
            }
        }
    };
    for k in &p.kids {
        let Node::El(e) = k else { continue };
        match e.name.as_str() {
            "w:pPr" | "w:proofErr" | "w:bookmarkStart" | "w:bookmarkEnd" => {}
            "w:fldSimple" => {
                let is_page = e.attr("w:instr").is_some_and(|i| i.split_whitespace().next() == Some("PAGE"));
                if !is_page || field.is_some() || state != 0 {
                    return None;
                }
                field = Some(e.raw(src).to_string());
                text.push(MATH_CHAR);
            }
            "w:r" => {
                let rpr = e.child("w:rPr").map(|r| r.raw(src)).unwrap_or_default();
                for c in e.els() {
                    match c.name.as_str() {
                        "w:rPr" | "w:lastRenderedPageBreak" => {}
                        "w:fldChar" => match c.attr("w:fldCharType").as_deref() {
                            Some("begin") if state == 0 && field.is_none() => {
                                state = 1;
                                instr.clear();
                                field_start = e.start;
                            }
                            Some("separate") if state == 1 => state = 2,
                            Some("end") if state >= 1 => {
                                if instr.split_whitespace().next() != Some("PAGE") {
                                    return None;
                                }
                                field = Some(src[field_start..e.end].to_string());
                                text.push(MATH_CHAR);
                                state = 0;
                            }
                            _ => return None,
                        },
                        "w:instrText" if state == 1 => instr.push_str(&c.text(src)),
                        "w:t" if state == 2 => {}
                        "w:t" if state == 0 => {
                            if !same(rpr) {
                                return None;
                            }
                            let t = c.text(src);
                            if t.contains(MATH_CHAR) {
                                return None;
                            }
                            text.push_str(&t);
                        }
                        "w:tab" if state == 0 => {
                            if !same(rpr) {
                                return None;
                            }
                            text.push('\t');
                        }
                        _ => return None,
                    }
                }
            }
            _ => return None,
        }
    }
    if state != 0 {
        return None;
    }
    // the field's own look, for words when there are none
    let look = look.unwrap_or_else(|| {
        field
            .as_deref()
            .and_then(|f| {
                xml::parse(&format!("<x>{f}</x>"))
                    .and_then(|x| x.find("w:rPr").map(|r| r.raw(&format!("<x>{f}</x>")).to_string()))
            })
            .unwrap_or_default()
    });
    Some(Read { text, look, field })
}

/// What a paragraph that can't be edited says, for showing: its words, a page number as U+FFFC.
fn words_of(p: &El, src: &str) -> String {
    let mut out = String::new();
    let mut instr = String::new();
    let mut in_result = false;
    fn walk(e: &El, src: &str, out: &mut String, instr: &mut String, in_result: &mut bool) {
        for c in e.els() {
            match c.name.as_str() {
                "w:fldChar" => match c.attr("w:fldCharType").as_deref() {
                    Some("begin") => instr.clear(),
                    Some("separate") => {
                        *in_result = true;
                        if instr.split_whitespace().next() == Some("PAGE") {
                            out.push(MATH_CHAR);
                        }
                    }
                    Some("end") => *in_result = false,
                    _ => {}
                },
                "w:instrText" => instr.push_str(&c.text(src)),
                "w:t" if !(*in_result && instr.split_whitespace().next() == Some("PAGE")) => out.push_str(&c.text(src)),
                "w:tab" => out.push('\t'),
                "w:fldSimple" if c.attr("w:instr").is_some_and(|i| i.split_whitespace().next() == Some("PAGE")) => {
                    out.push(MATH_CHAR)
                }
                _ => walk(c, src, out, instr, in_result),
            }
        }
    }
    walk(p, src, &mut out, &mut instr, &mut in_result);
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn words_split_by_word_on_a_font_hint_are_one_look() {
        let src = r#"<w:ftr xmlns:w="w"><w:p><w:pPr><w:jc w:val="center"/></w:pPr><w:r><w:rPr><w:rFonts w:hint="eastAsia"/></w:rPr><w:t>第</w:t></w:r><w:r><w:t xml:space="preserve"> </w:t></w:r><w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText xml:space="preserve"> PAGE  \* MERGEFORMAT </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:rPr><w:noProof/></w:rPr><w:t>1</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r><w:r><w:t xml:space="preserve"> 页</w:t></w:r></w:p></w:ftr>"#;
        let s = read_part(src);
        assert!(!s.shown.fixed);
        assert_eq!(s.shown.text, "第 \u{FFFC} 页");
    }

    #[test]
    fn a_footer_with_its_page_number_reads_as_one_line() {
        let src = r#"<w:ftr xmlns:w="w"><w:sdt><w:sdtPr/><w:sdtContent><w:p><w:pPr><w:jc w:val="center"/></w:pPr><w:r><w:t xml:space="preserve">第 </w:t></w:r><w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText xml:space="preserve"> PAGE   \* MERGEFORMAT </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:t>2</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r><w:r><w:t xml:space="preserve"> 页</w:t></w:r></w:p></w:sdtContent></w:sdt><w:p/></w:ftr>"#;
        let s = read_part(src);
        assert_eq!(s.shown.text, "第 \u{FFFC} 页");
        assert_eq!(s.shown.align.as_deref(), Some("center"));
        assert!(!s.shown.fixed);
        let line = s.line.unwrap();
        assert!(line.field.unwrap().contains("MERGEFORMAT"));
    }

    #[test]
    fn a_header_with_a_picture_is_shown_and_kept() {
        let src = r#"<w:hdr xmlns:w="w"><w:p><w:r><w:t>名称</w:t></w:r><w:r><w:drawing/></w:r></w:p></w:hdr>"#;
        let s = read_part(src);
        assert_eq!(s.shown.text, "名称");
        assert!(s.shown.fixed && s.line.is_none());
    }
}
