//! Footnotes: a run holding a reference in the body, and an entry in the footnotes part.
//!
//! A footnote whose reference stands in a paragraph the editor can change is the editor's: the reference is one
//! character among the paragraph's words (as an equation is), and the footnote's words go with it. Its words can be
//! edited when the entry is one paragraph of plain words in one look, after the run with its number; the entry is then
//! written again with the new words, keeping its paragraph's properties and the run with its number as they were. Any
//! other entry (several paragraphs, words in different looks, a table, a bookmark) is shown and kept as it is.
//!
//! A reference that was read is written back as it was. Nothing in the footnotes part changes unless a footnote's words
//! change, one is added, or one the editor held is no longer anywhere in the document.

use super::write::Parts;
use super::xml::{self, El, Node, escape_attr, escape_text};
use std::collections::{HashMap, HashSet};

const PART_TYPE: &str = "application/vnd.openxmlformats-officedocument.wordprocessingml.footnotes+xml";
const REL_TYPE: &str = "http://schemas.openxmlformats.org/officeDocument/2006/relationships/footnotes";
const WML: &str = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
/// A new footnotes part: Word's line above the footnotes and the one it draws when they run on to the next page.
const NEW_PART: &str = "<w:footnote w:type=\"separator\" w:id=\"-1\"><w:p><w:pPr><w:spacing w:after=\"0\" w:line=\"240\" w:lineRule=\"auto\"/></w:pPr><w:r><w:separator/></w:r></w:p></w:footnote><w:footnote w:type=\"continuationSeparator\" w:id=\"0\"><w:p><w:pPr><w:spacing w:after=\"0\" w:line=\"240\" w:lineRule=\"auto\"/></w:pPr><w:r><w:continuationSeparator/></w:r></w:p></w:footnote>";

/// A footnote in the footnotes part.
#[derive(Clone, Debug)]
pub(crate) struct Entry {
    /// Its words, one line per paragraph, without the space Word puts after the number.
    pub(crate) text: String,
    pub(crate) editable: bool,
    /// The whole entry as the part has it.
    raw: String,
    /// For one that can be edited: everything up to the end of the run with its number, the look of its words, and
    /// what closes the paragraph and the entry.
    head: String,
    look: String,
    tail: String,
}

#[derive(Clone, Debug, Default)]
pub(crate) struct Notes {
    /// The footnotes part, when the file has one.
    part: Option<String>,
    pub(crate) entries: HashMap<i64, Entry>,
    /// The reference run of each footnote the editor holds, as it was read or last written.
    pub(crate) refs: HashMap<i64, String>,
}

/// The styles a new footnote is written with: of its number in the text and in the note, and of the note's paragraph.
pub(crate) struct Looks {
    pub(crate) reference: Option<String>,
    pub(crate) text: Option<String>,
}

impl Notes {
    pub(crate) fn read(bytes: &[u8]) -> Notes {
        let mut out = Notes::default();
        let Some(part) = part_of(bytes) else { return out };
        if let Some(text) = text_of(bytes, &part) {
            out.entries = entries(&text);
        }
        out.part = Some(part);
        out
    }

    /// The lowest id a new footnote can take: past every entry, Word's two separators (-1 and 0) included.
    pub(crate) fn next_id(&self) -> i64 {
        self.entries.keys().copied().max().unwrap_or(0).max(0) + 1
    }

    /// The reference run of a footnote: as it was for one the editor holds, else a new one.
    pub(crate) fn reference(&self, id: i64, looks: &Looks) -> String {
        match self.refs.get(&id) {
            Some(raw) => raw.clone(),
            None => format!("<w:r>{}<w:footnoteReference w:id=\"{id}\"/></w:r>", ref_props(looks)),
        }
    }

