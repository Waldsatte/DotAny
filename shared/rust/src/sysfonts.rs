//! The fonts installed on this computer, so that an edited paragraph can be written in the font its PDF names, or in one
//! the person picks, when that font is here; and the list a person picks a font from (PDF's paragraphs, Text's Word
//! documents). Each file's own headers are read (the table directory, `name` and `OS/2`:
//! a few kilobytes), never the whole file: a computer can hold a gigabyte of fonts. The list is made the first time it
//! is asked for and made again when asked for after a while, so a font installed with the program open is found.

use crate::fontnames;
use std::fs::File;
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

/// One face of a family: a file, and its number in the file when the file is a collection (.ttc).
#[derive(Clone, Debug)]
pub struct Face {
    pub path: PathBuf,
    pub index: u32,
    pub weight: u16,
    pub italic: bool,
    /// a variable font: its bold is the same file at weight 700
    pub variable: bool,
    /// its OS/2 `fsType` doesn't forbid embedding it (Restricted License)
    pub embeddable: bool,
}

#[derive(Clone, Debug)]
pub struct Family {
    /// the family's name in English, or the first one it has: the name a page's CSS finds it by
    pub name: String,
    /// its names in the languages that have their own (`zh`, `zh-Hant`, `ja`, `ko`), for the list a person picks from
    pub local: Vec<(&'static str, String)>,
    /// every name of every face, as `fontnames::clean` leaves it: family, full and PostScript names, in every language
    keys: Vec<String>,
    pub faces: Vec<Face>,
    /// it has Chinese, Japanese or Korean characters
    pub cjk: bool,
    /// its letters are pictures (Wingdings, Symbol): a symbol font's `cmap` maps the keyboard's codes to its own signs
    pub symbol: bool,
}

impl Family {
    /// The face for regular words (upright, the weight nearest 400) and the one for bold (upright, 600 or heavier, the
    /// nearest 700), each only if it may be embedded. A variable font's bold is its regular face drawn at 700.
    pub fn regular(&self) -> Option<&Face> {
        self.faces
            .iter()
            .filter(|f| f.embeddable && !f.italic)
            .min_by_key(|f| (f.weight as i32 - 400).abs() * 2 + (f.weight > 400) as i32)
    }

