//! Which of the computer's own fonts stands for the font a paragraph was written in, by name: the same name, a name
//! known to mean the same design (仿宋_GB2312 is FangSong, Helvetica is Arial), or else a font of the same kind (a 宋体
//! for a Song or Ming face, a 黑体 for a Hei or Gothic one). Words written into the paragraph again use it, so a letter
//! or a notice set in Windows' own fonts keeps its look. On a Mac the same tables are read, and each Windows family is
//! answered with the Mac's own face of that design or kind (宋体 with Songti SC, Microsoft YaHei with Hiragino Sans GB).
//! Plain tables and string work, nothing read from disk here: `embed.rs` finds the files.

/// A font on the computer: its family name, as a page's CSS names it too, and its files, the regular face and the bold
/// one if the family has one. A `.ttc` file holds several faces: `#n` picks the n-th.
pub struct Target {
    pub family: &'static str,
    pub regular: &'static str,
    pub bold: Option<&'static str>,
    /// it has the Chinese characters (a font without them is tried first for the rest of the text)
    pub cjk: bool,
}

const fn t(family: &'static str, regular: &'static str, bold: Option<&'static str>, cjk: bool) -> Target {
    Target { family, regular, bold, cjk }
}

const WINDOWS: &[Target] = &[
    t("SimSun", "simsun.ttc#0", None, true),
    t("NSimSun", "simsun.ttc#1", None, true),
    t("SimHei", "simhei.ttf", None, true),
    t("KaiTi", "simkai.ttf", None, true),
    t("FangSong", "simfang.ttf", None, true),
    t("Microsoft YaHei", "msyh.ttc#0", Some("msyhbd.ttc#0"), true),
    t("DengXian", "Deng.ttf", Some("Dengb.ttf"), true),
    // the 华文 fonts come with Office, not with Windows
    t("STSong", "STSONG.TTF", None, true),
    t("STZhongsong", "STZHONGS.TTF", None, true),
    t("STKaiti", "STKAITI.TTF", None, true),
    t("STFangsong", "STFANGSO.TTF", None, true),
    t("MS Mincho", "msmincho.ttc#0", None, true),
    t("MS Gothic", "msgothic.ttc#0", None, true),
    t("Yu Mincho", "yumin.ttf", Some("yumindb.ttf"), true),
    t("Yu Gothic", "YuGothR.ttc#0", Some("YuGothB.ttc#0"), true),
    t("Meiryo", "meiryo.ttc#0", Some("meiryob.ttc#0"), true),
    t("Malgun Gothic", "malgun.ttf", Some("malgunbd.ttf"), true),
    t("Arial", "arial.ttf", Some("arialbd.ttf"), false),
    t("Times New Roman", "times.ttf", Some("timesbd.ttf"), false),
    t("Courier New", "cour.ttf", Some("courbd.ttf"), false),
    t("Calibri", "calibri.ttf", Some("calibrib.ttf"), false),
    t("Cambria", "cambria.ttc#0", Some("cambriab.ttf"), false),
    t("Georgia", "georgia.ttf", Some("georgiab.ttf"), false),
    t("Verdana", "verdana.ttf", Some("verdanab.ttf"), false),
    t("Tahoma", "tahoma.ttf", Some("tahomabd.ttf"), false),
    t("Segoe UI", "segoeui.ttf", Some("segoeuib.ttf"), false),
    t("Consolas", "consola.ttf", Some("consolab.ttf"), false),
    t("Palatino Linotype", "pala.ttf", Some("palab.ttf"), false),
    t("Trebuchet MS", "trebuc.ttf", Some("trebucbd.ttf"), false),
    t("Lucida Console", "lucon.ttf", None, false),
    t("Franklin Gothic Medium", "framd.ttf", None, false),
    // these come with Office, not with Windows
    t("Book Antiqua", "BKANT.TTF", Some("ANTQUAB.TTF"), false),
    t("Garamond", "GARA.TTF", Some("GARABD.TTF"), false),
    t("Century Gothic", "GOTHIC.TTF", Some("GOTHICB.TTF"), false),
];