    /// The footnotes part with these footnotes (id and words, in the document's order) and without the ones the editor
    /// held that the document no longer refers to (`document` is the document as it will be written).
    pub(crate) fn write(
        &self,
        held: &[(i64, String)],
        document: &str,
        looks: &Looks,
        parts: &mut Parts,
    ) -> Result<(), String> {
        let referred = referred_ids(document);
        let gone: Vec<i64> = self.refs.keys().copied().filter(|id| !referred.contains(id)).collect();
        let changed: Vec<&(i64, String)> = held
            .iter()
            .filter(|(id, text)| self.entries.get(id).is_some_and(|e| e.editable && &e.text != text))
            .collect();
        let added: Vec<&(i64, String)> = held.iter().filter(|(id, _)| !self.entries.contains_key(id)).collect();
        let gone: Vec<i64> = gone.into_iter().filter(|id| self.entries.contains_key(id)).collect();
        if changed.is_empty() && added.is_empty() && gone.is_empty() {
            return Ok(());
        }
        let (name, mut text) = match &self.part {
            Some(name) => (name.clone(), parts.current(name).ok_or("no footnotes part")?),
            None => {
                let name = "word/footnotes.xml".to_string();
                let text = format!(
                    "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>\n<w:footnotes xmlns:w=\"{WML}\">{NEW_PART}</w:footnotes>"
                );
                parts.content_type_override(&name, PART_TYPE)?;
                parts.add_relationship(REL_TYPE, "footnotes.xml")?;
                (name, text)
            }
        };
        for (id, words) in changed {
            let e = &self.entries[id];
            let next = format!("{}{}{}", e.head, words_run(&e.look, words), e.tail);
            text = replace_once(&text, &e.raw, &next).ok_or("a footnote is not where it was")?;
        }
        for id in gone {
            text = replace_once(&text, &self.entries[&id].raw, "").ok_or("a footnote is not where it was")?;
        }
        let mut add = String::new();
        for (id, words) in added {
            let ppr = match &looks.text {
                Some(style) => format!("<w:pPr><w:pStyle w:val=\"{}\"/></w:pPr>", escape_attr(style)),
                None => String::new(),
            };
            add.push_str(&format!(
                "<w:footnote w:id=\"{id}\"><w:p>{ppr}<w:r>{}<w:footnoteRef/></w:r>{}</w:p></w:footnote>",
                ref_props(looks),
                words_run("", words)
            ));
        }
        if !add.is_empty() {
            let close = text.rfind("</w:footnotes>").ok_or("bad footnotes part")?;
            text = format!("{}{add}{}", &text[..close], &text[close..]);
        }
        parts.set(&name, text.into_bytes());
        Ok(())
    }
}

fn ref_props(looks: &Looks) -> String {
    match &looks.reference {
        Some(style) => format!("<w:rPr><w:rStyle w:val=\"{}\"/></w:rPr>", escape_attr(style)),
        None => "<w:rPr><w:vertAlign w:val=\"superscript\"/></w:rPr>".into(),
    }
}

/// The note's words after its number, with the space Word puts between them.
fn words_run(look: &str, words: &str) -> String {
    format!("<w:r>{look}<w:t xml:space=\"preserve\"> {}</w:t></w:r>", escape_text(words))
}

fn replace_once(text: &str, old: &str, new: &str) -> Option<String> {
    let at = text.find(old)?;
    Some(format!("{}{new}{}", &text[..at], &text[at + old.len()..]))
}

/// The footnotes a document refers to.
fn referred_ids(document: &str) -> HashSet<i64> {
    let mut out = HashSet::new();
    let mut rest = document;
    const TAG: &str = "<w:footnoteReference";
    while let Some(at) = rest.find(TAG) {
        rest = &rest[at + TAG.len()..];
        let end = rest.find('>').unwrap_or(rest.len());
        if let Some(id) = xml::attr_in(&rest[..end], "w:id").and_then(|v| v.parse::<i64>().ok()) {
            out.insert(id);
        }
        rest = &rest[end..];
    }
    out
}

fn text_of(bytes: &[u8], name: &str) -> Option<String> {
    super::package::read_part(bytes, name)
        .and_then(|b| String::from_utf8(b).ok())
        .map(|s| s.trim_start_matches('\u{feff}').to_string())
}

/// Where the document's relationships put its footnotes.
fn part_of(bytes: &[u8]) -> Option<String> {
    let rels = text_of(bytes, "word/_rels/document.xml.rels")?;
    let root = xml::parse(&rels)?;
    let r = root.els().find(|r| {
        r.name == "Relationship"
            && r.attr("Type").is_some_and(|t| t == REL_TYPE)
            && r.attr("TargetMode").is_none_or(|m| m != "External")
    })?;
    let target = r.attr("Target")?;
    Some(match target.strip_prefix('/') {
        Some(abs) => abs.to_string(),
        None => format!("word/{target}"),
    })
}

fn entries(text: &str) -> HashMap<i64, Entry> {
    let mut out = HashMap::new();
    let Some(root) = xml::parse(text) else { return out };
    for e in root.els().filter(|e| e.name == "w:footnote") {
        let Some(id) = e.attr("w:id").and_then(|v| v.parse::<i64>().ok()) else { continue };
        out.insert(id, entry(e, text));
    }
    out
}

