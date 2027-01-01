//! Writing a PDF from what the window holds. The page sends a plan: which pages in which order (from the open file,
//! from other PDFs, from pictures, or blank), how each is turned, what was drawn or written on it, which paragraphs were
//! changed, which pages carry a redaction (sent as the page drawn as a picture), the form's values, the size asked for,
//! and the bookmarks when they were edited (`outline.rs`).
//!
//! When the pages are the file's own, in its own order, at the size it already has, the save is an incremental update:
//! the original bytes come first, untouched, and only the changed objects are appended (ISO 32000-1, 7.5.6), encrypted
//! the same way if the file was. Anything else, and always a redaction, is a new file written whole, with nothing left in
//! it that no page uses. So is a file whose cross-reference table had to be repaired to be read at all: an update can't
//! point back to a table that is wrong.
//!
//! A plan may also give the file a new open password, or none (`Lock`). That too is a new file written whole: every
//! string and stream is encrypted again, with AES-256 (security handler revision 6, ISO 32000-2, 7.6.4). Only a person
//! who could lift the file's own limits may do it: a file that limits what can be done needs its permissions password first.

use crate::embed::{self, Fonts, Style};
use crate::geom::{Mat, fmt, rgb};
use crate::{outline, shrink, textcut};
use dotany_base::limits;
use lopdf::encryption::crypt_filters::{Aes256CryptFilter, CryptFilter};
use lopdf::{
    Dictionary, Document, EncryptionState, EncryptionVersion, IncrementalDocument, Object, ObjectId, Permissions,
    Stream, StringFormat, dictionary,
};
use serde::Deserialize;
use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::sync::Arc;

#[derive(Deserialize, Clone)]
pub struct Plan {
    pub pages: Vec<PagePlan>,
    #[serde(default)]
    pub fields: Vec<FieldValue>,
    #[serde(default = "same")]
    pub size: String,
    /// the bookmarks as they are to be written; none when they weren't edited, and the file's own are kept
    #[serde(default)]
    pub outline: Option<Vec<outline::Bookmark>>,
    /// the open password the file is to have from now on; none when it keeps the one it has (or has none)
    #[serde(default)]
    pub lock: Option<Lock>,
    /// how the pages are numbered, as the window keeps it: written into the file whole, so that a file opened again has
    /// numbers that can be changed and taken off (`take_numbers`); none for a file whose pages aren't numbered
    #[serde(default)]
    pub numbers: Option<serde_json::Value>,
    /// nothing has changed since the file was opened, its page numbers included: the save is the file as it was
    #[serde(default)]
    pub as_is: bool,
}

/// A new open password: empty for a file that opens without one.
#[derive(Deserialize, Clone)]
pub struct Lock {
    #[serde(default)]
    pub password: String,
}
fn same() -> String {
    "same".into()
}

#[derive(Deserialize, Clone)]
pub struct PagePlan {
    /// the source: 0 is the open file; others were added in the pages view
    pub src: u32,
    /// the page in its source, from 1; 0 for a picture or a blank page
    #[serde(default)]
    pub n: u32,
    /// the page's size as the window shows it, before the reader's own turning
    pub w: f32,
    pub h: f32,
    /// PDF.js's viewport transform at scale 1: user space to the window's page coordinates
    #[serde(default)]
    pub vt: Vec<f32>,
    #[serde(default)]
    pub rot: i32,
    #[serde(default)]
    pub blank: bool,
    #[serde(default)]
    pub marks: Vec<Mark>,
    /// marks an earlier save put on the page (their /NM), changed or deleted since: they come out of it
    #[serde(default)]
    pub drop: Vec<String>,
    /// a page with a redaction, drawn whole as a picture (a blob's id)
    #[serde(default)]
    pub raster: Option<String>,
    /// the page's number, when the pages are numbered
    #[serde(default)]
    pub number: Option<PageNumber>,
}

/// A page's number. `x` and `y`: where its words begin and the middle of their height, in the page's coordinates;
/// `angle`: how far they are turned there, clockwise, so that they stand upright on a page turned in the window.
#[derive(Deserialize, Clone)]
pub struct PageNumber {
    /// empty for a page that carries none (a cover), where an earlier one still goes
    pub words: String,
    #[serde(default)]
    pub x: f32,
    #[serde(default)]
    pub y: f32,
    #[serde(default)]
    pub angle: f32,
    #[serde(default)]
    pub size: f32,
}

#[derive(Deserialize, Clone)]
pub struct Line {
    pub text: String,
    pub x: f32,
    /// the baseline, in the page's coordinates
    pub y: f32,
    #[serde(default)]
    pub width: f32,
    #[serde(default)]
    pub justify: bool,
}

fn thin() -> f32 {
    0.28
}
#[derive(Deserialize, Clone)]
#[serde(tag = "t")]
pub enum Mark {
    /// A mark on words. `quads`: each line of words, as its top left, top right, bottom left and bottom right the way it
    /// reads; or `rects`, their rectangles, where the words all run across the page. `strength`: how much of the colour
    /// lies on the paper, from 0 to 1; left out, as much as the window's own four colours are laid at.
    #[serde(rename = "hl")]
    Hl {
        color: String,
        #[serde(default = "thin")]
        strength: f32,
        #[serde(default)]
        quads: Vec<[f32; 8]>,
        #[serde(default)]
        rects: Vec<[f32; 4]>,
    },
    /// a line under words; `lines`: the rectangles the window draws for them
    #[serde(rename = "under")]
    Under { color: String, quads: Vec<[f32; 8]>, lines: Vec<[f32; 4]> },
    /// a line through words, told the same way
    #[serde(rename = "strike")]
    Strike { color: String, quads: Vec<[f32; 8]>, lines: Vec<[f32; 4]> },
    /// `pts` is the stroke's centre line; `outline`, when the window drew it as handwriting (varying in width, narrowing
    /// to a point), the closed run of points around it, which the appearance fills
    #[serde(rename = "brush")]
    Brush {
        color: String,
        size: f32,
        pts: Vec<f32>,
        #[serde(default)]
        outline: Vec<f32>,
    },
    #[serde(rename = "text")]
    Note {
        x: f32,
        y: f32,
        words: String,
        size: f32,
        #[serde(default)]
        bold: bool,
        color: String,
        /// a family installed on this computer, picked for the note; none for the family's own fonts
        #[serde(default)]
        font: Option<String>,
    },
    #[serde(rename = "sign")]
    Sign {
        x: f32,
        y: f32,
        w: f32,
        h: f32,
        sw: f32,
        sh: f32,
        #[serde(default)]
        strokes: Vec<Vec<f32>>,
        #[serde(default)]
        img: Option<String>,
    },
    #[serde(rename = "edit")]
    Edit {
        ox: f32,
        oy: f32,
        ow: f32,
        oh: f32,
        size: f32,
        #[serde(default)]
        bold: bool,
        #[serde(default)]
        serif: bool,
        color: String,
        lines: Vec<Line>,
        /// the computer's own fonts that stand for the paragraph's (`paragraph_style`), tried before the family's
        #[serde(default)]
        fonts: Vec<String>,
        /// the line width the words are stroked with as well as filled, to make a face without a bold one heavier the
        /// way the original was; 0 for none
        #[serde(default)]
        stroke: f32,
        /// the original's character and word spacing, in the page's units
        #[serde(default)]
        tc: f32,
        #[serde(default)]
        tw: f32,
    },
    /// a rectangle: a line around it, a filling, or both; `size` is the line's width
    #[serde(rename = "box")]
    Box {
        x: f32,
        y: f32,
        w: f32,
        h: f32,
        size: f32,
        #[serde(default)]
        stroke: Option<String>,
        #[serde(default)]
        fill: Option<String>,
    },
    /// burned into the page's picture by the window; nothing to do here
    #[serde(rename = "redact")]
    Redact {},
}

#[derive(Deserialize, Clone)]
pub struct FieldValue {
    pub src: u32,
    pub name: String,
    pub value: serde_json::Value,
}

pub enum Kind {
    Pdf,
    Image,
}

pub struct Source {
    pub bytes: Arc<Vec<u8>>,
    pub kind: Kind,
    pub password: Option<String>,
}

#[derive(Debug)]
pub enum Fail {
    /// the file couldn't be read again as a PDF
    Damaged(String),
    Other(String),
}

impl From<lopdf::Error> for Fail {
    fn from(e: lopdf::Error) -> Self {
        Fail::Other(e.to_string())
    }
}

pub fn load(src: &Source) -> Result<Document, Fail> {
    let r = match &src.password {
        Some(p) if !p.is_empty() => Document::load_mem_with_options(&src.bytes, lopdf::LoadOptions::with_password(p)),
        _ => Document::load_mem(&src.bytes),
    };
    let doc = r.map_err(|e| Fail::Damaged(e.to_string()))?;
    if doc.is_encrypted() {
        return Err(Fail::Damaged("still encrypted".into()));
    }
    Ok(doc)
}

/// What a person may do with an encrypted file opened with the password they typed (ISO 32000-1, table 22). The file's
/// permissions password lifts the limits; the open password doesn't.
#[derive(serde::Serialize, Clone, Copy)]
pub struct Rights {
    pub encrypted: bool,
    pub modify: bool,
    pub copy: bool,
    pub annotate: bool,
    pub fill: bool,
    pub assemble: bool,
    /// it may be printed; `print_hq` too: printed as sharp as the screen shows it, not only in a rougher form
    pub print: bool,
    pub print_hq: bool,
    /// lopdf read it; otherwise only an untouched copy can be saved
    pub writable: bool,
    /// the password given is the file's permissions password, or the file isn't encrypted: its password may be changed
    pub permissions_password: bool,
    /// it can't be opened without a password
    pub locked: bool,
    /// its permissions keep something from being done (whoever opened it)
    pub limited: bool,
}

/// The permission bits a reader acts on (ISO 32000-1, table 22): print, modify, copy, annotate, fill in, assemble,
/// print at full quality.
const ACTED_ON: [u32; 7] = [3, 4, 5, 6, 9, 11, 12];

/// Where a decrypted file stands with the password it was opened with: whether that is the permissions password, whether it
/// opens without any password, and whether its permissions limit anything.
struct Standing {
    permissions_password: bool,
    locked: bool,
    limited: bool,
}

fn standing(doc: &Document, state: &EncryptionState, password: Option<&str>) -> Standing {
    // the Encrypt dictionary is set aside once decrypted: put it back on an empty document to ask it about passwords
    let probe = (|| -> Option<Document> {
        let mut probe = Document::new();
        let enc = state.encode().ok()?;
        let id = probe.add_object(Object::Dictionary(enc));
        probe.trailer.set("Encrypt", Object::Reference(id));
        if let Ok(ids) = doc.trailer.get(b"ID") {
            probe.trailer.set("ID", ids.clone());
        }
        Some(probe)
    })();
    let p = state.permissions().bits() as i64;
    let limited = ACTED_ON.iter().any(|n| p & (1 << (n - 1)) == 0);
    match probe {
        Some(probe) => Standing {
            permissions_password: probe.authenticate_owner_password(password.unwrap_or("")).is_ok(),
            locked: probe.authenticate_user_password("").is_err(),
            limited,
        },
        // a dictionary that can't be written again: as limited as it says, and no password lifts that
        None => Standing { permissions_password: false, locked: password.is_some_and(|p| !p.is_empty()), limited },
    }
}

pub fn rights(src: &Source) -> Rights {
    let all = |w| Rights {
        encrypted: false,
        modify: true,
        copy: true,
        annotate: true,
        fill: true,
        assemble: true,
        print: true,
        print_hq: true,
        writable: w,
        permissions_password: true,
        locked: false,
        limited: false,
    };
    let Ok(doc) = load(src) else { return all(false) };
    let Some(state) = doc.encryption_state.clone() else { return all(true) };
    let st = standing(&doc, &state, src.password.as_deref());
    if st.permissions_password {
        let mut r = all(true);
        r.encrypted = true;
        r.locked = st.locked;
        r.limited = st.limited;
        return r;
    }
    let p = state.permissions().bits() as i64;
    let bit = |n: u32| p & (1 << (n - 1)) != 0;
    Rights {
        encrypted: true,
        modify: bit(4),
        copy: bit(5),
        annotate: bit(6),
        fill: bit(6) || bit(9),
        assemble: bit(4) || bit(11),
        print: bit(3),
        // bit 12 only counts with bit 3: without it a permitted print is the degraded one
        print_hq: bit(3) && bit(12),
        writable: true,
        permissions_password: false,
        locked: st.locked,
        limited: st.limited,
    }
}

/// How a file saved with a new open password is encrypted: AES-256, revision 6, under a fresh random key. A file whose
/// permissions limit something keeps them, and keeps the permissions password it was opened with, so that password
/// still lifts them; only that password lets its open password be changed. Any other file gets every permission and the
/// new password as its permissions password too, so whoever knows it may do everything. None: no password and nothing to keep, so the file
/// is written without encryption.
fn lock_state(main: &Source, original: &Document, lock: &Lock) -> Result<Option<EncryptionState>, Fail> {
    let (limited, permissions) = match &original.encryption_state {
        None => (false, Permissions::all()),
        Some(state) => {
            let st = standing(original, state, main.password.as_deref());
            if st.limited && !st.permissions_password {
                return Err(Fail::Other("only the permissions password lets the password be changed".into()));
            }
            (st.limited, state.permissions())
        }
    };
    if lock.password.is_empty() && !limited {
        return Ok(None);
    }
    let perms = if limited { main.password.clone().unwrap_or_default() } else { lock.password.clone() };
    let mut key = [0u8; 32];
    getrandom::fill(&mut key).map_err(|e| Fail::Other(e.to_string()))?;
    let mut filters: BTreeMap<Vec<u8>, Arc<dyn CryptFilter>> = BTreeMap::new();
    filters.insert(b"StdCF".to_vec(), Arc::new(Aes256CryptFilter));
    let state = EncryptionState::try_from(EncryptionVersion::V5 {
        encrypt_metadata: true,
        crypt_filters: filters,
        file_encryption_key: &key,
        stream_filter: b"StdCF".to_vec(),
        string_filter: b"StdCF".to_vec(),
        owner_password: &perms,
        user_password: &lock.password,
        permissions: if limited { permissions } else { Permissions::all() },
    })?;
    Ok(Some(state))
}

fn get<'a>(doc: &'a Document, o: &'a Object) -> &'a Object {
    doc.dereference(o).map(|(_, o)| o).unwrap_or(o)
}

fn dict_of(doc: &Document, id: ObjectId) -> Dictionary {
    doc.get_dictionary(id).cloned().unwrap_or_default()
}

