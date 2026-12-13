//! What a project needs before Tectonic sees it, for templates written for pdfLaTeX.
//!
//! Tectonic has XeTeX only. Two things pdfLaTeX templates lean on don't carry over:
//!
//! - EPS pictures. pdfLaTeX turns them into PDF through Ghostscript; XeTeX's driver can't read PostScript at all and
//!   the whole run fails at the last step. The file keeps its name (classes write `logo.eps` into their code) and is
//!   given PNG bytes instead: the preview that EPS files saved by Illustrator and most drawing programs carry (a DOS
//!   EPS header with a TIFF inside), or, without one, an empty frame the size of its `%%BoundingBox`. The package
//!   `dotany-xetex.sty` tells graphicx to read .eps files as pictures, which XeTeX sizes by their bytes. Either way the
//!   page keeps its layout; the picture is only near.
//! - 8-bit text fonts. `times`, `mathptmx`, `mathpazo`, `helvet`, `courier` and the classes that load them name the
//!   Adobe-35 families (ptm, ppl, phv, pcr ...). XeTeX finds no Unicode version of them and falls back to Computer
//!   Modern without stopping, or keeps the 8-bit font and drops every character outside it (curly quotes, dashes,
//!   most accents). TeX Gyre is the same faces as OpenType, so the package loads it under the same family names just
//!   before the document starts, and the log says which were swapped.
//!
//! The same package covers what Tectonic itself does differently from TeX Live:
//!
//! - Fonts that come with TeX, named by their names (`\setmainfont{TeX Gyre Termes}`, `\setCJKmainfont{FandolSong}`,
//!   `\setmathfont{Latin Modern Math}`). TeX Live finds them by name; Tectonic finds only the system's fonts by name and
//!   the bundle's by file name, so the package tells fontspec and unicode-math each one's files.
//! - minted. It colours code by running Pygments, which the engine doesn't run; the package sets minted's verbatim
//!   mode, the same code in black and white.

use flate2::{Compression, write::ZlibEncoder};
use std::io::Write;

/// The package put in front of the main file. It does nothing to a document whose fonts aren't these and that has no
/// EPS pictures.
pub const XETEX_FIX: &str = include_str!("dotany-xetex.sty");
pub const XETEX_FIX_NAME: &str = "dotany-xetex.sty";

/// How an EPS picture was stood in for.
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize)]
#[serde(rename_all = "lowercase")]
pub enum EpsKind {
    /// the picture's own preview
    Preview,
    /// an empty frame its size
    Frame,
}

pub fn is_eps(name: &str) -> bool {
    let n = name.to_ascii_lowercase();
    n.ends_with(".eps") || n.ends_with(".ps")
}

/// The main file as the engine gets it: the package on its first line, so every line keeps its number, and any byte
/// order mark gone.
pub fn main_text(text: &str, before: &str) -> String {
    format!("{before}\\RequirePackage{{dotany-xetex}}{}", text.strip_prefix('\u{FEFF}').unwrap_or(text))
}

/// PNG bytes for an EPS picture, and which kind they are.
pub fn eps_stand_in(bytes: &[u8]) -> (Vec<u8>, EpsKind) {
    match eps_preview(bytes) {
        Some(png) => (png, EpsKind::Preview),
        None => (eps_frame(bytes), EpsKind::Frame),
    }
}

fn le32(b: &[u8], o: usize) -> Option<u32> {
    b.get(o..o + 4).map(|s| u32::from_le_bytes([s[0], s[1], s[2], s[3]]))
}

const DOS_EPS: u32 = 0xc6d3_d0c5;

/// The PostScript part of a file, past a DOS EPS header if it has one.
fn postscript(b: &[u8]) -> &[u8] {
    if b.len() > 30 && le32(b, 0) == Some(DOS_EPS) {
        let (at, len) = (le32(b, 4).unwrap_or(0) as usize, le32(b, 8).unwrap_or(0) as usize);
        if let Some(s) = b.get(at..at.saturating_add(len)) {
            return s;
        }
    }
    b
}

