//! Writing: unedited blocks as their original bytes, edited ones anew, with every property the toolbar doesn't know about
//! carried along and put in the place the file format requires.

use super::comments::{CommentIn, Mark};
use super::xml::{self, El, Node, escape_attr, escape_text};
use super::{
    BODY_FONT_DRAWN, Block, Cell, Docx, Font, ListRef, Merge, Para, Rev, Row, Run, Stored, Styles, WML, package,
};
use std::collections::{BTreeMap, HashMap, HashSet};
use std::path::Path;

const PPR_ORDER: [&str; 36] = [
    "pStyle",
    "keepNext",
    "keepLines",
    "pageBreakBefore",
    "framePr",
    "widowControl",
    "numPr",
    "suppressLineNumbers",
    "pBdr",
    "shd",
    "tabs",
    "suppressAutoHyphens",
    "kinsoku",
    "wordWrap",
    "overflowPunct",
    "topLinePunct",
    "autoSpaceDE",
    "autoSpaceDN",
    "bidi",
    "adjustRightInd",
    "snapToGrid",
    "spacing",
    "ind",
    "contextualSpacing",
    "mirrorIndents",
    "suppressOverlap",
    "jc",
    "textDirection",
    "textAlignment",
    "textboxTightWrap",
    "outlineLvl",
    "divId",
    "cnfStyle",
    "rPr",
    "sectPr",
    "pPrChange",
];
const RPR_ORDER: [&str; 39] = [
    "rStyle",
    "rFonts",
    "b",
    "bCs",
    "i",
    "iCs",
    "caps",
    "smallCaps",
    "strike",
    "dstrike",
    "outline",
    "shadow",
    "emboss",
    "imprint",
    "noProof",
    "snapToGrid",
    "vanish",
    "webHidden",
    "color",
    "spacing",
    "w",
    "kern",
    "position",
    "sz",
    "szCs",
    "highlight",
    "u",
    "effect",
    "bdr",
    "shd",
    "fitText",
    "vertAlign",
    "rtl",
    "cs",
    "em",
    "lang",
    "eastAsianLayout",
    "specVanish",
    "oMath",
];

/// Children of a property list, as (local name, raw bytes).
fn children_of(raw: &str) -> Vec<(String, String)> {
    if raw.is_empty() {
        return Vec::new();
    }
    let wrapped = format!("<x>{raw}</x>");
    let Some(root) = xml::parse(&wrapped) else { return vec![("?".into(), raw.to_string())] };
    root.els()
        .map(|e| (e.name.rsplit(':').next().unwrap_or(&e.name).to_string(), e.raw(&wrapped).to_string()))
        .collect()
}

/// In the order the format requires; things we don't recognize stay after what they followed.
fn ordered(order: &[&str], mut items: Vec<(String, String)>) -> String {
    let rank = |name: &str| order.iter().position(|o| *o == name);
    let mut last = 0usize;
    let mut keyed: Vec<(usize, String)> = Vec::with_capacity(items.len());
    for (name, raw) in items.drain(..) {
        if let Some(r) = rank(&name) {
            last = r;
        }
        keyed.push((rank(&name).unwrap_or(last), raw));
    }
    keyed.sort_by_key(|k| k.0);
    keyed.into_iter().map(|k| k.1).collect()
}

pub struct Context<'a> {
    pub extras: &'a [String],
    pub styles: &'a Styles,
    /// New list keys to the numbers given to them.
    pub new_lists: &'a HashMap<u32, u32>,
    /// The links' tags as the file has them, with where each goes and whether its words had the link style
    /// (`Docx::links`).
    pub links: &'a [(String, String, bool)],
    /// A new link's address to the relationship it goes through.
    pub link_rels: &'a HashMap<String, String>,
    pub notes: &'a super::notes::Notes,
    pub note_looks: &'a super::notes::Looks,
    /// The simple fields as the file has them (`Docx::fields`).
    pub fields: &'a [String],
    /// The id the next new tracked change takes.
    pub next_rev: &'a std::cell::Cell<u64>,
}

/// A tracked change's opening tag. One with no id yet, or whose id this paragraph has already written, takes a new one:
/// Word expects each change's id once.
fn rev_open(rev: &Rev, used: &mut HashSet<String>, ctx: &Context) -> String {
    let id = match &rev.id {
        Some(id) if used.insert(id.clone()) => id.clone(),
        _ => {
            let n = ctx.next_rev.get();
            ctx.next_rev.set(n + 1);
            used.insert(n.to_string());
            n.to_string()
        }
    };
    let tag = if rev.kind == "del" { "w:del" } else { "w:ins" };
    let mut out = format!(
        "<{tag} w:id=\"{}\" w:author=\"{}\"",
        escape_attr(&id),
        escape_attr(rev.author.as_deref().unwrap_or(""))
    );
    if let Some(date) = &rev.date {
        out.push_str(&format!(" w:date=\"{}\"", escape_attr(date)));
    }
    out.push('>');
    out
}

fn rev_close(rev: &Rev) -> &'static str {
    if rev.kind == "del" { "</w:del>" } else { "</w:ins>" }
}

const HYPERLINK_REL: &str = "http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink";
const R_NS: &str = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";

/// A link as the file has it, while it still goes where it went: its tag and whether its words had the link style.
fn kept<'a>(link: &super::Link, links: &'a [(String, String, bool)]) -> Option<(&'a str, bool)> {
    let (tag, href, styled) = links.get(link.tag?)?;
    (*href == link.href).then_some((tag.as_str(), *styled))
}

/// The tag a link starts with: as the file had it, or a new one to a bookmark or through a relationship.
fn link_tag(link: &super::Link, ctx: &Context) -> String {
    if let Some((tag, _)) = kept(link, ctx.links) {
        return tag.to_string();
    }
    match link.href.strip_prefix('#') {
        Some(name) => format!("<w:hyperlink w:anchor=\"{}\" w:history=\"1\">", escape_attr(name)),
        None => {
            let rel = ctx.link_rels.get(&link.href).map(String::as_str).unwrap_or_default();
            format!("<w:hyperlink xmlns:r=\"{R_NS}\" r:id=\"{}\" w:history=\"1\">", escape_attr(rel))
        }
    }
}

fn style_id(styles: &Styles, name: &str) -> String {
    let level: u32 = name[1..].parse().unwrap_or(1);
    styles.id_of.get(&level).cloned().unwrap_or_else(|| format!("Heading{level}"))
}

fn para_props(para: &Para, ctx: &Context) -> String {
    let mut items = children_of(&para.ppr);
    let gone = |items: &mut Vec<(String, String)>, name: &str| items.retain(|(n, _)| n != name);
    if let Some(style) = &para.style {
        gone(&mut items, "pStyle");
        items.push(("pStyle".into(), format!("<w:pStyle w:val=\"{}\"/>", escape_attr(&style_id(ctx.styles, style)))));
    }
    if let Some(list) = &para.list {
        let num = list.num.or_else(|| list.new.and_then(|k| ctx.new_lists.get(&k).copied()));
        if let Some(num) = num {
            gone(&mut items, "numPr");
            items.push((
                "numPr".into(),
                format!("<w:numPr><w:ilvl w:val=\"{}\"/><w:numId w:val=\"{num}\"/></w:numPr>", list.level),
            ));
        }
    }
    if let Some(line) = para.line {
        // before and after stay as they were
        let rest = items
            .iter()
            .find(|(n, _)| n == "spacing")
            .map(|(_, raw)| {
                raw.trim_start_matches("<w:spacing").trim_end_matches('>').trim_end_matches('/').to_string()
            })
            .unwrap_or_default();
        gone(&mut items, "spacing");
        items.push(("spacing".into(), format!("<w:spacing{rest} w:line=\"{line}\" w:lineRule=\"auto\"/>")));
    }
    if let Some(align) = &para.align {
        gone(&mut items, "jc");
        let val = if align == "justify" { "both" } else { align.as_str() };
        items.push(("jc".into(), format!("<w:jc w:val=\"{}\"/>", escape_attr(val))));
    }
    if let Some(mark) = &para.mark {
        // the change comes first among the mark's properties, as the format requires
        let mut used = HashSet::new();
        let open = rev_open(mark, &mut used, ctx);
        let change = format!("{}{}", open.trim_end_matches('>'), "/>");
        match items.iter_mut().find(|(n, _)| n == "rPr") {
            Some((_, raw)) => {
                *raw = if raw.ends_with("/>") {
                    format!("{}>{change}</w:rPr>", raw.trim_end_matches("/>"))
                } else {
                    let at = raw.find('>').map_or(0, |i| i + 1);
                    format!("{}{change}{}", &raw[..at], &raw[at..])
                };
            }
            None => items.push(("rPr".into(), format!("<w:rPr>{change}</w:rPr>"))),
        }
    }
    if items.is_empty() {
        return String::new();
    }
    format!("<w:pPr>{}</w:pPr>", ordered(&PPR_ORDER, items))
}

