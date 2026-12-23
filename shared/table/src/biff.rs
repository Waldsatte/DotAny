//! XLS (BIFF8) formatting, read from the workbook stream itself: calamine reads an XLS's values and formulas, and this
//! adds what they look like — fonts, fills, borders, alignment and number formats (FONT, FORMAT, XF, PALETTE), column
//! widths and row heights, hidden and grouped rows and columns, merged cells, frozen panes and gridlines (WINDOW2,
//! PANE), hidden sheets, tab colours (SHEETEXT), links (HLINK), notes (NOTE, OBJ, TXO), list validations (DV),
//! conditional formats that compare values (CFHEADER, CF), page setup, and pictures, shapes, text boxes and charts
//! (MSODRAWINGGROUP, MSODRAWING, OBJ, the chart substreams).
//!
//! Only BIFF8 (Excel 97–2003) is read; anything this can't make sense of is left out, never an error: the values are
//! there whatever happens here (`merge`).

use crate::layers::{Sheet, key, note, rect};
use crate::style::{BOTTOM, Edge, LEFT, PALETTE, RIGHT, Style, Styles, TOP, builtin_numfmt, hex};
use serde_json::{Value, json};
use std::collections::HashMap;
use std::io::{Cursor, Read};

// ---------- bytes ----------

pub(crate) fn u8a(d: &[u8], at: usize) -> u8 {
    d.get(at).copied().unwrap_or(0)
}

pub(crate) fn u16a(d: &[u8], at: usize) -> u16 {
    d.get(at..at + 2).map(|b| u16::from_le_bytes([b[0], b[1]])).unwrap_or(0)
}

fn u32a(d: &[u8], at: usize) -> u32 {
    d.get(at..at + 4).map(|b| u32::from_le_bytes([b[0], b[1], b[2], b[3]])).unwrap_or(0)
}

fn f64a(d: &[u8], at: usize) -> f64 {
    d.get(at..at + 8).map(|b| f64::from_le_bytes(b.try_into().unwrap())).unwrap_or(0.0)
}

/// `cch` characters after a flags byte at `at`: Latin-1 bytes, or UTF-16 when the flag's low bit says so. The string and
/// where it ends (rich-text runs and Asian phonetic data after it are skipped).
pub(crate) fn chars(d: &[u8], at: usize, cch: usize) -> (String, usize) {
    let flags = u8a(d, at);
    let mut i = at + 1;
    let (runs, ext) = (flags & 0x08 != 0, flags & 0x04 != 0);
    let mut c_runs = 0;
    let mut cb_ext = 0;
    if runs {
        c_runs = u16a(d, i) as usize;
        i += 2;
    }
    if ext {
        cb_ext = u32a(d, i) as usize;
        i += 4;
    }
    let s = if flags & 1 != 0 {
        let end = (i + cch * 2).min(d.len());
        let units: Vec<u16> = d[i.min(end)..end].chunks_exact(2).map(|b| u16::from_le_bytes([b[0], b[1]])).collect();
        i = end;
        String::from_utf16_lossy(&units)
    } else {
        let end = (i + cch).min(d.len());
        let s = d[i.min(end)..end].iter().map(|b| *b as char).collect();
        i = end;
        s
    };
    (s, i + c_runs * 4 + cb_ext)
}

/// XLUnicodeString: a 16-bit count, flags, characters.
fn xl_string(d: &[u8], at: usize) -> (String, usize) {
    chars(d, at + 2, u16a(d, at) as usize)
}

/// ShortXLUnicodeString: an 8-bit count, flags, characters.
fn short_string(d: &[u8], at: usize) -> (String, usize) {
    chars(d, at + 1, u8a(d, at) as usize)
}

pub(crate) struct Rec<'a> {
    pub(crate) t: u16,
    pub(crate) d: &'a [u8],
}

/// The records from `at` to the end of the stream.
fn records(s: &[u8], mut at: usize) -> Vec<Rec<'_>> {
    let mut out = Vec::new();
    while at + 4 <= s.len() {
        let t = u16a(s, at);
        let len = u16a(s, at + 2) as usize;
        let end = (at + 4 + len).min(s.len());
        out.push(Rec { t, d: &s[at + 4..end] });
        at = end;
    }
    out
}

/// A record's data with the CONTINUE records after it.
fn joined(recs: &[Rec], i: usize) -> Vec<u8> {
    let mut v = recs[i].d.to_vec();
    for r in &recs[i + 1..] {
        if r.t != CONTINUE {
            break;
        }
        v.extend_from_slice(r.d);
    }
    v
}

const BOF: u16 = 0x0809;
const EOF: u16 = 0x000A;
const CONTINUE: u16 = 0x003C;

// ---------- the workbook's globals ----------

#[derive(Default, Clone)]
struct Font {
    name: String,
    sz: f64,
    b: bool,
    i: bool,
    s: bool,
    u: u8,
    icv: u16,
}

struct Bound {
    pos: usize,
    state: u8,
    dt: u8,
    name: String,
}

struct Globals {
    fonts: Vec<Font>,
    formats: HashMap<u16, String>,
    xfs: Vec<Vec<u8>>,
    palette: [u32; 64],
    bounds: Vec<Bound>,
    /// EXTERNSHEET: (supporting book, first sheet, last sheet)
    xti: Vec<(u16, u16, u16)>,
    /// defined names by their 1-based number: (name, sheet it belongs to (0: the workbook), its formula's bytes)
    names: Vec<(String, u16, Vec<u8>)>,
    blips: Vec<Option<String>>,
}

impl Globals {
    fn color(&self, icv: u16) -> Option<String> {
        match icv {
            0..=63 => Some(hex(self.palette[icv as usize])),
            _ => None,
        }
    }

    fn font(&self, ifnt: u16) -> Font {
        // there is no font 4: indices from 4 on are one past their place
        let at = if ifnt >= 4 { ifnt as usize - 1 } else { ifnt as usize };
        self.fonts.get(at).cloned().unwrap_or_default()
    }

    fn numfmt(&self, ifmt: u16) -> String {
        self.formats
            .get(&ifmt)
            .cloned()
            .or_else(|| builtin_numfmt(ifmt).map(str::to_string))
            .unwrap_or_else(|| "General".into())
    }