/// The page's own copies of what it would otherwise inherit from the page tree.
fn flatten_page(doc: &mut Document, page: ObjectId) {
    let mut found: Vec<(&[u8], Object)> = Vec::new();
    for key in [b"Resources".as_slice(), b"MediaBox", b"CropBox", b"Rotate"] {
        let mut at = Some(page);
        let mut depth = 0;
        while let Some(id) = at {
            let Ok(d) = doc.get_dictionary(id) else { break };
            if let Ok(v) = d.get(key) {
                if id != page {
                    found.push((key, v.clone()));
                }
                break;
            }
            at = d.get(b"Parent").and_then(|p| p.as_reference()).ok();
            depth += 1;
            if depth > 64 {
                break;
            }
        }
    }
    if let Ok(d) = doc.get_dictionary_mut(page) {
        for (k, v) in found {
            d.set(k, v);
        }
        if !d.has(b"MediaBox") {
            d.set("MediaBox", vec![0.into(), 0.into(), 612.into(), 792.into()]);
        }
    }
}

struct Work<'a> {
    doc: Document,
    dirty: BTreeSet<ObjectId>,
    fonts: Fonts,
    blobs: &'a HashMap<String, Vec<u8>>,
    serial: u32,
}

impl Work<'_> {
    fn add(&mut self, o: impl Into<Object>) -> ObjectId {
        let id = self.doc.add_object(o);
        self.dirty.insert(id);
        id
    }
    fn touch(&mut self, id: ObjectId) {
        self.dirty.insert(id);
    }
    fn page(&mut self, id: ObjectId) -> &mut Dictionary {
        self.dirty.insert(id);
        self.doc.get_dictionary_mut(id).expect("a page")
    }
    /// The page's resources as its own dictionary, with a /Font or /XObject sub-dictionary of its own too.
    fn own_resources(&mut self, page: ObjectId, sub: &[u8], add: Dictionary) {
        let res = self
            .doc
            .get_dictionary(page)
            .ok()
            .and_then(|d| d.get(b"Resources").ok())
            .cloned()
            .unwrap_or(Object::Dictionary(Dictionary::new()));
        let mut res = get(&self.doc, &res).as_dict().cloned().unwrap_or_default();
        let inner = res.get(sub).ok().cloned().unwrap_or(Object::Dictionary(Dictionary::new()));
        let mut inner = get(&self.doc, &inner).as_dict().cloned().unwrap_or_default();
        for (k, v) in add.iter() {
            inner.set(k.clone(), v.clone());
        }
        res.set(sub.to_vec(), Object::Dictionary(inner));
        self.page(page).set("Resources", Object::Dictionary(res));
    }
    fn page_resources(&self, page: ObjectId) -> Dictionary {
        let res = self
            .doc
            .get_dictionary(page)
            .ok()
            .and_then(|d| d.get(b"Resources").ok())
            .cloned()
            .unwrap_or(Object::Dictionary(Dictionary::new()));
        get(&self.doc, &res).as_dict().cloned().unwrap_or_default()
    }
    fn annots_push(&mut self, page: ObjectId, ids: Vec<ObjectId>) {
        if ids.is_empty() {
            return;
        }
        let cur = self.doc.get_dictionary(page).ok().and_then(|d| d.get(b"Annots").ok()).cloned();
        let mut list = cur.map(|o| get(&self.doc, &o).as_array().cloned().unwrap_or_default()).unwrap_or_default();
        list.extend(ids.into_iter().map(Object::Reference));
        self.page(page).set("Annots", Object::Array(list));
    }
    /// Takes annotations off a page by their names, each with the pop-up window another program may have given it.
    fn annots_drop(&mut self, page: ObjectId, names: &[String]) {
        let cur = self.doc.get_dictionary(page).ok().and_then(|d| d.get(b"Annots").ok()).cloned();
        let Some(list) = cur.and_then(|o| get(&self.doc, &o).as_array().ok().cloned()) else { return };
        let mut popups = Vec::new();
        let mut kept: Vec<Object> = Vec::with_capacity(list.len());
        for o in &list {
            let d = get(&self.doc, o).as_dict().ok();
            let name = d.and_then(|d| d.get(b"NM").ok()).and_then(|n| get(&self.doc, n).as_str().ok());
            if name.is_some_and(|n| names.iter().any(|x| x.as_bytes() == n)) {
                popups.extend(d.and_then(|d| d.get(b"Popup").ok()).and_then(|p| p.as_reference().ok()));
            } else {
                kept.push(o.clone());
            }
        }
        if kept.len() == list.len() {
            return;
        }
        kept.retain(|o| !o.as_reference().is_ok_and(|id| popups.contains(&id)));
        self.page(page).set("Annots", Object::Array(kept));
    }
    /// A form copied with words taken out (`textcut::NewForm`), added to the file with the copies it draws itself named
    /// in its own resources. Answers its name and where it is.
    fn add_form(&mut self, f: textcut::NewForm) -> (Vec<u8>, ObjectId) {
        let textcut::NewForm { name, mut stream, inner } = f;
        if !inner.is_empty() {
            let mut res = stream
                .dict
                .get(b"Resources")
                .ok()
                .and_then(|o| get(&self.doc, o).as_dict().ok())
                .cloned()
                .unwrap_or_default();
            let mut xobjects =
                res.get(b"XObject").ok().and_then(|o| get(&self.doc, o).as_dict().ok()).cloned().unwrap_or_default();
            for f in inner {
                let (n, id) = self.add_form(f);
                xobjects.set(n, Object::Reference(id));
            }
            res.set("XObject", Object::Dictionary(xobjects));
            stream.dict.set("Resources", Object::Dictionary(res));
        }
        (name, self.add(stream))
    }
    fn name(&mut self, kind: &str) -> String {
        self.serial += 1;
        format!("DotAny{kind}{}", self.serial)
    }
}

/// How words are spread: the computer's own fonts to try first, and the character and word spacing (as CSS's
/// letter-spacing and word-spacing, which the window shows them with).
#[derive(Default, Clone, Copy)]
struct Spread<'a> {
    first: &'a [usize],
    tc: f32,
    tw: f32,
}

/// Text in the window's coordinates (y down) at a baseline, in one or more fonts. Justified lines spread their spaces.
fn text_ops(
    fonts: &mut Fonts,
    style: Style,
    size: f32,
    x: f32,
    y: f32,
    text: &str,
    justify_to: Option<f32>,
) -> (String, Vec<embed::Run>) {
    spread_ops(fonts, style, size, x, y, text, justify_to, Spread::default())
}

#[allow(clippy::too_many_arguments)]
fn spread_ops(
    fonts: &mut Fonts,
    style: Style,
    size: f32,
    x: f32,
    y: f32,
    text: &str,
    justify_to: Option<f32>,
    spread: Spread,
) -> (String, Vec<embed::Run>) {
    let runs = fonts.runs_with(spread.first, style, text);
    let gaps: usize = runs.iter().flat_map(|r| r.chars.iter()).filter(|c| **c == ' ').count();
    let total_chars: usize = runs.iter().map(|r| r.chars.len()).sum();
    let natural: f32 = runs.iter().flat_map(|r| r.adv.iter()).sum::<f32>() * size
        + spread.tc * total_chars as f32
        + spread.tw * gaps as f32;
    let extra = match justify_to {
        Some(w) if w > natural && total_chars > 1 => {
            if gaps > 0 {
                (w - natural) / gaps as f32
            } else {
                (w - natural) / (total_chars - 1) as f32
            }
        }
        _ => 0.0,
    };
    // a justified line spreads its spaces, or its characters when it has none; word spacing goes on every space (Tw
    // itself only reaches a one-byte space, and these fonts have two-byte codes)
    let (per_space, per_char) = if gaps > 0 { (extra + spread.tw, 0.0) } else { (spread.tw, extra) };
    let mut s = format!("BT 1 0 0 -1 {} {} Tm ", fmt(x), fmt(y));
    if spread.tc != 0.0 {
        s.push_str(&format!("{} Tc ", fmt(spread.tc)));
    }
    let mut seen = 0usize;
    for r in &runs {
        s.push_str(&format!("/{} {} Tf ", String::from_utf8_lossy(&Fonts::res_name(r.font)), fmt(size)));
        if per_space == 0.0 && per_char == 0.0 {
            s.push_str(&hex_str(&r.gids));
            s.push_str(" Tj ");
        } else {
            s.push('[');
            for (k, g) in r.gids.iter().enumerate() {
                s.push_str(&hex_str(&[*g]));
                seen += 1;
                let space = r.chars[k] == ' ';
                let add = if space { per_space } else { 0.0 } + if seen < total_chars { per_char } else { 0.0 };
                if add != 0.0 {
                    s.push_str(&format!(" {} ", fmt(-add * 1000.0 / size)));
                }
            }
            s.push_str("] TJ ");
        }
    }
    if spread.tc != 0.0 {
        s.push_str("0 Tc ");
    }
    s.push_str("ET\n");
    (s, runs)
}

fn hex_str(g: &[u16]) -> String {
    let mut s = String::from("<");
    for v in g {
        s.push_str(&format!("{v:04X}"));
    }
    s.push('>');
    s
}

/// A pen line through the points, smoothed the way the window draws it: midpoints joined by curves.
fn smooth_path(pts: &[f32], map: &dyn Fn(f32, f32) -> (f32, f32)) -> String {
    if pts.len() < 2 {
        return String::new();
    }
    let p = |i: usize| map(pts[i], pts[i + 1]);
    let (x0, y0) = p(0);
    let mut s = format!("{} {} m ", fmt(x0), fmt(y0));
    if pts.len() < 4 {
        s.push_str(&format!("{} {} l ", fmt(x0 + 0.01), fmt(y0)));
        return s;
    }
    let mut cur = (x0, y0);
    let mut i = 2;
    while i + 2 < pts.len() {
        let q = p(i);
        let n = p(i + 2);
        let end = ((q.0 + n.0) / 2.0, (q.1 + n.1) / 2.0);
        let c1 = (cur.0 + 2.0 / 3.0 * (q.0 - cur.0), cur.1 + 2.0 / 3.0 * (q.1 - cur.1));
        let c2 = (end.0 + 2.0 / 3.0 * (q.0 - end.0), end.1 + 2.0 / 3.0 * (q.1 - end.1));
        s.push_str(&format!(
            "{} {} {} {} {} {} c ",
            fmt(c1.0),
            fmt(c1.1),
            fmt(c2.0),
            fmt(c2.1),
            fmt(end.0),
            fmt(end.1)
        ));
        cur = end;
        i += 2;
    }
    let last = p(pts.len() - 2);
    s.push_str(&format!("{} {} l ", fmt(last.0), fmt(last.1)));
    s
}

/// A closed run of points as a smooth closed path, as the window draws it (ink.js, `closedPath`): from midpoint to
/// midpoint, each point a control point (a quadratic curve, written as the cubic PDF has).
fn closed_path(pts: &[f32], map: &dyn Fn(f32, f32) -> (f32, f32)) -> String {
    let n = pts.len() / 2;
    if n < 3 {
        return String::new();
    }
    let p = |i: usize| map(pts[2 * i], pts[2 * i + 1]);
    let mid = |i: usize| {
        let (a, b) = (p(i), p((i + 1) % n));
        ((a.0 + b.0) / 2.0, (a.1 + b.1) / 2.0)
    };
    let mut cur = mid(n - 1);
    let mut s = format!("{} {} m ", fmt(cur.0), fmt(cur.1));
    for i in 0..n {
        let (q, end) = (p(i), mid(i));
        let c1 = (cur.0 + 2.0 / 3.0 * (q.0 - cur.0), cur.1 + 2.0 / 3.0 * (q.1 - cur.1));
        let c2 = (end.0 + 2.0 / 3.0 * (q.0 - end.0), end.1 + 2.0 / 3.0 * (q.1 - end.1));
        s.push_str(&format!(
            "{} {} {} {} {} {} c ",
            fmt(c1.0),
            fmt(c1.1),
            fmt(c2.0),
            fmt(c2.1),
            fmt(end.0),
            fmt(end.1)
        ));
        cur = end;
    }
    s.push_str("h ");
    s
}

fn color_ops(c: [f32; 3], stroke: bool) -> String {
    format!("{} {} {} {} ", fmt(c[0]), fmt(c[1]), fmt(c[2]), if stroke { "RG" } else { "rg" })
}

fn mat_ops(m: &Mat) -> String {
    let v = m.0;
    format!("{} {} {} {} {} {} cm\n", fmt(v[0]), fmt(v[1]), fmt(v[2]), fmt(v[3]), fmt(v[4]), fmt(v[5]))
}

/// The largest picture decoded into a page: 80 million pixels (about 10000 x 8000), far more than a page shows. A
/// picture says how big it is in its header, and that is checked before a single pixel is decoded: a few hundred
/// bytes of PNG can claim to be 100000 pixels square, 70 GB once decoded.
const MAX_PIXELS: u64 = 80_000_000;

/// What the picture's header says its size is, without decoding it.
fn picture_size(bytes: &[u8]) -> Option<(u32, u32)> {
    image::ImageReader::new(std::io::Cursor::new(bytes)).with_guessed_format().ok()?.into_dimensions().ok()
}

/// The picture's pixels, only when its header says they fit under `MAX_PIXELS`; the decoder is held to that too.
fn decode_picture(bytes: &[u8]) -> Option<image::DynamicImage> {
    let (w, h) = picture_size(bytes)?;
    if w == 0 || h == 0 || w as u64 * h as u64 > MAX_PIXELS {
        return None;
    }
    let mut reader = image::ImageReader::new(std::io::Cursor::new(bytes)).with_guessed_format().ok()?;
    let mut limits = image::Limits::default();
    limits.max_image_width = Some(w);
    limits.max_image_height = Some(h);
    limits.max_alloc = Some(MAX_PIXELS * 8);
    reader.limits(limits);
    reader.decode().ok()
}

/// An image XObject from PNG or JPEG bytes: JPEG stays as it is, PNG becomes its pixels, alpha in a soft mask.
pub fn image_object(work_doc: &mut Document, bytes: &[u8]) -> Option<(ObjectId, u32, u32)> {
    if bytes.starts_with(&[0xFF, 0xD8]) {
        // the JPEG's own bytes go in: only its header is read, for the size and the colours
        let (comps, (w, h)) = {
            use image::ImageDecoder;
            let d = image::codecs::jpeg::JpegDecoder::new(std::io::Cursor::new(bytes)).ok()?;
            let comps = match d.color_type() {
                image::ColorType::L8 | image::ColorType::L16 => 1,
                _ => 3,
            };
            (comps, d.dimensions())
        };
        // CMYK JPEGs come back as RGB from the decoder: write the pixels instead of the original bytes
        let cmyk = jpeg_is_cmyk(bytes);
        if cmyk {
            let img = decode_picture(bytes)?;
            let (w, h) = (img.width(), img.height());
            let rgb = img.into_rgb8();
            let mut s = Stream::new(
                dictionary! { "Type" => "XObject", "Subtype" => "Image", "Width" => w as i64, "Height" => h as i64, "ColorSpace" => "DeviceRGB", "BitsPerComponent" => 8 },
                rgb.into_raw(),
            );
            let _ = s.compress();
            return Some((work_doc.add_object(s), w, h));
        }
        let s = Stream::new(
            dictionary! { "Type" => "XObject", "Subtype" => "Image", "Width" => w as i64, "Height" => h as i64, "ColorSpace" => if comps == 1 { "DeviceGray" } else { "DeviceRGB" }, "BitsPerComponent" => 8, "Filter" => "DCTDecode" },
            bytes.to_vec(),
        )
        .with_compression(false);
        return Some((work_doc.add_object(s), w, h));
    }
    let img = decode_picture(bytes)?;
    let (w, h) = (img.width(), img.height());
    let rgba = img.into_rgba8();
    let has_alpha = rgba.pixels().any(|p| p.0[3] != 255);
    let pixels = w as usize * h as usize;
    let mut rgb = limits::room(pixels * 3).ok()?;
    let mut alpha = limits::room(pixels).ok()?;
    for p in rgba.pixels() {
        rgb.extend_from_slice(&p.0[..3]);
        alpha.push(p.0[3]);
    }
    let mut d = dictionary! { "Type" => "XObject", "Subtype" => "Image", "Width" => w as i64, "Height" => h as i64, "ColorSpace" => "DeviceRGB", "BitsPerComponent" => 8 };
    if has_alpha {
        let mut m = Stream::new(
            dictionary! { "Type" => "XObject", "Subtype" => "Image", "Width" => w as i64, "Height" => h as i64, "ColorSpace" => "DeviceGray", "BitsPerComponent" => 8 },
            alpha,
        );
        let _ = m.compress();
        let mid = work_doc.add_object(m);
        d.set("SMask", Object::Reference(mid));
    }
    let mut s = Stream::new(d, rgb);
    let _ = s.compress();
    Some((work_doc.add_object(s), w, h))
}