fn run_props(run: &Run, ctx: &Context) -> String {
    let mut items = run.extra.and_then(|i| ctx.extras.get(i)).map(|raw| children_of(raw)).unwrap_or_default();
    let set = |items: &mut Vec<(String, String)>, name: &str, raw: String| {
        items.retain(|(n, _)| n != name);
        items.push((name.to_string(), raw));
    };
    if run.b {
        set(&mut items, "b", "<w:b/>".into());
    }
    if run.i {
        set(&mut items, "i", "<w:i/>".into());
    }
    if run.u {
        set(&mut items, "u", "<w:u w:val=\"single\"/>".into());
    }
    if run.s {
        set(&mut items, "strike", "<w:strike/>".into());
    }
    if let Some(va) = &run.va {
        set(&mut items, "vertAlign", format!("<w:vertAlign w:val=\"{}\"/>", escape_attr(va)));
    }
    if let Some(hl) = &run.hl {
        set(&mut items, "highlight", format!("<w:highlight w:val=\"{}\"/>", escape_attr(hl)));
    }
    if let Some(shd) = run.shd.as_deref().map(super::shading).filter(|s| !s.is_empty()) {
        set(&mut items, "shd", shd);
    }
    if let Some(sz) = run.sz {
        set(&mut items, "sz", format!("<w:sz w:val=\"{sz}\"/>"));
    }
    if let Some(color) = &run.color {
        set(&mut items, "color", format!("<w:color w:val=\"{}\"/>", escape_attr(color)));
    }
    // fonts picked here: the run's own `w:rFonts` keeps all that didn't change (its hint, a theme font still named)
    let old = items.iter().find(|(n, _)| n == "rFonts").and_then(|(_, raw)| xml::parse(raw));
    let had = old.as_ref().map(|e| ctx.styles.theme.of(e)).unwrap_or_default();
    let now = run.font.clone().unwrap_or_default();
    if had != now {
        let mut attrs = old.as_ref().map(|e| e.attrs.clone()).unwrap_or_default();
        let name = |attrs: &mut String, was: &Option<String>, is: &Option<String>, drop: &[&str], set: &[&str]| {
            if was != is {
                *attrs = super::xml_attrs_without(attrs, drop);
                for a in set.iter().filter(|_| is.is_some()) {
                    attrs.push_str(&format!(" {a}=\"{}\"", escape_attr(is.as_deref().unwrap_or_default())));
                }
            }
        };
        name(
            &mut attrs,
            &had.latin,
            &now.latin,
            &["w:ascii", "w:hAnsi", "w:cs", "w:asciiTheme", "w:hAnsiTheme", "w:cstheme"],
            &["w:ascii", "w:hAnsi", "w:cs"],
        );
        name(&mut attrs, &had.east, &now.east, &["w:eastAsia", "w:eastAsiaTheme"], &["w:eastAsia"]);
        items.retain(|(n, _)| n != "rFonts");
        if !attrs.trim().is_empty() {
            items.push(("rFonts".into(), format!("<w:rFonts{attrs}/>")));
        }
    }
    // linked words carry the file's link style as they did (the reader takes it off them), and words linked here take it
    let styled = run.link.as_ref().is_some_and(|l| kept(l, ctx.links).is_none_or(|(_, styled)| styled));
    if let (true, Some(style)) = (styled, ctx.styles.named.get("hyperlink")) {
        if !items.iter().any(|(n, _)| n == "rStyle") {
            items.push(("rStyle".into(), format!("<w:rStyle w:val=\"{}\"/>", escape_attr(style))));
        }
    }
    if items.is_empty() {
        return String::new();
    }
    format!("<w:rPr>{}</w:rPr>", ordered(&RPR_ORDER, items))
}

/// One run of words; `gone`: words a tracked change took out, which Word writes as `w:delText`.
fn run_xml(text: &str, props: &str, gone: bool, out: &mut String) {
    if text.is_empty() {
        return;
    }
    out.push_str("<w:r>");
    out.push_str(props);
    let mut piece = String::new();
    let tag = if gone { "w:delText" } else { "w:t" };
    let flush = |piece: &mut String, out: &mut String| {
        if !piece.is_empty() {
            out.push_str(&format!("<{tag} xml:space=\"preserve\">"));
            out.push_str(&escape_text(piece));
            out.push_str(&format!("</{tag}>"));
            piece.clear();
        }
    };
    for c in text.chars() {
        match c {
            '\t' => {
                flush(&mut piece, out);
                out.push_str("<w:tab/>");
            }
            '\n' => {
                flush(&mut piece, out);
                out.push_str("<w:br/>");
            }
            c => piece.push(c),
        }
    }
    flush(&mut piece, out);
    out.push_str("</w:r>");
}

/// A paragraph, anew. Anchors go at their place in its words.
pub fn para_xml(para: &Para, p_attrs: &str, anchors: &[(usize, String)], ctx: &Context) -> String {
    let mut out = format!("<w:p{p_attrs}>");
    out.push_str(&para_props(para, ctx));
    let mut anchors = anchors.iter().peekable();
    let mut at = 0usize;
    // the link being written: one `w:hyperlink` holds every run after another with the same link
    let mut open: Option<&super::Link> = None;
    // the tracked change being written, inside the link if there is one: one `w:ins` or `w:del` holds every run after
    // another in the same change
    let mut changing: Option<&Rev> = None;
    let mut used_revs: HashSet<String> = HashSet::new();
    for run in &para.runs {
        let words = run.math.is_none() && run.note.is_none() && run.field.is_none();
        let link = run.link.as_ref().filter(|_| words);
        let rev = run.rev.as_ref().filter(|_| words);
        if link != open || rev != changing {
            if let Some(r) = changing.take() {
                out.push_str(rev_close(r));
            }
        }
        if link != open {
            if open.is_some() {
                out.push_str("</w:hyperlink>");
            }
            if let Some(l) = link {
                out.push_str(&link_tag(l, ctx));
            }
            open = link;
        }
        if rev != changing {
            if let Some(r) = rev {
                out.push_str(&rev_open(r, &mut used_revs, ctx));
            }
            changing = rev;
        }
        if let Some(n) = &run.note {
            while let Some((offset, raw)) = anchors.peek() {
                if *offset > at {
                    break;
                }
                out.push_str(raw);
                anchors.next();
            }
            out.push_str(&ctx.notes.reference(n.id, ctx.note_looks));
            at += 1;
            continue;
        }
        if let Some(f) = &run.field {
            // a field takes one place, as an equation does, and is written exactly as the file had it
            while let Some((offset, raw)) = anchors.peek() {
                if *offset > at {
                    break;
                }
                out.push_str(raw);
                anchors.next();
            }
            out.push_str(ctx.fields.get(f.tag).map_or("", String::as_str));
            at += 1;
            continue;
        }
        if let Some(m) = &run.math {
            // an equation takes one place: anchors at it go before it
            while let Some((offset, raw)) = anchors.peek() {
                if *offset > at {
                    break;
                }
                out.push_str(raw);
                anchors.next();
            }
            out.push_str(&m.omml);
            at += 1;
            continue;
        }
        let props = run_props(run, ctx);
        let gone = rev.is_some_and(|r| r.kind == "del");
        let chars: Vec<char> = run.t.chars().collect();
        let mut from = 0usize;
        while let Some((offset, raw)) = anchors.peek() {
            if *offset > at + chars.len() || (*offset == at + chars.len() && !chars.is_empty()) {
                break;
            }
            let cut = offset.saturating_sub(at).min(chars.len());
            if cut > from {
                run_xml(&chars[from..cut].iter().collect::<String>(), &props, gone, &mut out);
                from = cut;
            }
            out.push_str(raw);
            anchors.next();
        }
        run_xml(&chars[from..].iter().collect::<String>(), &props, gone, &mut out);
        at += chars.len();
    }
    if let Some(r) = changing {
        out.push_str(rev_close(r));
    }
    if open.is_some() {
        out.push_str("</w:hyperlink>");
    }
    for (_, raw) in anchors {
        out.push_str(raw);
    }
    out.push_str("</w:p>");
    out
}

const NEW_TABLE_PROPS: &str = "<w:tblW w:w=\"5000\" w:type=\"pct\"/><w:tblBorders><w:top w:val=\"single\" w:sz=\"4\" w:space=\"0\" w:color=\"auto\"/><w:left w:val=\"single\" w:sz=\"4\" w:space=\"0\" w:color=\"auto\"/><w:bottom w:val=\"single\" w:sz=\"4\" w:space=\"0\" w:color=\"auto\"/><w:right w:val=\"single\" w:sz=\"4\" w:space=\"0\" w:color=\"auto\"/><w:insideH w:val=\"single\" w:sz=\"4\" w:space=\"0\" w:color=\"auto\"/><w:insideV w:val=\"single\" w:sz=\"4\" w:space=\"0\" w:color=\"auto\"/></w:tblBorders><w:tblLook w:firstRow=\"1\"/>";

fn table_xml(rows: &[Row], tblpr: &str, grid: &str, ctx: &Context) -> String {
    let columns = grid_width(rows).max(1);
    let same_grid = !grid.is_empty() && grid.matches("<w:gridCol").count() == columns;
    let width = 9000 / columns;
    let mut out = String::from("<w:tbl><w:tblPr>");
    if !tblpr.is_empty() {
        out.push_str(tblpr);
    } else if same_grid {
        // a new table whose columns have their widths (one read from another format): as wide as its columns, laid out
        // as they are rather than stretched across the page
        let total: u64 =
            grid.split("<w:gridCol w:w=\"").skip(1).filter_map(|g| g.split('"').next()?.parse::<u64>().ok()).sum();
        // tblLayout comes after tblBorders and before tblLook in the schema's order
        out.push_str(
            &NEW_TABLE_PROPS
                .replacen(
                    "<w:tblW w:w=\"5000\" w:type=\"pct\"/>",
                    &format!("<w:tblW w:w=\"{total}\" w:type=\"dxa\"/>"),
                    1,
                )
                .replacen("<w:tblLook", "<w:tblLayout w:type=\"fixed\"/><w:tblLook", 1),
        );
    } else {
        out.push_str(NEW_TABLE_PROPS);
    }
    out.push_str("</w:tblPr>");
    if same_grid {
        out.push_str(grid);
    } else {
        out.push_str("<w:tblGrid>");
        for _ in 0..columns {
            out.push_str(&format!("<w:gridCol w:w=\"{width}\"/>"));
        }
        out.push_str("</w:tblGrid>");
    }
    // by grid column: a cell from a row above that still covers rows below
    let mut reaching: BTreeMap<usize, Reaching> = BTreeMap::new();
    for row in rows {
        out.push_str("<w:tr>");
        if !row.prex.is_empty() {
            out.push_str("<w:tblPrEx>");
            out.push_str(&row.prex);
            out.push_str("</w:tblPrEx>");
        }
        let head_new = row.trpr.is_empty() && row.cells.first().is_some_and(|c| c.head);
        if !row.trpr.is_empty() || head_new {
            out.push_str("<w:trPr>");
            out.push_str(if head_new { "<w:tblHeader/>" } else { &row.trpr });
            out.push_str("</w:trPr>");
        }
        let mut col = row_start(&row.trpr);
        let mut cells = row.cells.iter();
        let mut started = Vec::new();
        loop {
            // where a cell above reaches down, Word wants a cell that continues it
            if let Some(r) = reaching.get_mut(&col) {
                out.push_str(&continuing(r.cell, r.next, width));
                r.next += 1;
                let span = r.cell.colspan.max(1) as usize;
                if r.next + 1 >= r.cell.rowspan as usize {
                    reaching.remove(&col);
                }
                col += span;
                continue;
            }
            match cells.next() {
                Some(cell) => {
                    let merge = if cell.rowspan > 1 { Merge::Restart } else { Merge::None };
                    out.push_str(&cell_xml(cell, width, merge, ctx));
                    if cell.rowspan > 1 {
                        started.push((col, Reaching { cell, next: 0 }));
                    }
                    col += cell.colspan.max(1) as usize;
                }
                // a row cut short still gets the continuing cells it owes
                None => match reaching.range(col..).next() {
                    Some((&next, _)) => col = next,
                    None => break,
                },
            }
        }
        reaching.extend(started);
        out.push_str("</w:tr>");
    }
    out.push_str("</w:tbl>");
    out
}