    /// The name of the worksheet at BOUNDSHEET index `i`, quoted for a reference where it needs it.
    fn sheet_ref_name(&self, i: usize) -> Option<String> {
        let n = &self.bounds.get(i)?.name;
        let plain = n.chars().all(|c| c.is_alphanumeric() || c == '_') && !n.chars().next()?.is_ascii_digit();
        Some(if plain { n.clone() } else { format!("'{}'", n.replace('\'', "''")) })
    }

    fn xf_style(&self, i: usize) -> Style {
        let Some(x) = self.xfs.get(i) else { return Style::default() };
        let f = self.font(u16a(x, 0));
        let mut s = Style {
            font: Some(f.name.clone()).filter(|n| !n.is_empty()),
            sz: Some(f.sz).filter(|z| *z > 0.0),
            b: Some(f.b),
            i: Some(f.i),
            s: Some(f.s),
            u: Some(
                match f.u {
                    1 | 0x21 => "single",
                    2 | 0x22 => "double",
                    _ => "",
                }
                .into(),
            ),
            color: if f.icv == 0x7FFF || f.icv == 64 { None } else { self.color(f.icv) },
            num_fmt: Some(self.numfmt(u16a(x, 2))),
            ..Default::default()
        };
        let align = u8a(x, 6);
        s.h = Some(
            match align & 7 {
                1 => "left",
                2 => "center",
                3 => "right",
                4 => "fill",
                5 => "justify",
                6 => "centerContinuous",
                7 => "distributed",
                _ => "general",
            }
            .into(),
        );
        s.wrap = Some(align & 8 != 0);
        s.v = Some(
            match (align >> 4) & 7 {
                0 => "top",
                1 => "center",
                3 => "justify",
                4 => "distributed",
                _ => "bottom",
            }
            .into(),
        );
        let rot = u8a(x, 7);
        s.rot = Some(rot as i32);
        s.indent = Some((u8a(x, 8) & 0x0F) as u32);
        let b1 = u32a(x, 10);
        let b2 = u32a(x, 14);
        let line = |dg: u32| -> Option<&'static str> {
            Some(match dg {
                1 => "thin",
                2 => "medium",
                3 => "dashed",
                4 => "dotted",
                5 => "thick",
                6 => "double",
                7 => "hair",
                8 => "mediumDashed",
                9 => "dashDot",
                10 => "mediumDashDot",
                11 => "dashDotDot",
                12 => "mediumDashDotDot",
                13 => "slantDashDot",
                _ => return None,
            })
        };
        let edge = |dg: u32, icv: u32| {
            line(dg).map(|st| Edge { style: st.into(), color: self.color(icv as u16).or(Some("#000000".into())) })
        };
        s.border[LEFT] = Some(edge(b1 & 0xF, (b1 >> 16) & 0x7F));
        s.border[RIGHT] = Some(edge((b1 >> 4) & 0xF, (b1 >> 23) & 0x7F));
        s.border[TOP] = Some(edge((b1 >> 8) & 0xF, b2 & 0x7F));
        s.border[BOTTOM] = Some(edge((b1 >> 12) & 0xF, (b2 >> 7) & 0x7F));
        let fls = (b2 >> 26) & 0x3F;
        let fill = u16a(x, 18);
        let (fore, back) = (fill & 0x7F, (fill >> 7) & 0x7F);
        s.fill = Some(match fls {
            0 => None,
            _ => self.color(fore).or_else(|| self.color(back)),
        });
        s
    }
}

fn globals(recs: &[Rec]) -> Option<Globals> {
    let mut g = Globals {
        fonts: Vec::new(),
        formats: HashMap::new(),
        xfs: Vec::new(),
        palette: PALETTE,
        bounds: Vec::new(),
        xti: Vec::new(),
        names: Vec::new(),
        blips: Vec::new(),
    };
    let first = recs.first()?;
    if first.t != BOF || u16a(first.d, 0) != 0x0600 {
        return None;
    }
    let mut drawing: Vec<u8> = Vec::new();
    for (i, r) in recs.iter().enumerate().skip(1) {
        let d = r.d;
        match r.t {
            EOF => break,
            0x0031 => {
                let (name, _) = short_string(d, 14);
                let grbit = u16a(d, 2);
                g.fonts.push(Font {
                    name,
                    sz: u16a(d, 0) as f64 / 20.0,
                    i: grbit & 0x02 != 0,
                    s: grbit & 0x08 != 0,
                    b: u16a(d, 6) >= 700,
                    u: u8a(d, 10),
                    icv: u16a(d, 4),
                });
            }
            0x041E => {
                let (code, _) = xl_string(d, 2);
                g.formats.insert(u16a(d, 0), code);
            }
            0x00E0 => g.xfs.push(d.to_vec()),
            0x0092 => {
                let n = u16a(d, 0) as usize;
                for k in 0..n.min(56) {
                    let at = 2 + k * 4;
                    g.palette[8 + k] = (u8a(d, at) as u32) << 16 | (u8a(d, at + 1) as u32) << 8 | u8a(d, at + 2) as u32;
                }
            }
            0x0085 => {
                let (name, _) = short_string(d, 6);
                g.bounds.push(Bound { pos: u32a(d, 0) as usize, state: u8a(d, 4) & 3, dt: u8a(d, 5), name });
            }
            0x0017 => {
                let n = u16a(d, 0) as usize;
                for k in 0..n {
                    let at = 2 + k * 6;
                    g.xti.push((u16a(d, at), u16a(d, at + 2), u16a(d, at + 4)));
                }
            }
            0x0018 => {
                let data = joined(recs, i);
                let grbit = u16a(&data, 0);
                let cch = u8a(&data, 3) as usize;
                let cce = u16a(&data, 4) as usize;
                let itab = u16a(&data, 8);
                let (name, end) = chars(&data, 14, cch);
                let name = if grbit & 0x20 != 0 {
                    match name.chars().next().map(|c| c as u32) {
                        Some(6) => "Print_Area".to_string(),
                        Some(7) => "Print_Titles".to_string(),
                        _ => format!("_builtin{}", name.chars().next().map(|c| c as u32).unwrap_or(0)),
                    }
                } else {
                    name
                };
                g.names.push((name, itab, data.get(end..end + cce).unwrap_or(&[]).to_vec()));
            }
            0x00EB => drawing.extend_from_slice(&joined(recs, i)),
            _ => {}
        }
    }
    g.blips = blips(&drawing);
    Some(g)
}

// ---------- OfficeArt drawings ----------

struct Oa<'a> {
    ver: u16,
    inst: u16,
    t: u16,
    d: &'a [u8],
}

