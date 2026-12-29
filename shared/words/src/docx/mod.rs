//! Word documents, under one rule: nothing the editor can't represent is ever lost.
//!
//! The package stays as it is except for `word/document.xml` and, only when an edit needs them, styles, numbering,
//! relationships and media. Within `document.xml` every paragraph and table remembers its exact bytes, and an unedited one
//! is written back byte for byte.
//!
//! What a paragraph can hold and still be edited: text, tabs, line breaks, the toolbar's formatting, and properties
//! the toolbar doesn't know about, which are carried along unread; links, equations and footnote references too, and
//! simple fields (cross-references, caption numbers, page numbers: `Field`), each kept whole as one place in the words.
//! Things with no width of their own (bookmarks, comment ranges, comment
//! references, page breaks) stay in an edited paragraph at the same place in its words. Comments whose marks all sit in
//! such paragraphs are the editor's to move, add and remove (`comments`); the others are shown and kept as they are. Anything else in a paragraph
//! (tracked changes, other fields, endnote references, text boxes, section breaks and so on) makes that paragraph a
//! locked block: shown, never changed, and never removed. Tables with anything unusual inside, or merged the old way
//! (`hMerge`), are locked too; merged cells as Word makes them (`gridSpan`, `vMerge`) can be edited.
//!
//! If a promise can't be kept for the whole file, it opens read-only: Save As copies it exactly.

mod comments;
mod margins;
mod math;
mod notes;
mod object;
mod package;
mod revisions;
mod write;
pub mod xml;

pub use comments::{Comment, CommentIn};
pub use margins::{Margin, MarginIn};
pub use revisions::Revision;
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashMap};
pub use write::{Prepared, data_url};
use xml::{El, Node};

pub const WML: &str = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const WML_STRICT: &str = "http://purl.oclc.org/ooxml/wordprocessingml/main";
const DOCUMENT: &str = "word/document.xml";

// ---------- what the editor sees ----------

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
pub struct Run {
    pub t: String,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub b: bool,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub i: bool,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub u: bool,
    /// Struck through (`w:strike`).
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub s: bool,
    /// Raised or lowered and made smaller: `superscript` or `subscript` (`w:vertAlign`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub va: Option<String>,
    /// A highlighter colour behind the words, by Word's own name for it (`w:highlight`): yellow, green, cyan …
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub hl: Option<String>,
    /// A plain colour behind the words (`w:shd` with nothing but a fill), as RRGGBB: any colour, where the highlighter
    /// has its sixteen. A shading that says more stays among the run's other properties.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub shd: Option<String>,
    /// Half-points, as Word counts them.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sz: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub color: Option<String>,
    /// Index into the document's table of run properties the toolbar doesn't know about.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub extra: Option<usize>,
    /// An equation in place of words. Its `t` is one object replacement character (U+FFFC), so it takes one place
    /// among the paragraph's characters wherever they are counted.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub math: Option<Math>,
    /// Where these words link to.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub link: Option<Link>,
    /// A footnote's number in place of words. Its `t` is one object replacement character, as an equation's is.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub note: Option<Note>,
    /// The fonts the run names (`w:rFonts`, its theme fonts looked up). The element itself stays among the run's other
    /// properties and is written back as it was while the names are the same.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub font: Option<Font>,
    /// A field in place of words, shown as its result. Its `t` is one object replacement character, as an equation's is.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub field: Option<Field>,
    /// A tracked change these words belong to: put in (`w:ins`) or taken out (`w:del`). Words taken out are still among
    /// the paragraph's words, as Word keeps them until the change is accepted.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub rev: Option<Rev>,
}

/// One tracked change: who made it and when, as Word records them.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
pub struct Rev {
    /// `ins` or `del`.
    pub kind: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub author: Option<String>,
    /// As Word writes it: `2024-05-06T10:00:00Z`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub date: Option<String>,
    /// The change's id in the file, kept so a change written again keeps it. A new change has none and is given one.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub id: Option<String>,
}

/// A simple field as the file has it: a cross-reference (`REF`, `PAGEREF`), a caption's number (`SEQ`), a page number
/// (`PAGE`, `NUMPAGES`) or a heading's words (`STYLEREF`), its code and current result all in one paragraph. It is kept
/// as one thing, never edited here: Word works its result out again when its fields are updated.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Field {
    /// Its place in the document's table of fields (`Docx::fields`), which holds it exactly as the file has it.
    pub tag: usize,
    /// Its result as the file shows it, for showing.
    #[serde(default)]
    pub text: String,
}

/// The fonts some words are set in, by family name: `latin` for letters and digits (Word's `w:ascii` and `w:hAnsi`),
/// `east` for Chinese, Japanese and Korean (`w:eastAsia`). Either may be left to the paragraph's own.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
pub struct Font {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub latin: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub east: Option<String>,
}

impl Font {
    fn is_empty(&self) -> bool {
        self.latin.is_none() && self.east.is_none()
    }
}

/// The one character an equation's, a footnote's or a field's run holds in place of words.
pub const MATH_CHAR: char = '\u{FFFC}';

/// A link on some words.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Link {
    /// A web or mail address, or `#name` for a bookmark in the document.
    pub href: String,
    /// The link as the file has it (`Docx::links`): its tag is written back as it was while it still goes to `href`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tag: Option<usize>,
}

/// A footnote, at the place of its number in the words.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Note {
    /// Its id in the footnotes part. One the file doesn't have yet is added under it.
    pub id: i64,
    /// Its words, one line per paragraph.
    pub text: String,
    /// More than one line of words in one look (several paragraphs, words in different looks, a table …): shown and
    /// kept, but its words can't be edited here.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub fixed: bool,
}

/// An equation in a paragraph that can be edited.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Math {
    /// The equation as Word writes it: an `m:oMath`, or an `m:oMathPara` for one on a line of its own. Written back as
    /// it is; one the page wrote anew is checked first (`math::omml_ok`).
    pub omml: String,
    /// The equation in Word's linear format (UnicodeMath), which is what is edited.
    pub src: String,
    /// The equation as MathML, for drawing it as the file has it.
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub mathml: String,
    /// On a line of its own (Word's equation paragraph) rather than among words.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub display: bool,
    /// The linear format can't hold all of it (an accent, a box, one-sided brackets …): it is shown and kept, but
    /// editing it would lose something, so it isn't offered.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub fixed: bool,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct ListRef {
    pub kind: String,
    pub level: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub num: Option<u32>,
    /// A list made here that has no number yet; paragraphs with the same key belong together.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub new: Option<u32>,
    /// The number a list made here starts at, where that is not 1.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub start: Option<u32>,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
pub struct Para {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub id: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub style: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub align: Option<String>,
    /// Line spacing as a multiple, times 240 as Word counts it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub line: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub list: Option<ListRef>,
    pub runs: Vec<Run>,
    /// Paragraph properties the toolbar doesn't know about, unread.
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub ppr: String,
    /// The words of this paragraph that comments are on.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub comments: Vec<Span>,
    /// The paragraph's end put in or taken out as a tracked change (`w:ins` or `w:del` in its mark's properties): one
    /// taken out joins this paragraph to the next once accepted.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mark: Option<Rev>,
    /// A list paragraph set further in than its list sets it (a list in a quote), by how much, in twentieths of a point.
    /// Only for showing: the indent itself is in `ppr`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub inset: Option<u32>,
}

/// Part of a paragraph a comment is on, in characters: from `from` up to `to`. A comment over several paragraphs has
/// one in each.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
pub struct Span {
    pub id: u32,
    pub from: usize,
    pub to: usize,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Cell {
    pub paras: Vec<Para>,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub tcpr: String,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub head: bool,
    /// How many of the table's grid columns the cell covers (Word's `gridSpan`).
    #[serde(default = "one", skip_serializing_if = "is_one")]
    pub colspan: u32,
    /// How many rows the cell covers. The rows below hold no cell of their own there: in Word each of them has a
    /// continuing cell (`vMerge` without "restart"), which is written for it.
    #[serde(default = "one", skip_serializing_if = "is_one")]
    pub rowspan: u32,
    /// Those continuing cells exactly as the file has them, one per row below, so an edit elsewhere in the table
    /// keeps their properties. Used only while there is still one for each row the cell covers.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub below: Vec<String>,
    /// Tables inside the cell, in order, each with the place among the cell's paragraphs where it stands.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub tables: Vec<Inner>,
}

impl Default for Cell {
    fn default() -> Self {
        Cell {
            paras: Vec::new(),
            tcpr: String::new(),
            head: false,
            colspan: 1,
            rowspan: 1,
            below: Vec::new(),
            tables: Vec::new(),
        }
    }
}

/// A table inside a cell. It comes after the cell's first `at` paragraphs; Word ends every cell with a paragraph, so
/// one after a last table is written when the cell has none.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Inner {
    pub at: usize,
    pub rows: Vec<Row>,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub tblpr: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub grid: String,
}

/// How many tables deep a table may sit inside other tables' cells and still be edited; a form rarely goes past two.
const DEEPEST_TABLE: u32 = 8;

/// Every cell of a table, the cells of the tables inside them included.
pub fn each_cell(rows: &mut [Row], f: &mut dyn FnMut(&mut Cell)) {
    for c in rows.iter_mut().flat_map(|r| r.cells.iter_mut()) {
        f(c);
        for t in &mut c.tables {
            each_cell(&mut t.rows, f);
        }
    }
}

fn one() -> u32 {
    1
}

fn is_one(n: &u32) -> bool {
    *n == 1
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Default)]
pub struct Row {
    pub cells: Vec<Cell>,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub trpr: String,
    /// The table properties this row has of its own (`w:tblPrEx`), unread; Word writes them for rows that came from
    /// another table or another format.
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub prex: String,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
#[serde(tag = "type", rename_all = "lowercase")]
pub enum Block {
    Para(Para),
    Table {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        id: Option<u32>,
        rows: Vec<Row>,
        #[serde(default, skip_serializing_if = "String::is_empty")]
        tblpr: String,
        #[serde(default, skip_serializing_if = "String::is_empty")]
        grid: String,
    },
    Image {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        id: Option<u32>,
        /// The relationship inside the file, for showing it.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        rel: Option<String>,
        /// A picture new to this file: data URL or local path.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        src: Option<String>,
        #[serde(default)]
        alt: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        width: Option<u32>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        height: Option<u32>,
    },
    Locked {
        id: u32,
        /// paragraph, table, picture, object or other
        kind: String,
        #[serde(default, skip_serializing_if = "String::is_empty")]
        text: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        style: Option<String>,
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        rows: Vec<Vec<String>>,
        /// The pictures shown among its words, in order.
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        pictures: Vec<LockedPicture>,
        /// The equations among its words, drawn where the text spells them out.
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        maths: Vec<LockedMath>,
        /// A paragraph's tracked changes, its text holding what was taken out too.
        #[serde(default, skip_serializing_if = "Vec::is_empty")]
        revisions: Vec<Revision>,
        /// The paragraph with every change accepted, and with every change rejected, where that can be edited here:
        /// sent back in its place (it has this block's id), it is written as a paragraph made anew.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        accepted: Option<Box<Para>>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        rejected: Option<Box<Para>>,
        /// An embedded object's program, by the name it registers (its ProgID: `ChemDraw.Document.6.0`), where the
        /// object can be made again here (`Block::Object`): one object, embedded, with a preview.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        prog: Option<String>,
        /// An embedded object's size on the page, in points (width, height), as its shape gives it.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        size: Option<[f64; 2]>,
    },
    /// An embedded object drawn anew: a chemical structure, written as ChemDraw's own embedded object (OLE), so Word
    /// with ChemDraw still opens it there, and shown everywhere else by its picture. With the id of a locked object
    /// (one with a `prog`) it takes that object's place and keeps everything else of it (its storage's other streams,
    /// its class, the run around it); without one it is a paragraph of its own.
    Object {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        id: Option<u32>,
        /// The drawing program's own file, base64: ChemDraw's CDX, which goes in the object's `CONTENTS` stream.
        data: String,
        /// Its picture, a PNG data URL: what Word shows, and every program without ChemDraw.
        src: String,
        /// Its size on the page, in points.
        width: f64,
        height: f64,
    },
    /// A table of contents (Word's "Table of Contents" control): its title and entries as the file shows them. It is
    /// written back as it was while its title and entries are; other entries are written as a new `TOC` field, its
    /// result the entries given, which Word brings up to date when the field is updated.
    Toc {
        #[serde(default, skip_serializing_if = "Option::is_none")]
        id: Option<u32>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        title: Option<String>,
        #[serde(default)]
        entries: Vec<TocEntry>,
    },
}

/// A line of a table of contents: a heading's level (1 to 3) and words, and the page it is on where that is known.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct TocEntry {
    pub level: u32,
    pub text: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub page: Option<u32>,
}