/// A cell that covers rows below it, while the table is written out row by row: `next` counts the rows below it from
/// 0 and says which one comes next.
struct Reaching<'a> {
    cell: &'a Cell,
    next: usize,
}

/// How many grid columns the table covers: its widest row, counting the cells from rows above that reach into it.
pub(crate) fn grid_width(rows: &[Row]) -> usize {
    let mut left: Vec<u32> = Vec::new();
    let mut widest = 0;
    let skip = |col: &mut usize, left: &[u32]| {
        while left.get(*col).is_some_and(|l| *l > 0) {
            *col += 1;
        }
    };
    for row in rows {
        let mut col = 0;
        let mut placed = Vec::new();
        for cell in &row.cells {
            skip(&mut col, &left);
            let span = cell.colspan.max(1) as usize;
            placed.push((col, span, cell.rowspan.max(1)));
            col += span;
        }
        skip(&mut col, &left);
        widest = widest.max(col);
        for l in left.iter_mut().filter(|l| **l > 0) {
            *l -= 1;
        }
        for (at, span, rowspan) in placed {
            if left.len() < at + span {
                left.resize(at + span, 0);
            }
            left[at..at + span].iter_mut().for_each(|l| *l = rowspan - 1);
        }
    }
    widest
}

/// The grid column a row's first cell is in, as the file says (`gridBefore`).
fn row_start(trpr: &str) -> usize {
    if !trpr.contains("gridBefore") {
        return 0;
    }
    let wrapped = format!("<x>{trpr}</x>");
    xml::parse(&wrapped).map_or(0, |x| super::grid_before(&x))
}

const TCPR_ORDER: [&str; 18] = [
    "cnfStyle",
    "tcW",
    "gridSpan",
    "hMerge",
    "vMerge",
    "tcBorders",
    "shd",
    "noWrap",
    "tcMar",
    "textDirection",
    "tcFitText",
    "vAlign",
    "hideMark",
    "headers",
    "cellIns",
    "cellDel",
    "cellMerge",
    "tcPrChange",
];

/// A cell's properties with its span and its part in a merge as the table now has them. Properties that already say
/// so are kept as they are, byte for byte.
fn cell_props(tcpr: &str, width: usize, colspan: u32, merge: Merge) -> String {
    let colspan = colspan.max(1);
    let mut items = children_of(tcpr);
    let mut changed = false;
    if items.is_empty() {
        items.push(("tcW".into(), format!("<w:tcW w:w=\"{}\" w:type=\"dxa\"/>", width * colspan as usize)));
        changed = true;
    }
    let read = |name: &str, items: &[(String, String)]| -> Option<El> {
        let raw = &items.iter().find(|i| i.0 == name)?.1;
        xml::parse(&format!("<x>{raw}</x>"))
    };
    let span_now = read("gridSpan", &items).map_or(Some(1), |x| super::grid_span(&x));
    if span_now != Some(colspan) {
        items.retain(|i| i.0 != "gridSpan");
        if colspan > 1 {
            items.push(("gridSpan".into(), format!("<w:gridSpan w:val=\"{colspan}\"/>")));
        }
        changed = true;
    }
    let merge_now = read("vMerge", &items).map_or(Merge::None, |x| super::vertical(&x));
    let wanted = match (merge, merge_now) {
        // a cell that started a merge and now covers only itself still reads as one cell in Word
        (Merge::None, Merge::Restart) => Merge::Restart,
        _ => merge,
    };
    if wanted != merge_now {
        items.retain(|i| i.0 != "vMerge");
        match wanted {
            Merge::Restart => items.push(("vMerge".into(), "<w:vMerge w:val=\"restart\"/>".into())),
            Merge::Continue => items.push(("vMerge".into(), "<w:vMerge/>".into())),
            Merge::None => {}
        }
        changed = true;
    }
    if changed { ordered(&TCPR_ORDER, items) } else { tcpr.to_string() }
}

fn cell_xml(cell: &Cell, width: usize, merge: Merge, ctx: &Context) -> String {
    let mut out = String::from("<w:tc><w:tcPr>");
    out.push_str(&cell_props(&cell.tcpr, width, cell.colspan, merge));
    out.push_str("</w:tcPr>");
    let mut tables = cell.tables.iter().peekable();
    for (i, para) in cell.paras.iter().enumerate() {
        while let Some(t) = tables.next_if(|t| t.at <= i) {
            out.push_str(&table_xml(&t.rows, &t.tblpr, &t.grid, ctx));
        }
        let mut para = para.clone();
        // a header cell made here reads as a header anywhere
        if cell.head && cell.tcpr.is_empty() {
            for run in &mut para.runs {
                run.b = true;
            }
        }
        out.push_str(&para_xml(&para, "", &[], ctx));
    }
    // Word wants a paragraph to close every cell, after a table too
    if tables.peek().is_some() || cell.paras.is_empty() {
        for t in tables {
            out.push_str(&table_xml(&t.rows, &t.tblpr, &t.grid, ctx));
        }
        out.push_str("<w:p/>");
    }
    out.push_str("</w:tc>");
    out
}

/// The cell that continues `cell` into its `k`th row below (counted from 0): as the file had it while the merge still
/// covers the same rows and columns, otherwise one made from the cell's own properties.
fn continuing(cell: &Cell, k: usize, width: usize) -> String {
    let span_of = |raw: &str| {
        let wrapped = format!("<x>{raw}</x>");
        let x = xml::parse(&wrapped)?;
        x.child("w:tc")?.child("w:tcPr").map_or(Some(1), super::grid_span)
    };
    if cell.below.len() + 1 == cell.rowspan as usize && cell.below.iter().all(|b| span_of(b) == Some(cell.colspan)) {
        return cell.below[k].clone();
    }
    format!("<w:tc><w:tcPr>{}</w:tcPr><w:p/></w:tc>", cell_props(&cell.tcpr, width, cell.colspan, Merge::Continue))
}

/// Keeps every anchor: words the edit left alone keep theirs in place, and one inside the changed words moves to where they start.
pub(crate) fn remap(old: &str, new: &str, anchors: &[(usize, String)]) -> Vec<(usize, String)> {
    let (a, b): (Vec<char>, Vec<char>) = (old.chars().collect(), new.chars().collect());
    let n = a.len().min(b.len());
    let mut pre = 0;
    while pre < n && a[pre] == b[pre] {
        pre += 1;
    }
    let mut suf = 0;
    while suf < n - pre && a[a.len() - 1 - suf] == b[b.len() - 1 - suf] {
        suf += 1;
    }
    anchors
        .iter()
        .map(|(o, raw)| {
            let o = *o;
            let moved = if o <= pre {
                o
            } else if o >= a.len() - suf {
                b.len() - (a.len() - o)
            } else {
                pre
            };
            (moved, raw.clone())
        })
        .collect()
}

use super::para_text;

/// The paragraph's anchors with comment marks among them, each at its place; at the same place the anchors come first.
fn with_marks(anchors: Vec<(usize, String)>, marks: &[super::comments::Placed]) -> Vec<(usize, String)> {
    let mut out = Vec::with_capacity(anchors.len() + marks.len());
    let mut marks = marks.iter().peekable();
    for (at, raw) in anchors {
        while let Some(m) = marks.peek() {
            if m.mark.at >= at {
                break;
            }
            out.push((m.mark.at, m.raw.clone()));
            marks.next();
        }
        out.push((at, raw));
    }
    out.extend(marks.map(|m| (m.mark.at, m.raw.clone())));
    out
}

/// Nothing edited: the same bytes, or None if that isn't so.
pub fn same_as_read(docx: &Docx, src: &str) -> Option<()> {
    let mut out = docx.head.clone();
    for id in &docx.order {
        let s = docx.stored.get(id)?;
        out.push_str(&s.lead);
        out.push_str(&s.raw);
    }
    out.push_str(&docx.tail);
    (out == src).then_some(())
}

/// What a paragraph reads back as once written anew must be what it was.
pub(crate) fn regenerates(para: &Para, anchors: &[(usize, String)], reader: &super::Reading, p_attrs: &str) -> bool {
    let empty = HashMap::new();
    // a change read from the file has its id; this only counts ids, it never writes them
    let fresh = std::cell::Cell::new(u64::MAX / 2);
    let mut notes = reader.notes.clone();
    notes.refs = reader.note_refs.clone();
    let looks = super::notes::Looks { reference: None, text: None };
    let ctx = Context {
        extras: &reader.extras,
        styles: reader.styles,
        new_lists: &empty,
        links: &reader.links,
        link_rels: &HashMap::new(),
        notes: &notes,
        note_looks: &looks,
        fields: &reader.fields,
        next_rev: &fresh,
    };
    let written = para_xml(para, p_attrs, anchors, &ctx);
    let wrapped = format!("<x>{written}</x>");
    let Some(root) = xml::parse(&wrapped) else { return false };
    let Some(p) = root.child("w:p") else { return false };
    let mut again = super::Reading {
        src: &wrapped,
        styles: reader.styles,
        numbering: reader.numbering,
        rels: reader.rels,
        extras: reader.extras.clone(),
        extra_index: reader.extra_index.clone(),
        links: reader.links.clone(),
        link_index: reader.link_index.clone(),
        notes: reader.notes,
        note_refs: HashMap::new(),
        fields: reader.fields.clone(),
        field_index: reader.field_index.clone(),
    };
    let Some((back, back_anchors)) = again.para(p, para.id.unwrap_or(0)) else { return false };
    normalized(&back) == normalized(para)
        && back_anchors == anchors
        && again.extras.len() == reader.extras.len()
        && again.links.len() == reader.links.len()
        && again.fields.len() == reader.fields.len()
}

/// Extra properties may come back in file order, which is the same set of things.
fn normalized(p: &Para) -> Para {
    let mut p = p.clone();
    let mut items: Vec<String> = children_of(&p.ppr).into_iter().map(|c| c.1).collect();
    items.sort();
    p.ppr = items.concat();
    p
}

pub struct Prepared {
    pub next: Docx,
    pub changed: bool,
    /// New list keys and the numbers they were given, for the page to keep.
    pub assigned: Vec<(u32, u32)>,
}

