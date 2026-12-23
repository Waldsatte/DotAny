//! Tables in web pages: what Excel saves as a "Web Page" and what countless systems export under an `.xls` name. Each
//! `<table>` is a sheet (Excel's multi-sheet web page is a frameset whose sheets are pages in a folder beside it, read
//! through `beside`). Read into the page's cells and layers:
//! - values: Excel's `x:num`, `x:str`, `x:bool`, `x:err` and `x:fmla` (its formulas, already in A1); in pages not made by
//!   Excel, numbers, percentages and dates are recognised in the text as Excel recognises them when it opens one;
//! - styles: `<style>` rules (tag, class, `tag.class`, Excel's `mso-style-parent`), linked style sheets, inline styles and
//!   the old attributes (`bgcolor`, `align`, `valign`, `<b>`, `<font>`), resolved per cell, `mso-number-format` included;
//! - merges from `colspan` and `rowspan`, column widths from `<col>`, row heights, hidden rows and columns, links,
//!   Excel's comments, pictures, and the panes, gridlines and print settings in Excel's `x:WorksheetOptions`.

use crate::layers::{Sheet, key, note, number, unique_names};
use crate::markup::{Node, Tag, Tok, decode_doc, tokenize, tree};
use crate::style::{PALETTE, Style, Styles, apply_css, css_color, css_decls, length_px};
use serde_json::{Value, json};
use std::collections::{HashMap, HashSet};

/// Whether these bytes are a web page holding a table (or Excel's frameset of sheets).
pub fn looks(bytes: &[u8]) -> bool {
    let head = decode_doc(&bytes[..bytes.len().min(65536)]);
    let head = head.trim_start_matches('\u{feff}').trim_start();
    if !head.starts_with('<') {
        return false;
    }
    let l = head.to_ascii_lowercase();
    l.contains("<table") || l.contains("<frameset") || (l.contains("<html") && l.contains("office:excel"))
}

/// A page's style rules: `tag`, `.class`, `tag.class` (the last part of a selector; Excel writes only these).
#[derive(Default)]
struct Css {
    rules: Vec<(Option<String>, Option<String>, Vec<(String, String)>)>,
}

impl Css {
    fn add(&mut self, text: &str) {
        let mut t = String::with_capacity(text.len());
        // comments go: /* … */, and the <!-- --> pages wrap their rules in
        let mut rest = text;
        while let Some(at) = rest.find("/*") {
            t.push_str(&rest[..at]);
            rest = rest[at + 2..].find("*/").map(|e| &rest[at + 2 + e + 2..]).unwrap_or("");
        }
        t.push_str(rest);
        let t = t.replace("<!--", " ").replace("-->", " ");
        let b = t.as_bytes();
        let mut i = 0;
        while i < b.len() {
            let Some(open) = t[i..].find('{').map(|o| i + o) else { break };
            let selector = t[i..open].trim().to_string();
            let mut depth = 0;
            let mut j = open;
            while j < b.len() {
                match b[j] {
                    b'{' => depth += 1,
                    b'}' => {
                        depth -= 1;
                        if depth == 0 {
                            break;
                        }
                    }
                    _ => {}
                }
                j += 1;
            }
            let body = &t[open + 1..j.min(b.len())];
            i = j + 1;
            if selector.starts_with('@') {
                continue;
            }
            let decls = css_decls(body);
            for sel in selector.split(',') {
                let Some(last) = sel.split_whitespace().last() else { continue };
                let last = last.split(':').next().unwrap_or(last);
                if last.contains('#') || last.contains('[') {
                    continue;
                }
                let (tag, class) = match last.split_once('.') {
                    Some((t, c)) => (t, Some(c.to_ascii_lowercase())),
                    None => (last, None),
                };
                let tag = (!tag.is_empty() && tag != "*").then(|| tag.to_ascii_lowercase());
                if tag.is_none() && class.is_none() && last != "*" {
                    continue;
                }
                self.rules.push((tag, class, decls.clone()));
            }
        }
    }

    fn class_rule(&self, class: &str, depth: u32, out: &mut Vec<(String, String)>) {
        for (t, c, d) in &self.rules {
            if t.is_none() && c.as_deref() == Some(class) {
                self.expand(d, depth + 1, out);
            }
        }
    }

    /// Declarations with Excel's `mso-style-parent:style0` first taking its parent's.
    fn expand(&self, decls: &[(String, String)], depth: u32, out: &mut Vec<(String, String)>) {
        if depth < 4 {
            for (p, v) in decls {
                if p == "mso-style-parent" {
                    self.class_rule(&v.trim().to_ascii_lowercase(), depth, out);
                }
            }
        }
        out.extend(decls.iter().filter(|(p, _)| p != "mso-style-parent").cloned());
    }

    /// Every declaration that applies to an element, least specific first.
    fn decls(&self, tag: &str, classes: &[String], inline: Option<&str>) -> Vec<(String, String)> {
        let mut out = Vec::new();
        for (t, c, d) in &self.rules {
            if c.is_none() && t.as_deref().is_none_or(|t| t == tag) {
                self.expand(d, 0, &mut out);
            }
        }
        for class in classes {
            for (t, c, d) in &self.rules {
                if c.as_deref() == Some(class.as_str()) && t.as_deref().is_none_or(|t| t == tag) {
                    self.expand(d, 0, &mut out);
                }
            }
        }
        if let Some(s) = inline {
            self.expand(&css_decls(s), 0, &mut out);
        }
        out
    }
}

fn classes_of(t: &Tag) -> Vec<String> {
    t.attr("class").map(|c| c.split_whitespace().map(str::to_ascii_lowercase).collect()).unwrap_or_default()
}

fn last<'a>(d: &'a [(String, String)], prop: &str) -> Option<&'a str> {
    d.iter().rev().find(|(p, _)| p == prop).map(|(_, v)| v.as_str())
}

/// Font, colour, alignment and wrapping: what a cell takes from its row and table.
fn inheritable(s: &Style) -> Style {
    Style {
        font: s.font.clone(),
        sz: s.sz,
        b: s.b,
        i: s.i,
        u: s.u.clone(),
        s: s.s,
        color: s.color.clone(),
        h: s.h.clone(),
        wrap: s.wrap,
        ..Default::default()
    }
}

/// What every run of a cell's text shares (bold all through, one colour…).
fn common(a: &Style, b: &Style) -> Style {
    macro_rules! same {
        ($($f:ident),*) => { Style { $( $f: if a.$f == b.$f { a.$f.clone() } else { None }, )* ..Default::default() } };
    }
    same!(font, sz, b, i, u, s, color)
}

struct Cell {
    r: u32,
    c: u32,
    rows: u32,
    cols: u32,
    merge: bool,
    tag: Tag,
    style: Style,
    text: String,
    runs: Option<Style>,
    inline: Vec<(String, Style)>,
    link: Option<Value>,
    pre: bool,
    /// inside a table within this cell: its text is that table's
    nested: u32,
    /// inside Excel's comment marker ([1]), which isn't the cell's text
    anchor: u32,
    /// where a picture in the cell starts, from the cell's corner (px)
    offset: (f64, f64),
}

