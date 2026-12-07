//! How a paragraph about to be edited was written, read from the page itself rather than guessed from how it looks:
//! the computer's own fonts that stand for its fonts (`fontnames.rs`), and its size, colour, spacing and weight. The
//! window shows the new words with these, and the save writes them with the same, so an edited paragraph keeps its
//! look.

use crate::embed;
use crate::fontnames::{self, is_cjk};
use crate::geom::Mat;
use crate::save::{self, Fail, Source};
use crate::sysfonts;
use crate::textcut;
use lopdf::{Dictionary, Document, Object};
use serde::{Deserialize, Serialize};

/// A paragraph as the window found it: where its words are, in the window's page coordinates at scale 1, and the words.
#[derive(Deserialize)]
pub struct Para {
    pub x: f32,
    pub y: f32,
    pub w: f32,
    pub h: f32,
    #[serde(default)]
    pub text: String,
}

/// The answer for one paragraph. `fonts` are families of the computer's own (as CSS names them too), the one for the
/// paragraph's Latin letters before the one for its Chinese characters, empty when none stands for its font; sizes and
/// spacing are in the window's page units.
#[derive(Serialize, Debug)]
pub struct ParaStyle {
    pub fonts: Vec<String>,
    pub size: f32,
    pub color: String,
    pub bold: bool,
    /// the main font has a bold face of its own; otherwise bold is the regular one stroked heavier
    pub bold_face: bool,
    pub stroke: f32,
    pub tc: f32,
    pub tw: f32,
}

/// The PDF read once and kept while the window asks about its pages (a Word export asks about every page): the last
/// few, known by the bytes the window holds for them. The bytes are kept with it, so they are the same ones while kept.
fn parsed(src: &Source) -> Result<std::sync::Arc<Document>, Fail> {
    use std::sync::{Arc, Mutex};
    type Kept = Vec<(Arc<Vec<u8>>, Arc<Document>)>;
    static KEPT: Mutex<Kept> = Mutex::new(Vec::new());
    if let Some((_, d)) =
        KEPT.lock().unwrap_or_else(|e| e.into_inner()).iter().find(|(b, _)| Arc::ptr_eq(b, &src.bytes))
    {
        return Ok(d.clone());
    }
    let d = Arc::new(save::load(src)?);
    let mut kept = KEPT.lock().unwrap_or_else(|e| e.into_inner());
    kept.retain(|(b, _)| !Arc::ptr_eq(b, &src.bytes));
    kept.insert(0, (src.bytes.clone(), d.clone()));
    kept.truncate(3);
    Ok(d)
}

fn deref<'a>(doc: &'a Document, o: &'a Object) -> &'a Object {
    doc.dereference(o).map(|(_, o)| o).unwrap_or(o)
}

/// A text string in a PDF (a descriptor's `/FontFamily`): UTF-16 when it starts with the byte order mark, else as
/// `fontnames::decode` reads a name.
fn text(bytes: &[u8]) -> String {
    match bytes {
        [0xFE, 0xFF, rest @ ..] => {
            let units: Vec<u16> = rest.chunks_exact(2).map(|c| u16::from_be_bytes([c[0], c[1]])).collect();
            String::from_utf16_lossy(&units)
        }
        _ => fontnames::decode(bytes),
    }
}

/// A font's names, the most telling first (its `/BaseFont`, then its descriptor's `/FontName` and `/FontFamily`), and
/// what its descriptor says: serif, fixed pitch, bold.
fn describe(doc: &Document, font: &Dictionary) -> (Vec<String>, bool, bool, bool) {
    let name = font.get(b"BaseFont").ok().and_then(|o| o.as_name().ok()).map(fontnames::decode).unwrap_or_default();
    // a composite font's descriptor is its descendant's
    let desc_of = |d: &Dictionary| -> Option<Dictionary> {
        d.get(b"FontDescriptor").ok().map(|o| deref(doc, o)).and_then(|o| o.as_dict().ok()).cloned()
    };
    let desc = desc_of(font).or_else(|| {
        font.get(b"DescendantFonts")
            .ok()
            .map(|o| deref(doc, o))
            .and_then(|o| o.as_array().ok())
            .and_then(|a| a.first())
            .map(|o| deref(doc, o))
            .and_then(|o| o.as_dict().ok())
            .and_then(desc_of)
    });
    let flags = desc.as_ref().and_then(|d| d.get(b"Flags").ok()).and_then(|o| o.as_i64().ok()).unwrap_or(0);
    let weight = desc
        .as_ref()
        .and_then(|d| d.get(b"FontWeight").ok())
        .and_then(|o| o.as_float().ok().or_else(|| o.as_i64().ok().map(|i| i as f32)))
        .unwrap_or(400.0);
    let bold = fontnames::says_bold(&name) || weight >= 600.0 || flags & (1 << 18) != 0;
    let mut names = vec![name];
    if let Some(d) = &desc {
        let get = |key: &[u8]| d.get(key).ok().map(|o| deref(doc, o));
        if let Some(n) = get(b"FontName").and_then(|o| o.as_name().ok()) {
            names.push(fontnames::decode(n));
        }
        if let Some(Object::String(s, _)) = get(b"FontFamily") {
            names.push(text(s));
        }
    }
    (names, flags & 2 != 0, flags & 1 != 0, bold)
}

