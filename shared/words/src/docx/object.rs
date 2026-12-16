//! Embedded objects (OLE) drawn anew: a chemical structure, handed back from another program, written as ChemDraw's own
//! embedded object. Word keeps such an object as a VML shape showing its preview (`v:imagedata`) and an `o:OLEObject`
//! naming its storage, a compound file whose `CONTENTS` stream is the program's own file (for ChemDraw, its CDX). Word
//! with ChemDraw opens the storage to edit it; every other program shows the preview.

use super::xml::{self, El, escape_attr};
use std::collections::HashMap;
use std::io::{Cursor, Read, Write};

/// The name ChemDraw registers its embedded objects under (their ProgID), the version every ChemDraw since 6.0 opens.
pub const CHEMDRAW: &str = "ChemDraw.Document.6.0";
/// ChemDraw's class (CLSID), which its storages carry: 41BA6D21-A02E-11CE-8FD9-0020AFD1F20C.
const CHEMDRAW_CLASS: u128 = 0x41BA_6D21_A02E_11CE_8FD9_0020_AFD1_F20C;
/// The stream that holds the program's own file.
const CONTENTS: &str = "/CONTENTS";
/// A size Word can still lay out: 22 inches, in points.
const LARGEST: f64 = 1584.0;

/// The program of the one embedded object in a paragraph, where it can be drawn anew here: an object embedded (not
/// linked) with a preview, both found through the file's relationships.
pub(crate) fn program(p: &El, rels: &HashMap<String, String>) -> Option<String> {
    let mut objects = Vec::new();
    all(p, "w:object", &mut objects);
    let [object] = objects.as_slice() else { return None };
    let ole = object.find("o:OLEObject")?;
    if ole.attr("Type").as_deref() != Some("Embed") || !rels.contains_key(&ole.attr("r:id")?) {
        return None;
    }
    let preview = object.find("v:shape")?.find("v:imagedata")?.attr("r:id")?;
    if !rels.contains_key(&preview) {
        return None;
    }
    ole.attr("ProgID").filter(|p| !p.trim().is_empty())
}

/// An object's size on the page, in points: its shape's style width and height, or else the size Word recorded for it
/// (`w:dxaOrig`, `w:dyaOrig`, in twentieths of a point).
pub(crate) fn shown_size(p: &El) -> Option<[f64; 2]> {
    let mut objects = Vec::new();
    all(p, "w:object", &mut objects);
    let object = objects.first()?;
    let styled = object.find("v:shape").and_then(|s| s.attr("style")).and_then(|style| {
        let of = |key: &str| {
            style.split(';').find_map(|part| {
                let (k, v) = part.split_once(':')?;
                if k.trim() == key { length_pt(v.trim()) } else { None }
            })
        };
        Some([of("width")?, of("height")?])
    });
    let recorded = || {
        let twips = |k: &str| object.attr(k)?.trim().parse::<f64>().ok().map(|v| v / 20.0);
        Some([twips("w:dxaOrig")?, twips("w:dyaOrig")?])
    };
    styled.or_else(recorded).filter(|[w, h]| w.is_finite() && h.is_finite() && *w > 0.0 && *h > 0.0)
}

/// A CSS length of a VML style in points; a bare number is in pixels at 96 to the inch.
fn length_pt(v: &str) -> Option<f64> {
    let (num, unit) = v.split_at(v.find(|c: char| c.is_ascii_alphabetic()).unwrap_or(v.len()));
    let n = num.trim().parse::<f64>().ok()?;
    Some(match unit {
        "pt" => n,
        "in" => n * 72.0,
        "cm" => n * 72.0 / 2.54,
        "mm" => n * 72.0 / 25.4,
        "pc" => n * 12.0,
        "" | "px" => n * 0.75,
        _ => return None,
    })
}

fn all<'a>(el: &'a El, name: &str, out: &mut Vec<&'a El>) {
    for e in el.els() {
        if e.name == name {
            out.push(e);
        }
        all(e, name, out);
    }
}

/// The relationship of the storage of the embedded object in a paragraph as the file has it.
pub(crate) fn storage_rel(raw: &str) -> Option<String> {
    xml::parse(raw)?.find("w:object")?.find("o:OLEObject")?.attr("r:id")
}

/// The program's own file inside an object's storage.
pub(crate) fn contents(storage: &[u8]) -> Option<Vec<u8>> {
    let mut file = cfb::CompoundFile::open(Cursor::new(storage)).ok()?;
    let mut out = Vec::new();
    file.open_stream(CONTENTS).ok()?.read_to_end(&mut out).ok()?;
    Some(out)
}

/// The storage with its program's file replaced; its other streams and its class stay as they were.
pub(crate) fn with_contents(storage: &[u8], contents: &[u8]) -> Option<Vec<u8>> {
    let mut file = cfb::CompoundFile::open(Cursor::new(storage.to_vec())).ok()?;
    if !file.is_stream(CONTENTS) {
        return None;
    }
    write_contents(&mut file, contents)?;
    Some(file.into_inner().into_inner())
}