fn oa(d: &[u8]) -> Vec<Oa<'_>> {
    let mut out = Vec::new();
    let mut at = 0;
    while at + 8 <= d.len() {
        let vi = u16a(d, at);
        let t = u16a(d, at + 2);
        let len = u32a(d, at + 4) as usize;
        let end = (at + 8).saturating_add(len).min(d.len());
        out.push(Oa { ver: vi & 0xF, inst: vi >> 4, t, d: &d[at + 8..end] });
        at = end;
    }
    out
}

/// The DIB in a BLIP as a BMP file (a file header in front of it).
fn bmp(dib: &[u8]) -> Vec<u8> {
    let header = u32a(dib, 0) as usize;
    let bits = u16a(dib, 14) as usize;
    let used = u32a(dib, 32) as usize;
    let colours = if used > 0 {
        used
    } else if bits <= 8 {
        1 << bits
    } else {
        0
    };
    let masks = if header == 40 && u32a(dib, 16) == 3 { 12 } else { 0 };
    let offset = 14 + header + masks + colours * 4;
    let mut out = Vec::with_capacity(dib.len() + 14);
    out.extend_from_slice(b"BM");
    out.extend_from_slice(&((dib.len() + 14) as u32).to_le_bytes());
    out.extend_from_slice(&[0, 0, 0, 0]);
    out.extend_from_slice(&(offset as u32).to_le_bytes());
    out.extend_from_slice(dib);
    out
}

/// The workbook's pictures (its BStore), in order: a `data:` URL for PNG, JPEG and BMP, None for the others.
fn blips(dgg: &[u8]) -> Vec<Option<String>> {
    let mut out = Vec::new();
    for c in oa(dgg) {
        if c.t != 0xF000 {
            continue;
        }
        for store in oa(c.d) {
            if store.t != 0xF001 {
                continue;
            }
            for fbse in oa(store.d) {
                if fbse.t != 0xF007 {
                    continue;
                }
                let cb_name = u8a(fbse.d, 33) as usize;
                let inner = fbse.d.get(36 + cb_name..).unwrap_or(&[]);
                let blip = oa(inner).into_iter().next();
                out.push(blip.and_then(|b| {
                    let two = b.inst & 1 == 1;
                    let (mime, skip) = match b.t {
                        0xF01D | 0xF02A => ("image/jpeg", 17),
                        0xF01E => ("image/png", 17),
                        0xF01F => ("image/bmp", 17),
                        _ => return None,
                    };
                    let data = b.d.get(skip + if two { 16 } else { 0 }..)?;
                    let bytes = if b.t == 0xF01F { bmp(data) } else { data.to_vec() };
                    Some(format!("data:{mime};base64,{}", crate::base64::encode(&bytes)))
                }));
            }
        }
    }
    out
}

#[derive(Default, Debug)]
struct Shape {
    kind: u16,
    /// colL, dxL, rwT, dyT, colR, dxR, rwB, dyB
    anchor: Option<[u32; 8]>,
    pib: Option<u32>,
    fill: Option<u32>,
    filled: Option<bool>,
    line: Option<u32>,
    lined: Option<bool>,
    /// a shape inside a group: placed by the group, which this doesn't follow
    child: bool,
}

/// The shapes of a sheet's drawing that each have an OBJ record, in order.
fn shapes(d: &[u8], depth: u32, out: &mut Vec<Shape>) {
    let mut first = true;
    for r in oa(d) {
        match r.t {
            0xF002 => shapes(r.d, depth, out),
            0xF003 => shapes(r.d, depth + 1, out),
            0xF004 => {
                let mut s = Shape { child: depth >= 2 && !first, ..Default::default() };
                let mut client = false;
                for k in oa(r.d) {
                    match k.t {
                        0xF00A => s.kind = k.inst,
                        0xF00B => {
                            let n = k.inst as usize;
                            for p in 0..n {
                                let id = u16a(k.d, p * 6) & 0x3FFF;
                                let v = u32a(k.d, p * 6 + 2);
                                match id {
                                    0x0104 => s.pib = Some(v),
                                    0x0181 => s.fill = Some(v),
                                    0x01BF if v & (1 << 20) != 0 => s.filled = Some(v & (1 << 4) != 0),
                                    0x01C0 => s.line = Some(v),
                                    0x01FF if v & (1 << 19) != 0 => s.lined = Some(v & (1 << 3) != 0),
                                    _ => {}
                                }
                            }
                        }
                        0xF010 if k.d.len() >= 18 => {
                            let w = |i: usize| u16a(k.d, 2 + i * 2) as u32;
                            s.anchor = Some([w(0), w(1), w(2), w(3), w(4), w(5), w(6), w(7)]);
                        }
                        0xF011 => client = true,
                        _ => {}
                    }
                }
                if client {
                    out.push(s);
                }
                first = false;
            }
            _ if r.ver == 0xF => shapes(r.d, depth, out),
            _ => {}
        }
    }
}

/// An OfficeArt colour: plain RGB, or a palette index.
fn oa_color(v: u32, g: &Globals) -> Option<String> {
    let flags = v >> 24;
    if flags & 0x08 != 0 || flags & 0x01 != 0 {
        return g.color((v & 0xFF) as u16);
    }
    if flags & 0x10 != 0 {
        return None;
    }
    Some(hex(((v & 0xFF) << 16) | (v & 0xFF00) | ((v >> 16) & 0xFF)))
}

// ---------- formulas in validations, formats and charts ----------