impl Docx {
    /// What the file becomes with these blocks, its comments as they were. Nothing on disk or in memory changes until
    /// the caller takes `next`.
    pub fn prepare(&self, blocks: &[Block], base_dir: Option<&Path>) -> Result<Prepared, String> {
        self.prepare_with(blocks, None, base_dir)
    }

    /// The same, with the comments the page has: the file's that aren't among them are removed, and the ones new to the
    /// file are added. A comment whose words are all gone is removed too, as Word does.
    pub fn prepare_with(
        &self,
        blocks: &[Block],
        comments: Option<&[CommentIn]>,
        base_dir: Option<&Path>,
    ) -> Result<Prepared, String> {
        self.prepare_all(blocks, comments, None, None, base_dir)
    }

    /// The same, with the header's and the footer's words as the page has them (`None`: as they are).
    pub fn prepare_all(
        &self,
        blocks: &[Block],
        comments: Option<&[CommentIn]>,
        header: Option<&super::MarginIn>,
        footer: Option<&super::MarginIn>,
        base_dir: Option<&Path>,
    ) -> Result<Prepared, String> {
        // a file with no blocks shows one empty paragraph to type in; left empty, it isn't part of the file
        let blocks = match blocks {
            [Block::Para(p)]
                if self.order.is_empty()
                    && p.id.is_none()
                    && p.runs.is_empty()
                    && p.style.is_none()
                    && p.align.is_none()
                    && p.line.is_none()
                    && p.list.is_none() =>
            {
                &[]
            }
            _ => blocks,
        };
        let present: HashSet<u32> = blocks.iter().filter_map(block_id).collect();
        // the guarantee, enforced here too: a locked block can't be left out
        // a paragraph whose tracked changes were settled comes back as a paragraph; nothing else locked can
        for b in blocks {
            if let Block::Para(super::Para { id: Some(id), .. }) = b {
                if self.stored.get(id).is_some_and(|s| s.is_locked) && !self.settleable.contains(id) {
                    return Err("a locked block is missing".into());
                }
            }
        }
        for (id, s) in &self.stored {
            if s.is_locked && !present.contains(id) {
                return Err("a locked block is missing".into());
            }
        }
        // an equation is written as the page sent it, so it must be one, and nothing but one. One exactly as the file
        // has it is the file's own and goes back as it was, whatever Word put inside it (a numbered equation's number
        // is a field, with a bookmark around it for cross-references)
        let mut read_math: HashSet<String> = HashSet::new();
        for s in self.stored.values() {
            if let Some(model) = &s.model {
                each_para(std::slice::from_ref(model), &mut |p| {
                    read_math.extend(p.runs.iter().filter_map(|r| r.math.as_ref()).map(|m| m.omml.clone()));
                });
            }
        }
        let mut bad_math = false;
        each_para(blocks, &mut |p| {
            bad_math |= p.runs.iter().any(|r| {
                r.math.as_ref().is_some_and(|m| !read_math.contains(&m.omml) && !super::math::omml_ok(&m.omml))
            });
        });
        if bad_math {
            return Err("an equation is not well formed".into());
        }
        // links and footnotes: each address one a file can hold, each footnote in one place, each one's words on a line
        let mut problem = None;
        let mut held: Vec<(i64, String)> = Vec::new();
        let mut seen_notes = HashSet::new();
        let mut new_hrefs: Vec<String> = Vec::new();
        let mut new_link = false;
        each_para(blocks, &mut |p| {
            for r in &p.runs {
                if let Some(l) = &r.link {
                    if l.href.is_empty() || l.href.len() > 4096 || l.href.chars().any(char::is_control) {
                        problem = Some("a link's address is not one a file can hold");
                    }
                    if kept(l, &self.links).is_none() {
                        new_link = true;
                        if !l.href.starts_with('#') && !new_hrefs.contains(&l.href) {
                            new_hrefs.push(l.href.clone());
                        }
                    }
                }
                if r.va.as_deref().is_some_and(|v| v != "superscript" && v != "subscript")
                    || r.hl.as_deref().is_some_and(|h| !super::HIGHLIGHTS.contains(&h))
                {
                    problem = Some("a look a file can't hold");
                }
                let font = r.font.iter().flat_map(|f| [&f.latin, &f.east]).flatten();
                if font.into_iter().any(|n| n.trim().is_empty() || n.len() > 256 || n.chars().any(char::is_control)) {
                    problem = Some("a font's name is not one a file can hold");
                }
                if r.field.as_ref().is_some_and(|f| f.tag >= self.fields.len()) {
                    problem = Some("a field is not one the file has");
                }
                if let Some(n) = &r.note {
                    if !seen_notes.insert(n.id) {
                        problem = Some("a footnote is in two places");
                    }
                    let entry = self.notes.entries.get(&n.id);
                    if entry.is_some() && !self.notes.refs.contains_key(&n.id) {
                        problem = Some("a footnote is not one the editor holds");
                    }
                    let editable = entry.is_none_or(|e| e.editable);
                    if editable && n.text.chars().any(char::is_control) {
                        problem = Some("a footnote's words are not on one line");
                    }
                    held.push((n.id, n.text.clone()));
                }
            }
        });
        if let Some(problem) = problem {
            return Err(problem.into());
        }
        let new_note = held.iter().any(|(id, _)| !self.notes.entries.contains_key(id));
        let mut parts = Parts::new(self);
        let new_lists = parts.allocate_lists(blocks)?;
        parts.need_headings(blocks);
        parts.need_named(new_link, new_note);
        parts.need_toc_styles(blocks.iter().any(|b| matches!(b, Block::Toc { id: None, .. }) || matches!(b, Block::Toc { id: Some(i), .. } if self.stored.get(i).is_none_or(|s| s.model.as_ref() != Some(&clean(b))))));
        let mut link_rels = HashMap::new();
        for href in new_hrefs {
            let id = parts.add_link_relationship(&href)?;
            link_rels.insert(href, id);
        }
        let styles = parts.styles_after();
        let next_rev = std::cell::Cell::new(self.next_rev);
        let looks = super::notes::Looks {
            reference: styles.named.get("footnote reference").cloned(),
            text: styles.named.get("footnote text").cloned(),
        };
        let ctx = Context {
            extras: &self.extras,
            styles: &styles,
            new_lists: &new_lists,
            links: &self.links,
            link_rels: &link_rels,
            notes: &self.notes,
            note_looks: &looks,
            fields: &self.fields,
            next_rev: &next_rev,
        };

        // what was attached to a removed block moves to the next one that remains
        let mut orphan_lead: HashMap<u32, String> = HashMap::new();
        let mut orphan_anchors: HashMap<u32, Vec<String>> = HashMap::new();
        let mut late_lead = String::new();
        let mut late_anchors: Vec<String> = Vec::new();
        for id in &self.order {
            if present.contains(id) {
                let lead = std::mem::take(&mut late_lead);
                if !lead.is_empty() {
                    orphan_lead.insert(*id, lead);
                }
                let list = std::mem::take(&mut late_anchors);
                if !list.is_empty() {
                    orphan_anchors.insert(*id, list);
                }
            } else if let Some(s) = self.stored.get(id) {
                late_lead.push_str(&s.lead);
                late_anchors.extend(s.anchors.iter().map(|a| a.1.clone()));
            }
        }

        // the first block to carry an id the file knows is that block; a copy of it (a split paragraph) is new
        let mut used: HashSet<u32> = HashSet::new();
        let ids: Vec<Option<u32>> =
            blocks.iter().map(|b| block_id(b).filter(|i| self.stored.contains_key(i) && used.insert(*i))).collect();
        let plan = self.comments.plan(self, blocks, &ids, comments)?;

        let mut body = String::new();
        let mut order = Vec::new();
        let mut stored = HashMap::new();
        let mut originals = self.originals.clone();
        let mut pending_anchors: Vec<String> = Vec::new();
        for (bi, block) in blocks.iter().enumerate() {
            let id = ids[bi];
            let old = id.and_then(|i| self.stored.get(&i));
            let marks: Vec<Mark> = plan.marks_of(bi);
            let lead = old.map(|s| s.lead.clone()).unwrap_or_default();
            let extra_lead = id.and_then(|i| orphan_lead.get(&i)).cloned().unwrap_or_default();
            if let Some(i) = id {
                if let Some(list) = orphan_anchors.get(&i) {
                    pending_anchors.extend(list.iter().cloned());
                }
            }
            let lead = format!("{extra_lead}{lead}");
            body.push_str(&lead);
            let same = old.is_some_and(|s| match block {
                // an object drawn anew is written again only when it is drawn again
                Block::Object { .. } => s.model.as_ref() == Some(&clean(block)),
                // a locked object put back as the file had it, after one drawn anew was saved, is written as it was
                Block::Locked { .. } => s.is_locked && s.model.is_none(),
                Block::Para(_) => s.model.as_ref() == Some(&clean(block)) && s.marks == marks,
                _ => s.is_locked || (s.model.as_ref() == Some(&clean(block)) && s.marks == marks),
            });
            let (raw, entry) = if same && pending_anchors.is_empty() || (same && !matches!(block, Block::Para(_))) {
                let s = old.unwrap();
                (s.raw.clone(), Stored { lead: lead.clone(), ..s.clone() })
            } else {
                match block {
                    Block::Para(p) => {
                        let mut anchors: Vec<(usize, String)> = pending_anchors.drain(..).map(|raw| (0, raw)).collect();
                        if let Some(s) = old {
                            let before = if let Some(Block::Para(m)) = &s.model { para_text(m) } else { String::new() };
                            anchors.extend(remap(&before, &para_text(p), &s.anchors));
                        }
                        let attrs = old.map(|s| s.p_attrs.as_str()).unwrap_or("");
                        let raw = para_xml(p, attrs, &with_marks(anchors.clone(), &plan.by_block[bi]), &ctx);
                        (
                            raw.clone(),
                            Stored {
                                raw,
                                lead: lead.clone(),
                                model: Some(clean(block)),
                                p_attrs: attrs.to_string(),
                                anchors,
                                marks,
                                is_locked: false,
                            },
                        )
                    }
                    Block::Table { rows, tblpr, grid, .. } => {
                        let raw = table_xml(rows, tblpr, grid, &ctx);
                        (
                            raw.clone(),
                            Stored {
                                raw,
                                lead: lead.clone(),
                                model: Some(clean(block)),
                                p_attrs: String::new(),
                                anchors: Vec::new(),
                                marks: Vec::new(),
                                is_locked: false,
                            },
                        )
                    }
                    Block::Image { src, alt, width, height, .. } => {
                        let raw = parts.picture(src.as_deref().unwrap_or(""), alt, *width, *height, base_dir)?;
                        (
                            raw.clone(),
                            Stored {
                                raw,
                                lead: lead.clone(),
                                model: Some(clean(block)),
                                p_attrs: String::new(),
                                anchors: Vec::new(),
                                marks: Vec::new(),
                                is_locked: false,
                            },
                        )
                    }
                    Block::Toc { title, entries, .. } => {
                        let raw = toc_xml(title, entries, &styles, text_width(&self.tail));
                        (
                            raw.clone(),
                            Stored {
                                raw,
                                lead: lead.clone(),
                                model: Some(clean(block)),
                                p_attrs: String::new(),
                                anchors: Vec::new(),
                                marks: Vec::new(),
                                is_locked: false,
                            },
                        )
                    }
                    Block::Locked { .. } => {
                        let raw = id.and_then(|i| self.originals.get(&i)).ok_or("unknown locked block")?;
                        let s = old.ok_or("unknown locked block")?;
                        (raw.clone(), Stored { raw: raw.clone(), lead: lead.clone(), model: None, ..s.clone() })
                    }
                    Block::Object { data, src, width, height, .. } => {
                        // the object it replaces as the file had it, however many times it was drawn since
                        let base = match id {
                            Some(i) => Some(
                                self.originals
                                    .get(&i)
                                    .cloned()
                                    .or_else(|| old.filter(|s| s.is_locked && s.model.is_none()).map(|s| s.raw.clone()))
                                    .ok_or("not an object")?,
                            ),
                            None => None,
                        };
                        let raw = parts.object(base.as_deref(), data, src, *width, *height)?;
                        if let (Some(i), Some(base)) = (id, base) {
                            originals.entry(i).or_insert(base);
                        }
                        (
                            raw.clone(),
                            Stored {
                                raw,
                                lead: lead.clone(),
                                model: Some(clean(block)),
                                p_attrs: String::new(),
                                anchors: Vec::new(),
                                marks: Vec::new(),
                                // one replacing the file's object stays where it is; a new one can go
                                is_locked: id.is_some(),
                            },
                        )
                    }
                }
            };
            body.push_str(&raw);
            if let Some(i) = id {
                order.push(i);
                stored.insert(i, entry);
            }
        }
        // nothing after to carry them: they get a paragraph of their own
        let leftover: String = pending_anchors.iter().chain(late_anchors.iter()).cloned().collect();
        if !late_lead.is_empty() {
            body.push_str(&late_lead);
        }
        if !leftover.is_empty() {
            body.push_str(&format!("<w:p>{leftover}</w:p>"));
        }
        // Word wants a paragraph after a table at the very end of the body
        if matches!(blocks.last(), Some(Block::Table { id, .. }) if id.is_none() || order.last().is_some_and(|l| Some(l) != self.order.last()))
        {
            body.push_str("<w:p/>");
        }
        // a new object's paragraph names VML's and Office's namespaces, which the root must declare
        let head = if blocks.iter().any(|b| matches!(b, Block::Object { id: None, .. })) {
            super::object::declared(&self.head, &super::object::NAMESPACES)
        } else {
            self.head.clone()
        };
        let mut document = format!("{}{}{}", head, body, self.tail);
        let named = |n: &str| styles.named.get(n).cloned();
        self.margins.write(header, footer, &mut document, &named, &mut parts)?;
        self.comments.write(&plan, &mut parts, &document)?;
        self.notes.write(&held, &document, &looks, &mut parts)?;
        let refs: HashMap<i64, String> = held.iter().map(|(id, _)| (*id, self.notes.reference(*id, &looks))).collect();
        let changed_doc = package::read_part(&self.bytes, &self.main).is_none_or(|b| b != document.as_bytes());
        if changed_doc {
            parts.set(&self.main, document.into_bytes());
        }
        let assigned: Vec<(u32, u32)> = new_lists.iter().map(|(k, v)| (*k, *v)).collect();
        let (bytes, changed) = parts.finish()?;
        let mut next = self.clone();
        next.bytes = bytes;
        next.order = order;
        next.stored = stored;
        next.head = head;
        next.originals = originals;
        next.next_rev = next_rev.get();
        next.comments = plan.next;
        next.comments.reread(&next.bytes);
        next.notes = super::notes::Notes::read(&next.bytes);
        next.notes.refs = refs;
        next.refresh();
        if let Some(doc) = package::read_part(&next.bytes, &next.main).and_then(|b| String::from_utf8(b).ok()) {
            let settings = text_part(&next.bytes, "word/settings.xml").unwrap_or_default();
            let doc = doc.trim_start_matches('\u{feff}');
            next.margins = super::margins::Margins::read(&next.bytes, doc, &next.rels, &settings);
        }
        Ok(Prepared { next, changed, assigned })
    }

