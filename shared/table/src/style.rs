//! Cell styles as Sheets' page holds them: one list of resolved styles for the workbook (index 0 is the default style),
//! and per cell the index of its style. The readers here (HTML tables, Excel 2003 XML, XLS) resolve every font, fill,
//! border, alignment and number format to plain values (`#rrggbb` colours, points, format codes), and `Styles` keeps
//! each distinct style once.

use serde_json::{Map, Value, json};
use std::collections::HashMap;

/// One side of a cell's border: the line ('thin', 'medium', 'thick', 'dashed', 'dotted', 'double', 'hair', …) and colour.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Edge {
    pub style: String,
    pub color: Option<String>,
}

/// A style being resolved. `None` is "not said": a later rule or the default decides. `u: Some("")` is "no underline".
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Style {
    pub font: Option<String>,
    pub sz: Option<f64>,
    pub b: Option<bool>,
    pub i: Option<bool>,
    pub u: Option<String>,
    pub s: Option<bool>,
    pub color: Option<String>,
    /// `Some(None)`: said to be no fill.
    pub fill: Option<Option<String>>,
    /// top, bottom, left, right; `Some(None)`: said to be no line.
    pub border: [Option<Option<Edge>>; 4],
    pub h: Option<String>,
    pub v: Option<String>,
    pub indent: Option<u32>,
    pub wrap: Option<bool>,
    pub rot: Option<i32>,
    pub num_fmt: Option<String>,
}

pub const TOP: usize = 0;
pub const BOTTOM: usize = 1;
pub const LEFT: usize = 2;
pub const RIGHT: usize = 3;

impl Style {
    /// Everything `over` says, over what this says.
    pub fn merge(&mut self, over: &Style) {
        macro_rules! take {
            ($($f:ident),*) => { $( if over.$f.is_some() { self.$f = over.$f.clone(); } )* };
        }
        take!(font, sz, b, i, u, s, color, fill, h, v, indent, wrap, rot, num_fmt);
        for k in 0..4 {
            if over.border[k].is_some() {
                self.border[k] = over.border[k].clone();
            }
        }
    }

    /// The style as the page's resolved style object: only what differs from nothing at all.
    pub fn to_value(&self) -> Value {
        let mut o = Map::new();
        let mut font = Map::new();
        if let Some(n) = self.font.as_ref().filter(|n| !n.is_empty()) {
            font.insert("name".into(), json!(n));
        }
        if let Some(sz) = self.sz.filter(|s| *s > 0.0) {
            font.insert("sz".into(), json!(round2(sz)));
        }
        if self.b == Some(true) {
            font.insert("b".into(), json!(true));
        }
        if self.i == Some(true) {
            font.insert("i".into(), json!(true));
        }
        if let Some(u) = self.u.as_ref().filter(|u| !u.is_empty()) {
            font.insert("u".into(), json!(u));
        }
        if self.s == Some(true) {
            font.insert("s".into(), json!(true));
        }
        if let Some(c) = &self.color {
            font.insert("color".into(), json!(c));
        }
        if !font.is_empty() {
            o.insert("font".into(), Value::Object(font));
        }
        if let Some(Some(f)) = &self.fill {
            o.insert("fill".into(), json!(f));
        }
        let mut border = Map::new();
        for (k, name) in ["t", "b", "l", "r"].iter().enumerate() {
            if let Some(Some(e)) = &self.border[k] {
                let mut side = Map::new();
                side.insert("style".into(), json!(e.style));
                if let Some(c) = &e.color {
                    side.insert("color".into(), json!(c));
                }
                border.insert((*name).into(), Value::Object(side));
            }
        }
        if !border.is_empty() {
            o.insert("border".into(), Value::Object(border));
        }
        if let Some(h) = self.h.as_ref().filter(|h| !h.is_empty() && *h != "general") {
            o.insert("h".into(), json!(h));
        }
        if let Some(v) = self.v.as_ref().filter(|v| !v.is_empty()) {
            o.insert("v".into(), json!(v));
        }
        if let Some(n) = self.indent.filter(|n| *n > 0) {
            o.insert("indent".into(), json!(n));
        }
        if self.wrap == Some(true) {
            o.insert("wrap".into(), json!(true));
        }
        if let Some(r) = self.rot.filter(|r| *r != 0) {
            o.insert("rot".into(), json!(r));
        }
        if let Some(f) = self.num_fmt.as_ref().filter(|f| !f.is_empty() && *f != "General") {
            o.insert("numFmt".into(), json!(f));
        }
        Value::Object(o)
    }
}