/// A formula's first reference, a string or a number, in A1 notation (the bytes of a DV, CF or chart AI formula).
fn ptg_text(f: &[u8], g: &Globals) -> Option<String> {
    let t = u8a(f, 0);
    let col = |v: u16| {
        let c = crate::r1c1::col_name((v & 0x3FFF) as u32);
        if v & 0x8000 == 0 { format!("${c}") } else { c }
    };
    let row = |r: u16, v: u16| if v & 0x4000 == 0 { format!("${}", r as u32 + 1) } else { (r as u32 + 1).to_string() };
    let sheet = |ixti: u16| -> String {
        g.xti
            .get(ixti as usize)
            .and_then(|x| g.sheet_ref_name(x.1 as usize))
            .map(|n| format!("{n}!"))
            .unwrap_or_default()
    };
    Some(match t {
        0x17 => {
            let (s, _) = chars(f, 2, u8a(f, 1) as usize);
            format!("\"{}\"", s.replace('"', "\"\""))
        }
        0x1E => u16a(f, 1).to_string(),
        0x1F => {
            let n = f64a(f, 1);
            if n.fract() == 0.0 && n.abs() < 1e15 { format!("{}", n as i64) } else { n.to_string() }
        }
        0x24 | 0x44 | 0x64 => format!("{}{}", col(u16a(f, 3)), row(u16a(f, 1), u16a(f, 3))),
        0x25 | 0x45 | 0x65 => {
            let (r1, r2, c1, c2) = (u16a(f, 1), u16a(f, 3), u16a(f, 5), u16a(f, 7));
            format!("{}{}:{}{}", col(c1), row(r1, c1), col(c2), row(r2, c2))
        }
        0x3A | 0x5A | 0x7A => format!("{}{}{}", sheet(u16a(f, 1)), col(u16a(f, 5)), row(u16a(f, 3), u16a(f, 5))),
        0x3B | 0x5B | 0x7B => {
            let (r1, r2, c1, c2) = (u16a(f, 3), u16a(f, 5), u16a(f, 7), u16a(f, 9));
            format!("{}{}{}:{}{}", sheet(u16a(f, 1)), col(c1), row(r1, c1), col(c2), row(r2, c2))
        }
        0x23 | 0x43 | 0x63 => g.names.get((u32a(f, 1) as usize).checked_sub(1)?)?.0.clone(),
        _ => return None,
    })
}

// ---------- a sheet ----------

#[derive(Default)]
struct Obj {
    ot: u16,
    id: u16,
    text: Option<String>,
    chart: Option<Value>,
}

/// The text of a TXO and the CONTINUE records after it.
fn txo_text(recs: &[Rec], i: usize) -> String {
    let cch = u16a(recs[i].d, 10) as usize;
    let mut out = String::new();
    let mut k = i + 1;
    while out.chars().count() < cch && k < recs.len() && recs[k].t == CONTINUE {
        let d = recs[k].d;
        let wide = u8a(d, 0) & 1 != 0;
        let left = cch - out.chars().count();
        if wide {
            let units: Vec<u16> = d[1..].chunks_exact(2).take(left).map(|b| u16::from_le_bytes([b[0], b[1]])).collect();
            out.push_str(&String::from_utf16_lossy(&units));
        } else {
            out.extend(d[1..].iter().take(left).map(|b| *b as char));
        }
        k += 1;
    }
    out.replace('\r', "")
}

/// A hyperlink object's address: the URL or file it goes to, and the place in the workbook.
fn hlink(d: &[u8]) -> (Option<String>, Option<String>) {
    let mut at = 32;
    let flags = u32a(d, 28);
    let hstring = |at: &mut usize| -> String {
        let n = u32a(d, *at) as usize;
        *at += 4;
        let end = (*at + n * 2).min(d.len());
        let units: Vec<u16> = d[(*at).min(end)..end]
            .chunks_exact(2)
            .map(|b| u16::from_le_bytes([b[0], b[1]]))
            .take_while(|u| *u != 0)
            .collect();
        *at = end;
        String::from_utf16_lossy(&units)
    };
    if flags & 0x14 == 0x14 {
        hstring(&mut at);
    }
    if flags & 0x80 != 0 {
        hstring(&mut at);
    }
    let mut url = None;
    if flags & 0x01 != 0 {
        if flags & 0x100 != 0 {
            url = Some(hstring(&mut at));
        } else {
            let clsid = d.get(at..at + 16).unwrap_or(&[]);
            at += 16;
            const URL: [u8; 16] =
                [0xE0, 0xC9, 0xEA, 0x79, 0xF9, 0xBA, 0xCE, 0x11, 0x8C, 0x82, 0, 0xAA, 0, 0x4B, 0xA9, 0x0B];
            const FILE: [u8; 16] = [3, 3, 0, 0, 0, 0, 0, 0, 0xC0, 0, 0, 0, 0, 0, 0, 0x46];
            if clsid == URL {
                let n = u32a(d, at) as usize;
                at += 4;
                let end = (at + n).min(d.len());
                let units: Vec<u16> = d[at.min(end)..end]
                    .chunks_exact(2)
                    .map(|b| u16::from_le_bytes([b[0], b[1]]))
                    .take_while(|u| *u != 0)
                    .collect();
                url = Some(String::from_utf16_lossy(&units));
                at = end;
            } else if clsid == FILE {
                let anti = u16a(d, at) as usize;
                let n = u32a(d, at + 2) as usize;
                let ansi: String = d
                    .get(at + 6..at + 6 + n)
                    .unwrap_or(&[])
                    .iter()
                    .take_while(|b| **b != 0)
                    .map(|b| *b as char)
                    .collect();
                at += 6 + n + 2 + 2 + 16 + 4;
                let size = u32a(d, at) as usize;
                at += 4;
                let mut path = ansi;
                if size > 6 {
                    let bytes = u32a(d, at) as usize;
                    let start = at + 6;
                    let end = (start + bytes).min(d.len());
                    let units: Vec<u16> =
                        d[start.min(end)..end].chunks_exact(2).map(|b| u16::from_le_bytes([b[0], b[1]])).collect();
                    path = String::from_utf16_lossy(&units);
                }
                at += size;
                url = Some(format!("{}{path}", "..\\".repeat(anti)));
            }
        }
    }
    let loc = (flags & 0x08 != 0).then(|| hstring(&mut at)).filter(|l| !l.is_empty());
    (url.filter(|u| !u.is_empty()), loc)
}

struct SheetOut {
    sheet: Sheet,
    shapes: Vec<Shape>,
    objs: Vec<Obj>,
    notes: Vec<(u32, u32, u16, String)>,
}