    fn refresh(&mut self) {
        if let Some(s) = package::read_part(&self.bytes, "word/styles.xml").and_then(|b| String::from_utf8(b).ok()) {
            let theme =
                package::read_part(&self.bytes, "word/theme/theme1.xml").and_then(|b| String::from_utf8(b).ok());
            self.styles = super::read_styles(&s, theme.as_deref());
        }
        if let Some(s) = package::read_part(&self.bytes, "word/numbering.xml").and_then(|b| String::from_utf8(b).ok()) {
            self.numbering = super::read_numbering(&s);
        }
        if let Some(s) =
            package::read_part(&self.bytes, "word/_rels/document.xml.rels").and_then(|b| String::from_utf8(b).ok())
        {
            self.rels = super::read_rels(&s);
        }
    }
}

fn block_id(b: &Block) -> Option<u32> {
    match b {
        Block::Para(p) => p.id,
        Block::Table { id, .. } | Block::Image { id, .. } | Block::Object { id, .. } => *id,
        Block::Locked { id, .. } => Some(*id),
        Block::Toc { id, .. } => *id,
    }
}

/// The copy of a block kept to compare the next save against: as it is, with its id (a table's cells never have one).
/// A block as an edit is told from no edit: a table of contents' page numbers are the file's or the page's own guess,
/// and change nothing by themselves.
pub(crate) fn clean(b: &Block) -> Block {
    match b {
        Block::Toc { id, title, entries } => Block::Toc {
            id: *id,
            title: title.clone(),
            entries: entries.iter().map(|e| super::TocEntry { page: None, ..e.clone() }).collect(),
        },
        _ => b.clone(),
    }
}

/// A table of contents as Word writes one: its control, an optional title, and a `TOC` field over headings 1 to 3 whose
/// result is the entries, each with a dotted tab to its page number at the right margin.
fn toc_xml(title: &Option<String>, entries: &[super::TocEntry], styles: &Styles, width: u32) -> String {
    let style = |name: &str| {
        styles.named.get(name).map(|id| format!("<w:pStyle w:val=\"{}\"/>", escape_attr(id))).unwrap_or_default()
    };
    let mut out = String::from(
        "<w:sdt><w:sdtPr><w:docPartObj><w:docPartGallery w:val=\"Table of Contents\"/><w:docPartUnique/></w:docPartObj></w:sdtPr><w:sdtContent>",
    );
    if let Some(t) = title {
        out.push_str(&format!(
            "<w:p><w:pPr>{}</w:pPr><w:r><w:t xml:space=\"preserve\">{}</w:t></w:r></w:p>",
            style("toc heading"),
            escape_text(t)
        ));
    }
    let begin = "<w:r><w:fldChar w:fldCharType=\"begin\"/></w:r><w:r><w:instrText xml:space=\"preserve\"> TOC \\o \"1-3\" \\h \\z \\u </w:instrText></w:r><w:r><w:fldChar w:fldCharType=\"separate\"/></w:r>";
    let end = "<w:r><w:fldChar w:fldCharType=\"end\"/></w:r>";
    if entries.is_empty() {
        out.push_str(&format!("<w:p>{begin}{end}</w:p>"));
    }
    for (i, e) in entries.iter().enumerate() {
        let level = e.level.clamp(1, 3);
        let page = e.page.map(|n| format!("<w:r><w:tab/></w:r><w:r><w:t>{n}</w:t></w:r>")).unwrap_or_default();
        out.push_str(&format!(
            "<w:p><w:pPr>{}<w:tabs><w:tab w:val=\"right\" w:leader=\"dot\" w:pos=\"{width}\"/></w:tabs></w:pPr>{}<w:r><w:t xml:space=\"preserve\">{}</w:t></w:r>{page}{}</w:p>",
            style(&format!("toc {level}")),
            if i == 0 { begin } else { "" },
            escape_text(&e.text),
            if i + 1 == entries.len() { end } else { "" }
        ));
    }
    out.push_str("</w:sdtContent></w:sdt>");
    out
}

/// The width the text runs across, in twentieths of a point: the last section's page width less its side margins (A4
/// with Word's margins when it doesn't say).
fn text_width(tail: &str) -> u32 {
    let num = |tag: &str, attr: &str| {
        let at = tail.find(tag)?;
        let end = at + tail[at..].find('>')?;
        xml::attr_in(&tail[at + tag.len()..end], attr).and_then(|v| v.parse::<u32>().ok())
    };
    let w = num("<w:pgSz", "w:w").unwrap_or(11906);
    let l = num("<w:pgMar", "w:left").unwrap_or(1800);
    let r = num("<w:pgMar", "w:right").unwrap_or(1800);
    w.saturating_sub(l + r).max(1440)
}

// ---------- the other parts an edit can need ----------

pub(crate) struct Parts<'a> {
    docx: &'a Docx,
    changed: BTreeMap<String, Vec<u8>>,
    new_headings: Vec<u32>,
    /// Styles added by name (`Styles::named`), with their ids.
    new_named: Vec<(&'static str, String)>,
    /// How many objects drawn anew with the same drawing and picture this save has written so far.
    objects: HashMap<u64, u64>,
}

fn text_part(bytes: &[u8], name: &str) -> Option<String> {
    package::read_part(bytes, name).and_then(|b| String::from_utf8(b).ok())
}

fn insert_before(text: &str, closing: &str, what: &str) -> Option<String> {
    let at = text.rfind(closing)?;
    Some(format!("{}{}{}", &text[..at], what, &text[at..]))
}

impl<'a> Parts<'a> {
    fn new(docx: &'a Docx) -> Self {
        Parts {
            docx,
            changed: BTreeMap::new(),
            new_headings: Vec::new(),
            new_named: Vec::new(),
            objects: HashMap::new(),
        }
    }