/// The Mac's own fonts that may be embedded: the ones macOS installs, in its Fonts folders. Songti.ttc's face 0
/// (Songti SC Black) says it mustn't be embedded, so the regular face is 6 and the bold 1. A file starting with `*` is
/// a family macOS downloads only when someone asks for it (Font Book's Download), found by its name wherever macOS put
/// it (`*Kaiti SC:bold` is its bold face); on a Mac that hasn't downloaded it, the next stand-in is used. A file starting
/// with `+` is one this program carries (`embed.rs`).
const MAC: &[Target] = &[
    t("Songti SC", "Songti.ttc#6", Some("Songti.ttc#1"), true),
    t("Kaiti SC", "*Kaiti SC", Some("*Kaiti SC:bold"), true),
    t("STFangsong", "*STFangsong", None, true),
    t("Heiti SC", "STHeiti Light.ttc#1", Some("STHeiti Medium.ttc#1"), true),
    t("Hiragino Sans GB", "Hiragino Sans GB.ttc#0", Some("Hiragino Sans GB.ttc#2"), true),
    t("Hiragino Mincho ProN", "ヒラギノ明朝 ProN.ttc#0", Some("ヒラギノ明朝 ProN.ttc#2"), true),
    t("Hiragino Sans", "ヒラギノ角ゴシック W3.ttc#0", Some("ヒラギノ角ゴシック W6.ttc#0"), true),
    t("Apple SD Gothic Neo", "AppleSDGothicNeo.ttc#0", Some("AppleSDGothicNeo.ttc#6"), true),
    t("Carlito", "+Carlito-Regular.ttf", Some("+Carlito-Bold.ttf"), false),
    t("Arial", "Arial.ttf", Some("Arial Bold.ttf"), false),
    t("Helvetica", "Helvetica.ttc#0", Some("Helvetica.ttc#1"), false),
    t("Times New Roman", "Times New Roman.ttf", Some("Times New Roman Bold.ttf"), false),
    t("Courier New", "Courier New.ttf", Some("Courier New Bold.ttf"), false),
    t("Georgia", "Georgia.ttf", Some("Georgia Bold.ttf"), false),
    t("Verdana", "Verdana.ttf", Some("Verdana Bold.ttf"), false),
    t("Tahoma", "Tahoma.ttf", Some("Tahoma Bold.ttf"), false),
    t("Menlo", "Menlo.ttc#0", Some("Menlo.ttc#1"), false),
];

/// The fonts of the system this program runs on.
pub const TARGETS: &[Target] = if cfg!(target_os = "macos") { MAC } else { WINDOWS };

/// On a Mac, the faces that stand for a Windows family the Mac hasn't got, the best first. A family both have (Arial)
/// stands for itself.
const ON_MAC: &[(&str, &[&str])] = &[
    ("SimSun", &["Songti SC"]),
    ("NSimSun", &["Songti SC"]),
    ("STSong", &["Songti SC"]),
    ("STZhongsong", &["Songti SC"]),
    // the Kai and Fang faces macOS downloads on request; without them a Song face is nearer than the family's own sans
    ("KaiTi", &["Kaiti SC", "Songti SC"]),
    ("STKaiti", &["Kaiti SC", "Songti SC"]),
    ("FangSong", &["STFangsong", "Songti SC"]),
    ("STFangsong", &["STFangsong", "Songti SC"]),
    ("SimHei", &["Heiti SC", "Hiragino Sans GB"]),
    ("Microsoft YaHei", &["Hiragino Sans GB", "Heiti SC"]),
    ("DengXian", &["Hiragino Sans GB", "Heiti SC"]),
    ("MS Mincho", &["Hiragino Mincho ProN"]),
    ("Yu Mincho", &["Hiragino Mincho ProN"]),
    ("MS Gothic", &["Hiragino Sans"]),
    ("Yu Gothic", &["Hiragino Sans"]),
    ("Meiryo", &["Hiragino Sans"]),
    ("Malgun Gothic", &["Apple SD Gothic Neo"]),
    // Carlito has Calibri's widths, letter for letter
    ("Calibri", &["Carlito", "Helvetica", "Arial"]),
    ("Segoe UI", &["Helvetica", "Arial"]),
    ("Cambria", &["Georgia", "Times New Roman"]),
    ("Consolas", &["Menlo", "Courier New"]),
    ("Palatino Linotype", &["Georgia", "Times New Roman"]),
    ("Book Antiqua", &["Georgia", "Times New Roman"]),
    ("Garamond", &["Times New Roman"]),
    ("Trebuchet MS", &["Helvetica", "Arial"]),
    ("Century Gothic", &["Helvetica", "Arial"]),
    ("Franklin Gothic Medium", &["Helvetica", "Arial"]),
    ("Lucida Console", &["Menlo", "Courier New"]),
];