fn read_sheet(recs: &[Rec], g: &Globals, styles: &mut Styles, ids: &mut HashMap<u16, usize>, name: &str) -> SheetOut {
    let mut s = Sheet::new(name);
    let mut id_of = |xf: u16, styles: &mut Styles| -> usize {
        *ids.entry(xf).or_insert_with(|| styles.id(&g.xf_style(xf as usize)))
    };
    let mut drawing = Vec::new();
    let mut objs: Vec<Obj> = Vec::new();
    let mut notes = Vec::new();
    let mut frozen = false;
    let mut print = serde_json::Map::new();
    let mut margins = serde_json::Map::new();
    let mut fit = (false, 1u16, 1u16);
    let mut cf_ranges: Vec<Value> = Vec::new();
    let mut i = 1;
    while i < recs.len() {
        let r = &recs[i];
        let d = r.d;
        match r.t {
            EOF => break,
            BOF => {
                // a chart in this sheet: its substream, up to its own EOF
                let mut depth = 0;
                let start = i;
                while i < recs.len() {
                    match recs[i].t {
                        BOF => depth += 1,
                        EOF => {
                            depth -= 1;
                            if depth == 0 {
                                break;
                            }
                        }
                        _ => {}
                    }
                    i += 1;
                }
                if u16a(d, 2) == 0x0020 {
                    let model = crate::biffchart::chart(&recs[start..i.min(recs.len())], &|f| ptg_text(f, g));
                    if let Some(o) = objs.iter_mut().rev().find(|o| o.ot == 5 && o.chart.is_none()) {
                        o.chart = Some(model);
                    }
                }
            }
            0x0055 => {
                let ch = u16a(d, 0) as f64;
                if ch > 0.0 && ch != 8.0 {
                    s.more.insert("defW".into(), json!((ch * 7.0 + 5.0).round()));
                }
            }
            0x0225 => {
                let tw = u16a(d, 2) as f64;
                if tw > 0.0 {
                    s.more.insert("defH".into(), json!(((tw / 20.0) * 4.0 / 3.0 * 10.0).round() / 10.0));
                }
            }
            0x007D => {
                let (a, b) = (u16a(d, 0) as u32, u16a(d, 2) as u32);
                let w = u16a(d, 4) as f64 / 256.0 * 7.2;
                let xf = u16a(d, 6);
                let flags = u16a(d, 8);
                if b >= a && b - a <= 256 {
                    let sid = if xf != 15 && (xf as usize) < g.xfs.len() { id_of(xf, styles) } else { 0 };
                    for c in a..=b.min(255) {
                        s.widths.insert(c, w);
                        if flags & 1 != 0 {
                            s.col_hidden.insert(c);
                        }
                        let level = ((flags >> 8) & 7) as u8;
                        if level > 0 {
                            s.col_level.insert(c, level);
                        }
                        if flags & 0x1000 != 0 {
                            s.col_collapsed.insert(c);
                        }
                        if sid != 0 {
                            s.col_sty.insert(c, sid);
                        }
                    }
                }
            }
            0x0208 => {
                let row = u16a(d, 0) as u32;
                let miy = u16a(d, 6);
                let flags = u16a(d, 12);
                let xfw = u16a(d, 14);
                if flags & 0x40 != 0 || miy & 0x8000 == 0 {
                    let h = (miy & 0x7FFF) as f64 / 20.0 * 4.0 / 3.0;
                    if flags & 0x40 != 0
                        || s.more.get("defH").and_then(Value::as_f64).is_none_or(|dh| (dh - h).abs() > 0.5)
                    {
                        s.row_h.insert(row, h);
                    }
                }
                if flags & 0x20 != 0 {
                    s.row_hidden.insert(row);
                }
                let level = (flags & 7) as u8;
                if level > 0 {
                    s.row_level.insert(row, level);
                }
                if flags & 0x10 != 0 {
                    s.row_collapsed.insert(row);
                }
                if flags & 0x80 != 0 {
                    let sid = id_of(xfw & 0x0FFF, styles);
                    if sid != 0 {
                        s.row_sty.insert(row, sid);
                    }
                }
            }
            0x00FD | 0x0204 | 0x0203 | 0x027E | 0x0006 | 0x0205 | 0x0201 | 0x00D6 => {
                let sid = id_of(u16a(d, 4), styles);
                s.style(u16a(d, 0) as u32, u16a(d, 2) as u32, sid);
            }
            0x00BD | 0x00BE => {
                let row = u16a(d, 0) as u32;
                let first = u16a(d, 2) as u32;
                let step = if r.t == 0x00BD { 6 } else { 2 };
                let n = d.len().saturating_sub(6) / step;
                for k in 0..n {
                    let sid = id_of(u16a(d, 4 + k * step), styles);
                    s.style(row, first + k as u32, sid);
                }
            }
            0x00E5 => {
                let n = u16a(d, 0) as usize;
                for k in 0..n {
                    let at = 2 + k * 8;
                    let (r1, r2, c1, c2) = (u16a(d, at), u16a(d, at + 2), u16a(d, at + 4), u16a(d, at + 6));
                    if r2 >= r1 && c2 >= c1 {
                        s.merges.push((r1 as u32, c1 as u32, r2 as u32, c2 as u32));
                    }
                }
            }
            0x023E => {
                let grbit = u16a(d, 0);
                if grbit & 0x02 == 0 {
                    s.more.insert("grid".into(), json!(false));
                }
                frozen = grbit & 0x08 != 0;
            }
            0x0041 if frozen => {
                let (c, r) = (u16a(d, 0), u16a(d, 2));
                if c > 0 || r > 0 {
                    s.more.insert("freeze".into(), json!({ "r": r, "c": c }));
                }
            }
            0x0862 => {
                let cb = u32a(d, 12);
                let mut tab = None;
                if cb >= 0x28 && u32a(d, 24) == 2 {
                    tab = Some(hex((u8a(d, 28) as u32) << 16 | (u8a(d, 29) as u32) << 8 | u8a(d, 30) as u32));
                }
                let icv = (u32a(d, 16) & 0x7F) as u16;
                if tab.is_none() && icv != 0x7F && icv < 64 {
                    tab = g.color(icv);
                }
                if let Some(t) = tab {
                    s.more.insert("tab".into(), json!(t));
                }
            }
            0x01B8 => {
                let (r1, r2, c1, c2) = (u16a(d, 0) as u32, u16a(d, 2) as u32, u16a(d, 4) as u32, u16a(d, 6) as u32);
                let (url, loc) = hlink(d);
                let link = match (url, loc) {
                    (Some(u), Some(l)) => json!({ "url": format!("{u}#{l}") }),
                    (Some(u), None) => json!({ "url": u }),
                    (None, Some(l)) => json!({ "loc": l }),
                    _ => Value::Null,
                };
                if !link.is_null() {
                    for rr in r1..=r2.min(r1 + 200) {
                        for cc in c1..=c2.min(c1 + 50) {
                            s.links.insert(key(rr, cc), link.clone());
                        }
                    }
                }
            }
            0x0800 => {
                let (r1, c1) = (u16a(d, 2) as u32, u16a(d, 6) as u32);
                let units: Vec<u16> = d
                    .get(10..)
                    .unwrap_or(&[])
                    .chunks_exact(2)
                    .map(|b| u16::from_le_bytes([b[0], b[1]]))
                    .take_while(|u| *u != 0)
                    .collect();
                if let Some(l) = s.links.get_mut(&key(r1, c1)) {
                    l["tip"] = json!(String::from_utf16_lossy(&units));
                }
            }
            0x001C => {
                let (author, _) = xl_string(d, 8);
                notes.push((u16a(d, 0) as u32, u16a(d, 2) as u32, u16a(d, 6), author));
            }
            0x005D => {
                if u16a(d, 0) == 0x15 {
                    objs.push(Obj { ot: u16a(d, 4), id: u16a(d, 6), ..Default::default() });
                }
            }
            0x01B6 => {
                let text = txo_text(recs, i);
                if let Some(o) = objs.last_mut() {
                    o.text = Some(text);
                }
            }
            0x00EC => drawing.extend_from_slice(d),
            0x01BE => {
                if let Some(v) = dv(d, g) {
                    s.dv.push(v);
                }
            }
            0x01B0 => {
                let n = u16a(d, 12) as usize;
                cf_ranges = (0..n)
                    .map(|k| {
                        let at = 14 + k * 8;
                        rect(u16a(d, at) as u32, u16a(d, at + 4) as u32, u16a(d, at + 2) as u32, u16a(d, at + 6) as u32)
                    })
                    .collect();
            }
            0x01B1 if !cf_ranges.is_empty() => {
                s.cf.push(cf(d, g, &cf_ranges));
            }
            0x00A1 => {
                let grbit = u16a(d, 10);
                if grbit & 0x04 == 0 && grbit & 0x40 == 0 && grbit & 0x02 == 0 {
                    print.insert("landscape".into(), json!(true));
                }
                fit.1 = u16a(d, 6);
                fit.2 = u16a(d, 8);
                margins.insert("header".into(), json!(f64a(d, 16)));
                margins.insert("footer".into(), json!(f64a(d, 24)));
            }
            0x0081 => fit.0 = u16a(d, 0) & 0x100 != 0,
            0x0026 => {
                margins.insert("l".into(), json!(f64a(d, 0)));
            }
            0x0027 => {
                margins.insert("r".into(), json!(f64a(d, 0)));
            }
            0x0028 => {
                margins.insert("t".into(), json!(f64a(d, 0)));
            }
            0x0029 => {
                margins.insert("b".into(), json!(f64a(d, 0)));
            }
            _ => {}
        }
        i += 1;
    }
    if fit.0 && fit.1 <= 1 && fit.2 <= 1 {
        print.insert("fit".into(), json!(true));
    }
    if !margins.is_empty() {
        print.insert("margins".into(), Value::Object(margins));
    }
    if !print.is_empty() {
        s.more.insert("print".into(), Value::Object(print));
    }
    let mut shapes_list = Vec::new();
    shapes(&drawing, 0, &mut shapes_list);
    SheetOut { sheet: s, shapes: shapes_list, objs, notes }
}