fn hex(c: [f32; 3]) -> String {
    let b = |v: f32| (v.clamp(0.0, 1.0) * 255.0).round() as u8;
    format!("#{:02X}{:02X}{:02X}", b(c[0]), b(c[1]), b(c[2]))
}

/// Page `n` (from 1) of the open file; `vt` is the window's viewport transform at scale 1 and `h` the page's height,
/// as a save's plan gives them. One answer per paragraph, None for one whose words weren't found in the page's content
/// or the forms it draws.
pub fn styles(src: &Source, n: u32, vt: &[f32], h: f32, paras: &[Para]) -> Result<Vec<Option<ParaStyle>>, Fail> {
    let doc = parsed(src)?;
    let page = *doc.get_pages().get(&n).ok_or_else(|| Fail::Other(format!("no page {n}")))?;
    let to_user = if vt.len() == 6 { Mat::from(vt).invert() } else { Mat([1.0, 0.0, 0.0, -1.0, 0.0, h]) };
    let to_view = to_user.invert();
    let content = doc.get_page_content(page);
    let res = doc
        .get_dictionary(page)
        .ok()
        .and_then(|d| d.get(b"Resources").ok())
        .map(|o| deref(&doc, o))
        .and_then(|o| o.as_dict().ok())
        .cloned()
        .unwrap_or_default();
    let inside = |x: f32, y: f32| -> Option<usize> {
        let (vx, vy) = to_view.apply(x, y);
        paras.iter().position(|r| vx >= r.x - 1.0 && vx <= r.x + r.w + 1.0 && vy >= r.y - 1.0 && vy <= r.y + r.h + 1.0)
    };
    let Some((_, _, seen, _)) = textcut::cut(&doc, &content, &res, &inside, paras.len()) else {
        return Ok(paras.iter().map(|_| None).collect());
    };
    Ok(seen
        .into_iter()
        .zip(paras)
        .map(|(s, p)| {
            let s = s?;
            let cjk = p.text.chars().any(is_cjk);
            let mut families: Vec<String> = Vec::new();
            let mut bold = false;
            for (k, used) in s.fonts.iter().enumerate() {
                let Some(font) = &used.font else { continue };
                let (names, serif, fixed, b) = describe(&doc, font);
                let names: Vec<&str> = names.iter().map(String::as_str).collect();
                // the weight of the paragraph is its first, most used font's
                if k == 0 {
                    bold = b;
                }
                // the very font the PDF names, when it is installed here; else the table's (fontnames.rs)
                let same = names.iter().find_map(|n| sysfonts::find(n));
                let table = fontnames::families(&names, serif, fixed, cjk).into_iter().map(String::from);
                for f in same.into_iter().chain(table) {
                    let known = families.iter().any(|g| fontnames::clean(g) == fontnames::clean(&f));
                    if !known && embed::available(&f).is_some() {
                        families.push(f);
                    }
                }
            }
            // the font for Latin letters first: a page's CSS falls through to the next for what a font doesn't have
            families.sort_by_key(|f| embed::has_cjk(f));
            // whether the face the paragraph mostly shows (its Chinese one in a Chinese paragraph) has a bold of its own
            let main = families.iter().find(|f| embed::has_cjk(f) == cjk).or(families.first());
            let real_bold = main.and_then(|f| embed::available(f)).unwrap_or(false);
            // the original's own heavier stroke when it had one; a bold face drawn heavier when there is none
            let stroke = if s.tr == 2 && s.lw > 0.0 {
                s.lw
            } else if bold && !real_bold && !families.is_empty() {
                s.size * 0.03
            } else {
                0.0
            };
            Some(ParaStyle {
                fonts: families,
                size: s.size,
                color: hex(s.color),
                bold,
                bold_face: real_bold,
                stroke,
                tc: s.tc,
                tw: s.tw,
            })
        })
        .collect())
}