/// A picture in something that can't be edited, for showing only: the file keeps it where it is.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct LockedPicture {
    /// The row and cell of a table it is in (cells counted as the row writes them); none outside a table.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cell: Option<[usize; 2]>,
    /// How many characters (code points) of the text, or of the cell's text, come before it.
    pub at: usize,
    /// The relationship that names the picture's part, as an editable picture's `rel`.
    pub rel: String,
}

/// An equation in something that can't be edited, for showing only. The text spells it out on one line (so a find or a
/// word count still reads it); a page that can draw it puts this in place of those characters.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct LockedMath {
    /// The row and cell of a table it is in, as a picture's; none outside a table.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cell: Option<[usize; 2]>,
    /// Characters (code points) of the text before its spelling, and in its spelling.
    pub at: usize,
    pub len: usize,
    /// The equation as a MathML `<math>` element.
    pub mathml: String,
    /// On a line of its own (Word's equation paragraph) rather than among words.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub display: bool,
}

fn maths_in(found: Vec<FoundMath>, cell: Option<[usize; 2]>) -> Vec<LockedMath> {
    found.into_iter().map(|(at, len, mathml, display)| LockedMath { cell, at, len, mathml, display }).collect()
}

fn in_text(found: Vec<(usize, String)>) -> Vec<LockedPicture> {
    found.into_iter().map(|(at, rel)| LockedPicture { cell: None, at, rel }).collect()
}

#[derive(Serialize, Clone, Debug)]
pub struct Opened {
    pub blocks: Vec<Block>,
    /// The run-property table: a run's `extra` points here.
    pub extras: Vec<String>,
    /// Why this file can only be read and copied, if it can't be edited.
    pub read_only: Option<String>,
    /// Something in the body is shown but can't be edited, or isn't shown at all.
    pub has_locked: bool,
    /// Word's Track Changes is on in the file: edits are to be recorded as tracked changes.
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub tracking: bool,
    /// The format this was read from when the file isn't a Word document itself: it is shown, never written back.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub source: Option<String>,
    /// The comments shown in the document, in the file's order; replies name the comment they answer.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub comments: Vec<Comment>,
    /// The lowest number a new comment can take.
    pub next_comment: u32,
    /// The lowest id a new footnote can take.
    pub next_note: i64,
    /// The size of body text that sets none of its own, in half-points: the editor draws text that names no size at
    /// it.
    pub base_sz: u32,
    /// The fonts of body text that names none of its own (the document default, then the default paragraph style).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub body_font: Option<Font>,
    /// Of those, the ones the document was made to be set in (`blank_in`), which the editor draws as they are; it draws
    /// any other body font in the editor's own face.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub drawn_font: Option<Font>,
    /// The header and footer of the document's pages.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub header: Option<Margin>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub footer: Option<Margin>,
}

// ---------- what we remember about the file ----------

#[derive(Clone, Debug)]
pub(crate) struct Stored {
    /// The exact bytes this block came from, or was last written as.
    raw: String,
    /// What stood before it in the body that has no block of its own: spacing, body-level bookmarks.
    lead: String,
    model: Option<Block>,
    /// The paragraph tag's own attributes.
    p_attrs: String,
    /// Zero-width things, with where they sit in the paragraph's words (in characters).
    anchors: Vec<(usize, String)>,
    /// The marks of comments the editor moves, with where they sit in the paragraph's words, in their order.
    marks: Vec<comments::Mark>,
    is_locked: bool,
}

#[derive(Clone, Debug)]
pub struct Docx {
    pub bytes: Vec<u8>,
    pub read_only: Option<String>,
    /// Word's Track Changes is on in the file (`w:trackRevisions` in its settings).
    pub tracking: bool,
    /// The id the next new tracked change is written with: above every id the document part uses.
    pub(crate) next_rev: u64,
    pub(crate) main: String,
    pub(crate) head: String,
    pub(crate) tail: String,
    pub(crate) order: Vec<u32>,
    /// Locked paragraphs whose tracked changes can be settled: each may come back as a paragraph with its id.
    pub(crate) settleable: std::collections::HashSet<u32>,
    pub(crate) stored: HashMap<u32, Stored>,
    pub(crate) extras: Vec<String>,
    pub(crate) styles: Styles,
    pub(crate) numbering: Numbering,
    pub(crate) rels: HashMap<String, String>,
    pub(crate) next_id: u32,
    pub(crate) comments: comments::Comments,
    /// Each link's tag as the file has it, with where it goes and whether its words had the file's link style: a run's
    /// `Link::tag` points here.
    pub(crate) links: Vec<(String, String, bool)>,
    pub(crate) notes: notes::Notes,
    pub(crate) margins: margins::Margins,
    /// Each simple field exactly as the file has it, from the run that begins it to the run that ends it: a run's
    /// `Field::tag` points here.
    pub(crate) fields: Vec<String>,
    /// The locked objects drawn anew here, as the file had them: one put back (an undo) is written as it was.
    pub(crate) originals: HashMap<u32, String>,
    /// A new document made from a note: its lists are written as the article view shows them (`blank_note`).
    pub(crate) from_note: bool,
}

#[derive(Clone, Debug, Default)]
pub(crate) struct Styles {
    /// Style id to heading level.
    heading_of: HashMap<String, u32>,
    /// Heading level to style id.
    id_of: BTreeMap<u32, String>,
    /// The ids of the styles a new link and a new footnote are written with, by Word's own English names
    /// (`hyperlink`, `footnote reference`, `footnote text`), when the file has them.
    pub(crate) named: HashMap<String, String>,
    /// Style id to table of contents level, for the `toc 1` to `toc 9` styles.
    toc_of: HashMap<String, u32>,
    /// Whether the styles part was read at all (set when it parses; nothing reads it back).
    known: bool,
    /// The default paragraph style's text size, else the document default's, in half-points.
    base_sz: Option<u32>,
    /// The theme's fonts, which `w:rFonts` may name by their place (`minorHAnsi`, `majorEastAsia`).
    theme: ThemeFonts,
    /// The fonts of body text that names none of its own.
    body_font: Option<Font>,
}

/// The theme's minor (body) and major (heading) fonts, for Latin letters and for East Asian ones.
#[derive(Clone, Debug, Default)]
pub(crate) struct ThemeFonts {
    minor: Font,
    major: Font,
}

impl ThemeFonts {
    /// `theme/theme1.xml`'s `a:minorFont` and `a:majorFont`. An East Asian font left empty there is the one the theme
    /// gives for Simplified Chinese, else Japanese, Korean or Traditional Chinese, as Word picks one for a Chinese system.
    fn read(src: &str) -> ThemeFonts {
        let Some(root) = xml::parse(src) else { return ThemeFonts::default() };
        let of = |name: &str| {
            let Some(f) = root.find(name) else { return Font::default() };
            let face = |tag: &str| f.child(tag).and_then(|e| e.attr("typeface")).filter(|t| !t.is_empty());
            let script = |s: &str| {
                f.els()
                    .find(|e| e.name == "a:font" && e.attr("script").as_deref() == Some(s))
                    .and_then(|e| e.attr("typeface"))
                    .filter(|t| !t.is_empty())
            };
            Font {
                latin: face("a:latin"),
                east: face("a:ea").or_else(|| ["Hans", "Jpan", "Hang", "Hant"].into_iter().find_map(script)),
            }
        };
        ThemeFonts { minor: of("a:minorFont"), major: of("a:majorFont") }
    }

    fn named(&self, place: &str) -> Option<String> {
        let f = if place.starts_with("major") { &self.major } else { &self.minor };
        if place.ends_with("EastAsia") {
            f.east.clone()
        } else if place.ends_with("Bidi") {
            None
        } else {
            f.latin.clone()
        }
    }

    /// What a `w:rFonts` names, its theme places looked up; `w:hint` and the complex-script fonts aside.
    pub(crate) fn of(&self, rfonts: &El) -> Font {
        let named = |plain: &[&str], theme: &[&str]| {
            plain
                .iter()
                .find_map(|a| rfonts.attr(a))
                .filter(|n| !n.is_empty())
                .or_else(|| theme.iter().find_map(|a| rfonts.attr(a)).and_then(|p| self.named(&p)))
        };
        Font {
            latin: named(&["w:ascii", "w:hAnsi"], &["w:asciiTheme", "w:hAnsiTheme"]),
            east: named(&["w:eastAsia"], &["w:eastAsiaTheme"]),
        }
    }
}

/// Word's own size for text when nothing in the file names one: 10 pt.
const WORD_DEFAULT_SZ: u32 = 20;

#[derive(Clone, Debug, Default)]
pub(crate) struct Numbering {
    /// (numId, level) to "bullet" or "ordered".
    kinds: HashMap<(u32, u32), String>,
    /// (numId, level) to how far in the list itself sets it, in twentieths of a point.
    lefts: HashMap<(u32, u32), i64>,
    nums: Vec<u32>,
    abstracts: Vec<u32>,
}

pub enum OpenError {
    NotDocx,
}