fn jpeg_is_cmyk(b: &[u8]) -> bool {
    let mut i = 2;
    while i + 9 < b.len() {
        if b[i] != 0xFF {
            return false;
        }
        let m = b[i + 1];
        let len = ((b[i + 2] as usize) << 8) | b[i + 3] as usize;
        if (0xC0..=0xCF).contains(&m) && m != 0xC4 && m != 0xC8 && m != 0xCC {
            return b.get(i + 9) == Some(&4);
        }
        i += 2 + len;
    }
    false
}

fn data_url_bytes(u: &str) -> Option<Vec<u8>> {
    let comma = u.find(',')?;
    b64(&u[comma + 1..])
}

fn b64(s: &str) -> Option<Vec<u8>> {
    let mut out = Vec::with_capacity(s.len() * 3 / 4);
    let mut buf = 0u32;
    let mut bits = 0;
    for c in s.bytes() {
        let v = match c {
            b'A'..=b'Z' => c - b'A',
            b'a'..=b'z' => c - b'a' + 26,
            b'0'..=b'9' => c - b'0' + 52,
            b'+' => 62,
            b'/' => 63,
            b'=' | b'\n' | b'\r' | b' ' => continue,
            _ => return None,
        } as u32;
        buf = (buf << 6) | v;
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            out.push((buf >> bits) as u8);
            buf &= (1 << bits) - 1;
        }
    }
    Some(out)
}

const WHITE: [f32; 3] = [1.0, 1.0, 1.0];
const INK: &str = "#151413";

/// A stream of a page's content that is there for its number alone says so in its dictionary.
const NUMBER: &[u8] = b"DotAnyNumber";
/// How the pages are numbered, kept in the file's catalog.
const NUMBERS: &[u8] = b"DotAnyNumbers";

/// Takes a page's number off it: the streams that are there for it alone. True when there was one.
fn drop_number(doc: &mut Document, page: ObjectId) -> bool {
    let Some(cur) = doc.get_dictionary(page).ok().and_then(|d| d.get(b"Contents").ok()).cloned() else { return false };
    let Some(list) = get(doc, &cur).as_array().ok().cloned() else { return false };
    let kept: Vec<Object> =
        list.iter().filter(|o| !get(doc, o).as_stream().is_ok_and(|s| s.dict.has(NUMBER))).cloned().collect();
    if kept.len() == list.len() {
        return false;
    }
    if let Ok(d) = doc.get_dictionary_mut(page) {
        d.set("Contents", Object::Array(kept));
    }
    true
}

/// Writes how the pages are numbered into the file's catalog, or takes it out. Answers the catalog's own object.
fn keep_numbers(doc: &mut Document, numbers: Option<&serde_json::Value>) -> Result<ObjectId, Fail> {
    let root = doc.trailer.get(b"Root").and_then(|o| o.as_reference())?;
    let cat = doc.get_dictionary_mut(root)?;
    match numbers {
        Some(v) => cat.set(NUMBERS.to_vec(), text_string(&v.to_string())),
        None => {
            cat.remove(NUMBERS);
        }
    }
    Ok(root)
}

/// A file whose pages an earlier save numbered, as it was without the numbers, and how they were made: the window
/// draws them itself from then on, so they can be changed and taken off. None for any other file, for one this password
/// doesn't open, and for a damaged one: there the numbers stay part of the pages. An encrypted file stays encrypted as
/// it was.
pub fn take_numbers(src: &Source) -> Option<(Vec<u8>, serde_json::Value)> {
    if !src.bytes.windows(NUMBERS.len()).any(|w| w == NUMBERS) {
        return None;
    }
    let original = load(src).ok()?;
    if original.xref_start == 0 || original.xref_recovery.is_some() {
        return None;
    }
    let said = original.catalog().ok()?.get(NUMBERS).ok().and_then(|o| get(&original, o).as_str().ok())?;
    let numbers: serde_json::Value = serde_json::from_str(&decode_text(said)).ok()?;
    let mut doc = original.clone();
    let mut dirty = BTreeSet::from([keep_numbers(&mut doc, None).ok()?]);
    for id in original.get_pages().into_values() {
        if drop_number(&mut doc, id) {
            dirty.insert(id);
        }
    }
    Some((append(&src.bytes, original, &doc, &dirty).ok()?, numbers))
}

/// An incremental update: the original bytes, then the objects that are new or changed.
fn append(bytes: &[u8], original: Document, doc: &Document, dirty: &BTreeSet<ObjectId>) -> Result<Vec<u8>, Fail> {
    let mut inc = IncrementalDocument::create_from(bytes.to_vec(), original);
    let fresh: Vec<ObjectId> =
        doc.objects.keys().copied().filter(|id| id.0 > inc.get_prev_documents().max_id).collect();
    for id in dirty.iter().chain(fresh.iter()) {
        if let Some(o) = doc.objects.get(id) {
            inc.new_document.objects.insert(*id, o.clone());
        }
    }
    inc.new_document.max_id = doc.max_id;
    let mut out = Vec::with_capacity(bytes.len() + 64 * 1024);
    inc.save_to(&mut out).map_err(|e| Fail::Other(e.to_string()))?;
    Ok(out)
}

/// The window's page coordinates (y down) to the page's user space.
fn user_space(plan: &PagePlan) -> Mat {
    if plan.vt.len() == 6 { Mat::from(&plan.vt).invert() } else { Mat([1.0, 0.0, 0.0, -1.0, 0.0, plan.h]) }
}

/// Everything a page's plan says goes on it or comes off it.
fn write_page(w: &mut Work, page: ObjectId, plan: &PagePlan) -> Result<(), Fail> {
    if !plan.marks.is_empty() || !plan.drop.is_empty() || plan.raster.is_some() {
        apply_page(w, page, plan)?;
    }
    if let Some(n) = &plan.number {
        // the number's font joins the page's resources, which have to be the page's own for that
        flatten_page(&mut w.doc, page);
        w.touch(page);
        number_page(w, page, n, &user_space(plan));
    }
    Ok(())
}

/// A page's number is part of its content, as Word and Acrobat write one, so it prints and is copied with the page
/// everywhere; it is marked as pagination, which a reader of the text skips.
fn number_page(w: &mut Work, page: ObjectId, n: &PageNumber, to_user: &Mat) {
    drop_number(&mut w.doc, page);
    if n.words.trim().is_empty() {
        return;
    }
    let style = Style { bold: false, serif: false };
    // the window centres the words on `y`; the baseline is 0.36 of their size below (as a note's)
    let (ops, runs) = text_ops(&mut w.fonts, style, n.size, 0.0, n.size * 0.36, &n.words, None);
    let (sin, cos) = n.angle.to_radians().sin_cos();
    let body = format!(
        "Q\n/Artifact <</Type /Pagination>> BDC\nq\n{}{}{}{}Q\nEMC\n",
        mat_ops(to_user),
        mat_ops(&Mat([cos, sin, -sin, cos, n.x, n.y])),
        color_ops(rgb(INK), false),
        ops
    );
    let cur = w.doc.get_dictionary(page).ok().and_then(|d| d.get(b"Contents").ok()).cloned();
    let own = || dictionary! { NUMBER.to_vec() => true };
    let start = w.add(Stream::new(own(), b"q\n".to_vec()));
    let mut end = Stream::new(own(), body.into_bytes());
    let _ = end.compress();
    let end = w.add(end);
    let mut list = vec![Object::Reference(start)];
    match cur.as_ref().map(|o| get(&w.doc, o)) {
        Some(Object::Array(arr)) => list.extend(arr.iter().cloned()),
        Some(Object::Stream(_)) => list.extend(cur.clone()),
        _ => {}
    }
    list.push(Object::Reference(end));
    w.page(page).set("Contents", Object::Array(list));
    let f = w.fonts.resources(&mut w.doc, &runs);
    w.own_resources(page, b"Font", f);
}

