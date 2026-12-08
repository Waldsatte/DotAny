//! Taking a paragraph's old words out of a page. The words are found the way a reader draws them: the text state is
//! followed through the content, each string's place on the page worked out, and a string whose middle falls inside a
//! paragraph being replaced is swapped for a plain move of the same width. Everything after it on the line stays exactly
//! where it was; nothing else in the content changes.
//!
//! On the way it notes how each paragraph's words were written (`Seen`): the fonts, and the first word's size, spacing,
//! colour and stroke, so that new words go back in the same way.
//!
//! Words a page draws through a form (a Form XObject, drawn with `Do`: letterheads, stamps, and whole pages that
//! some programs write as one) are found the same way, inside the form. A form whose words are taken out is copied,
//! and the page draws the copy, since the same form may be drawn on other pages.

use crate::geom::Mat;
use lopdf::content::{Content, Operation};
use lopdf::{Dictionary, Document, Object, Stream};
use std::collections::HashMap;

/// How wide a font's codes are, read once per font.
struct Metrics {
    /// bytes per code: 1, 2, or mixed (a lead byte at or above 0x81 starts two)
    bytes: u8,
    widths: HashMap<u32, f32>,
    default: f32,
    /// glyph space to text space: 1/1000 for most, the FontMatrix for Type3
    scale: f32,
}

fn num(o: &Object) -> Option<f32> {
    match o {
        Object::Integer(i) => Some(*i as f32),
        Object::Real(r) => Some(*r),
        _ => None,
    }
}

fn deref<'a>(doc: &'a Document, o: &'a Object) -> &'a Object {
    doc.dereference(o).map(|(_, o)| o).unwrap_or(o)
}

fn metrics(doc: &Document, font: &Dictionary) -> Metrics {
    let subtype = font.get(b"Subtype").and_then(|o| o.as_name()).unwrap_or(b"");
    if subtype == b"Type0" {
        let enc = font.get(b"Encoding").map(|o| deref(doc, o)).ok();
        let enc_name =
            enc.and_then(|o| o.as_name().ok()).map(|n| String::from_utf8_lossy(n).into_owned()).unwrap_or_default();
        let bytes = if enc_name.is_empty()
            || enc_name.starts_with("Identity")
            || enc_name.contains("UCS2")
            || enc_name.contains("UTF16")
        {
            2
        } else if enc_name.contains("EUC")
            || enc_name.contains("GBK")
            || enc_name.contains("RKSJ")
            || enc_name.contains("B5")
            || enc_name.contains("ETen")
            || enc_name.contains("HKscs")
            || enc_name.contains("KSC")
            || enc_name.contains("GB-")
        {
            3
        } else {
            2
        };
        let identity = enc_name.is_empty() || enc_name.starts_with("Identity");
        let mut m = Metrics { bytes, widths: HashMap::new(), default: 1000.0, scale: 0.001 };
        let desc = font
            .get(b"DescendantFonts")
            .map(|o| deref(doc, o))
            .ok()
            .and_then(|o| o.as_array().ok())
            .and_then(|a| a.first())
            .map(|o| deref(doc, o))
            .and_then(|o| o.as_dict().ok());
        if let Some(d) = desc {
            if let Some(dw) = d.get(b"DW").ok().and_then(num) {
                m.default = dw;
            }
            // a CID is only the code itself with Identity; otherwise only the default width is known
            if identity {
                if let Ok(w) = d.get(b"W").map(|o| deref(doc, o)).and_then(|o| o.as_array()) {
                    let mut i = 0;
                    while i + 1 < w.len() {
                        let first = num(deref(doc, &w[i])).unwrap_or(0.0) as u32;
                        match deref(doc, &w[i + 1]) {
                            Object::Array(list) => {
                                for (k, v) in list.iter().enumerate() {
                                    m.widths.insert(first + k as u32, num(deref(doc, v)).unwrap_or(m.default));
                                }
                                i += 2;
                            }
                            last => {
                                let (Some(lastc), Some(v)) =
                                    (num(last), w.get(i + 2).map(|o| deref(doc, o)).and_then(num))
                                else {
                                    break;
                                };
                                for c in first..=(lastc as u32).min(first + 65535) {
                                    m.widths.insert(c, v);
                                }
                                i += 3;
                            }
                        }
                    }
                }
            }
        }
        return m;
    }
    let mut m = Metrics { bytes: 1, widths: HashMap::new(), default: 500.0, scale: 0.001 };
    let base = font
        .get(b"BaseFont")
        .and_then(|o| o.as_name())
        .map(|n| String::from_utf8_lossy(n).to_lowercase())
        .unwrap_or_default();
    if base.contains("courier") {
        m.default = 600.0;
    }
    if let Some(d) = font.get(b"FontDescriptor").map(|o| deref(doc, o)).ok().and_then(|o| o.as_dict().ok()) {
        if let Some(mw) = d.get(b"MissingWidth").ok().and_then(num) {
            if mw > 0.0 {
                m.default = mw;
            }
        }
    }
    if subtype == b"Type3" {
        if let Ok(fm) = font.get(b"FontMatrix").map(|o| deref(doc, o)).and_then(|o| o.as_array()) {
            m.scale = fm.first().map(|o| deref(doc, o)).and_then(num).unwrap_or(0.001);
        }
    }
    let first = font.get(b"FirstChar").ok().and_then(num).unwrap_or(0.0) as u32;
    if let Ok(w) = font.get(b"Widths").map(|o| deref(doc, o)).and_then(|o| o.as_array()) {
        for (k, v) in w.iter().enumerate() {
            m.widths.insert(first + k as u32, num(deref(doc, v)).unwrap_or(m.default));
        }
    }
    m
}