pub fn open(bytes: Vec<u8>) -> Result<(Docx, Opened), OpenError> {
    if !package::is_plain_zip(&bytes) {
        return Err(OpenError::NotDocx);
    }
    // the document is wherever the package says it is; nearly always the usual place
    let main = main_part(&bytes).unwrap_or_else(|| DOCUMENT.to_string());
    let Some(raw) = package::read_part(&bytes, &main) else { return Err(OpenError::NotDocx) };
    let Ok(whole) = String::from_utf8(raw) else { return Err(OpenError::NotDocx) };
    let bom = if whole.starts_with('\u{feff}') { "\u{feff}" } else { "" };
    let src = whole[bom.len()..].to_string();
    let Some(root) = xml::parse(&src) else { return Err(OpenError::NotDocx) };
    let theme = text_part(&bytes, "word/theme/theme1.xml");
    let styles = text_part(&bytes, "word/styles.xml").map(|s| read_styles(&s, theme.as_deref())).unwrap_or_default();
    let numbering = text_part(&bytes, "word/numbering.xml").map(|s| read_numbering(&s)).unwrap_or_default();
    let rels = text_part(&bytes, "word/_rels/document.xml.rels").map(|s| read_rels(&s)).unwrap_or_default();
    let settings = text_part(&bytes, "word/settings.xml").unwrap_or_default();
    let mut read_only = whole_file_problem(&root, &settings);
    if main != DOCUMENT {
        read_only = Some("layout".into());
    }

    let notes = notes::Notes::read(&bytes);
    let margins = margins::Margins::read(&bytes, &src, &rels, &settings);
    let mut reader = Reading {
        src: &src,
        styles: &styles,
        numbering: &numbering,
        rels: &rels,
        extras: Vec::new(),
        extra_index: HashMap::new(),
        links: Vec::new(),
        link_index: HashMap::new(),
        notes: &notes,
        note_refs: HashMap::new(),
        fields: Vec::new(),
        field_index: HashMap::new(),
    };
    let Some(body) = root.child("w:body") else { return Err(OpenError::NotDocx) };

    let mut docx = Docx {
        bytes,
        read_only: None,
        tracking: tracks_changes(&settings),
        next_rev: highest_id(&src) + 1,
        main: main.clone(),
        head: format!("{bom}{}", &src[..body.inner_start]),
        tail: String::new(),
        order: Vec::new(),
        stored: HashMap::new(),
        extras: Vec::new(),
        styles: styles.clone(),
        numbering: numbering.clone(),
        rels: rels.clone(),
        next_id: 1,
        comments: comments::Comments::default(),
        links: Vec::new(),
        notes: notes.clone(),
        margins: margins.clone(),
        settleable: Default::default(),
        fields: Vec::new(),
        originals: HashMap::new(),
        from_note: false,
    };
    let mut blocks: Vec<Block> = Vec::new();
    // the last sectPr and whatever follows it stay with the end of the file
    let final_sect = body.kids.iter().rposition(|k| matches!(k, Node::El(e) if e.name == "w:sectPr"));
    let tail_from = final_sect
        .map(|i| if let Node::El(e) = &body.kids[i] { e.start } else { body.inner_end })
        .unwrap_or(body.inner_end);
    let mut lead = String::new();
    // a table of contents Word wrote as a bare field runs over several paragraphs: they are read as one block
    let mut within: Option<usize> = None;
    for (i, kid) in body.kids.iter().enumerate() {
        if final_sect.is_some_and(|f| i >= f) {
            break;
        }
        if within.is_some_and(|last| i <= last) {
            continue;
        }
        if let Some((last, paras)) = toc_field(&body.kids, i, final_sect.unwrap_or(body.kids.len()), &src) {
            if let Some(block) = reader.toc(&paras, docx.next_id) {
                let id = docx.next_id;
                docx.next_id += 1;
                let (Node::El(first), Node::El(end)) = (&body.kids[i], &body.kids[last]) else { unreachable!() };
                let stored = Stored {
                    raw: src[first.start..end.end].to_string(),
                    lead: std::mem::take(&mut lead),
                    model: Some(write::clean(&block)),
                    p_attrs: String::new(),
                    anchors: Vec::new(),
                    marks: Vec::new(),
                    is_locked: false,
                };
                docx.order.push(id);
                docx.stored.insert(id, stored);
                blocks.push(block);
                within = Some(last);
                continue;
            }
        }
        let Node::El(el) = kid else {
            let (a, b) = match kid {
                Node::Text(a, b) | Node::Other(a, b) => (*a, *b),
                Node::El(_) => unreachable!(),
            };
            lead.push_str(&src[a..b]);
            continue;
        };
        if is_quiet_body(&el.name) {
            lead.push_str(el.raw(&src));
            continue;
        }
        let id = docx.next_id;
        docx.next_id += 1;
        let (block, stored) = reader.block(el, id, std::mem::take(&mut lead));
        docx.order.push(id);
        docx.stored.insert(id, stored);
        blocks.push(block);
    }
    docx.tail = format!("{lead}{}", &src[tail_from..]);
    settle_lists(&mut blocks, &mut docx.stored);
    docx.extras = reader.extras.clone();
    docx.links = reader.links.clone();
    docx.fields = reader.fields.clone();
    docx.notes.refs = reader.note_refs.clone();
    docx.settleable = blocks
        .iter()
        .filter_map(|b| match b {
            Block::Locked { id, accepted, rejected, .. } if accepted.is_some() || rejected.is_some() => Some(*id),
            _ => None,
        })
        .collect();
    let shown = comments::read(&mut docx, &mut blocks, &root, &src);
    // only a block that can't be edited counts: bookmarks, permission ranges, proofing marks and page-break runs have no
    // width, are written back where they stood, and leave their paragraph editable. A paragraph of tracked changes that
    // can be accepted or rejected here doesn't count either: it is shown marked as a revision, and settling it makes it
    // an ordinary paragraph
    let has_locked = docx.stored.iter().any(|(id, s)| s.is_locked && !docx.settleable.contains(id));

    // the promise itself, checked: nothing edited means the same bytes
    if write::same_as_read(&docx, &whole).is_none() && read_only.is_none() {
        read_only = Some("rebuild".into());
    }
    docx.read_only = read_only.clone();
    let extras = docx.extras.clone();
    let next_comment = docx.comments.next_id();
    let next_note = docx.notes.next_id();
    let base_sz = styles.base_sz.unwrap_or(WORD_DEFAULT_SZ);
    let body_font = styles.body_font.clone();
    let drawn_font = drawn_font(&settings, body_font.as_ref());
    let (header, footer) = (Some(margins.header()), Some(margins.footer()));
    let opened = Opened {
        header,
        footer,
        blocks,
        extras,
        read_only,
        has_locked,
        tracking: docx.tracking,
        source: None,
        comments: shown,
        next_comment,
        next_note,
        base_sz,
        body_font,
        drawn_font,
    };
    Ok((docx, opened))
}

/// A blank document, with only what a blank document needs.
pub fn blank() -> Result<(Docx, Opened), String> {
    let bytes = write::blank_package()?;
    open(bytes).map_err(|_| "blank package".to_string())
}

/// A blank document whose body text is set in `font`, whichever of its two fonts it names. Word finds them as the
/// document's default fonts; the document variable `BODY_FONT_DRAWN` says they were chosen, and Word keeps it.
pub fn blank_in(font: &Font) -> Result<(Docx, Opened), String> {
    let bytes = write::blank_package_in(font)?;
    open(bytes).map_err(|_| "blank package".to_string())
}

/// A blank document in the article view's look: its sizes and spacing, links that are only underlined.
pub(crate) fn blank_note() -> Result<(Docx, Opened), String> {
    let (mut docx, opened) = open(write::note_package()?).map_err(|_| "blank package".to_string())?;
    docx.from_note = true;
    Ok((docx, opened))
}

/// The document variable of a document made in a chosen font: `latin`, `east` or `both`, the fonts that were chosen.
pub(crate) const BODY_FONT_DRAWN: &str = "DotAnyBodyFont";

/// The body fonts the document was made in, if it says so.
fn drawn_font(settings: &str, body: Option<&Font>) -> Option<Font> {
    if !settings.contains(BODY_FONT_DRAWN) {
        return None;
    }
    let root = xml::parse(settings)?;
    let var = root
        .child("w:docVars")?
        .els()
        .find(|v| v.name == "w:docVar" && v.attr("w:name").as_deref() == Some(BODY_FONT_DRAWN))?
        .attr("w:val")?;
    let body = body?;
    let font = Font {
        latin: body.latin.clone().filter(|_| var == "latin" || var == "both"),
        east: body.east.clone().filter(|_| var == "east" || var == "both"),
    };
    (!font.is_empty()).then_some(font)
}

/// A part as text, without the byte-order mark some producers put first.
fn text_part(bytes: &[u8], name: &str) -> Option<String> {
    package::read_part(bytes, name)
        .and_then(|b| String::from_utf8(b).ok())
        .map(|s| s.trim_start_matches('\u{feff}').to_string())
}

fn main_part(bytes: &[u8]) -> Option<String> {
    let rels = text_part(bytes, "_rels/.rels")?;
    let root = xml::parse(&rels)?;
    let main = root.els().find(|r| r.attr("Type").is_some_and(|t| t.ends_with("/officeDocument")))?;
    Some(main.attr("Target")?.trim_start_matches('/').to_string())
}

/// Whether Word's Track Changes is on: `w:trackRevisions` present and not switched off.
fn tracks_changes(settings: &str) -> bool {
    let Some(at) = settings.find("<w:trackRevisions") else { return false };
    let tag = &settings[at..at + settings[at..].find('>').unwrap_or(0)];
    !["\"0\"", "\"false\"", "\"off\""].iter().any(|v| tag.contains(&format!("w:val={v}")))
}

/// The highest number any `w:id` in the part has (tracked changes, comments, bookmarks), 0 if none.
fn highest_id(src: &str) -> u64 {
    src.match_indices("w:id=\"")
        .filter_map(|(at, m)| {
            let rest = &src[at + m.len()..];
            rest[..rest.find('"').unwrap_or(0)].parse::<u64>().ok()
        })
        .max()
        .unwrap_or(0)
}

/// A tracked change as the file records it on `w:ins` or `w:del`. An empty author is no author.
pub(crate) fn rev_of(e: &El) -> Rev {
    let kind = if e.name == "w:del" { "del" } else { "ins" };
    Rev {
        kind: kind.into(),
        author: e.attr("w:author").filter(|a| !a.is_empty()),
        date: e.attr("w:date"),
        id: e.attr("w:id"),
    }
}

fn whole_file_problem(root: &El, settings: &str) -> Option<String> {
    let w = root.attr("xmlns:w");
    if w.as_deref() == Some(WML_STRICT) {
        return Some("strict".into());
    }
    if w.as_deref() != Some(WML) || root.name != "w:document" {
        return Some("prefix".into());
    }
    if let Some(at) = settings.find("<w:documentProtection") {
        let tag = &settings[at..at + settings[at..].find('>').unwrap_or(0)];
        if tag.contains("w:enforcement=\"1\"")
            || tag.contains("w:enforcement=\"true\"")
            || tag.contains("w:enforcement=\"on\"")
        {
            return Some("protected".into());
        }
    }
    None
}

fn read_styles(src: &str, theme: Option<&str>) -> Styles {
    let mut out = Styles { theme: theme.map(ThemeFonts::read).unwrap_or_default(), ..Styles::default() };
    let Some(root) = xml::parse(src) else { return out };
    out.known = true;
    let sz_in = |rpr: Option<&El>| {
        rpr.and_then(|r| r.child("w:sz")).and_then(|s| s.attr("w:val")).and_then(|v| v.parse::<u32>().ok())
    };
    let doc_default =
        sz_in(root.child("w:docDefaults").and_then(|d| d.child("w:rPrDefault")).and_then(|d| d.child("w:rPr")));
    let normal_style = root.els().find(|e| {
        e.name == "w:style"
            && e.attr("w:type").as_deref() == Some("paragraph")
            && matches!(e.attr("w:default").as_deref(), Some("1" | "true" | "on"))
    });
    let normal = normal_style.and_then(|st| sz_in(st.child("w:rPr")));
    out.base_sz = normal.or(doc_default).filter(|sz| *sz > 0);
    // body text's fonts: the default paragraph style's, each one it leaves out the document default's
    let fonts_in =
        |rpr: Option<&El>| rpr.and_then(|r| r.child("w:rFonts")).map(|f| out.theme.of(f)).unwrap_or_default();
    let default_fonts =
        fonts_in(root.child("w:docDefaults").and_then(|d| d.child("w:rPrDefault")).and_then(|d| d.child("w:rPr")));
    let normal_fonts = fonts_in(normal_style.and_then(|st| st.child("w:rPr")));
    let body =
        Font { latin: normal_fonts.latin.or(default_fonts.latin), east: normal_fonts.east.or(default_fonts.east) };
    out.body_font = (!body.is_empty()).then_some(body);
    for st in root.els().filter(|e| e.name == "w:style") {
        let Some(id) = st.attr("w:styleId") else { continue };
        let name = st.child("w:name").and_then(|n| n.attr("w:val")).unwrap_or_default().to_lowercase();
        let kind = st.attr("w:type");
        let wanted = match name.as_str() {
            "hyperlink" | "footnote reference" => kind.as_deref() == Some("character"),
            "footnote text" | "header" | "footer" | "toc heading" => kind.as_deref() == Some("paragraph"),
            _ => false,
        };
        if wanted {
            out.named.entry(name.clone()).or_insert_with(|| id.clone());
        }
        if kind.as_deref() != Some("paragraph") {
            continue;
        }
        if let Some(l) = name.strip_prefix("toc ").and_then(|n| n.parse::<u32>().ok()) {
            out.toc_of.insert(id.clone(), l);
            if l <= 3 {
                out.named.entry(name.clone()).or_insert_with(|| id.clone());
            }
        }
        let level = match name.as_str() {
            "heading 1" => Some(1),
            "heading 2" => Some(2),
            "heading 3" => Some(3),
            _ => None,
        };
        if let Some(l) = level {
            out.heading_of.insert(id.clone(), l);
            out.id_of.entry(l).or_insert(id);
        }
    }
    out
}