fn round2(x: f64) -> f64 {
    (x * 100.0).round() / 100.0
}

/// The workbook's styles, each distinct resolved style once. Index 0 is the default style.
pub struct Styles {
    list: Vec<Value>,
    seen: HashMap<String, usize>,
}

impl Styles {
    /// `default`: the workbook's default (Normal) style, index 0.
    pub fn new(default: &Style) -> Self {
        let v = default.to_value();
        let mut seen = HashMap::new();
        seen.insert(v.to_string(), 0);
        Styles { list: vec![v], seen }
    }

    pub fn id(&mut self, s: &Style) -> usize {
        let v = s.to_value();
        let key = v.to_string();
        if let Some(i) = self.seen.get(&key) {
            return *i;
        }
        self.list.push(v);
        self.seen.insert(key, self.list.len() - 1);
        self.list.len() - 1
    }

    pub fn len(&self) -> usize {
        self.list.len()
    }

    pub fn is_empty(&self) -> bool {
        self.list.is_empty()
    }

    pub fn into_value(self) -> Value {
        Value::Array(self.list)
    }
}

/// Excel's 64 indexed colours (BIFF8's default palette): 0–7 fixed, 8–63 the palette a workbook may replace.
pub const PALETTE: [u32; 64] = [
    0x000000, 0xFFFFFF, 0xFF0000, 0x00FF00, 0x0000FF, 0xFFFF00, 0xFF00FF, 0x00FFFF, // 0-7
    0x000000, 0xFFFFFF, 0xFF0000, 0x00FF00, 0x0000FF, 0xFFFF00, 0xFF00FF, 0x00FFFF, // 8-15
    0x800000, 0x008000, 0x000080, 0x808000, 0x800080, 0x008080, 0xC0C0C0, 0x808080, // 16-23
    0x9999FF, 0x993366, 0xFFFFCC, 0xCCFFFF, 0x660066, 0xFF8080, 0x0066CC, 0xCCCCFF, // 24-31
    0x000080, 0xFF00FF, 0xFFFF00, 0x00FFFF, 0x800080, 0x800000, 0x008080, 0x0000FF, // 32-39
    0x00CCFF, 0xCCFFFF, 0xCCFFCC, 0xFFFF99, 0x99CCFF, 0xFF99CC, 0xCC99FF, 0xFFCC99, // 40-47
    0x3366FF, 0x33CCCC, 0x99CC00, 0xFFCC00, 0xFF9900, 0xFF6600, 0x666699, 0x969696, // 48-55
    0x003366, 0x339966, 0x003300, 0x333300, 0x993300, 0x993366, 0x333399, 0x333333, // 56-63
];

pub fn hex(rgb: u32) -> String {
    format!("#{:06x}", rgb & 0xFF_FFFF)
}