impl Metrics {
    /// Each code in the string with its width in glyph units, and whether it is the single-byte space.
    fn codes(&self, s: &[u8]) -> Vec<(f32, bool)> {
        let mut out = Vec::new();
        let mut i = 0;
        while i < s.len() {
            let (code, n) = match self.bytes {
                1 => (s[i] as u32, 1),
                3 if s[i] < 0x81 => (s[i] as u32, 1),
                _ if i + 1 < s.len() => (((s[i] as u32) << 8) | s[i + 1] as u32, 2),
                _ => (s[i] as u32, 1),
            };
            let w = self.widths.get(&code).copied().unwrap_or(if self.bytes == 3 && n == 1 {
                self.default / 2.0
            } else {
                self.default
            });
            out.push((w, n == 1 && code == 32));
            i += n;
        }
        out
    }
}

#[derive(Clone)]
struct TextState {
    ctm: Mat,
    tc: f32,
    tw: f32,
    th: f32,
    tl: f32,
    tfs: f32,
    rise: f32,
    font: Vec<u8>,
    /// the fill colour, as RGB from 0 to 1, and how many numbers `sc`/`scn` give in the current colour space
    fill: [f32; 3],
    fill_n: usize,
    /// the text rendering mode (2: filled and stroked, which is how a face without a bold one is made heavier) and
    /// the line width
    tr: i32,
    lw: f32,
}

/// How a paragraph's words were written, in the page's user space (which the window's page coordinates share at
/// scale 1): the first word's size, character and word spacing, fill colour, rendering mode and
/// line width; and every font the paragraph's words used, with how many strings each wrote, the most first.
#[derive(Clone, Debug)]
pub struct Seen {
    pub size: f32,
    pub tc: f32,
    pub tw: f32,
    pub color: [f32; 3],
    pub tr: i32,
    pub lw: f32,
    pub fonts: Vec<Used>,
}

/// A font a paragraph's words were written in: its dictionary (from the page's resources or, for words inside a form,
/// the form's), and how many strings it wrote.
#[derive(Clone, Debug)]
pub struct Used {
    /// the font's resource name, with the form it belongs to in front for a form's own fonts
    key: Vec<u8>,
    pub font: Option<Dictionary>,
    pub strings: usize,
}

fn cmyk(c: f32, m: f32, y: f32, k: f32) -> [f32; 3] {
    [(1.0 - c) * (1.0 - k), (1.0 - m) * (1.0 - k), (1.0 - y) * (1.0 - k)]
}

fn color(n: &[f32]) -> Option<[f32; 3]> {
    match n.len() {
        1 => Some([n[0]; 3]),
        3 => Some([n[0], n[1], n[2]]),
        4 => Some(cmyk(n[0], n[1], n[2], n[3])),
        _ => None,
    }
}

/// A form (a Form XObject, drawn with `Do`) whose words were taken out: a copy of it with the new content, to be
/// added to the file and named `name` in the resources of what draws it, which now draws the copy. The original stays
/// as it is, since other pages may draw it too. `inner` are the copies of forms it draws itself, which go into the
/// copy's own resources under their names.
pub struct NewForm {
    pub name: Vec<u8>,
    pub stream: Stream,
    pub inner: Vec<NewForm>,
}