/// What the window drew and wrote on one page, put into the file.
fn apply_page(w: &mut Work, page: ObjectId, plan: &PagePlan) -> Result<(), Fail> {
    let to_user = user_space(plan);
    let to_view = to_user.invert();

    if let Some(blob) = &plan.raster {
        return raster_page(w, page, blob, plan, &to_user);
    }
    w.annots_drop(page, &plan.drop);

    let mut overlay = String::new();
    let mut xobjects = Dictionary::new();
    let mut fonts_used: Vec<embed::Run> = Vec::new();

    // paragraphs that were changed or moved: the old words out of the content, the new ones drawn on top
    let edits: Vec<&Mark> = plan.marks.iter().filter(|m| matches!(m, Mark::Edit { .. })).collect();
    if !edits.is_empty() {
        let rects: Vec<[f32; 4]> = edits
            .iter()
            .map(|m| if let Mark::Edit { ox, oy, ow, oh, .. } = m { [*ox, *oy, *ow, *oh] } else { [0.0; 4] })
            .collect();
        let content = w.doc.get_page_content(page);
        let res = w.page_resources(page);
        let inside = |x: f32, y: f32| -> Option<usize> {
            let (vx, vy) = to_view.apply(x, y);
            rects.iter().position(|r| {
                vx >= r[0] - 1.0 && vx <= r[0] + r[2] + 1.0 && vy >= r[1] - 1.0 && vy <= r[1] + r[3] + 1.0
            })
        };
        let cut = textcut::cut(&w.doc, &content, &res, &inside, rects.len());
        let found = match cut {
            Some((bytes, found, _, forms)) => {
                let mut s = Stream::new(dictionary! {}, bytes);
                let _ = s.compress();
                let id = w.add(s);
                w.page(page).set("Contents", Object::Reference(id));
                for f in forms {
                    let (name, id) = w.add_form(f);
                    xobjects.set(name, Object::Reference(id));
                }
                found
            }
            None => vec![0; rects.len()],
        };
        for (k, m) in edits.iter().enumerate() {
            let Mark::Edit { ox, oy, ow, oh, size, bold, serif, color, lines, fonts, stroke, tc, tw } = m else {
                continue;
            };
            // words the content didn't give up are covered the way the window covers them
            if found[k] == 0 {
                overlay.push_str(&format!(
                    "{}{} {} {} {} re f\n",
                    color_ops(WHITE, false),
                    fmt(ox - 1.0),
                    fmt(oy - 1.0),
                    fmt(ow + 2.0),
                    fmt(oh + 3.0)
                ));
            }
            let style = Style { bold: *bold, serif: *serif };
            // the computer's own fonts first, those without Chinese characters before those with them, as a page's CSS
            // font list falls through them
            let mut first: Vec<(usize, bool)> = Vec::new();
            for f in fonts {
                if let Some((i, _)) = w.fonts.system(f, *bold) {
                    first.push((i, embed::has_cjk(f)));
                }
            }
            first.sort_by_key(|(_, cjk)| *cjk);
            let first: Vec<usize> = first.into_iter().map(|(i, _)| i).collect();
            let c = rgb(color);
            overlay.push_str("q ");
            overlay.push_str(&color_ops(c, false));
            if *stroke > 0.0 {
                overlay.push_str(&format!("{}2 Tr {} w ", color_ops(c, true), fmt(*stroke)));
            }
            for l in lines {
                if l.text.trim().is_empty() {
                    continue;
                }
                let (ops, runs) = spread_ops(
                    &mut w.fonts,
                    style,
                    *size,
                    l.x,
                    l.y,
                    l.text.trim_end(),
                    if l.justify { Some(l.width) } else { None },
                    Spread { first: &first, tc: *tc, tw: *tw },
                );
                overlay.push_str(&ops);
                fonts_used.extend(runs);
            }
            overlay.push_str("Q\n");
        }
    }

    // signatures: the strokes as they were written, or the picture that was chosen
    for m in &plan.marks {
        let Mark::Sign { x, y, w: sw_box, h: sh_box, sw, sh, strokes, img } = m else { continue };
        if let Some(url) = img {
            let Some(bytes) = data_url_bytes(url) else { continue };
            let Some((id, _, _)) = image_object(&mut w.doc, &bytes) else { continue };
            w.touch(id);
            let name = w.name("Sig");
            xobjects.set(name.clone().into_bytes(), Object::Reference(id));
            overlay.push_str(&format!(
                "q {} 0 0 {} {} {} cm /{} Do Q\n",
                fmt(*sw_box),
                fmt(-sh_box),
                fmt(*x),
                fmt(y + sh_box),
                name
            ));
        } else {
            let k = sw_box / sw.max(1.0);
            let ky = sh_box / sh.max(1.0);
            let map = |px: f32, py: f32| (x + px * k, y + py * ky);
            overlay.push_str(&format!("q {}{} w 1 J 1 j ", color_ops(rgb(INK), true), fmt(2.4 * k)));
            for s in strokes {
                overlay.push_str(&smooth_path(s, &map));
                overlay.push_str("S ");
            }
            overlay.push_str("Q\n");
        }
    }

    if !overlay.is_empty() {
        let body = format!("Q q\n{}{}Q\n", mat_ops(&to_user), overlay);
        let mut start = Stream::new(dictionary! {}, b"q\n".to_vec());
        let _ = start.compress();
        let mut end = Stream::new(dictionary! {}, body.into_bytes());
        let _ = end.compress();
        let a = w.add(start);
        let b = w.add(end);
        let cur = w.doc.get_dictionary(page).ok().and_then(|d| d.get(b"Contents").ok()).cloned();
        let mut list = vec![Object::Reference(a)];
        match cur.as_ref().map(|o| get(&w.doc, o)) {
            Some(Object::Array(arr)) => list.extend(arr.iter().cloned()),
            Some(Object::Stream(_)) => list.push(cur.clone().unwrap()),
            _ => {}
        }
        list.push(Object::Reference(b));
        w.page(page).set("Contents", Object::Array(list));
        if !fonts_used.is_empty() {
            let f = w.fonts.resources(&mut w.doc, &fonts_used);
            w.own_resources(page, b"Font", f);
        }
        if !xobjects.is_empty() {
            w.own_resources(page, b"XObject", xobjects);
        }
    }

    // highlights, lines on words, pen strokes and notes: annotations, each with its own appearance, so other readers
    // show them as drawn
    let mut annots = Vec::new();
    let page_ref = Object::Reference(page);
    for m in &plan.marks {
        match m {
            Mark::Hl { color, strength, quads, rects } if !quads.is_empty() || !rects.is_empty() => {
                let level = rects.iter().map(|&[x, y, w, h]| [x, y, x + w, y, x, y + h, x + w, y + h]);
                let c = rgb(color);
                // the window lays the colour over the paper at this strength; on white that is this tint
                let tint = c.map(|v| 1.0 - strength * (1.0 - v));
                let mut points = Vec::new();
                let mut ap = format!("/DotAnyMul gs {}", color_ops(tint, false));
                let mut bb = [f32::MAX, f32::MAX, f32::MIN, f32::MIN];
                for q in quads.iter().copied().chain(level) {
                    let [a, b, c, d] = [0, 2, 4, 6].map(|i| to_user.apply(q[i], q[i + 1]));
                    for (ux, uy) in [a, b, c, d] {
                        points.push(Object::Real(ux));
                        points.push(Object::Real(uy));
                        bb = [bb[0].min(ux), bb[1].min(uy), bb[2].max(ux), bb[3].max(uy)];
                    }
                    // round the corners in turn, where QuadPoints goes from one line of two to the other
                    ap.push_str(&format!(
                        "{} {} m {} {} l {} {} l {} {} l h f ",
                        fmt(a.0),
                        fmt(a.1),
                        fmt(b.0),
                        fmt(b.1),
                        fmt(d.0),
                        fmt(d.1),
                        fmt(c.0),
                        fmt(c.1)
                    ));
                }
                let rect = vec![Object::Real(bb[0]), Object::Real(bb[1]), Object::Real(bb[2]), Object::Real(bb[3])];
                let gs = dictionary! { "DotAnyMul" => dictionary! { "Type" => "ExtGState", "BM" => "Multiply" } };
                let form = Stream::new(
                    dictionary! { "Type" => "XObject", "Subtype" => "Form", "BBox" => rect.clone(), "Resources" => dictionary! { "ExtGState" => gs } },
                    ap.into_bytes(),
                );
                let fid = w.add(form);
                let nm = w.name("Hl");
                let a = dictionary! {
                    "Type" => "Annot", "Subtype" => "Highlight", "Rect" => rect, "QuadPoints" => points, "C" => tint.iter().map(|v| Object::Real(*v)).collect::<Vec<_>>(),
                    "F" => 4, "P" => page_ref.clone(), "NM" => Object::string_literal(nm), "AP" => dictionary! { "N" => Object::Reference(fid) },
                };
                annots.push(w.add(a));
            }
            Mark::Under { color, quads, lines } | Mark::Strike { color, quads, lines } if !quads.is_empty() => {
                let (kind, name) =
                    if matches!(m, Mark::Under { .. }) { ("Underline", "Under") } else { ("StrikeOut", "Strike") };
                let c = rgb(color);
                let mut points = Vec::new();
                // the line under words lies below their quad, so the annotation's rectangle takes in both
                let mut bb = [f32::MAX, f32::MAX, f32::MIN, f32::MIN];
                for p in quads.iter().flat_map(|q| q.chunks_exact(2)) {
                    let (ux, uy) = to_user.apply(p[0], p[1]);
                    points.push(Object::Real(ux));
                    points.push(Object::Real(uy));
                    bb = [bb[0].min(ux), bb[1].min(uy), bb[2].max(ux), bb[3].max(uy)];
                }
                let mut ap = color_ops(c, false);
                for l in lines {
                    let b = to_user.bbox(l[0], l[1], l[2], l[3]);
                    bb = [bb[0].min(b[0]), bb[1].min(b[1]), bb[2].max(b[2]), bb[3].max(b[3])];
                    ap.push_str(&format!(
                        "{} {} {} {} re f ",
                        fmt(b[0]),
                        fmt(b[1]),
                        fmt(b[2] - b[0]),
                        fmt(b[3] - b[1])
                    ));
                }
                let rect = bb.iter().map(|v| Object::Real(*v)).collect::<Vec<_>>();
                let form = Stream::new(
                    dictionary! { "Type" => "XObject", "Subtype" => "Form", "BBox" => rect.clone(), "Resources" => dictionary! {} },
                    ap.into_bytes(),
                );
                let fid = w.add(form);
                let nm = w.name(name);
                let a = dictionary! {
                    "Type" => "Annot", "Subtype" => kind, "Rect" => rect, "QuadPoints" => points, "C" => c.iter().map(|v| Object::Real(*v)).collect::<Vec<_>>(),
                    "F" => 4, "P" => page_ref.clone(), "NM" => Object::string_literal(nm), "AP" => dictionary! { "N" => Object::Reference(fid) },
                };
                annots.push(w.add(a));
            }
            Mark::Brush { color, size, pts, outline } if pts.len() >= 2 => {
                let c = rgb(color);
                let width = size * to_user.scale();
                let mut ink = Vec::new();
                let mut bb = [f32::MAX, f32::MAX, f32::MIN, f32::MIN];
                for p in pts.chunks(2) {
                    if p.len() < 2 {
                        break;
                    }
                    let (ux, uy) = to_user.apply(p[0], p[1]);
                    ink.push(Object::Real(ux));
                    ink.push(Object::Real(uy));
                    bb = [bb[0].min(ux), bb[1].min(uy), bb[2].max(ux), bb[3].max(uy)];
                }
                // a stroke at its widest is a little wider than the brush (ink.js): its outline's points say how far
                for p in outline.chunks_exact(2) {
                    let (ux, uy) = to_user.apply(p[0], p[1]);
                    bb = [bb[0].min(ux), bb[1].min(uy), bb[2].max(ux), bb[3].max(uy)];
                }
                let pad = width / 2.0 + 1.0;
                let rect = vec![
                    Object::Real(bb[0] - pad),
                    Object::Real(bb[1] - pad),
                    Object::Real(bb[2] + pad),
                    Object::Real(bb[3] + pad),
                ];
                let map = |x: f32, y: f32| to_user.apply(x, y);
                let filled = closed_path(outline, &map);
                let ap = if filled.is_empty() {
                    format!("{}{} w 1 J 1 j {}S", color_ops(c, true), fmt(width), smooth_path(pts, &map))
                } else {
                    format!("{}{}f", color_ops(c, false), filled)
                };
                let form = Stream::new(
                    dictionary! { "Type" => "XObject", "Subtype" => "Form", "BBox" => rect.clone(), "Resources" => dictionary! {} },
                    ap.into_bytes(),
                );
                let fid = w.add(form);
                let nm = w.name("Ink");
                let a = dictionary! {
                    "Type" => "Annot", "Subtype" => "Ink", "Rect" => rect, "InkList" => vec![Object::Array(ink)], "C" => c.iter().map(|v| Object::Real(*v)).collect::<Vec<_>>(),
                    "BS" => dictionary! { "W" => Object::Real(width) }, "F" => 4, "P" => page_ref.clone(), "NM" => Object::string_literal(nm), "AP" => dictionary! { "N" => Object::Reference(fid) },
                };
                annots.push(w.add(a));
            }
            Mark::Note { x, y, words, size, bold, color, font } if !words.trim().is_empty() => {
                let style = Style { bold: *bold, serif: false };
                // the computer's font picked for the note comes first, with the family's behind it for the characters
                // it hasn't got; one without a bold face is drawn heavier, as the window does it
                let picked = font.as_deref().and_then(|f| w.fonts.system(f, *bold));
                let first: Vec<usize> = picked.map(|(i, _)| vec![i]).unwrap_or_default();
                let width: f32 =
                    w.fonts.runs_with(&first, style, words).iter().flat_map(|r| r.adv.iter()).sum::<f32>() * size;
                // the window centres the words on y + 0.6 of their size; the baseline sits below that middle by half
                // the font's ascent and descent (0.36 for the family's)
                let middle = picked.and_then(|(i, _)| w.fonts.middle(i)).unwrap_or(0.36);
                let base = y + size * 0.6 + size * middle;
                let bb = to_user.bbox(*x, *y, width + 1.0, size * 1.2);
                let rect = vec![Object::Real(bb[0]), Object::Real(bb[1]), Object::Real(bb[2]), Object::Real(bb[3])];
                let (ops, runs) = spread_ops(
                    &mut w.fonts,
                    style,
                    *size,
                    *x,
                    base,
                    words,
                    None,
                    Spread { first: &first, ..Spread::default() },
                );
                let c = rgb(color);
                let heavier = match picked {
                    Some((_, false)) if *bold => format!("{}2 Tr {} w ", color_ops(c, true), fmt(size * 0.03)),
                    _ => String::new(),
                };
                let ap = format!("q {}{}{}{}Q", mat_ops(&to_user), color_ops(c, false), heavier, ops);
                let fres = w.fonts.resources(&mut w.doc, &runs);
                let form = Stream::new(
                    dictionary! { "Type" => "XObject", "Subtype" => "Form", "BBox" => rect.clone(), "Resources" => dictionary! { "Font" => fres } },
                    ap.into_bytes(),
                );
                let fid = w.add(form);
                let nm = w.name("Note");
                let a = dictionary! {
                    "Type" => "Annot", "Subtype" => "FreeText", "Rect" => rect, "Contents" => text_string(words),
                    "DA" => Object::string_literal(format!("/Helv {} Tf {} {} {} rg", fmt(*size * to_user.scale()), fmt(c[0]), fmt(c[1]), fmt(c[2]))),
                    "F" => 4, "P" => page_ref.clone(), "NM" => Object::string_literal(nm), "BS" => dictionary! { "W" => 0 }, "AP" => dictionary! { "N" => Object::Reference(fid) },
                };
                annots.push(w.add(a));
            }
            // src/own-marks.js reads a rectangle back by these very words
            Mark::Box { x, y, w: bw, h: bh, size, stroke, fill } if stroke.is_some() || fill.is_some() => {
                let b = to_user.bbox(*x, *y, *bw, *bh);
                let re = format!("{} {} {} {} re ", fmt(b[0]), fmt(b[1]), fmt(b[2] - b[0]), fmt(b[3] - b[1]));
                let width = if stroke.is_some() { size * to_user.scale() } else { 0.0 };
                let mut ap = String::new();
                if let Some(c) = fill {
                    ap.push_str(&format!("{}{}f ", color_ops(rgb(c), false), re));
                }
                if let Some(c) = stroke {
                    ap.push_str(&format!("{}{} w {}S ", color_ops(rgb(c), true), fmt(width), re));
                }
                let pad = width / 2.0;
                let rect = [b[0] - pad, b[1] - pad, b[2] + pad, b[3] + pad].map(Object::Real).to_vec();
                let form = Stream::new(
                    dictionary! { "Type" => "XObject", "Subtype" => "Form", "BBox" => rect.clone(), "Resources" => dictionary! {} },
                    ap.into_bytes(),
                );
                let fid = w.add(form);
                let nm = w.name("Box");
                let colour = |c: &String| rgb(c).iter().map(|v| Object::Real(*v)).collect::<Vec<_>>();
                let mut a = dictionary! {
                    "Type" => "Annot", "Subtype" => "Square", "Rect" => rect, "BS" => dictionary! { "W" => Object::Real(width) },
                    "F" => 4, "P" => page_ref.clone(), "NM" => Object::string_literal(nm), "AP" => dictionary! { "N" => Object::Reference(fid) },
                };
                if let Some(c) = stroke {
                    a.set("C", colour(c));
                }
                if let Some(c) = fill {
                    a.set("IC", colour(c));
                }
                annots.push(w.add(a));
            }
            _ => {}
        }
    }
    w.annots_push(page, annots);
    Ok(())
}

/// A page that had something redacted: its content, its annotations and its fields go; what's left is the picture the
/// window drew of it, with the covered part black. Nothing of the old page stays in the file.
fn raster_page(w: &mut Work, page: ObjectId, blob: &str, plan: &PagePlan, to_user: &Mat) -> Result<(), Fail> {
    let bytes = w.blobs.get(blob).ok_or_else(|| Fail::Other("raster missing".into()))?;
    let (img, _, _) = image_object(&mut w.doc, bytes).ok_or_else(|| Fail::Other("raster unreadable".into()))?;
    w.touch(img);
    // the visible box, the way PDF.js measured the page
    let bb = to_user.bbox(0.0, 0.0, plan.w, plan.h);
    let content =
        format!("q\n{}{} 0 0 {} 0 {} cm /DotAnyPage Do\nQ\n", mat_ops(to_user), fmt(plan.w), fmt(-plan.h), fmt(plan.h));
    let mut s = Stream::new(dictionary! {}, content.into_bytes());
    let _ = s.compress();
    let cid = w.add(s);
    let d = w.page(page);
    for k in [
        b"Annots".as_slice(),
        b"Group",
        b"Thumb",
        b"StructParents",
        b"PieceInfo",
        b"Tabs",
        b"AA",
        b"CropBox",
        b"B",
        b"Metadata",
    ] {
        d.remove(k);
    }
    d.set("MediaBox", vec![Object::Real(bb[0]), Object::Real(bb[1]), Object::Real(bb[2]), Object::Real(bb[3])]);
    d.set("Contents", Object::Reference(cid));
    d.set("Resources", dictionary! { "XObject" => dictionary! { "DotAnyPage" => Object::Reference(img) } });
    Ok(())
}

fn text_string(s: &str) -> Object {
    if s.is_ascii() && !s.contains(['(', ')', '\\']) {
        Object::string_literal(s)
    } else {
        let mut b = vec![0xFE, 0xFF];
        for u in s.encode_utf16() {
            b.extend_from_slice(&u.to_be_bytes());
        }
        Object::String(b, StringFormat::Hexadecimal)
    }
}