/// A font a PDF uses: the name it gives (without a subset's tag), whether the file carries it, and the family installed
/// on this computer that is that font, if one is.
#[derive(Serialize)]
pub struct DocFont {
    pub name: String,
    pub embedded: bool,
    pub installed: Option<sysfonts::Listed>,
}

/// The fonts a PDF's pages use, in the order they come: each page's resources (or the ones it inherits) and those of the
/// forms its content draws. Only dictionaries are read, never a page's content, so a long file answers at once. A name
/// used by several fonts (the subsets a converter writes per page) is given once.
pub fn doc_fonts(src: &Source) -> Result<Vec<DocFont>, Fail> {
    let doc = parsed(src)?;
    let mut out: Vec<DocFont> = Vec::new();
    let mut forms = std::collections::BTreeSet::new();
    for (_, page) in doc.get_pages() {
        let Some(res) = resources_of(&doc, page) else { continue };
        fonts_in(&doc, res, 0, &mut forms, &mut out);
        if out.len() >= 200 {
            break;
        }
    }
    Ok(out)
}

/// A page's resources: its own, or the nearest ones up the page tree.
fn resources_of(doc: &Document, page: lopdf::ObjectId) -> Option<&Dictionary> {
    let mut id = page;
    for _ in 0..32 {
        let d = doc.get_dictionary(id).ok()?;
        if let Ok(r) = d.get(b"Resources") {
            return deref(doc, r).as_dict().ok();
        }
        id = d.get(b"Parent").ok()?.as_reference().ok()?;
    }
    None
}

fn fonts_in(
    doc: &Document,
    res: &Dictionary,
    depth: u32,
    forms: &mut std::collections::BTreeSet<lopdf::ObjectId>,
    out: &mut Vec<DocFont>,
) {
    if let Some(fonts) = res.get(b"Font").ok().map(|o| deref(doc, o)).and_then(|o| o.as_dict().ok()) {
        for (_, f) in fonts.iter() {
            let Some(font) = deref(doc, f).as_dict().ok() else { continue };
            // a Type3 font is shapes drawn by the page's own operators, under a name made up for the file: nothing
            // anyone could install
            if font.get(b"Subtype").ok().and_then(|o| o.as_name().ok()) == Some(b"Type3".as_slice()) {
                continue;
            }
            let (names, ..) = describe(doc, font);
            let Some(shown) = names.iter().map(|n| untagged(n)).find(|n| !n.is_empty()) else { continue };
            if out.iter().any(|d| d.name == shown) {
                continue;
            }
            let installed = names.iter().find_map(|n| sysfonts::find(n)).and_then(|f| sysfonts::listed(&f));
            out.push(DocFont { name: shown.to_string(), embedded: carried(doc, font), installed });
        }
    }
    if depth >= 8 {
        return;
    }
    let Some(xobjects) = res.get(b"XObject").ok().map(|o| deref(doc, o)).and_then(|o| o.as_dict().ok()) else {
        return;
    };
    for (_, x) in xobjects.iter() {
        let Ok(id) = x.as_reference() else { continue };
        if !forms.insert(id) {
            continue;
        }
        let Ok(Object::Stream(s)) = doc.get_object(id) else { continue };
        if s.dict.get(b"Subtype").ok().and_then(|o| o.as_name().ok()) != Some(b"Form".as_slice()) {
            continue;
        }
        if let Some(r) = s.dict.get(b"Resources").ok().map(|o| deref(doc, o)).and_then(|o| o.as_dict().ok()) {
            fonts_in(doc, r, depth + 1, forms, out);
        }
    }
}

/// A font's name without the tag a subset carries (`ABCDEF+`).
fn untagged(name: &str) -> &str {
    match name.split_once('+') {
        Some((tag, rest)) if tag.len() == 6 && tag.chars().all(|c| c.is_ascii_uppercase()) => rest,
        _ => name,
    }
}

/// Whether the file carries the font's glyphs: a Type 3 font is drawn by the file itself; any other has its font file
/// in its descriptor, or its descendant's.
fn carried(doc: &Document, font: &Dictionary) -> bool {
    if font.get(b"Subtype").ok().and_then(|o| o.as_name().ok()) == Some(b"Type3".as_slice()) {
        return true;
    }
    let has_file = |d: &Dictionary| {
        d.get(b"FontDescriptor")
            .ok()
            .map(|o| deref(doc, o))
            .and_then(|o| o.as_dict().ok())
            .is_some_and(|fd| [b"FontFile".as_slice(), b"FontFile2", b"FontFile3"].iter().any(|k| fd.has(k)))
    };
    has_file(font)
        || font
            .get(b"DescendantFonts")
            .ok()
            .map(|o| deref(doc, o))
            .and_then(|o| o.as_array().ok())
            .and_then(|a| a.first())
            .map(|o| deref(doc, o))
            .and_then(|o| o.as_dict().ok())
            .is_some_and(has_file)
}