    pub(crate) fn current(&self, name: &str) -> Option<String> {
        match self.changed.get(name) {
            Some(b) => String::from_utf8(b.clone()).ok(),
            None => text_part(&self.docx.bytes, name),
        }
    }

    pub(crate) fn set(&mut self, name: &str, bytes: Vec<u8>) {
        self.changed.insert(name.to_string(), bytes);
    }

    pub(crate) fn content_type_override(&mut self, part: &str, kind: &str) -> Result<(), String> {
        let types = self.current("[Content_Types].xml").ok_or("no content types")?;
        if types.contains(&format!("PartName=\"/{part}\"")) {
            return Ok(());
        }
        let next =
            insert_before(&types, "</Types>", &format!("<Override PartName=\"/{part}\" ContentType=\"{kind}\"/>"))
                .ok_or("bad content types")?;
        self.set("[Content_Types].xml", next.into_bytes());
        Ok(())
    }

    fn content_type_default(&mut self, ext: &str, kind: &str) -> Result<(), String> {
        let types = self.current("[Content_Types].xml").ok_or("no content types")?;
        let lower = types.to_lowercase();
        if lower.contains(&format!("extension=\"{ext}\"")) {
            return Ok(());
        }
        let at = types
            .find("<Default")
            .or_else(|| types.find("<Override"))
            .or_else(|| types.rfind("</Types>"))
            .ok_or("bad content types")?;
        let next = format!("{}<Default Extension=\"{ext}\" ContentType=\"{kind}\"/>{}", &types[..at], &types[at..]);
        self.set("[Content_Types].xml", next.into_bytes());
        Ok(())
    }

    pub(crate) fn add_relationship(&mut self, kind: &str, target: &str) -> Result<String, String> {
        const RELS: &str = "word/_rels/document.xml.rels";
        let rels = self.current(RELS).unwrap_or_else(|| "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>\n<Relationships xmlns=\"http://schemas.openxmlformats.org/package/2006/relationships\"></Relationships>".to_string());
        if let Some(at) = rels.find(&format!("Target=\"{target}\"")) {
            let head = &rels[..at];
            if let Some(tag) = head.rfind("<Relationship ") {
                if let Some(id) = xml::attr_in(&rels[tag + 13..at + target.len() + 9], "Id") {
                    return Ok(id);
                }
            }
        }
        let mut n = 1000;
        while rels.contains(&format!("\"rIdDA{n}\"")) {
            n += 1;
        }
        let id = format!("rIdDA{n}");
        let next = insert_before(
            &rels,
            "</Relationships>",
            &format!("<Relationship Id=\"{id}\" Type=\"{kind}\" Target=\"{target}\"/>"),
        )
        .ok_or("bad relationships")?;
        self.set(RELS, next.into_bytes());
        Ok(id)
    }

    fn need_headings(&mut self, blocks: &[Block]) {
        let mut wanted = HashSet::new();
        each_para(blocks, &mut |p| {
            if let Some(level) = p.style.as_deref().and_then(|s| s[1..].parse::<u32>().ok()) {
                wanted.insert(level);
            }
        });
        for level in wanted {
            if !self.docx.styles.id_of.contains_key(&level) {
                self.new_headings.push(level);
            }
        }
        self.new_headings.sort();
        if self.new_headings.is_empty() {
            return;
        }
        const SIZES: [u32; 3] = [48, 32, 26];
        let mut defs = String::new();
        for level in &self.new_headings {
            let sz = SIZES[(*level as usize - 1).min(2)];
            defs.push_str(&format!("<w:style w:type=\"paragraph\" w:styleId=\"Heading{level}\"><w:name w:val=\"heading {level}\"/><w:qFormat/><w:pPr><w:keepNext/><w:outlineLvl w:val=\"{}\"/></w:pPr><w:rPr><w:b/><w:sz w:val=\"{sz}\"/></w:rPr></w:style>", level - 1));
        }
        let styles = self.current("word/styles.xml").and_then(|s| insert_before(&s, "</w:styles>", &defs));
        let text = styles.unwrap_or_else(|| format!("<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>\n<w:styles xmlns:w=\"{WML}\">{defs}</w:styles>"));
        let existed = package::read_part(&self.docx.bytes, "word/styles.xml").is_some();
        self.set("word/styles.xml", text.into_bytes());
        if !existed {
            let _ = self.content_type_override(
                "word/styles.xml",
                "application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml",
            );
            let _ = self.add_relationship(
                "http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles",
                "styles.xml",
            );
        }
    }

    fn styles_after(&self) -> Styles {
        let mut s = self.docx.styles.clone();
        for level in &self.new_headings {
            s.id_of.insert(*level, format!("Heading{level}"));
        }
        for (name, id) in &self.new_named {
            s.named.insert(name.to_string(), id.clone());
        }
        s
    }

    /// The styles a new link and a new footnote are written with, added when the file has none of its own: Word's own,
    /// as it adds them when it makes the first link or footnote in a document.
    fn need_named(&mut self, link: bool, note: bool) {
        let mut wanted = Vec::new();
        if link {
            wanted.push((
                "hyperlink",
                "character",
                "Hyperlink",
                "<w:rPr><w:color w:val=\"0563C1\" w:themeColor=\"hyperlink\"/><w:u w:val=\"single\"/></w:rPr>",
            ));
        }
        if note {
            wanted.push((
                "footnote reference",
                "character",
                "FootnoteReference",
                "<w:rPr><w:vertAlign w:val=\"superscript\"/></w:rPr>",
            ));
            wanted.push(("footnote text", "paragraph", "FootnoteText", "<w:pPr><w:spacing w:after=\"0\" w:line=\"240\" w:lineRule=\"auto\"/></w:pPr><w:rPr><w:sz w:val=\"20\"/><w:szCs w:val=\"20\"/></w:rPr>"));
        }
        wanted.retain(|(name, ..)| !self.docx.styles.named.contains_key(*name));
        if wanted.is_empty() {
            return;
        }
        let existing = self.current("word/styles.xml").unwrap_or_default();
        let mut defs = String::new();
        for (name, kind, id, props) in wanted {
            // an id the file already uses for another style takes a suffix
            let mut id = id.to_string();
            while existing.contains(&format!("w:styleId=\"{id}\"")) {
                id.push_str("DA");
            }
            let word_name = if name == "hyperlink" { "Hyperlink" } else { name };
            defs.push_str(&format!("<w:style w:type=\"{kind}\" w:styleId=\"{id}\"><w:name w:val=\"{word_name}\"/><w:uiPriority w:val=\"99\"/><w:unhideWhenUsed/>{props}</w:style>"));
            self.new_named.push((name, id));
        }
        let text = insert_before(&existing, "</w:styles>", &defs).unwrap_or_else(|| format!("<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>\n<w:styles xmlns:w=\"{WML}\">{defs}</w:styles>"));
        let existed = package::read_part(&self.docx.bytes, "word/styles.xml").is_some() || !existing.is_empty();
        self.set("word/styles.xml", text.into_bytes());
        if !existed {
            let _ = self.content_type_override(
                "word/styles.xml",
                "application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml",
            );
            let _ = self.add_relationship(
                "http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles",
                "styles.xml",
            );
        }
    }

    /// The styles a table of contents is written in, added when the file has none of its own: Word's own `toc 1` to
    /// `toc 3`, each further in, and `TOC Heading` for its title.
    fn need_toc_styles(&mut self, wanted: bool) {
        if !wanted {
            return;
        }
        let mut defs = String::new();
        let existing = self.current("word/styles.xml").unwrap_or_default();
        let add = |name: &'static str,
                   id: &str,
                   props: &str,
                   defs: &mut String,
                   new: &mut Vec<(&'static str, String)>| {
            if self.docx.styles.named.contains_key(name) {
                return;
            }
            let mut id = id.to_string();
            while existing.contains(&format!("w:styleId=\"{id}\"")) {
                id.push_str("DA");
            }
            defs.push_str(&format!("<w:style w:type=\"paragraph\" w:styleId=\"{id}\"><w:name w:val=\"{name}\"/><w:uiPriority w:val=\"39\"/><w:unhideWhenUsed/>{props}</w:style>"));
            new.push((name, id));
        };
        let mut new = Vec::new();
        add(
            "toc heading",
            "TOCHeading",
            "<w:pPr><w:spacing w:before=\"240\" w:after=\"120\"/><w:outlineLvl w:val=\"9\"/></w:pPr><w:rPr><w:b/><w:sz w:val=\"32\"/></w:rPr>",
            &mut defs,
            &mut new,
        );
        add("toc 1", "TOC1", "<w:pPr><w:spacing w:after=\"100\"/></w:pPr>", &mut defs, &mut new);
        add("toc 2", "TOC2", "<w:pPr><w:spacing w:after=\"100\"/><w:ind w:left=\"420\"/></w:pPr>", &mut defs, &mut new);
        add("toc 3", "TOC3", "<w:pPr><w:spacing w:after=\"100\"/><w:ind w:left=\"840\"/></w:pPr>", &mut defs, &mut new);
        if defs.is_empty() {
            return;
        }
        let text = insert_before(&existing, "</w:styles>", &defs).unwrap_or_else(|| format!("<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>\n<w:styles xmlns:w=\"{WML}\">{defs}</w:styles>"));
        let existed = !existing.is_empty();
        self.set("word/styles.xml", text.into_bytes());
        self.new_named.extend(new);
        if !existed {
            let _ = self.content_type_override(
                "word/styles.xml",
                "application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml",
            );
            let _ = self.add_relationship(
                "http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles",
                "styles.xml",
            );
        }
    }

    /// The relationship a new link to a web or mail address goes through: one the file has for it, or a new one.
    pub(crate) fn add_link_relationship(&mut self, href: &str) -> Result<String, String> {
        const RELS: &str = "word/_rels/document.xml.rels";
        let rels = self.current(RELS).unwrap_or_else(|| "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>\n<Relationships xmlns=\"http://schemas.openxmlformats.org/package/2006/relationships\"></Relationships>".to_string());
        if let Some(root) = xml::parse(&rels) {
            let same = root.els().find(|r| {
                r.attr("Type").as_deref() == Some(HYPERLINK_REL)
                    && r.attr("TargetMode").as_deref() == Some("External")
                    && r.attr("Target").as_deref() == Some(href)
            });
            if let Some(id) = same.and_then(|r| r.attr("Id")) {
                return Ok(id);
            }
        }
        let mut n = 1000;
        while rels.contains(&format!("\"rIdDA{n}\"")) {
            n += 1;
        }
        let id = format!("rIdDA{n}");
        let next = insert_before(
            &rels,
            "</Relationships>",
            &format!(
                "<Relationship Id=\"{id}\" Type=\"{HYPERLINK_REL}\" Target=\"{}\" TargetMode=\"External\"/>",
                escape_attr(href)
            ),
        )
        .ok_or("bad relationships")?;
        self.set(RELS, next.into_bytes());
        Ok(id)
    }