/// A CSS or Excel colour (`#rgb`, `#rrggbb`, `rgb(…)`, a colour name) as `#rrggbb`; None for "auto", "transparent" and
/// anything not a colour.
pub fn css_color(v: &str) -> Option<String> {
    let v = v.trim().trim_matches(|c| c == '"' || c == '\'').trim();
    let lower = v.to_ascii_lowercase();
    let lower = lower.trim_end_matches("!important").trim();
    if let Some(h) = lower.strip_prefix('#') {
        let h: String = h.chars().take_while(|c| c.is_ascii_hexdigit()).collect();
        return match h.len() {
            3 => {
                let mut out = String::from("#");
                for c in h.chars() {
                    out.push(c);
                    out.push(c);
                }
                Some(out)
            }
            6 => Some(format!("#{h}")),
            8 => Some(format!("#{}", &h[..6])),
            _ => None,
        };
    }
    if let Some(inner) = lower.strip_prefix("rgba(").or_else(|| lower.strip_prefix("rgb(")) {
        let inner = inner.trim_end_matches(')');
        let parts: Vec<f64> = inner
            .split(|c| c == ',' || c == ' ' || c == '/')
            .filter(|p| !p.is_empty())
            .map(|p| {
                let p = p.trim();
                match p.strip_suffix('%') {
                    Some(q) => q.parse::<f64>().unwrap_or(0.0) * 2.55,
                    None => p.parse::<f64>().unwrap_or(0.0),
                }
            })
            .collect();
        if parts.len() >= 3 {
            if parts.len() >= 4 && parts[3] == 0.0 {
                return None;
            }
            let c = |x: f64| x.round().clamp(0.0, 255.0) as u32;
            return Some(hex((c(parts[0]) << 16) | (c(parts[1]) << 8) | c(parts[2])));
        }
        return None;
    }
    let rgb = match lower {
        "black" | "windowtext" | "buttontext" | "infotext" | "captiontext" => 0x000000,
        "white" | "window" | "buttonface" => 0xFFFFFF,
        "red" => 0xFF0000,
        "green" => 0x008000,
        "lime" => 0x00FF00,
        "blue" => 0x0000FF,
        "yellow" => 0xFFFF00,
        "fuchsia" | "magenta" => 0xFF00FF,
        "aqua" | "cyan" => 0x00FFFF,
        "maroon" => 0x800000,
        "navy" => 0x000080,
        "olive" => 0x808000,
        "purple" => 0x800080,
        "teal" => 0x008080,
        "silver" => 0xC0C0C0,
        "gray" | "grey" => 0x808080,
        "darkgray" | "darkgrey" => 0xA9A9A9,
        "lightgray" | "lightgrey" => 0xD3D3D3,
        "gainsboro" => 0xDCDCDC,
        "whitesmoke" => 0xF5F5F5,
        "orange" => 0xFFA500,
        "darkorange" => 0xFF8C00,
        "pink" => 0xFFC0CB,
        "brown" => 0xA52A2A,
        "gold" => 0xFFD700,
        "darkred" => 0x8B0000,
        "darkgreen" => 0x006400,
        "darkblue" => 0x00008B,
        "lightblue" => 0xADD8E6,
        "lightgreen" => 0x90EE90,
        "lightyellow" => 0xFFFFE0,
        "skyblue" => 0x87CEEB,
        "steelblue" => 0x4682B4,
        "royalblue" => 0x4169E1,
        "orangered" => 0xFF4500,
        "tomato" => 0xFF6347,
        "beige" => 0xF5F5DC,
        "ivory" => 0xFFFFF0,
        "lavender" => 0xE6E6FA,
        "violet" => 0xEE82EE,
        "indigo" => 0x4B0082,
        "coral" => 0xFF7F50,
        "salmon" => 0xFA8072,
        "khaki" => 0xF0E68C,
        "tan" => 0xD2B48C,
        "crimson" => 0xDC143C,
        _ => return None,
    };
    Some(hex(rgb))
}

/// A CSS length in pixels (96 per inch): `54pt`, `72px`, `1.5in`, `2cm`, `20mm`, `1em` (as 16px), a bare number as px.
pub fn length_px(v: &str) -> Option<f64> {
    let v = v.trim().to_ascii_lowercase();
    let v = v.trim_end_matches("!important").trim();
    let split = v.find(|c: char| !(c.is_ascii_digit() || c == '.' || c == '-' || c == '+')).unwrap_or(v.len());
    let n: f64 = v[..split].parse().ok()?;
    let px = match v[split..].trim() {
        "" | "px" => n,
        "pt" => n * 4.0 / 3.0,
        "in" => n * 96.0,
        "cm" => n * 96.0 / 2.54,
        "mm" => n * 96.0 / 25.4,
        "pc" => n * 16.0,
        "em" | "rem" => n * 16.0,
        _ => return None,
    };
    px.is_finite().then_some(px)
}

/// A CSS font size in points (`11.0pt`, `14px`, `small`).
pub fn font_pt(v: &str) -> Option<f64> {
    let l = v.trim().to_ascii_lowercase();
    let named = match l.as_str() {
        "xx-small" => Some(7.0),
        "x-small" => Some(7.5),
        "small" => Some(10.0),
        "medium" => Some(12.0),
        "large" => Some(13.5),
        "x-large" => Some(18.0),
        "xx-large" => Some(24.0),
        _ => None,
    };
    named.or_else(|| length_px(&l).map(|px| px * 0.75)).filter(|p| *p > 0.0 && *p < 500.0)
}