fn write_contents(file: &mut cfb::CompoundFile<Cursor<Vec<u8>>>, contents: &[u8]) -> Option<()> {
    let mut stream = file.create_stream(CONTENTS).ok()?;
    stream.write_all(contents).ok()?;
    stream.flush().ok()?;
    drop(stream);
    file.flush().ok()
}

/// A new ChemDraw storage around a CDX: the streams ChemDraw itself writes (`\x01CompObj` naming the program,
/// `\x01Ole`, `\x03ObjInfo`) and the drawing in `CONTENTS`, under ChemDraw's class.
pub(crate) fn chemdraw(contents: &[u8]) -> Option<Vec<u8>> {
    let mut file = cfb::CompoundFile::create(Cursor::new(Vec::new())).ok()?;
    file.set_storage_clsid("/", uuid::Uuid::from_u128(CHEMDRAW_CLASS)).ok()?;
    let streams: [(&str, Vec<u8>); 3] = [
        ("/\u{1}CompObj", comp_obj()),
        // version 0x02000001, flags 8, no link: as ChemDraw writes it
        ("/\u{1}Ole", [1, 0, 0, 2, 8, 0, 0, 0].into_iter().chain([0; 12]).collect()),
        // an embedded object drawn as its content
        ("/\u{3}ObjInfo", vec![0, 0, 3, 0, 1, 0]),
    ];
    for (name, bytes) in streams {
        let mut s = file.create_stream(name).ok()?;
        s.write_all(&bytes).ok()?;
    }
    write_contents(&mut file, contents)?;
    Some(file.into_inner().into_inner())
}

/// The `\x01CompObj` stream (MS-OLEDS CompObjStream): the class, the name people see, the clipboard format and the
/// ProgID, each a length-prefixed ANSI string, then the Unicode marker with no Unicode strings.
fn comp_obj() -> Vec<u8> {
    let mut out = vec![1, 0, 0xFE, 0xFF, 3, 0x0A, 0, 0, 0xFF, 0xFF, 0xFF, 0xFF];
    out.extend_from_slice(&uuid::Uuid::from_u128(CHEMDRAW_CLASS).to_bytes_le());
    for s in ["CS ChemDraw Drawing", "ChemDraw Interchange Format", CHEMDRAW] {
        out.extend_from_slice(&(s.len() as u32 + 1).to_le_bytes());
        out.extend_from_slice(s.as_bytes());
        out.push(0);
    }
    out.extend_from_slice(&0x71B2_39F4u32.to_le_bytes());
    out.extend_from_slice(&[0; 12]);
    out
}

/// A size in points as VML writes one: two decimals at most.
fn pt(v: f64) -> String {
    let s = format!("{:.2}", v);
    s.trim_end_matches('0').trim_end_matches('.').to_string()
}

/// A size Word can lay out, or none.
pub(crate) fn size(w: f64, h: f64) -> Option<(f64, f64)> {
    let ok = |v: f64| v.is_finite() && v > 0.0;
    if !ok(w) || !ok(h) {
        return None;
    }
    let shrink = (LARGEST / w.max(h)).min(1.0);
    Some((w * shrink, h * shrink))
}

/// The start tag of an element with these attributes set (and nothing else changed).
fn retag(src: &str, el: &El, set: &[(&str, String)]) -> String {
    let empty = src[el.start..el.inner_start].ends_with("/>");
    let names: Vec<&str> = set.iter().map(|(n, _)| *n).collect();
    let mut attrs = super::xml_attrs_without(&el.attrs, &names);
    for (n, v) in set {
        attrs.push_str(&format!(" {n}=\"{}\"", escape_attr(v)));
    }
    format!("<{}{attrs}{}", el.name, if empty { "/>" } else { ">" })
}

/// A shape's style with its width and height set; the rest of it as it was.
fn restyle(style: &str, w: f64, h: f64) -> String {
    let mut out: Vec<String> = style
        .split(';')
        .map(str::trim)
        .filter(|d| !d.is_empty())
        .filter(|d| {
            let key = d.split(':').next().unwrap_or("").trim().to_ascii_lowercase();
            key != "width" && key != "height"
        })
        .map(str::to_string)
        .collect();
    out.push(format!("width:{}pt", pt(w)));
    out.push(format!("height:{}pt", pt(h)));
    out.join(";")
}

/// The paragraph of an object as the file has it, now with another preview and storage, at another size.
pub(crate) fn remade(raw: &str, preview: &str, storage: &str, w: f64, h: f64) -> Option<String> {
    let p = xml::parse(raw)?;
    let object = p.find("w:object")?;
    let shape = object.find("v:shape")?;
    let image = shape.find("v:imagedata")?;
    let ole = object.find("o:OLEObject")?;
    let style = restyle(&shape.attr("style").unwrap_or_default(), w, h);
    let mut edits = [
        (object.start, object.inner_start, retag(raw, object, &twips(w, h))),
        (shape.start, shape.inner_start, retag(raw, shape, &[("style", style)])),
        (image.start, image.inner_start, retag(raw, image, &[("r:id", preview.to_string())])),
        (ole.start, ole.inner_start, retag(raw, ole, &[("r:id", storage.to_string())])),
    ];
    edits.sort_by_key(|e| std::cmp::Reverse(e.0));
    let mut out = raw.to_string();
    for (from, to, tag) in edits {
        out.replace_range(from..to, &tag);
    }
    Some(out)
}