fn bounding_box(b: &[u8]) -> [f64; 4] {
    let ps = postscript(b);
    let head = String::from_utf8_lossy(&ps[..ps.len().min(8192)]);
    for key in ["%%HiResBoundingBox:", "%%BoundingBox:"] {
        if let Some(at) = head.find(key) {
            let nums: Vec<f64> =
                head[at + key.len()..].split_whitespace().take(4).filter_map(|n| n.parse().ok()).collect();
            if nums.len() == 4 {
                return [nums[0], nums[1], nums[2], nums[3]];
            }
        }
    }
    [0.0, 0.0, 72.0, 72.0]
}

/// The TIFF preview of a DOS EPS, as a PNG; none when there is none or it is in a form not read here.
fn eps_preview(b: &[u8]) -> Option<Vec<u8>> {
    if b.len() < 30 || le32(b, 0) != Some(DOS_EPS) {
        return None;
    }
    let (at, len) = (le32(b, 20)? as usize, le32(b, 24)? as usize);
    if at == 0 || len == 0 {
        return None;
    }
    tiff_to_png(b.get(at..at.checked_add(len)?)?)
}

struct Tiff<'a> {
    b: &'a [u8],
    le: bool,
}
impl Tiff<'_> {
    fn u16(&self, o: usize) -> Option<u32> {
        let s = self.b.get(o..o + 2)?;
        Some(if self.le { u16::from_le_bytes([s[0], s[1]]) } else { u16::from_be_bytes([s[0], s[1]]) } as u32)
    }
    fn u32(&self, o: usize) -> Option<u32> {
        let s = self.b.get(o..o + 4)?;
        Some(if self.le {
            u32::from_le_bytes([s[0], s[1], s[2], s[3]])
        } else {
            u32::from_be_bytes([s[0], s[1], s[2], s[3]])
        })
    }
}

/// Baseline TIFF: one image, 8 bits a sample, grey, RGB or palette, alpha as an extra sample, uncompressed or
/// PackBits. That covers the previews drawing programs write; anything else gets the frame instead.
fn tiff_to_png(b: &[u8]) -> Option<Vec<u8>> {
    let t = Tiff { b, le: *b.first()? == 0x49 };
    if t.u16(2)? != 42 {
        return None;
    }
    let ifd = t.u32(4)? as usize;
    let n = t.u16(ifd)? as usize;
    let mut tags = std::collections::HashMap::<u32, Vec<u32>>::new();
    for i in 0..n {
        let e = ifd + 2 + 12 * i;
        let (id, kind, count) = (t.u16(e)?, t.u16(e + 2)?, t.u32(e + 4)? as usize);
        let width = match kind {
            3 => 2,
            4 => 4,
            5 => 8,
            _ => 1,
        };
        let at = if count * width > 4 { t.u32(e + 8)? as usize } else { e + 8 };
        let values = (0..count.min(1024))
            .map(|k| match kind {
                3 => t.u16(at + 2 * k),
                4 => t.u32(at + 4 * k),
                _ => b.get(at + k).map(|&v| v as u32),
            })
            .collect::<Option<Vec<u32>>>()?;
        tags.insert(id, values);
    }
    let first = |id: u32, or: Option<u32>| tags.get(&id).and_then(|v| v.first().copied()).or(or);
    let (w, h) = (first(256, None)? as usize, first(257, None)? as usize);
    let (bits, comp, photo) = (first(258, Some(1))?, first(259, Some(1))?, first(262, None)?);
    let (spp, extra) = (first(277, Some(1))? as usize, first(338, None));
    if bits != 8 || (comp != 1 && comp != 32773) || !(1..=3).contains(&photo) || w == 0 || h == 0 {
        return None;
    }
    let (offsets, counts) = (tags.get(&273)?, tags.get(&279)?);
    let mut px = Vec::new();
    for (o, c) in offsets.iter().zip(counts) {
        let strip = b.get(*o as usize..(*o as usize).checked_add(*c as usize)?)?;
        if comp == 1 { px.extend_from_slice(strip) } else { unpack_bits(strip, &mut px) }
    }
    if px.len() < w * h * spp {
        return None;
    }
    let map = tags.get(&320);
    let base = if photo == 2 { 3 } else { 1 };
    let mut rgba = Vec::with_capacity(w * h * 4);
    for i in 0..w * h {
        let p = i * spp;
        let (mut r, mut g, mut bl) = match photo {
            3 => {
                let (map, c) = (map?, px[p] as usize);
                ((*map.get(c)? >> 8) as u8, (*map.get(256 + c)? >> 8) as u8, (*map.get(512 + c)? >> 8) as u8)
            }
            2 => (px[p], px[p + 1], px[p + 2]),
            _ => (px[p], px[p], px[p]),
        };
        let mut a = 255u8;
        if spp > base {
            a = px[p + base];
            // associated alpha: the colour was multiplied by it
            if extra == Some(1) && a > 0 {
                let un = |c: u8| ((c as u32 * 255 + a as u32 / 2) / a as u32).min(255) as u8;
                (r, g, bl) = (un(r), un(g), un(bl));
            }
        }
        rgba.extend_from_slice(&[r, g, bl, a]);
    }
    Some(png(w, h, &rgba, 72.0))
}