/// Excel's built-in number formats by number, as a Chinese (zh-CN) Excel shows the ones that depend on the locale.
pub fn builtin_numfmt(id: u16) -> Option<&'static str> {
    Some(match id {
        0 => "General",
        1 => "0",
        2 => "0.00",
        3 => "#,##0",
        4 => "#,##0.00",
        5 => "\"¥\"#,##0;\"¥\"\\-#,##0",
        6 => "\"¥\"#,##0;[Red]\"¥\"\\-#,##0",
        7 => "\"¥\"#,##0.00;\"¥\"\\-#,##0.00",
        8 => "\"¥\"#,##0.00;[Red]\"¥\"\\-#,##0.00",
        9 => "0%",
        10 => "0.00%",
        11 => "0.00E+00",
        12 => "# ?/?",
        13 => "# ??/??",
        14 => "yyyy/m/d",
        15 => "d-mmm-yy",
        16 => "d-mmm",
        17 => "mmm-yy",
        18 => "h:mm AM/PM",
        19 => "h:mm:ss AM/PM",
        20 => "h:mm",
        21 => "h:mm:ss",
        22 => "yyyy/m/d h:mm",
        27 | 36 | 50 | 57 => "yyyy\"年\"m\"月\"",
        28 | 29 | 54 | 56 | 58 => "m\"月\"d\"日\"",
        30 => "m-d-yy",
        31 | 52 | 53 => "yyyy\"年\"m\"月\"d\"日\"",
        32 => "h\"时\"mm\"分\"",
        33 => "h\"时\"mm\"分\"ss\"秒\"",
        34 => "上午/下午h\"时\"mm\"分\"",
        35 | 55 => "上午/下午h\"时\"mm\"分\"ss\"秒\"",
        37 => "#,##0 ;(#,##0)",
        38 => "#,##0 ;[Red](#,##0)",
        39 => "#,##0.00;(#,##0.00)",
        40 => "#,##0.00;[Red](#,##0.00)",
        41 => "_ * #,##0_ ;_ * \\-#,##0_ ;_ * \"-\"_ ;_ @_ ",
        42 => "_ \"¥\"* #,##0_ ;_ \"¥\"* \\-#,##0_ ;_ \"¥\"* \"-\"_ ;_ @_ ",
        43 => "_ * #,##0.00_ ;_ * \\-#,##0.00_ ;_ * \"-\"??_ ;_ @_ ",
        44 => "_ \"¥\"* #,##0.00_ ;_ \"¥\"* \\-#,##0.00_ ;_ \"¥\"* \"-\"??_ ;_ @_ ",
        45 => "mm:ss",
        46 => "[h]:mm:ss",
        47 => "mm:ss.0",
        48 => "##0.0E+0",
        49 => "@",
        _ => return None,
    })
}

/// Excel's named number formats (Excel 2003 XML's ss:Format, Excel web pages' mso-number-format) as format codes; any
/// other text is a format code already.
pub fn named_numfmt(name: &str) -> String {
    match name {
        "General" | "General Number" => "General",
        "General Date" => "yyyy/m/d h:mm",
        "Long Date" => "yyyy\"年\"m\"月\"d\"日\"",
        "Medium Date" => "d-mmm-yy",
        "Short Date" => "yyyy/m/d",
        "Long Time" => "h:mm:ss",
        "Medium Time" => "h:mm AM/PM",
        "Short Time" => "h:mm",
        "Currency" => "\"¥\"#,##0.00;\"¥\"\\-#,##0.00",
        "Euro Currency" => "[$€-2] #,##0.00",
        "Fixed" => "0.00",
        "Standard" => "#,##0.00",
        "Percent" => "0.00%",
        "Scientific" => "0.00E+00",
        "Yes/No" => "\"Yes\";\"Yes\";\"No\"",
        "True/False" => "\"True\";\"True\";\"False\"",
        "On/Off" => "\"On\";\"On\";\"Off\"",
        other => return other.to_string(),
    }
    .to_string()
}