fn left_of(ind: &El) -> Option<i64> {
    ind.attr("w:left").or_else(|| ind.attr("w:start"))?.parse().ok()
}

fn read_numbering(src: &str) -> Numbering {
    let mut out = Numbering::default();
    let Some(root) = xml::parse(src) else { return out };
    let mut abstracts: HashMap<u32, HashMap<u32, (String, Option<i64>)>> = HashMap::new();
    for a in root.els().filter(|e| e.name == "w:abstractNum") {
        let Some(id) = a.attr("w:abstractNumId").and_then(|v| v.parse().ok()) else { continue };
        out.abstracts.push(id);
        let mut levels = HashMap::new();
        for l in a.els().filter(|e| e.name == "w:lvl") {
            let Some(il) = l.attr("w:ilvl").and_then(|v| v.parse().ok()) else { continue };
            let fmt = l.child("w:numFmt").and_then(|f| f.attr("w:val")).unwrap_or_default();
            let kind = if fmt == "bullet" { "bullet" } else { "ordered" };
            levels.insert(il, (kind.to_string(), l.child("w:pPr").and_then(|p| p.child("w:ind")).and_then(left_of)));
        }
        abstracts.insert(id, levels);
    }
    for n in root.els().filter(|e| e.name == "w:num") {
        let Some(id) = n.attr("w:numId").and_then(|v| v.parse().ok()) else { continue };
        out.nums.push(id);
        let Some(a) = n.child("w:abstractNumId").and_then(|e| e.attr("w:val")).and_then(|v| v.parse::<u32>().ok())
        else {
            continue;
        };
        if let Some(levels) = abstracts.get(&a) {
            for (l, (k, left)) in levels {
                out.kinds.insert((id, *l), k.clone());
                if let Some(left) = left {
                    out.lefts.insert((id, *l), *left);
                }
            }
        }
    }
    out
}

fn read_rels(src: &str) -> HashMap<String, String> {
    let mut out = HashMap::new();
    if let Some(root) = xml::parse(src) {
        for r in root.els().filter(|e| e.name == "Relationship") {
            if let (Some(id), Some(target)) = (r.attr("Id"), r.attr("Target")) {
                out.insert(id, target);
            }
        }
    }
    out
}

fn is_quiet_body(name: &str) -> bool {
    matches!(
        name,
        "w:bookmarkStart"
            | "w:bookmarkEnd"
            | "w:proofErr"
            | "w:permStart"
            | "w:permEnd"
            | "w:commentRangeStart"
            | "w:commentRangeEnd"
            | "w:moveFromRangeStart"
            | "w:moveFromRangeEnd"
            | "w:moveToRangeStart"
            | "w:moveToRangeEnd"
            | "w:customXmlInsRangeStart"
            | "w:customXmlInsRangeEnd"
            | "w:customXmlDelRangeStart"
            | "w:customXmlDelRangeEnd"
            | "w:customXmlMoveFromRangeStart"
            | "w:customXmlMoveFromRangeEnd"
            | "w:customXmlMoveToRangeStart"
            | "w:customXmlMoveToRangeEnd"
    )
}

// ---------- reading blocks ----------

pub(crate) struct Reading<'a> {
    pub(crate) src: &'a str,
    pub(crate) styles: &'a Styles,
    pub(crate) numbering: &'a Numbering,
    pub(crate) rels: &'a HashMap<String, String>,
    pub(crate) extras: Vec<String>,
    pub(crate) extra_index: HashMap<String, usize>,
    /// The links' tags met so far, with where each goes and whether its words had the link style; the same three are
    /// one entry.
    pub(crate) links: Vec<(String, String, bool)>,
    pub(crate) link_index: HashMap<(String, String, bool), usize>,
    pub(crate) notes: &'a notes::Notes,
    /// The reference run of each footnote met in a paragraph that can be edited.
    pub(crate) note_refs: HashMap<i64, String>,
    /// The simple fields met so far, exactly as the file has them; the same field twice is one entry.
    pub(crate) fields: Vec<String>,
    pub(crate) field_index: HashMap<String, usize>,
}

const DISPLAYABLE: [&str; 6] = ["png", "jpg", "jpeg", "gif", "bmp", "webp"];
/// The previews an embedded object (a ChemDraw structure, an equation from the old editor, a chart from another program)
/// keeps in the file: Windows metafiles, which a page can't draw. The program shows them where the system can turn them
/// into a bitmap (Windows' GDI), so they count as pictures there only.
const METAFILES: [&str; 2] = ["emf", "wmf"];
fn shows_picture(target: &str) -> bool {
    let ext = target.rsplit('.').next().unwrap_or("").to_lowercase();
    DISPLAYABLE.contains(&ext.as_str()) || (cfg!(windows) && METAFILES.contains(&ext.as_str()))
}