    fn allocate_lists(&mut self, blocks: &[Block]) -> Result<HashMap<u32, u32>, String> {
        let mut wanted: BTreeMap<u32, (String, u32)> = BTreeMap::new();
        each_para(blocks, &mut |p| {
            if let Some(ListRef { new: Some(k), kind, level, start, .. }) = &p.list {
                if *level == 0 || !wanted.contains_key(k) {
                    wanted.entry(*k).or_insert_with(|| (kind.clone(), start.unwrap_or(1)));
                }
            }
        });
        if wanted.is_empty() {
            return Ok(HashMap::new());
        }
        let existed = package::read_part(&self.docx.bytes, "word/numbering.xml").is_some();
        let mut text = self.current("word/numbering.xml").unwrap_or_else(|| format!("<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>\n<w:numbering xmlns:w=\"{WML}\"></w:numbering>"));
        let mut next_abs = self.docx.numbering.abstracts.iter().max().map_or(100, |m| m + 1).max(100);
        let mut next_num = self.docx.numbering.nums.iter().max().map_or(100, |m| m + 1).max(100);
        let mut out = HashMap::new();
        for (key, (kind, start)) in wanted {
            let (abs_id, num) = (next_abs, next_num);
            next_abs += 1;
            next_num += 1;
            let abs = abstract_list(abs_id, &kind, start, self.docx.from_note);
            // abstract definitions must come before the numbers
            text = match text.find("<w:num ") {
                Some(at) => format!("{}{}{}", &text[..at], abs, &text[at..]),
                None => insert_before(&text, "</w:numbering>", &abs).ok_or("bad numbering")?,
            };
            let def = format!("<w:num w:numId=\"{num}\"><w:abstractNumId w:val=\"{abs_id}\"/></w:num>");
            // anything after the numbers (a clean-up marker) stays after
            text = match text.find("<w:numIdMacAtCleanup") {
                Some(at) => format!("{}{}{}", &text[..at], def, &text[at..]),
                None => insert_before(&text, "</w:numbering>", &def).ok_or("bad numbering")?,
            };
            out.insert(key, num);
        }
        self.set("word/numbering.xml", text.into_bytes());
        if !existed {
            self.content_type_override(
                "word/numbering.xml",
                "application/vnd.openxmlformats-officedocument.wordprocessingml.numbering+xml",
            )?;
            self.add_relationship(
                "http://schemas.openxmlformats.org/officeDocument/2006/relationships/numbering",
                "numbering.xml",
            )?;
        }
        Ok(out)
    }

    /// A picture new to the file. It gets its part once, however many saves follow.
    fn picture(
        &mut self,
        src: &str,
        alt: &str,
        width: Option<u32>,
        height: Option<u32>,
        base_dir: Option<&Path>,
    ) -> Result<String, String> {
        let (bytes, ext) = picture_bytes(src, base_dir).ok_or("picture can't be read")?;
        let sum = bytes.iter().fold(0xcbf29ce484222325u64, |h, b| (h ^ *b as u64).wrapping_mul(0x100000001b3));
        let part = format!("media/dotany-{sum:016x}.{ext}");
        let full = format!("word/{part}");
        if package::read_part(&self.docx.bytes, &full).is_none() {
            self.set(&full, bytes.clone());
        }
        let mime = match ext.as_str() {
            "jpg" | "jpeg" => "image/jpeg",
            "gif" => "image/gif",
            _ => "image/png",
        };
        self.content_type_default(&ext, mime)?;
        let rel =
            self.add_relationship("http://schemas.openxmlformats.org/officeDocument/2006/relationships/image", &part)?;
        // 6.2 inches at most, which fits a page with normal margins
        let (w, h) = match (width, height) {
            (Some(w), Some(h)) if w > 0 && h > 0 => {
                let scale = (595.0 / w as f64).min(1.0);
                ((w as f64 * scale * 9525.0) as u64, (h as f64 * scale * 9525.0) as u64)
            }
            _ => (4_800_000, 3_000_000),
        };
        let pic_id = 100_000 + (sum % 800_000);
        let alt = escape_attr(alt);
        Ok(format!(
            "<w:p><w:r><w:drawing><wp:inline xmlns:wp=\"http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing\" distT=\"0\" distB=\"0\" distL=\"0\" distR=\"0\"><wp:extent cx=\"{w}\" cy=\"{h}\"/><wp:docPr id=\"{pic_id}\" name=\"Picture {pic_id}\" descr=\"{alt}\"/><a:graphic xmlns:a=\"http://schemas.openxmlformats.org/drawingml/2006/main\"><a:graphicData uri=\"http://schemas.openxmlformats.org/drawingml/2006/picture\"><pic:pic xmlns:pic=\"http://schemas.openxmlformats.org/drawingml/2006/picture\"><pic:nvPicPr><pic:cNvPr id=\"{pic_id}\" name=\"Picture {pic_id}\"/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip xmlns:r=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships\" r:embed=\"{rel}\"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr><a:xfrm><a:off x=\"0\" y=\"0\"/><a:ext cx=\"{w}\" cy=\"{h}\"/></a:xfrm><a:prstGeom prst=\"rect\"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>"
        ))
    }

    /// An embedded object drawn anew (`Block::Object`): its picture and its storage get parts of their own, once,
    /// however many saves follow. `base` is the paragraph of the object it replaces as the file had it: that storage
    /// keeps its other streams and its class, and the paragraph everything but its picture, storage and size. With no
    /// `base` it is a new ChemDraw object in a paragraph of its own.
    fn object(&mut self, base: Option<&str>, data: &str, src: &str, width: f64, height: f64) -> Result<String, String> {
        let contents = base64_decode(data).filter(|c| !c.is_empty()).ok_or("an object's drawing can't be read")?;
        let (png, mime) = data_url(src).ok_or("an object's picture can't be read")?;
        if mime != "image/png" {
            return Err("an object's picture is not a PNG".into());
        }
        let (w, h) = super::object::size(width, height).ok_or("an object's size is not one a page can hold")?;
        let fnv = |bytes: &[u8], from: u64| bytes.iter().fold(from, |h, b| (h ^ *b as u64).wrapping_mul(0x100000001b3));
        let pic_sum = fnv(&png, 0xcbf29ce484222325);
        let sum = fnv(&contents, pic_sum);
        // the same drawing twice is two objects, each with a storage of its own
        let k = {
            let n = self.objects.entry(sum).or_insert(0);
            *n += 1;
            *n
        };
        let suffix = if k == 1 { String::new() } else { format!("-{k}") };
        let storage = match base {
            Some(raw) => {
                let rel = super::object::storage_rel(raw).ok_or("an object's storage is missing")?;
                let old = self.docx.part_of(&rel).ok_or("an object's storage is missing")?;
                super::object::with_contents(&old, &contents).ok_or("an object's storage can't be read")?
            }
            None => super::object::chemdraw(&contents).ok_or("an object's storage can't be made")?,
        };
        let picture = format!("media/dotany-{pic_sum:016x}.png");
        let embedding = format!("embeddings/dotany-{sum:016x}{suffix}.bin");
        for (part, bytes) in [(&picture, png), (&embedding, storage)] {
            let full = format!("word/{part}");
            if package::read_part(&self.docx.bytes, &full).is_none() {
                self.set(&full, bytes);
            }
        }
        self.content_type_default("png", "image/png")?;
        // an override, as a package may give .bin to its printer settings
        self.content_type_override(
            &format!("word/{embedding}"),
            "application/vnd.openxmlformats-officedocument.oleObject",
        )?;
        let preview = self
            .add_relationship("http://schemas.openxmlformats.org/officeDocument/2006/relationships/image", &picture)?;
        let ole = self.add_relationship(
            "http://schemas.openxmlformats.org/officeDocument/2006/relationships/oleObject",
            &embedding,
        )?;
        match base {
            Some(raw) => {
                super::object::remade(raw, &preview, &ole, w, h).ok_or_else(|| "an object can't be replaced".into())
            }
            None => Ok(super::object::fresh(&preview, &ole, w, h, sum.wrapping_add(k))),
        }
    }

    fn finish(self) -> Result<(Vec<u8>, bool), String> {
        if self.changed.is_empty() {
            return Ok((self.docx.bytes.clone(), false));
        }
        Ok((package::rewrite(&self.docx.bytes, &self.changed)?, true))
    }
}

fn each_para(blocks: &[Block], f: &mut dyn FnMut(&Para)) {
    for b in blocks {
        match b {
            Block::Para(p) => f(p),
            Block::Table { rows, .. } => cell_paras(rows, f),
            _ => {}
        }
    }
}

fn cell_paras(rows: &[Row], f: &mut dyn FnMut(&Para)) {
    for c in rows.iter().flat_map(|r| r.cells.iter()) {
        c.paras.iter().for_each(&mut *f);
        for t in &c.tables {
            cell_paras(&t.rows, f);
        }
    }
}

/// A new list's nine levels. `note`: marked as the article view marks one, in its softer ink and with its smaller step.
fn abstract_list(id: u32, kind: &str, start: u32, note: bool) -> String {
    let mut levels = String::new();
    for l in 0..9u32 {
        if note {
            let left = 360 * (l + 1);
            let (fmt, text, hang, look) = if kind == "bullet" {
                let look = "<w:rFonts w:ascii=\"Segoe UI Symbol\" w:hAnsi=\"Segoe UI Symbol\"/><w:color w:val=\"75716B\"/><w:sz w:val=\"20\"/>";
                ("bullet", "▪".to_string(), 300, look)
            } else {
                ("decimal", format!("%{}.", l + 1), 360, "<w:color w:val=\"75716B\"/>")
            };
            levels.push_str(&format!("<w:lvl w:ilvl=\"{l}\"><w:start w:val=\"{start}\"/><w:numFmt w:val=\"{fmt}\"/><w:lvlText w:val=\"{text}\"/><w:lvlJc w:val=\"left\"/><w:pPr><w:ind w:left=\"{left}\" w:hanging=\"{hang}\"/></w:pPr><w:rPr>{look}</w:rPr></w:lvl>"));
            continue;
        }
        let (fmt, text) = if kind == "bullet" {
            ("bullet".to_string(), ["•", "◦", "▪"][(l % 3) as usize].to_string())
        } else {
            (["decimal", "lowerLetter", "lowerRoman"][(l % 3) as usize].to_string(), format!("%{}.", l + 1))
        };
        levels.push_str(&format!("<w:lvl w:ilvl=\"{l}\"><w:start w:val=\"{start}\"/><w:numFmt w:val=\"{fmt}\"/><w:lvlText w:val=\"{text}\"/><w:lvlJc w:val=\"left\"/><w:pPr><w:ind w:left=\"{}\" w:hanging=\"360\"/></w:pPr></w:lvl>", 720 * (l + 1)));
    }
    format!(
        "<w:abstractNum w:abstractNumId=\"{id}\"><w:multiLevelType w:val=\"hybridMultilevel\"/>{levels}</w:abstractNum>"
    )
}