/// A DV record: a list validation as the page keeps one; None for the other kinds.
fn dv(d: &[u8], g: &Globals) -> Option<Value> {
    let flags = u32a(d, 0);
    if flags & 0xF != 3 {
        return None;
    }
    let mut at = 4;
    for _ in 0..4 {
        at = xl_string(d, at).1;
    }
    let cce = u16a(d, at) as usize;
    let f1 = d.get(at + 4..at + 4 + cce)?;
    at += 4 + cce;
    let cce2 = u16a(d, at) as usize;
    at += 4 + cce2;
    let n = u16a(d, at) as usize;
    let ranges: Vec<Value> = (0..n)
        .map(|k| {
            let p = at + 2 + k * 8;
            rect(u16a(d, p) as u32, u16a(d, p + 4) as u32, u16a(d, p + 2) as u32, u16a(d, p + 6) as u32)
        })
        .collect();
    if ranges.is_empty() {
        return None;
    }
    if flags & 0x80 != 0 && u8a(f1, 0) == 0x17 {
        let (text, _) = chars(f1, 2, u8a(f1, 1) as usize);
        let list: Vec<&str> = text.split('\0').filter(|x| !x.is_empty()).collect();
        return Some(json!({ "ranges": ranges, "list": list, "src": null }));
    }
    let src = ptg_text(f1, g)?;
    Some(json!({ "ranges": ranges, "list": null, "src": src }))
}

/// A CF record: a "cell value is …" format with its colours, as the page keeps one; any other kind as 'other'.
fn cf(d: &[u8], g: &Globals, ranges: &[Value]) -> Value {
    let (ct, cp) = (u8a(d, 0), u8a(d, 1));
    let (cce1, cce2) = (u16a(d, 2) as usize, u16a(d, 4) as usize);
    // the DXFN: which parts it has, then each part that is there
    let flags = u32a(d, 6);
    let user_fmt = u16a(d, 10) & 1 != 0;
    let mut at = 12;
    let mut style = Style::default();
    if flags & (1 << 25) != 0 {
        at += if user_fmt { u16a(d, at) as usize } else { 2 };
    }
    if flags & (1 << 26) != 0 {
        let f = d.get(at..at + 118).unwrap_or(&[]);
        let icv = u32a(f, 80);
        if icv != 0xFFFF_FFFF {
            style.color = g.color(icv as u16);
        }
        if u32a(f, 100) == 0 && u16a(f, 72) >= 700 {
            style.b = Some(true);
        }
        let ts_ninch = u32a(f, 88);
        if ts_ninch & 0x02 == 0 && u32a(f, 68) & 0x02 != 0 {
            style.i = Some(true);
        }
        at += 118;
    }
    if flags & (1 << 27) != 0 {
        at += 8;
    }
    if flags & (1 << 28) != 0 {
        at += 8;
    }
    if flags & (1 << 29) != 0 {
        let p = u16a(d, at + 2);
        let (fore, back) = (p & 0x7F, (p >> 7) & 0x7F);
        if flags & (1 << 18) == 0 {
            style.fill = Some(g.color(back));
        } else if flags & (1 << 17) == 0 {
            style.fill = Some(g.color(fore));
        }
        at += 4;
    }
    if flags & (1 << 30) != 0 {
        at += 2;
    }
    let f1 = d.get(at..at + cce1).unwrap_or(&[]);
    let f2 = d.get(at + cce1..at + cce1 + cce2).unwrap_or(&[]);
    if ct != 1 {
        return json!({ "ranges": ranges, "type": "other" });
    }
    let op = match cp {
        1 => "between",
        2 => "notBetween",
        3 => "eq",
        4 => "ne",
        5 => "gt",
        6 => "lt",
        7 => "ge",
        8 => "le",
        _ => "other",
    };
    json!({
        "ranges": ranges, "type": "hi", "op": op,
        "value": ptg_text(f1, g), "value2": ptg_text(f2, g), "style": style.to_value(),
    })
}