impl Reading<'_> {
    fn block(&mut self, el: &El, id: u32, lead: String) -> (Block, Stored) {
        let raw = el.raw(self.src).to_string();
        let plain = |model, p_attrs, anchors| Stored {
            raw: raw.clone(),
            lead: lead.clone(),
            model,
            p_attrs,
            anchors,
            marks: Vec::new(),
            is_locked: false,
        };
        match el.name.as_str() {
            "w:p" => {
                if let Some(image) = self.image(el, id) {
                    return (image.clone(), plain(Some(image), String::new(), Vec::new()));
                }
                if let Some((para, anchors)) = self.para(el, id) {
                    // writing it anew must read back the same, or it can't be trusted to be edited
                    if write::regenerates(&para, &anchors, self, el.attrs.as_str()) {
                        let block = Block::Para(para);
                        return (block.clone(), plain(Some(block), el.attrs.clone(), anchors));
                    }
                }
                let style = self.heading_style(el);
                if revisions::has_revisions(el) {
                    if let Some((text, revisions)) = revisions::shown(el, self.src) {
                        let accepted = self.settled(el, true, id);
                        let rejected = self.settled(el, false, id);
                        let block = Block::Locked {
                            id,
                            kind: "paragraph".into(),
                            text,
                            style,
                            rows: Vec::new(),
                            pictures: Vec::new(),
                            maths: Vec::new(),
                            revisions,
                            accepted,
                            rejected,
                            prog: None,
                            size: None,
                        };
                        return (block, Stored { is_locked: true, ..plain(None, String::new(), Vec::new()) });
                    }
                }
                let seen = Gather::new(self.src, Some(self.rels)).paragraph(el);
                // an embedded object (w:object) is shown by its preview, and kept as it is
                let kind = if !seen.text.is_empty() {
                    "paragraph"
                } else if el.has_deep("w:object") {
                    "object"
                } else if el.has_deep("w:drawing") || el.has_deep("w:pict") {
                    "picture"
                } else {
                    "paragraph"
                };
                let pictures = in_text(seen.pictures);
                let maths = maths_in(seen.maths, None);
                let prog = if kind == "object" { object::program(el, self.rels) } else { None };
                let size = if kind == "object" { object::shown_size(el) } else { None };
                let block = Block::Locked {
                    id,
                    kind: kind.into(),
                    text: seen.text,
                    style,
                    rows: Vec::new(),
                    pictures,
                    maths,
                    revisions: Vec::new(),
                    accepted: None,
                    rejected: None,
                    prog,
                    size,
                };
                (block, Stored { is_locked: true, ..plain(None, String::new(), Vec::new()) })
            }
            "w:tbl" => {
                if let Some(mut block) = self.table(el) {
                    if let Block::Table { id: slot, .. } = &mut block {
                        *slot = Some(id);
                    }
                    return (block.clone(), plain(Some(block), String::new(), Vec::new()));
                }
                let mut rows = Vec::new();
                let mut pictures = Vec::new();
                let mut maths = Vec::new();
                for (r, tr) in el.els().filter(|e| e.name == "w:tr").enumerate() {
                    let mut row = Vec::new();
                    for (c, tc) in tr.els().filter(|e| e.name == "w:tc").enumerate() {
                        let seen = Gather::new(self.src, Some(self.rels)).lines(tc);
                        pictures.extend(seen.pictures.into_iter().map(|(at, rel)| LockedPicture {
                            cell: Some([r, c]),
                            at,
                            rel,
                        }));
                        maths.extend(maths_in(seen.maths, Some([r, c])));
                        row.push(seen.text);
                    }
                    rows.push(row);
                }
                let block = Block::Locked {
                    id,
                    kind: "table".into(),
                    text: String::new(),
                    style: None,
                    rows,
                    pictures,
                    maths,
                    revisions: Vec::new(),
                    accepted: None,
                    rejected: None,
                    prog: None,
                    size: None,
                };
                (block, Stored { is_locked: true, ..plain(None, String::new(), Vec::new()) })
            }
            "w:sdt" if is_toc(el) => {
                let paras = el.child("w:sdtContent").map(|c| c.els().filter(|e| e.name == "w:p").collect::<Vec<_>>());
                let block = self.toc(&paras.unwrap_or_default(), id).unwrap_or(Block::Toc {
                    id: Some(id),
                    title: None,
                    entries: Vec::new(),
                });
                (block.clone(), plain(Some(write::clean(&block)), String::new(), Vec::new()))
            }
            _ => {
                let seen = Gather::new(self.src, Some(self.rels)).lines(el);
                let pictures = in_text(seen.pictures);
                let maths = maths_in(seen.maths, None);
                let block = Block::Locked {
                    id,
                    kind: "other".into(),
                    text: seen.text,
                    style: None,
                    rows: Vec::new(),
                    pictures,
                    maths,
                    revisions: Vec::new(),
                    accepted: None,
                    rejected: None,
                    prog: None,
                    size: None,
                };
                (block, Stored { is_locked: true, ..plain(None, String::new(), Vec::new()) })
            }
        }
    }

    /// The paragraph with its changes accepted or rejected, read as a paragraph that can be edited: none where that
    /// can't be done, or where comments or bookmarks in it would need a place the new paragraph doesn't keep.
    fn settled(&mut self, el: &El, accept: bool, id: u32) -> Option<Box<Para>> {
        let xml = revisions::resolved(el, self.src, accept)?;
        let p = xml::parse(&xml)?;
        let mut sub = Reading {
            src: &xml,
            styles: self.styles,
            numbering: self.numbering,
            rels: self.rels,
            extras: std::mem::take(&mut self.extras),
            extra_index: std::mem::take(&mut self.extra_index),
            links: std::mem::take(&mut self.links),
            link_index: std::mem::take(&mut self.link_index),
            notes: self.notes,
            note_refs: std::mem::take(&mut self.note_refs),
            fields: std::mem::take(&mut self.fields),
            field_index: std::mem::take(&mut self.field_index),
        };
        let read = sub
            .para(&p, 0)
            .filter(|(para, anchors)| anchors.is_empty() && write::regenerates(para, anchors, &sub, p.attrs.as_str()));
        self.extras = sub.extras;
        self.extra_index = sub.extra_index;
        self.links = sub.links;
        self.link_index = sub.link_index;
        self.note_refs = sub.note_refs;
        self.fields = sub.fields;
        self.field_index = sub.field_index;
        let (mut para, _) = read?;
        para.id = Some(id);
        Some(Box::new(para))
    }

    /// A table of contents' title and entries: a paragraph in a `toc N` style is an entry at level N, its page the
    /// number after its last tab; a paragraph before them with words is the title.
    /// None when a paragraph among them is neither an entry nor the title nor empty: its words would be lost.
    fn toc(&self, paras: &[&El], id: u32) -> Option<Block> {
        let mut title = None;
        let mut entries = Vec::new();
        for &p in paras {
            let words = toc_words(p, self.src);
            let style = p.child("w:pPr").and_then(|pr| pr.child("w:pStyle")).and_then(|s| s.attr("w:val"));
            match style.and_then(|s| self.styles.toc_of.get(&s)) {
                Some(level) => {
                    let (text, page) = match words.rsplit_once('\t') {
                        Some((t, n)) if n.trim().parse::<u32>().is_ok() => (t.to_string(), n.trim().parse().ok()),
                        _ => (words.clone(), None),
                    };
                    let text = text.split('\t').filter(|s| !s.is_empty()).collect::<Vec<_>>().join(" ");
                    entries.push(TocEntry { level: (*level).min(3), text, page });
                }
                None if words.trim().is_empty() => {}
                None if entries.is_empty() && title.is_none() => title = Some(words.trim().to_string()),
                None => return None,
            }
        }
        Some(Block::Toc { id: Some(id), title, entries })
    }

    fn heading_style(&self, p: &El) -> Option<String> {
        let id = p.child("w:pPr")?.child("w:pStyle")?.attr("w:val")?;
        self.styles.heading_of.get(&id).map(|l| format!("h{l}"))
    }

    /// A paragraph holding one inline picture and nothing else.
    fn image(&self, p: &El, id: u32) -> Option<Block> {
        let mut pic = None;
        for k in &p.kids {
            let Node::El(e) = k else { continue };
            match e.name.as_str() {
                "w:pPr" => {
                    if e.has_deep("w:sectPr") || e.has_deep("w:pPrChange") {
                        return None;
                    }
                }
                "w:r" => {
                    for c in e.els() {
                        match c.name.as_str() {
                            // Word puts its last page-break mark in the first run of a page, picture or not
                            "w:rPr" | "w:lastRenderedPageBreak" => {}
                            "w:drawing" if pic.is_none() => pic = Some(c),
                            _ => return None,
                        }
                    }
                }
                "w:proofErr" => {}
                _ => return None,
            }
        }
        let drawing = pic?;
        let inline = drawing.child("wp:inline")?;
        let rel = find_attr(inline, "a:blip", "r:embed")?;
        let target = self.rels.get(&rel)?;
        let ext = target.rsplit('.').next().unwrap_or("").to_lowercase();
        if !DISPLAYABLE.contains(&ext.as_str()) {
            return None;
        }
        let alt =
            inline.child("wp:docPr").and_then(|d| d.attr("descr").or_else(|| d.attr("title"))).unwrap_or_default();
        Some(Block::Image { id: Some(id), rel: Some(rel), src: None, alt, width: None, height: None })
    }

    fn extra_id(&mut self, raw: String) -> Option<usize> {
        if raw.is_empty() {
            return None;
        }
        if let Some(i) = self.extra_index.get(&raw) {
            return Some(*i);
        }
        let i = self.extras.len();
        self.extras.push(raw.clone());
        self.extra_index.insert(raw, i);
        Some(i)
    }

    /// A run's look. In a link, the file's link style is the link's own and goes with it: words taken out of the link
    /// lose it, and words linked here get it.
    /// Also says whether the link style was taken off.
    fn run_props(&mut self, rpr: Option<&El>, in_link: bool) -> Option<(Run, bool)> {
        let mut run = Run::default();
        let link_style = self.styles.named.get("hyperlink");
        let mut styled = false;
        let Some(rpr) = rpr else { return Some((run, false)) };
        let mut extra = String::new();
        for k in &rpr.kids {
            let Node::El(e) = k else { continue };
            let val = e.attr("w:val");
            let on = !matches!(val.as_deref(), Some("0") | Some("false") | Some("off"));
            match e.name.as_str() {
                "w:rPrChange" => return None,
                "w:b" if on => run.b = true,
                "w:i" if on => run.i = true,
                "w:u"
                    if val.as_deref() == Some("single")
                        && e.attr("w:color").is_none()
                        && e.attr("w:themeColor").is_none() =>
                {
                    run.u = true
                }
                "w:strike" if on => run.s = true,
                "w:vertAlign" if matches!(val.as_deref(), Some("superscript" | "subscript")) => run.va = val,
                "w:highlight" if val.as_deref().is_some_and(|v| HIGHLIGHTS.contains(&v)) => run.hl = val,
                // only one written exactly as it is written back, so none loses a thing it says
                "w:shd" if e.attr("w:fill").is_some_and(|f| shading(&f) == e.raw(self.src)) => {
                    run.shd = e.attr("w:fill")
                }
                "w:sz" if val.as_deref().and_then(|v| v.parse::<u32>().ok()).is_some() => {
                    run.sz = val.and_then(|v| v.parse().ok())
                }
                "w:color" if e.attr("w:themeColor").is_none() && val.as_deref().is_some_and(|v| v != "auto") => {
                    run.color = val
                }
                "w:rStyle" if in_link && link_style.is_some() && val.as_ref() == link_style => styled = true,
                "w:rFonts" => {
                    run.font = Some(self.styles.theme.of(e)).filter(|f| !f.is_empty());
                    extra.push_str(e.raw(self.src))
                }
                _ => extra.push_str(e.raw(self.src)),
            }
        }
        run.extra = self.extra_id(extra);
        Some((run, styled))
    }

    fn para_props(&mut self, ppr: Option<&El>) -> Option<Para> {
        let mut para = Para::default();
        let Some(ppr) = ppr else { return Some(para) };
        let mut extra = String::new();
        for k in &ppr.kids {
            let Node::El(e) = k else { continue };
            let val = e.attr("w:val");
            match e.name.as_str() {
                "w:sectPr" | "w:pPrChange" => return None,
                // the paragraph's end put in or taken out: the change is read, the mark's other properties kept
                "w:rPr" if e.els().any(|c| c.name == "w:ins" || c.name == "w:del") => {
                    if e.kids.iter().any(|k| matches!(k, Node::Other(..))) {
                        return None;
                    }
                    let mut rest = String::new();
                    for c in e.els() {
                        if (c.name == "w:ins" || c.name == "w:del") && para.mark.is_none() {
                            para.mark = Some(rev_of(c));
                        } else {
                            rest.push_str(c.raw(self.src));
                        }
                    }
                    if !rest.is_empty() || !e.attrs.trim().is_empty() {
                        extra.push_str(&format!("<w:rPr{}>{rest}</w:rPr>", e.attrs));
                    }
                }
                "w:pStyle" => match val.as_deref().and_then(|v| self.styles.heading_of.get(v)) {
                    Some(l) => para.style = Some(format!("h{l}")),
                    None => extra.push_str(e.raw(self.src)),
                },
                "w:jc" => match val.as_deref() {
                    Some("center") => para.align = Some("center".into()),
                    Some("right") => para.align = Some("right".into()),
                    Some("both") => para.align = Some("justify".into()),
                    _ => extra.push_str(e.raw(self.src)),
                },
                "w:spacing" => {
                    let rule = e.attr("w:lineRule");
                    match (e.attr("w:line").and_then(|v| v.parse::<u32>().ok()), rule.as_deref()) {
                        (Some(line), Some("auto")) => {
                            para.line = Some(line);
                            // before and after stay as they were
                            let rest = xml_attrs_without(&e.attrs, &["w:line", "w:lineRule"]);
                            if !rest.trim().is_empty() {
                                extra.push_str(&format!("<w:spacing{rest}/>"));
                            }
                        }
                        _ => extra.push_str(e.raw(self.src)),
                    }
                }
                "w:numPr" => {
                    let num = e.child("w:numId").and_then(|n| n.attr("w:val")).and_then(|v| v.parse::<u32>().ok());
                    let level = e
                        .child("w:ilvl")
                        .and_then(|n| n.attr("w:val"))
                        .and_then(|v| v.parse::<u32>().ok())
                        .unwrap_or(0);
                    match num.and_then(|n| self.numbering.kinds.get(&(n, level)).map(|k| (n, k))) {
                        Some((n, k)) if e.els().all(|c| c.name == "w:numId" || c.name == "w:ilvl") => {
                            para.list = Some(ListRef { kind: k.clone(), level, num: Some(n), new: None, start: None })
                        }
                        _ => extra.push_str(e.raw(self.src)),
                    }
                }
                _ => extra.push_str(e.raw(self.src)),
            }
        }
        if let Some(ListRef { num: Some(n), level, .. }) = &para.list {
            let own = ppr.child("w:ind").and_then(left_of);
            let list = self.numbering.lefts.get(&(*n, *level));
            para.inset = own.zip(list).and_then(|(own, list)| u32::try_from(own - list).ok()).filter(|by| *by > 0);
        }
        para.ppr = extra;
        Some(para)
    }

    /// The paragraph, and what in it has no width. None if it holds anything else.
    pub(crate) fn para(&mut self, p: &El, id: u32) -> Option<(Para, Vec<(usize, String)>)> {
        if p.kids.iter().any(|k| matches!(k, Node::Other(..))) {
            return None;
        }
        let mut para = self.para_props(p.child("w:pPr"))?;
        para.id = Some(id);
        let mut anchors = Vec::new();
        let mut offset = 0usize;
        let mut i = 0usize;
        while i < p.kids.len() {
            let k = &p.kids[i];
            i += 1;
            let Node::El(e) = k else { continue };
            if e.name == "w:r" && begins_field(e) {
                // the field from the run that begins it to the run that ends it, whatever lies between
                let (last, text) = simple_field(&p.kids[i - 1..], self.src)?;
                let Node::El(end) = &p.kids[i - 1 + last] else { return None };
                let tag = self.field_entry(&self.src[e.start..end.end]);
                para.runs.push(Run { t: MATH_CHAR.to_string(), field: Some(Field { tag, text }), ..Run::default() });
                offset += 1;
                i += last;
                continue;
            }
            match e.name.as_str() {
                "w:pPr" | "w:proofErr" => {}
                "m:oMath" | "m:oMathPara" => {
                    let raw = e.raw(self.src).to_string();
                    let display = e.name == "m:oMathPara";
                    let (src, exact) = math::linear(e, self.src);
                    let mathml = math::mathml(e, self.src, display);
                    para.runs.push(Run {
                        t: MATH_CHAR.to_string(),
                        math: Some(Math { omml: raw, src, mathml, display, fixed: !exact }),
                        ..Run::default()
                    });
                    offset += 1;
                }
                "w:hyperlink" => {
                    let link = link_of(e, self.src, self.rels)?;
                    if e.kids.iter().any(|k| matches!(k, Node::Other(..))) {
                        return None;
                    }
                    for c in e.els() {
                        match c.name.as_str() {
                            "w:proofErr" => {}
                            "w:r" => self.run(c, Some(&link), None, &mut para, &mut anchors, &mut offset)?,
                            "w:ins" | "w:del" => self.changed(c, Some(&link), &mut para, &mut anchors, &mut offset)?,
                            name if is_anchor(name) => anchors.push((offset, c.raw(self.src).to_string())),
                            _ => return None,
                        }
                    }
                }
                "w:fldSimple" => {
                    let text = simple_field_el(e, self.src)?;
                    let tag = self.field_entry(e.raw(self.src));
                    para.runs.push(Run {
                        t: MATH_CHAR.to_string(),
                        field: Some(Field { tag, text }),
                        ..Run::default()
                    });
                    offset += 1;
                }
                "w:r" => self.run(e, None, None, &mut para, &mut anchors, &mut offset)?,
                "w:ins" | "w:del" => self.changed(e, None, &mut para, &mut anchors, &mut offset)?,
                name if is_anchor(name) => anchors.push((offset, e.raw(self.src).to_string())),
                _ => return None,
            }
        }
        Some((para, anchors))
    }

    /// The runs of one tracked change (`w:ins`, `w:del`): words, and marks with no width among them. Anything else in
    /// it (a field, a footnote, a moved range, a picture) leaves the paragraph locked.
    fn changed(
        &mut self,
        e: &El,
        link: Option<&(String, String)>,
        para: &mut Para,
        anchors: &mut Vec<(usize, String)>,
        offset: &mut usize,
    ) -> Option<()> {
        if e.kids.iter().any(|k| matches!(k, Node::Other(..))) {
            return None;
        }
        let rev = rev_of(e);
        for c in e.els() {
            match c.name.as_str() {
                "w:proofErr" => {}
                "w:r" => self.run(c, link, Some(&rev), para, anchors, offset)?,
                name if is_anchor(name) => anchors.push((*offset, c.raw(self.src).to_string())),
                _ => return None,
            }
        }
        Some(())
    }

    /// A field's entry in the table of fields (`Docx::fields`).
    fn field_entry(&mut self, raw: &str) -> usize {
        if let Some(i) = self.field_index.get(raw) {
            return *i;
        }
        let i = self.fields.len();
        self.fields.push(raw.to_string());
        self.field_index.insert(raw.to_string(), i);
        i
    }

    /// A link's entry in the table of links (`Docx::links`).
    fn link_entry(&mut self, tag: &str, href: &str, styled: bool) -> usize {
        let key = (tag.to_string(), href.to_string(), styled);
        if let Some(i) = self.link_index.get(&key) {
            return *i;
        }
        let i = self.links.len();
        self.links.push(key.clone());
        self.link_index.insert(key, i);
        i
    }

    /// One run: words, a mark with no width (kept in `anchors`), or a footnote's number.
    fn run(
        &mut self,
        e: &El,
        link: Option<&(String, String)>,
        rev: Option<&Rev>,
        para: &mut Para,
        anchors: &mut Vec<(usize, String)>,
        offset: &mut usize,
    ) -> Option<()> {
        if let Some(note) = self.note(e) {
            // a footnote's number inside a link would be a link too, which the editor doesn't make; one put in or
            // taken out as a tracked change stays as the file has it
            if link.is_some() || rev.is_some() {
                return None;
            }
            para.runs.push(Run { t: MATH_CHAR.to_string(), note: Some(note), ..Run::default() });
            *offset += 1;
            return Some(());
        }
        let rpr = e.child("w:rPr");
        let (mut run, styled) = self.run_props(rpr, link.is_some())?;
        if let Some((tag, href)) = link {
            run.link = Some(Link { href: href.clone(), tag: Some(self.link_entry(tag, href, styled)) });
        }
        run.rev = rev.cloned();
        // words taken out are `w:delText`, words anywhere else `w:t`
        let (words_tag, gone_tag) =
            if run.rev.as_ref().is_some_and(|r| r.kind == "del") { ("w:delText", "w:t") } else { ("w:t", "w:delText") };
        let mut quiet_run = false;
        for c in &e.kids {
            let Node::El(c) = c else {
                if matches!(c, Node::Other(..)) {
                    return None;
                }
                continue;
            };
            match c.name.as_str() {
                "w:rPr" | "w:lastRenderedPageBreak" => {}
                name if name == gone_tag => return None,
                name if name == words_tag => {
                    if c.kids.iter().any(|k| !matches!(k, Node::Text(..))) {
                        return None;
                    }
                    let words = c.text(self.src);
                    if words.contains(['\n', '\t', '\r', MATH_CHAR]) {
                        return None;
                    }
                    run.t.push_str(&words);
                }
                "w:tab" => run.t.push('\t'),
                "w:cr" => run.t.push('\n'),
                "w:br" if c.attr("w:type").is_none_or(|v| v == "textWrapping") && c.attr("w:clear").is_none() => {
                    run.t.push('\n')
                }
                // a page break put in or taken out would be written back as an ordinary one
                "w:br" if rev.is_none() => quiet_run = true,
                "w:commentReference" => quiet_run = true,
                _ => return None,
            }
        }
        if quiet_run {
            // a page break or comment mark on its own run keeps its place; mixed with words it can't be split safely
            if !run.t.is_empty() {
                return None;
            }
            anchors.push((*offset, e.raw(self.src).to_string()));
            return Some(());
        }
        *offset += run.t.chars().count();
        if run.t.is_empty() {
            return Some(());
        }
        match para.runs.last_mut() {
            Some(last) if same_look(last, &run) => last.t.push_str(&run.t),
            _ => para.runs.push(run),
        }
        Some(())
    }

    /// A run that is a footnote's number and nothing else, for a footnote the file has. Word's own numbering only: a
    /// footnote marked with a sign of its own (`customMarkFollows`) stays as the file has it.
    fn note(&mut self, e: &El) -> Option<Note> {
        let mut found = None;
        for c in e.els() {
            match c.name.as_str() {
                "w:rPr" | "w:lastRenderedPageBreak" => {}
                "w:footnoteReference" if found.is_none() => found = Some(c),
                _ => return None,
            }
        }
        let r = found?;
        if r.attr("w:customMarkFollows").is_some() {
            return None;
        }
        let id = r.attr("w:id")?.parse::<i64>().ok()?;
        let entry = self.notes.entries.get(&id)?;
        self.note_refs.insert(id, e.raw(self.src).to_string());
        Some(Note { id, text: entry.text.clone(), fixed: !entry.editable })
    }

    /// A table the editor can hold: every row as wide as the others once each cell counts the grid columns it spans,
    /// and every cell that continues one above (`vMerge`) sitting right under it, as wide as it is. Anything else in
    /// the table's structure (cells merged the old way with `hMerge`, tracked changes to cells or rows) keeps it locked.
    fn table(&mut self, t: &El) -> Option<Block> {
        self.table_in(t, 0)
    }

    /// `depth` counts the tables around this one; a table nested deeper than any form needs stays locked.
    fn table_in(&mut self, t: &El, depth: u32) -> Option<Block> {
        if depth > DEEPEST_TABLE {
            return None;
        }
        let mut rows: Vec<Row> = Vec::new();
        let mut tblpr = String::new();
        let mut grid = String::new();
        let mut width = None;
        // by grid column: the cell going down from there, as (row, cell, columns it spans)
        let mut down: HashMap<usize, (usize, usize, u32)> = HashMap::new();
        // rows that start further right (`gridBefore`) and cells merged down: the editor places cells by the rows above,
        // Word by the grid, and with both the two can disagree
        let (mut shifted, mut merged_down) = (false, false);
        for k in &t.kids {
            let Node::El(e) = k else {
                if matches!(k, Node::Other(..)) {
                    return None;
                }
                continue;
            };
            match e.name.as_str() {
                "w:tblPr" => tblpr = e.inner(self.src).to_string(),
                "w:tblGrid" => grid = e.raw(self.src).to_string(),
                "w:tr" => {
                    let mut cells = Vec::new();
                    let mut trpr = String::new();
                    let mut prex = String::new();
                    // where the row's first cell starts in the grid, and how many grid columns its cells cover
                    let mut col = 0usize;
                    let mut covered = 0usize;
                    for c in e.els() {
                        match c.name.as_str() {
                            "w:tblPrEx" => {
                                if c.has_deep("w:tblPrExChange") {
                                    return None;
                                }
                                prex = c.inner(self.src).to_string();
                            }
                            "w:trPr" => {
                                if c.has_deep("w:ins") || c.has_deep("w:del") || c.has_deep("w:trPrChange") {
                                    return None;
                                }
                                trpr = c.inner(self.src).to_string();
                                col = grid_before(c);
                                shifted |= col > 0;
                            }
                            "w:tc" => {
                                let props = c.child("w:tcPr");
                                let span = props.map_or(Some(1), grid_span)?;
                                match props.map_or(Merge::None, vertical) {
                                    Merge::Continue => {
                                        if props.is_some_and(|p| {
                                            p.has_deep("w:tcPrChange")
                                                || p.has_deep("w:cellIns")
                                                || p.has_deep("w:cellDel")
                                                || p.child("w:hMerge").is_some()
                                        }) {
                                            return None;
                                        }
                                        let (r, i, w) = *down.get(&col)?;
                                        if w != span {
                                            return None;
                                        }
                                        let above = &mut rows[r].cells[i];
                                        above.rowspan += 1;
                                        above.below.push(c.raw(self.src).to_string());
                                        merged_down = true;
                                    }
                                    merge => {
                                        let mut cell = self.cell(c, depth)?;
                                        cell.colspan = span;
                                        for g in col..col + span as usize {
                                            down.remove(&g);
                                        }
                                        if merge == Merge::Restart {
                                            down.insert(col, (rows.len(), cells.len(), span));
                                        }
                                        cells.push(cell);
                                    }
                                }
                                col += span as usize;
                                covered += span as usize;
                            }
                            _ => return None,
                        }
                    }
                    // a row may be all cells continuing ones above; it still has its place
                    if width.is_some_and(|w| w != covered) || covered == 0 {
                        return None;
                    }
                    width = Some(covered);
                    rows.push(Row { cells, trpr, prex });
                }
                _ => return None,
            }
        }
        if rows.is_empty() || shifted && merged_down {
            return None;
        }
        let first_is_head = rows[0].trpr.contains("<w:tblHeader") || tblpr.contains("w:firstRow=\"1\"");
        if first_is_head {
            for c in &mut rows[0].cells {
                c.head = true;
            }
        }
        Some(Block::Table { id: None, rows, tblpr, grid })
    }

    fn cell(&mut self, c: &El, depth: u32) -> Option<Cell> {
        let mut paras = Vec::new();
        let mut tables = Vec::new();
        let mut tcpr = String::new();
        for k in &c.kids {
            let Node::El(e) = k else {
                if matches!(k, Node::Other(..)) {
                    return None;
                }
                continue;
            };
            match e.name.as_str() {
                "w:tcPr" => {
                    if e.child("w:hMerge").is_some()
                        || e.has_deep("w:tcPrChange")
                        || e.has_deep("w:cellIns")
                        || e.has_deep("w:cellDel")
                    {
                        return None;
                    }
                    tcpr = e.inner(self.src).to_string();
                }
                "w:p" => {
                    let (mut para, anchors) = self.para(e, 0)?;
                    if !anchors.is_empty() {
                        return None;
                    }
                    para.id = None;
                    paras.push(para);
                }
                "w:tbl" => {
                    let Block::Table { rows, tblpr, grid, .. } = self.table_in(e, depth + 1)? else { return None };
                    tables.push(Inner { at: paras.len(), rows, tblpr, grid });
                }
                _ => return None,
            }
        }
        if paras.is_empty() && tables.is_empty() {
            return None;
        }
        Some(Cell { paras, tcpr, tables, ..Cell::default() })
    }
}

