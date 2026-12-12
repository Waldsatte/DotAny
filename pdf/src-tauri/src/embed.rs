//! New words in a PDF: the same fonts the window shows them in (Stack Sans for Latin, HarmonyOS Sans SC for the rest,
//! Noto Serif SC from Windows for a serif paragraph when it's there), embedded as subsets with a ToUnicode map so the
//! words can be found and copied again. Glyphs are numbered by the subset; the CID is the new glyph number.
//!
//! A paragraph that was written in one of the computer's own fonts (`fontnames.rs` says which) is written again in
//! that font: it goes first in the chain, and a character it lacks comes from the family's fonts as before.

use lopdf::{Dictionary, Document, Object, ObjectId, Stream, dictionary};
use std::collections::BTreeMap;
use std::sync::Arc;
use subsetter::GlyphRemapper;
use ttf_parser::{Face, GlyphId, Tag};

/// The font files the page handed over, by name: "sans", "sans-bold" (HarmonyOS), "latin" (Stack Sans, variable)
pub type Files = BTreeMap<String, Arc<Vec<u8>>>;

struct One {
    data: Arc<Vec<u8>>,
    name: String,
    /// the face's number in a font collection (.ttc); 0 for a plain font file
    index: u32,
    wght: Option<f32>,
    map: GlyphRemapper,
    /// new glyph -> the text it stands for, and its width in thousandths of the size
    uni: BTreeMap<u16, String>,
    widths: BTreeMap<u16, f32>,
    id: Option<ObjectId>,
    upem: f32,
    ascent: f32,
    descent: f32,
    cap: f32,
    bbox: [f32; 4],
    used: bool,
}

impl One {
    fn new(data: Arc<Vec<u8>>, name: String, index: u32, wght: Option<f32>) -> Option<One> {
        let mut face = Face::parse(&data, index).ok()?;
        if let Some(w) = wght {
            face.set_variation(Tag::from_bytes(b"wght"), w);
        }
        let upem = face.units_per_em() as f32;
        let k = 1000.0 / upem;
        let b = face.global_bounding_box();
        Some(One {
            name,
            index,
            wght,
            map: GlyphRemapper::new(),
            uni: BTreeMap::new(),
            widths: BTreeMap::new(),
            id: None,
            upem,
            ascent: face.ascender() as f32 * k,
            descent: face.descender() as f32 * k,
            cap: face.capital_height().unwrap_or(face.ascender()) as f32 * k,
            bbox: [b.x_min as f32 * k, b.y_min as f32 * k, b.x_max as f32 * k, b.y_max as f32 * k],
            used: false,
            data,
        })
    }
    fn face(&self) -> Face<'_> {
        let mut f = Face::parse(&self.data, self.index).expect("parsed before");
        if let Some(w) = self.wght {
            f.set_variation(Tag::from_bytes(b"wght"), w);
        }
        f
    }
}

/// A piece of text in one font: the new glyph numbers and how wide it is at size 1.
pub struct Run {
    pub font: usize,
    pub gids: Vec<u16>,
    pub chars: Vec<char>,
    /// each glyph's width at size 1
    pub adv: Vec<f32>,
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub struct Style {
    pub bold: bool,
    pub serif: bool,
}

pub struct Fonts {
    list: Vec<One>,
    /// which fonts to try, in order, for each style
    chains: [Vec<usize>; 4],
    /// the computer's own fonts loaded so far, by file and face ("simsun.ttc#0"); None when it isn't there or mustn't
    /// be embedded
    system: BTreeMap<String, Option<usize>>,
}

fn key(s: Style) -> usize {
    (s.bold as usize) + 2 * (s.serif as usize)
}

impl Fonts {
    pub fn new(files: &Files) -> Fonts {
        let mut list = Vec::new();
        let mut add = |data: Option<&Arc<Vec<u8>>>, name: &'static str, w: Option<f32>| -> Option<usize> {
            let one = One::new(data?.clone(), name.to_string(), 0, w)?;
            list.push(one);
            Some(list.len() - 1)
        };
        let latin = add(files.get("latin"), "StackSansText", Some(400.0));
        let latin_b = add(files.get("latin"), "StackSansText-Bold", Some(700.0));
        let sans = add(files.get("sans"), "HarmonyOSSansSC", None);
        let sans_b = add(files.get("sans-bold"), "HarmonyOSSansSC-Bold", None);
        let serif_file = serif_from_windows();
        let serif = add(serif_file.as_ref(), "NotoSerifSC", Some(400.0));
        let serif_b = add(serif_file.as_ref(), "NotoSerifSC-Bold", Some(700.0));
        let chain = |v: &[Option<usize>]| v.iter().flatten().copied().collect::<Vec<_>>();
        let chains = [
            chain(&[latin, sans]),
            chain(&[latin_b, sans_b, sans]),
            chain(&[serif, latin, sans]),
            chain(&[serif_b, latin_b, sans_b, sans]),
        ];
        Fonts { list, chains, system: BTreeMap::new() }
    }