fn base64_decode(s: &str) -> Option<Vec<u8>> {
    let mut out = Vec::with_capacity(s.len() * 3 / 4);
    let (mut buf, mut bits) = (0u32, 0u32);
    for c in s.bytes() {
        let v = match c {
            b'A'..=b'Z' => c - b'A',
            b'a'..=b'z' => c - b'a' + 26,
            b'0'..=b'9' => c - b'0' + 52,
            b'+' | b'-' => 62,
            b'/' | b'_' => 63,
            b'=' | b'\n' | b'\r' => continue,
            _ => return None,
        };
        buf = (buf << 6) | v as u32;
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            out.push((buf >> bits) as u8);
            buf &= (1 << bits) - 1;
        }
    }
    Some(out)
}

/// A picture pasted into the page: its bytes and its type, from a base64 data URL.
pub fn data_url(src: &str) -> Option<(Vec<u8>, String)> {
    let (head, data) = src.strip_prefix("data:")?.split_once(',')?;
    let mut kinds = head.split(';');
    let mime = kinds.next()?.to_ascii_lowercase();
    if !kinds.any(|k| k.eq_ignore_ascii_case("base64")) {
        return None;
    }
    Some((base64_decode(data)?, mime))
}

fn picture_bytes(src: &str, base_dir: Option<&Path>) -> Option<(Vec<u8>, String)> {
    if src.starts_with("data:") {
        let (bytes, mime) = data_url(src)?;
        let ext = match mime.as_str() {
            "image/jpeg" => "jpg",
            "image/gif" => "gif",
            "image/png" => "png",
            _ => return None,
        };
        return Some((bytes, ext.to_string()));
    }
    let path = Path::new(src);
    let full = if path.is_absolute() { path.to_path_buf() } else { base_dir?.join(path) };
    // a link to a picture beside the Markdown spells spaces and brackets as %20, %28… (Word to Markdown writes them so)
    let full = if full.exists() || !src.contains('%') {
        full
    } else {
        let plain = crate::beside::unlink(src);
        let path = Path::new(&plain);
        if path.is_absolute() { path.to_path_buf() } else { base_dir?.join(path) }
    };
    let ext = full.extension()?.to_string_lossy().to_lowercase();
    if !["png", "jpg", "jpeg", "gif"].contains(&ext.as_str()) {
        return None;
    }
    Some((std::fs::read(full).ok()?, ext))
}

// ---------- a new document ----------

pub fn blank_package() -> Result<Vec<u8>, String> {
    blank_package_in(&Font::default())
}

/// The package of a blank document whose body text is set in `font` (`docx::blank_in`); a font it doesn't name is the
/// usual one.
pub(crate) fn blank_package_in(font: &Font) -> Result<Vec<u8>, String> {
    let latin = xml::escape_attr(font.latin.as_deref().unwrap_or("Calibri"));
    let east = xml::escape_attr(font.east.as_deref().unwrap_or("Microsoft YaHei"));
    let chosen = match (&font.latin, &font.east) {
        (Some(_), Some(_)) => Some("both"),
        (Some(_), None) => Some("latin"),
        (None, Some(_)) => Some("east"),
        (None, None) => None,
    };
    let (settings_type, settings_rel) = match chosen {
        Some(_) => (
            "<Override PartName=\"/word/settings.xml\" ContentType=\"application/vnd.openxmlformats-officedocument.wordprocessingml.settings+xml\"/>",
            "<Relationship Id=\"rId2\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/settings\" Target=\"settings.xml\"/>",
        ),
        None => ("", ""),
    };
    let head = "<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>\n";
    let types = format!(
        "{head}<Types xmlns=\"http://schemas.openxmlformats.org/package/2006/content-types\"><Default Extension=\"rels\" ContentType=\"application/vnd.openxmlformats-package.relationships+xml\"/><Default Extension=\"xml\" ContentType=\"application/xml\"/><Override PartName=\"/word/document.xml\" ContentType=\"application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml\"/><Override PartName=\"/word/styles.xml\" ContentType=\"application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml\"/>{settings_type}</Types>"
    );
    let rels = format!(
        "{head}<Relationships xmlns=\"http://schemas.openxmlformats.org/package/2006/relationships\"><Relationship Id=\"rId1\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument\" Target=\"word/document.xml\"/></Relationships>"
    );
    let doc_rels = format!(
        "{head}<Relationships xmlns=\"http://schemas.openxmlformats.org/package/2006/relationships\"><Relationship Id=\"rId1\" Type=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles\" Target=\"styles.xml\"/>{settings_rel}</Relationships>"
    );
    let document = format!(
        "{head}<w:document xmlns:w=\"{WML}\" xmlns:r=\"http://schemas.openxmlformats.org/officeDocument/2006/relationships\"><w:body><w:p/><w:sectPr><w:pgSz w:w=\"11906\" w:h=\"16838\"/><w:pgMar w:top=\"1440\" w:right=\"1440\" w:bottom=\"1440\" w:left=\"1440\" w:header=\"708\" w:footer=\"708\" w:gutter=\"0\"/></w:sectPr></w:body></w:document>"
    );
    let heading = |level: u32, sz: u32| {
        format!(
            "<w:style w:type=\"paragraph\" w:styleId=\"Heading{level}\"><w:name w:val=\"heading {level}\"/><w:basedOn w:val=\"Normal\"/><w:next w:val=\"Normal\"/><w:qFormat/><w:pPr><w:keepNext/><w:spacing w:before=\"240\" w:after=\"120\"/><w:outlineLvl w:val=\"{}\"/></w:pPr><w:rPr><w:b/><w:sz w:val=\"{sz}\"/></w:rPr></w:style>",
            level - 1
        )
    };
    // The East Asian font is in the Normal style as well: Word passes over the one in the document defaults when they
    // give no East Asian language, and sets Chinese text in a font of its own choice.
    let styles = format!(
        "{head}<w:styles xmlns:w=\"{WML}\"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii=\"{latin}\" w:hAnsi=\"{latin}\" w:eastAsia=\"{east}\" w:cs=\"{latin}\"/><w:sz w:val=\"24\"/><w:szCs w:val=\"24\"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:after=\"160\" w:line=\"276\" w:lineRule=\"auto\"/></w:pPr></w:pPrDefault></w:docDefaults><w:style w:type=\"paragraph\" w:default=\"1\" w:styleId=\"Normal\"><w:name w:val=\"Normal\"/><w:qFormat/><w:rPr><w:rFonts w:eastAsia=\"{east}\"/></w:rPr></w:style>{}{}{}</w:styles>",
        heading(1, 48),
        heading(2, 32),
        heading(3, 26)
    );
    let mut parts = vec![
        ("[Content_Types].xml", types.into_bytes()),
        ("_rels/.rels", rels.into_bytes()),
        ("word/document.xml", document.into_bytes()),
        ("word/_rels/document.xml.rels", doc_rels.into_bytes()),
        ("word/styles.xml", styles.into_bytes()),
    ];
    if let Some(which) = chosen {
        let settings = format!(
            "{head}<w:settings xmlns:w=\"{WML}\"><w:docVars><w:docVar w:name=\"{BODY_FONT_DRAWN}\" w:val=\"{which}\"/></w:docVars></w:settings>"
        );
        parts.push(("word/settings.xml", settings.into_bytes()));
    }
    package::create(&parts)
}

/// The package of a new document made from a note: a blank one with the article view's type in its styles.
pub(crate) fn note_package() -> Result<Vec<u8>, String> {
    let blank = blank_package()?;
    let styles =
        package::read_part(&blank, "word/styles.xml").and_then(|b| String::from_utf8(b).ok()).ok_or("styles")?;
    let from = styles.find("<w:style w:type=\"paragraph\" w:styleId=\"Heading1\"").ok_or("styles")?;
    let mut out = styles[..from].replacen(
        "<w:spacing w:after=\"160\" w:line=\"276\" w:lineRule=\"auto\"/>",
        "<w:spacing w:after=\"204\" w:line=\"312\" w:lineRule=\"auto\"/>",
        1,
    );
    // size, space above and below, line
    let headings = [
        (56, 60, 250, 240),
        (37, 360, 140, 260),
        (28, 220, 90, 260),
        (26, 220, 90, 260),
        (24, 220, 90, 260),
        (24, 220, 90, 260),
    ];
    for (k, (sz, before, after, line)) in headings.iter().enumerate() {
        let level = k + 1;
        out.push_str(&format!("<w:style w:type=\"paragraph\" w:styleId=\"Heading{level}\"><w:name w:val=\"heading {level}\"/><w:basedOn w:val=\"Normal\"/><w:next w:val=\"Normal\"/><w:qFormat/><w:pPr><w:keepNext/><w:spacing w:before=\"{before}\" w:after=\"{after}\" w:line=\"{line}\" w:lineRule=\"auto\"/><w:outlineLvl w:val=\"{k}\"/></w:pPr><w:rPr><w:b/><w:sz w:val=\"{sz}\"/></w:rPr></w:style>"));
    }
    out.push_str("<w:style w:type=\"character\" w:styleId=\"Hyperlink\"><w:name w:val=\"Hyperlink\"/><w:uiPriority w:val=\"99\"/><w:unhideWhenUsed/><w:rPr><w:u w:val=\"single\" w:color=\"75716B\"/></w:rPr></w:style></w:styles>");
    package::rewrite(&blank, &BTreeMap::from([("word/styles.xml".to_string(), out.into_bytes())]))
}

#[allow(unused)]
fn _node_kinds(_: &El, _: &Node) {}