/// Windows families, as the tables below answer, turned into this system's: on a Mac each one's stand-ins, without
/// repeats; elsewhere as they are.
fn here(families: Vec<&'static str>) -> Vec<&'static str> {
    if !cfg!(target_os = "macos") {
        return families;
    }
    let mut out = Vec::new();
    for f in families {
        let mine: &[&'static str] = match ON_MAC.iter().find(|(w, _)| *w == f) {
            Some((_, m)) => m,
            None => std::slice::from_ref(MAC.iter().find(|t| t.family == f).map(|t| &t.family).unwrap_or(&"")),
        };
        for m in mine.iter().filter(|m| !m.is_empty()) {
            if !out.contains(m) {
                out.push(*m);
            }
        }
    }
    out
}

pub fn target(family: &str) -> Option<&'static Target> {
    TARGETS.iter().find(|t| t.family == family)
}

/// Names a PDF may give, cleaned (`clean`), and the families that stand for them, the best first. A family's own name,
/// in English and in Chinese, is here too.
const ALIASES: &[(&[&str], &[&str])] = &[
    (&["simsun", "宋体", "song", "songti", "songtisc", "songtitc", "stsong", "华文宋体"], &["SimSun", "STSong"]),
    (&["nsimsun", "新宋体"], &["NSimSun", "SimSun"]),
    (&["simhei", "黑体", "heiti", "heitisc", "heititc", "stheiti", "华文黑体"], &["SimHei", "Microsoft YaHei"]),
    (
        &["kaiti", "楷体", "kaitigb2312", "楷体gb2312", "kaitisc", "kaititc", "stkaiti", "华文楷体", "方正楷体gbk"],
        &["KaiTi", "STKaiti"],
    ),
    (
        &["fangsong", "仿宋", "仿宋体", "fangsonggb2312", "仿宋gb2312", "stfangsong", "华文仿宋", "方正仿宋gbk"],
        &["FangSong", "STFangsong"],
    ),
    (&["stzhongsong", "华文中宋"], &["STZhongsong", "SimSun"]),
    // 方正小标宋, the title face of government documents, isn't on Windows: the heavier 华文中宋, else 宋体
    (
        &["方正小标宋简体", "方正小标宋", "小标宋", "fzxiaobiaosong", "fzxiaobiaosongb05s", "fzxbsjwgb10"],
        &["STZhongsong", "SimSun"],
    ),
    (
        &[
            "microsoftyahei",
            "微软雅黑",
            "yahei",
            "microsoftyaheiui",
            "pingfangsc",
            "pingfangtc",
            "苹方",
            "hiraginosansgb",
            "hiraginosansgbw3",
            "冬青黑体简体中文",
        ],
        &["Microsoft YaHei"],
    ),
    (&["dengxian", "等线"], &["DengXian", "Microsoft YaHei"]),
    (&["方正黑体gbk", "fzhei"], &["SimHei"]),
    // with the faces made to the same widths: Liberation and Croscore (Arimo, Tinos, Cousine), the URW clones
    // Ghostscript and TeX write (Nimbus, TeX Gyre)
    (
        &[
            "arial",
            "arialmt",
            "helvetica",
            "helveticaneue",
            "liberationsans",
            "arimo",
            "nimbussans",
            "nimbussanl",
            "texgyreheros",
        ],
        &["Arial"],
    ),
    (
        &[
            "timesnewroman",
            "timesnewromanpsmt",
            "timesnewromanps",
            "times",
            "timesroman",
            "liberationserif",
            "tinos",
            "nimbusroman",
            "nimbusromno9l",
            "texgyretermes",
        ],
        &["Times New Roman"],
    ),
    (
        &[
            "couriernew",
            "couriernewpsmt",
            "courier",
            "liberationmono",
            "cousine",
            "nimbusmono",
            "nimbusmonl",
            "nimbusmonops",
            "texgyrecursor",
        ],
        &["Courier New"],
    ),
    (&["calibri", "carlito"], &["Calibri"]),
    // Office's newer default: Calibri is the nearest Windows has
    (&["aptos"], &["Calibri"]),
    (&["cambria", "caladea"], &["Cambria"]),
    (&["georgia"], &["Georgia"]),
    (&["verdana"], &["Verdana"]),
    (&["tahoma"], &["Tahoma"]),
    (&["segoeui"], &["Segoe UI"]),
    (&["consolas", "menlo", "monaco", "sfmono"], &["Consolas"]),
    (
        &["palatinolinotype", "palatino", "palladio", "urwpalladio", "texgyrepagella"],
        &["Palatino Linotype", "Book Antiqua"],
    ),
    (&["bookantiqua"], &["Book Antiqua", "Palatino Linotype"]),
    (&["garamond", "ebgaramond", "adobegaramond", "adobegaramondpro"], &["Garamond", "Times New Roman"]),
    (&["trebuchetms", "trebuchet"], &["Trebuchet MS"]),
    // Century Gothic is drawn to ITC Avant Garde's widths
    (
        &["centurygothic", "avantgarde", "itcavantgarde", "itcavantgardegothic", "urwgothic", "texgyreadventor"],
        &["Century Gothic", "Arial"],
    ),
    (&["franklingothic", "franklingothicmedium", "itcfranklingothic"], &["Franklin Gothic Medium", "Arial"]),
    (&["lucidaconsole", "lucidasanstypewriter"], &["Lucida Console", "Courier New"]),
    (&["msmincho", "ｍｓ明朝", "hiraginomincho", "hiraginominchopro", "yumincho"], &["MS Mincho", "Yu Mincho"]),
    (&["msgothic", "ｍｓゴシック", "hiraginosans", "hiraginokakugothic", "yugothic"], &["MS Gothic", "Yu Gothic"]),
    (&["meiryo"], &["Meiryo"]),
    (&["malgungothic", "맑은고딕", "applesdgothicneo"], &["Malgun Gothic"]),
];

