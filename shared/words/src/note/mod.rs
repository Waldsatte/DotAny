//! A Markdown note as a Word document: headings, lists, tasks, tables, quotes and callouts, code, maths, footnotes,
//! highlights and pictures, set as the article view sets them. Any file comes out: what is not known stays as it is
//! written, there and only there, and the rest of the note is still set.
//!
//! The article view (`text/src/markdown.js`) takes only what it can write back byte for byte, because there the file
//! itself is edited. Nothing here goes back to the note, so nothing is refused.
//!
//! Text's Save As and the converter both come here.

mod inline;
mod read;
mod tex;
mod vault;

use crate::docx::{self, Block, Cell, Font, ListRef, MATH_CHAR, Note, Para, Row, Run};
use inline::{Out, Picture};
use read::{Callout, Item, Node, Refs};
use std::path::{Path, PathBuf};
use vault::Vault;

/// The words of quotes and of a list's marks: the article view's softer ink.
const SOFT: &str = "75716B";
/// The article view's hairline, and its ink under a table's head.
const LINE: &str = "E2E0DA";
const INK: &str = "151413";
/// The room in a table's cell
const CELL: &str = r#"<w:spacing w:before="110" w:after="110" w:line="360" w:lineRule="atLeast"/>"#;
/// One step of indent, in twentieths of a point: a list's, a quote's
const STEP: u32 = 360;
/// The width of the page between its margins, in the same unit
const PAGE: u32 = 9026;
/// How large a picture may be and still leave the page room, in pixels
const LARGEST: (u32, u32) = (595, 640);
/// Notes inside notes this deep are shown; past that an embed is its name.
const DEEPEST: usize = 3;

/// The note as a new Word document. `dir`: the folder it is in, where its pictures and the notes it embeds are looked
/// for. `title`: what a callout with no title of its own is called, by GitHub's five kinds (note, tip, important,
/// warning, caution).
pub fn to_word(text: &str, dir: Option<&Path>, title: &dyn Fn(&str) -> String) -> Result<Vec<u8>, String> {
    let (blank, _) = docx::blank_note()?;
    Ok(blank.prepare(&to_blocks(text, dir, title), None)?.next.bytes)
}

pub fn to_blocks(text: &str, dir: Option<&Path>, title: &dyn Fn(&str) -> String) -> Vec<Block> {
    let mut refs = Refs::default();
    let nodes = read::read(text, &mut refs);
    let mut m = Maker {
        out: Vec::new(),
        refs: &refs,
        vault: &Vault::new(dir),
        title,
        next: Counters { list: 1, note: 1 },
        inside: Vec::new(),
        after_table: false,
    };
    m.nodes(&nodes, At::default());
    m.gap();
    m.out
}

/// Where a block stands: how far in, and whether its words are a quote's.
#[derive(Clone, Copy, Default)]
struct At {
    left: u32,
    soft: bool,
    /// How many lists it is in
    lists: u32,
}
/// What a paragraph's words come to: runs, and the pictures among them.
enum Part {
    Run(Run),
    Picture(Picture),
}
struct Counters {
    list: u32,
    note: i64,
}
struct Maker<'a> {
    out: Vec<Block>,
    refs: &'a Refs,
    vault: &'a Vault,
    title: &'a dyn Fn(&str) -> String,
    next: Counters,
    /// The notes being embedded, so none is put inside itself
    inside: Vec<PathBuf>,
    /// The last block is a table, which has no space of its own below it
    after_table: bool,
}

fn spacing(before: Option<u32>, after: Option<u32>) -> String {
    let one = |n: &str, v: Option<u32>| v.map_or(String::new(), |v| format!(" w:{n}=\"{v}\""));
    if before.is_none() && after.is_none() {
        return String::new();
    }
    format!("<w:spacing{}{}/>", one("before", before), one("after", after))
}
fn indented(left: u32, hanging: u32) -> String {
    match (left, hanging) {
        (0, _) => String::new(),
        (l, 0) => format!("<w:ind w:left=\"{l}\"/>"),
        (l, h) => format!("<w:ind w:left=\"{l}\" w:hanging=\"{h}\"/>"),
    }
}
fn words(t: impl Into<String>) -> Run {
    Run { t: t.into(), ..Default::default() }
}
/// How wide words are, in half-width characters.
fn wide(t: &str) -> u32 {
    t.chars().map(|c| if c as u32 >= 0x2E80 { 2 } else { 1 }).sum()
}