/// What `cut` answers: the new content, how many strings were taken out of each paragraph (by index), how each
/// paragraph's words were written, and the forms the new content draws in place of the old ones.
pub type Cut = (Vec<u8>, Vec<usize>, Vec<Option<Seen>>, Vec<NewForm>);

/// How deep forms drawn inside forms are followed. Real files nest two or three deep; a form that draws itself would
/// go on for ever.
const DEEPEST: usize = 8;

/// The most a form's content may unpack to: a form claiming more is left as it is.
const FORM_LIMIT: usize = 64 << 20;

/// The page's own content and its resources; `inside` says, for a point in user space, whether it belongs to a
/// paragraph being replaced. Words drawn by the page's forms are found too.
pub fn cut(
    doc: &Document,
    content: &[u8],
    resources: &Dictionary,
    inside: &dyn Fn(f32, f32) -> Option<usize>,
    blocks: usize,
) -> Option<Cut> {
    let mut w = Walk {
        doc,
        inside,
        cache: HashMap::new(),
        seen: vec![None; blocks],
        found: vec![0; blocks],
        depth: 0,
        serial: 0,
    };
    let start = TextState {
        ctm: Mat::ID,
        tc: 0.0,
        tw: 0.0,
        th: 1.0,
        tl: 0.0,
        tfs: 0.0,
        rise: 0.0,
        font: Vec::new(),
        fill: [0.0; 3],
        fill_n: 1,
        tr: 0,
        lw: 1.0,
    };
    let (bytes, _, forms) = w.content(content, resources, b"", start)?;
    let Walk { mut seen, found, .. } = w;
    for s in seen.iter_mut().flatten() {
        s.fonts.sort_by(|a, b| b.strings.cmp(&a.strings));
    }
    Some((bytes, found, seen, forms))
}

struct Walk<'a> {
    doc: &'a Document,
    inside: &'a dyn Fn(f32, f32) -> Option<usize>,
    /// each font's widths, by its key (`Used::key`)
    cache: HashMap<Vec<u8>, Metrics>,
    seen: Vec<Option<Seen>>,
    found: Vec<usize>,
    depth: usize,
    /// copies of forms named so far
    serial: usize,
}