/// The kind of face a name or a font's own description says it is, when its name is none of the above.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Kind {
    Serif,
    Sans,
    Kai,
    Fang,
    Mono,
}

fn kind_of(name: &str) -> Option<Kind> {
    let has = |words: &[&str]| words.iter().any(|w| name.contains(w));
    // 仿宋 before 宋, 楷 before anything a 楷 name may also carry
    if has(&["fang", "仿"]) {
        Some(Kind::Fang)
    } else if has(&["kai", "楷"]) {
        Some(Kind::Kai)
    } else if has(&["mono", "courier", "consol", "等宽"]) {
        Some(Kind::Mono)
    } else if has(&["hei", "gothic", "sans", "yahei", "arial", "helvetica", "黑", "雅黑", "圆"]) {
        Some(Kind::Sans)
    } else if has(&[
        "song",
        "ming",
        "serif",
        "times",
        "mincho",
        "roman",
        "garamond",
        "baskerville",
        "caslon",
        "bodoni",
        "palatino",
        "antiqua",
        "schoolbook",
        "宋",
        "明",
        "标宋",
    ]) {
        Some(Kind::Serif)
    } else {
        None
    }
}

fn kind_families(kind: Kind, cjk: bool) -> &'static [&'static str] {
    match (kind, cjk) {
        (Kind::Serif, true) => &["SimSun", "STSong"],
        (Kind::Sans, true) => &["SimHei", "Microsoft YaHei"],
        (Kind::Kai, _) => &["KaiTi", "STKaiti"],
        (Kind::Fang, _) => &["FangSong", "STFangsong"],
        (Kind::Serif, false) => &["Times New Roman"],
        (Kind::Sans, false) => &["Arial"],
        (Kind::Mono, _) => &["Courier New"],
    }
}

/// The characters that make up the Chinese font names this table knows, in GBK, which a PDF made on a Chinese system
/// often writes a font's name in. Only these: a name in other characters isn't one the table could match anyway.
const GBK: &[(u16, char)] = &[
    (0xCBCE, '宋'),
    (0xCCE5, '体'),
    (0xD0C2, '新'),
    (0xBADA, '黑'),
    (0xBFAC, '楷'),
    (0xB7C2, '仿'),
    (0xCEA2, '微'),
    (0xC8ED, '软'),
    (0xD1C5, '雅'),
    (0xB5C8, '等'),
    (0xCFDF, '线'),
    (0xBBAA, '华'),
    (0xCEC4, '文'),
    (0xD6D0, '中'),
    (0xB7BD, '方'),
    (0xD5FD, '正'),
    (0xD0A1, '小'),
    (0xB1EA, '标'),
    (0xBCF2, '简'),
    (0xC3F7, '明'),
    (0xC6BB, '苹'),
];

/// A font's name as the PDF stores it (`/BaseFont`, after `#xx` escapes): UTF-8, or else GBK for the characters above.
pub fn decode(bytes: &[u8]) -> String {
    if let Ok(s) = std::str::from_utf8(bytes) {
        return s.to_string();
    }
    let mut out = String::new();
    let mut i = 0;
    while i < bytes.len() {
        let b = bytes[i];
        if b < 0x80 {
            out.push(b as char);
            i += 1;
        } else if i + 1 < bytes.len() {
            let code = ((b as u16) << 8) | bytes[i + 1] as u16;
            out.push(GBK.iter().find(|(c, _)| *c == code).map(|(_, ch)| *ch).unwrap_or('?'));
            i += 2;
        } else {
            i += 1;
        }
    }
    out
}