    /// One of the computer's own fonts, by family (`fontnames::TARGETS`): its bold face when `bold` and the family has
    /// one. Answers the font and whether it is a real bold face (otherwise the caller draws the regular one heavier).
    pub fn system(&mut self, family: &str, bold: bool) -> Option<(usize, bool)> {
        let Some(t) = crate::fontnames::target(family) else { return self.installed(family, bold) };
        let (spec, real_bold) = match (bold, t.bold) {
            (true, Some(b)) => (b, true),
            _ => (t.regular, false),
        };
        if let Some(found) = self.system.get(spec) {
            return found.map(|i| (i, real_bold));
        }
        let name = format!("{}{}", t.family.replace(' ', ""), if real_bold { "-Bold" } else { "" });
        let found = locate(spec)
            .filter(|(data, index)| {
                Face::parse(data, *index).is_ok_and(|f| f.permissions() != Some(ttf_parser::Permissions::Restricted))
            })
            .and_then(|(data, index)| One::new(Arc::new(data), name, index, None))
            .map(|one| {
                self.list.push(one);
                self.list.len() - 1
            });
        self.system.insert(spec.to_string(), found);
        found.map(|i| (i, real_bold))
    }

    /// A family installed on this computer that isn't in the table (`sysfonts.rs`): one the PDF named, or one the
    /// person picked. Its bold face when `bold` and it has one; a variable font is drawn at weight 700 for it.
    fn installed(&mut self, family: &str, bold: bool) -> Option<(usize, bool)> {
        let fam = crate::sysfonts::family(family)?;
        let (face, real_bold) = match (bold, fam.bold()) {
            (true, Some(b)) => (b.clone(), true),
            _ => (fam.regular()?.clone(), false),
        };
        let wght = face.variable.then_some(if real_bold { 700.0 } else { 400.0 });
        let spec = format!("{}#{}@{}", face.path.display(), face.index, wght.unwrap_or(0.0));
        if let Some(found) = self.system.get(&spec) {
            return found.map(|i| (i, real_bold));
        }
        let name = format!("{}{}", fam.name.replace(' ', ""), if real_bold { "-Bold" } else { "" });
        let found = std::fs::read(&face.path)
            .ok()
            .filter(|data| {
                Face::parse(data, face.index)
                    .is_ok_and(|f| f.permissions() != Some(ttf_parser::Permissions::Restricted))
            })
            .and_then(|data| One::new(Arc::new(data), name, face.index, wght))
            .map(|one| {
                self.list.push(one);
                self.list.len() - 1
            });
        self.system.insert(spec, found);
        found.map(|i| (i, real_bold))
    }

    /// Text cut into runs of one font each, glyphs numbered for the subsets.
    pub fn runs(&mut self, style: Style, text: &str) -> Vec<Run> {
        self.runs_with(&[], style, text)
    }