/// Pictures, shapes, text boxes and charts: each drawing shape with its OBJ, placed by its anchor.
fn objects(out: &mut SheetOut, g: &Globals) {
    let mut placed = Vec::new();
    for (shape, obj) in out.shapes.iter().zip(out.objs.iter()) {
        if shape.child {
            continue;
        }
        let Some(a) = shape.anchor else { continue };
        let s = &out.sheet;
        let from = json!({ "r": a[2], "c": a[0],
            "dx": (a[1] as f64 / 1024.0 * s.col_px(a[0]) * 10.0).round() / 10.0,
            "dy": (a[3] as f64 / 256.0 * s.row_px(a[2]) * 10.0).round() / 10.0 });
        let to = json!({ "r": a[6], "c": a[4],
            "dx": (a[5] as f64 / 1024.0 * s.col_px(a[4]) * 10.0).round() / 10.0,
            "dy": (a[7] as f64 / 256.0 * s.row_px(a[6]) * 10.0).round() / 10.0 });
        let (w, h) = s.size_of(&from, &to);
        let mut o = json!({ "id": obj.id, "from": from, "to": to, "w": w, "h": h });
        let pic = obj.ot == 8 || shape.kind == 75;
        match obj.ot {
            0x19 | 7 | 0x0B | 0x0C | 0x0D | 0x0E | 0x0F | 0x10 | 0x11 | 0x12 | 0x13 | 0x14 => continue,
            5 => {
                o["kind"] = json!("chart");
                o["chart"] = obj.chart.clone().unwrap_or(Value::Null);
            }
            _ if pic => {
                o["kind"] = json!("pic");
                let src = shape.pib.and_then(|p| g.blips.get((p as usize).checked_sub(1)?).cloned().flatten());
                o["src"] = json!(src);
            }
            6 => o["kind"] = json!("text"),
            _ => {
                o["kind"] = json!("shape");
                o["shape"] = json!(match shape.kind {
                    2 => "roundRect",
                    3 => "ellipse",
                    20 | 32 | 33 | 34 | 38 => "line",
                    202 => "rect",
                    _ if obj.ot == 3 => "ellipse",
                    _ if obj.ot == 1 => "line",
                    _ => "rect",
                });
            }
        }
        if let Some(t) = obj.text.as_ref().filter(|t| !t.is_empty()) {
            o["text"] = json!(t);
        }
        if obj.ot != 8 && obj.ot != 5 {
            if shape.filled != Some(false) {
                if let Some(c) = shape.fill.and_then(|c| oa_color(c, g)) {
                    o["fill"] = json!(c);
                }
            }
            if shape.lined != Some(false) {
                if let Some(c) = shape.line.and_then(|c| oa_color(c, g)) {
                    o["line"] = json!(c);
                }
            }
        }
        placed.push(o);
    }
    out.sheet.objs = placed;
    // notes: their author from NOTE, their text from the TXO after the OBJ of the same id
    for (r, c, id, who) in &out.notes {
        let text =
            out.objs.iter().find(|o| o.id == *id && o.ot == 0x19).and_then(|o| o.text.clone()).unwrap_or_default();
        // Excel starts a note with its author's name: "Author:\n…"
        let text = text.strip_prefix(&format!("{who}:")).map(|t| t.trim_start_matches(['\n', ' '])).unwrap_or(&text);
        out.sheet.notes.insert(key(*r, *c), note(who, text.trim_end()));
    }
}

/// The formatting layers of an XLS: the styles, and each worksheet's layers by name. None for anything not BIFF8.
pub fn layers(bytes: &[u8]) -> Option<(Value, Vec<Sheet>)> {
    let mut cfb = cfb::CompoundFile::open(Cursor::new(bytes)).ok()?;
    let mut stream = Vec::new();
    cfb.open_stream("/Workbook").or_else(|_| cfb.open_stream("/Book")).ok()?.read_to_end(&mut stream).ok()?;
    let recs = records(&stream, 0);
    let g = globals(&recs)?;
    let normal = g.xf_style(0);
    let mut styles = Styles::new(&normal);
    let mut ids: HashMap<u16, usize> = HashMap::new();
    let mut out = Vec::new();
    for (bi, b) in g.bounds.iter().enumerate() {
        if b.dt != 0 {
            continue;
        }
        let sheet_recs = records(&stream, b.pos.min(stream.len()));
        if sheet_recs.first().is_none_or(|r| r.t != BOF) {
            continue;
        }
        let mut so = read_sheet(&sheet_recs, &g, &mut styles, &mut ids, &b.name);
        match b.state {
            1 => {
                so.sheet.more.insert("hidden".into(), json!("hidden"));
            }
            2 => {
                so.sheet.more.insert("hidden".into(), json!("veryHidden"));
            }
            _ => {}
        }
        // the rows printed on every page (the sheet's Print_Titles name)
        for (n, itab, f) in &g.names {
            if n == "Print_Titles" && *itab as usize == bi + 1 {
                let mut at = 0;
                while at < f.len() {
                    match u8a(f, at) {
                        0x3B | 0x5B | 0x7B => {
                            let (r1, r2, c1, c2) = (u16a(f, at + 3), u16a(f, at + 5), u16a(f, at + 7), u16a(f, at + 9));
                            if c1 & 0x3FFF == 0 && c2 & 0x3FFF >= 255 {
                                let p = so.sheet.more.entry("print").or_insert_with(|| json!({}));
                                p["titleRows"] = json!([r1, r2]);
                            }
                            at += 11;
                        }
                        0x29 | 0x49 | 0x69 => at += 3,
                        _ => at += 1,
                    }
                }
            }
        }
        objects(&mut so, &g);
        out.push(so.sheet);
    }
    Some((styles.into_value(), out))
}