impl Walk<'_> {
    /// One content stream, the page's or a form's, with the resources it names things in; `scope` goes in front of
    /// its font names to tell them from another stream's. Answers the new content, whether anything in it (or in a
    /// form it draws) was taken out, and the copies of the forms it now draws.
    fn content(
        &mut self,
        content: &[u8],
        res: &Dictionary,
        scope: &[u8],
        mut st: TextState,
    ) -> Option<(Vec<u8>, bool, Vec<NewForm>)> {
        let doc = self.doc;
        let parsed = Content::decode(content).ok()?;
        let fonts = res.get(b"Font").map(|o| deref(doc, o)).ok().and_then(|o| o.as_dict().ok());
        let xobjects = res.get(b"XObject").map(|o| deref(doc, o)).ok().and_then(|o| o.as_dict().ok());
        let mut forms: Vec<NewForm> = Vec::new();
        let mut changed = false;
        let mut stack: Vec<TextState> = Vec::new();
        let (mut tm, mut tlm) = (Mat::ID, Mat::ID);
        let mut out: Vec<Operation> = Vec::with_capacity(parsed.operations.len());
        let f = |ops: &[Object], i: usize| ops.get(i).and_then(num).unwrap_or(0.0);

        for op in parsed.operations {
            let o = &op.operands;
            match op.operator.as_str() {
                "q" => stack.push(st.clone()),
                "Q" => {
                    if let Some(s) = stack.pop() {
                        st = s;
                    }
                }
                "cm" if o.len() == 6 => {
                    st.ctm = Mat([f(o, 0), f(o, 1), f(o, 2), f(o, 3), f(o, 4), f(o, 5)]).then(&st.ctm)
                }
                "BT" => {
                    tm = Mat::ID;
                    tlm = Mat::ID;
                }
                "g" => st.fill = [f(o, 0); 3],
                "rg" => st.fill = [f(o, 0), f(o, 1), f(o, 2)],
                "k" => st.fill = cmyk(f(o, 0), f(o, 1), f(o, 2), f(o, 3)),
                "cs" => {
                    st.fill_n = match o.first().and_then(|n| n.as_name().ok()) {
                        Some(b"DeviceGray") | Some(b"G") | Some(b"CalGray") => 1,
                        Some(b"DeviceCMYK") | Some(b"CMYK") => 4,
                        _ => 3,
                    };
                    st.fill = [0.0; 3];
                }
                "sc" | "scn" => {
                    let n: Vec<f32> = o.iter().filter_map(num).collect();
                    // the numbers say which space they are in when the space is a resource this doesn't read
                    if let Some(c) = color(&n).or_else(|| color(&n[..st.fill_n.min(n.len())])) {
                        st.fill = c;
                    }
                }
                "w" => st.lw = f(o, 0),
                "Tr" => st.tr = f(o, 0) as i32,
                "Tc" => st.tc = f(o, 0),
                "Tw" => st.tw = f(o, 0),
                "Tz" => st.th = f(o, 0) / 100.0,
                "TL" => st.tl = f(o, 0),
                "Ts" => st.rise = f(o, 0),
                "Tf" => {
                    st.font = o.first().and_then(|n| n.as_name().ok()).map(|n| n.to_vec()).unwrap_or_default();
                    st.tfs = f(o, 1);
                }
                "Td" => {
                    tlm = Mat::translate(f(o, 0), f(o, 1)).then(&tlm);
                    tm = tlm;
                }
                "TD" => {
                    st.tl = -f(o, 1);
                    tlm = Mat::translate(f(o, 0), f(o, 1)).then(&tlm);
                    tm = tlm;
                }
                "Tm" if o.len() == 6 => {
                    tlm = Mat([f(o, 0), f(o, 1), f(o, 2), f(o, 3), f(o, 4), f(o, 5)]);
                    tm = tlm;
                }
                "T*" => {
                    tlm = Mat::translate(0.0, -st.tl).then(&tlm);
                    tm = tlm;
                }
                "Do" => {
                    let name = o.first().and_then(|n| n.as_name().ok());
                    if let (Some(name), Some(xobjects)) = (name, xobjects) {
                        if let Some(form) = self.form(name, xobjects, res, &st) {
                            changed = true;
                            out.push(Operation::new("Do", vec![Object::Name(form.name.clone())]));
                            forms.push(form);
                            continue;
                        }
                    }
                }
                _ => {}
            }
            let show = matches!(op.operator.as_str(), "Tj" | "TJ" | "'" | "\"");
            if !show {
                out.push(op);
                continue;
            }
            // ' and " move to the next line first; " also sets the spacing
            if op.operator == "'" || op.operator == "\"" {
                if op.operator == "\"" {
                    st.tw = f(o, 0);
                    st.tc = f(o, 1);
                    out.push(Operation::new("Tw", vec![o[0].clone()]));
                    out.push(Operation::new("Tc", vec![o.get(1).cloned().unwrap_or(Object::Integer(0))]));
                }
                tlm = Mat::translate(0.0, -st.tl).then(&tlm);
                tm = tlm;
                out.push(Operation::new("T*", vec![]));
            }
            let key = [scope, b"/", &st.font].concat();
            let fd = fonts.and_then(|d| d.get(&st.font).ok()).map(|o| deref(doc, o)).and_then(|o| o.as_dict().ok());
            if !self.cache.contains_key(&key) {
                let m = fd.map(|d| metrics(doc, d)).unwrap_or(Metrics {
                    bytes: 1,
                    widths: HashMap::new(),
                    default: 500.0,
                    scale: 0.001,
                });
                self.cache.insert(key.clone(), m);
            }
            let m = &self.cache[&key];
            let items: Vec<Object> = match op.operator.as_str() {
                "TJ" => o.first().and_then(|a| a.as_array().ok()).cloned().unwrap_or_default(),
                "\"" => o.get(2).cloned().into_iter().collect(),
                _ => o.first().cloned().into_iter().collect(),
            };
            let mut kept: Vec<Object> = Vec::new();
            let mut any_cut = false;
            for item in items {
                match &item {
                    Object::String(s, _) => {
                        let mut w = 0.0;
                        for (gw, space) in m.codes(s) {
                            w += (gw * m.scale * st.tfs + st.tc + if space { st.tw } else { 0.0 }) * st.th;
                        }
                        // where the string's middle sits on the page, on its baseline
                        let mid = Mat::translate(w / 2.0, st.rise).then(&tm).then(&st.ctm);
                        let hit = (self.inside)(mid.0[4], mid.0[5]);
                        if let (Some(b), true) = (hit, st.tfs != 0.0 && st.th != 0.0) {
                            self.found[b] += 1;
                            any_cut = true;
                            let at = tm.then(&st.ctm).0;
                            let sx = (at[0] * at[0] + at[1] * at[1]).sqrt();
                            let sy = (at[2] * at[2] + at[3] * at[3]).sqrt();
                            let s = self.seen[b].get_or_insert_with(|| Seen {
                                size: st.tfs * sy,
                                tc: st.tc * st.th * sx,
                                tw: st.tw * st.th * sx,
                                color: st.fill,
                                tr: st.tr,
                                lw: st.lw * st.ctm.scale(),
                                fonts: Vec::new(),
                            });
                            match s.fonts.iter_mut().find(|u| u.key == key) {
                                Some(u) => u.strings += 1,
                                None => s.fonts.push(Used { key: key.clone(), font: fd.cloned(), strings: 1 }),
                            }
                            kept.push(Object::Real(-w * 1000.0 / (st.tfs * st.th)));
                        } else {
                            kept.push(item.clone());
                        }
                        tm = Mat::translate(w, 0.0).then(&tm);
                    }
                    other => {
                        let n = num(other).unwrap_or(0.0);
                        tm = Mat::translate(-n / 1000.0 * st.tfs * st.th, 0.0).then(&tm);
                        kept.push(item.clone());
                    }
                }
            }
            if !any_cut {
                // as it was, minus the line move already written for ' and "
                match op.operator.as_str() {
                    "'" | "\"" => out.push(Operation::new("Tj", vec![items_first(&op)])),
                    _ => out.push(op),
                }
                continue;
            }
            changed = true;
            // neighbouring numbers become one
            let mut merged: Vec<Object> = Vec::new();
            for k in kept {
                if let (Some(Object::Real(a)), Some(b)) =
                    (merged.last().cloned(), num(&k).filter(|_| !matches!(k, Object::String(..))))
                {
                    merged.pop();
                    merged.push(Object::Real(a + b));
                } else {
                    merged.push(k);
                }
            }
            out.push(Operation::new("TJ", vec![Object::Array(merged)]));
        }
        let bytes = Content { operations: out }.encode().ok()?;
        Some((bytes, changed, forms))
    }

    /// The form `name` drawn where the state `st` stands: its words are looked for as a reader draws them (its matrix
    /// on top of the current one, the state it is drawn in as its start). Answers a copy to draw instead when words
    /// were taken out of it, None when nothing in it changed or it isn't a form.
    fn form(&mut self, name: &[u8], xobjects: &Dictionary, res: &Dictionary, st: &TextState) -> Option<NewForm> {
        if self.depth >= DEEPEST {
            return None;
        }
        let doc = self.doc;
        let r = xobjects.get(name).ok()?;
        let id = r.as_reference().ok();
        let stream = deref(doc, r).as_stream().ok()?;
        if stream.dict.get(b"Subtype").and_then(|o| o.as_name()).ok() != Some(b"Form".as_slice()) {
            return None;
        }
        let content = stream.decompressed_content_with_limit(FORM_LIMIT).ok()?;
        let matrix = stream.dict.get(b"Matrix").ok().and_then(|o| deref(doc, o).as_array().ok()).and_then(|a| {
            let n: Vec<f32> = a.iter().filter_map(num).collect();
            (n.len() == 6).then(|| Mat([n[0], n[1], n[2], n[3], n[4], n[5]]))
        });
        // a form without resources of its own uses those of what draws it (older files do this)
        let own = stream.dict.get(b"Resources").ok().and_then(|o| deref(doc, o).as_dict().ok());
        let mut inner = st.clone();
        inner.ctm = matrix.unwrap_or(Mat::ID).then(&st.ctm);
        let scope = match id {
            Some((n, g)) => format!("{n} {g}").into_bytes(),
            None => [b"form/", name].concat(),
        };
        self.depth += 1;
        let walked = self.content(&content, own.unwrap_or(res), &scope, inner);
        self.depth -= 1;
        let (bytes, changed, inner) = walked?;
        if !changed {
            return None;
        }
        let mut copy = Stream::new(stream.dict.clone(), Vec::new());
        copy.set_plain_content(bytes);
        let _ = copy.compress();
        // the copies it draws itself go into resources of its own
        if own.is_none() && !inner.is_empty() {
            copy.dict.set("Resources", Object::Dictionary(res.clone()));
        }
        // a name the resources that draw it don't use, and no other copy in this walk has
        let new = loop {
            self.serial += 1;
            let n = [name, format!("DotAny{}", self.serial).as_bytes()].concat();
            if !xobjects.has(&n) {
                break n;
            }
        };
        Some(NewForm { name: new, stream: copy, inner })
    }
}

