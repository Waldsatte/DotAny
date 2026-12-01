//! Word comments: the entries in `comments.xml` and their marks in the body.
//!
//! A comment is three marks in `document.xml` (where its words start, where they end, and a reference run after them)
//! and an entry in `comments.xml`. A reply is a comment too, with marks of its own, tied to the comment it answers in
//! `commentsExtended.xml` through the id of each one's last paragraph (`w14:paraId`). `commentsIds.xml` and
//! `commentsExtensible.xml`, when a file has them, give each comment a lasting id and the time in UTC, and `people.xml`
//! lists who wrote them.
//!
//! When all three marks of a comment sit in paragraphs the editor can change, the editor owns its place: each paragraph
//! carries the words the comment is on (`Para::comments`), and the marks are written back from those. As long as those
//! words haven't moved, the marks keep their exact bytes and places. Any other comment (in a table, in something locked,
//! on no words at all) is shown and kept where it was, and can't be removed or answered.
//!
//! Nothing in the comment parts changes unless a comment is added or removed, and then only the entries concerned.

use super::write::{Parts, remap};
use super::xml::{self, El, escape_attr, escape_text};
use super::{Block, Docx, Span, package, para_text, visible_text};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};

const W14: &str = "http://schemas.microsoft.com/office/word/2010/wordml";
const W15: &str = "http://schemas.microsoft.com/office/word/2012/wordml";
const COMMENTS_TYPE: &str = "application/vnd.openxmlformats-officedocument.wordprocessingml.comments+xml";
const COMMENTS_REL: &str = "http://schemas.openxmlformats.org/officeDocument/2006/relationships/comments";
const EXTENDED_TYPE: &str = "application/vnd.openxmlformats-officedocument.wordprocessingml.commentsExtended+xml";
const EXTENDED_REL: &str = "http://schemas.microsoft.com/office/2011/relationships/commentsExtended";

/// A comment as the page shows it.
#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct Comment {
    pub id: u32,
    pub author: String,
    #[serde(skip_serializing_if = "String::is_empty")]
    pub initials: String,
    /// As the file wrote it: Word writes local time with a `Z` after it.
    #[serde(skip_serializing_if = "String::is_empty")]
    pub date: String,
    /// Its paragraphs, one per line.
    pub text: String,
    /// The comment this one answers.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub parent: Option<u32>,
    /// Marked as resolved in Word.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub done: bool,
    /// Its place is in something the editor can't change: shown and kept, but it can't be removed or answered.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub fixed: bool,
}