/// Every field in the form by its full name, as PDF.js names it, with its widgets. Two fields with the same name (some
/// programs write a radio group that way) are both there.
fn fields_by_name(doc: &Document, roots: &[Object]) -> BTreeMap<String, Vec<(ObjectId, Vec<ObjectId>)>> {
    let mut out = BTreeMap::new();
    fn walk(
        doc: &Document,
        id: ObjectId,
        prefix: &str,
        out: &mut BTreeMap<String, Vec<(ObjectId, Vec<ObjectId>)>>,
        depth: u32,
    ) {
        if depth > 32 {
            return;
        }
        let Ok(d) = doc.get_dictionary(id) else { return };
        let own = d.get(b"T").ok().and_then(|t| t.as_str().ok()).map(decode_text);
        let name = match (&own, prefix.is_empty()) {
            (Some(t), true) => t.clone(),
            (Some(t), false) => format!("{prefix}.{t}"),
            (None, _) => prefix.to_string(),
        };
        let kids: Vec<ObjectId> = d
            .get(b"Kids")
            .map(|k| get(doc, k))
            .ok()
            .and_then(|k| k.as_array().ok())
            .map(|a| a.iter().filter_map(|o| o.as_reference().ok()).collect())
            .unwrap_or_default();
        let kid_fields: Vec<ObjectId> =
            kids.iter().copied().filter(|k| doc.get_dictionary(*k).map(|kd| kd.has(b"T")).unwrap_or(false)).collect();
        if !kid_fields.is_empty() {
            for k in kid_fields {
                walk(doc, k, &name, out, depth + 1);
            }
            return;
        }
        let widgets = if kids.is_empty() { vec![id] } else { kids };
        if own.is_some() {
            out.entry(name).or_default().push((id, widgets));
        }
    }
    for r in roots {
        if let Ok(id) = r.as_reference() {
            walk(doc, id, "", &mut out, 0);
        }
    }
    out
}

fn decode_text(b: &[u8]) -> String {
    if b.starts_with(&[0xFE, 0xFF]) {
        let u: Vec<u16> = b[2..].chunks(2).filter(|c| c.len() == 2).map(|c| u16::from_be_bytes([c[0], c[1]])).collect();
        String::from_utf16_lossy(&u)
    } else if b.starts_with(&[0xEF, 0xBB, 0xBF]) {
        String::from_utf8_lossy(&b[3..]).into_owned()
    } else {
        b.iter().map(|c| *c as char).collect()
    }
}

/// A field's value, in its widgets' appearance too, so every reader shows what was typed.
fn set_field(w: &mut Work, field: ObjectId, widgets: &[ObjectId], value: &serde_json::Value) {
    let inherited = |w: &Work, key: &[u8]| -> Option<Object> {
        let mut at = Some(field);
        for _ in 0..32 {
            let d = w.doc.get_dictionary(at?).ok()?;
            if let Ok(v) = d.get(key) {
                return Some(v.clone());
            }
            at = d.get(b"Parent").and_then(|p| p.as_reference()).ok();
        }
        None
    };
    let ft = inherited(w, b"FT").and_then(|o| o.as_name().ok().map(|n| n.to_vec())).unwrap_or_default();
    let flags = inherited(w, b"Ff").and_then(|o| o.as_i64().ok()).unwrap_or(0);
    if ft == b"Btn" {
        // a check box's "on" name is whatever its own appearance calls it; a radio button's is its export value
        let radio = flags & (1 << 15) != 0;
        let want = value.as_str().map(|s| s.to_string());
        let on = value.as_bool().unwrap_or(false);
        let mut chosen: Option<Vec<u8>> = None;
        for wid in widgets {
            let names: Vec<Vec<u8>> = w
                .doc
                .get_dictionary(*wid)
                .ok()
                .and_then(|d| d.get(b"AP").ok())
                .map(|o| get(&w.doc, o))
                .and_then(|o| o.as_dict().ok())
                .and_then(|ap| ap.get(b"N").ok())
                .map(|o| get(&w.doc, o))
                .and_then(|o| o.as_dict().ok())
                .map(|n| n.iter().map(|(k, _)| k.clone()).filter(|k| k != b"Off").collect())
                .unwrap_or_default();
            let mine = names.first().cloned().unwrap_or_else(|| b"Yes".to_vec());
            let set_on =
                if radio { want.as_deref().map(|v| v.as_bytes() == mine.as_slice()).unwrap_or(false) } else { on };
            if set_on {
                chosen = Some(mine.clone());
            }
            w.touch(*wid);
            if let Ok(d) = w.doc.get_dictionary_mut(*wid) {
                d.set("AS", Object::Name(if set_on { mine } else { b"Off".to_vec() }));
            }
        }
        w.touch(field);
        if let Ok(d) = w.doc.get_dictionary_mut(field) {
            d.set("V", Object::Name(chosen.unwrap_or_else(|| b"Off".to_vec())));
        }
        return;
    }
    let text = match value {
        serde_json::Value::String(s) => s.clone(),
        serde_json::Value::Bool(b) => {
            if *b {
                "Yes".into()
            } else {
                String::new()
            }
        }
        other => other.to_string(),
    };
    w.touch(field);
    if let Ok(d) = w.doc.get_dictionary_mut(field) {
        d.set("V", text_string(&text));
    }
    // the appearance: the family's font, the field's own size and colour from its DA
    let da = inherited(w, b"DA")
        .and_then(|o| o.as_str().ok().map(|s| String::from_utf8_lossy(s).into_owned()))
        .unwrap_or_default();
    let tokens: Vec<&str> = da.split_whitespace().collect();
    let size_da = tokens
        .iter()
        .position(|t| *t == "Tf")
        .and_then(|i| tokens.get(i.wrapping_sub(1)))
        .and_then(|s| s.parse::<f32>().ok())
        .unwrap_or(0.0);
    let color = if let Some(i) = tokens.iter().position(|t| *t == "rg") {
        [tokens.get(i.wrapping_sub(3)), tokens.get(i.wrapping_sub(2)), tokens.get(i.wrapping_sub(1))]
            .map(|t| t.and_then(|s| s.parse::<f32>().ok()).unwrap_or(0.0))
    } else if let Some(i) = tokens.iter().position(|t| *t == "g") {
        let g = tokens.get(i.wrapping_sub(1)).and_then(|s| s.parse::<f32>().ok()).unwrap_or(0.0);
        [g, g, g]
    } else {
        [0.0; 3]
    };
    let quad = inherited(w, b"Q").and_then(|o| o.as_i64().ok()).unwrap_or(0);
    let multiline = flags & (1 << 12) != 0;
    for wid in widgets {
        let Some(rect) = w
            .doc
            .get_dictionary(*wid)
            .ok()
            .and_then(|d| d.get(b"Rect").ok())
            .map(|o| get(&w.doc, o))
            .and_then(|o| o.as_array().ok())
            .map(|a| a.iter().map(|v| v.as_float().unwrap_or(0.0)).collect::<Vec<_>>())
        else {
            continue;
        };
        if rect.len() != 4 {
            continue;
        }
        let (bw, bh) = ((rect[2] - rect[0]).abs(), (rect[3] - rect[1]).abs());
        let size = if size_da > 0.0 { size_da } else { (bh * 0.62).clamp(4.0, 12.0) };
        let style = Style { bold: false, serif: false };
        let mut body = String::new();
        let mut runs_all = Vec::new();
        let lines: Vec<&str> = if multiline { text.split('\n').collect() } else { vec![text.as_str()] };
        for (k, line) in lines.iter().enumerate() {
            let tw = w.fonts.width(style, line) * size;
            let x = match quad {
                1 => (bw - tw) / 2.0,
                2 => bw - 2.0 - tw,
                _ => 2.0,
            };
            // y down inside the box, so the same text_ops serve
            let base = if multiline { 2.0 + size * (k as f32 + 0.9) } else { (bh + size * 0.7) / 2.0 };
            let (ops, runs) = text_ops(&mut w.fonts, style, size, x, base, line, None);
            body.push_str(&ops);
            runs_all.extend(runs);
        }
        let ap = format!(
            "/Tx BMC q 1 1 {} {} re W n 1 0 0 -1 0 {} cm {}{}Q EMC",
            fmt(bw - 2.0),
            fmt(bh - 2.0),
            fmt(bh),
            color_ops(color, false),
            body
        );
        let fres = w.fonts.resources(&mut w.doc, &runs_all);
        let form = Stream::new(
            dictionary! { "Type" => "XObject", "Subtype" => "Form", "BBox" => vec![0.into(), 0.into(), Object::Real(bw), Object::Real(bh)], "Resources" => dictionary! { "Font" => fres } },
            ap.into_bytes(),
        );
        let fid = w.add(form);
        w.touch(*wid);
        if let Ok(d) = w.doc.get_dictionary_mut(*wid) {
            d.set("AP", dictionary! { "N" => Object::Reference(fid) });
        }
    }
}

/// The plan written as a file. `sources` holds the open file (0) and anything added; `blobs` the pictures the window drew.
pub fn build(
    plan: &Plan,
    sources: &HashMap<u32, Source>,
    blobs: &HashMap<String, Vec<u8>>,
    files: &embed::Files,
) -> Result<Vec<u8>, Fail> {
    let main = sources.get(&0).ok_or_else(|| Fail::Other("nothing open".into()))?;
    let original = load(main)?;
    let main_pages = original.get_pages();
    let state = original.encryption_state.clone();

    let same_pages = plan.size == "same"
        && plan.pages.len() == main_pages.len()
        && plan
            .pages
            .iter()
            .enumerate()
            .all(|(i, p)| p.src == 0 && p.n as usize == i + 1 && !p.blank && p.raster.is_none());
    let untouched = same_pages
        && plan.lock.is_none()
        && plan.fields.is_empty()
        && plan.outline.is_none()
        && plan.numbers.is_none()
        && plan
            .pages
            .iter()
            .all(|p| p.marks.is_empty() && p.drop.is_empty() && p.number.is_none() && p.rot.rem_euclid(360) == 0);
    if untouched {
        return Ok(main.bytes.to_vec());
    }
    // An update added after the original bytes leans on the original's own cross-reference table: its /Prev points
    // there for every object it doesn't repeat. A table lopdf had to rebuild by scanning (xref_start 0) or correct
    // (wrong offsets) can't be leaned on, so such a file is written whole instead.
    // A new password re-encrypts every string and stream, so that file is written whole too.
    let in_place = same_pages && plan.lock.is_none() && original.xref_start != 0 && original.xref_recovery.is_none();
    let state = match &plan.lock {
        Some(lock) => lock_state(main, &original, lock)?,
        None => state,
    };

    let mut w = Work { doc: original.clone(), dirty: BTreeSet::new(), fonts: Fonts::new(files), blobs, serial: 0 };
    w.serial =
        (std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_millis() as u32).unwrap_or(0))
            % 100000;

    // ---------- in place: the original bytes, then what changed ----------
    if in_place {
        for (i, p) in plan.pages.iter().enumerate() {
            let id = main_pages[&((i + 1) as u32)];
            if p.rot.rem_euclid(360) != 0 {
                flatten_page(&mut w.doc, id);
                let was = w
                    .doc
                    .get_dictionary(id)
                    .ok()
                    .and_then(|d| d.get(b"Rotate").ok())
                    .and_then(|o| o.as_i64().ok())
                    .unwrap_or(0);
                w.page(id).set("Rotate", (was + p.rot as i64).rem_euclid(360));
            }
            // what is drawn into the page's content brings resources, which join the page's own
            if p.marks.iter().any(|m| matches!(m, Mark::Edit { .. } | Mark::Sign { .. })) {
                flatten_page(&mut w.doc, id);
                w.touch(id);
            }
            write_page(&mut w, id, p)?;
        }
        if plan.numbers.is_some() {
            let root = keep_numbers(&mut w.doc, plan.numbers.as_ref())?;
            w.touch(root);
        }
        apply_fields(&mut w, plan, &HashMap::new())?;
        if let Some(list) = &plan.outline {
            let order: Vec<ObjectId> = (1..=plan.pages.len() as u32).map(|n| main_pages[&n]).collect();
            for id in outline::write(&mut w.doc, list, &order)? {
                w.touch(id);
            }
        }
        w.fonts.finish(&mut w.doc).map_err(Fail::Other)?.into_iter().for_each(|id| {
            w.dirty.insert(id);
        });
        // (the fonts' own objects were added straight to the document: `append` finds them)
        return append(&main.bytes, original, &w.doc, &w.dirty);
    }

    // ---------- a new file: pages gathered, ordered, everything unused left out ----------
    let mut by_src: HashMap<u32, BTreeMap<u32, ObjectId>> = HashMap::new();
    by_src.insert(0, main_pages.clone());
    for id in main_pages.values() {
        flatten_page(&mut w.doc, *id);
    }
    let mut extra_fields: HashMap<u32, Vec<Object>> = HashMap::new();
    let wanted: BTreeSet<u32> = plan.pages.iter().map(|p| p.src).filter(|s| *s != 0).collect();
    for s in wanted {
        let Some(src) = sources.get(&s) else { continue };
        if !matches!(src.kind, Kind::Pdf) {
            continue;
        }
        let mut other = load(src)?;
        other.renumber_objects_with(w.doc.max_id + 1);
        let pages = other.get_pages();
        for id in pages.values() {
            flatten_page(&mut other, *id);
        }
        if let Ok(af) = other.catalog().and_then(|c| c.get(b"AcroForm")).map(|o| get(&other, o).clone()) {
            if let Ok(f) = af.as_dict().and_then(|d| d.get(b"Fields")).map(|o| get(&other, o).clone()) {
                extra_fields.insert(s, f.as_array().cloned().unwrap_or_default());
            }
        }
        w.doc.max_id = other.max_id;
        w.doc.objects.extend(other.objects);
        by_src.insert(s, pages);
    }

    let root_pages = w.doc.catalog()?.get(b"Pages").and_then(|o| o.as_reference())?;
    let mut order: Vec<ObjectId> = Vec::new();
    let mut used: BTreeSet<ObjectId> = BTreeSet::new();
    for p in &plan.pages {
        let src = sources.get(&p.src);
        let id = if p.blank {
            let d = dictionary! { "Type" => "Page", "MediaBox" => vec![0.into(), 0.into(), Object::Real(p.w), Object::Real(p.h)], "Resources" => dictionary! {}, "Contents" => Vec::<Object>::new() };
            w.add(d)
        } else if let Some(Source { kind: Kind::Image, bytes, .. }) = src {
            let (img, _, _) = image_object(&mut w.doc, bytes).ok_or_else(|| Fail::Damaged("picture".into()))?;
            let content = format!("q {} 0 0 {} 0 0 cm /DotAnyPicture Do Q\n", fmt(p.w), fmt(p.h));
            let mut s = Stream::new(dictionary! {}, content.into_bytes());
            let _ = s.compress();
            let cid = w.add(s);
            let d = dictionary! { "Type" => "Page", "MediaBox" => vec![0.into(), 0.into(), Object::Real(p.w), Object::Real(p.h)], "Resources" => dictionary! { "XObject" => dictionary! { "DotAnyPicture" => Object::Reference(img) } }, "Contents" => Object::Reference(cid) };
            w.add(d)
        } else {
            let Some(id) = by_src.get(&p.src).and_then(|m| m.get(&p.n)).copied() else {
                return Err(Fail::Other(format!("no page {} in {}", p.n, p.src)));
            };
            if used.contains(&id) {
                // the same page twice: the second is a copy of its dictionary
                let d = dict_of(&w.doc, id);
                w.add(d)
            } else {
                id
            }
        };
        used.insert(id);
        if p.rot.rem_euclid(360) != 0 {
            let was = w
                .doc
                .get_dictionary(id)
                .ok()
                .and_then(|d| d.get(b"Rotate").ok())
                .and_then(|o| o.as_i64().ok())
                .unwrap_or(0);
            w.page(id).set("Rotate", (was + p.rot as i64).rem_euclid(360));
        }
        order.push(id);
    }

    // pages no longer in the file: every reference to them goes, so nothing of theirs is kept
    let gone: BTreeSet<ObjectId> =
        by_src.values().flat_map(|m| m.values().copied()).filter(|id| !used.contains(id)).collect();
    if !gone.is_empty() {
        for o in w.doc.objects.values_mut() {
            null_refs(o, &gone);
        }
        for id in &gone {
            w.doc.objects.remove(id);
        }
    }

    // one page tree, in the new order
    for id in &order {
        w.page(*id).set("Parent", Object::Reference(root_pages));
    }
    w.doc.objects.insert(root_pages, Object::Dictionary(dictionary! { "Type" => "Pages", "Kids" => order.iter().map(|i| Object::Reference(*i)).collect::<Vec<_>>(), "Count" => order.len() as i64 }));

    // the form: fields from added PDFs join; widgets on pages that went are dropped
    if !extra_fields.is_empty() {
        let cat = w.doc.catalog()?.clone();
        let mut af =
            cat.get(b"AcroForm").map(|o| get(&w.doc, o).as_dict().cloned().unwrap_or_default()).unwrap_or_default();
        let mut list =
            af.get(b"Fields").map(|o| get(&w.doc, o).as_array().cloned().unwrap_or_default()).unwrap_or_default();
        for f in extra_fields.values() {
            list.extend(f.iter().cloned());
        }
        af.set("Fields", list);
        if !af.has(b"DA") {
            af.set("DA", Object::string_literal("/Helv 0 Tf 0 g"));
        }
        let root = w.doc.trailer.get(b"Root").and_then(|o| o.as_reference())?;
        w.doc.get_dictionary_mut(root)?.set("AcroForm", af);
    }
    keep_live_fields(&mut w.doc, &order);

    for (i, p) in plan.pages.iter().enumerate() {
        write_page(&mut w, order[i], p)?;
    }
    if plan.numbers.is_some() {
        keep_numbers(&mut w.doc, plan.numbers.as_ref())?;
    }
    let field_src: HashMap<u32, Vec<Object>> = extra_fields;
    apply_fields(&mut w, plan, &field_src)?;
    // edited bookmarks replace the file's own; what they were is left for prune_objects to clear away
    if let Some(list) = &plan.outline {
        outline::write(&mut w.doc, list, &order)?;
    }

    // a redaction: nothing that could still say what was under it (tagged structure can carry the words as text)
    if plan.pages.iter().any(|p| p.raster.is_some()) {
        let root = w.doc.trailer.get(b"Root").and_then(|o| o.as_reference())?;
        let cat = w.doc.get_dictionary_mut(root)?;
        cat.remove(b"StructTreeRoot");
        cat.remove(b"MarkInfo");
        for id in &order {
            if let Ok(d) = w.doc.get_dictionary_mut(*id) {
                d.remove(b"StructParents");
            }
        }
    }

    w.fonts.finish(&mut w.doc).map_err(Fail::Other)?;
    w.doc.prune_objects();
    if plan.size != "same" {
        shrink::pictures(&mut w.doc, if plan.size == "least" { shrink::LEAST } else { shrink::SMALL });
    }
    w.doc.compress();
    w.doc.encryption_state = None;
    if let Some(s) = state {
        w.doc.encrypt(&s)?;
    }
    let mut out = Vec::with_capacity(main.bytes.len());
    if plan.size == "same" {
        w.doc.save_to(&mut out).map_err(|e| Fail::Other(e.to_string()))?;
    } else {
        w.doc.save_modern(&mut out).map_err(|e| Fail::Other(e.to_string()))?;
        // the catalog is packed away in an object stream here: a comment after the file says what `take_numbers` looks
        // for before it reads a file at all
        if plan.numbers.is_some() {
            out.extend_from_slice(b"\n%DotAnyNumbers\n");
        }
    }
    Ok(out)
}