/// The page's old one-word format for a number in this format: '%', 'date', ',' or ''.
pub fn fmt_of(code: &str) -> &'static str {
    let mut plain = String::new();
    let mut quoted = false;
    let mut chars = code.chars();
    while let Some(c) = chars.next() {
        match c {
            '"' => quoted = !quoted,
            '\\' => {
                chars.next();
            }
            '[' if !quoted => {
                // [Red], [$-804], [h]: elapsed hours are a time
                let inner: String = chars.by_ref().take_while(|c| *c != ']').collect();
                let l = inner.to_ascii_lowercase();
                if matches!(l.as_str(), "h" | "hh" | "m" | "mm" | "s" | "ss") {
                    plain.push('h');
                }
            }
            _ if !quoted => plain.push(c.to_ascii_lowercase()),
            _ => {}
        }
    }
    let plain = plain.split(';').next().unwrap_or("").to_string();
    if plain == "general" || plain.is_empty() || plain == "@" {
        return "";
    }
    if plain.contains('%') {
        return "%";
    }
    if plain.contains(['y', 'd', 'h', 's']) || (plain.contains('m') && !plain.contains('e')) || plain.contains("上午")
    {
        return "date";
    }
    if plain.contains(",") {
        return ",";
    }
    ""
}

/// `a: b; c: "d;e"` as (property, value) pairs, properties in lower case.
pub fn css_decls(text: &str) -> Vec<(String, String)> {
    let mut out = Vec::new();
    let mut cur = String::new();
    let mut quote: Option<char> = None;
    let mut escaped = false;
    let push = |cur: &mut String, out: &mut Vec<(String, String)>| {
        if let Some((p, v)) = cur.split_once(':') {
            let p = p.trim().to_ascii_lowercase();
            if !p.is_empty() {
                out.push((p, v.trim().to_string()));
            }
        }
        cur.clear();
    };
    for c in text.chars() {
        if escaped {
            cur.push(c);
            escaped = false;
            continue;
        }
        match (c, quote) {
            ('\\', _) => {
                cur.push(c);
                escaped = true;
            }
            ('"' | '\'', None) => {
                quote = Some(c);
                cur.push(c);
            }
            (q, Some(open)) if q == open => {
                quote = None;
                cur.push(c);
            }
            (';', None) => push(&mut cur, &mut out),
            _ => cur.push(c),
        }
    }
    push(&mut cur, &mut out);
    out
}

/// A CSS string value without its quotes and escapes (`"\#\,\#\#0\.00"` is `#,##0.00`; `\5E74` is 年).
pub fn css_unescape(v: &str) -> String {
    let v = v.trim();
    let v = if v.len() >= 2 && (v.starts_with('"') && v.ends_with('"') || v.starts_with('\'') && v.ends_with('\'')) {
        &v[1..v.len() - 1]
    } else {
        v
    };
    let mut out = String::new();
    let chars: Vec<char> = v.chars().collect();
    let mut i = 0;
    while i < chars.len() {
        let c = chars[i];
        if c == '\\' && i + 1 < chars.len() {
            let mut j = i + 1;
            let mut hexes = String::new();
            while j < chars.len() && hexes.len() < 6 && chars[j].is_ascii_hexdigit() {
                hexes.push(chars[j]);
                j += 1;
            }
            // a hex escape is at least four digits in Excel's pages; shorter runs are escaped letters (\d, \0)
            if hexes.len() >= 4 {
                if let Some(ch) = u32::from_str_radix(&hexes, 16).ok().and_then(char::from_u32) {
                    out.push(ch);
                }
                if j < chars.len() && chars[j] == ' ' {
                    j += 1;
                }
                i = j;
                continue;
            }
            out.push(chars[i + 1]);
            i += 2;
            continue;
        }
        out.push(c);
        i += 1;
    }
    out
}