/// The object's size as Word keeps it besides the shape's: its original size, in twentieths of a point.
fn twips(w: f64, h: f64) -> [(&'static str, String); 2] {
    [("w:dxaOrig", ((w * 20.0).round() as i64).to_string()), ("w:dyaOrig", ((h * 20.0).round() as i64).to_string())]
}

/// The namespaces a new object's paragraph uses besides Word's own, for the document's root to declare.
pub(crate) const NAMESPACES: [(&str, &str); 3] = [
    ("v", "urn:schemas-microsoft-com:vml"),
    ("o", "urn:schemas-microsoft-com:office:office"),
    ("r", "http://schemas.openxmlformats.org/officeDocument/2006/relationships"),
];

/// Word's picture frame shape type (`_x0000_t75`), which every object's shape takes.
const FRAME: &str = concat!(
    r#"<v:shapetype id="_x0000_t75" coordsize="21600,21600" o:spt="75" o:preferrelative="t" path="m@4@5l@4@11@9@11@9@5xe" filled="f" stroked="f">"#,
    r#"<v:stroke joinstyle="miter"/><v:formulas><v:f eqn="if lineDrawn pixelLineWidth 0"/><v:f eqn="sum @0 1 0"/>"#,
    r#"<v:f eqn="sum 0 0 @1"/><v:f eqn="prod @2 1 2"/><v:f eqn="prod @3 21600 pixelWidth"/><v:f eqn="prod @3 21600 pixelHeight"/>"#,
    r#"<v:f eqn="sum @0 0 1"/><v:f eqn="prod @6 1 2"/><v:f eqn="prod @7 21600 pixelWidth"/><v:f eqn="sum @8 21600 0"/>"#,
    r#"<v:f eqn="prod @7 21600 pixelHeight"/><v:f eqn="sum @10 21600 0"/></v:formulas>"#,
    r#"<v:path o:extrusionok="f" gradientshapeok="t" o:connecttype="rect"/><o:lock v:ext="edit" aspectratio="t"/></v:shapetype>"#,
);

/// A paragraph of its own holding a new ChemDraw object. `n` tells it from the others: its shape's id and its object id
/// (which Word uses to name the storage when it saves as .doc) come from it.
pub(crate) fn fresh(preview: &str, storage: &str, w: f64, h: f64, n: u64) -> String {
    let [(_, dxa), (_, dya)] = twips(w, h);
    let shape = format!("_x0000_i{}", 5000 + n % 90_000);
    let object = 1_000_000_000 + n % 900_000_000;
    format!(
        concat!(
            r#"<w:p><w:r><w:object w:dxaOrig="{dxa}" w:dyaOrig="{dya}">{frame}"#,
            r##"<v:shape id="{shape}" type="#_x0000_t75" style="width:{w}pt;height:{h}pt" o:ole="">"##,
            r#"<v:imagedata r:id="{preview}" o:title=""/></v:shape>"#,
            r#"<o:OLEObject Type="Embed" ProgID="{prog}" ShapeID="{shape}" DrawAspect="Content" ObjectID="_{object}" r:id="{storage}"/>"#,
            r#"</w:object></w:r></w:p>"#
        ),
        dxa = dxa,
        dya = dya,
        frame = FRAME,
        shape = shape,
        w = pt(w),
        h = pt(h),
        preview = escape_attr(preview),
        prog = CHEMDRAW,
        object = object,
        storage = escape_attr(storage),
    )
}

/// The document's beginning (up to its body) with these namespaces declared on its root, where it doesn't already.
pub(crate) fn declared(head: &str, namespaces: &[(&str, &str)]) -> String {
    // the root's start tag: the first one that isn't the XML declaration, a comment or a processing instruction
    let mut at = 0;
    let start = loop {
        let Some(i) = head[at..].find('<').map(|i| at + i) else { return head.to_string() };
        match head[i + 1..].chars().next() {
            Some('?') | Some('!') => at = i + 1,
            Some(_) => break i,
            None => return head.to_string(),
        }
    };
    let mut quote = None;
    let mut end = None;
    for (i, c) in head[start..].char_indices() {
        match (quote, c) {
            (Some(q), c) if c == q => quote = None,
            (None, '"' | '\'') => quote = Some(c),
            (None, '>') => {
                end = Some(start + i);
                break;
            }
            _ => {}
        }
    }
    let Some(mut end) = end else { return head.to_string() };
    if head[..end].ends_with('/') {
        end -= 1;
    }
    let tag = &head[start..end];
    let missing: String = namespaces
        .iter()
        .filter(|(p, _)| !tag.contains(&format!("xmlns:{p}=")))
        .map(|(p, uri)| format!(" xmlns:{p}=\"{uri}\""))
        .collect();
    format!("{}{missing}{}", &head[..end], &head[end..])
}