    /// The same, trying `first` before the family's fonts: the computer's own fonts that stand for the paragraph's.
    pub fn runs_with(&mut self, first: &[usize], style: Style, text: &str) -> Vec<Run> {
        let mut chain = first.to_vec();
        chain.extend(self.chains[key(style)].iter().copied());
        let mut out: Vec<Run> = Vec::new();
        for c in text.chars() {
            if c == '\n' || c == '\r' {
                continue;
            }
            let pick = chain
                .iter()
                .copied()
                .find(|&i| self.list[i].face().glyph_index(c).is_some())
                .or_else(|| chain.last().copied());
            let Some(i) = pick else { continue };
            let one = &mut self.list[i];
            let face = Face::parse(&one.data, one.index).ok();
            let Some(mut face) = face else { continue };
            if let Some(w) = one.wght {
                face.set_variation(Tag::from_bytes(b"wght"), w);
            }
            let old = face.glyph_index(c).unwrap_or(GlyphId(0));
            let adv = face.glyph_hor_advance(old).unwrap_or(0) as f32 / one.upem;
            let new = one.map.remap(old.0);
            one.uni.entry(new).or_insert_with(|| c.to_string());
            one.widths.insert(new, adv * 1000.0);
            one.used = true;
            match out.last_mut() {
                Some(r) if r.font == i => {
                    r.gids.push(new);
                    r.chars.push(c);
                    r.adv.push(adv);
                }
                _ => out.push(Run { font: i, gids: vec![new], chars: vec![c], adv: vec![adv] }),
            }
        }
        out
    }

    pub fn width(&mut self, style: Style, text: &str) -> f32 {
        self.runs(style, text).iter().flat_map(|r| r.adv.iter()).sum()
    }

    /// How far above the baseline a font's middle sits, in fractions of the size: halfway between its ascent and its
    /// descent, where a browser's `dominant-baseline: central` centres a line.
    pub fn middle(&self, i: usize) -> Option<f32> {
        self.list.get(i).map(|one| (one.ascent + one.descent) / 2000.0)
    }

    /// The font's resource name, the same in every page and appearance that uses it.
    pub fn res_name(i: usize) -> Vec<u8> {
        format!("DAF{i}").into_bytes()
    }

    /// The font object's number, kept for the whole save so content can refer to it before it exists.
    pub fn id(&mut self, doc: &mut Document, i: usize) -> ObjectId {
        if let Some(id) = self.list[i].id {
            return id;
        }
        let id = doc.new_object_id();
        self.list[i].id = Some(id);
        id
    }

    /// A /Font resource dictionary for the fonts these runs use.
    pub fn resources(&mut self, doc: &mut Document, runs: &[Run]) -> Dictionary {
        let mut d = Dictionary::new();
        for r in runs {
            let id = self.id(doc, r.font);
            d.set(Self::res_name(r.font), Object::Reference(id));
        }
        d
    }

    /// Written once at the end of a save: each font used, cut down to the glyphs that were asked for.
    pub fn finish(&mut self, doc: &mut Document) -> Result<Vec<ObjectId>, String> {
        let mut written = Vec::new();
        for i in 0..self.list.len() {
            let Some(id) = self.list[i].id else { continue };
            let one = &self.list[i];
            let vars: Vec<(subsetter::Tag, f32)> =
                one.wght.map(|w| vec![(subsetter::Tag::new(b"wght"), w)]).unwrap_or_default();
            let data = if vars.is_empty() {
                subsetter::subset(&one.data, one.index, &one.map)
            } else {
                subsetter::subset_with_variations(&one.data, one.index, &vars, &one.map)
            }
            .map_err(|e| format!("subset: {e:?}"))?;
            let cff = data.starts_with(b"OTTO");
            let tag = subset_tag(i, one.map.num_gids());
            let base = format!("{tag}+{}", one.name);
            let mut file = Stream::new(dictionary! {}, data.clone());
            if cff {
                file.dict.set("Subtype", Object::Name(b"OpenType".to_vec()));
            } else {
                file.dict.set("Length1", data.len() as i64);
            }
            let _ = file.compress();
            let file_id = doc.add_object(file);
            let desc = dictionary! {
                "Type" => "FontDescriptor",
                "FontName" => Object::Name(base.clone().into_bytes()),
                "Flags" => 4,
                "FontBBox" => one.bbox.iter().map(|v| Object::Real(*v)).collect::<Vec<_>>(),
                "ItalicAngle" => 0,
                "Ascent" => Object::Real(one.ascent),
                "Descent" => Object::Real(one.descent),
                "CapHeight" => Object::Real(one.cap),
                "StemV" => 80,
                if cff { "FontFile3" } else { "FontFile2" } => Object::Reference(file_id),
            };
            let desc_id = doc.add_object(desc);
            let mut w = Vec::new();
            for (g, v) in &one.widths {
                w.push(Object::Integer(*g as i64));
                w.push(Object::Array(vec![Object::Real(v.round())]));
            }
            let mut cid = dictionary! {
                "Type" => "Font",
                "Subtype" => if cff { "CIDFontType0" } else { "CIDFontType2" },
                "BaseFont" => Object::Name(base.clone().into_bytes()),
                "CIDSystemInfo" => dictionary! { "Registry" => Object::string_literal("Adobe"), "Ordering" => Object::string_literal("Identity"), "Supplement" => 0 },
                "FontDescriptor" => Object::Reference(desc_id),
                "DW" => 1000,
                "W" => w,
            };
            if !cff {
                cid.set("CIDToGIDMap", "Identity");
            }
            let cid_id = doc.add_object(cid);
            let mut cmap = Stream::new(dictionary! {}, to_unicode(&one.uni));
            let _ = cmap.compress();
            let cmap_id = doc.add_object(cmap);
            doc.objects.insert(
                id,
                Object::Dictionary(dictionary! {
                    "Type" => "Font",
                    "Subtype" => "Type0",
                    "BaseFont" => Object::Name(base.into_bytes()),
                    "Encoding" => "Identity-H",
                    "DescendantFonts" => vec![Object::Reference(cid_id)],
                    "ToUnicode" => Object::Reference(cmap_id),
                }),
            );
            written.push(id);
        }
        Ok(written)
    }
}