/// A CSS border shorthand (`.5pt solid windowtext`, `1px dashed #ccc`, `none`) as an edge; `Some(None)` for none.
pub fn css_border(v: &str) -> Option<Option<Edge>> {
    let l = v.trim().to_ascii_lowercase();
    if l.is_empty() {
        return None;
    }
    if l == "none" || l.starts_with("none ") || l == "0" || l == "hidden" {
        return Some(None);
    }
    let mut width = 1.0f64;
    let mut kind = String::new();
    let mut color = None;
    for word in split_css_words(v) {
        let w = word.to_ascii_lowercase();
        match w.as_str() {
            "solid" | "dashed" | "dotted" | "double" | "groove" | "ridge" | "inset" | "outset" | "hairline" => {
                kind = w.clone()
            }
            "none" | "hidden" => return Some(None),
            "thin" => width = 1.0,
            "medium" => width = 2.0,
            "thick" => width = 3.0,
            _ => {
                if let Some(px) = length_px(&w) {
                    width = px;
                } else if let Some(c) = css_color(&word) {
                    color = Some(c);
                }
            }
        }
    }
    if kind.is_empty() {
        kind = "solid".into();
    }
    let style = match kind.as_str() {
        "dashed" => {
            if width >= 2.0 {
                "mediumDashed"
            } else {
                "dashed"
            }
        }
        "dotted" => "dotted",
        "double" => "double",
        "hairline" => "hair",
        _ if width >= 2.5 => "thick",
        _ if width >= 1.5 => "medium",
        _ if width < 0.6 && width > 0.0 => "thin",
        _ => "thin",
    };
    if width <= 0.0 {
        return Some(None);
    }
    Some(Some(Edge { style: style.into(), color }))
}

/// Words of a CSS value, keeping `rgb( … )` together.
fn split_css_words(v: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut cur = String::new();
    let mut depth = 0;
    for c in v.chars() {
        match c {
            '(' => {
                depth += 1;
                cur.push(c);
            }
            ')' => {
                depth -= 1;
                cur.push(c);
            }
            ' ' | '\t' | '\n' | '\r' if depth == 0 => {
                if !cur.is_empty() {
                    out.push(std::mem::take(&mut cur));
                }
            }
            _ => cur.push(c),
        }
    }
    if !cur.is_empty() {
        out.push(cur);
    }
    out
}