fn null_refs(o: &mut Object, gone: &BTreeSet<ObjectId>) {
    match o {
        Object::Reference(id) if gone.contains(id) => *o = Object::Null,
        Object::Array(a) => a.iter_mut().for_each(|x| null_refs(x, gone)),
        Object::Dictionary(d) => d.iter_mut().for_each(|(_, x)| null_refs(x, gone)),
        Object::Stream(s) => s.dict.iter_mut().for_each(|(_, x)| null_refs(x, gone)),
        _ => {}
    }
}

/// Only fields with a widget on a page that's still here stay in the form.
fn keep_live_fields(doc: &mut Document, pages: &[ObjectId]) {
    let mut live: BTreeSet<ObjectId> = BTreeSet::new();
    for p in pages {
        if let Ok(a) = doc.get_dictionary(*p).and_then(|d| d.get(b"Annots")).map(|o| get(doc, o).clone()) {
            for x in a.as_array().cloned().unwrap_or_default() {
                if let Ok(id) = x.as_reference() {
                    live.insert(id);
                }
            }
        }
    }
    let Ok(root) = doc.trailer.get(b"Root").and_then(|o| o.as_reference()) else { return };
    let Ok(af) = doc.get_dictionary(root).and_then(|c| c.get(b"AcroForm")).map(|o| get(doc, o).clone()) else { return };
    let Ok(mut af) = af.as_dict().cloned() else { return };
    let fields = af.get(b"Fields").map(|o| get(doc, o).as_array().cloned().unwrap_or_default()).unwrap_or_default();
    fn alive(doc: &mut Document, id: ObjectId, live: &BTreeSet<ObjectId>, depth: u32) -> bool {
        if depth > 32 {
            return false;
        }
        let Ok(d) = doc.get_dictionary(id) else { return false };
        let kids: Vec<Object> =
            d.get(b"Kids").map(|k| get(doc, k).as_array().cloned().unwrap_or_default()).unwrap_or_default();
        if kids.is_empty() {
            return live.contains(&id);
        }
        let keep: Vec<Object> = kids
            .into_iter()
            .filter(|k| k.as_reference().map(|kid| alive(doc, kid, live, depth + 1)).unwrap_or(false))
            .collect();
        let any = !keep.is_empty();
        if let Ok(d) = doc.get_dictionary_mut(id) {
            d.set("Kids", keep);
        }
        any
    }
    let kept: Vec<Object> =
        fields.into_iter().filter(|f| f.as_reference().map(|id| alive(doc, id, &live, 0)).unwrap_or(false)).collect();
    af.set("Fields", kept);
    if let Ok(c) = doc.get_dictionary_mut(root) {
        c.set("AcroForm", af);
    }
}