/// Six capital letters that say "this font is a subset", different per font and per subset.
fn subset_tag(i: usize, n: u16) -> String {
    let mut v = (i as u32 + 1) * 7919 + n as u32 * 104729;
    (0..6)
        .map(|_| {
            let c = (b'A' + (v % 26) as u8) as char;
            v /= 26;
            v += 17;
            c
        })
        .collect()
}

fn to_unicode(uni: &BTreeMap<u16, String>) -> Vec<u8> {
    let mut s = String::from(
        "/CIDInit /ProcSet findresource begin\n12 dict begin\nbegincmap\n/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def\n/CMapName /Adobe-Identity-UCS def\n/CMapType 2 def\n1 begincodespacerange\n<0000> <FFFF>\nendcodespacerange\n",
    );
    let all: Vec<_> = uni.iter().collect();
    for chunk in all.chunks(100) {
        s.push_str(&format!("{} beginbfchar\n", chunk.len()));
        for (g, t) in chunk {
            let hex: String = t.encode_utf16().map(|u| format!("{u:04X}")).collect();
            s.push_str(&format!("<{:04X}> <{hex}>\n", g));
        }
        s.push_str("endbfchar\n");
    }
    s.push_str("endcmap\nCMapName currentdict /CMap defineresource pop\nend\nend\n");
    s.into_bytes()
}

/// Whether a family of the computer's own has Chinese, Japanese or Korean characters: a font without them goes first in
/// a paragraph's list, as a page's CSS falls through to the next font for what one lacks.
pub fn has_cjk(family: &str) -> bool {
    match crate::fontnames::target(family) {
        Some(t) => t.cjk,
        None => crate::sysfonts::family(family).is_some_and(|f| f.cjk),
    }
}

/// Whether one of the computer's own fonts (`fontnames::TARGETS`, or any family installed here: `sysfonts.rs`) is here
/// and may be embedded, and if so whether its bold face is here too. Each table file is read once per run of the program.
pub fn available(family: &str) -> Option<bool> {
    use std::collections::HashMap;
    use std::sync::{Mutex, OnceLock};
    static SEEN: OnceLock<Mutex<HashMap<&'static str, bool>>> = OnceLock::new();
    let Some(t) = crate::fontnames::target(family) else {
        let fam = crate::sysfonts::family(family)?;
        fam.regular()?;
        return Some(fam.bold().is_some());
    };
    let usable = |spec: &'static str| -> bool {
        let seen = SEEN.get_or_init(Default::default);
        if let Some(ok) = seen.lock().unwrap_or_else(|e| e.into_inner()).get(spec) {
            return *ok;
        }
        let ok = locate(spec).is_some_and(|(data, index)| {
            Face::parse(&data, index).is_ok_and(|f| f.permissions() != Some(ttf_parser::Permissions::Restricted))
        });
        seen.lock().unwrap_or_else(|e| e.into_inner()).insert(spec, ok);
        ok
    };
    if !usable(t.regular) {
        return None;
    }
    Some(t.bold.is_some_and(usable))
}