/// How a cell takes part in a merge down its column.
#[derive(Clone, Copy, PartialEq, Debug)]
pub(crate) enum Merge {
    None,
    Restart,
    Continue,
}

/// `w:vMerge` with "restart" starts a merged cell; without a value, or with "continue", the cell is covered by the one
/// above.
pub(crate) fn vertical(tcpr: &El) -> Merge {
    match tcpr.child("w:vMerge") {
        None => Merge::None,
        Some(v) => match v.attr("w:val").as_deref() {
            Some("restart") => Merge::Restart,
            _ => Merge::Continue,
        },
    }
}

/// The grid columns a cell covers; a span that isn't a sensible number makes the table one the editor can't hold.
pub(crate) fn grid_span(tcpr: &El) -> Option<u32> {
    match tcpr.child("w:gridSpan") {
        None => Some(1),
        Some(g) => g.attr("w:val")?.trim().parse::<u32>().ok().filter(|n| (1..=1000).contains(n)),
    }
}

/// The grid columns a row leaves empty before its first cell.
pub(crate) fn grid_before(trpr: &El) -> usize {
    trpr.child("w:gridBefore").and_then(|g| g.attr("w:val")).and_then(|v| v.trim().parse().ok()).unwrap_or(0)
}

/// The editor nests lists by level: a run of paragraphs that jumps levels stays plain paragraphs with its numbering untouched,
/// and so do list paragraphs inside table cells.
fn settle_lists(blocks: &mut [Block], stored: &mut HashMap<u32, Stored>) {
    let unlist = |p: &mut Para| {
        if let Some(l) = p.list.take() {
            let num = l.num.unwrap_or(0);
            p.ppr = format!("<w:numPr><w:ilvl w:val=\"{}\"/><w:numId w:val=\"{num}\"/></w:numPr>{}", l.level, p.ppr);
        }
    };
    // a numbered heading is a heading: its numbering stays, unread
    for b in blocks.iter_mut() {
        if let Block::Para(p) = b {
            if p.style.is_some() && p.list.is_some() {
                unlist(p);
                if let Some(s) = p.id.and_then(|id| stored.get_mut(&id)) {
                    s.model = Some(Block::Para(p.clone()));
                }
            }
        }
    }
    let mut i = 0;
    while i < blocks.len() {
        let is_list = |b: &Block| matches!(b, Block::Para(Para { list: Some(_), .. }));
        if !is_list(&blocks[i]) {
            if let Block::Table { rows, .. } = &mut blocks[i] {
                each_cell(rows, &mut |c| c.paras.iter_mut().for_each(&unlist));
            }
            if let Block::Table { id: Some(id), .. } = &blocks[i] {
                if let Some(s) = stored.get_mut(id) {
                    s.model = Some(blocks[i].clone());
                }
            }
            i += 1;
            continue;
        }
        let mut end = i;
        let mut regular = true;
        let mut prev: i64 = -1;
        while end < blocks.len() && is_list(&blocks[end]) {
            if let Block::Para(Para { list: Some(l), .. }) = &blocks[end] {
                if l.level as i64 > prev + 1 {
                    regular = false;
                }
                prev = l.level as i64;
            }
            end += 1;
        }
        if !regular {
            for b in &mut blocks[i..end] {
                if let Block::Para(p) = b {
                    unlist(p);
                    if let Some(s) = p.id.and_then(|id| stored.get_mut(&id)) {
                        s.model = Some(Block::Para(p.clone()));
                    }
                }
            }
        }
        i = end;
    }
}