    pub fn bold(&self) -> Option<&Face> {
        let regular = self.regular()?;
        if regular.variable {
            return Some(regular);
        }
        self.faces
            .iter()
            .filter(|f| f.embeddable && !f.italic && f.weight >= 600)
            .min_by_key(|f| (f.weight as i32 - 700).abs())
    }
}

const FRESH: Duration = Duration::from_secs(20);
static LIST: Mutex<Option<(Instant, Arc<Vec<Family>>)>> = Mutex::new(None);

/// The families installed now, made again when the last list is more than a few seconds old.
pub fn all() -> Arc<Vec<Family>> {
    let mut kept = LIST.lock().unwrap_or_else(|e| e.into_inner());
    if let Some((at, list)) = kept.as_ref() {
        if at.elapsed() < FRESH {
            return list.clone();
        }
    }
    let list = Arc::new(scan(&dirs()));
    *kept = Some((Instant::now(), list.clone()));
    list
}

/// The installed family a PDF's font name names, by any of its names (a family name first, then a full or PostScript
/// one), if a face of it may be embedded.
pub fn find(name: &str) -> Option<String> {
    let key = fontnames::clean(name);
    if key.is_empty() {
        return None;
    }
    let list = all();
    let usable = |f: &&Family| f.regular().is_some();
    list.iter()
        .filter(usable)
        .find(|f| fontnames::clean(&f.name) == key)
        .or_else(|| list.iter().filter(usable).find(|f| f.keys.contains(&key)))
        .map(|f| f.name.clone())
}

/// An installed family by its name (`Family::name`).
pub fn family(name: &str) -> Option<Family> {
    all().iter().find(|f| f.name.eq_ignore_ascii_case(name)).cloned()
}

/// A family as the window lists it: its name, its names in the languages that have their own, whether it has Chinese,
/// Japanese or Korean characters and a bold face.
#[derive(serde::Serialize, Clone, Debug)]
pub struct Listed {
    pub name: String,
    pub local: std::collections::BTreeMap<&'static str, String>,
    pub cjk: bool,
    pub bold: bool,
}

fn listing_of(f: &Family) -> Listed {
    Listed { name: f.name.clone(), local: f.local.iter().cloned().collect(), cjk: f.cjk, bold: f.bold().is_some() }
}

/// The families a person can pick for an edited paragraph: those with a face that may be embedded, and letters for
/// letters.
pub fn listing() -> Vec<Listed> {
    all().iter().filter(|f| !f.symbol && f.regular().is_some()).map(listing_of).collect()
}

pub fn listed(name: &str) -> Option<Listed> {
    all().iter().find(|f| f.name.eq_ignore_ascii_case(name)).map(listing_of)
}

fn dirs() -> Vec<PathBuf> {
    #[cfg(target_os = "macos")]
    {
        let user = std::env::var_os("HOME").map(|h| PathBuf::from(h).join("Library/Fonts"));
        ["/System/Library/Fonts", "/System/Library/Fonts/Supplemental", "/Library/Fonts"]
            .into_iter()
            .map(PathBuf::from)
            .chain(user)
            .collect()
    }
    #[cfg(not(target_os = "macos"))]
    {
        let windir =
            std::env::var_os("WINDIR").map(PathBuf::from).unwrap_or_else(|| "C:\\Windows".into()).join("Fonts");
        let user =
            std::env::var_os("LOCALAPPDATA").map(|d| PathBuf::from(d).join("Microsoft").join("Windows").join("Fonts"));
        std::iter::once(windir).chain(user).collect()
    }
}

/// The families in these folders (not their subfolders), each face read from its file's headers.
pub fn scan(dirs: &[PathBuf]) -> Vec<Family> {
    let mut out: Vec<Family> = Vec::new();
    for dir in dirs {
        let Ok(read) = std::fs::read_dir(dir) else { continue };
        for entry in read.flatten() {
            let path = entry.path();
            let ext = path.extension().and_then(|e| e.to_str()).unwrap_or("").to_ascii_lowercase();
            if !matches!(ext.as_str(), "ttf" | "otf" | "ttc" | "otc") {
                continue;
            }
            for one in faces(&path) {
                match out.iter_mut().find(|f| f.name == one.family) {
                    Some(f) => {
                        f.cjk |= one.cjk;
                        f.symbol |= one.symbol;
                        for k in one.keys {
                            if !f.keys.contains(&k) {
                                f.keys.push(k);
                            }
                        }
                        for l in one.local {
                            if !f.local.iter().any(|(code, _)| *code == l.0) {
                                f.local.push(l);
                            }
                        }
                        f.faces.push(one.face);
                    }
                    None => out.push(Family {
                        name: one.family,
                        local: one.local,
                        keys: one.keys,
                        faces: vec![one.face],
                        cjk: one.cjk,
                        symbol: one.symbol,
                    }),
                }
            }
        }
    }
    // a vertical face (@SimSun) is for vertical writing only
    out.retain(|f| !f.name.starts_with('@') && !f.name.is_empty());
    out.sort_by_key(|f| f.name.to_lowercase());
    out
}

/// A face as its file's headers give it, before it is put with the others of its family.
struct Read1 {
    family: String,
    local: Vec<(&'static str, String)>,
    keys: Vec<String>,
    face: Face,
    cjk: bool,
    symbol: bool,
}

fn faces(path: &Path) -> Vec<Read1> {
    let Ok(mut f) = File::open(path) else { return Vec::new() };
    let Some(head) = bytes(&mut f, 0, 12) else { return Vec::new() };
    let starts: Vec<u32> = if &head[..4] == b"ttcf" {
        let n = be32(&head, 8).min(64);
        let Some(offs) = bytes(&mut f, 12, n as usize * 4) else { return Vec::new() };
        (0..n as usize).map(|i| be32(&offs, i * 4)).collect()
    } else {
        vec![0]
    };
    starts.iter().enumerate().filter_map(|(i, &at)| face(&mut f, path, i as u32, at)).collect()
}

fn face(f: &mut File, path: &Path, index: u32, at: u32) -> Option<Read1> {
    let head = bytes(f, at as u64, 12)?;
    let n = be16(&head, 4).min(512) as usize;
    let dir = bytes(f, at as u64 + 12, n * 16)?;
    let table = |tag: &[u8; 4]| -> Option<(u32, u32)> {
        (0..n).map(|i| &dir[i * 16..i * 16 + 16]).find(|r| &r[..4] == tag).map(|r| (be32(r, 8), be32(r, 12)))
    };
    let (name_at, name_len) = table(b"name")?;
    let names = names(&bytes(f, name_at as u64, (name_len as usize).min(2 << 20))?);
    let os2 = table(b"OS/2").and_then(|(o, l)| bytes(f, o as u64, (l as usize).min(1024)));
    let (weight, italic, embeddable, pages) = match &os2 {
        Some(t) if t.len() >= 64 => {
            let fs_type = be16(t, 8);
            let pages = if t.len() >= 82 && be16(t, 0) >= 1 { be32(t, 78) } else { 0 };
            (be16(t, 4), be16(t, 62) & 0x0201 != 0, fs_type & 0x000F != 2, pages)
        }
        _ => (400, false, true, 0),
    };
    let english = |id: u16| {
        names
            .iter()
            .find(|n| n.0 == id && n.1 == "en")
            .or_else(|| names.iter().find(|n| n.0 == id))
            .map(|n| n.2.clone())
    };
    let family = english(16).or_else(|| english(1))?;
    let mut local: Vec<(&'static str, String)> = Vec::new();
    for want in [16, 1] {
        for n in names.iter().filter(|n| n.0 == want && n.1 != "en" && n.1 != "") {
            if !local.iter().any(|(code, _)| *code == n.1) {
                local.push((n.1, n.2.clone()));
            }
        }
    }
    let mut keys: Vec<String> = Vec::new();
    for n in names.iter().filter(|n| matches!(n.0, 1 | 4 | 6 | 16)) {
        let k = fontnames::clean(&n.2);
        if !k.is_empty() && !keys.contains(&k) {
            keys.push(k);
        }
    }
    // the code pages OS/2 says the font covers: Japanese, Simplified Chinese, Korean (two) and Traditional Chinese
    let cjk = pages & (0b11111 << 17) != 0 || !local.is_empty();
    // a symbol font's character map is the one for platform 3 (Windows), encoding 0
    let symbol = table(b"cmap").and_then(|(o, _)| bytes(f, o as u64, 4).map(|h| (o, be16(&h, 2).min(64)))).is_some_and(
        |(o, n)| {
            bytes(f, o as u64 + 4, n as usize * 8)
                .is_some_and(|r| (0..n as usize).any(|i| be16(&r, i * 8) == 3 && be16(&r, i * 8 + 2) == 0))
        },
    );
    let face = Face {
        path: path.to_path_buf(),
        index,
        weight: if weight == 0 { 400 } else { weight },
        italic,
        variable: table(b"fvar").is_some(),
        embeddable,
    };
    Some(Read1 { family, local, keys, face, cjk, symbol })
}

/// The `name` table's records that say something: (name ID, language, text). The language is `en`, a code for the
/// languages the list shows a name of its own in, or empty.
fn names(t: &[u8]) -> Vec<(u16, &'static str, String)> {
    let mut out = Vec::new();
    if t.len() < 6 {
        return out;
    }
    let count = be16(t, 2) as usize;
    let base = be16(t, 4) as usize;
    for i in 0..count {
        let r = 6 + i * 12;
        if r + 12 > t.len() {
            break;
        }
        let (platform, encoding, language, id) = (be16(t, r), be16(t, r + 2), be16(t, r + 4), be16(t, r + 6));
        if !matches!(id, 1 | 4 | 6 | 16) {
            continue;
        }
        let (len, off) = (be16(t, r + 8) as usize, be16(t, r + 10) as usize);
        let Some(raw) = t.get(base + off..base + off + len) else { continue };
        let (text, lang) = match platform {
            // Unicode, and Windows' UTF-16 (1, 10) and symbol (0) encodings
            0 => (utf16(raw), "en"),
            3 if matches!(encoding, 0 | 1 | 10) => (utf16(raw), windows_lang(language)),
            // Windows' Chinese and Korean encodings: only a name in plain letters is read
            3 => {
                let plain: Vec<u8> = raw.iter().copied().filter(|b| *b != 0).collect();
                if !plain.is_ascii() {
                    continue;
                }
                (String::from_utf8_lossy(&plain).into_owned(), windows_lang(language))
            }
            // the Mac's Roman, in English
            1 if encoding == 0 && language == 0 && raw.is_ascii() => (String::from_utf8_lossy(raw).into_owned(), "en"),
            _ => continue,
        };
        let text = text.trim().to_string();
        if !text.is_empty() {
            out.push((id, lang, text));
        }
    }
    out
}

fn windows_lang(id: u16) -> &'static str {
    match id {
        0x0804 | 0x1004 => "zh",
        0x0404 | 0x0C04 | 0x1404 => "zh-Hant",
        0x0411 => "ja",
        0x0412 => "ko",
        _ if id & 0x3FF == 0x09 => "en",
        _ => "",
    }
}

fn utf16(raw: &[u8]) -> String {
    let units: Vec<u16> = raw.chunks_exact(2).map(|c| u16::from_be_bytes([c[0], c[1]])).collect();
    String::from_utf16_lossy(&units)
}

fn bytes(f: &mut File, at: u64, len: usize) -> Option<Vec<u8>> {
    f.seek(SeekFrom::Start(at)).ok()?;
    let mut b = vec![0; len];
    f.read_exact(&mut b).ok()?;
    Some(b)
}

fn be16(b: &[u8], at: usize) -> u16 {
    b.get(at..at + 2).map(|s| u16::from_be_bytes([s[0], s[1]])).unwrap_or(0)
}

fn be32(b: &[u8], at: usize) -> u32 {
    b.get(at..at + 4).map(|s| u32::from_be_bytes([s[0], s[1], s[2], s[3]])).unwrap_or(0)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A font file in memory: one face with the given names (ID, Windows language, text) and OS/2 fields.
    fn font(names: &[(u16, u16, &str)], weight: u16, fs_type: u16, pages: u32) -> Vec<u8> {
        let mut name = vec![0, 0];
        name.extend((names.len() as u16).to_be_bytes());
        name.extend(((6 + names.len() * 12) as u16).to_be_bytes());
        let mut store = Vec::new();
        for (id, lang, text) in names {
            let s: Vec<u8> = text.encode_utf16().flat_map(|u| u.to_be_bytes()).collect();
            for v in [3u16, 1, *lang, *id, s.len() as u16, store.len() as u16] {
                name.extend(v.to_be_bytes());
            }
            store.extend(s);
        }
        name.extend(store);
        let mut os2 = vec![0u8; 86];
        os2[0..2].copy_from_slice(&1u16.to_be_bytes());
        os2[4..6].copy_from_slice(&weight.to_be_bytes());
        os2[8..10].copy_from_slice(&fs_type.to_be_bytes());
        os2[78..82].copy_from_slice(&pages.to_be_bytes());
        let tables: [(&[u8; 4], &Vec<u8>); 2] = [(b"OS/2", &os2), (b"name", &name)];
        let mut out = vec![0, 1, 0, 0, 0, 2, 0, 0, 0, 0, 0, 0];
        let mut at = 12 + 16 * tables.len();
        let mut body: Vec<u8> = Vec::new();
        for (tag, t) in tables {
            out.extend(tag);
            out.extend([0u8; 4]);
            out.extend((at as u32).to_be_bytes());
            out.extend((t.len() as u32).to_be_bytes());
            body.extend(t.iter());
            at += t.len();
        }
        out.extend(body);
        out
    }

    fn dir_with(files: &[(&str, Vec<u8>)]) -> PathBuf {
        let d = std::env::temp_dir().join(format!("dotany-sysfonts-{}-{}", std::process::id(), files.len()));
        let _ = std::fs::remove_dir_all(&d);
        std::fs::create_dir_all(&d).unwrap();
        for (n, b) in files {
            std::fs::write(d.join(n), b).unwrap();
        }
        d
    }

    #[test]
    fn faces_of_a_family_are_put_together_and_found_by_any_name() {
        let d = dir_with(&[
            (
                "fzxbs.ttf",
                font(
                    &[(1, 0x409, "FZXiaoBiaoSong-B05S"), (1, 0x804, "方正小标宋简体"), (6, 0x409, "FZXBSJW--GB1-0")],
                    400,
                    0,
                    1 << 18,
                ),
            ),
            ("yahei.ttf", font(&[(1, 0x409, "Microsoft YaHei"), (6, 0x409, "MicrosoftYaHei")], 400, 8, 1 << 18)),
            ("yaheib.ttf", font(&[(1, 0x409, "Microsoft YaHei"), (6, 0x409, "MicrosoftYaHei-Bold")], 700, 8, 1 << 18)),
            (
                "yaheil.ttf",
                font(&[(1, 0x409, "Microsoft YaHei Light"), (16, 0x409, "Microsoft YaHei")], 300, 8, 1 << 18),
            ),
            ("locked.ttf", font(&[(1, 0x409, "Locked Sans")], 400, 2, 0)),
            ("notes.txt", b"not a font".to_vec()),
        ]);
        let list = scan(&[d.clone()]);
        let names: Vec<&str> = list.iter().map(|f| f.name.as_str()).collect();
        assert_eq!(names, ["FZXiaoBiaoSong-B05S", "Locked Sans", "Microsoft YaHei"]);
        let fz = &list[0];
        assert!(fz.cjk);
        assert_eq!(fz.local, [("zh", "方正小标宋简体".to_string())]);
        assert!(fz.keys.contains(&fontnames::clean("ABCDEF+FZXBSJW--GB1-0")), "the PostScript name a PDF gives");
        let yh = &list[2];
        assert_eq!(yh.faces.len(), 3);
        assert_eq!(yh.regular().unwrap().weight, 400);
        assert_eq!(yh.bold().unwrap().weight, 700);
        assert!(list[1].regular().is_none(), "a font that may not be embedded isn't offered");
        assert!(fontnames::clean("MicrosoftYaHei-Bold") == fontnames::clean(&yh.name));
        let _ = std::fs::remove_dir_all(d);
    }

    #[test]
    fn a_variable_font_is_its_own_bold() {
        let mut f = font(&[(1, 0x409, "Wavy Sans")], 400, 0, 0);
        // a third table record named fvar, pointing at nothing it needs
        f[5] = 3;
        let mut with = f[..12 + 32].to_vec();
        with.extend(b"fvar");
        with.extend([0u8; 12]);
        // the two tables' offsets move along by one record
        for r in 0..2 {
            let at = 12 + r * 16 + 8;
            let o = be32(&with, at) + 16;
            with[at..at + 4].copy_from_slice(&o.to_be_bytes());
        }
        with.extend(&f[12 + 32..]);
        let d = dir_with(&[("wavy.ttf", with)]);
        let list = scan(&[d.clone()]);
        assert!(list[0].faces[0].variable);
        assert!(list[0].bold().is_some());
        let _ = std::fs::remove_dir_all(d);
    }
}