/// A comment the page still has when it saves. For one new to the file, what to write: the rest are only named.
#[derive(Deserialize, Clone, Debug, Default)]
pub struct CommentIn {
    pub id: u32,
    #[serde(default)]
    pub author: String,
    #[serde(default)]
    pub initials: String,
    /// As Word writes it: local time, `YYYY-MM-DDTHH:MM:SSZ`.
    #[serde(default)]
    pub date: String,
    /// The same moment in UTC, for `commentsExtensible.xml`.
    #[serde(default)]
    pub utc: String,
    #[serde(default)]
    pub text: String,
    #[serde(default)]
    pub parent: Option<u32>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub(crate) enum Kind {
    Start,
    End,
    Ref,
}

/// One of a comment's marks in a paragraph, at a place in its words (in characters).
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct Mark {
    pub at: usize,
    pub kind: Kind,
    pub id: u32,
}

/// Where the comment parts are, for a file that has them.
#[derive(Clone, Debug, Default)]
struct Places {
    comments: Option<String>,
    extended: Option<String>,
    ids: Option<String>,
    extensible: Option<String>,
    people: Option<String>,
}

#[derive(Clone, Debug)]
struct Entry {
    id: u32,
    /// Its bytes in the comments part.
    start: usize,
    end: usize,
    /// Where its last paragraph's tag starts, and that paragraph's `w14:paraId` if it has one.
    last_p: Option<usize>,
    last_id: Option<String>,
    /// Every paragraph's `w14:paraId`.
    para_ids: Vec<String>,
    shown: Comment,
}

#[derive(Clone, Debug, Default)]
pub(crate) struct Comments {
    places: Places,
    entries: Vec<Entry>,
    /// Comments whose place the editor owns.
    live: HashSet<u32>,
    /// Comments the page was given.
    shown: HashSet<u32>,
    /// Numbers a new comment can't take: every entry's, and every mark's in the body.
    taken: HashSet<u32>,
    /// The bytes of a live comment's marks.
    raw: HashMap<(Kind, u32), String>,
    /// A live comment's words when last read or written, as (block id, from, to).
    spans: HashMap<u32, Vec<(u32, usize, usize)>>,
    next: u32,
    /// The ids of the styles Word gives a comment's mark and its words, where the file has them (named by their style
    /// name: a Word in another language gives them other ids).
    reference_style: Option<String>,
    text_style: Option<String>,
}

// ---------- reading ----------

fn text_of(bytes: &[u8], name: &str) -> Option<String> {
    package::read_part(bytes, name).and_then(|b| String::from_utf8(b).ok())
}

/// A part's text without a byte-order mark, and how long the mark was.
fn without_bom(s: &str) -> (&str, usize) {
    match s.strip_prefix('\u{feff}') {
        Some(rest) => (rest, '\u{feff}'.len_utf8()),
        None => (s, 0),
    }
}

/// An attribute by its local name, whatever prefix the file gave it.
fn attr_local(el: &El, local: &str) -> Option<String> {
    let mut rest = el.attrs.as_str();
    loop {
        let eq = rest.find('=')?;
        let key = rest[..eq].trim();
        let after = rest[eq + 1..].trim_start();
        let quote = after.chars().next()?;
        let close = after[1..].find(quote)?;
        if key.rsplit(':').next() == Some(local) && !key.starts_with("xmlns") {
            return Some(xml::unescape(&after[1..1 + close]));
        }
        rest = &after[close + 2..];
    }
}

fn local(name: &str) -> &str {
    name.rsplit(':').next().unwrap_or(name)
}

fn places(bytes: &[u8]) -> Places {
    let mut out = Places::default();
    let Some(rels) = text_of(bytes, "word/_rels/document.xml.rels") else { return out };
    let Some(root) = xml::parse(without_bom(&rels).0) else { return out };
    for r in root.els().filter(|e| e.name == "Relationship") {
        if r.attr("TargetMode").is_some_and(|m| m == "External") {
            continue;
        }
        let (Some(kind), Some(target)) = (r.attr("Type"), r.attr("Target")) else { continue };
        let part = match target.strip_prefix('/') {
            Some(abs) => abs.to_string(),
            None => format!("word/{target}"),
        };
        let slot = match kind.rsplit('/').next().unwrap_or("") {
            "comments" => &mut out.comments,
            "commentsExtended" => &mut out.extended,
            "commentsIds" => &mut out.ids,
            "commentsExtensible" => &mut out.extensible,
            "people" => &mut out.people,
            _ => continue,
        };
        if slot.is_none() {
            *slot = Some(part);
        }
    }
    out
}

/// The id of the style with this name (Word's own English name, whatever the language of the Word that wrote it).
fn style_named(styles: &str, name: &str) -> Option<String> {
    let root = xml::parse(without_bom(styles).0)?;
    let found = root
        .els()
        .filter(|e| e.name == "w:style")
        .find(|e| e.child("w:name").and_then(|n| n.attr("w:val")).is_some_and(|v| v.eq_ignore_ascii_case(name)))
        .and_then(|e| e.attr("w:styleId"));
    found
}

fn mark_of(raw: &str) -> Option<(Kind, u32)> {
    let root = xml::parse(raw)?;
    let id = |e: &El| e.attr("w:id").and_then(|v| v.parse::<u32>().ok());
    match root.name.as_str() {
        "w:commentRangeStart" => Some((Kind::Start, id(&root)?)),
        "w:commentRangeEnd" => Some((Kind::End, id(&root)?)),
        "w:r" => {
            let mut kids = root.els().filter(|e| e.name != "w:rPr");
            let only = kids.next()?;
            if kids.next().is_some() || only.name != "w:commentReference" {
                return None;
            }
            Some((Kind::Ref, id(only)?))
        }
        _ => None,
    }
}

fn count_marks(el: &El, counts: &mut HashMap<u32, [u32; 3]>) {
    for e in el.els() {
        let slot = match e.name.as_str() {
            "w:commentRangeStart" => Some(0),
            "w:commentRangeEnd" => Some(1),
            "w:commentReference" => Some(2),
            _ => None,
        };
        if let (Some(i), Some(id)) = (slot, e.attr("w:id").and_then(|v| v.parse::<u32>().ok())) {
            counts.entry(id).or_insert([0; 3])[i] += 1;
        }
        count_marks(e, counts);
    }
}

/// The entries of the comments part, with who answers whom and what is resolved from the extended part.
fn entries(bytes: &[u8], places: &Places) -> Vec<Entry> {
    let mut out = Vec::new();
    let Some(name) = &places.comments else { return out };
    let Some(whole) = text_of(bytes, name) else { return out };
    let (src, bom) = without_bom(&whole);
    let Some(root) = xml::parse(src) else { return out };
    for c in root.els().filter(|e| e.name == "w:comment") {
        let Some(id) = c.attr("w:id").and_then(|v| v.parse::<u32>().ok()) else { continue };
        let paras: Vec<&El> = c.els().filter(|e| e.name == "w:p").collect();
        let para_ids: Vec<String> = paras.iter().filter_map(|p| attr_local(p, "paraId")).collect();
        let text = paras.iter().map(|p| visible_text(p, src)).collect::<Vec<_>>().join("\n");
        let last = paras.last();
        out.push(Entry {
            id,
            start: c.start + bom,
            end: c.end + bom,
            last_p: last.map(|p| p.start + bom),
            last_id: last.and_then(|p| attr_local(p, "paraId")),
            para_ids,
            shown: Comment {
                id,
                author: c.attr("w:author").unwrap_or_default(),
                initials: c.attr("w:initials").unwrap_or_default(),
                date: c.attr("w:date").unwrap_or_default(),
                text,
                parent: None,
                done: false,
                fixed: false,
            },
        });
    }
    // replies and resolved comments, by the id of each comment's last paragraph
    let ex = places.extended.as_ref().and_then(|n| text_of(bytes, n)).unwrap_or_default();
    if let Some(root) = xml::parse(without_bom(&ex).0) {
        let by_para: HashMap<String, u32> =
            out.iter().filter_map(|e| e.last_id.clone().map(|p| (p.to_uppercase(), e.id))).collect();
        let mut parent = HashMap::new();
        let mut done = HashSet::new();
        for e in root.els().filter(|e| local(&e.name) == "commentEx") {
            let Some(me) = attr_local(e, "paraId").and_then(|p| by_para.get(&p.to_uppercase()).copied()) else {
                continue;
            };
            if let Some(p) = attr_local(e, "paraIdParent").and_then(|p| by_para.get(&p.to_uppercase()).copied()) {
                parent.insert(me, p);
            }
            if attr_local(e, "done").is_some_and(|d| d == "1" || d == "true") {
                done.insert(me);
            }
        }
        for e in &mut out {
            e.shown.parent = parent.get(&e.id).copied().filter(|p| *p != e.id);
            e.shown.done = done.contains(&e.id);
        }
    }
    out
}

/// The words between two places, as each paragraph's part: (block id, from, to); empty parts left out.
fn spans_between(blocks: &[Block], from: (usize, usize), to: (usize, usize)) -> Vec<(u32, usize, usize)> {
    let mut out = Vec::new();
    for (bi, block) in blocks.iter().enumerate().take(to.0 + 1).skip(from.0) {
        let Block::Para(p) = block else { continue };
        let Some(id) = p.id else { continue };
        let len = para_text(p).chars().count();
        let a = if bi == from.0 { from.1.min(len) } else { 0 };
        let b = if bi == to.0 { to.1.min(len) } else { len };
        if a < b {
            out.push((id, a, b));
        }
    }
    out
}

/// Reads the comments of a file just opened: takes the marks of the ones the editor will own out of their paragraphs'
/// anchors, gives those paragraphs the words they cover, and returns the comments to show.
pub(crate) fn read(docx: &mut Docx, blocks: &mut [Block], root: &El, _src: &str) -> Vec<Comment> {
    let styles = text_of(&docx.bytes, "word/styles.xml").unwrap_or_default();
    let places = places(&docx.bytes);
    let entries = entries(&docx.bytes, &places);
    let mut counts = HashMap::new();
    count_marks(root, &mut counts);

    // each comment mark in a paragraph the editor can change: (block index, anchor index, mark)
    let mut found: HashMap<u32, Vec<(usize, usize, Mark)>> = HashMap::new();
    for (bi, id) in docx.order.iter().enumerate() {
        let Some(s) = docx.stored.get(id) else { continue };
        if s.is_locked || !matches!(s.model, Some(Block::Para(_))) {
            continue;
        }
        for (ai, (at, raw)) in s.anchors.iter().enumerate() {
            if let Some((kind, cid)) = mark_of(raw) {
                found.entry(cid).or_default().push((bi, ai, Mark { at: *at, kind, id: cid }));
            }
        }
    }
    let known: HashSet<u32> = entries.iter().map(|e| e.id).collect();
    let mut live = HashSet::new();
    let mut spans = HashMap::new();
    for (cid, list) in &found {
        if !known.contains(cid) || counts.get(cid) != Some(&[1, 1, 1]) || list.len() != 3 {
            continue;
        }
        let place = |k: Kind| list.iter().find(|m| m.2.kind == k).map(|m| (m.0, m.2.at, m.1));
        let (Some(start), Some(end), Some(_)) = (place(Kind::Start), place(Kind::End), place(Kind::Ref)) else {
            continue;
        };
        if start > end {
            continue;
        }
        let words = spans_between(blocks, (start.0, start.1), (end.0, end.1));
        if words.is_empty() {
            continue;
        }
        live.insert(*cid);
        spans.insert(*cid, words);
    }

    // the marks of live comments leave the anchors: from now on they are written from the words they cover
    let mut raw = HashMap::new();
    for id in &docx.order {
        let Some(s) = docx.stored.get_mut(id) else { continue };
        if s.anchors.is_empty() || s.is_locked {
            continue;
        }
        let mut keep = Vec::new();
        for (at, r) in std::mem::take(&mut s.anchors) {
            match mark_of(&r) {
                Some((kind, cid)) if live.contains(&cid) => {
                    s.marks.push(Mark { at, kind, id: cid });
                    raw.insert((kind, cid), r);
                }
                _ => keep.push((at, r)),
            }
        }
        s.anchors = keep;
    }
    let mut by_block: HashMap<u32, Vec<Span>> = HashMap::new();
    for (cid, list) in &spans {
        for (b, from, to) in list {
            by_block.entry(*b).or_default().push(Span { id: *cid, from: *from, to: *to });
        }
    }
    for block in blocks.iter_mut() {
        let Block::Para(p) = block else { continue };
        let Some(list) = p.id.and_then(|id| by_block.remove(&id)) else { continue };
        p.comments = sorted(list);
        if let Some(s) = p.id.and_then(|id| docx.stored.get_mut(&id)) {
            s.model = Some(block.clone());
        }
    }

    let taken: HashSet<u32> = known.iter().copied().chain(counts.keys().copied()).collect();
    docx.comments = Comments {
        next: taken.iter().max().map_or(0, |m| m + 1),
        taken,
        places,
        live: live.clone(),
        shown: entries.iter().filter(|e| counts.contains_key(&e.id)).map(|e| e.id).collect(),
        raw,
        spans,
        reference_style: style_named(&styles, "annotation reference"),
        text_style: style_named(&styles, "annotation text"),
        entries: Vec::new(),
    };
    // a comment with no mark in the body isn't shown in Word either; it stays in the file
    let shown = entries
        .iter()
        .filter(|e| counts.contains_key(&e.id))
        .map(|e| Comment { fixed: !live.contains(&e.id), ..e.shown.clone() })
        .collect();
    docx.comments.entries = entries;
    shown
}

/// The order a paragraph's spans are kept in, here and on the page: by where they start, then end, then number.
pub(crate) fn sorted(mut list: Vec<Span>) -> Vec<Span> {
    list.sort_by_key(|s| (s.from, s.to, s.id));
    list
}

impl Comments {
    pub(crate) fn next_id(&self) -> u32 {
        self.next
    }