/// A name as the table knows it: without the subset tag (`ABCDEF+`), without the style after a comma or a dash
/// (`,Bold`, `-BoldMT`), without the style words Word and Acrobat add (`Bold`, `MT`, `PSMT`, `Regular`), in lower case,
/// with no spaces, dashes or underscores.
pub fn clean(name: &str) -> String {
    let mut s = name;
    if let Some((tag, rest)) = s.split_once('+') {
        if tag.len() == 6 && tag.chars().all(|c| c.is_ascii_uppercase()) {
            s = rest;
        }
    }
    let s = s.split(',').next().unwrap_or(s);
    // a style after a dash, but not the dash in a name such as Microsoft-YaHei: only known style words go
    let lower = s.to_lowercase();
    let mut base = lower.as_str();
    if let Some((head, tail)) = base.rsplit_once('-') {
        if is_style(tail) {
            base = head;
        }
    }
    let mut out: String = base.chars().filter(|c| !matches!(c, ' ' | '-' | '_')).collect();
    for suffix in ["psmt", "mt", "regular", "bolditalic", "bold", "italic", "oblique", "light", "medium"] {
        if out.len() > suffix.len() + 2 && out.ends_with(suffix) {
            out.truncate(out.len() - suffix.len());
        }
    }
    out
}

fn is_style(s: &str) -> bool {
    let s = s.trim_end_matches("mt").trim_end_matches("ps");
    matches!(
        s,
        "bold" | "italic" | "bolditalic" | "oblique" | "boldoblique" | "regular" | "roman" | "light" | "medium" | ""
            // the URW fonts' own abbreviations (NimbusRomNo9L-Regu, NimbusSanL-BoldItal)
            | "regu" | "medi" | "reguital" | "mediital" | "boldital"
            // a weight some families call by name (ITCAvantGarde-Book, Futura-Demi)
            | "book" | "demi"
    )
}

/// Whether a font's name says it is bold.
pub fn says_bold(name: &str) -> bool {
    let l = name.to_lowercase();
    l.contains("bold") || l.contains("black") || l.contains("heavy") || l.contains("粗")
}

/// Founder (方正) faces, the ones Chinese government documents are set in, as a PDF names them: `FZ`, the face in
/// pinyin initials, the character set (`K` for GBK, `JW` for 简体, `F` or `FT` for 繁体), then `--GBK1-0` or the like.
/// FZFSK--GBK1-0 is 方正仿宋_GBK, FZXBSJW--GB1-0 方正小标宋简体. None of them comes with Windows: the faces that stand
/// for them, the best first.
const FOUNDER: &[(&str, &[&str])] = &[
    ("fs", &["FangSong", "STFangsong"]),     // 仿宋
    ("kt", &["KaiTi", "STKaiti"]),           // 楷体
    ("ht", &["SimHei", "Microsoft YaHei"]),  // 黑体
    ("dht", &["SimHei", "Microsoft YaHei"]), // 大黑
    ("lth", &["Microsoft YaHei", "SimHei"]), // 兰亭黑
    ("ss", &["SimSun", "STSong"]),           // 书宋
    ("bs", &["SimSun", "STSong"]),           // 报宋
    // the heavy title faces: the heavier 华文中宋, else 宋体
    ("xbs", &["STZhongsong", "SimSun"]), // 小标宋
    ("dbs", &["STZhongsong", "SimSun"]), // 大标宋
    ("cs", &["STZhongsong", "SimSun"]),  // 粗宋
];

/// A cleaned name (`clean`) read as a Founder abbreviation: the initials must be followed by a character set or by
/// nothing, so that FZShuSong (spelt out, found by its kind) or a word that only starts like one isn't taken for one.
fn founder(key: &str) -> Option<&'static [&'static str]> {
    let rest = key.strip_prefix("fz")?;
    FOUNDER.iter().find_map(|(initials, fams)| {
        let set = rest.strip_prefix(initials)?;
        (set.is_empty() || ["k", "jw", "ft", "f", "gb", "b5"].iter().any(|s| set.starts_with(s))).then_some(*fams)
    })
}

/// The families one name stands for, the best first, None when the name says nothing.
fn by_name(name: &str) -> Option<Vec<&'static str>> {
    let key = clean(name);
    if key.is_empty() {
        return None;
    }
    if let Some((_, fams)) = ALIASES.iter().find(|(names, _)| names.contains(&key.as_str())) {
        return Some(fams.to_vec());
    }
    if let Some(t) = WINDOWS.iter().find(|t| clean(t.family) == key) {
        return Some(vec![t.family]);
    }
    founder(&key).map(|f| f.to_vec())
}