fn items_first(op: &Operation) -> Object {
    match op.operator.as_str() {
        "\"" => op.operands.get(2).cloned().unwrap_or(Object::String(vec![], lopdf::StringFormat::Literal)),
        _ => op.operands.first().cloned().unwrap_or(Object::String(vec![], lopdf::StringFormat::Literal)),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use lopdf::dictionary;

    /// A document with one form that writes "Hello" at (100, 700) in Helvetica 12, drawn by the page through `/Fm1`
    /// with `matrix` as the form's own; answers the page's resources.
    fn with_form(doc: &mut Document, matrix: Option<[f32; 6]>) -> Dictionary {
        let font = doc.add_object(dictionary! { "Type" => "Font", "Subtype" => "Type1", "BaseFont" => "Helvetica" });
        let mut dict = dictionary! {
            "Type" => "XObject",
            "Subtype" => "Form",
            "BBox" => vec![0.into(), 0.into(), 612.into(), 792.into()],
            "Resources" => dictionary! { "Font" => dictionary! { "F1" => font } },
        };
        if let Some(m) = matrix {
            dict.set("Matrix", m.iter().map(|v| Object::Real(*v)).collect::<Vec<_>>());
        }
        let form = doc.add_object(Stream::new(dict, b"BT /F1 12 Tf 100 700 Td (Hello) Tj ET".to_vec()));
        dictionary! { "XObject" => dictionary! { "Fm1" => form } }
    }

    const PAGE: &[u8] = b"q 1 0 0 1 0 0 cm /Fm1 Do Q";

    #[test]
    fn words_inside_a_form_are_found_and_taken_out_of_a_copy() {
        let mut doc = Document::with_version("1.7");
        let res = with_form(&mut doc, None);
        let (content, found, seen, forms) = cut(&doc, PAGE, &res, &|_, _| Some(0), 1).unwrap();
        assert_eq!(found, [1]);
        let s = seen[0].as_ref().unwrap();
        assert_eq!(s.size, 12.0);
        let font = s.fonts[0].font.as_ref().unwrap();
        assert_eq!(font.get(b"BaseFont").unwrap().as_name().unwrap(), b"Helvetica");
        // the page draws a copy, under a new name; the copy no longer writes the words
        assert_eq!(forms.len(), 1);
        assert_eq!(forms[0].name, b"Fm1DotAny1");
        assert!(String::from_utf8_lossy(&content).contains("/Fm1DotAny1 Do"));
        let copy = forms[0].stream.decompressed_content().unwrap_or_else(|_| forms[0].stream.content.clone());
        assert!(!String::from_utf8_lossy(&copy).contains("Hello"));
        assert_eq!(forms[0].stream.dict.get(b"Subtype").unwrap().as_name().unwrap(), b"Form");
    }

    #[test]
    fn a_forms_matrix_counts_and_a_form_with_nothing_taken_stays() {
        let mut doc = Document::with_version("1.7");
        let res = with_form(&mut doc, Some([2.0, 0.0, 0.0, 2.0, 0.0, 0.0]));
        // drawn twice as large, the words sit at (200, 1400) and are 24 high
        let at = std::cell::Cell::new((0.0, 0.0));
        let (_, found, seen, _) = cut(
            &doc,
            PAGE,
            &res,
            &|x, y| {
                at.set((x, y));
                Some(0)
            },
            1,
        )
        .unwrap();
        assert_eq!(found, [1]);
        assert_eq!(seen[0].as_ref().unwrap().size, 24.0);
        assert!(at.get().0 > 200.0 && at.get().1 == 1400.0, "{:?}", at.get());
        // nothing inside a paragraph: the page draws the form as before
        let (content, found, _, forms) = cut(&doc, PAGE, &res, &|_, _| None, 1).unwrap();
        assert_eq!(found, [0]);
        assert!(forms.is_empty());
        assert!(String::from_utf8_lossy(&content).contains("/Fm1 Do"));
    }
}