    /// After a save: the parts as they now are.
    pub(crate) fn reread(&mut self, bytes: &[u8]) {
        self.places = places(bytes);
        self.entries = entries(bytes, &self.places);
    }
}

// ---------- saving ----------

/// A mark to write in a block, with the bytes to write it as.
#[derive(Clone, Debug)]
pub(crate) struct Placed {
    pub mark: Mark,
    pub raw: String,
    /// Marks at the same place go in this order.
    order: (u8, usize),
}

pub(crate) struct Plan {
    /// The comment marks each block is to hold, by its place in the list of blocks.
    pub by_block: Vec<Vec<Placed>>,
    removed: Vec<u32>,
    added: Vec<CommentIn>,
    pub next: Comments,
}

impl Plan {
    pub fn marks_of(&self, bi: usize) -> Vec<Mark> {
        self.by_block.get(bi).map(|l| l.iter().map(|p| p.mark.clone()).collect()).unwrap_or_default()
    }
}

fn kind_rank(k: Kind) -> u8 {
    match k {
        Kind::End => 1,
        Kind::Ref => 2,
        Kind::Start => 3,
    }
}

impl Comments {
    fn new_mark(&self, kind: Kind, id: u32) -> String {
        match kind {
            Kind::Start => format!("<w:commentRangeStart w:id=\"{id}\"/>"),
            Kind::End => format!("<w:commentRangeEnd w:id=\"{id}\"/>"),
            Kind::Ref => {
                format!("<w:r>{}<w:commentReference w:id=\"{id}\"/></w:r>", self.reference_props())
            }
        }
    }