/// A face of the computer's own fonts, as a table entry names it (`fontnames::Target`): its file's bytes and its number
/// in the file. `file` or `file#n` is a file in the system's Fonts folders; `*Family` (`*Family:bold` for its bold face)
/// is a family macOS downloads only when asked for; `+file` is one this program carries.
fn locate(spec: &str) -> Option<(Vec<u8>, u32)> {
    if let Some(name) = spec.strip_prefix('+') {
        return carried_file(name).map(|data| (data.to_vec(), 0));
    }
    if let Some(rest) = spec.strip_prefix('*') {
        return match rest.strip_suffix(":bold") {
            Some(family) => downloaded(family, true),
            None => downloaded(rest, false),
        };
    }
    let (file, index) = match spec.split_once('#') {
        Some((f, n)) => (f, n.parse().unwrap_or(0)),
        None => (spec, 0),
    };
    Some((system_file(file)?, index))
}

/// Fonts this program carries for a family the system hasn't got. On a Mac, Carlito: an open font (SIL OFL 1.1) drawn to
/// Calibri's widths letter for letter, so a paragraph written in Calibri breaks its lines where it did. Windows has
/// Calibri itself and carries nothing.
#[cfg(target_os = "macos")]
const CARRIED: &[(&str, &[u8])] = &[
    ("Carlito-Regular.ttf", include_bytes!("../fonts/Carlito-Regular.ttf")),
    ("Carlito-Bold.ttf", include_bytes!("../fonts/Carlito-Bold.ttf")),
];
#[cfg(not(target_os = "macos"))]
const CARRIED: &[(&str, &[u8])] = &[];

fn carried_file(name: &str) -> Option<&'static [u8]> {
    CARRIED.iter().find(|(n, _)| *n == name).map(|(_, data)| *data)
}

/// A face of a family this program carries, its regular face or its bold one, for the page to draw an edited paragraph
/// with: the system hasn't got it, so the page can't name it in CSS alone.
pub fn carried(family: &str, bold: bool) -> Option<&'static [u8]> {
    let t = crate::fontnames::target(family)?;
    let spec = if bold { t.bold? } else { t.regular };
    carried_file(spec.strip_prefix('+')?)
}

#[cfg(not(target_os = "macos"))]
fn downloaded(_family: &str, _bold: bool) -> Option<(Vec<u8>, u32)> {
    None
}