fn unpack_bits(s: &[u8], out: &mut Vec<u8>) {
    let mut i = 0;
    while i < s.len() {
        let n = s[i] as i8;
        i += 1;
        if n >= 0 {
            let end = (i + n as usize + 1).min(s.len());
            out.extend_from_slice(&s[i..end]);
            i = end;
        } else if n != -128 {
            if let Some(&v) = s.get(i) {
                out.extend(std::iter::repeat_n(v, (1 - n as i32) as usize));
            }
            i += 1;
        }
    }
}

fn crc32(parts: &[&[u8]]) -> u32 {
    let mut c = 0xffff_ffffu32;
    for part in parts {
        for &x in *part {
            c ^= x as u32;
            for _ in 0..8 {
                c = if c & 1 != 0 { 0xedb8_8320 ^ (c >> 1) } else { c >> 1 };
            }
        }
    }
    c ^ 0xffff_ffff
}

fn chunk(out: &mut Vec<u8>, kind: &[u8; 4], data: &[u8]) {
    out.extend_from_slice(&(data.len() as u32).to_be_bytes());
    out.extend_from_slice(kind);
    out.extend_from_slice(data);
    out.extend_from_slice(&crc32(&[kind, data]).to_be_bytes());
}

/// An RGBA PNG, with its resolution set so the picture comes out the size its bounding box says.
pub(crate) fn png(w: usize, h: usize, rgba: &[u8], dpi: f64) -> Vec<u8> {
    let mut ihdr = Vec::with_capacity(13);
    ihdr.extend_from_slice(&(w as u32).to_be_bytes());
    ihdr.extend_from_slice(&(h as u32).to_be_bytes());
    ihdr.extend_from_slice(&[8, 6, 0, 0, 0]);
    let mut rows = Vec::with_capacity(h * (w * 4 + 1));
    for y in 0..h {
        rows.push(0);
        rows.extend_from_slice(&rgba[y * w * 4..(y + 1) * w * 4]);
    }
    let mut z = ZlibEncoder::new(Vec::new(), Compression::default());
    // writing to a Vec can't fail
    let _ = z.write_all(&rows);
    let idat = z.finish().unwrap_or_default();
    let ppm = (dpi / 0.0254).round() as u32;
    let mut phys = Vec::with_capacity(9);
    phys.extend_from_slice(&ppm.to_be_bytes());
    phys.extend_from_slice(&ppm.to_be_bytes());
    phys.push(1);
    let mut out = vec![137, 80, 78, 71, 13, 10, 26, 10];
    chunk(&mut out, b"IHDR", &ihdr);
    chunk(&mut out, b"pHYs", &phys);
    chunk(&mut out, b"IDAT", &idat);
    chunk(&mut out, b"IEND", &[]);
    out
}