struct Table {
    sheet: Sheet,
    at: usize,
    taken: HashSet<(u32, u32)>,
    row: Option<u32>,
    next_row: u32,
    col: u32,
    col_at: u32,
    inherit: Style,
    row_inherit: Style,
    row_fill: Option<String>,
    cell: Option<Cell>,
    caption: Option<String>,
    /// Excel's `[if supportMisalignedColumns]` row: column widths for older readers, not cells
    shadow: bool,
}

/// Excel's own XML in a page: the workbook's sheets, names, and each sheet's options.
fn excel_xml(toks: &[Tok]) -> Option<Node> {
    for t in toks {
        if let Tok::Comment(c) = t {
            if c.trim_start().starts_with("[if gte mso") && c.contains("<xml") {
                return Some(tree(c));
            }
        }
    }
    None
}

/// A path beside a page, from its `href` (relative to that page's own folder).
fn join(folder: &str, href: &str) -> Option<String> {
    let href = href.split(['#', '?']).next().unwrap_or("").replace('\\', "/");
    if href.is_empty() || href.contains("://") || href.starts_with('/') || href.contains(':') {
        return None;
    }
    let mut parts: Vec<&str> = folder.split('/').filter(|p| !p.is_empty()).collect();
    for p in href.split('/') {
        match p {
            "" | "." => {}
            ".." => {
                parts.pop()?;
            }
            p => parts.push(p),
        }
    }
    Some(parts.join("/"))
}

fn folder_of(path: &str) -> String {
    path.rsplit_once('/').map(|(f, _)| f.to_string()).unwrap_or_default()
}

/// Reads files beside the page: a path relative to the page's folder, `/`-separated; None where there is none.
pub type Beside<'a> = &'a dyn Fn(&str) -> Option<Vec<u8>>;