/// The page's horizontal rules (a table's lines, a line under a heading) in the window's page coordinates at scale 1,
/// as [x0, y, x1, thickness]: thin filled rectangles and stroked straight lines in the page's own content. The window
/// never makes one paragraph of words with a rule between them, so a table's column isn't read as one paragraph.
/// Forms the content draws (XObjects) aren't looked into.
pub fn rules(src: &Source, n: u32, vt: &[f32], h: f32) -> Result<Vec<[f32; 4]>, Fail> {
    use lopdf::content::Content;
    let doc = parsed(src)?;
    let page = *doc.get_pages().get(&n).ok_or_else(|| Fail::Other(format!("no page {n}")))?;
    let to_user = if vt.len() == 6 { Mat::from(vt).invert() } else { Mat([1.0, 0.0, 0.0, -1.0, 0.0, h]) };
    let to_view = to_user.invert();
    let Ok(parsed) = Content::decode(&doc.get_page_content(page)) else { return Ok(Vec::new()) };
    let num = |o: &Object| o.as_float().ok().or_else(|| o.as_i64().ok().map(|i| i as f32)).unwrap_or(0.0);
    let mut ctm = Mat::ID;
    let mut stack: Vec<Mat> = Vec::new();
    // the path being built, in view coordinates: rectangles, and straight segments
    let mut rects: Vec<[f32; 4]> = Vec::new();
    let mut segs: Vec<[f32; 4]> = Vec::new();
    let (mut at, mut start) = ((0.0, 0.0), (0.0, 0.0));
    let mut out = Vec::new();
    for op in parsed.operations {
        let o = &op.operands;
        let view = |m: &Mat, x: f32, y: f32| {
            let (ux, uy) = m.apply(x, y);
            to_view.apply(ux, uy)
        };
        match op.operator.as_str() {
            "q" => stack.push(ctm),
            "Q" => ctm = stack.pop().unwrap_or(Mat::ID),
            "cm" if o.len() == 6 => {
                ctm = Mat([num(&o[0]), num(&o[1]), num(&o[2]), num(&o[3]), num(&o[4]), num(&o[5])]).then(&ctm)
            }
            "re" if o.len() == 4 => {
                let (x, y, w, hh) = (num(&o[0]), num(&o[1]), num(&o[2]), num(&o[3]));
                let (ax, ay) = view(&ctm, x, y);
                let (bx, by) = view(&ctm, x + w, y + hh);
                rects.push([ax.min(bx), ay.min(by), ax.max(bx), ay.max(by)]);
            }
            "m" if o.len() == 2 => {
                at = view(&ctm, num(&o[0]), num(&o[1]));
                start = at;
            }
            "l" if o.len() == 2 => {
                let to = view(&ctm, num(&o[0]), num(&o[1]));
                segs.push([at.0, at.1, to.0, to.1]);
                at = to;
            }
            "h" => {
                segs.push([at.0, at.1, start.0, start.1]);
                at = start;
            }
            "f" | "F" | "f*" | "B" | "B*" | "b" | "b*" | "S" | "s" => {
                let stroked = matches!(op.operator.as_str(), "S" | "s" | "B" | "B*" | "b" | "b*");
                for r in &rects {
                    // a rectangle drawn as a line: thin and long
                    if r[3] - r[1] <= 2.5 && r[2] - r[0] >= 5.0 {
                        out.push([r[0], (r[1] + r[3]) / 2.0, r[2], r[3] - r[1]]);
                    }
                }
                if stroked {
                    for s in &segs {
                        if (s[1] - s[3]).abs() < 0.5 && (s[2] - s[0]).abs() >= 5.0 {
                            out.push([s[0].min(s[2]), (s[1] + s[3]) / 2.0, s[0].max(s[2]), 0.0]);
                        }
                    }
                }
                rects.clear();
                segs.clear();
            }
            "n" | "W" | "W*" => {
                // a clipping path draws nothing
                if op.operator == "n" {
                    rects.clear();
                    segs.clear();
                }
            }
            _ => {}
        }
    }
    Ok(out)
}