/// A face of a family macOS downloads on request (Font Book's Download), once it has been downloaded. macOS keeps those
/// with its other downloaded assets, each in a folder whose name differs from one Mac to the next
/// (`/System/Library/AssetsV2/com_apple_MobileAsset_FontN/<hash>.asset/AssetData/Kaiti.ttc`), so the folders are
/// searched and each face's own family name is read. Only files whose name has the start of the family's first word
/// in it are opened (Kaiti.ttc, STFANGSO.ttf), not every font downloaded. The face nearest the weight wanted wins:
/// regular, or bold (600 and up) for `bold`.
#[cfg(target_os = "macos")]
fn downloaded(family: &str, bold: bool) -> Option<(Vec<u8>, u32)> {
    let word = family.split(' ').next()?.to_lowercase();
    let hint: String = word.strip_prefix("st").unwrap_or(&word).chars().take(5).collect();
    let want: u16 = if bold { 700 } else { 400 };
    let dirs = |p: &std::path::Path| std::fs::read_dir(p).into_iter().flatten().flatten().map(|e| e.path());
    let mut best: Option<(u16, Vec<u8>, u32)> = None;
    for root in ["/System/Library/AssetsV2", "/System/Library/Assets"] {
        let kinds = dirs(std::path::Path::new(root))
            .filter(|p| p.file_name().is_some_and(|n| n.to_string_lossy().starts_with("com_apple_MobileAsset_Font")));
        for file in kinds
            .flat_map(|k| dirs(&k).collect::<Vec<_>>())
            .flat_map(|a| dirs(&a.join("AssetData")).collect::<Vec<_>>())
        {
            let name = file.file_name().map(|n| n.to_string_lossy().to_lowercase()).unwrap_or_default();
            if !name.contains(&hint) || ![".ttf", ".ttc", ".otf"].iter().any(|x| name.ends_with(x)) {
                continue;
            }
            let Ok(data) = std::fs::read(&file) else { continue };
            for index in 0..ttf_parser::fonts_in_collection(&data).unwrap_or(1) {
                let Ok(face) = Face::parse(&data, index) else { continue };
                let names = face.names();
                let is_family = names.into_iter().any(|n| {
                    (n.name_id == ttf_parser::name_id::TYPOGRAPHIC_FAMILY || n.name_id == ttf_parser::name_id::FAMILY)
                        && n.to_string().is_some_and(|s| s == family)
                });
                let weight = face.weight().to_number();
                if !is_family || (weight >= 600) != bold {
                    continue;
                }
                let off = weight.abs_diff(want);
                if best.as_ref().is_none_or(|b| off < b.0) {
                    best = Some((off, data.clone(), index));
                }
            }
        }
    }
    best.map(|(_, data, index)| (data, index))
}

/// A font file of the computer's own: Windows' Fonts folder, then the one fonts installed for this user alone go to.
#[cfg(not(target_os = "macos"))]
fn system_file(name: &str) -> Option<Vec<u8>> {
    let windir =
        std::env::var_os("WINDIR").map(std::path::PathBuf::from).unwrap_or_else(|| "C:\\Windows".into()).join("Fonts");
    let user = std::env::var_os("LOCALAPPDATA")
        .map(|d| std::path::PathBuf::from(d).join("Microsoft").join("Windows").join("Fonts"));
    std::iter::once(windir).chain(user).find_map(|dir| std::fs::read(dir.join(name)).ok())
}

/// A font file of the computer's own: the system's Fonts folders (the Western faces from Office are in Supplemental),
/// then the ones fonts installed for every user and for this user alone go to.
#[cfg(target_os = "macos")]
fn system_file(name: &str) -> Option<Vec<u8>> {
    let user = std::env::var_os("HOME").map(|h| std::path::PathBuf::from(h).join("Library/Fonts"));
    ["/System/Library/Fonts", "/System/Library/Fonts/Supplemental", "/Library/Fonts"]
        .into_iter()
        .map(std::path::PathBuf::from)
        .chain(user)
        .find_map(|dir| std::fs::read(dir.join(name)).ok())
}

/// Noto Serif SC, which Windows installs with its Chinese language features: only used when it's on this computer.
fn serif_from_windows() -> Option<Arc<Vec<u8>>> {
    let dir =
        std::env::var_os("WINDIR").map(std::path::PathBuf::from).unwrap_or_else(|| "C:\\Windows".into()).join("Fonts");
    let data = std::fs::read(dir.join("NotoSerifSC-VF.ttf")).ok()?;
    // a font that says it mustn't be embedded isn't (OS/2 fsType bit 1)
    let face = Face::parse(&data, 0).ok()?;
    if face.permissions() == Some(ttf_parser::Permissions::Restricted) {
        return None;
    }
    Some(Arc::new(data))
}

#[cfg(all(test, target_os = "macos"))]
mod tests {
    /// every face the Mac's table names comes with macOS or with this program and may be embedded, its bold face too;
    /// the faces macOS only downloads on request may be missing
    #[test]
    fn the_macs_own_fonts_are_found() {
        for t in crate::fontnames::TARGETS.iter().filter(|t| !t.regular.starts_with('*')) {
            assert_eq!(super::available(t.family), Some(t.bold.is_some()), "{}", t.family);
        }
        assert!(super::carried("Carlito", true).is_some());
        assert!(super::carried("Songti SC", false).is_none());
    }
}