fn percent_decode(s: &str) -> String {
    let b = s.as_bytes();
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        if b[i] == b'%' && i + 2 < b.len() {
            if let Ok(v) = u8::from_str_radix(&s[i + 1..i + 3], 16) {
                out.push(v);
                i += 3;
                continue;
            }
        }
        out.push(b[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

fn picture(src: &str, folder: &str, beside: Beside) -> Option<String> {
    if src.starts_with("data:image/") {
        return Some(src.to_string());
    }
    let path = join(folder, &percent_decode(src))?;
    let bytes = beside(&path)?;
    let mime = if bytes.starts_with(&[0x89, b'P', b'N', b'G']) {
        "image/png"
    } else if bytes.starts_with(&[0xFF, 0xD8]) {
        "image/jpeg"
    } else if bytes.starts_with(b"GIF8") {
        "image/gif"
    } else if bytes.starts_with(b"BM") {
        "image/bmp"
    } else {
        return None;
    };
    Some(format!("data:{mime};base64,{}", crate::base64::encode(&bytes)))
}

/// A number, percentage or date as Excel recognises one typed into a cell: the value and the format it shows in.
pub(crate) fn recognise(text: &str) -> Option<(f64, Option<String>)> {
    let t = text.trim();
    if t.is_empty() || t.chars().count() > 24 {
        return None;
    }
    // a date: 2023-01-05, 2023/1/5, with a time or not
    if t.len() >= 8 && t.as_bytes()[..4].iter().all(u8::is_ascii_digit) && matches!(t.as_bytes()[4], b'-' | b'/' | b'.')
    {
        let sep = t.as_bytes()[4] as char;
        let (date, time) = t.split_once(' ').unwrap_or((t, ""));
        let p: Vec<&str> = date.split(sep).collect();
        if p.len() == 3 && p.iter().all(|x| !x.is_empty() && x.len() <= 4 && x.bytes().all(|b| b.is_ascii_digit())) {
            let iso = format!("{}-{:0>2}-{:0>2}", p[0], p[1], p[2]);
            let tm = time.trim();
            let ok_time =
                tm.is_empty() || tm.split(':').all(|x| !x.is_empty() && x.bytes().all(|b| b.is_ascii_digit()));
            if ok_time {
                let iso = if tm.is_empty() { iso } else { format!("{iso}T{tm}") };
                let n = crate::legacy::iso_serial(&iso)?;
                let day = if sep == '-' { "yyyy-mm-dd" } else { "yyyy/m/d" };
                let code = match tm.matches(':').count() {
                    0 => day.to_string(),
                    1 => format!("{day} h:mm"),
                    _ => format!("{day} h:mm:ss"),
                };
                return Some((n, Some(code)));
            }
        }
        return None;
    }
    let (t, pct) = match t.strip_suffix('%') {
        Some(x) => (x.trim(), true),
        None => (t, false),
    };
    let (t, neg_paren) = match t.strip_prefix('(').and_then(|x| x.strip_suffix(')')) {
        Some(x) => (x, true),
        None => (t, false),
    };
    let (sign, t) = match t.strip_prefix('-') {
        Some(x) => (-1.0, x),
        None => (1.0, t.strip_prefix('+').unwrap_or(t)),
    };
    let mut cur = None;
    let mut t = t;
    for sym in ["¥", "￥", "$", "€", "£"] {
        if let Some(x) = t.strip_prefix(sym) {
            cur = Some(sym);
            t = x.trim_start();
        }
    }
    if t.is_empty() || !t.as_bytes()[0].is_ascii_digit() && t.as_bytes()[0] != b'.' {
        return None;
    }
    let (int, frac) = t.split_once('.').unwrap_or((t, ""));
    if !frac.bytes().all(|b| b.is_ascii_digit()) {
        // scientific notation only as plain digits: 1.5E+3
        let n: f64 = t.parse().ok().filter(|_| !pct && cur.is_none() && t.contains(['e', 'E']))?;
        return Some((sign * n, None));
    }
    let grouped = int.contains(',');
    if grouped {
        let g: Vec<&str> = int.split(',').collect();
        if g[0].is_empty() || g[0].len() > 3 || g[1..].iter().any(|x| x.len() != 3) {
            return None;
        }
    }
    let digits: String = int.chars().filter(|c| *c != ',').collect();
    if !digits.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    // a code: 007, 0123; an identity or account number longer than a number can be exactly
    if (digits.len() > 1 && digits.starts_with('0')) || digits.len() + frac.len() > 15 {
        return None;
    }
    let mut n: f64 = format!("{digits}.{}", if frac.is_empty() { "0" } else { frac }).parse().ok()?;
    n *= sign * if neg_paren { -1.0 } else { 1.0 };
    let decimals = if frac.is_empty() { String::new() } else { format!(".{}", "0".repeat(frac.len())) };
    if pct {
        return Some((n / 100.0, Some(format!("0{decimals}%"))));
    }
    let code = match (cur, grouped) {
        (Some(c), _) => Some(format!("\"{c}\"#,##0{decimals}")),
        (None, true) => Some(format!("#,##0{decimals}")),
        _ => None,
    };
    Some((n, code))
}

/// One page (a whole web page, or one sheet of Excel's multi-sheet page): its tables as sheets, with Excel's XML.
struct Page {
    sheets: Vec<(usize, Sheet)>,
    xml: Option<Node>,
    title: Option<String>,
}

fn read_page(text: &str, folder: &str, beside: Beside, styles: &mut Styles, set_base: bool) -> Page {
    let toks = tokenize(text, true);
    let xml = excel_xml(&toks);
    let excel = text.contains("urn:schemas-microsoft-com:office:excel") || text.contains("mso-");
    let mut css = Css::default();
    let mut title = None;
    for (i, t) in toks.iter().enumerate() {
        if let Tok::Open(tag) = t {
            if tag.is("style") {
                if let Some(Tok::Text(body)) = toks.get(i + 1) {
                    css.add(body);
                }
            } else if tag.is("link") && tag.attr("rel").is_some_and(|r| r.eq_ignore_ascii_case("stylesheet")) {
                if let Some(bytes) =
                    tag.attr("href").and_then(|h| join(folder, &percent_decode(h))).and_then(|p| beside(&p))
                {
                    css.add(&decode_doc(&bytes));
                }
            } else if tag.is("title") {
                if let Some(Tok::Text(t)) = toks.get(i + 1) {
                    title = Some(t.trim().to_string()).filter(|t| !t.is_empty());
                }
            }
        }
    }
    // the page's plain cell, which index 0 stands for
    let mut base = Style::default();
    for (p, v) in css.decls("td", &[], None) {
        apply_css(&mut base, &p, &v);
    }
    if set_base {
        *styles = Styles::new(&base);
    }

    let mut done: Vec<(usize, Sheet)> = Vec::new();
    let mut stack: Vec<Table> = Vec::new();
    let mut shadow = false;
    // Excel's comments: anchor number -> cell; then the comment's own text
    let mut anchors: HashMap<String, (usize, u32, u32)> = HashMap::new();
    let mut comment: Option<(String, u32, String)> = None;
    let mut found: Vec<(String, String)> = Vec::new();

    let open_table = |stack: &mut Vec<Table>, at: usize, inherit: Style| {
        stack.push(Table {
            sheet: Sheet::new(""),
            at,
            taken: HashSet::new(),
            row: None,
            next_row: 0,
            col: 0,
            col_at: 0,
            inherit,
            row_inherit: Style::default(),
            row_fill: None,
            cell: None,
            caption: None,
            shadow: false,
        })
    };

    for (i, t) in toks.iter().enumerate() {
        // Excel's comment text, outside the tables
        if let Some((id, depth, buf)) = comment.as_mut() {
            match t {
                Tok::Open(tag) if tag.is("div") => *depth += 1,
                Tok::Close(n) if n.eq_ignore_ascii_case("div") => {
                    *depth -= 1;
                    if *depth == 0 {
                        found.push((id.clone(), std::mem::take(buf)));
                        comment = None;
                    }
                }
                Tok::Open(tag) if tag.is("br") => buf.push('\n'),
                Tok::Text(x) => buf.push_str(x),
                _ => {}
            }
            continue;
        }
        match t {
            Tok::Comment(c) => {
                let c = c.trim();
                if c.starts_with("[if supportMisalignedColumns") {
                    shadow = true;
                } else if c.starts_with("[endif") {
                    shadow = false;
                }
            }
            Tok::Open(tag) => {
                let name = tag.name.to_ascii_lowercase();
                let name = name.rsplit(':').next().unwrap_or(&name).to_string();
                if name == "div" && tag.attr("class").is_some_and(|c| c.eq_ignore_ascii_case("msocomtxt")) {
                    if let Some(id) = tag.attr("id").and_then(|i| i.strip_prefix("_com_")) {
                        comment = Some((id.to_string(), 1, String::new()));
                        continue;
                    }
                }
                // a cell's text inside a table within it belongs to that table
                if let Some(top) = stack.last_mut() {
                    if let Some(cell) = top.cell.as_mut() {
                        if cell.nested > 0 && name != "table" {
                            continue;
                        }
                    }
                }
                match name.as_str() {
                    "table" => {
                        let decls = css.decls("table", &classes_of(tag), tag.attr("style"));
                        let mut inherit = Style::default();
                        for (p, v) in &decls {
                            apply_css(&mut inherit, p, v);
                        }
                        let mut inherit = inheritable(&inherit);
                        if let Some(top) = stack.last_mut() {
                            if let Some(cell) = top.cell.as_mut() {
                                cell.nested += 1;
                                let mut s = top.inherit.clone();
                                s.merge(&inheritable(&cell.style));
                                s.merge(&inherit);
                                inherit = s;
                            }
                        }
                        open_table(&mut stack, i, inherit);
                    }
                    "caption" => {
                        if let Some(top) = stack.last_mut() {
                            top.caption = Some(String::new());
                        }
                    }
                    "col" | "colgroup" => {
                        let Some(top) = stack.last_mut() else { continue };
                        let span =
                            tag.attr("span").and_then(|s| s.trim().parse::<u32>().ok()).unwrap_or(1).clamp(1, 1000);
                        let d = css.decls(&name, &classes_of(tag), tag.attr("style"));
                        let w = tag.attr("width").and_then(length_px).or_else(|| last(&d, "width").and_then(length_px));
                        let hidden = last(&d, "display").is_some_and(|v| v.trim() == "none");
                        // a colgroup holding cols gets its widths from them
                        if name == "colgroup" && w.is_none() && !tag.empty {
                            continue;
                        }
                        for k in top.col_at..top.col_at + span {
                            if let Some(w) = w {
                                top.sheet.widths.insert(k, w);
                            }
                            if hidden {
                                top.sheet.col_hidden.insert(k);
                            }
                        }
                        top.col_at += span;
                    }
                    "tr" => {
                        if stack.is_empty() {
                            open_table(&mut stack, i, Style::default());
                        }
                        let top = stack.last_mut().unwrap();
                        top.finish_cell(styles, &base, excel);
                        top.end_row();
                        top.shadow = shadow;
                        if shadow {
                            top.col = 0;
                            continue;
                        }
                        let r = top.next_row;
                        top.row = Some(r);
                        top.col = 0;
                        let d = css.decls("tr", &classes_of(tag), tag.attr("style"));
                        let mut s = Style::default();
                        for (p, v) in &d {
                            apply_css(&mut s, p, v);
                        }
                        if let Some(c) = tag.attr("bgcolor").and_then(css_color) {
                            s.fill = Some(Some(c));
                        }
                        if let Some(a) = tag.attr("align") {
                            apply_css(&mut s, "text-align", a);
                        }
                        top.row_fill = s.fill.clone().flatten();
                        let mut inh = top.inherit.clone();
                        inh.merge(&inheritable(&s));
                        top.row_inherit = inh;
                        if let Some(h) =
                            tag.attr("height").and_then(length_px).or_else(|| last(&d, "height").and_then(length_px))
                        {
                            top.sheet.row_h.insert(r, h);
                        }
                        if last(&d, "display").is_some_and(|v| v.trim() == "none") {
                            top.sheet.row_hidden.insert(r);
                        }
                        if let Some(n) = last(&d, "mso-outline-level").and_then(|v| v.trim().parse::<u8>().ok()) {
                            top.sheet.row_level.insert(r, n.min(7));
                        }
                    }
                    "td" | "th" => {
                        if stack.is_empty() {
                            open_table(&mut stack, i, Style::default());
                        }
                        let top = stack.last_mut().unwrap();
                        top.finish_cell(styles, &base, excel);
                        if top.shadow {
                            // widths only, for columns nothing else gave one
                            let d = css.decls(&name, &classes_of(tag), tag.attr("style"));
                            let w =
                                tag.attr("width").and_then(length_px).or_else(|| last(&d, "width").and_then(length_px));
                            if let Some(w) = w {
                                top.sheet.widths.entry(top.col).or_insert(w);
                            }
                            top.col += 1;
                            continue;
                        }
                        if top.row.is_none() {
                            let r = top.next_row;
                            top.row = Some(r);
                            top.col = 0;
                            top.row_inherit = top.inherit.clone();
                        }
                        let r = top.row.unwrap();
                        while top.taken.contains(&(r, top.col)) {
                            top.col += 1;
                        }
                        let d = css.decls(&name, &classes_of(tag), tag.attr("style"));
                        let mut s = top.row_inherit.clone();
                        if name == "th" {
                            s.b = Some(true);
                            s.h = Some("center".into());
                        }
                        if let Some(c) = tag.attr("bgcolor").and_then(css_color) {
                            s.fill = Some(Some(c));
                        } else if let Some(f) = &top.row_fill {
                            s.fill = Some(Some(f.clone()));
                        }
                        if let Some(a) = tag.attr("align") {
                            apply_css(&mut s, "text-align", a);
                        }
                        if let Some(a) = tag.attr("valign") {
                            apply_css(&mut s, "vertical-align", a);
                        }
                        if tag.attr("nowrap").is_some() {
                            s.wrap = Some(false);
                        }
                        let mut cell_s = Style::default();
                        for (p, v) in &d {
                            apply_css(&mut cell_s, p, v);
                        }
                        s.merge(&cell_s);
                        let cols =
                            tag.attr("colspan").and_then(|v| v.trim().parse::<u32>().ok()).unwrap_or(1).clamp(1, 1000);
                        let rows =
                            tag.attr("rowspan").and_then(|v| v.trim().parse::<u32>().ok()).unwrap_or(1).clamp(1, 65535);
                        let ignore = last(&d, "mso-ignore").unwrap_or("");
                        let merge = !(ignore.contains("colspan") || ignore.contains("rowspan"));
                        if cols == 1 {
                            let w =
                                tag.attr("width").and_then(length_px).or_else(|| last(&d, "width").and_then(length_px));
                            if let Some(w) = w.filter(|w| *w > 0.0 && !w.is_nan()) {
                                top.sheet.widths.entry(top.col).or_insert(w);
                            }
                        }
                        let pre = last(&d, "white-space").is_some_and(|v| v.trim().starts_with("pre"));
                        top.cell = Some(Cell {
                            r,
                            c: top.col,
                            rows,
                            cols,
                            merge,
                            tag: tag.clone(),
                            style: s,
                            text: String::new(),
                            runs: None,
                            inline: Vec::new(),
                            link: None,
                            pre,
                            nested: 0,
                            anchor: 0,
                            offset: (0.0, 0.0),
                        });
                    }
                    _ => {
                        let Some(top) = stack.last_mut() else { continue };
                        let Some(cell) = top.cell.as_mut() else { continue };
                        match name.as_str() {
                            "br" => {
                                cell.text.push('\n');
                                cell.style.wrap = Some(true);
                            }
                            "p" | "div" | "li" | "tr" => {
                                if !cell.text.is_empty() && !cell.text.ends_with('\n') {
                                    cell.text.push('\n');
                                }
                            }
                            "a" => {
                                if let Some(h) = tag.attr("href").map(str::trim).filter(|h| !h.is_empty()) {
                                    if !h.to_ascii_lowercase().starts_with("javascript:") {
                                        let mut l = match h.strip_prefix('#') {
                                            Some(loc) => json!({ "loc": percent_decode(loc) }),
                                            None => json!({ "url": h }),
                                        };
                                        if let Some(tip) = tag.attr("title") {
                                            l["tip"] = json!(tip);
                                        }
                                        cell.link = Some(l);
                                    }
                                }
                            }
                            "img" => {
                                if let Some(src) = tag.attr("src").and_then(|s| picture(s, folder, beside)) {
                                    let w = tag.attr("width").and_then(length_px).unwrap_or(0.0);
                                    let h = tag.attr("height").and_then(length_px).unwrap_or(0.0);
                                    // Excel places a picture by its span's margins from the cell it starts in
                                    let (dx, dy) = cell.offset;
                                    let (r, c) = (cell.r, cell.c);
                                    let id = top.sheet.objs.len() + 1;
                                    let mut o = json!({ "id": id, "kind": "pic", "from": { "r": r, "c": c, "dx": dx, "dy": dy },
                                        "w": w, "h": h, "src": src });
                                    if let Some(alt) = tag.attr("alt").filter(|a| !a.is_empty()) {
                                        o["text"] = json!(alt);
                                    }
                                    top.sheet.objs.push(o);
                                }
                            }
                            "span" if tag.attr("class").is_some_and(|c| c.eq_ignore_ascii_case("msocomanchor")) => {
                                cell.anchor += 1;
                                if let Some(id) = tag.attr("id").and_then(|i| i.strip_prefix("_anchor_")) {
                                    anchors.insert(id.to_string(), (top.at, cell.r, cell.c));
                                }
                                cell.inline.push((name.clone(), Style::default()));
                            }
                            "b" | "strong" | "i" | "em" | "u" | "s" | "strike" | "del" | "ins" | "font" | "span"
                            | "sup" | "sub" | "small" | "big" | "code" | "tt" => {
                                if tag.empty {
                                    continue;
                                }
                                let mut s = Style::default();
                                match name.as_str() {
                                    "b" | "strong" => s.b = Some(true),
                                    "i" | "em" => s.i = Some(true),
                                    "u" | "ins" => s.u = Some("single".into()),
                                    "s" | "strike" | "del" => s.s = Some(true),
                                    "font" => {
                                        if let Some(c) = tag.attr("color").and_then(css_color) {
                                            s.color = Some(c);
                                        }
                                        if let Some(f) = tag.attr("face") {
                                            apply_css(&mut s, "font-family", f);
                                        }
                                        if let Some(n) = tag.attr("size").and_then(|n| n.trim().parse::<i32>().ok()) {
                                            s.sz = Some(
                                                [7.5, 10.0, 12.0, 13.5, 18.0, 24.0, 36.0][(n.clamp(1, 7) - 1) as usize],
                                            );
                                        }
                                    }
                                    _ => {}
                                }
                                let d = css.decls(&name, &classes_of(tag), tag.attr("style"));
                                for (p, v) in &d {
                                    apply_css(&mut s, p, v);
                                }
                                if last(&d, "position").is_some_and(|p| p.trim() == "absolute") {
                                    let px = |k: &str| last(&d, k).and_then(length_px).unwrap_or(0.0).max(0.0);
                                    cell.offset = (px("margin-left"), px("margin-top"));
                                }
                                cell.inline.push((name.clone(), s));
                            }
                            _ => {}
                        }
                    }
                }
            }
            Tok::Close(n) => {
                let name = n.to_ascii_lowercase();
                let name = name.rsplit(':').next().unwrap_or(&name).to_string();
                match name.as_str() {
                    "table" => {
                        let Some(mut top) = stack.pop() else { continue };
                        top.finish_cell(styles, &base, excel);
                        if let Some(c) = top.caption.take().map(|c| c.trim().to_string()).filter(|c| !c.is_empty()) {
                            top.sheet.name = c;
                        }
                        done.push((top.at, top.sheet));
                        if let Some(outer) = stack.last_mut() {
                            if let Some(cell) = outer.cell.as_mut() {
                                cell.nested = cell.nested.saturating_sub(1);
                            }
                        }
                    }
                    "caption" => {}
                    "tr" => {
                        if let Some(top) = stack.last_mut() {
                            if top.cell.as_ref().is_some_and(|c| c.nested > 0) {
                                continue;
                            }
                            top.finish_cell(styles, &base, excel);
                            top.end_row();
                        }
                    }
                    "td" | "th" => {
                        if let Some(top) = stack.last_mut() {
                            if top.cell.as_ref().is_some_and(|c| c.nested > 0) {
                                continue;
                            }
                            top.finish_cell(styles, &base, excel);
                        }
                    }
                    _ => {
                        let Some(top) = stack.last_mut() else { continue };
                        let Some(cell) = top.cell.as_mut() else { continue };
                        if cell.nested > 0 {
                            continue;
                        }
                        if matches!(name.as_str(), "p" | "div" | "li")
                            && !cell.text.ends_with('\n')
                            && !cell.text.is_empty()
                        {
                            cell.text.push('\n');
                        }
                        if let Some(at) = cell.inline.iter().rposition(|(n, _)| *n == name) {
                            cell.inline.truncate(at);
                            if name == "span" && cell.anchor > 0 && !cell.inline.iter().any(|(n, _)| n == "span") {
                                cell.anchor = 0;
                            }
                        }
                    }
                }
            }
            Tok::Text(x) => {
                let Some(top) = stack.last_mut() else { continue };
                if let Some(cap) = top.caption.as_mut().filter(|_| top.row.is_none() && top.cell.is_none()) {
                    cap.push_str(x);
                    continue;
                }
                let Some(cell) = top.cell.as_mut() else { continue };
                if cell.nested > 0 || cell.anchor > 0 {
                    continue;
                }
                let piece: String = if cell.pre {
                    x.clone()
                } else {
                    let mut out = String::with_capacity(x.len());
                    let mut space = false;
                    for ch in x.chars() {
                        if matches!(ch, ' ' | '\t' | '\n' | '\r' | '\x0c') {
                            if !space {
                                out.push(' ');
                            }
                            space = true;
                        } else {
                            out.push(ch);
                            space = false;
                        }
                    }
                    if out.starts_with(' ') && (cell.text.is_empty() || cell.text.ends_with([' ', '\n'])) {
                        out.remove(0);
                    }
                    out
                };
                if piece.trim().is_empty() {
                    cell.text.push_str(&piece);
                    continue;
                }
                let mut run = Style::default();
                for (_, s) in &cell.inline {
                    run.merge(s);
                }
                cell.runs = Some(match cell.runs.take() {
                    None => run,
                    Some(prev) => common(&prev, &run),
                });
                cell.text.push_str(&piece);
            }
        }
    }
    while let Some(mut top) = stack.pop() {
        top.finish_cell(styles, &base, excel);
        done.push((top.at, top.sheet));
    }
    // comments: the text Excel keeps after the tables, at the cell its anchor is in
    if !found.is_empty() {
        for (id, text) in found {
            let Some((at, r, c)) = anchors.get(&id) else { continue };
            let text = text.replace('\u{a0}', " ");
            let text = text.trim();
            let (who, body) = match text.split_once(':') {
                Some((w, b)) if w.chars().count() <= 40 && !w.contains('\n') => {
                    (w.trim().to_string(), b.trim().to_string())
                }
                _ => (String::new(), text.to_string()),
            };
            if let Some((_, sheet)) = done.iter_mut().find(|(a, _)| a == at) {
                sheet.notes.insert(key(*r, *c), note(&who, &body));
            }
        }
    }
    done.sort_by_key(|(at, _)| *at);
    Page { sheets: done, xml, title }
}

impl Table {
    fn end_row(&mut self) {
        if let Some(r) = self.row.take() {
            self.next_row = r + 1;
        }
    }

    fn finish_cell(&mut self, styles: &mut Styles, base: &Style, excel: bool) {
        let Some(cell) = self.cell.take() else { return };
        let (r, c) = (cell.r, cell.c);
        for rr in r..r.saturating_add(cell.rows) {
            for cc in c..c.saturating_add(cell.cols) {
                if rr != r || cc != c {
                    self.taken.insert((rr, cc));
                }
            }
        }
        self.col = c + cell.cols;
        if cell.merge && (cell.rows > 1 || cell.cols > 1) {
            self.sheet.merges.push((r, c, r + cell.rows - 1, c + cell.cols - 1));
        }
        // the text: spaces around line breaks and at the ends go, a no-break space is a space
        let text: String =
            cell.text.split('\n').map(|l| l.trim_matches(' ').replace('\u{a0}', " ")).collect::<Vec<_>>().join("\n");
        let text = text.trim_matches(|c: char| c == '\n' || c == ' ').to_string();
        let mut style = base.clone();
        style.merge(&cell.style);
        if let Some(runs) = &cell.runs {
            style.merge(runs);
        }
        if text.contains('\n') {
            style.wrap = Some(true);
        }
        let t = &cell.tag;
        let code = style.num_fmt.clone();
        let as_text = code.as_deref() == Some("@");
        let mut value = if let Some(v) = t.attr_full("x:num").filter(|_| !as_text) {
            let n = if v.trim().is_empty() { recognise(&text).map(|(n, _)| n) } else { v.trim().parse::<f64>().ok() };
            match n {
                Some(n) => number(n, code.as_deref()),
                None => json!(text),
            }
        } else if let Some(v) = t.attr_full("x:bool") {
            let v = if v.is_empty() { text.as_str() } else { v };
            json!(if v.eq_ignore_ascii_case("true") || v == "1" { "TRUE" } else { "FALSE" })
        } else if let Some(v) = t.attr_full("x:err") {
            json!(if v.is_empty() { text.as_str() } else { v })
        } else if let Some(v) = t.attr_full("x:str") {
            json!(if v.is_empty() { text.as_str() } else { v })
        } else if !excel && !as_text {
            match recognise(&text) {
                Some((n, fmt)) => {
                    if style.num_fmt.is_none() {
                        style.num_fmt = fmt.clone();
                    }
                    number(n, style.num_fmt.as_deref())
                }
                None => json!(text),
            }
        } else {
            json!(text)
        };
        if let Some(f) = t.attr_full("x:fmla").map(str::trim).filter(|f| f.starts_with('=')) {
            let fmt = value.get("fmt").cloned().unwrap_or(json!(""));
            value = json!({ "f": f, "c": value, "fmt": fmt });
        }
        if value.as_str() != Some("") {
            self.sheet.put(r, c, value);
        }
        let id = styles.id(&style);
        if id != 0 {
            for rr in r..r.saturating_add(cell.rows).min(r + 2000) {
                for cc in c..c.saturating_add(cell.cols).min(c + 200) {
                    self.sheet.style(rr, cc, id);
                }
            }
        }
        if let Some(l) = cell.link {
            self.sheet.links.insert(key(r, c), l);
        }
    }
}

/// Print_Titles' rows from Excel's name formula (`=Sheet1!$1:$2`).
fn title_rows(f: &str) -> Option<Value> {
    let f = f.trim_start_matches('=');
    let part = f.split(',').find(|p| !p.contains(|c: char| c.is_ascii_alphabetic() && c != '$') || p.contains('!'))?;
    let part = part.rsplit('!').next()?;
    let (a, b) = part.split_once(':')?;
    let n = |x: &str| x.trim_start_matches('$').parse::<u32>().ok();
    Some(json!([n(a)? - 1, n(b)? - 1]))
}

/// The workbook in a web page: `{ sheets, names, styles }`. `stem` names a sheet nothing else names.
pub fn workbook(bytes: &[u8], stem: &str, beside: Beside) -> Result<Value, String> {
    let text = decode_doc(bytes);
    let mut styles = Styles::new(&Style::default());
    let main = read_page(&text, "", beside, &mut styles, true);
    let worksheets: Vec<Node> = main
        .xml
        .as_ref()
        .map(|x| {
            let mut all = Vec::new();
            x.find_all("excelworksheet", &mut all);
            all.into_iter().cloned().collect()
        })
        .unwrap_or_default();
    let mut sheets: Vec<Sheet> = Vec::new();
    // Excel's multi-sheet page: each sheet is a page of its own in the folder beside it
    let sources: Vec<(String, String, Option<Node>)> = worksheets
        .iter()
        .filter_map(|w| {
            let href = w.kid("worksheetsource").and_then(|s| s.attr("href"))?.to_string();
            Some((w.kid_text("name").unwrap_or_default(), href, w.kid("worksheetoptions").cloned()))
        })
        .collect();
    if !sources.is_empty() {
        let mut first = true;
        for (name, href, opts) in sources {
            let Some(path) = join("", &percent_decode(&href)) else { continue };
            let Some(bytes) = beside(&path) else { continue };
            let page =
                read_page(&decode_doc(&bytes), &folder_of(&path), beside, &mut styles, first && main.sheets.is_empty());
            first = false;
            let mut sheet = page.sheets.into_iter().map(|(_, s)| s).find(|s| !s.is_blank()).unwrap_or_default();
            sheet.name = name;
            let own = page.xml.as_ref().and_then(|x| x.find("worksheetoptions").cloned()).or(opts);
            if let Some(o) = own {
                crate::xml2003::worksheet_options(&o, &mut sheet, &PALETTE);
            }
            sheets.push(sheet);
        }
        if sheets.is_empty() {
            return Err("the sheets beside this page are not there".into());
        }
    } else {
        let mut found: Vec<Sheet> = main.sheets.into_iter().map(|(_, s)| s).filter(|s| !s.is_blank()).collect();
        if found.is_empty() {
            return Err("no table".into());
        }
        // Excel's own page: its sheet's name and options are in its XML
        if found.len() == 1 {
            let s = &mut found[0];
            if let Some(w) = worksheets.first() {
                if let Some(n) = w.kid_text("name").filter(|n| !n.is_empty()) {
                    s.name = n;
                }
                if let Some(o) = w.kid("worksheetoptions") {
                    crate::xml2003::worksheet_options(o, s, &PALETTE);
                }
            } else if let Some(o) = main.xml.as_ref().and_then(|x| x.find("worksheetoptions")) {
                crate::xml2003::worksheet_options(o, s, &PALETTE);
            }
            if s.name.is_empty() {
                s.name = main.title.clone().filter(|t| t.chars().count() <= 31).unwrap_or_else(|| stem.to_string());
            }
        } else {
            for (k, s) in found.iter_mut().enumerate() {
                if s.name.is_empty() {
                    s.name = format!("{stem} {}", k + 1);
                }
            }
        }
        sheets = found;
    }
    unique_names(&mut sheets);
    // Excel's names: workbook names in A1, and each sheet's Print_Titles
    let mut names = Vec::new();
    if let Some(x) = &main.xml {
        let mut list = Vec::new();
        x.find_all("excelname", &mut list);
        for n in list {
            let (Some(name), Some(f)) = (n.kid_text("name"), n.kid_text("formula")) else { continue };
            if name == "Print_Titles" {
                let idx = n.kid_text("sheetindex").and_then(|i| i.parse::<usize>().ok()).unwrap_or(1);
                if let (Some(s), Some(rows)) = (sheets.get_mut(idx.saturating_sub(1)), title_rows(&f)) {
                    let at = s.more.entry("print").or_insert_with(|| json!({}));
                    at["titleRows"] = rows;
                }
                continue;
            }
            if name.starts_with('_') || name.starts_with("Print_") || n.kid("sheetindex").is_some() {
                continue;
            }
            let f = f.trim_start_matches('=');
            if f.contains('!') {
                names.push(json!([name, f]));
            }
        }
    }
    // pictures end where their size takes them
    for s in sheets.iter_mut() {
        let ends: Vec<Value> = s
            .objs
            .iter()
            .map(|o| {
                let g = |k: &str| o["from"][k].as_f64().unwrap_or(0.0);
                s.end_of(
                    g("r") as u32,
                    g("c") as u32,
                    g("dx"),
                    g("dy"),
                    o["w"].as_f64().unwrap_or(0.0),
                    o["h"].as_f64().unwrap_or(0.0),
                )
            })
            .collect();
        for (o, to) in s.objs.iter_mut().zip(ends) {
            o["to"] = to;
        }
    }
    Ok(json!({
        "sheets": sheets.iter().map(Sheet::to_value).collect::<Vec<_>>(),
        "names": names,
        "styles": styles.into_value(),
    }))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn none(_: &str) -> Option<Vec<u8>> {
        None
    }

    const EXCEL: &str = r##"<html xmlns:v="urn:schemas-microsoft-com:vml"
xmlns:o="urn:schemas-microsoft-com:office:office"
xmlns:x="urn:schemas-microsoft-com:office:excel"
xmlns="http://www.w3.org/TR/REC-html40">
<head>
<meta http-equiv=Content-Type content="text/html; charset=utf-8">
<style>
<!--table
	{mso-displayed-decimal-separator:"\.";}
.style0
	{mso-number-format:General;
	text-align:general;
	vertical-align:middle;
	color:windowtext;
	font-size:11.0pt;
	font-family:宋体;}
td
	{mso-style-parent:style0;
	padding-top:1px;}
.xl65
	{mso-style-parent:style0;
	font-weight:700;
	text-align:center;
	background:#FFFF00;
	mso-pattern:black none;
	border-bottom:1.0pt solid #FF0000;}
.xl66
	{mso-style-parent:style0;
	mso-number-format:"0\.00%";}
.xl67
	{mso-style-parent:style0;
	mso-number-format:"yyyy\/m\/d";}
.xl68
	{mso-style-parent:style0;
	mso-number-format:"\@";}
-->
</style>
<!--[if gte mso 9]><xml>
 <x:ExcelWorkbook>
  <x:ExcelWorksheets>
   <x:ExcelWorksheet>
    <x:Name>销售</x:Name>
    <x:WorksheetOptions>
     <x:FreezePanes/><x:FrozenNoSplit/><x:SplitHorizontal>1</x:SplitHorizontal>
     <x:DoNotDisplayGridlines/>
    </x:WorksheetOptions>
   </x:ExcelWorksheet>
  </x:ExcelWorksheets>
 </x:ExcelWorkbook>
 <x:ExcelName><x:Name>Print_Titles</x:Name><x:SheetIndex>1</x:SheetIndex><x:Formula>=销售!$1:$1</x:Formula></x:ExcelName>
</xml><![endif]-->
</head>
<body>
<table border=0 cellpadding=0 cellspacing=0 width=216 style='border-collapse:collapse;table-layout:fixed;width:162pt'>
 <col width=96 style='width:72pt'>
 <col width=72 span=2 style='width:54pt'>
 <col width=72 style='display:none;width:54pt'>
 <tr height=24 style='height:18.0pt'>
  <td colspan=2 height=24 class=xl65 width=168 style='height:18.0pt;width:126pt'>标题<span
  class=msocomanchor id="_anchor_1" onmouseover="msoCommentShow('_com_1','_anchor_1')"
  onmouseout="msoCommentHide('_com_1')" language=JavaScript><a class=msocomanchor
  id="_anchorlink_1" name="_msoanchor_1" href="#_msocom_1">[1]</a></span></td>
  <td colspan=2 style='mso-ignore:colspan'>溢出的文字</td>
 </tr>
 <tr height=19 style='height:14.25pt'>
  <td height=19 align=right x:num>1,234</td>
  <td class=xl66 align=right x:num="0.255">25.50%</td>
  <td class=xl67 align=right x:num="44931">2023/1/5</td>
  <td class=xl68>007</td>
 </tr>
 <tr height=19 style='height:14.25pt;display:none'>
  <td x:num="10" x:fmla="=A2*2">20</td>
  <td x:str="长 文本"><a href="https://example.com/a" target="_parent">链接</a></td>
  <td x:bool="TRUE">TRUE</td>
  <td rowspan=2 x:err="#N/A">#N/A</td>
 </tr>
 <![if supportMisalignedColumns]>
 <tr height=0 style='display:none'>
  <td width=96 style='width:72pt'></td>
  <td width=72 style='width:54pt'></td>
 </tr>
 <![endif]>
</table>
<div style='mso-element:comment-list'><![if !supportAnnotations]>
<hr class=msocomhide align=left size=1 width="33%">
<![endif]>
<div style='mso-element:comment'><![if !supportAnnotations]>
<div id="_com_1" class=msocomtxt language=JavaScript><![if !supportAnnotations]><a
name="_msocom_1"></a><![endif]><font face="宋体" size=1 color="#000000"><b>王五:</b><br>请核对</font></div>
<![if !supportAnnotations]></div><![endif]></div>
</body>
</html>"##;

    #[test]
    fn excel_web_page() {
        assert!(looks(EXCEL.as_bytes()));
        let m = workbook(EXCEL.as_bytes(), "book", &none).unwrap();
        assert_eq!(m["sheets"].as_array().unwrap().len(), 1);
        let s = &m["sheets"][0];
        assert_eq!(s["name"], "销售");
        let rows = &s["rows"];
        assert_eq!(rows[0][0], "标题");
        assert_eq!(rows[0][2], "溢出的文字");
        assert_eq!(rows[1][0], json!({ "n": 1234.0 }));
        assert_eq!(rows[1][1], json!({ "n": 0.255, "fmt": "%" }));
        assert_eq!(rows[1][2], json!({ "n": 44931.0, "fmt": "date" }));
        assert_eq!(rows[1][3], "007");
        assert_eq!(rows[2][0], json!({ "f": "=A2*2", "c": { "n": 10.0 }, "fmt": "" }));
        assert_eq!(rows[2][1], "长 文本");
        assert_eq!(rows[2][2], "TRUE");
        assert_eq!(rows[2][3], "#N/A");
        assert_eq!(rows.as_array().unwrap().len(), 3, "the shadow row for older readers is no row");
        assert_eq!(s["merges"], json!([{ "r": 0, "c": 0, "r2": 0, "c2": 1 }, { "r": 2, "c": 3, "r2": 3, "c2": 3 }]));
        assert_eq!(s["widths"], json!({ "0": 96.0, "1": 72.0, "2": 72.0, "3": 72.0 }));
        assert_eq!(s["colHidden"], json!([3]));
        assert_eq!(s["rowHidden"], json!([2]));
        assert_eq!(s["rowH"]["0"], 24.0);
        assert_eq!(s["freeze"], json!({ "r": 1, "c": 0 }));
        assert_eq!(s["grid"], false);
        assert_eq!(s["print"]["titleRows"], json!([0, 0]));
        assert_eq!(s["links"]["2,1"]["url"], "https://example.com/a");
        assert_eq!(s["notes"]["0,0"], json!({ "who": "王五", "time": "", "text": "请核对", "replies": [] }));
        let styles = &m["styles"];
        assert_eq!(styles[0], json!({ "font": { "name": "宋体", "sz": 11.0, "color": "#000000" }, "v": "center" }));
        let head = &styles[s["sty"][0][0].as_u64().unwrap() as usize];
        assert_eq!(head["font"]["b"], true);
        assert_eq!(head["fill"], "#ffff00");
        assert_eq!(head["h"], "center");
        assert_eq!(head["border"]["b"], json!({ "style": "thin", "color": "#ff0000" }));
        assert_eq!(s["sty"][0][1], s["sty"][0][0], "a merged cell's whole area has its style");
        assert_eq!(styles[s["sty"][1][1].as_u64().unwrap() as usize]["numFmt"], "0.00%");
        assert_eq!(styles[s["sty"][1][3].as_u64().unwrap() as usize]["numFmt"], "@");
    }

    #[test]
    fn plain_web_tables() {
        let page = "<!DOCTYPE html><html><head><meta charset=\"utf-8\"><title>报表</title>
<style>th { background-color: #eee } .neg { color: red }</style></head><body>
<table><caption>第一季度</caption>
<thead><tr><th>编号</th><th>金额</th><th>比例</th><th>日期</th></tr></thead>
<tbody>
<tr><td>007</td><td>1,234.50</td><td>12.5%</td><td>2023-01-05</td></tr>
<tr><td bgcolor=\"#ccffcc\"><b>合计</b></td><td class=\"neg\">-3</td><td>  a   b  </td><td>¥8</td></tr>
<tr><td>110101199001011234</td><td colspan=\"2\">跨两列</td></tr>
</tbody></table>
<table><tr><td>
  <table><tr><td>内层</td></tr></table>
</td><td>外层</td></tr></table>
</body></html>";
        let m = workbook(page.as_bytes(), "导出", &none).unwrap();
        let sheets = m["sheets"].as_array().unwrap();
        assert_eq!(sheets.len(), 3);
        let s = &sheets[0];
        assert_eq!(s["name"], "第一季度");
        let rows = &s["rows"];
        assert_eq!(rows[0][0], "编号");
        assert_eq!(rows[1][0], "007");
        assert_eq!(rows[1][1], json!({ "n": 1234.5, "fmt": "," }));
        assert_eq!(rows[1][2], json!({ "n": 0.125, "fmt": "%" }));
        assert_eq!(rows[1][3], json!({ "n": 44931.0, "fmt": "date" }));
        assert_eq!(rows[2][0], "合计");
        assert_eq!(rows[2][1], json!({ "n": -3.0 }));
        assert_eq!(rows[2][2], "a b");
        assert_eq!(rows[2][3]["n"], 8.0);
        assert_eq!(rows[3][0], "110101199001011234", "an identity number stays text");
        let styles = &m["styles"];
        let th = &styles[s["sty"][0][0].as_u64().unwrap() as usize];
        assert_eq!(
            (th["font"]["b"].as_bool(), th["fill"].as_str(), th["h"].as_str()),
            (Some(true), Some("#eeeeee"), Some("center"))
        );
        let total = &styles[s["sty"][2][0].as_u64().unwrap() as usize];
        assert_eq!((total["font"]["b"].as_bool(), total["fill"].as_str()), (Some(true), Some("#ccffcc")));
        assert_eq!(styles[s["sty"][2][1].as_u64().unwrap() as usize]["font"]["color"], "#ff0000");
        assert_eq!(styles[s["sty"][1][1].as_u64().unwrap() as usize]["numFmt"], "#,##0.00");
        // the outer layout table and the one inside it are each a sheet, in the order they start
        assert_eq!(sheets[1]["rows"][0][1], "外层");
        assert_eq!(sheets[1]["rows"][0][0], Value::Null);
        assert_eq!(sheets[2]["rows"][0][0], "内层");
        assert_eq!(sheets[1]["name"], "导出 2");
    }

    #[test]
    fn excel_frameset_reads_the_sheets_beside_it() {
        let main = r#"<html xmlns:x="urn:schemas-microsoft-com:office:excel"><head>
<link id="shLink" href="Book1.files/sheet001.htm">
<!--[if gte mso 9]><xml><x:ExcelWorkbook><x:ExcelWorksheets>
<x:ExcelWorksheet><x:Name>一月</x:Name><x:WorksheetSource HRef="Book1.files/sheet001.htm"/></x:ExcelWorksheet>
<x:ExcelWorksheet><x:Name>二月</x:Name><x:WorksheetSource HRef="Book1.files/sheet002.htm"/></x:ExcelWorksheet>
</x:ExcelWorksheets></x:ExcelWorkbook></xml><![endif]--></head>
<frameset rows="*,39" border=0><frame src="Book1.files/sheet001.htm" name="frSheet"></frameset></html>"#;
        let files = |p: &str| -> Option<Vec<u8>> {
            match p {
                "Book1.files/stylesheet.css" => Some(b".xl70 {font-style:italic;}".to_vec()),
                "Book1.files/sheet001.htm" => Some(
                    "<html><head><link rel=Stylesheet href=stylesheet.css><!--[if gte mso 9]><xml><x:WorksheetOptions><x:TabColorIndex>10</x:TabColorIndex></x:WorksheetOptions></xml><![endif]--></head><body><table><tr><td class=xl70 x:num>1</td></tr></table></body></html>"
                        .as_bytes()
                        .to_vec(),
                ),
                "Book1.files/sheet002.htm" => {
                    Some(b"<html xmlns:x=\"urn:schemas-microsoft-com:office:excel\"><table><tr><td>b</td></tr></table></html>".to_vec())
                }
                _ => None,
            }
        };
        let m = workbook(main.as_bytes(), "Book1", &files).unwrap();
        let names: Vec<&str> = m["sheets"].as_array().unwrap().iter().map(|s| s["name"].as_str().unwrap()).collect();
        assert_eq!(names, ["一月", "二月"]);
        assert_eq!(m["sheets"][0]["rows"][0][0], json!({ "n": 1.0 }));
        assert_eq!(m["sheets"][0]["tab"], "#ff0000");
        let id = m["sheets"][0]["sty"][0][0].as_u64().unwrap() as usize;
        assert_eq!(m["styles"][id]["font"]["i"], true);
        assert!(workbook(main.as_bytes(), "Book1", &none).is_err(), "without the folder there is nothing to show");
    }

    #[test]
    fn numbers_as_excel_recognises_them() {
        assert_eq!(recognise("42"), Some((42.0, None)));
        assert_eq!(recognise("-1,000"), Some((-1000.0, Some("#,##0".into()))));
        assert_eq!(recognise("(5)"), Some((-5.0, None)));
        assert_eq!(recognise("$3.50"), Some((3.5, Some("\"$\"#,##0.00".into()))));
        assert_eq!(recognise("0.5"), Some((0.5, None)));
        assert_eq!(recognise("2023/1/5 8:30"), Some((44931.0 + 8.5 / 24.0, Some("yyyy/m/d h:mm".into()))));
        for text in ["007", "1,23", "12abc", "1.2.3", "2023-13-45", "", "abc"] {
            assert_eq!(recognise(text), None, "{text}");
        }
    }
}