/// One CSS declaration applied to a style. Returns false for a property styles don't hold.
pub fn apply_css(s: &mut Style, prop: &str, value: &str) -> bool {
    let v = value.trim().trim_end_matches("!important").trim();
    let lower = v.to_ascii_lowercase();
    match prop {
        "font-weight" => {
            s.b = Some(lower == "bold" || lower == "bolder" || lower.parse::<u32>().is_ok_and(|w| w >= 600))
        }
        "font-style" => s.i = Some(lower == "italic" || lower == "oblique"),
        "font-size" => {
            if let Some(p) = font_pt(&lower) {
                s.sz = Some(p);
            }
        }
        "font-family" => {
            let first = v.split(',').next().unwrap_or("").trim().trim_matches(|c| c == '"' || c == '\'').trim();
            let first = css_unescape(first);
            if !first.is_empty() && !matches!(first.as_str(), "serif" | "sans-serif" | "monospace" | "inherit") {
                s.font = Some(first);
            }
        }
        "font" => {
            // a shorthand: weight, style and size words, the family at the end
            for w in split_css_words(v) {
                let l = w.to_ascii_lowercase();
                if l == "bold" || l == "700" {
                    s.b = Some(true);
                } else if l == "italic" {
                    s.i = Some(true);
                } else if let Some(p) = font_pt(l.split('/').next().unwrap_or("")) {
                    if l.chars().next().is_some_and(|c| c.is_ascii_digit()) {
                        s.sz = Some(p);
                    }
                }
            }
        }
        "color" => {
            if let Some(c) = css_color(v) {
                s.color = Some(c);
            }
        }
        "background" | "background-color" | "mso-pattern" => {
            if lower == "none" || lower == "transparent" {
                if prop != "mso-pattern" {
                    s.fill = Some(None);
                }
            } else if prop == "mso-pattern" {
                // "auto none" says no pattern; a pattern with a colour paints that colour over the background
                if !lower.contains("none") && !lower.starts_with("auto") {
                    if let Some(c) = split_css_words(v).first().and_then(|w| css_color(w)) {
                        s.fill = Some(Some(c));
                    }
                }
            } else if let Some(c) = split_css_words(v).iter().find_map(|w| css_color(w)) {
                s.fill = Some(Some(c));
            }
        }
        "text-decoration" | "text-decoration-line" | "text-underline-style" => {
            if lower.contains("line-through") {
                s.s = Some(true);
            }
            if lower.contains("double") {
                s.u = Some("double".into());
            } else if lower.contains("underline") || lower == "single" {
                s.u = Some("single".into());
            } else if lower == "none" {
                s.u = Some(String::new());
                s.s = Some(false);
            }
        }
        "text-underline" => {
            s.u = Some(if lower.contains("double") { "double".into() } else { "single".into() });
        }
        "text-align" => {
            s.h = Some(
                match lower.as_str() {
                    "left" | "start" => "left",
                    "center" | "middle" => "center",
                    "right" | "end" => "right",
                    "justify" => "justify",
                    "fill" => "fill",
                    "centeracross" | "center-across" => "centerContinuous",
                    "distributed" => "distributed",
                    _ => "general",
                }
                .into(),
            )
        }
        "vertical-align" => {
            s.v = Some(
                match lower.as_str() {
                    "top" | "text-top" => "top",
                    "middle" | "center" => "center",
                    "bottom" | "text-bottom" | "baseline" => "bottom",
                    "justify" => "justify",
                    _ => return true,
                }
                .into(),
            )
        }
        "white-space" => s.wrap = Some(lower == "normal" || lower == "pre-wrap" || lower == "pre-line"),
        "mso-text-wrap" => s.wrap = Some(lower != "none" && lower != "false"),
        "padding-left" | "mso-char-indent-count" => {
            if prop == "mso-char-indent-count" {
                if let Ok(n) = lower.parse::<f64>() {
                    s.indent = Some(n.max(0.0) as u32);
                }
            }
        }
        "mso-rotate" => {
            if lower == "-90" {
                s.rot = Some(180);
            } else if let Ok(n) = lower.parse::<i32>() {
                s.rot = Some(if n < 0 { 90 - n } else { n });
            }
        }
        "layout-flow" if lower.contains("vertical") => s.rot = Some(255),
        "mso-number-format" => {
            let code = named_numfmt(&css_unescape(v));
            s.num_fmt = Some(code);
        }
        "border" => {
            if let Some(e) = css_border(v) {
                for k in 0..4 {
                    s.border[k] = Some(e.clone());
                }
            }
        }
        "border-top" | "border-bottom" | "border-left" | "border-right" => {
            if let Some(e) = css_border(v) {
                let k = match prop {
                    "border-top" => TOP,
                    "border-bottom" => BOTTOM,
                    "border-left" => LEFT,
                    _ => RIGHT,
                };
                s.border[k] = Some(e);
            }
        }
        _ => return false,
    }
    true
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn colours_and_lengths() {
        assert_eq!(css_color("#ABC").as_deref(), Some("#aabbcc"));
        assert_eq!(css_color("rgb(255, 0, 16)").as_deref(), Some("#ff0010"));
        assert_eq!(css_color("windowtext").as_deref(), Some("#000000"));
        assert_eq!(css_color("auto"), None);
        assert_eq!(length_px("54pt"), Some(72.0));
        assert_eq!(font_pt("16px"), Some(12.0));
        assert_eq!(css_unescape("\"\\#\\,\\#\\#0\\.00_ \""), "#,##0.00_ ");
        assert_eq!(css_unescape("\"yyyy\\5E74m\\6708\""), "yyyy年m月");
    }

    #[test]
    fn formats_and_borders() {
        assert_eq!(fmt_of("0.00%"), "%");
        assert_eq!(fmt_of("yyyy/m/d"), "date");
        assert_eq!(fmt_of("[h]:mm:ss"), "date");
        assert_eq!(fmt_of("#,##0.00"), ",");
        assert_eq!(fmt_of("\"day\" 0"), "");
        assert_eq!(fmt_of("0.00E+00"), "");
        let e = css_border(".5pt solid windowtext").unwrap().unwrap();
        assert_eq!((e.style.as_str(), e.color.as_deref()), ("thin", Some("#000000")));
        assert_eq!(css_border("2.0pt double red").unwrap().unwrap().style, "double");
        assert_eq!(css_border("none"), Some(None));
    }

    #[test]
    fn styles_are_kept_once() {
        let mut st = Styles::new(&Style { font: Some("宋体".into()), sz: Some(12.0), ..Default::default() });
        let normal = Style { font: Some("宋体".into()), sz: Some(12.0), ..Default::default() };
        assert_eq!(st.id(&normal), 0);
        let bold = Style { b: Some(true), ..normal.clone() };
        assert_eq!(st.id(&bold), 1);
        assert_eq!(st.id(&bold.clone()), 1);
        assert_eq!(st.into_value()[1], json!({ "font": { "name": "宋体", "sz": 12.0, "b": true } }));
    }
}