impl Maker<'_> {
    fn nodes(&mut self, nodes: &[Node], at: At) {
        for n in nodes {
            self.node(n, at);
        }
    }

    fn node(&mut self, n: &Node, at: At) {
        match n {
            Node::Para(t) => self.para(t, at, Para { ppr: indented(at.left, 0), ..Default::default() }),
            Node::Heading(level, t) => {
                let p = Para { style: Some(format!("h{level}")), ppr: indented(at.left, 0), ..Default::default() };
                self.para(t, At { soft: false, ..at }, p);
            }
            Node::Rule => {
                let line = format!(
                    r#"<w:pBdr><w:bottom w:val="single" w:sz="6" w:space="1" w:color="{LINE}"/></w:pBdr>{}"#,
                    indented(at.left, 0)
                );
                self.push(Para { ppr: line, ..Default::default() });
            }
            Node::Code(t) => self.code(t, at),
            Node::Math(t) => match inline::equation(t.trim(), true) {
                Some(run) => self.push(Para { runs: vec![run], ppr: indented(at.left, 0), ..Default::default() }),
                None => self.code(&format!("$$\n{}\n$$", t.trim()), at),
            },
            Node::Html(t) => self.html(t, at),
            Node::Quote { callout, kids } => {
                let at = At { left: at.left + STEP, soft: true, ..at };
                if let Some(c) = callout {
                    self.callout(c, at);
                }
                self.nodes(kids, at);
            }
            Node::List { ordered, start, items } => self.list(*ordered, *start, items, at),
            Node::Table { head, align, rows } => self.table(head, align, rows, at),
        }
    }

    fn push(&mut self, mut p: Para) {
        // a heading has space enough above it
        if std::mem::take(&mut self.after_table) && p.style.is_none() {
            p.ppr = match p.ppr.find("<w:spacing") {
                Some(k) if !p.ppr[k..].starts_with("<w:spacing w:before") => {
                    p.ppr.replacen("<w:spacing", "<w:spacing w:before=\"300\"", 1)
                }
                Some(_) => p.ppr.replacen("w:before=\"0\"", "w:before=\"300\"", 1),
                None => p.ppr + &spacing(Some(300), None),
            };
        }
        self.out.push(Block::Para(p));
    }
    /// Between a table and what brings no space of its own, a line of nothing but room; two tables in a row would
    /// otherwise become one.
    fn gap(&mut self) {
        if std::mem::take(&mut self.after_table) {
            let room = r#"<w:spacing w:before="0" w:after="0" w:line="300" w:lineRule="exact"/>"#;
            self.out.push(Block::Para(Para { ppr: room.into(), ..Default::default() }));
        }
    }

    /// Some words as runs, footnotes numbered, and the pictures among them.
    fn parts(&mut self, text: &str, soft: bool, html: bool) -> Vec<Part> {
        let mut parts = Vec::new();
        for o in inline::read(text, self.refs, html) {
            let note = match o {
                Out::Run(mut r) => {
                    if soft && r.color.is_none() && r.shd.is_none() && r.math.is_none() {
                        r.color = Some(SOFT.into());
                    }
                    parts.push(Part::Run(r));
                    continue;
                }
                Out::Picture(p) => {
                    parts.push(Part::Picture(p));
                    continue;
                }
                Out::Cited(id) => self.refs.notes.get(&id).map(|n| self.one_line(n)).unwrap_or_default(),
                Out::Noted(t) => inline::plain(&inline::read(&t, self.refs, false)),
            };
            let note = Note { id: self.next.note, text: note, fixed: false };
            self.next.note += 1;
            parts.push(Part::Run(Run { t: MATH_CHAR.into(), note: Some(note), ..Default::default() }));
        }
        parts
    }

    /// Everything some blocks say, on one line: Word's footnotes here hold words alone.
    fn one_line(&self, nodes: &[Node]) -> String {
        let line = |t: &str| inline::plain(&inline::read(t, self.refs, false));
        nodes
            .iter()
            .map(|n| match n {
                Node::Para(t) | Node::Heading(_, t) => line(t),
                Node::Code(t) | Node::Math(t) | Node::Html(t) => t.split_whitespace().collect::<Vec<_>>().join(" "),
                Node::Quote { kids, .. } => self.one_line(kids),
                Node::List { items, .. } => items.iter().map(|i| self.one_line(&i.kids)).collect::<Vec<_>>().join("; "),
                Node::Table { head, rows, .. } => {
                    std::iter::once(head).chain(rows).map(|r| line(&r.join(" "))).collect::<Vec<_>>().join("; ")
                }
                Node::Rule => String::new(),
            })
            .filter(|s| !s.is_empty())
            .collect::<Vec<_>>()
            .join(" ")
    }

    /// A paragraph in the look of `like`. An embedded note alone on its line is put in whole, and a picture stands on a
    /// line of its own, as Word sets one here, the words before and after it a paragraph each.
    fn para(&mut self, text: &str, at: At, like: Para) {
        if text.contains("![[") {
            let lines: Vec<&str> = text.split('\n').collect();
            if let Some(k) = lines.iter().position(|l| embedded(l).is_some()) {
                let (before, after) = (lines[..k].join("\n"), lines[k + 1..].join("\n"));
                if !before.trim().is_empty() || like.list.is_some() {
                    self.para(&before, at, like.clone());
                }
                self.embed(embedded(lines[k]).unwrap_or_default(), at);
                if !after.trim().is_empty() {
                    self.para(&after, at, Para { list: None, ..like });
                }
                return;
            }
        }
        let text = without_block_id(text, self.vault.is_obsidian());
        let parts = self.parts(text, at.soft, false);
        self.place(parts, like);
    }

    /// The parts as paragraphs in the look of `like` (whose own runs come first), a picture a block between them.
    fn place(&mut self, parts: Vec<Part>, mut like: Para) {
        let mut runs = Vec::new();
        let mut shown = false;
        for part in parts {
            let pic = match part {
                Part::Run(r) => {
                    runs.push(r);
                    continue;
                }
                Part::Picture(p) => p,
            };
            let Some(block) = self.picture(&pic) else {
                runs.push(instead(pic));
                continue;
            };
            let p = joined(std::mem::take(&mut runs), &like);
            // an item's mark is put down even with nothing but a picture after it
            if !p.runs.is_empty() || p.list.is_some() {
                self.push(p);
            }
            like = Para { list: None, runs: Vec::new(), ..like };
            shown = true;
            self.gap();
            self.out.push(block);
        }
        let p = joined(runs, &like);
        if !p.runs.is_empty() || !shown {
            self.push(p);
        }
    }

    fn picture(&self, p: &Picture) -> Option<Block> {
        // the writer goes by the name's ending or the address's type, so both have to be one it takes
        let (src, bytes) = if p.target.starts_with("data:") {
            let (bytes, mime) = docx::data_url(&p.target)?;
            ["image/png", "image/jpeg", "image/gif"].contains(&mime.as_str()).then(|| (p.target.clone(), bytes))?
        } else {
            let file = self.vault.find(&p.target, "")?;
            let ext = file.extension()?.to_string_lossy().to_lowercase();
            if !["png", "jpg", "jpeg", "gif"].contains(&ext.as_str()) {
                return None;
            }
            let bytes = std::fs::read(&file).ok()?;
            (file.to_string_lossy().into_owned(), bytes)
        };
        let (w, h) = pixels(&bytes)?;
        // as wide as the note asks for, else as it is; never past the page
        let (w, h) = match (p.width, p.height) {
            (Some(a), Some(b)) => (a as f64, b as f64),
            (Some(a), None) => (a as f64, h as f64 * a as f64 / w as f64),
            (None, Some(b)) => (w as f64 * b as f64 / h as f64, b as f64),
            _ => (w as f64, h as f64),
        };
        let fit = (LARGEST.0 as f64 / w).min(LARGEST.1 as f64 / h).min(1.0);
        let px = |v: f64| Some((v * fit).round().max(1.0) as u32);
        Some(Block::Image { id: None, rel: None, src: Some(src), alt: p.alt.clone(), width: px(w), height: px(h) })
    }

    /// `![[note]]`, `![[note#heading]]`: the note's own blocks, under its name.
    fn embed(&mut self, target: &str, at: At) {
        let (name, part) = target.split_once('#').map_or((target, None), |(a, b)| (a, Some(b)));
        let shown = part.map_or(name.to_string(), |p| {
            let p = p.trim_start_matches('^').rsplit('#').next().unwrap_or(p);
            if name.is_empty() { p.into() } else { format!("{name} > {p}") }
        });
        let file = self.vault.find(name, ".md").filter(|f| {
            f.extension().is_some_and(|e| e.eq_ignore_ascii_case("md"))
                && self.inside.len() < DEEPEST
                && !self.inside.contains(f)
                && f.metadata().is_ok_and(|m| m.len() < 2_000_000)
        });
        let Some((file, text)) = file.and_then(|f| {
            let text = String::from_utf8_lossy(&std::fs::read(&f).ok()?).into_owned();
            Some((f, text))
        }) else {
            return self.push(Para { runs: vec![words(shown)], ppr: indented(at.left, 0), ..Default::default() });
        };
        let mut refs = Refs::default();
        let mut nodes = read::read(&text, &mut refs);
        let mut titled = true;
        if let Some(p) = part {
            let Some((found, own)) = section(nodes, p.rsplit('#').next().unwrap_or(p)) else {
                return self.push(Para { runs: vec![words(shown)], ppr: indented(at.left, 0), ..Default::default() });
            };
            (nodes, titled) = (found, !own);
        }
        if titled {
            let title = Run { b: true, sz: Some(21), ..words(inline::file_name(&shown)) };
            self.push(Para {
                runs: vec![title],
                ppr: format!("<w:keepNext/>{}{}", spacing(Some(0), Some(72)), indented(at.left, 0)),
                ..Default::default()
            });
        }
        self.inside.push(file);
        // the note's name as its first heading says the same twice
        if matches!(nodes.first(), Some(Node::Heading(1, t)) if titled && t.trim() == inline::file_name(name)) {
            nodes.remove(0);
        }
        let mut inner = Maker {
            out: Vec::new(),
            refs: &refs,
            vault: self.vault,
            title: self.title,
            next: Counters { list: self.next.list, note: self.next.note },
            inside: std::mem::take(&mut self.inside),
            after_table: false,
        };
        inner.nodes(&nodes, at);
        let Maker { out, next, mut inside, after_table, .. } = inner;
        inside.pop();
        self.inside = inside;
        self.next = next;
        self.after_table = after_table;
        self.out.extend(out);
    }

    fn code(&mut self, t: &str, at: At) {
        let edge = |n: &str, by: u32| format!(r#"<w:{n} w:val="single" w:sz="4" w:space="{by}" w:color="{LINE}"/>"#);
        let ppr = format!(
            r#"<w:pBdr>{}{}{}{}</w:pBdr><w:shd w:val="clear" w:color="auto" w:fill="{LINE}"/><w:spacing w:before="260" w:after="460" w:line="300" w:lineRule="auto"/><w:ind w:left="{}" w:right="270"/>"#,
            edge("top", 10),
            edge("left", 13),
            edge("bottom", 10),
            edge("right", 13),
            at.left + 270
        );
        let mono = Font { latin: Some(inline::MONO.into()), east: None };
        let run = Run { sz: Some(20), font: Some(mono), ..words(t.replace('\t', "    ")) };
        self.after_table = false;
        self.push(Para { runs: vec![run], ppr, ..Default::default() });
    }

    /// The title line of a callout: its mark hangs in the quote's indent, the title and the words below start on one edge.
    fn callout(&mut self, c: &Callout, at: At) {
        let kind = match c.kind.as_str() {
            "tip" | "hint" => "tip",
            "important" => "important",
            "warning" | "attention" => "warning",
            "caution" | "danger" | "error" => "caution",
            "note" => "note",
            _ => "",
        };
        let icon = match kind {
            "tip" => "💡",
            "important" => "💬",
            "warning" => "⚠",
            "caution" => "⛔",
            _ if matches!(c.kind.as_str(), "quote" | "cite") => "",
            _ => "ⓘ",
        };
        let own = |k: &str| {
            let mut cs = k.chars();
            cs.next().map(|f| f.to_uppercase().collect::<String>() + cs.as_str()).unwrap_or_default()
        };
        // Obsidian calls one with no title by its kind; GitHub's five have their words in every language here
        let title = match (c.title.is_empty(), c.kind == kind) {
            (false, _) => c.title.clone(),
            (true, true) => (self.title)(kind),
            (true, false) => own(&c.kind),
        };
        let mut lead = Vec::new();
        if !icon.is_empty() {
            let face = Font { latin: Some("Segoe UI Symbol".into()), east: Some("Segoe UI Symbol".into()) };
            lead.push(Run { sz: Some(21), font: Some(face), ..words(icon) });
            // a tab goes to the indent, whatever the mark's own width
            lead.push(Run { sz: Some(21), ..words("\t") });
        }
        let parts = self.parts(&title, false, false).into_iter().map(|p| match p {
            Part::Run(r) if r.math.is_none() && r.note.is_none() => Part::Run(Run { b: true, sz: Some(21), ..r }),
            p => p,
        });
        let parts = parts.collect();
        let hang = if icon.is_empty() { 0 } else { 290 };
        let ppr = format!("<w:keepNext/>{}{}", spacing(Some(0), Some(72)), indented(at.left, hang));
        self.place(parts, Para { runs: lead, ppr, ..Default::default() });
    }

    fn list(&mut self, ordered: bool, start: u32, items: &[Item], at: At) {
        let kind = if ordered { "ordered" } else { "bullet" };
        let key = self.next.list;
        self.next.list += 1;
        let level = at.lists.min(8);
        let inner = At { left: at.left + STEP, lists: at.lists + 1, ..at };
        let outermost = at.lists == 0;
        for (k, item) in items.iter().enumerate() {
            let last = outermost && k + 1 == items.len() && item.kids.len() <= 1;
            let gap = spacing(Some(0), Some(if last { 204 } else { 72 }));
            let (first, rest) = match item.kids.split_first() {
                Some((Node::Para(t), rest)) => (t.as_str(), rest),
                _ => ("", item.kids.as_slice()),
            };
            let mut p = Para::default();
            if let Some(done) = item.task {
                p.ppr = gap + &indented(inner.left, 330);
                p.runs.push(Run { color: Some(SOFT.into()), ..words(if done { "\u{2611}\t" } else { "\u{2610}\t" }) });
            } else {
                let start = (start != 1 && ordered).then_some(start);
                p.list = Some(ListRef { kind: kind.into(), level, num: None, new: Some(key), start });
                // in a quote the list stands further in than its own level says
                let own = STEP * (level + 1);
                let hang = if ordered { 360 } else { 300 };
                p.ppr = gap + &if inner.left == own { String::new() } else { indented(inner.left, hang) };
            }
            self.para(first, inner, p);
            self.nodes(rest, inner);
        }
    }

    fn table(&mut self, head: &[String], align: &[Option<&'static str>], rows: &[Vec<String>], at: At) {
        self.gap();
        let line = |n: &str, c: &str| format!(r#"<w:{n} w:val="single" w:sz="6" w:space="0" w:color="{c}"/>"#);
        let borders: String =
            ["top", "left", "bottom", "right", "insideH", "insideV"].iter().map(|n| line(n, LINE)).collect();
        let width = PAGE - at.left.min(PAGE / 2);
        let tblpr = format!(
            r#"<w:tblW w:w="{width}" w:type="dxa"/><w:tblInd w:w="{}" w:type="dxa"/><w:tblBorders>{borders}</w:tblBorders><w:tblCellMar><w:top w:w="0" w:type="dxa"/><w:left w:w="170" w:type="dxa"/><w:bottom w:w="0" w:type="dxa"/><w:right w:w="170" w:type="dxa"/></w:tblCellMar><w:tblLook w:firstRow="1"/>"#,
            at.left + 170
        );
        let mut widest = vec![0u32; head.len()];
        let mut left_over = Vec::new();
        let mut made = Vec::new();
        for (y, r) in std::iter::once(head).chain(rows.iter().map(Vec::as_slice)).enumerate() {
            let cells = r.iter().enumerate().map(|(x, text)| {
                let mut runs = Vec::new();
                for part in self.parts(text, false, false) {
                    runs.push(match part {
                        Part::Run(r) if r.math.is_some() || r.note.is_some() => r,
                        Part::Run(r) => Run { b: r.b || y == 0, sz: r.sz.or(Some(21)), ..r },
                        // a cell here holds words, so its pictures stand under the table
                        Part::Picture(p) => match self.picture(&p) {
                            Some(b) => {
                                left_over.push(b);
                                continue;
                            }
                            None => Run { sz: Some(21), ..instead(p) },
                        },
                    });
                }
                let long = |r: &Run| r.math.as_ref().map_or_else(|| wide(&r.t), |m| wide(&m.src) / 2);
                widest[x] = widest[x].max(runs.iter().map(long).sum());
                // a short table stays on one page
                let keep = if rows.len() <= 10 && y < rows.len() { "<w:keepNext/>" } else { "" };
                let rule = match y {
                    0 => format!("<w:tcBorders>{}</w:tcBorders>", line("bottom", INK)),
                    1 => format!("<w:tcBorders>{}</w:tcBorders>", line("top", INK)),
                    _ => String::new(),
                };
                // a line at least this tall, so cells in different scripts have their words on one line
                let ppr = format!("{keep}{CELL}");
                let align = align.get(x).copied().flatten().map(str::to_string);
                let paras = vec![Para { runs, align, ppr, ..Default::default() }];
                Cell { paras, tcpr: rule, head: y == 0, ..Default::default() }
            });
            let cells = cells.collect();
            let trpr = if y == 0 { "<w:cantSplit/><w:tblHeader/>" } else { "<w:cantSplit/>" };
            made.push(Row { cells, trpr: trpr.into(), ..Default::default() });
        }
        self.out.push(Block::Table { id: None, rows: made, tblpr, grid: columns(&widest, width) });
        self.after_table = true;
        for b in left_over {
            self.gap();
            self.out.push(b);
        }
    }

    /// An HTML block: its words, a paragraph where an element of its own line begins or ends.
    fn html(&mut self, t: &str, at: At) {
        let mut said = String::new();
        let mut lists = 0usize;
        let mut like = "p".to_string();
        let mut rest = t;
        let flush = |me: &mut Self, said: &mut String, like: &str, lists: usize| {
            let text = std::mem::take(said);
            let text = text.trim().trim_end_matches('\t');
            if text.is_empty() {
                return;
            }
            let parts = me.parts(text, at.soft, true);
            let mut p = Para { ppr: indented(at.left, 0), ..Default::default() };
            if let Some(n) = like.strip_prefix('h').and_then(|n| n.parse::<u32>().ok()) {
                p.style = Some(format!("h{n}"));
            } else if like == "li" {
                p.ppr = spacing(Some(0), Some(72)) + &indented(at.left + STEP * lists.max(1) as u32, 300);
                p.runs.push(words("▪ "));
            }
            me.place(parts, p);
        };
        while let Some(k) = rest.find('<') {
            said.push_str(&rest[..k]);
            rest = &rest[k..];
            if rest.starts_with("<!--") {
                rest = rest.find("-->").map_or("", |e| &rest[e + 3..]);
                continue;
            }
            let end = rest.find('>').map_or(rest.len(), |e| e + 1);
            let tag = &rest[1..end];
            let closing = tag.starts_with('/');
            let name: String = tag
                .trim_start_matches('/')
                .chars()
                .take_while(char::is_ascii_alphanumeric)
                .collect::<String>()
                .to_lowercase();
            if !closing && matches!(name.as_str(), "script" | "style" | "template") {
                let close = format!("</{name}");
                let low = rest.to_ascii_lowercase();
                rest = low.find(&close).map_or("", |k| &rest[k..]);
                rest = rest.find('>').map_or("", |k| &rest[k + 1..]);
                continue;
            }
            if name == "pre" && !closing {
                flush(self, &mut said, &like, lists);
                let low = rest.to_ascii_lowercase();
                let close = low.find("</pre").unwrap_or(rest.len());
                let inner = without_tags(&rest[end..close.max(end)]);
                if !inner.trim().is_empty() {
                    self.code(inner.trim_matches('\n'), at);
                }
                rest = rest[close.max(end)..].find('>').map_or("", |k| &rest[close.max(end) + k + 1..]);
                continue;
            }
            if !read::is_html_block(&name) || name.is_empty() {
                said.push_str(&rest[..end]);
                rest = &rest[end..];
                continue;
            }
            rest = &rest[end..];
            match name.as_str() {
                // the cells of a row stay on one line
                "td" | "th" => {
                    if closing {
                        said.push('\t');
                    }
                    continue;
                }
                "hr" => {
                    flush(self, &mut said, &like, lists);
                    self.node(&Node::Rule, at);
                    continue;
                }
                _ => flush(self, &mut said, &like, lists),
            }
            match name.as_str() {
                "ul" | "ol" if closing => lists = lists.saturating_sub(1),
                "ul" | "ol" => lists += 1,
                _ => {}
            }
            like = if closing { "p".into() } else { name };
        }
        said.push_str(rest);
        flush(self, &mut said, &like, lists);
    }
}

/// A picture that can't be shown: its words with a link to it where it is on the web, else what the note has there.
fn instead(p: Picture) -> Run {
    let lower = p.target.to_lowercase();
    let web = (lower.starts_with("http://") || lower.starts_with("https://")) && p.target.len() <= 4096;
    if !web || p.target.chars().any(char::is_control) {
        return words(p.raw);
    }
    let t = if p.alt.trim().is_empty() { p.target.clone() } else { p.alt };
    Run { link: Some(docx::Link { href: p.target, tag: None }), ..words(t) }
}
/// Runs in the look of `like`, after its own; a line break at either end stood beside a picture and goes with it.
fn joined(mut runs: Vec<Run>, like: &Para) -> Para {
    if let Some(r) = runs.first_mut() {
        r.t = r.t.trim_start_matches('\n').into();
    }
    if let Some(r) = runs.last_mut() {
        r.t = r.t.trim_end_matches('\n').into();
    }
    runs.retain(|r| !r.t.is_empty());
    Para { runs: like.runs.iter().cloned().chain(runs).collect(), ..like.clone() }
}

fn without_tags(s: &str) -> String {
    let refs = Refs::default();
    s.split('\n')
        .map(|l| {
            inline::read(l, &refs, true)
                .iter()
                .map(|o| if let Out::Run(r) = o { r.t.as_str() } else { "" })
                .collect::<String>()
        })
        .collect::<Vec<_>>()
        .join("\n")
}

/// `![[target]]` alone on a line, where it is no picture.
fn embedded(line: &str) -> Option<&str> {
    let inner = line.trim().strip_prefix("![[")?.strip_suffix("]]")?;
    let to = inner.split('|').next()?.trim();
    (!to.is_empty() && !inner.contains("[[") && !inline::is_picture(to)).then_some(to)
}

/// The name Obsidian gives a paragraph so another note can point at it (` ^3f2a1c`) is no part of its words. Outside a
/// vault only one that looks made by Obsidian is taken for one.
fn without_block_id(t: &str, obsidian: bool) -> &str {
    let t = t.trim_end();
    let Some((before, id)) = t.rsplit_once('^') else { return t };
    let named = !id.is_empty() && id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-');
    let made = id.len() == 6 && id.chars().all(|c| c.is_ascii_digit() || c.is_ascii_lowercase());
    let apart = before.is_empty() || before.ends_with([' ', '\n']);
    if named && apart && (made || obsidian) { before.trim_end() } else { t }
}

/// The part of a note another one embeds, and whether that begins with a heading of its own: what is under one heading
/// down to the next as high, or the one block named `^so`.
fn section(mut nodes: Vec<Node>, name: &str) -> Option<(Vec<Node>, bool)> {
    if let Some(id) = name.strip_prefix('^') {
        let end = format!("^{id}");
        let k = nodes.iter().position(|n| named(n, &end))?;
        // a name on a line of its own is the block's before it
        let alone = matches!(&nodes[k], Node::Para(t) if t.trim() == end);
        let node = nodes.remove(if alone { k.checked_sub(1)? } else { k });
        return Some((vec![item_named(node, &end)], false));
    }
    let want = read::label(name);
    let from = nodes.iter().position(|n| matches!(n, Node::Heading(_, t) if read::label(t) == want))?;
    let level = if let Node::Heading(l, _) = &nodes[from] { *l } else { 1 };
    let mut rest = nodes.into_iter().skip(from);
    let first = rest.next();
    Some((
        first.into_iter().chain(rest.take_while(|n| !matches!(n, Node::Heading(l, _) if *l <= level))).collect(),
        true,
    ))
}
fn named(n: &Node, end: &str) -> bool {
    match n {
        Node::Para(t) | Node::Heading(_, t) => t.trim_end().ends_with(end),
        Node::Quote { kids, .. } => kids.iter().any(|n| named(n, end)),
        Node::List { items, .. } => items.iter().flat_map(|i| &i.kids).any(|n| named(n, end)),
        _ => false,
    }
}
/// A list with only the item that has the name, where one of its items does.
fn item_named(n: Node, end: &str) -> Node {
    match n {
        Node::List { ordered, start, mut items } => {
            if let Some(k) = items.iter().position(|i| i.kids.iter().any(|n| named(n, end))) {
                items = vec![items.swap_remove(k)];
            }
            Node::List { ordered, start, items }
        }
        n => n,
    }
}

/// The columns' widths: alike where every one's words fit so, else each by its longest words.
fn columns(widest: &[u32], width: u32) -> String {
    let n = widest.len().max(1) as u32;
    // about 105 twentieths of a point to a half-width character at the table's size, and the cell's own margins
    let need: Vec<u32> = widest.iter().map(|w| w.clamp(&4, &60) * 105 + 360).collect();
    let even = width / n;
    let made: Vec<u32> = if need.iter().all(|w| *w <= even) {
        vec![even; widest.len()]
    } else {
        let total: u32 = need.iter().sum();
        need.iter().map(|w| (*w as u64 * width as u64 / total as u64) as u32).collect()
    };
    format!("<w:tblGrid>{}</w:tblGrid>", made.iter().map(|w| format!("<w:gridCol w:w=\"{w}\"/>")).collect::<String>())
}

/// A picture's size as its own header gives it: PNG, JPEG and GIF, the formats Word takes here.
fn pixels(b: &[u8]) -> Option<(u32, u32)> {
    let be = |i: usize| Some(u32::from_be_bytes(b.get(i..i + 4)?.try_into().ok()?));
    let be2 = |i: usize| Some(u16::from_be_bytes(b.get(i..i + 2)?.try_into().ok()?) as u32);
    let le2 = |i: usize| Some(u16::from_le_bytes(b.get(i..i + 2)?.try_into().ok()?) as u32);
    let size = if b.starts_with(b"\x89PNG\r\n\x1a\n") {
        (be(16)?, be(20)?)
    } else if b.starts_with(b"GIF8") {
        (le2(6)?, le2(8)?)
    } else if b.starts_with(&[0xFF, 0xD8]) {
        let mut i = 2;
        loop {
            if *b.get(i)? != 0xFF {
                return None;
            }
            match *b.get(i + 1)? {
                0xFF => i += 1,
                0xC0..=0xC3 | 0xC5..=0xC7 | 0xC9..=0xCB | 0xCD..=0xCF => break (be2(i + 7)?, be2(i + 5)?),
                0x01 | 0xD0..=0xD8 => i += 2,
                _ => i += 2 + be2(i + 2)? as usize,
            }
        }
    } else {
        return None;
    };
    (size.0 > 0 && size.1 > 0).then_some(size)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn blocks(t: &str) -> Vec<Block> {
        to_blocks(t, None, &|k| format!("<{k}>"))
    }
    /// The words a document says, a line for each paragraph, a table's cells apart by bars.
    fn said(bs: &[Block]) -> String {
        let para = |p: &Para| {
            p.runs
                .iter()
                .map(|r| match (&r.math, &r.note) {
                    (Some(m), _) => format!("⟦{}⟧", m.src),
                    (_, Some(n)) => format!("⟨{}⟩", n.text),
                    _ => r.t.clone(),
                })
                .collect::<String>()
        };
        let lines = bs.iter().map(|b| match b {
            Block::Para(p) => para(p),
            Block::Table { rows, .. } => {
                let row = |r: &Row| r.cells.iter().map(|c| para(&c.paras[0])).collect::<Vec<_>>().join(" | ");
                rows.iter().map(row).collect::<Vec<_>>().join("\n")
            }
            Block::Image { alt, .. } => format!("[{alt}]"),
            _ => String::new(),
        });
        lines.collect::<Vec<_>>().join("\n")
    }
    fn say(t: &str) -> String {
        said(&blocks(t))
    }
    fn runs(t: &str) -> Vec<Run> {
        let Some(Block::Para(p)) = blocks(t).into_iter().next() else { panic!("{t}: no paragraph") };
        p.runs
    }
    fn with(t: &str, words: &str) -> Run {
        runs(t).into_iter().find(|r| r.t == words).unwrap_or_else(|| panic!("{t}: no run {words:?}: {:?}", runs(t)))
    }

    /// What is not known stays as it is written there, and everything round it is still set.
    #[test]
    fn a_thing_not_known_leaves_the_rest_of_the_note_set() {
        for odd in [
            "$\\ce{H2O}$",
            "![[gone.png]]",
            "![a](gone.png)",
            "a ==open",
            "%%never closed",
            "&unknown;",
            "Vec<String>",
            "[[]]",
            "[^none]",
            "**open",
            "[a](b",
            "{{template}}",
            "`open",
            "$5 and $10",
            "a^b",
            "#tag/part",
            "C:\\Users\\me",
            "~~~",
            "<unknown>x</unknown>",
            "|a|b",
            "a_b_c",
        ] {
            let t = format!("# Head\n\n{odd}\n\n**bold** and *slant*\n\n| a | b |\n| :-: | --- |\n| 1 | 2 |\n");
            // an open fence takes everything after it, as it does wherever Markdown is read
            if odd == "~~~" {
                assert!(say(&t).contains("**bold** and *slant*"));
                continue;
            }
            let b = blocks(&t);
            assert_eq!(said(&b), format!("Head\n{odd}\nbold and slant\na | b\n1 | 2\n"), "{odd}");
            assert!(matches!(&b[0], Block::Para(p) if p.style.as_deref() == Some("h1")));
            assert!(matches!(&b[2], Block::Para(p) if p.runs[0].b && p.runs[2].i));
        }
    }

    #[test]
    fn what_obsidian_writes_is_read() {
        for (src, want) in [
            ("---\ntags: [a]\ndate: 2026-01-01\n---\n\nWords", "Words"),
            ("---\n\nWords\n\n---\n\nmore", "\nWords\n\nmore"),
            ("---\n---\nWords", "Words"),
            ("See [[Note]], [[Note#Part|that]] and [[a/b#Part]]", "See Note, that and a/b > Part"),
            ("One %%hidden%% two", "One  two"),
            ("One\n\n%%\nhidden\n\nmore\n%%\n\ntwo", "One\ntwo"),
            ("`%%kept%%` and\n\n```\n%%kept%%\n```", "%%kept%% and\n%%kept%%"),
            ("a <!-- gone --> b", "a  b"),
            ("> [!tip] Title **here**\n> words", "💡\tTitle here\nwords"),
            ("> [!note]\n> words", "ⓘ\t<note>\nwords"),
            ("> [!faq]- \n> words", "ⓘ\tFaq\nwords"),
            ("> [!quote] Who\n> words", "Who\nwords"),
            ("> plain\nlazy", "plain\nlazy"),
            (
                "A claim[^1], again[^1].\n\n[^1]: The *source* [here](https://a.b).",
                "A claim⟨The source here (https://a.b).⟩, again⟨The source here (https://a.b).⟩.",
            ),
            ("Inline^[a note].", "Inline⟨a note⟩."),
            ("A line ^3f2a1c", "A line"),
            ("A line ^name", "A line ^name"),
            ("E=$mc^2$ is", "E=⟦mc^2⟧ is"),
            ("$$\n\\frac ab\n$$", "⟦\\frac ab⟧"),
            ("$$\n\\ce{x}\n$$", "$$\n\\ce{x}\n$$"),
            ("- [ ] open\n- [x] done\n- [-] dropped", "☐\topen\n☑\tdone\n☑\tdropped"),
            ("==重点，==然后", "重点，然后"),
            ("line\nline", "line\nline"),
            ("![[Other note]]", "Other note"),
            ("a [link][x] b\n\n[x]: https://a.b 'T'", "a link b"),
            ("[Note]: this matters", "[Note]: this matters"),
            ("<div align=\"center\">\n<h1>Big</h1>\n<p>One <b>two</b></p>\n</div>", "Big\nOne two"),
            ("<details><summary>More</summary>\n\ninside\n\n</details>", "More\ninside"),
            ("\\*not\\* &amp; &#x4e2d;", "*not* & 中"),
            ("Title\n===\n\nUnder\n---", "Title\nUnder"),
            ("![shown](https://a.b/c.png)", "shown"),
        ] {
            assert_eq!(say(src), want, "{src}");
        }
    }

    #[test]
    fn looks_are_the_articles() {
        assert_eq!(with("a ==b== c", "b").shd.as_deref(), Some(inline::MARK_FILL));
        assert_eq!(with("a `b` c", "b").shd.as_deref(), Some(inline::CODE_FILL));
        assert!(with("***a***", "a").b && with("***a***", "a").i);
        assert!(with("~~a~~", "a").s && with("<u>a</u>", "a").u);
        assert_eq!(with("H<sub>2</sub>O", "2").va.as_deref(), Some("subscript"));
        assert_eq!(with("[**a** b](https://c.d)", "a").link.map(|l| l.href).as_deref(), Some("https://c.d"));
        assert_eq!(
            with("看 https://a.b/c。然后", "https://a.b/c").link.map(|l| l.href).as_deref(),
            Some("https://a.b/c")
        );
        // a link to another note, and one that would run something, are only their words
        assert!(with("[a](other.md)", "a").link.is_none() && with("[a](javascript:x)", "a").link.is_none());
        assert_eq!(with("> soft", "soft").color.as_deref(), Some(SOFT));
        let list = blocks("3. a\n4. b\n   - c\n\nafter");
        let Block::Para(p) = &list[0] else { panic!() };
        assert_eq!(p.list.as_ref().map(|l| (l.kind.as_str(), l.level, l.start)), Some(("ordered", 0, Some(3))));
        let Block::Para(p) = &list[2] else { panic!() };
        assert_eq!(p.list.as_ref().map(|l| (l.kind.as_str(), l.level)), Some(("bullet", 1)));
    }

    const PNG: &[u8] = b"\x89PNG\r\n\x1a\n\0\0\0\rIHDR\0\0\x07\x80\0\0\x04\x38\x08\x02\0\0\0";

    #[test]
    fn pictures_and_notes_are_found_in_the_vault() {
        let root = std::env::temp_dir().join(format!("dotany-note-{}", std::process::id()));
        let dir = root.join("daily");
        for d in [".obsidian", "daily", "files/deep"] {
            std::fs::create_dir_all(root.join(d)).unwrap();
        }
        std::fs::write(root.join("files/deep/a pic.png"), PNG).unwrap();
        std::fs::write(
            root.join("Other.md"),
            "# Other\n\nfirst[^1]\n\n## Part\n\nsecond\n\n## Next\n\nthird\n\n- x\n- fourth ^3f2a1c\n\n[^1]: n",
        )
        .unwrap();
        std::fs::write(root.join("Loop.md"), "round\n\n![[Loop]]").unwrap();
        let go = |t: &str| to_blocks(t, Some(&dir), &|k| k.into());
        let Block::Image { width, height, .. } = &go("![[a pic.png|300]]")[0] else { panic!() };
        assert_eq!((*width, *height), (Some(300), Some(169)));
        let Block::Image { width, .. } = &go("![x](../files/deep/a%20pic.png)")[0] else { panic!() };
        assert_eq!(*width, Some(595));
        assert_eq!(said(&go("before ![[a pic.png]] after")), "before \n[a pic.png]\n after");
        assert_eq!(
            said(&go("a[^1]\n\n![[Other]]\n\n[^1]: m")),
            "a⟨m⟩\nOther\nfirst⟨n⟩\nPart\nsecond\nNext\nthird\nx\nfourth"
        );
        assert_eq!(said(&go("![[Other#Part]]")), "Part\nsecond");
        assert_eq!(said(&go("![[Other#^3f2a1c]]")), "Other > 3f2a1c\nfourth");
        assert_eq!(said(&go("![[Other#None]]")), "Other > None");
        assert_eq!(said(&go("![[Loop]]")), "Loop\nround\nLoop");
        assert_eq!(said(&go("- ![[a pic.png]]\n- b")), "\n[a pic.png]\nb");
        assert_eq!(said(&go("| a |\n| - |\n| ![[a pic.png]] |")), "a\n\n\n[a pic.png]");
        assert_eq!(said(&go("a line ^name")), "a line");
        // one Word can't take, whatever its name says, stays as it is written
        std::fs::write(root.join("wrong.webp"), PNG).unwrap();
        std::fs::write(root.join("wrong.png"), b"RIFF").unwrap();
        assert_eq!(said(&go("![[wrong.webp]] ![](wrong.png)")), "![[wrong.webp]] ![](wrong.png)");
        to_word("![[wrong.webp]] ![](wrong.png) ![[a pic.png]]", Some(&dir), &|k| k.into()).unwrap();
        std::fs::remove_dir_all(&root).unwrap();
    }

    /// Every note comes out as a document that opens again with nothing in it locked, and files no person wrote come
    /// out too.
    #[test]
    fn a_note_is_a_whole_word_document() {
        let all = "# T\n\n> [!warning] W\n> - a\n>   1. b\n\n- [ ] t\n\n| a | b |\n| :-: | -: |\n| `x` | ==y== |\n\n| c |\n| - |\n\n---\n\n```js\nx\ty\n```\n\n$$\\sum_{i=1}^n i$$\n\nn[^1]\n\n[^1]: words";
        let bytes = to_word(all, None, &|k| k.into()).unwrap();
        let Ok((_, opened)) = docx::open(bytes) else { panic!() };
        assert!(!opened.has_locked && opened.read_only.is_none());
        assert!(!opened.blocks.iter().any(|b| matches!(b, Block::Locked { .. })));
        // the list in the callout is set in by as much as the callout is
        let insets: Vec<_> = opened
            .blocks
            .iter()
            .filter_map(|b| if let Block::Para(p) = b { p.list.as_ref().map(|_| p.inset) } else { None })
            .collect();
        assert_eq!(insets, [Some(STEP), Some(STEP)]);
        for odd in [
            "",
            "\n\n",
            "\u{feff}",
            "---",
            "%%",
            "%%%%",
            "> ",
            ">>>>",
            "- ",
            "1.",
            "|",
            "[",
            "](",
            "\u{1}\u{b}",
            "$$",
            "```",
            "<",
            "&",
            "\\",
        ] {
            to_word(odd, None, &|k| k.into()).unwrap_or_else(|e| panic!("{odd:?}: {e}"));
        }
        for deep in ["> ", "- ", "*", "[", "![", "<b>", "**a ", "`", "$", "(", "|", "=="] {
            to_word(&deep.repeat(3000), None, &|k| k.into()).unwrap_or_else(|e| panic!("{deep:?}: {e}"));
        }
    }
}