/// A transparent PNG the size of the bounding box with a thin grey frame, drawn at four pixels a point.
fn eps_frame(b: &[u8]) -> Vec<u8> {
    let [x0, y0, x1, y1] = bounding_box(b);
    const S: f64 = 4.0;
    // a picture past a few metres is a damaged box, not a picture
    let w = (((x1 - x0) * S).round() as i64).clamp(2, 8000) as usize;
    let h = (((y1 - y0) * S).round() as i64).clamp(2, 8000) as usize;
    let mut rgba = vec![0u8; w * h * 4];
    for y in 0..h {
        for x in 0..w {
            if x < 2 || y < 2 || x >= w - 2 || y >= h - 2 {
                rgba[(y * w + x) * 4..(y * w + x) * 4 + 4].copy_from_slice(&[153, 153, 153, 255]);
            }
        }
    }
    png(w, h, &rgba, 72.0 * S)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_plain_eps_becomes_a_frame_its_size() {
        let eps = b"%!PS-Adobe-3.0 EPSF-3.0\n%%BoundingBox: 0 0 100 50\n%%EndComments\nshowpage\n";
        let (png, kind) = eps_stand_in(eps);
        assert_eq!(kind, EpsKind::Frame);
        assert_eq!(&png[..8], &[137, 80, 78, 71, 13, 10, 26, 10]);
        // IHDR's width and height: 100 × 50 points at four pixels a point
        assert_eq!(u32::from_be_bytes([png[16], png[17], png[18], png[19]]), 400);
        assert_eq!(u32::from_be_bytes([png[20], png[21], png[22], png[23]]), 200);
    }

    #[test]
    fn a_dos_eps_gives_its_tiff_preview() {
        // a 2 × 1 grey TIFF, little-endian, uncompressed
        let mut tiff = vec![0x49, 0x49, 42, 0, 8, 0, 0, 0];
        let entries: [(u16, u16, u32, u32); 7] = [
            (256, 3, 1, 2),
            (257, 3, 1, 1),
            (258, 3, 1, 8),
            (259, 3, 1, 1),
            (262, 3, 1, 1),
            (273, 4, 1, 0),
            (279, 4, 1, 2),
        ];
        let data_at = 8 + 2 + 12 * entries.len() as u32 + 4;
        tiff.extend_from_slice(&(entries.len() as u16).to_le_bytes());
        for (id, kind, count, value) in entries {
            tiff.extend_from_slice(&id.to_le_bytes());
            tiff.extend_from_slice(&kind.to_le_bytes());
            tiff.extend_from_slice(&count.to_le_bytes());
            tiff.extend_from_slice(&(if id == 273 { data_at } else { value }).to_le_bytes());
        }
        tiff.extend_from_slice(&[0, 0, 0, 0]);
        tiff.extend_from_slice(&[10, 200]);
        let ps = b"%!PS-Adobe-3.0 EPSF-3.0\n%%BoundingBox: 0 0 2 1\n";
        let mut eps = Vec::new();
        eps.extend_from_slice(&DOS_EPS.to_le_bytes());
        for v in [30u32, ps.len() as u32, 0, 0, 30 + ps.len() as u32, tiff.len() as u32] {
            eps.extend_from_slice(&v.to_le_bytes());
        }
        eps.extend_from_slice(&[0xff, 0xff]);
        eps.extend_from_slice(ps);
        eps.extend_from_slice(&tiff);
        let (png, kind) = eps_stand_in(&eps);
        assert_eq!(kind, EpsKind::Preview);
        assert_eq!(u32::from_be_bytes([png[16], png[17], png[18], png[19]]), 2);
    }

    #[test]
    fn the_main_file_keeps_its_line_numbers() {
        let t = main_text("\u{FEFF}\\documentclass{article}\nx", "");
        assert_eq!(t.lines().count(), 2);
        assert!(t.starts_with("\\RequirePackage{dotany-xetex}\\documentclass"));
    }

    #[test]
    fn unpack_bits_reads_runs_and_literals() {
        let mut out = Vec::new();
        unpack_bits(&[2, 1, 2, 3, 0xfe, 9, 0x80], &mut out);
        assert_eq!(out, [1, 2, 3, 9, 9, 9]);
    }
}