/// The formatting of an XLS put into the cells calamine read (`model`: `{ sheets: [{ name, rows }] }`). Anything that
/// goes wrong here leaves the model as it was.
pub fn merge(model: &mut Value, bytes: &[u8]) {
    let got = std::panic::catch_unwind(|| layers(bytes)).ok().flatten();
    let Some((styles, sheets)) = got else { return };
    let Some(list) = model.get_mut("sheets").and_then(Value::as_array_mut) else { return };
    for s in list.iter_mut() {
        let Some(name) = s.get("name").and_then(Value::as_str).map(str::to_string) else { continue };
        let Some(layer) = sheets.iter().find(|l| l.name == name) else { continue };
        if let Some(o) = s.as_object_mut() {
            layer.layers_into(o);
        }
    }
    // a chart series named by a cell takes that cell's text
    let names: Vec<(String, Value)> =
        list.iter().map(|s| (s["name"].as_str().unwrap_or("").to_string(), s["rows"].clone())).collect();
    for s in list.iter_mut() {
        let Some(objs) = s.get_mut("objs").and_then(Value::as_array_mut) else { continue };
        for o in objs {
            let Some(series) = o.pointer_mut("/chart/series").and_then(Value::as_array_mut) else { continue };
            for se in series {
                let Some(r) = se.get("nameRef").and_then(Value::as_str).map(str::to_string) else { continue };
                if let Some(text) = cell_text(&names, &r) {
                    se["name"] = json!(text);
                }
            }
        }
    }
    model["styles"] = styles;
}

/// The text of the cell a reference (`Sheet1!$B$1`) points at.
fn cell_text(sheets: &[(String, Value)], r: &str) -> Option<String> {
    let (sheet, cell) = r.rsplit_once('!')?;
    let sheet = sheet.trim_matches('\'').replace("''", "'");
    let rows = &sheets.iter().find(|(n, _)| *n == sheet)?.1;
    let cell = cell.replace('$', "");
    let split = cell.find(|c: char| c.is_ascii_digit())?;
    let (letters, digits) = cell.split_at(split);
    let col = letters.bytes().fold(0u32, |a, b| a * 26 + (b.to_ascii_uppercase() - b'A' + 1) as u32).checked_sub(1)?;
    let row = digits.parse::<usize>().ok()?.checked_sub(1)?;
    let v = &rows[row][col as usize];
    match v {
        Value::String(s) => Some(s.clone()),
        Value::Object(o) => o.get("n").or_else(|| o.get("c").and_then(|c| c.get("n"))).map(|n| n.to_string()),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn strings_and_links() {
        // Latin-1 and UTF-16 strings
        assert_eq!(xl_string(&[3, 0, 0, b'a', b'b', b'c'], 0).0, "abc");
        assert_eq!(xl_string(&[1, 0, 1, 0x2D, 0x4E], 0).0, "中");
        // a URL hyperlink: ref8, CLSID, version 2, flags (moniker, absolute), the URL moniker
        let mut d = vec![1, 0, 1, 0, 2, 0, 2, 0];
        d.extend([0u8; 16]);
        d.extend(2u32.to_le_bytes());
        d.extend(3u32.to_le_bytes());
        d.extend([0xE0, 0xC9, 0xEA, 0x79, 0xF9, 0xBA, 0xCE, 0x11, 0x8C, 0x82, 0, 0xAA, 0, 0x4B, 0xA9, 0x0B]);
        let url: Vec<u8> = "https://a.b/".encode_utf16().chain([0]).flat_map(|u| u.to_le_bytes()).collect();
        d.extend((url.len() as u32).to_le_bytes());
        d.extend(url);
        assert_eq!(hlink(&d), (Some("https://a.b/".into()), None));
    }
}

#[cfg(test)]
mod real_files {
    use super::*;

    fn files() -> Option<std::path::PathBuf> {
        crate::real_file("../../sheets/test/files")
    }

    #[test]
    fn excel_xls_has_its_formatting() {
        let Some(dir) = files() else { return };
        let bytes = std::fs::read(dir.join("excel-old.xls")).unwrap();
        let (styles, sheets) = layers(&bytes).expect("a BIFF8 workbook");
        let names: Vec<&str> = sheets.iter().map(|s| s.name.as_str()).collect();
        assert_eq!(names, ["Sales", "Pivot", "Formulas", "Notes"]);
        let styles = styles.as_array().unwrap();
        assert!(!styles.is_empty());
        assert!(styles[0]["font"]["name"].is_string(), "{}", styles[0]);
        let sales = sheets[0].to_value();
        // the header row is bold, and the dates show as dates
        let head = sales["sty"][0][0].as_u64().unwrap() as usize;
        assert_eq!(styles[head]["font"]["b"], true, "{}", styles[head]);
        let date = sales["sty"][1][0].as_u64().unwrap() as usize;
        assert_eq!(crate::style::fmt_of(styles[date]["numFmt"].as_str().unwrap_or("")), "date", "{}", styles[date]);
        assert!(sales["widths"].as_object().is_some_and(|w| !w.is_empty()));
    }

    #[test]
    fn merged_into_calamines_cells() {
        let Some(dir) = files() else { return };
        for name in ["excel-old.xls", "libreoffice/embedded-chart.xls", "libreoffice/formula-reference.xls"] {
            let bytes = std::fs::read(dir.join(name)).unwrap();
            let m = crate::legacy::workbook("xls", bytes).unwrap();
            assert!(m["styles"].is_array(), "{name}");
            assert!(!m["sheets"][0]["rows"].as_array().unwrap().is_empty(), "{name}: the values are still there");
        }
        // the chart LibreOffice put in its XLS comes with its series
        let m =
            crate::legacy::workbook("xls", std::fs::read(dir.join("libreoffice/embedded-chart.xls")).unwrap()).unwrap();
        let charts: Vec<&Value> = m["sheets"]
            .as_array()
            .unwrap()
            .iter()
            .flat_map(|s| s["objs"].as_array().into_iter().flatten())
            .filter(|o| o["kind"] == "chart")
            .collect();
        assert!(!charts.is_empty());
        assert!(!charts[0]["chart"]["series"].as_array().unwrap().is_empty());
    }

    #[test]
    fn junk_is_nothing() {
        assert!(layers(b"not a compound file").is_none());
        let mut v = json!({ "sheets": [{ "name": "A", "rows": [] }] });
        merge(&mut v, b"junk");
        assert!(v.get("styles").is_none());
    }
}