pub(crate) fn para_text(p: &Para) -> String {
    p.runs.iter().map(|r| r.t.as_str()).collect()
}

/// Marks with no width of their own, kept at their place in an edited paragraph's words.
fn is_anchor(name: &str) -> bool {
    matches!(
        name,
        "w:bookmarkStart" | "w:bookmarkEnd" | "w:commentRangeStart" | "w:commentRangeEnd" | "w:permStart" | "w:permEnd"
    )
}

fn same_look(a: &Run, b: &Run) -> bool {
    a.math.is_none()
        && b.math.is_none()
        && a.note.is_none()
        && b.note.is_none()
        && a.field.is_none()
        && b.field.is_none()
        && a.link == b.link
        && a.font == b.font
        && a.b == b.b
        && a.i == b.i
        && a.u == b.u
        && a.sz == b.sz
        && a.color == b.color
        && a.extra == b.extra
        && a.s == b.s
        && a.va == b.va
        && a.hl == b.hl
        && a.shd == b.shd
        && a.rev == b.rev
}

/// A plain colour behind a run's words, or nothing where it is no colour.
pub(crate) fn shading(fill: &str) -> String {
    if fill.len() != 6 || !fill.bytes().all(|b| b.is_ascii_hexdigit()) {
        return String::new();
    }
    format!("<w:shd w:val=\"clear\" w:color=\"auto\" w:fill=\"{fill}\"/>")
}

/// The highlighter colours Word has (`ST_HighlightColor`), `none` left out.
pub const HIGHLIGHTS: [&str; 16] = [
    "yellow",
    "green",
    "cyan",
    "magenta",
    "blue",
    "red",
    "darkBlue",
    "darkCyan",
    "darkGreen",
    "darkMagenta",
    "darkRed",
    "darkYellow",
    "darkGray",
    "lightGray",
    "black",
    "white",
];

/// The fields an editable paragraph may hold, by the word their code starts with. Each only shows something Word works
/// out (a number, a page, a heading's words), so keeping it whole and its result as it was loses nothing.
const SIMPLE_FIELDS: [&str; 6] = ["REF", "PAGEREF", "SEQ", "PAGE", "NUMPAGES", "STYLEREF"];

fn is_simple_code(code: &str) -> bool {
    code.split_whitespace().next().is_some_and(|w| SIMPLE_FIELDS.iter().any(|k| w.eq_ignore_ascii_case(k)))
}

/// What a run of a field holds, besides its look.
enum FieldPiece {
    Begin,
    Code(String),
    Separate,
    End,
    Result(String),
}

fn field_piece(r: &El, src: &str) -> Option<FieldPiece> {
    let mut piece: Option<FieldPiece> = None;
    for k in &r.kids {
        let c = match k {
            Node::El(c) => c,
            Node::Text(..) => continue,
            Node::Other(..) => return None,
        };
        let next = match c.name.as_str() {
            "w:rPr" | "w:lastRenderedPageBreak" => continue,
            // a form field's data, or anything else inside the mark, is more than this keeps track of
            "w:fldChar" if !c.kids.iter().any(|k| matches!(k, Node::El(_))) => {
                match c.attr("w:fldCharType").as_deref() {
                    Some("begin") => FieldPiece::Begin,
                    Some("separate") => FieldPiece::Separate,
                    Some("end") => FieldPiece::End,
                    _ => return None,
                }
            }
            "w:instrText" => FieldPiece::Code(c.text(src)),
            "w:t" if c.kids.iter().all(|k| matches!(k, Node::Text(..))) => FieldPiece::Result(c.text(src)),
            "w:tab" => FieldPiece::Result("\t".into()),
            _ => return None,
        };
        piece = match (piece, next) {
            (None, n) => Some(n),
            (Some(FieldPiece::Code(a)), FieldPiece::Code(b)) => Some(FieldPiece::Code(a + &b)),
            (Some(FieldPiece::Result(a)), FieldPiece::Result(b)) => Some(FieldPiece::Result(a + &b)),
            _ => return None,
        };
    }
    // a run with nothing in it but its look adds nothing
    Some(piece.unwrap_or(FieldPiece::Result(String::new())))
}

fn begins_field(r: &El) -> bool {
    r.els().any(|c| c.name == "w:fldChar" && c.attr("w:fldCharType").as_deref() == Some("begin"))
}

/// A simple field starting at the first of `kids` (a run that begins it): how many nodes after that one its end run is,
/// and its result. None for any field this can't keep whole: one that goes on into another paragraph, holds another
/// field, has a code it doesn't know, or holds anything but its runs and bookmarks.
fn simple_field(kids: &[Node], src: &str) -> Option<(usize, String)> {
    let mut code = String::new();
    let mut result = String::new();
    // 0: the code, 1: the result
    let mut stage = 0;
    for (n, k) in kids.iter().enumerate() {
        let e = match k {
            Node::El(e) => e,
            Node::Text(..) => continue,
            Node::Other(..) => return None,
        };
        match e.name.as_str() {
            "w:proofErr" | "w:bookmarkStart" | "w:bookmarkEnd" if n > 0 => continue,
            "w:r" => {}
            _ => return None,
        }
        match (field_piece(e, src)?, n) {
            (FieldPiece::Begin, 0) => {}
            (FieldPiece::Code(c), _) if stage == 0 => code.push_str(&c),
            (FieldPiece::Separate, _) if stage == 0 => stage = 1,
            (FieldPiece::Result(t), _) if stage == 1 || t.is_empty() => result.push_str(&t),
            (FieldPiece::End, _) => return is_simple_code(&code).then_some((n, result)),
            _ => return None,
        }
    }
    None
}

/// A field Word wrote in one element (`w:fldSimple`): its result, if it is a simple one and holds only plain runs.
fn simple_field_el(e: &El, src: &str) -> Option<String> {
    if !is_simple_code(&e.attr("w:instr")?) {
        return None;
    }
    let mut result = String::new();
    for k in &e.kids {
        match k {
            Node::El(c) if c.name == "w:r" => match field_piece(c, src)? {
                FieldPiece::Result(t) => result.push_str(&t),
                _ => return None,
            },
            Node::El(c) if c.name == "w:proofErr" => {}
            Node::Text(..) => {}
            _ => return None,
        }
    }
    Some(result)
}

/// A `TOC` field that starts in the paragraph at `i` and ends in a later one: the index of the paragraph it ends in, and
/// the paragraphs it covers. Anything but paragraphs on the way, or no end before `stop`, and it is not one.
fn toc_field<'a>(kids: &'a [Node], i: usize, stop: usize, src: &str) -> Option<(usize, Vec<&'a El>)> {
    let Node::El(first) = &kids[i] else { return None };
    if first.name != "w:p" || !has_toc_instr(first, src) {
        return None;
    }
    let mut depth = fld_count(first, "begin") as i64 - fld_count(first, "end") as i64;
    if depth <= 0 {
        return None;
    }
    let mut paras = vec![first];
    for (j, kid) in kids.iter().enumerate().take(stop).skip(i + 1) {
        match kid {
            Node::El(p) if p.name == "w:p" => {
                depth += fld_count(p, "begin") as i64 - fld_count(p, "end") as i64;
                paras.push(p);
                if depth <= 0 {
                    return Some((j, paras));
                }
            }
            Node::El(_) => return None,
            _ => {}
        }
    }
    None
}

fn has_toc_instr(p: &El, src: &str) -> bool {
    p.els().any(|e| match e.name.as_str() {
        "w:instrText" => e.text(src).trim_start().starts_with("TOC"),
        "w:pPr" => false,
        _ => has_toc_instr(e, src),
    })
}

fn fld_count(el: &El, kind: &str) -> usize {
    el.els()
        .map(|e| {
            if e.name == "w:fldChar" {
                usize::from(e.attr("w:fldCharType").as_deref() == Some(kind))
            } else {
                fld_count(e, kind)
            }
        })
        .sum()
}

/// Word's table of contents control: `w:docPartGallery` "Table of Contents" in its properties.
fn is_toc(sdt: &El) -> bool {
    sdt.child("w:sdtPr")
        .and_then(|p| p.child("w:docPartObj"))
        .and_then(|o| o.child("w:docPartGallery"))
        .and_then(|g| g.attr("w:val"))
        .is_some_and(|v| v == "Table of Contents")
}

/// A paragraph's words as it shows them: field instructions left out, tabs as tabs.
fn toc_words(p: &El, src: &str) -> String {
    let mut out = String::new();
    for e in p.els() {
        match e.name.as_str() {
            "w:t" => out.push_str(&e.text(src)),
            "w:tab" => out.push('\t'),
            "w:pPr" | "w:rPr" | "w:instrText" => {}
            _ => out.push_str(&toc_words(e, src)),
        }
    }
    out
}

pub(crate) fn xml_attrs_without(attrs: &str, names: &[&str]) -> String {
    let mut out = String::new();
    let mut rest = attrs;
    while let Some(eq) = rest.find('=') {
        let key = rest[..eq].trim().to_string();
        let after = rest[eq + 1..].trim_start();
        let Some(quote) = after.chars().next() else { break };
        let Some(close) = after[1..].find(quote) else { break };
        let value = &after[..close + 2];
        if !names.contains(&key.as_str()) {
            out.push_str(&format!(" {key}={value}"));
        }
        rest = &after[close + 2..];
    }
    out
}