    fn reference_props(&self) -> String {
        match &self.reference_style {
            Some(id) => format!("<w:rPr><w:rStyle w:val=\"{}\"/></w:rPr>", escape_attr(id)),
            None => String::new(),
        }
    }

    fn parent_of(&self, id: u32) -> Option<u32> {
        self.entries.iter().find(|e| e.id == id).and_then(|e| e.shown.parent)
    }

    /// Which comments stay, which go, which are new, and where every mark of the ones the editor owns is written.
    /// `ids` is each block's id as the save uses it: the first block to carry an id the file knows, and none for the rest.
    pub(crate) fn plan(
        &self,
        docx: &Docx,
        blocks: &[Block],
        ids: &[Option<u32>],
        incoming: Option<&[CommentIn]>,
    ) -> Result<Plan, String> {
        // the words each comment is on now, as (block index, from, to)
        let mut words: HashMap<u32, Vec<(usize, usize, usize)>> = HashMap::new();
        for (bi, block) in blocks.iter().enumerate() {
            let Block::Para(p) = block else { continue };
            let len = para_text(p).chars().count();
            for s in &p.comments {
                let to = s.to.min(len);
                if s.from < to {
                    words.entry(s.id).or_default().push((bi, s.from, to));
                }
            }
        }
        for list in words.values_mut() {
            list.sort();
        }
        let existing: HashSet<u32> = self.entries.iter().map(|e| e.id).collect();
        let listed: Option<HashSet<u32>> = incoming.map(|l| l.iter().map(|c| c.id).collect());

        // a comment the editor owns stays while the page still has it and it is still on some words
        let mut kept: HashSet<u32> = self
            .live
            .iter()
            .copied()
            .filter(|id| listed.as_ref().is_none_or(|l| l.contains(id)) && words.contains_key(id))
            .collect();
        // a reply goes with the comment it answers
        loop {
            let gone: Vec<u32> = kept
                .iter()
                .copied()
                .filter(|id| self.parent_of(*id).is_some_and(|p| self.live.contains(&p) && !kept.contains(&p)))
                .collect();
            if gone.is_empty() {
                break;
            }
            for id in gone {
                kept.remove(&id);
            }
        }
        let mut removed: Vec<u32> = self.live.iter().copied().filter(|id| !kept.contains(id)).collect();
        removed.sort();

        let mut added: Vec<CommentIn> = Vec::new();
        for c in incoming.unwrap_or(&[]) {
            if self.shown.contains(&c.id) {
                continue;
            }
            if existing.contains(&c.id) || self.taken.contains(&c.id) || added.iter().any(|a| a.id == c.id) {
                return Err(format!("comment {} is already in the file", c.id));
            }
            if !words.contains_key(&c.id) {
                continue;
            }
            // an answer to a comment that is gone or can't be answered isn't written
            if let Some(p) = c.parent {
                if !kept.contains(&p) && !added.iter().any(|a| a.id == p) {
                    continue;
                }
            }
            added.push(c.clone());
        }

        // where each block id now is
        let index_of: HashMap<u32, usize> = ids.iter().enumerate().filter_map(|(bi, id)| id.map(|i| (i, bi))).collect();
        // where each live comment's marks were: (block id, place among that block's marks, mark)
        let mut was: HashMap<u32, Vec<(u32, usize, Mark)>> = HashMap::new();
        for (bid, s) in &docx.stored {
            for (seq, m) in s.marks.iter().enumerate() {
                was.entry(m.id).or_default().push((*bid, seq, m.clone()));
            }
        }

        let mut by_block: Vec<Vec<Placed>> = vec![Vec::new(); blocks.len()];
        let mut serial = 0usize;
        let mut owned: Vec<u32> = kept.iter().copied().chain(added.iter().map(|a| a.id)).collect();
        owned.sort();
        for id in &owned {
            let now = &words[id];
            let as_ids: Option<Vec<(u32, usize, usize)>> =
                now.iter().map(|(bi, a, b)| ids[*bi].map(|i| (i, *a, *b))).collect();
            let before = was.get(id);
            let unmoved = kept.contains(id)
                && as_ids.as_ref() == self.spans.get(id)
                && before.is_some_and(|list| {
                    list.iter().all(|(b, _, _)| index_of.get(b).is_some_and(|bi| matches!(blocks[*bi], Block::Para(_))))
                });
            if unmoved {
                // the marks stay where they were, in their order
                for (b, seq, m) in before.unwrap() {
                    let bi = index_of[b];
                    let at = match (&docx.stored[b].model, &blocks[bi]) {
                        (Some(Block::Para(old)), Block::Para(new)) if old != new => {
                            remap(&para_text(old), &para_text(new), &[(m.at, String::new())])[0].0
                        }
                        _ => m.at,
                    };
                    let raw = self.raw.get(&(m.kind, *id)).cloned().unwrap_or_else(|| self.new_mark(m.kind, *id));
                    by_block[bi].push(Placed { mark: Mark { at, ..m.clone() }, raw, order: (0, *seq) });
                }
                continue;
            }
            // otherwise from the words: where the first part starts and the last one ends, with the reference after
            let (first, last) = (now[0], now[now.len() - 1]);
            for (kind, (bi, at)) in
                [(Kind::Start, (first.0, first.1)), (Kind::End, (last.0, last.2)), (Kind::Ref, (last.0, last.2))]
            {
                let raw = self.raw.get(&(kind, *id)).cloned().unwrap_or_else(|| self.new_mark(kind, *id));
                serial += 1;
                by_block[bi].push(Placed { mark: Mark { at, kind, id: *id }, raw, order: (kind_rank(kind), serial) });
            }
        }
        for list in &mut by_block {
            list.sort_by_key(|p| (p.mark.at, p.order));
        }

        // what is known after this save
        let mut next = self.clone();
        for id in &removed {
            next.live.remove(id);
            next.shown.remove(id);
            next.taken.remove(id);
            next.spans.remove(id);
            for k in [Kind::Start, Kind::End, Kind::Ref] {
                next.raw.remove(&(k, *id));
            }
        }
        for c in &added {
            next.live.insert(c.id);
            next.shown.insert(c.id);
            next.taken.insert(c.id);
            next.next = next.next.max(c.id + 1);
        }
        for id in &owned {
            for list in &by_block {
                for p in list.iter().filter(|p| p.mark.id == *id) {
                    next.raw.insert((p.mark.kind, *id), p.raw.clone());
                }
            }
            let as_ids: Option<Vec<(u32, usize, usize)>> =
                words[id].iter().map(|(bi, a, b)| ids[*bi].map(|i| (i, *a, *b))).collect();
            match as_ids {
                Some(list) => next.spans.insert(*id, list),
                None => next.spans.remove(id),
            };
        }
        Ok(Plan { by_block, removed, added, next })
    }