fn apply_fields(w: &mut Work, plan: &Plan, extra: &HashMap<u32, Vec<Object>>) -> Result<(), Fail> {
    if plan.fields.is_empty() {
        return Ok(());
    }
    let main_roots: Vec<Object> = w
        .doc
        .catalog()
        .ok()
        .and_then(|c| c.get(b"AcroForm").ok())
        .map(|o| get(&w.doc, o).clone())
        .and_then(|a| {
            a.as_dict()
                .ok()
                .and_then(|d| d.get(b"Fields").ok())
                .map(|o| get(&w.doc, o).as_array().cloned().unwrap_or_default())
        })
        .unwrap_or_default();
    let mut maps: HashMap<u32, BTreeMap<String, Vec<(ObjectId, Vec<ObjectId>)>>> = HashMap::new();
    for f in &plan.fields {
        let map = maps.entry(f.src).or_insert_with(|| {
            if f.src == 0 {
                fields_by_name(&w.doc, &main_roots)
            } else {
                fields_by_name(&w.doc, extra.get(&f.src).map(|v| v.as_slice()).unwrap_or(&[]))
            }
        });
        let Some(found) = map.get(&f.name).cloned() else { continue };
        // one group's widgets together, so a radio button turns the others off
        let widgets: Vec<ObjectId> = found.iter().flat_map(|(_, w)| w.iter().copied()).collect();
        for (id, _) in &found {
            set_field(w, *id, &widgets, &f.value);
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The engine on its own, for working on it without the window: DOTANY_PDF_PLAN names a JSON file with
    /// { "sources": { "0": "path.pdf", "1": "picture.png" }, "passwords": { "0": "…" }, "blobs": { "id": "path" },
    ///   "out": "path.pdf", "plan": { … } }. Run: cargo test --lib plan_from_file -- --ignored --nocapture
    #[test]
    #[ignore]
    fn plan_from_file() {
        let Ok(path) = std::env::var("DOTANY_PDF_PLAN") else { return };
        let job: serde_json::Value = serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap();
        let mut sources = HashMap::new();
        for (k, v) in job["sources"].as_object().unwrap() {
            let bytes = std::fs::read(v.as_str().unwrap()).unwrap();
            let kind = if bytes.starts_with(b"%PDF") { Kind::Pdf } else { Kind::Image };
            let password = job["passwords"][k].as_str().map(|s| s.to_string());
            sources.insert(k.parse::<u32>().unwrap(), Source { bytes: Arc::new(bytes), kind, password });
        }
        let mut blobs = HashMap::new();
        if let Some(b) = job["blobs"].as_object() {
            for (k, v) in b {
                blobs.insert(k.clone(), std::fs::read(v.as_str().unwrap()).unwrap());
            }
        }
        let fonts_dir = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../shared/fonts");
        let mut files = embed::Files::new();
        for (k, f) in [
            ("latin", "StackSansText-wght.ttf"),
            ("sans", "HarmonyOS_SansSC_Regular.ttf"),
            ("sans-bold", "HarmonyOS_SansSC_Bold.ttf"),
        ] {
            files.insert(k.to_string(), Arc::new(std::fs::read(fonts_dir.join(f)).unwrap()));
        }
        let plan: Plan = serde_json::from_value(job["plan"].clone()).unwrap();
        let t = std::time::Instant::now();
        match build(&plan, &sources, &blobs, &files) {
            Ok(bytes) => {
                std::fs::write(job["out"].as_str().unwrap(), &bytes).unwrap();
                println!("wrote {} bytes in {} ms", bytes.len(), t.elapsed().as_millis());
            }
            Err(e) => panic!("{e:?}"),
        }
    }
}

#[cfg(test)]
mod guard_tests {
    use super::*;

    fn small_pdf() -> Vec<u8> {
        let mut doc = Document::with_version("1.5");
        let pages_id = doc.new_object_id();
        let content = doc.add_object(Stream::new(dictionary! {}, b"0 0 m 100 100 l S".to_vec()));
        let page = doc.add_object(dictionary! {
            "Type" => "Page", "Parent" => pages_id, "Contents" => content,
            "MediaBox" => vec![0.into(), 0.into(), 200.into(), 200.into()],
        });
        doc.objects.insert(
            pages_id,
            Object::Dictionary(dictionary! { "Type" => "Pages", "Kids" => vec![page.into()], "Count" => 1 }),
        );
        let catalog = doc.add_object(dictionary! { "Type" => "Catalog", "Pages" => pages_id });
        doc.trailer.set("Root", catalog);
        let mut out = Vec::new();
        doc.save_to(&mut out).unwrap();
        out
    }

    /// The same file with its `startxref` pointing nowhere, as a damaged download or a careless tool leaves it: readers
    /// that rebuild the table (PDF.js, lopdf) still open it.
    fn damaged(pdf: &[u8]) -> Vec<u8> {
        let at = pdf.windows(9).rposition(|w| w == b"startxref").unwrap() + 9;
        let digits_from = at + pdf[at..].iter().position(|b| b.is_ascii_digit()).unwrap();
        let digits_to = digits_from + pdf[digits_from..].iter().position(|b| !b.is_ascii_digit()).unwrap();
        [&pdf[..digits_from], b"99999999".as_slice(), &pdf[digits_to..]].concat()
    }

    fn turned(bytes: Vec<u8>) -> Result<Vec<u8>, Fail> {
        let plan: Plan = serde_json::from_value(
            serde_json::json!({ "pages": [{ "src": 0, "n": 1, "w": 200, "h": 200, "rot": 90 }] }),
        )
        .unwrap();
        let mut sources = HashMap::new();
        sources.insert(0, Source { bytes: Arc::new(bytes), kind: Kind::Pdf, password: None });
        build(&plan, &sources, &HashMap::new(), &embed::Files::new())
    }

    #[test]
    fn a_sound_file_is_still_saved_in_place() {
        let pdf = small_pdf();
        let out = turned(pdf.clone()).unwrap();
        assert!(out.starts_with(&pdf), "the original bytes come first");
        assert!(out.len() > pdf.len());
    }

    #[test]
    fn lines_on_words_are_annotations_drawn_as_the_window_draws_them() {
        // the page's coordinates run down from its top: a line of words 20 below it, 10 high
        let quad = [30, 20, 130, 20, 30, 30, 130, 30];
        let plan: Plan = serde_json::from_value(serde_json::json!({ "pages": [{
            "src": 0, "n": 1, "w": 200, "h": 200, "vt": [1, 0, 0, -1, 0, 200],
            "marks": [
                { "t": "under", "color": "#B3261E", "quads": [quad], "lines": [[30, 30.2, 100, 0.8]] },
                { "t": "strike", "color": "#1F4FA8", "quads": [quad], "lines": [[30, 24.9, 100, 0.8]] },
            ],
        }] }))
        .unwrap();
        let mut sources = HashMap::new();
        sources.insert(0, Source { bytes: Arc::new(small_pdf()), kind: Kind::Pdf, password: None });
        let out = build(&plan, &sources, &HashMap::new(), &embed::Files::new()).unwrap();
        let doc = Document::load_mem(&out).unwrap();
        let page = *doc.get_pages().get(&1).unwrap();
        let annots = doc.get_page_annotations(page).unwrap();
        let numbers = |a: &Dictionary, k: &[u8]| -> Vec<f32> {
            a.get(k).unwrap().as_array().unwrap().iter().map(|o| o.as_float().unwrap()).collect()
        };
        let near = |got: &[f32], want: &[f32]| {
            assert!(
                got.len() == want.len() && got.iter().zip(want).all(|(a, b)| (a - b).abs() < 0.01),
                "{got:?} {want:?}"
            )
        };
        assert_eq!(annots.len(), 2);
        for (a, (kind, colour, rect, line)) in annots.iter().zip([
            ("Underline", [0.702, 0.149, 0.118], [30.0, 169.0, 130.0, 180.0], [30.0, 169.0, 100.0, 0.8]),
            ("StrikeOut", [0.122, 0.31, 0.659], [30.0, 170.0, 130.0, 180.0], [30.0, 174.3, 100.0, 0.8]),
        ]) {
            assert_eq!(a.get(b"Subtype").unwrap().as_name().unwrap(), kind.as_bytes());
            near(&numbers(a, b"C"), &colour);
            near(&numbers(a, b"QuadPoints"), &[30.0, 180.0, 130.0, 180.0, 30.0, 170.0, 130.0, 170.0]);
            near(&numbers(a, b"Rect"), &rect);
            let form = a.get(b"AP").unwrap().as_dict().unwrap().get(b"N").unwrap().as_reference().unwrap();
            let ops = doc.get_object(form).unwrap().as_stream().unwrap().decode_content().unwrap().operations;
            let re = ops.iter().find(|o| o.operator == "re").unwrap();
            near(&re.operands.iter().map(|o| o.as_float().unwrap()).collect::<Vec<_>>(), &line);
        }
    }

    #[test]
    fn a_highlight_told_by_rectangles_is_the_one_told_by_corners() {
        let write = |mark: serde_json::Value| {
            let plan: Plan = serde_json::from_value(serde_json::json!({ "size": "same", "pages": [
                { "src": 0, "n": 1, "w": 200, "h": 200, "vt": [1, 0, 0, -1, 0, 200], "marks": [mark] },
            ] }))
            .unwrap();
            let sources =
                HashMap::from([(0, Source { bytes: Arc::new(small_pdf()), kind: Kind::Pdf, password: None })]);
            let doc =
                Document::load_mem(&build(&plan, &sources, &HashMap::new(), &embed::Files::new()).unwrap()).unwrap();
            let id = *doc.get_pages().get(&1).unwrap();
            let a = doc.get_page_annotations(id).unwrap()[0].clone();
            format!("{:?} {:?} {:?}", a.get(b"QuadPoints").unwrap(), a.get(b"C").unwrap(), a.get(b"Rect").unwrap())
        };
        let corners = serde_json::json!([[30, 20, 130, 20, 30, 30, 130, 30]]);
        assert_eq!(
            write(serde_json::json!({ "t": "hl", "color": "#2C6E49", "rects": [[30, 20, 100, 10]] })),
            write(serde_json::json!({ "t": "hl", "color": "#2C6E49", "strength": 0.28, "quads": corners })),
        );
    }

    #[test]
    fn a_saved_mark_comes_out_by_its_name_and_the_others_stay() {
        let quad = [30, 20, 130, 20, 30, 30, 130, 30];
        let page = |more: serde_json::Value| {
            let mut p = serde_json::json!({ "src": 0, "n": 1, "w": 200, "h": 200, "vt": [1, 0, 0, -1, 0, 200] });
            p.as_object_mut().unwrap().extend(more.as_object().unwrap().clone());
            serde_json::json!([p])
        };
        let write = |bytes: Vec<u8>, pages: serde_json::Value, size: &str| {
            let plan: Plan = serde_json::from_value(serde_json::json!({ "pages": pages, "size": size })).unwrap();
            let sources = HashMap::from([(0, Source { bytes: Arc::new(bytes), kind: Kind::Pdf, password: None })]);
            build(&plan, &sources, &HashMap::new(), &embed::Files::new()).unwrap()
        };
        let names = |bytes: &[u8]| -> Vec<String> {
            let doc = Document::load_mem(bytes).unwrap();
            let id = *doc.get_pages().get(&1).unwrap();
            let list = doc.get_page_annotations(id).unwrap();
            list.iter()
                .map(|a| match a.get(b"NM") {
                    Ok(n) => String::from_utf8(n.as_str().unwrap().to_vec()).unwrap(),
                    Err(_) => String::from_utf8(a.get(b"Subtype").unwrap().as_name().unwrap().to_vec()).unwrap(),
                })
                .collect()
        };
        let marked = write(
            small_pdf(),
            page(serde_json::json!({ "marks": [
                { "t": "hl", "color": "#2C6E49", "strength": 0.28, "quads": [quad] },
                { "t": "under", "color": "#B3261E", "quads": [quad], "lines": [[30, 30.2, 100, 0.8]] },
            ] })),
            "same",
        );
        let ours = names(&marked);
        assert!(ours[0].starts_with("DotAnyHl") && ours[1].starts_with("DotAnyUnder"), "{ours:?}");
        // another program adds a highlight of its own, and a pop-up window to ours
        let mut doc = Document::load_mem(&marked).unwrap();
        let id = *doc.get_pages().get(&1).unwrap();
        let mut list = doc.get_dictionary(id).unwrap().get(b"Annots").unwrap().as_array().unwrap().clone();
        let mine = list[0].as_reference().unwrap();
        let popup =
            doc.add_object(dictionary! { "Type" => "Annot", "Subtype" => "Popup", "Parent" => list[0].clone() });
        doc.get_dictionary_mut(mine).unwrap().set("Popup", popup);
        let theirs = doc.add_object(dictionary! {
            "Type" => "Annot", "Subtype" => "Highlight", "NM" => Object::string_literal("theirs"),
        });
        list.extend([Object::Reference(popup), Object::Reference(theirs)]);
        // the list kept apart from the page, as many programs write it
        let apart = doc.add_object(Object::Array(list));
        doc.get_dictionary_mut(id).unwrap().set("Annots", apart);
        let mut shared = Vec::new();
        doc.save_to(&mut shared).unwrap();
        assert_eq!(names(&shared), [ours[0].as_str(), ours[1].as_str(), "Popup", "theirs"]);

        // nothing changed: the same bytes. One deleted: it goes with its pop-up, added after the original bytes
        assert_eq!(write(shared.clone(), page(serde_json::json!({})), "same"), shared);
        let drop = serde_json::json!({ "drop": [ours[0]] });
        let out = write(shared.clone(), page(drop.clone()), "same");
        assert!(out.starts_with(&shared));
        assert_eq!(names(&out), [ours[1].as_str(), "theirs"]);
        // written whole, too, and then nothing of it is left in the file
        let whole = write(shared.clone(), page(drop), "small");
        assert_eq!(names(&whole), [ours[1].as_str(), "theirs"]);
        let doc = Document::load_mem(&whole).unwrap();
        assert!(!doc.objects.values().any(|o| {
            o.as_dict().is_ok_and(|d| d.get(b"NM").and_then(|n| n.as_str()).is_ok_and(|n| n == ours[0].as_bytes()))
        }));
        // a name that isn't on the page takes nothing
        let out = write(shared.clone(), page(serde_json::json!({ "drop": ["DotAnyHl0"] })), "same");
        assert_eq!(names(&out).len(), 4);
    }

    /// The window takes a saved stroke or note up again only when its appearance reads as it is written here
    /// (src/own-marks.js), so what that reads is held to its form.
    #[test]
    fn a_stroke_and_a_note_are_written_as_the_window_reads_them_back() {
        let marks = serde_json::json!([
            { "t": "brush", "color": "#B3261E", "size": 3, "pts": [20, 20, 40, 30, 60, 20] },
            { "t": "brush", "color": "#B3261E", "size": 3, "pts": [20, 20, 40, 30, 60, 20], "outline": [20, 18, 40, 28, 60, 20, 40, 32] },
            { "t": "text", "x": 30, "y": 50, "words": "Check", "size": 10, "color": "#1F4FA8" },
        ]);
        let mut page = serde_json::json!({ "src": 0, "n": 1, "w": 200, "h": 200, "vt": [1, 0, 0, -1, 0, 200] });
        let write = |bytes: Vec<u8>, page: &serde_json::Value| {
            let plan: Plan = serde_json::from_value(serde_json::json!({ "pages": [page], "size": "same" })).unwrap();
            let sources = HashMap::from([(0, Source { bytes: Arc::new(bytes), kind: Kind::Pdf, password: None })]);
            build(&plan, &sources, &HashMap::new(), &embed::Files::new()).unwrap()
        };
        let said = |d: &Dictionary, k: &[u8]| String::from_utf8(d.get(k).unwrap().as_str().unwrap().to_vec()).unwrap();
        page["marks"] = marks;
        let out = write(small_pdf(), &page);
        let doc = Document::load_mem(&out).unwrap();
        let id = *doc.get_pages().get(&1).unwrap();
        let mut names = Vec::new();
        let mut looks = Vec::new();
        for a in doc.get_page_annotations(id).unwrap() {
            let form = a.get(b"AP").unwrap().as_dict().unwrap().get(b"N").unwrap().as_reference().unwrap();
            let form = doc.get_object(form).unwrap().as_stream().unwrap();
            assert_eq!(a.get(b"Rect").unwrap(), form.dict.get(b"BBox").unwrap());
            assert!(!form.dict.has(b"Matrix"));
            looks.push(String::from_utf8(form.get_plain_content().unwrap()).unwrap());
            names.push(said(a, b"NM"));
            if names.len() == 3 {
                assert_eq!(said(a, b"DA"), "/Helv 10 Tf 0.122 0.31 0.659 rg");
                assert_eq!(said(a, b"Contents"), "Check");
            }
        }
        assert!(looks[0].contains(" RG 3 w 1 J 1 j ") && looks[0].ends_with('S'), "{}", looks[0]);
        assert!(looks[1].contains(" rg ") && looks[1].ends_with(" c h f"), "{}", looks[1]);
        assert!(looks[2].starts_with("q 1 0 0 -1 0 200 cm"), "{}", looks[2]);
        assert!(names[0].starts_with("DotAnyInk") && names[2].starts_with("DotAnyNote"), "{names:?}");

        // and each comes out by its name, as marks on words do
        page["marks"] = serde_json::json!([]);
        page["drop"] = serde_json::json!([names[0], names[2]]);
        let doc = Document::load_mem(&write(out, &page)).unwrap();
        let left = doc.get_page_annotations(id).unwrap();
        assert_eq!(left.iter().map(|a| said(a, b"NM")).collect::<Vec<_>>(), [names[1].clone()]);
    }

    fn family_fonts() -> embed::Files {
        let dir = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../shared/fonts");
        [("latin", "StackSansText-wght.ttf"), ("sans", "HarmonyOS_SansSC_Regular.ttf")]
            .into_iter()
            .map(|(k, f)| (k.to_string(), Arc::new(std::fs::read(dir.join(f)).unwrap())))
            .collect()
    }
    fn built(bytes: Vec<u8>, plan: serde_json::Value) -> Vec<u8> {
        let plan: Plan = serde_json::from_value(plan).unwrap();
        let sources = HashMap::from([(0, Source { bytes: Arc::new(bytes), kind: Kind::Pdf, password: None })]);
        build(&plan, &sources, &HashMap::new(), &family_fonts()).unwrap()
    }

    /// src/own-marks.js reads a rectangle back by its appearance, so what that reads is held to its form.
    #[test]
    fn a_rectangle_is_written_as_the_window_reads_it_back() {
        let out = built(
            small_pdf(),
            serde_json::json!({ "pages": [{ "src": 0, "n": 1, "w": 200, "h": 200, "vt": [1, 0, 0, -1, 0, 200], "marks": [
                { "t": "box", "x": 20, "y": 30, "w": 60, "h": 40, "size": 2, "stroke": "#B3261E", "fill": "#FFFFFF" },
                { "t": "box", "x": 20, "y": 30, "w": 60, "h": 40, "size": 2, "fill": "#FFFFFF" },
                { "t": "box", "x": 20, "y": 30, "w": 60, "h": 40, "size": 2, "stroke": "#B3261E" },
                { "t": "box", "x": 20, "y": 30, "w": 60, "h": 40, "size": 2 },
            ] }] }),
        );
        let doc = Document::load_mem(&out).unwrap();
        let id = *doc.get_pages().get(&1).unwrap();
        let annots = doc.get_page_annotations(id).unwrap();
        assert_eq!(annots.len(), 3, "one with neither line nor filling isn't there");
        let looks: Vec<String> = annots
            .iter()
            .map(|a| {
                assert_eq!(a.get(b"Subtype").unwrap().as_name().unwrap(), b"Square");
                let form = a.get(b"AP").unwrap().as_dict().unwrap().get(b"N").unwrap().as_reference().unwrap();
                let form = doc.get_object(form).unwrap().as_stream().unwrap();
                assert_eq!(a.get(b"Rect").unwrap(), form.dict.get(b"BBox").unwrap());
                String::from_utf8(form.get_plain_content().unwrap()).unwrap()
            })
            .collect();
        let (fill, line) = ("1 1 1 rg 20 130 60 40 re f ", "0.702 0.149 0.118 RG 2 w 20 130 60 40 re S ");
        assert_eq!(looks, [format!("{fill}{line}"), fill.to_string(), line.to_string()]);
    }

    #[test]
    fn page_numbers_go_in_and_come_out_again() {
        let numbers = serde_json::json!({ "tmpl": "第 {n} 页", "place": "bc" });
        let plan = |size: &str, words: &str| {
            serde_json::json!({ "size": size, "numbers": numbers, "pages": [{
                "src": 0, "n": 1, "w": 200, "h": 200, "vt": [1, 0, 0, -1, 0, 200],
                "number": { "words": words, "x": 90, "y": 180, "angle": 0, "size": 10 },
            }] })
        };
        let content = |bytes: &[u8]| {
            let doc = Document::load_mem(bytes).unwrap();
            let id = *doc.get_pages().get(&1).unwrap();
            String::from_utf8_lossy(&doc.get_page_content(id)).into_owned()
        };
        let plain = small_pdf();
        let take_numbers = |bytes: &[u8]| take_numbers(&source(bytes, None));
        assert!(take_numbers(&plain).is_none());
        for size in ["same", "small"] {
            let out = built(plain.clone(), plan(size, "第 1 页"));
            assert!(content(&out).contains("/Pagination") && content(&out).contains("1 0 0 1 90 180 cm"), "{size}");
            let (without, how) = take_numbers(&out).expect(size);
            assert_eq!(how, numbers);
            assert!(!content(&without).contains("/Pagination") && content(&without).contains("100 100 l"), "{size}");
            assert!(take_numbers(&without).is_none(), "the numbers are gone from the catalog too");
            // numbered again from there: one number, never two
            let again = built(without, plan("same", "第 2 页"));
            assert_eq!(content(&again).matches("/Pagination").count(), 1);
            // a page that already has one (from a file put in) doesn't get a second, and a cover's goes
            assert_eq!(content(&built(again.clone(), plan("same", "3"))).matches("/Pagination").count(), 1);
            assert_eq!(content(&built(again, plan("same", ""))).matches("/Pagination").count(), 0);
        }
    }

    #[test]
    fn page_numbers_come_out_of_a_locked_file_with_its_password() {
        let numbers = serde_json::json!({ "tmpl": "{n}", "place": "bc" });
        let plan = |size: &str, lock: serde_json::Value| -> Plan {
            serde_json::from_value(serde_json::json!({ "size": size, "numbers": numbers, "lock": lock, "pages": [{
                "src": 0, "n": 1, "w": 200, "h": 200, "vt": [1, 0, 0, -1, 0, 200],
                "number": { "words": "1", "x": 90, "y": 180, "size": 10 },
            }] }))
            .unwrap()
        };
        let make = |src: Source, plan: Plan| {
            build(&plan, &HashMap::from([(0, src)]), &HashMap::new(), &embed::Files::new()).unwrap()
        };
        let count = |bytes: &[u8], password: &str| {
            let doc = load(&source(bytes, Some(password))).unwrap();
            let id = *doc.get_pages().get(&1).unwrap();
            String::from_utf8_lossy(&doc.get_page_content(id)).matches("/Pagination").count()
        };
        // locked by this save, locked the old way before it, and with its streams packed
        let old = old_lock("open", "perms", Permissions::all());
        for (file, size, lock) in [
            (source(&small_pdf(), None), "same", serde_json::json!({ "password": "open" })),
            (source(&small_pdf(), None), "small", serde_json::json!({ "password": "open" })),
            (source(&old, Some("open")), "same", serde_json::Value::Null),
        ] {
            let out = make(file, plan(size, lock));
            assert_eq!(count(&out, "open"), 1);
            assert!(take_numbers(&source(&out, None)).is_none(), "not without its password");
            assert!(take_numbers(&source(&out, Some("wrong"))).is_none());
            let (without, how) = take_numbers(&source(&out, Some("open"))).expect(size);
            assert_eq!(how, numbers);
            assert_eq!(count(&without, "open"), 0);
            assert!(load(&source(&without, None)).is_err(), "it still needs its password");
            // saved again from there: one number, under the same password
            assert_eq!(count(&make(source(&without, Some("open")), plan("same", serde_json::Value::Null)), "open"), 1);
        }
        // a file anyone may open, whose permissions alone are locked: taken without a password
        let limited = old_lock("", "perms", Permissions::all());
        let out = make(source(&limited, None), plan("same", serde_json::Value::Null));
        assert!(take_numbers(&source(&out, None)).is_some());
    }

    #[test]
    fn a_page_keeps_what_it_inherits_when_it_is_numbered() {
        let mut doc = Document::load_mem(&small_pdf()).unwrap();
        let root = doc.catalog().unwrap().get(b"Pages").unwrap().as_reference().unwrap();
        let font = doc.add_object(dictionary! { "Type" => "Font", "Subtype" => "Type1", "BaseFont" => "Helvetica" });
        let res = dictionary! { "Font" => dictionary! { "F1" => font } };
        doc.get_dictionary_mut(root).unwrap().set("Resources", res);
        let mut bytes = Vec::new();
        doc.save_to(&mut bytes).unwrap();
        let out = built(
            bytes,
            serde_json::json!({ "numbers": {}, "pages": [{ "src": 0, "n": 1, "w": 200, "h": 200,
                "number": { "words": "1", "x": 90, "y": 180, "size": 10 } }] }),
        );
        let doc = Document::load_mem(&out).unwrap();
        let page = doc.get_dictionary(*doc.get_pages().get(&1).unwrap()).unwrap();
        let fonts = page.get(b"Resources").unwrap().as_dict().unwrap().get(b"Font").unwrap().as_dict().unwrap();
        assert!(fonts.has(b"F1") && fonts.len() > 1, "{fonts:?}");
    }

    fn with_outline(bytes: Vec<u8>, pages: serde_json::Value, outline: serde_json::Value) -> Vec<u8> {
        let plan: Plan = serde_json::from_value(serde_json::json!({ "pages": pages, "outline": outline })).unwrap();
        let mut sources = HashMap::new();
        sources.insert(0, Source { bytes: Arc::new(bytes), kind: Kind::Pdf, password: None });
        build(&plan, &sources, &HashMap::new(), &embed::Files::new()).unwrap()
    }
    fn outline_titles(bytes: &[u8]) -> Vec<(String, ObjectId)> {
        let doc = Document::load_mem(bytes).unwrap();
        let Ok(top) = doc.catalog().unwrap().get(b"Outlines").and_then(|o| o.as_reference()) else { return Vec::new() };
        let mut at = doc.get_dictionary(top).unwrap().get(b"First").and_then(|o| o.as_reference()).ok();
        let mut out = Vec::new();
        while let Some(id) = at {
            let d = doc.get_dictionary(id).unwrap();
            let page = d.get(b"Dest").unwrap().as_array().unwrap()[0].as_reference().unwrap();
            out.push((lopdf::decode_text_string(d.get(b"Title").unwrap()).unwrap(), page));
            at = d.get(b"Next").and_then(|o| o.as_reference()).ok();
        }
        out
    }

    #[test]
    fn edited_bookmarks_alone_are_an_update_in_place() {
        let pdf = small_pdf();
        let page = serde_json::json!([{ "src": 0, "n": 1, "w": 200, "h": 200 }]);
        let out = with_outline(
            pdf.clone(),
            page.clone(),
            serde_json::json!([{ "title": "Chapter 一", "page": 0, "dest": ["XYZ", 0, 150, null] }]),
        );
        assert!(out.starts_with(&pdf), "the original bytes come first");
        let read = Document::load_mem(&out).unwrap();
        assert_eq!(outline_titles(&out), vec![("Chapter 一".to_string(), read.get_pages()[&1])]);
        // and an outline that was emptied is gone again
        let none = with_outline(out.clone(), page, serde_json::json!([]));
        assert!(outline_titles(&none).is_empty());
        // without bookmarks in the plan nothing is written at all
        assert_eq!(turned_none(pdf.clone()), pdf);
    }

    fn turned_none(bytes: Vec<u8>) -> Vec<u8> {
        let plan: Plan =
            serde_json::from_value(serde_json::json!({ "pages": [{ "src": 0, "n": 1, "w": 200, "h": 200 }] })).unwrap();
        let mut sources = HashMap::new();
        sources.insert(0, Source { bytes: Arc::new(bytes), kind: Kind::Pdf, password: None });
        build(&plan, &sources, &HashMap::new(), &embed::Files::new()).unwrap()
    }

    #[test]
    fn bookmarks_follow_the_pages_into_a_new_file() {
        // the page twice, with a blank page between: written whole, the bookmarks lead to the pages by their new places
        let pages = serde_json::json!([
            { "src": 0, "n": 1, "w": 200, "h": 200 },
            { "src": 0, "n": 0, "w": 200, "h": 200, "blank": true },
            { "src": 0, "n": 1, "w": 200, "h": 200 }
        ]);
        let out = with_outline(
            small_pdf(),
            pages,
            serde_json::json!([{ "title": "Third", "page": 2, "dest": ["Fit"] }, { "title": "Blank", "page": 1 }]),
        );
        let read = Document::load_mem(&out).unwrap();
        let p = read.get_pages();
        assert_eq!(p.len(), 3);
        assert_eq!(outline_titles(&out), vec![("Third".to_string(), p[&3]), ("Blank".to_string(), p[&2])]);
    }

    #[test]
    fn a_file_whose_xref_was_rebuilt_is_written_whole() {
        let bad = damaged(&small_pdf());
        let read = Document::load_mem(&bad).unwrap();
        assert!(read.xref_start == 0 || read.xref_recovery.is_some(), "lopdf had to repair it");
        let out = turned(bad.clone()).unwrap();
        assert!(!out.starts_with(&bad), "not appended to the damaged bytes");
        // written whole, its own table is sound: read again without any repair, the page turned
        let again = Document::load_mem(&out).unwrap();
        assert!(again.xref_start != 0 && again.xref_recovery.is_none(), "the new file's table is its own");
        let page = again.get_pages()[&1];
        assert_eq!(again.get_dictionary(page).unwrap().get(b"Rotate").unwrap().as_i64().unwrap(), 90);
    }

    fn saved(bytes: Vec<u8>, password: Option<&str>, lock: serde_json::Value) -> Result<Vec<u8>, Fail> {
        let plan: Plan = serde_json::from_value(serde_json::json!({
            "pages": [{ "src": 0, "n": 1, "w": 200, "h": 200 }],
            "lock": lock,
        }))
        .unwrap();
        let mut sources = HashMap::new();
        sources
            .insert(0, Source { bytes: Arc::new(bytes), kind: Kind::Pdf, password: password.map(|p| p.to_string()) });
        build(&plan, &sources, &HashMap::new(), &embed::Files::new())
    }
    fn source(bytes: &[u8], password: Option<&str>) -> Source {
        Source { bytes: Arc::new(bytes.to_vec()), kind: Kind::Pdf, password: password.map(|p| p.to_string()) }
    }
    /// The small file encrypted the old way (RC4, 128 bits), with an open password and a permissions password, and the
    /// permissions given.
    fn old_lock(user: &str, perms: &str, permissions: Permissions) -> Vec<u8> {
        let mut doc = Document::load_mem(&small_pdf()).unwrap();
        doc.trailer.set("ID", vec![Object::string_literal(b"0123456789abcdef".to_vec()); 2]);
        let state = EncryptionState::try_from(EncryptionVersion::V2 {
            document: &doc,
            owner_password: perms,
            user_password: user,
            key_length: 128,
            permissions,
        })
        .unwrap();
        doc.encrypt(&state).unwrap();
        let mut out = Vec::new();
        doc.save_to(&mut out).unwrap();
        out
    }
    /// The Encrypt dictionary's /V and /R, read from the bytes (lopdf sets it aside once it decrypts); None without one.
    fn revision(bytes: &[u8]) -> Option<(i64, i64)> {
        let raw = String::from_utf8_lossy(bytes);
        if !raw.contains("/Encrypt") {
            return None;
        }
        let v = raw.split("/V ").nth(1).and_then(|t| t.split(|c: char| !c.is_ascii_digit()).next()?.parse().ok())?;
        let r = raw.split("/R ").nth(1).and_then(|t| t.split(|c: char| !c.is_ascii_digit()).next()?.parse().ok())?;
        Some((v, r))
    }

    #[test]
    fn a_file_without_a_password_gets_one() {
        let out = saved(small_pdf(), None, serde_json::json!({ "password": "秘密 key" })).unwrap();
        assert_eq!(revision(&out), Some((5, 6)), "AES-256, revision 6");
        assert!(load(&source(&out, None)).is_err(), "it doesn't open without the password");
        let r = rights(&source(&out, Some("秘密 key")));
        assert!(r.encrypted && r.locked && r.permissions_password && !r.limited, "whoever knows it may do everything");
        assert!(rights(&source(&out, Some("wrong"))).writable == false);
    }

    #[test]
    fn a_password_is_changed_and_removed() {
        let old = old_lock("old", "boss", Permissions::all());
        let r = rights(&source(&old, Some("old")));
        assert!(r.encrypted && r.locked && !r.permissions_password && !r.limited);
        let changed = saved(old.clone(), Some("old"), serde_json::json!({ "password": "new" })).unwrap();
        assert_eq!(revision(&changed), Some((5, 6)));
        assert!(load(&source(&changed, Some("old"))).is_err(), "the old password no longer opens it");
        assert!(load(&source(&changed, Some("new"))).is_ok());
        let removed = saved(old, Some("old"), serde_json::json!({ "password": "" })).unwrap();
        assert_eq!(revision(&removed), None, "no encryption at all");
        assert_eq!(Document::load_mem(&removed).unwrap().get_pages().len(), 1);
    }

    #[test]
    fn a_limited_file_needs_its_permissions_password() {
        let limits = Permissions::PRINTABLE | Permissions::COPYABLE;
        let old = old_lock("", "boss", limits);
        let r = rights(&source(&old, None));
        assert!(r.encrypted && !r.locked && !r.permissions_password && r.limited && !r.modify);
        assert!(
            saved(old.clone(), None, serde_json::json!({ "password": "x" })).is_err(),
            "not without the permissions password"
        );
        assert!(saved(old.clone(), None, serde_json::json!({ "password": "" })).is_err());
        // with it: an open password is added, and the limits and the permissions password stay
        let r = rights(&source(&old, Some("boss")));
        assert!(r.permissions_password && r.limited && r.modify);
        let locked = saved(old, Some("boss"), serde_json::json!({ "password": "open" })).unwrap();
        assert_eq!(revision(&locked), Some((5, 6)));
        let opener = rights(&source(&locked, Some("open")));
        assert!(
            opener.locked && !opener.permissions_password && !opener.modify && opener.copy,
            "the limits are still there"
        );
        assert!(
            rights(&source(&locked, Some("boss"))).permissions_password,
            "and still lifted by the permissions password"
        );
        // and taken off again: it opens without a password, still limited
        let open = saved(locked, Some("boss"), serde_json::json!({ "password": "" })).unwrap();
        let r = rights(&source(&open, None));
        assert!(r.encrypted && !r.locked && r.limited && !r.modify);
    }

    #[test]
    fn without_a_lock_an_encrypted_file_keeps_its_own() {
        let old = old_lock("old", "boss", Permissions::all());
        let plan: Plan = serde_json::from_value(
            serde_json::json!({ "pages": [{ "src": 0, "n": 1, "w": 200, "h": 200, "rot": 90 }] }),
        )
        .unwrap();
        let mut sources = HashMap::new();
        sources.insert(0, source(&old, Some("old")));
        let out = build(&plan, &sources, &HashMap::new(), &embed::Files::new()).unwrap();
        assert!(out.starts_with(&old), "an update in place, encrypted as before");
        assert!(load(&source(&out, Some("old"))).is_ok());
    }

    fn crc32(data: &[u8]) -> u32 {
        let mut c = 0xFFFF_FFFFu32;
        for b in data {
            c ^= *b as u32;
            for _ in 0..8 {
                c = if c & 1 != 0 { (c >> 1) ^ 0xEDB8_8320 } else { c >> 1 };
            }
        }
        !c
    }

    fn chunk(kind: &[u8; 4], body: &[u8]) -> Vec<u8> {
        let mut out = (body.len() as u32).to_be_bytes().to_vec();
        out.extend_from_slice(kind);
        out.extend_from_slice(body);
        out.extend_from_slice(&crc32(&[kind.as_slice(), body].concat()).to_be_bytes());
        out
    }

    #[test]
    fn a_png_claiming_ten_billion_pixels_is_refused_before_decoding() {
        // a real PNG header for 100000 x 100000 RGBA, then one small compressed row: 70 GB if believed
        let mut ihdr = Vec::new();
        ihdr.extend_from_slice(&100_000u32.to_be_bytes());
        ihdr.extend_from_slice(&100_000u32.to_be_bytes());
        ihdr.extend_from_slice(&[8, 6, 0, 0, 0]);
        let png = [
            b"\x89PNG\r\n\x1a\n".as_slice(),
            &chunk(b"IHDR", &ihdr),
            &chunk(b"IDAT", &[0x78, 0x9C, 0x03, 0x00, 0x00, 0x00, 0x00, 0x01]),
            &chunk(b"IEND", &[]),
        ]
        .concat();
        assert_eq!(picture_size(&png), Some((100_000, 100_000)), "the header itself reads");
        let t = std::time::Instant::now();
        assert!(image_object(&mut Document::with_version("1.5"), &png).is_none());
        assert!(t.elapsed().as_secs() < 2);
    }

    #[test]
    fn an_ordinary_png_still_goes_in() {
        let mut png = Vec::new();
        image::DynamicImage::ImageRgba8(image::RgbaImage::from_pixel(3, 2, image::Rgba([10, 20, 30, 128])))
            .write_to(&mut std::io::Cursor::new(&mut png), image::ImageFormat::Png)
            .unwrap();
        let mut doc = Document::with_version("1.5");
        let (_, w, h) = image_object(&mut doc, &png).expect("placed");
        assert_eq!((w, h), (3, 2));
    }
}