/// Where a link goes, and its tag. A link to somewhere the file doesn't say isn't one the editor can hold.
fn link_of(e: &El, src: &str, rels: &HashMap<String, String>) -> Option<(String, String)> {
    if e.inner_start <= e.start || e.inner_start > e.end {
        return None;
    }
    let tag = src[e.start..e.inner_start].to_string();
    let anchor = e.attr("w:anchor").filter(|a| !a.is_empty());
    let href = match (e.attr("r:id"), anchor) {
        (Some(rel), anchor) => {
            let target = rels.get(&rel)?;
            match anchor {
                Some(a) => format!("{target}#{a}"),
                None => target.clone(),
            }
        }
        (None, Some(a)) => format!("#{a}"),
        (None, None) => return None,
    };
    (!href.is_empty()).then_some((tag, href))
}

fn find_attr(el: &El, name: &str, attr: &str) -> Option<String> {
    for e in el.els() {
        if e.name == name {
            if let Some(v) = e.attr(attr) {
                return Some(v);
            }
        }
        if let Some(v) = find_attr(e, name, attr) {
            return Some(v);
        }
    }
    None
}

/// What a reader sees of a paragraph. Equations among its words are spelled out as a line of text, so the sentence
/// around them reads whole; an equation standing alone keeps the empty text that says it can't be shown.
pub(crate) fn visible_text(el: &El, src: &str) -> String {
    Gather::new(src, None).paragraph(el).text
}

/// An equation found while gathering: where its spelling starts, how long it is, its MathML, and whether it stands on
/// a line of its own.
type FoundMath = (usize, usize, String, bool);

/// The words, with the pictures among them that can be shown (`rels` says which), at the characters they come after.
/// What can't be shown of a picture leaves nothing behind. Gathering for showing (with `rels`) also keeps every
/// equation, spelled out in the text and drawn over its spelling.
struct Gather<'a> {
    src: &'a str,
    rels: Option<&'a HashMap<String, String>>,
    text: String,
    /// Characters (code points) counted so far, which is where a picture found now goes.
    chars: usize,
    pictures: Vec<(usize, String)>,
    maths: Vec<FoundMath>,
}

impl<'a> Gather<'a> {
    fn new(src: &'a str, rels: Option<&'a HashMap<String, String>>) -> Self {
        Gather { src, rels, text: String::new(), chars: 0, pictures: Vec::new(), maths: Vec::new() }
    }

    fn push(&mut self, s: &str) {
        self.chars += s.chars().count();
        self.text.push_str(s);
    }

    /// One paragraph, with its equations spelled out when it has words of its own, or always when gathering for
    /// showing, which draws each equation over its spelling.
    fn paragraph(mut self, p: &El) -> Self {
        let mut words = Gather::new(self.src, None);
        words.walk(p, false);
        let with_math = !words.text.trim().is_empty();
        self.walk(p, with_math);
        self
    }

    /// Every paragraph inside, one to a line.
    fn lines(mut self, el: &El) -> Self {
        for (i, p) in all_paragraphs(el).into_iter().enumerate() {
            if i > 0 {
                self.push("\n");
            }
            self = self.paragraph(p);
        }
        self
    }

    fn walk(&mut self, el: &El, with_math: bool) {
        for e in el.els() {
            match e.name.as_str() {
                "w:t" => self.push(&e.text(self.src)),
                "w:tab" => self.push("\t"),
                "w:br" | "w:cr" => self.push("\n"),
                "w:drawing" => self.picture(e, "a:blip", "r:embed"),
                // a picture in the older (VML) way, and an embedded object's preview
                "w:pict" | "w:object" => self.picture(e, "v:imagedata", "r:id"),
                // deleted words, field codes and alternatives aren't what a reader sees
                "w:del" | "w:moveFrom" | "w:instrText" | "w:delInstrText" | "w:pPr" | "w:rPr" | "mc:Fallback" => {}
                "m:oMath" | "m:oMathPara" if with_math || self.rels.is_some() => {
                    let spelled = math_text(e, self.src);
                    if self.rels.is_some() {
                        let display = e.name == "m:oMathPara";
                        let found = (self.chars, spelled.chars().count(), math::mathml(e, self.src, display), display);
                        self.maths.push(found);
                    }
                    self.push(&spelled);
                }
                _ => self.walk(e, with_math),
            }
        }
    }

    fn picture(&mut self, drawing: &El, name: &str, attr: &str) {
        let Some(rels) = self.rels else { return };
        let mut found = Vec::new();
        all_attrs(drawing, name, attr, &mut found);
        for rel in found {
            let shown = rels.get(&rel).is_some_and(|target| shows_picture(target));
            if shown {
                self.pictures.push((self.chars, rel));
            }
        }
    }
}

fn all_attrs(el: &El, name: &str, attr: &str, out: &mut Vec<String>) {
    for e in el.els() {
        if e.name == name {
            if let Some(v) = e.attr(attr) {
                out.push(v);
            }
        }
        all_attrs(e, name, attr, out);
    }
}

fn all_paragraphs(el: &El) -> Vec<&El> {
    let mut list = Vec::new();
    for e in el.els() {
        if e.name == "w:p" {
            list.push(e);
        } else {
            list.extend(all_paragraphs(e));
        }
    }
    list
}

// ---------- equations as a line of text ----------

/// An Office Math equation written out on one line: C₆Cl₆, 10^(5.7), (a)/(b), √x. Indices that Unicode has small
/// letters for become them; the others are written with `_` and `^`, so nothing is shown at the wrong height.
fn math_text(el: &El, src: &str) -> String {
    let mut out = String::new();
    math_into(el, src, &mut out);
    out
}

fn math_into(el: &El, src: &str, out: &mut String) {
    let part = |name: &str| el.child(name).map(|e| math_text(e, src)).unwrap_or_default();
    let prop = |props: &str, name: &str| el.child(props).and_then(|p| p.child(name)).and_then(|c| c.attr("m:val"));
    match el.name.as_str() {
        "m:t" => out.push_str(&el.text(src)),
        "m:sSub" => {
            out.push_str(&part("m:e"));
            out.push_str(&index(&part("m:sub"), SUB, '_'));
        }
        "m:sSup" => {
            out.push_str(&part("m:e"));
            out.push_str(&index(&part("m:sup"), SUP, '^'));
        }
        "m:sSubSup" => {
            out.push_str(&part("m:e"));
            out.push_str(&index(&part("m:sub"), SUB, '_'));
            out.push_str(&index(&part("m:sup"), SUP, '^'));
        }
        "m:sPre" => {
            out.push_str(&index(&part("m:sub"), SUB, '_'));
            out.push_str(&index(&part("m:sup"), SUP, '^'));
            out.push_str(&part("m:e"));
        }
        "m:f" => {
            out.push_str(&grouped(&part("m:num")));
            out.push('/');
            out.push_str(&grouped(&part("m:den")));
        }
        "m:rad" => {
            let degree = part("m:deg");
            if !degree.is_empty() {
                out.push_str(&index(&degree, SUP, '^'));
            }
            out.push('√');
            out.push_str(&grouped(&part("m:e")));
        }
        "m:d" => {
            // a missing begChr or endChr means a round bracket; an empty one means none
            out.push_str(&prop("m:dPr", "m:begChr").unwrap_or_else(|| "(".into()));
            let sep = prop("m:dPr", "m:sepChr").unwrap_or_else(|| "|".into());
            let items: Vec<String> = el.els().filter(|e| e.name == "m:e").map(|e| math_text(e, src)).collect();
            out.push_str(&items.join(&sep));
            out.push_str(&prop("m:dPr", "m:endChr").unwrap_or_else(|| ")".into()));
        }
        "m:nary" => {
            out.push_str(&prop("m:naryPr", "m:chr").unwrap_or_else(|| "∫".into()));
            out.push_str(&index(&part("m:sub"), SUB, '_'));
            out.push_str(&index(&part("m:sup"), SUP, '^'));
            out.push_str(&part("m:e"));
        }
        // properties say how to draw, not what is written; w:rPr is a run's look
        name if name.ends_with("Pr") => {}
        _ => {
            for e in el.els() {
                math_into(e, src, out);
            }
        }
    }
}

const SUB: &[(char, char)] = &[
    ('0', '₀'),
    ('1', '₁'),
    ('2', '₂'),
    ('3', '₃'),
    ('4', '₄'),
    ('5', '₅'),
    ('6', '₆'),
    ('7', '₇'),
    ('8', '₈'),
    ('9', '₉'),
    ('+', '₊'),
    ('-', '₋'),
    ('−', '₋'),
    ('=', '₌'),
    ('(', '₍'),
    (')', '₎'),
];

const SUP: &[(char, char)] = &[
    ('0', '⁰'),
    ('1', '¹'),
    ('2', '²'),
    ('3', '³'),
    ('4', '⁴'),
    ('5', '⁵'),
    ('6', '⁶'),
    ('7', '⁷'),
    ('8', '⁸'),
    ('9', '⁹'),
    ('+', '⁺'),
    ('-', '⁻'),
    ('−', '⁻'),
    ('=', '⁼'),
    ('(', '⁽'),
    (')', '⁾'),
    ('n', 'ⁿ'),
    ('i', 'ⁱ'),
];

/// An index in small letters when every character has one, else after `mark`, bracketed when longer than one.
fn index(text: &str, small: &[(char, char)], mark: char) -> String {
    if text.is_empty() {
        return String::new();
    }
    let lookup = |c: char| small.iter().find(|(from, _)| *from == c).map(|(_, to)| *to);
    if let Some(all) = text.chars().map(lookup).collect::<Option<String>>() {
        return all;
    }
    format!("{mark}{}", grouped(text))
}

fn grouped(text: &str) -> String {
    if text.chars().count() > 1 { format!("({text})") } else { text.to_string() }
}

// ---------- the file's own pictures ----------

impl Docx {
    /// A picture in the file, for showing.
    pub fn media(&self, rel: &str) -> Option<(Vec<u8>, String)> {
        let target = self.rels.get(rel)?;
        let part = if let Some(abs) = target.strip_prefix('/') { abs.to_string() } else { format!("word/{target}") };
        let bytes = package::read_part(&self.bytes, &part)?;
        let ext = part.rsplit('.').next().unwrap_or("").to_lowercase();
        let mime = match ext.as_str() {
            "png" => "image/png",
            "jpg" | "jpeg" => "image/jpeg",
            "gif" => "image/gif",
            "bmp" => "image/bmp",
            "webp" => "image/webp",
            // the program turns these into a bitmap before a page sees them
            "emf" => "image/emf",
            "wmf" => "image/wmf",
            _ => "application/octet-stream",
        };
        Some((bytes, mime.to_string()))
    }
    pub fn part_names(&self) -> Vec<String> {
        package::part_names(&self.bytes).unwrap_or_default()
    }

    /// The program's own file inside a locked object (one with a `prog`) as the file has it now: for ChemDraw, its CDX.
    /// None where the block isn't such an object or its storage can't be read.
    pub fn object_data(&self, id: u32) -> Option<Vec<u8>> {
        let stored = self.stored.get(&id).filter(|s| s.is_locked)?;
        let rel = object::storage_rel(&stored.raw)?;
        object::contents(&self.part_of(&rel)?)
    }

    /// The part a relationship of the document names.
    pub(crate) fn part_of(&self, rel: &str) -> Option<Vec<u8>> {
        let target = self.rels.get(rel)?;
        let part = if let Some(abs) = target.strip_prefix('/') { abs.to_string() } else { format!("word/{target}") };
        package::read_part(&self.bytes, &part)
    }
}

/// The ProgID new objects (`Block::Object` without an id) are written under: ChemDraw's.
pub const OBJECT_PROGRAM: &str = object::CHEMDRAW;

pub fn part_names_of(bytes: &[u8]) -> Option<Vec<String>> {
    package::part_names(bytes)
}

pub fn read_part(bytes: &[u8], name: &str) -> Option<Vec<u8>> {
    package::read_part(bytes, name)
}