    /// The comment parts with the removed entries cut out and the new ones added. Untouched when neither happened.
    pub(crate) fn write(&self, plan: &Plan, parts: &mut Parts, document: &str) -> Result<(), String> {
        if plan.removed.is_empty() && plan.added.is_empty() {
            return Ok(());
        }
        let gone: HashSet<u32> = plan.removed.iter().copied().collect();
        let gone_paras: HashSet<String> = self
            .entries
            .iter()
            .filter(|e| gone.contains(&e.id))
            .flat_map(|e| e.para_ids.iter().map(|p| p.to_uppercase()))
            .collect();

        // ---- comments.xml
        let name = self.places.comments.clone().unwrap_or_else(|| "word/comments.xml".to_string());
        let existed = self.places.comments.is_some();
        let text = match parts.current(&name) {
            Some(t) if existed => t,
            _ => format!(
                "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>\r\n<w:comments xmlns:w=\"{}\" xmlns:w14=\"{W14}\"></w:comments>",
                super::WML
            ),
        };
        let root_attrs = xml::parse(without_bom(&text).0).map(|r| r.attrs).unwrap_or_default();
        let w14_declared = root_attrs.contains("xmlns:w14=");
        let mut taken_para_ids = para_ids_in(document);
        taken_para_ids.extend(para_ids_in(&text));

        // edits as (at, how much to cut, what to put there), made from the end so the places stay right
        let mut edits: Vec<(usize, usize, String)> = Vec::new();
        for e in self.entries.iter().filter(|e| gone.contains(&e.id)) {
            edits.push((e.start, e.end - e.start, String::new()));
        }
        // the last paragraph id of each comment a new one answers, given to it if it has none
        let mut last_ids: HashMap<u32, String> =
            self.entries.iter().filter_map(|e| e.last_id.clone().map(|p| (e.id, p))).collect();
        let ns = if w14_declared { String::new() } else { format!(" xmlns:w14=\"{W14}\"") };
        for c in &plan.added {
            let Some(p) = c.parent else { continue };
            if last_ids.contains_key(&p) {
                continue;
            }
            if let Some(e) = self.entries.iter().find(|e| e.id == p) {
                if let Some(at) = e.last_p {
                    let id = fresh(p as u64 + 7, &mut taken_para_ids);
                    edits.push((at + "<w:p".len(), 0, format!("{ns} w14:paraId=\"{id}\" w14:textId=\"77777777\"")));
                    last_ids.insert(p, id);
                }
            }
        }
        let mut new_xml = String::new();
        // (paragraph id, durable id seed, comment) for the other parts
        let mut new_ids: Vec<(String, &CommentIn)> = Vec::new();
        for c in &plan.added {
            let lines: Vec<&str> = c.text.split('\n').collect();
            let mut paras = String::new();
            let mut last = String::new();
            for (i, line) in lines.iter().enumerate() {
                let seed = (c.id as u64) << 16 | i as u64;
                last = fresh(seed ^ c.date.len() as u64, &mut taken_para_ids);
                paras.push_str(&format!("<w:p{ns} w14:paraId=\"{last}\" w14:textId=\"77777777\">"));
                if let Some(style) = &self.text_style {
                    paras.push_str(&format!("<w:pPr><w:pStyle w:val=\"{}\"/></w:pPr>", escape_attr(style)));
                }
                if i == 0 {
                    paras.push_str(&format!("<w:r>{}<w:annotationRef/></w:r>", self.reference_props()));
                }
                paras.push_str(&run_of(line));
                paras.push_str("</w:p>");
            }
            let mut attrs = format!(" w:id=\"{}\" w:author=\"{}\"", c.id, escape_attr(&c.author));
            if !c.date.is_empty() {
                attrs.push_str(&format!(" w:date=\"{}\"", escape_attr(&c.date)));
            }
            if !c.initials.is_empty() {
                attrs.push_str(&format!(" w:initials=\"{}\"", escape_attr(&c.initials)));
            }
            new_xml.push_str(&format!("<w:comment{attrs}>{paras}</w:comment>"));
            last_ids.insert(c.id, last.clone());
            new_ids.push((last, c));
        }
        if !new_xml.is_empty() {
            edits.push(add_at_end(&text, &new_xml).ok_or("bad comments part")?);
        }
        parts.set(&name, apply(&text, edits).into_bytes());
        if !existed {
            parts.content_type_override(&name, COMMENTS_TYPE)?;
            parts.add_relationship(COMMENTS_REL, name.trim_start_matches("word/"))?;
        }

        // ---- commentsExtended.xml: who answers whom
        let replies = plan.added.iter().any(|c| c.parent.is_some());
        let extended = match &self.places.extended {
            Some(n) => parts.current(n).map(|t| (n.clone(), t, true)),
            None if replies => Some((
                "word/commentsExtended.xml".to_string(),
                format!(
                    "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>\r\n<w15:commentsEx xmlns:w15=\"{W15}\"></w15:commentsEx>"
                ),
                false,
            )),
            None => None,
        };
        if let Some((name, text, existed)) = extended {
            let prefix = root_prefix(&text).unwrap_or_else(|| "w15".into());
            let mut add = String::new();
            for (para, c) in &new_ids {
                let parent = c.parent.and_then(|p| last_ids.get(&p));
                let parent = parent.map(|p| format!(" {prefix}:paraIdParent=\"{p}\"")).unwrap_or_default();
                add.push_str(&format!("<{prefix}:commentEx {prefix}:paraId=\"{para}\"{parent} {prefix}:done=\"0\"/>"));
            }
            let next = cut_and_add(
                &text,
                |e| attr_local(e, "paraId").is_some_and(|p| gone_paras.contains(&p.to_uppercase())),
                &add,
            )?;
            if next != text {
                parts.set(&name, next.into_bytes());
            }
            if !existed {
                parts.content_type_override(&name, EXTENDED_TYPE)?;
                parts.add_relationship(EXTENDED_REL, name.trim_start_matches("word/"))?;
            }
        }

        // ---- commentsIds.xml and commentsExtensible.xml: lasting ids, and the time in UTC, where the file keeps them
        let ids_text = self.places.ids.as_ref().and_then(|n| parts.current(n));
        let ex_text = self.places.extensible.as_ref().and_then(|n| parts.current(n));
        let mut gone_durable: HashSet<String> = HashSet::new();
        let mut taken_durable: HashSet<String> = HashSet::new();
        for t in [&ids_text, &ex_text].into_iter().flatten() {
            if let Some(root) = xml::parse(without_bom(t).0) {
                for e in root.els() {
                    if let Some(d) = attr_local(e, "durableId") {
                        taken_durable.insert(d.to_uppercase());
                        if attr_local(e, "paraId").is_some_and(|p| gone_paras.contains(&p.to_uppercase())) {
                            gone_durable.insert(d.to_uppercase());
                        }
                    }
                }
            }
        }
        let mut durable: Vec<String> = Vec::new();
        if ids_text.is_some() || ex_text.is_some() {
            for (i, (_, c)) in new_ids.iter().enumerate() {
                durable.push(fresh((c.id as u64) << 8 ^ 0x5A ^ i as u64, &mut taken_durable));
            }
        }
        if let (Some(name), Some(text)) = (&self.places.ids, &ids_text) {
            let prefix = root_prefix(text).unwrap_or_else(|| "w16cid".into());
            let add: String = new_ids
                .iter()
                .zip(&durable)
                .map(|((para, _), d)| {
                    format!("<{prefix}:commentId {prefix}:paraId=\"{para}\" {prefix}:durableId=\"{d}\"/>")
                })
                .collect();
            let next = cut_and_add(
                text,
                |e| attr_local(e, "paraId").is_some_and(|p| gone_paras.contains(&p.to_uppercase())),
                &add,
            )?;
            if &next != text {
                parts.set(name, next.into_bytes());
            }
        }
        if let (Some(name), Some(text)) = (&self.places.extensible, &ex_text) {
            let prefix = root_prefix(text).unwrap_or_else(|| "w16cex".into());
            let add: String = new_ids
                .iter()
                .zip(&durable)
                .map(|((_, c), d)| {
                    let utc = if c.utc.is_empty() {
                        String::new()
                    } else {
                        format!(" {prefix}:dateUtc=\"{}\"", escape_attr(&c.utc))
                    };
                    format!("<{prefix}:commentExtensible {prefix}:durableId=\"{d}\"{utc}/>")
                })
                .collect();
            let next = cut_and_add(
                text,
                |e| attr_local(e, "durableId").is_some_and(|d| gone_durable.contains(&d.to_uppercase())),
                &add,
            )?;
            if &next != text {
                parts.set(name, next.into_bytes());
            }
        }

        // ---- people.xml: a new name joins the list, where the file keeps one
        if let Some(name) = &self.places.people {
            if let Some(text) = parts.current(name) {
                let prefix = root_prefix(&text).unwrap_or_else(|| "w15".into());
                let mut add = String::new();
                let mut seen: HashSet<String> = HashSet::new();
                if let Some(root) = xml::parse(without_bom(&text).0) {
                    seen.extend(root.els().filter_map(|e| attr_local(e, "author")));
                }
                for c in &plan.added {
                    if c.author.is_empty() || !seen.insert(c.author.clone()) {
                        continue;
                    }
                    let a = escape_attr(&c.author);
                    add.push_str(&format!("<{prefix}:person {prefix}:author=\"{a}\"><{prefix}:presenceInfo {prefix}:providerId=\"None\" {prefix}:userId=\"{a}\"/></{prefix}:person>"));
                }
                if !add.is_empty() {
                    let next = cut_and_add(&text, |_| false, &add)?;
                    parts.set(name, next.into_bytes());
                }
            }
        }
        Ok(())
    }
}

fn run_of(line: &str) -> String {
    if line.is_empty() {
        return String::new();
    }
    let mut out = String::from("<w:r>");
    for (i, piece) in line.split('\t').enumerate() {
        if i > 0 {
            out.push_str("<w:tab/>");
        }
        if !piece.is_empty() {
            out.push_str(&format!("<w:t xml:space=\"preserve\">{}</w:t>", escape_text(piece)));
        }
    }
    out.push_str("</w:r>");
    out
}

/// Every `paraId` value in a part, upper-cased, whatever its prefix.
fn para_ids_in(text: &str) -> HashSet<String> {
    text.match_indices("paraId=\"")
        .filter_map(|(at, m)| text.get(at + m.len()..at + m.len() + 8))
        .map(|s| s.to_uppercase())
        .collect()
}

fn root_prefix(text: &str) -> Option<String> {
    let root = xml::parse(without_bom(text).0)?;
    root.name.split_once(':').map(|(p, _)| p.to_string())
}

/// A new id for a paragraph or a comment: eight hex digits, below 0x80000000 as Word requires, not yet in `taken`.
fn fresh(seed: u64, taken: &mut HashSet<String>) -> String {
    let mut n = (seed.wrapping_mul(0x9E37_79B9_7F4A_7C15) >> 33) as u32 & 0x7FFF_FFFF;
    loop {
        let id = format!("{n:08X}");
        if n != 0 && taken.insert(id.clone()) {
            return id;
        }
        n = (n + 1) & 0x7FFF_FFFF;
    }
}

/// The edit that puts `add` at the end of the root's children; a root written as `<x/>` is opened up to hold it.
fn add_at_end(text: &str, add: &str) -> Option<(usize, usize, String)> {
    let (src, bom) = without_bom(text);
    let root = xml::parse(src)?;
    let tag = &src[root.start..root.end];
    if root.inner_start == root.inner_end && tag.ends_with("/>") {
        let open = tag.trim_end_matches("/>").trim_end();
        return Some((root.start + bom, tag.len(), format!("{open}>{add}</{}>", root.name)));
    }
    Some((root.inner_end + bom, 0, add.to_string()))
}

fn apply(text: &str, mut edits: Vec<(usize, usize, String)>) -> String {
    edits.sort_by(|a, b| b.0.cmp(&a.0).then(b.1.cmp(&a.1)));
    let mut out = text.to_string();
    for (at, cut, put) in edits {
        out.replace_range(at..at + cut, &put);
    }
    out
}

/// The part with the root's children that match `gone` cut out, and `add` put at the end.
fn cut_and_add(text: &str, gone: impl Fn(&El) -> bool, add: &str) -> Result<String, String> {
    let (src, bom) = without_bom(text);
    let root = xml::parse(src).ok_or("bad comment part")?;
    let mut edits: Vec<(usize, usize, String)> =
        root.els().filter(|e| gone(e)).map(|e| (e.start + bom, e.end - e.start, String::new())).collect();
    if !add.is_empty() {
        edits.push(add_at_end(text, add).ok_or("bad comment part")?);
    }
    Ok(apply(text, edits))
}