fn entry(e: &El, src: &str) -> Entry {
    let raw = e.raw(src).to_string();
    let fixed = |text: String| Entry {
        text,
        editable: false,
        raw: raw.clone(),
        head: String::new(),
        look: String::new(),
        tail: String::new(),
    };
    let shown = || {
        let lines: Vec<String> = e.els().filter(|p| p.name == "w:p").map(|p| words_in(p, src)).collect();
        lines.join("\n").trim().to_string()
    };
    // a separator, or anything but one plain paragraph
    let paras: Vec<&El> = e.els().collect();
    if e.attr("w:type").is_some_and(|t| t != "normal")
        || paras.len() != 1
        || paras[0].name != "w:p"
        || e.kids.iter().any(|k| matches!(k, Node::Other(..)))
    {
        return fixed(shown());
    }
    let p = paras[0];
    let mut number_end = None;
    let mut look: Option<String> = None;
    let mut words = String::new();
    let mut plain = !p.kids.iter().any(|k| matches!(k, Node::Other(..)));
    for k in p.els() {
        match k.name.as_str() {
            "w:pPr" if number_end.is_none() && !k.has_deep("w:pPrChange") => {}
            "w:proofErr" => {}
            "w:r" => {
                let rpr = k.child("w:rPr").map(|r| r.raw(src).to_string()).unwrap_or_default();
                let mut kinds = k.els().filter(|c| c.name != "w:rPr" && c.name != "w:lastRenderedPageBreak");
                let (Some(only), None) = (kinds.next(), kinds.next()) else {
                    plain = false;
                    continue;
                };
                match only.name.as_str() {
                    "w:footnoteRef" if number_end.is_none() && words.is_empty() => number_end = Some(k.end),
                    "w:t" if number_end.is_some() && only.kids.iter().all(|c| matches!(c, Node::Text(..))) => {
                        let t = only.text(src);
                        words.push_str(&t);
                        // a run of spaces has no look to keep
                        if !t.trim().is_empty() {
                            match &look {
                                None => look = Some(rpr),
                                Some(l) if *l != rpr => plain = false,
                                _ => {}
                            }
                        }
                    }
                    _ => plain = false,
                }
            }
            _ => plain = false,
        }
    }
    let text = words.trim_start().to_string();
    match number_end {
        Some(end) if plain && !text.contains(['\n', '\t', '\r']) && !rpr_changes(&look) => Entry {
            text,
            editable: true,
            raw: raw.clone(),
            head: src[e.start..end].to_string(),
            look: look.unwrap_or_default(),
            tail: src[p.inner_end..e.end].to_string(),
        },
        _ => fixed(shown()),
    }
}

fn rpr_changes(look: &Option<String>) -> bool {
    look.as_ref().is_some_and(|l| l.contains("w:rPrChange"))
}

/// The words of a paragraph in a note as a reader sees them.
fn words_in(el: &El, src: &str) -> String {
    let mut out = String::new();
    for e in el.els() {
        match e.name.as_str() {
            "w:t" => out.push_str(&e.text(src)),
            "w:tab" => out.push('\t'),
            "w:br" | "w:cr" => out.push(' '),
            "w:del" | "w:moveFrom" | "w:instrText" | "w:delInstrText" | "w:rPr" | "w:pPr" | "mc:Fallback" => {}
            _ => out.push_str(&words_in(e, src)),
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    const PART: &str = "<w:footnotes xmlns:w=\"x\"><w:footnote w:type=\"separator\" w:id=\"-1\"><w:p><w:r><w:separator/></w:r></w:p></w:footnote><w:footnote w:id=\"1\"><w:p><w:pPr><w:pStyle w:val=\"FootnoteText\"/></w:pPr><w:r><w:rPr><w:rStyle w:val=\"FootnoteReference\"/></w:rPr><w:footnoteRef/></w:r><w:r><w:t xml:space=\"preserve\"> </w:t></w:r><w:r><w:rPr><w:lang w:val=\"en\"/></w:rPr><w:t>A note.</w:t></w:r></w:p></w:footnote><w:footnote w:id=\"2\"><w:p><w:r><w:footnoteRef/></w:r><w:r><w:t>One </w:t></w:r><w:r><w:rPr><w:b/></w:rPr><w:t>bold</w:t></w:r></w:p></w:footnote><w:footnote w:id=\"3\"><w:p><w:r><w:footnoteRef/></w:r><w:r><w:t>First.</w:t></w:r></w:p><w:p><w:r><w:t>Second.</w:t></w:r></w:p></w:footnote></w:footnotes>";

    #[test]
    fn a_plain_note_can_be_edited_and_others_are_kept() {
        let all = entries(PART);
        assert_eq!(all[&1].text, "A note.");
        assert!(all[&1].editable);
        assert_eq!(all[&1].look, "<w:rPr><w:lang w:val=\"en\"/></w:rPr>");
        assert_eq!(all[&1].tail, "</w:p></w:footnote>");
        assert!(!all[&-1].editable);
        assert_eq!(all[&2].text, "One bold");
        assert!(!all[&2].editable, "words in two looks");
        assert_eq!(all[&3].text, "First.\nSecond.");
        assert!(!all[&3].editable, "two paragraphs");
        let notes = Notes { entries: all, ..Notes::default() };
        assert_eq!(notes.next_id(), 4);
    }

    #[test]
    fn references_are_found_in_the_document() {
        let doc = "<w:p><w:r><w:footnoteReference w:id=\"3\"/></w:r><w:r><w:footnoteReference w:customMarkFollows=\"1\" w:id=\"12\"/><w:t>*</w:t></w:r></w:p>";
        assert_eq!(referred_ids(doc), HashSet::from([3, 12]));
    }
}