/// The families that stand for a paragraph's font, the best first. `names` are what the font calls itself, the most
/// telling first: its `/BaseFont`, then its descriptor's `/FontName` and `/FontFamily` (a PDF often gives an
/// abbreviation in the first and the full name in the last). Each name is tried for what it names, then each for the
/// kind it says, then the kind the description (`serif`, `fixed`: the FontDescriptor's flags) says. `cjk`: the
/// paragraph has Chinese, Japanese or Korean characters, so a kind is answered with a font that has them. The families
/// are this system's (`TARGETS`).
pub fn families(names: &[&str], serif: bool, fixed: bool, cjk: bool) -> Vec<&'static str> {
    here(wanted(names, serif, fixed, cjk))
}

/// The same, as Windows' families.
fn wanted(names: &[&str], serif: bool, fixed: bool, cjk: bool) -> Vec<&'static str> {
    if let Some(fams) = names.iter().find_map(|n| by_name(n)) {
        return fams;
    }
    let kind = names.iter().find_map(|n| kind_of(&clean(n))).or(if fixed {
        Some(Kind::Mono)
    } else if serif {
        Some(Kind::Serif)
    } else {
        None
    });
    kind.map(|k| kind_families(k, cjk).to_vec()).unwrap_or_default()
}

/// Whether a character is one of the Chinese, Japanese or Korean ones.
pub fn is_cjk(c: char) -> bool {
    matches!(c as u32,
        0x2E80..=0x9FFF | 0xAC00..=0xD7AF | 0xF900..=0xFAFF | 0xFE30..=0xFE4F | 0xFF00..=0xFFEF | 0x20000..=0x3FFFF)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names_are_cleaned_the_way_pdfs_write_them() {
        assert_eq!(clean("ABCDEF+SimSun"), "simsun");
        assert_eq!(clean("BCDEEE+TimesNewRomanPSMT"), "timesnewroman");
        assert_eq!(clean("Arial-BoldMT"), "arial");
        assert_eq!(clean("Arial,Bold"), "arial");
        assert_eq!(clean("FangSong_GB2312"), "fangsonggb2312");
        assert_eq!(clean("仿宋_GB2312"), "仿宋gb2312");
        assert_eq!(clean("Microsoft-YaHei"), "microsoftyahei");
        assert_eq!(clean("MicrosoftYaHei-Bold"), "microsoftyahei");
        assert_eq!(clean("Helvetica"), "helvetica");
        assert_eq!(clean("ABC+Times"), "abc+times", "only a six-capital tag is a subset tag");
    }

    #[test]
    fn gbk_names_are_read() {
        assert_eq!(decode(&[0xCB, 0xCE, 0xCC, 0xE5]), "宋体");
        assert_eq!(decode(b"\xB7\xC2\xCB\xCE_GB2312"), "仿宋_GB2312");
        assert_eq!(decode(b"\xCE\xA2\xC8\xED\xD1\xC5\xBA\xDA"), "微软雅黑");
        assert_eq!(decode("宋体".as_bytes()), "宋体", "UTF-8 as it is");
        assert_eq!(decode(b"ABCDEF+SimSun"), "ABCDEF+SimSun");
    }

    #[test]
    fn government_documents_keep_their_fonts() {
        assert_eq!(wanted(&["仿宋_GB2312"], false, false, true), ["FangSong", "STFangsong"]);
        assert_eq!(wanted(&["FangSong_GB2312"], false, false, true), ["FangSong", "STFangsong"]);
        assert_eq!(wanted(&["楷体_GB2312"], false, false, true), ["KaiTi", "STKaiti"]);
        assert_eq!(wanted(&["ABCDEF+宋体"], false, false, true), ["SimSun", "STSong"]);
        assert_eq!(wanted(&["ABCDEF+SimHei"], false, false, true), ["SimHei", "Microsoft YaHei"]);
        let hei = decode(&[0xBA, 0xDA, 0xCC, 0xE5]);
        assert_eq!(wanted(&[&hei], false, false, true), ["SimHei", "Microsoft YaHei"]);
        // 方正小标宋 isn't on Windows: a heavier Song face stands for it, by its Chinese name or its PostScript one
        assert_eq!(wanted(&["FZXBSJW--GB1-0"], false, false, true), ["STZhongsong", "SimSun"]);
        assert_eq!(wanted(&["方正小标宋简体"], false, false, true), ["STZhongsong", "SimSun"]);
        // a 方正 face the table doesn't name goes by its kind
        assert_eq!(wanted(&["方正书宋简体"], false, false, true), ["SimSun", "STSong"]);
    }

    #[test]
    fn founder_faces_by_their_abbreviations() {
        // the four faces of a government document as Founder's GBK fonts name them, subset tag and all
        assert_eq!(wanted(&["EERYIN+FZFSK--GBK1-0"], true, false, true), ["FangSong", "STFangsong"]);
        assert_eq!(wanted(&["ABCDEF+FZKTK--GBK1-0"], false, false, true), ["KaiTi", "STKaiti"]);
        assert_eq!(wanted(&["ABCDEF+FZHTK--GBK1-0"], false, false, true), ["SimHei", "Microsoft YaHei"]);
        assert_eq!(wanted(&["ABCDEF+FZXBSK--GBK1-0"], false, false, true), ["STZhongsong", "SimSun"]);
        // their 简体 and 繁体 versions, and the other common ones
        assert_eq!(wanted(&["FZFSJW--GB1-0"], false, false, true), ["FangSong", "STFangsong"]);
        assert_eq!(wanted(&["FZKTJW--GB1-0"], false, false, true), ["KaiTi", "STKaiti"]);
        assert_eq!(wanted(&["FZHTJW--GB1-0"], false, false, true), ["SimHei", "Microsoft YaHei"]);
        assert_eq!(wanted(&["FZKTFT--B5-0"], false, false, true), ["KaiTi", "STKaiti"]);
        assert_eq!(wanted(&["FZSSK--GBK1-0"], false, false, true), ["SimSun", "STSong"]);
        assert_eq!(wanted(&["FZSSJW--GB1-0"], false, false, true), ["SimSun", "STSong"]);
        assert_eq!(wanted(&["FZBSJW--GB1-0"], false, false, true), ["SimSun", "STSong"]);
        assert_eq!(wanted(&["FZDBSK--GBK1-0"], false, false, true), ["STZhongsong", "SimSun"]);
        assert_eq!(wanted(&["FZCSK--GBK1-0"], false, false, true), ["STZhongsong", "SimSun"]);
        assert_eq!(wanted(&["FZLTHK--GBK1-0"], false, false, true), ["Microsoft YaHei", "SimHei"]);
        // spelt out, they go by their kind
        assert_eq!(wanted(&["FZShuSong-Z01"], false, false, true), ["SimSun", "STSong"]);
        assert_eq!(wanted(&["FZKai-Z03"], false, false, true), ["KaiTi", "STKaiti"]);
        // initials not followed by a character set aren't taken for an abbreviation
        assert_eq!(wanted(&["FZSomething"], false, false, true), Vec::<&str>::new());
    }

    #[test]
    fn the_descriptor_names_when_the_font_name_says_nothing() {
        // the descriptor's /FontFamily gives the full name of an abbreviation the table doesn't know
        assert_eq!(
            wanted(&["ABCDEF+XYZ1", "ABCDEF+XYZ1", "FZFangSong-Z02"], false, false, true),
            ["FangSong", "STFangsong"]
        );
        // a name that names a font wins over a later one that only gives a kind
        assert_eq!(wanted(&["ABCDEF+SimSun", "SimSun", "Some Sans"], false, false, true), ["SimSun", "STSong"]);
        // an earlier name's kind wins over the descriptor's flags
        assert_eq!(wanted(&["ABCDEF+F1", "", "Hei"], true, false, true), ["SimHei", "Microsoft YaHei"]);
        assert_eq!(wanted(&["ABCDEF+F1", "", ""], true, false, true), ["SimSun", "STSong"], "the flags say serif");
    }

    #[test]
    fn western_fonts_and_their_stand_ins() {
        assert_eq!(wanted(&["Helvetica"], false, false, false), ["Arial"]);
        assert_eq!(wanted(&["ArialMT"], false, false, false), ["Arial"]);
        assert_eq!(wanted(&["Times-Roman"], true, false, false), ["Times New Roman"]);
        assert_eq!(wanted(&["ABCDEF+Calibri-Bold"], false, false, false), ["Calibri"]);
        assert_eq!(wanted(&["Courier"], false, true, false), ["Courier New"]);
        assert_eq!(wanted(&["Georgia"], true, false, false), ["Georgia"]);
        assert_eq!(wanted(&["Palatino-Roman"], true, false, false), ["Palatino Linotype", "Book Antiqua"]);
        assert_eq!(wanted(&["ABCDEF+Aptos-Bold"], false, false, false), ["Calibri"]);
        assert_eq!(wanted(&["ITCAvantGarde-Book"], false, false, false), ["Century Gothic", "Arial"]);
        assert_eq!(wanted(&["LucidaConsole"], false, true, false), ["Lucida Console", "Courier New"]);
    }

    #[test]
    fn the_clones_ghostscript_and_tex_write() {
        assert_eq!(clean("NimbusRomNo9L-Regu"), "nimbusromno9l");
        assert_eq!(clean("ABCDEF+NimbusSanL-BoldItal"), "nimbussanl");
        assert_eq!(wanted(&["NimbusRomNo9L-Medi"], true, false, false), ["Times New Roman"]);
        assert_eq!(wanted(&["NimbusSanL-Regu"], false, false, false), ["Arial"]);
        assert_eq!(wanted(&["NimbusMonL-Regu"], false, true, false), ["Courier New"]);
        assert_eq!(wanted(&["NimbusSans-Regular"], false, false, false), ["Arial"]);
        assert_eq!(wanted(&["TeXGyreTermes-Regular"], true, false, false), ["Times New Roman"]);
        assert_eq!(wanted(&["ABCDEF+TimesNewRomanPS-BoldMT"], true, false, false), ["Times New Roman"]);
    }

    #[test]
    fn a_classic_serif_goes_to_a_serif() {
        assert_eq!(wanted(&["ABCDEF+Baskerville"], false, false, false), ["Times New Roman"]);
        assert_eq!(wanted(&["CenturySchoolbook"], false, false, false), ["Times New Roman"]);
    }

    #[test]
    fn an_unknown_name_goes_by_its_kind() {
        assert_eq!(wanted(&["ABCDEF+SourceHanSerifSC-Regular"], false, false, true), ["SimSun", "STSong"]);
        assert_eq!(wanted(&["NotoSansCJKsc"], false, false, true), ["SimHei", "Microsoft YaHei"]);
        assert_eq!(wanted(&["ABCDEF+Minion"], true, false, false), ["Times New Roman"], "the descriptor says serif");
        assert_eq!(
            wanted(&["ABCDEF+Myriad"], false, false, false),
            Vec::<&str>::new(),
            "nothing says: the family's own"
        );
        assert_eq!(wanted(&["ABCDEF+F1"], false, true, false), ["Courier New"]);
    }

    #[test]
    fn bold_and_cjk() {
        assert!(says_bold("Arial-BoldMT") && says_bold("SimHei,Bold") && !says_bold("SimSun"));
        assert!(is_cjk('宋') && is_cjk('、') && is_cjk('한') && !is_cjk('a') && !is_cjk('1'));
    }

    #[test]
    fn every_name_points_at_a_known_family() {
        for (_, fams) in ALIASES {
            for f in *fams {
                assert!(WINDOWS.iter().any(|t| t.family == *f), "{f}");
            }
        }
        for k in [Kind::Serif, Kind::Sans, Kind::Kai, Kind::Fang, Kind::Mono] {
            for cjk in [true, false] {
                for f in kind_families(k, cjk) {
                    assert!(WINDOWS.iter().any(|t| t.family == *f), "{f}");
                }
            }
        }
    }

    #[test]
    fn every_windows_family_has_a_mac_stand_in() {
        for w in WINDOWS {
            let on_mac = ON_MAC.iter().find(|(f, _)| *f == w.family).map(|(_, m)| m.to_vec());
            let on_mac =
                on_mac.unwrap_or_else(|| MAC.iter().filter(|t| t.family == w.family).map(|t| t.family).collect());
            assert!(!on_mac.is_empty(), "{}", w.family);
            for m in on_mac {
                let t = MAC.iter().find(|t| t.family == m).unwrap_or_else(|| panic!("{m}"));
                assert_eq!(t.cjk, w.cjk, "{} for {}", m, w.family);
            }
        }
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn a_mac_answers_with_its_own_faces() {
        assert_eq!(families(&["ABCDEF+宋体"], false, false, true), ["Songti SC"]);
        assert_eq!(families(&["仿宋_GB2312"], false, false, true), ["STFangsong", "Songti SC"]);
        assert_eq!(families(&["楷体_GB2312"], false, false, true), ["Kaiti SC", "Songti SC"]);
        assert_eq!(families(&["FZFSK--GBK1-0"], false, false, true), ["STFangsong", "Songti SC"]);
        assert_eq!(families(&["微软雅黑"], false, false, true), ["Hiragino Sans GB", "Heiti SC"]);
        assert_eq!(families(&["SimHei"], false, false, true), ["Heiti SC", "Hiragino Sans GB"]);
        assert_eq!(families(&["ArialMT"], false, false, false), ["Arial"]);
        assert_eq!(families(&["ABCDEF+Calibri-Bold"], false, false, false), ["Carlito", "Helvetica", "Arial"]);
        assert_eq!(families(&["ABCDEF+F1"], false, true, false), ["Courier New"]);
        assert_eq!(families(&["MS-Mincho"], false, false, true), ["Hiragino Mincho ProN"]);
    }
}
