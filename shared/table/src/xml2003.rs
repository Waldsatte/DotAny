//! Excel 2003 XML Spreadsheet (`<Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet">`), the XML that Excel
//! 2002 and 2003 save and that many systems still export, often under an `.xls` name. Read whole into the page's cells
//! and layers: styles (fonts, fills, borders, alignment, number formats, each with its parent), column widths and row
//! heights, hidden rows and columns, merged cells, formulas (written in R1C1, rewritten in A1), links, comments, frozen
//! panes, gridlines, hidden sheets, tab colours, list validations, conditional formats, named ranges and page setup.

use crate::layers::{Sheet, key, note, number, rect, unique_names};
use crate::markup::{Node, decode_doc, tree};
use crate::r1c1;
use crate::style::{
    BOTTOM, Edge, LEFT, PALETTE, RIGHT, Style, Styles, TOP, apply_css, css_color, css_decls, hex, named_numfmt,
};
use serde_json::{Map, Value, json};
use std::collections::HashMap;

const NS: &str = "urn:schemas-microsoft-com:office:spreadsheet";

/// Whether these bytes are an Excel 2003 XML workbook.
pub fn looks(bytes: &[u8]) -> bool {
    let head = decode_doc(&bytes[..bytes.len().min(8192)]);
    let head = head.trim_start_matches('\u{feff}').trim_start();
    head.starts_with('<')
        && (head.contains("progid=\"Excel.Sheet\"") || head.contains(NS))
        && head.contains("Workbook")
        && !head.to_ascii_lowercase().contains("<html")
}

fn yes(v: Option<&str>) -> bool {
    matches!(v.map(str::trim), Some("1" | "true" | "True" | "-1"))
}

fn num(v: Option<&str>) -> Option<f64> {
    v.and_then(|s| s.trim().parse::<f64>().ok()).filter(|x| x.is_finite())
}

fn edge_of(b: &Node) -> Option<Edge> {
    let line = b.attr("linestyle").unwrap_or("Continuous");
    let weight = num(b.attr("weight")).unwrap_or(1.0) as i32;
    let style = match (line, weight) {
        ("None", _) => return None,
        ("Continuous", 0) => "hair",
        ("Continuous", 1) => "thin",
        ("Continuous", 2) => "medium",
        ("Continuous", _) => "thick",
        ("Dash", w) if w >= 2 => "mediumDashed",
        ("Dash", _) => "dashed",
        ("Dot", _) => "dotted",
        ("Double", _) => "double",
        ("DashDot", w) if w >= 2 => "mediumDashDot",
        ("DashDot", _) => "dashDot",
        ("DashDotDot", w) if w >= 2 => "mediumDashDotDot",
        ("DashDotDot", _) => "dashDotDot",
        ("SlantDashDot", _) => "slantDashDot",
        _ => "thin",
    };
    Some(Edge { style: style.into(), color: b.attr("color").and_then(css_color).or(Some("#000000".into())) })
}

/// One `<Style>` element's own settings, without its parent's.
fn own_style(n: &Node) -> Style {
    let mut s = Style::default();
    if let Some(f) = n.kid("font") {
        if let Some(name) = f.attr("fontname") {
            s.font = Some(name.to_string());
        }
        s.sz = num(f.attr("size"));
        if f.attr("bold").is_some() {
            s.b = Some(yes(f.attr("bold")));
        }
        if f.attr("italic").is_some() {
            s.i = Some(yes(f.attr("italic")));
        }
        if f.attr("strikethrough").is_some() {
            s.s = Some(yes(f.attr("strikethrough")));
        }
        if let Some(u) = f.attr("underline") {
            s.u = Some(
                match u {
                    "Single" | "SingleAccounting" => "single",
                    "Double" | "DoubleAccounting" => "double",
                    _ => "",
                }
                .into(),
            );
        }
        if let Some(c) = f.attr("color").and_then(css_color) {
            s.color = Some(c);
        }
    }
    if let Some(i) = n.kid("interior") {
        let pattern = i.attr("pattern").unwrap_or("Solid");
        s.fill = Some(if pattern == "None" { None } else { i.attr("color").and_then(css_color) });
        if pattern != "None" && pattern != "Solid" {
            // a pattern paints its own colour over the cell colour; the cell colour is what most of it shows
            if s.fill.as_ref().is_none_or(|f| f.is_none()) {
                s.fill = Some(i.attr("patterncolor").and_then(css_color));
            }
        }
    }
    if let Some(a) = n.kid("alignment") {
        if let Some(h) = a.attr("horizontal") {
            s.h = Some(
                match h {
                    "Left" => "left",
                    "Center" => "center",
                    "Right" => "right",
                    "Fill" => "fill",
                    "Justify" => "justify",
                    "CenterAcrossSelection" => "centerContinuous",
                    "Distributed" | "JustifyDistributed" => "distributed",
                    _ => "general",
                }
                .into(),
            );
        }
        if let Some(v) = a.attr("vertical") {
            let v = match v {
                "Top" => Some("top"),
                "Center" => Some("center"),
                "Bottom" => Some("bottom"),
                "Justify" => Some("justify"),
                "Distributed" | "JustifyDistributed" => Some("distributed"),
                _ => None,
            };
            if let Some(v) = v {
                s.v = Some(v.into());
            }
        }
        if a.attr("wraptext").is_some() {
            s.wrap = Some(yes(a.attr("wraptext")));
        }
        if let Some(r) = num(a.attr("rotate")) {
            let r = r as i32;
            s.rot = Some(if r < 0 { 90 - r } else { r });
        }
        if yes(a.attr("verticaltext")) {
            s.rot = Some(255);
        }
        if let Some(i) = num(a.attr("indent")) {
            s.indent = Some(i.max(0.0) as u32);
        }
    }
    if let Some(b) = n.kid("borders") {
        for e in b.kids_named("border") {
            let k = match e.attr("position") {
                Some("Top") => TOP,
                Some("Bottom") => BOTTOM,
                Some("Left") => LEFT,
                Some("Right") => RIGHT,
                _ => continue,
            };
            s.border[k] = Some(edge_of(e));
        }
    }
    if let Some(f) = n.kid("numberformat").and_then(|f| f.attr("format")) {
        s.num_fmt = Some(named_numfmt(f));
    }
    s
}

/// Every style by its ss:ID, resolved through its parents, over the default style.
fn styles_of(root: &Node) -> (Style, HashMap<String, Style>) {
    let mut own: HashMap<String, (Style, Option<String>)> = HashMap::new();
    if let Some(styles) = root.find("styles") {
        for st in styles.kids_named("style") {
            if let Some(id) = st.attr("id") {
                own.insert(id.to_string(), (own_style(st), st.attr("parent").map(str::to_string)));
            }
        }
    }
    let mut base = Style { font: Some("宋体".into()), sz: Some(12.0), ..Default::default() };
    if let Some((d, _)) = own.get("Default") {
        base.merge(d);
    }
    let mut resolved = HashMap::new();
    for id in own.keys() {
        let mut chain = Vec::new();
        let mut at = Some(id.clone());
        while let Some(a) = at {
            if chain.contains(&a) || chain.len() > 16 {
                break;
            }
            at = own.get(&a).and_then(|(_, p)| p.clone());
            chain.push(a);
        }
        let mut s = base.clone();
        for a in chain.iter().rev() {
            if a != "Default" {
                if let Some((o, _)) = own.get(a) {
                    s.merge(o);
                }
            }
        }
        resolved.insert(id.clone(), s);
    }
    (base, resolved)
}

/// A conditional format's CSS (`color:#9C0006;background:#FFC7CE;font-weight:700`) as a style object.
fn css_style(css: &str) -> Value {
    let mut s = Style::default();
    for (p, v) in css_decls(css) {
        apply_css(&mut s, &p, &v);
    }
    s.to_value()
}

fn ranges_value(text: &str) -> Value {
    Value::Array(r1c1::ranges(text, 1, 1).into_iter().map(|(r, c, r2, c2)| rect(r, c, r2, c2)).collect())
}

/// A validation's or conditional format's formula, for the first cell of its ranges, in A1 without its `=`.
fn formula_at(text: &str, ranges: &Value) -> String {
    let r = ranges[0]["r"].as_u64().unwrap_or(0) as u32 + 1;
    let c = ranges[0]["c"].as_u64().unwrap_or(0) as u32 + 1;
    let f = r1c1::formula(&format!("={}", text.trim_start_matches('=')), r, c);
    f.trim_start_matches('=').to_string()
}

/// `x:WorksheetOptions` (Excel 2003 XML, and Excel's web pages, which carry the same XML in a comment): panes,
/// gridlines, the sheet's visibility, its tab colour and page setup.
pub(crate) fn worksheet_options(o: &Node, sheet: &mut Sheet, palette: &[u32; 64]) {
    if o.kid("freezepanes").is_some() || o.kid("frozennosplit").is_some() {
        let r = o.kid_text("splithorizontal").and_then(|t| t.parse::<u32>().ok()).unwrap_or(0);
        let c = o.kid_text("splitvertical").and_then(|t| t.parse::<u32>().ok()).unwrap_or(0);
        if r > 0 || c > 0 {
            sheet.more.insert("freeze".into(), json!({ "r": r, "c": c }));
        }
    }
    if o.kid("donotdisplaygridlines").is_some() {
        sheet.more.insert("grid".into(), json!(false));
    }
    match o.kid_text("visible").as_deref() {
        Some("SheetHidden") => {
            sheet.more.insert("hidden".into(), json!("hidden"));
        }
        Some("SheetVeryHidden") => {
            sheet.more.insert("hidden".into(), json!("veryHidden"));
        }
        _ => {}
    }
    if let Some(i) = o.kid_text("tabcolorindex").and_then(|t| t.parse::<usize>().ok()).filter(|i| *i < 64) {
        sheet.more.insert("tab".into(), json!(hex(palette[i])));
    }
    let mut print = Map::new();
    if let Some(ps) = o.kid("pagesetup") {
        if ps.kid("layout").and_then(|l| l.attr("orientation")) == Some("Landscape") {
            print.insert("landscape".into(), json!(true));
        }
        let mut m = Map::new();
        if let Some(pm) = ps.kid("pagemargins") {
            for (k, a) in [("l", "left"), ("r", "right"), ("t", "top"), ("b", "bottom")] {
                if let Some(v) = num(pm.attr(a)) {
                    m.insert(k.into(), json!(v));
                }
            }
        }
        if let Some(v) = ps.kid("header").and_then(|h| num(h.attr("margin"))) {
            m.insert("header".into(), json!(v));
        }
        if let Some(v) = ps.kid("footer").and_then(|h| num(h.attr("margin"))) {
            m.insert("footer".into(), json!(v));
        }
        if !m.is_empty() {
            print.insert("margins".into(), Value::Object(m));
        }
    }
    if o.kid("fittopage").is_some() {
        let p = o.kid("print");
        let w = p.and_then(|p| p.kid_text("fitwidth")).and_then(|t| t.parse::<u32>().ok()).unwrap_or(1);
        let h = p.and_then(|p| p.kid_text("fitheight")).and_then(|t| t.parse::<u32>().ok()).unwrap_or(1);
        if w <= 1 && h <= 1 {
            print.insert("fit".into(), json!(true));
        }
    }
    if !print.is_empty() {
        let at = sheet.more.entry("print").or_insert_with(|| json!({}));
        if let Some(obj) = at.as_object_mut() {
            obj.extend(print);
        }
    }
}

fn op_of(q: &str) -> &'static str {
    match q {
        "Between" => "between",
        "NotBetween" => "notBetween",
        "Equal" => "eq",
        "NotEqual" => "ne",
        "Greater" => "gt",
        "Less" => "lt",
        "GreaterOrEqual" => "ge",
        "LessOrEqual" => "le",
        _ => "expr",
    }
}

fn cell_value(data: &Node, code: Option<&str>) -> Value {
    let text = data.all_text();
    match data.attr("type").unwrap_or("String") {
        "Number" => match text.trim().parse::<f64>() {
            Ok(n) => number(n, code),
            Err(_) => json!(text),
        },
        "DateTime" => match crate::legacy::iso_serial(text.trim()) {
            Some(n) => json!({ "n": n, "fmt": "date" }),
            None => json!(text),
        },
        "Boolean" => json!(if yes(Some(&text)) { "TRUE" } else { "FALSE" }),
        _ => json!(text),
    }
}

fn read_sheet(ws: &Node, base_id: &dyn Fn(Option<&str>) -> (usize, Option<String>)) -> Sheet {
    let mut sheet = Sheet::new(ws.attr("name").unwrap_or(""));
    let Some(table) = ws.kid("table") else { return sheet };
    if let Some(w) = num(table.attr("defaultcolumnwidth")) {
        sheet.more.insert("defW".into(), json!((w * 4.0 / 3.0 * 10.0).round() / 10.0));
    }
    if let Some(h) = num(table.attr("defaultrowheight")) {
        sheet.more.insert("defH".into(), json!((h * 4.0 / 3.0 * 10.0).round() / 10.0));
    }
    let table_style = table.attr("styleid");
    let mut col = 0u32;
    for c in table.kids_named("column") {
        if let Some(i) = num(c.attr("index")) {
            col = (i as u32).saturating_sub(1);
        }
        let span = num(c.attr("span")).unwrap_or(0.0).max(0.0) as u32;
        for k in col..=col.saturating_add(span).min(16_383) {
            if let Some(w) = num(c.attr("width")) {
                sheet.widths.insert(k, w * 4.0 / 3.0);
            }
            if yes(c.attr("hidden")) {
                sheet.col_hidden.insert(k);
            }
            if let Some(id) = c.attr("styleid") {
                let (sid, _) = base_id(Some(id));
                if sid != 0 {
                    sheet.col_sty.insert(k, sid);
                }
            }
        }
        col = col.saturating_add(span + 1);
    }
    let mut row = 0u32;
    for r in table.kids_named("row") {
        if let Some(i) = num(r.attr("index")) {
            row = (i as u32).saturating_sub(1);
        }
        let span = num(r.attr("span")).unwrap_or(0.0).max(0.0) as u32;
        for k in row..=row.saturating_add(span).min(1_048_575) {
            if let Some(h) = num(r.attr("height")) {
                sheet.row_h.insert(k, h * 4.0 / 3.0);
            }
            if yes(r.attr("hidden")) {
                sheet.row_hidden.insert(k);
            }
            if let Some(id) = r.attr("styleid") {
                let (sid, _) = base_id(Some(id));
                if sid != 0 {
                    sheet.row_sty.insert(k, sid);
                }
            }
        }
        let mut c = 0u32;
        for cell in r.kids_named("cell") {
            if let Some(i) = num(cell.attr("index")) {
                c = (i as u32).saturating_sub(1);
            }
            let sid_attr = cell.attr("styleid").or(r.attr("styleid")).or(table_style);
            let (sid, code) = base_id(sid_attr);
            if sid != 0 {
                sheet.style(row, c, sid);
            }
            let mut v = cell.kid("data").map(|d| cell_value(d, code.as_deref())).unwrap_or(Value::Null);
            if let Some(f) = cell.attr("formula").filter(|f| !f.trim().is_empty()) {
                let fmt = v.get("fmt").cloned().unwrap_or(json!(""));
                v = json!({ "f": r1c1::formula(f, row + 1, c + 1), "c": v, "fmt": fmt });
            }
            if !v.is_null() && v.as_str() != Some("") {
                sheet.put(row, c, v);
            }
            if let Some(h) = cell.attr("href").filter(|h| !h.is_empty()) {
                let mut link = match h.strip_prefix('#') {
                    Some(loc) => json!({ "loc": loc }),
                    None => json!({ "url": h }),
                };
                if let Some(tip) = cell.attr("hrefscreentip") {
                    link["tip"] = json!(tip);
                }
                sheet.links.insert(key(row, c), link);
            }
            if let Some(cm) = cell.kid("comment") {
                let who = cm.attr("author").unwrap_or("").to_string();
                let mut text = cm.kid("data").map(|d| d.all_text()).unwrap_or_default();
                // Excel starts the note's text with its author's name in bold: "Author:\n…"
                if !who.is_empty() {
                    if let Some(rest) = text.strip_prefix(&format!("{who}:")) {
                        text = rest.trim_start_matches(['\n', '\r', ' ']).to_string();
                    }
                }
                sheet.notes.insert(key(row, c), note(&who, text.trim_end()));
            }
            let across = num(cell.attr("mergeacross")).unwrap_or(0.0).max(0.0) as u32;
            let down = num(cell.attr("mergedown")).unwrap_or(0.0).max(0.0) as u32;
            if across > 0 || down > 0 {
                sheet.merges.push((row, c, row + down, c + across));
            }
            c = c.saturating_add(across + 1);
        }
        row = row.saturating_add(span + 1);
    }
    for o in ws.kids_named("worksheetoptions") {
        worksheet_options(o, &mut sheet, &PALETTE);
    }
    for dv in ws.kids_named("datavalidation") {
        let Some(range) = dv.kid_text("range") else { continue };
        if dv.kid_text("type").as_deref() != Some("List") {
            continue;
        }
        let ranges = ranges_value(&range);
        if ranges.as_array().is_none_or(|a| a.is_empty()) {
            continue;
        }
        let value = dv.kid_text("value").unwrap_or_default();
        let (list, src) = if value.starts_with('"') {
            let inner = value.trim_matches('"').replace("\"\"", "\"");
            (json!(inner.split(',').map(str::trim).collect::<Vec<_>>()), Value::Null)
        } else {
            (Value::Null, json!(formula_at(&value, &ranges)))
        };
        sheet.dv.push(json!({ "ranges": ranges, "list": list, "src": src }));
    }
    for cf in ws.kids_named("conditionalformatting") {
        let Some(range) = cf.kid_text("range") else { continue };
        let ranges = ranges_value(&range);
        if ranges.as_array().is_none_or(|a| a.is_empty()) {
            continue;
        }
        for cond in cf.kids_named("condition") {
            let op = op_of(cond.kid_text("qualifier").as_deref().unwrap_or(""));
            let value = |k: &str| cond.kid_text(k).map(|v| formula_at(&v, &ranges));
            let style = cond.kid("format").and_then(|f| f.attr("style")).map(css_style).unwrap_or(json!({}));
            sheet.cf.push(json!({
                "ranges": ranges, "type": "hi", "op": op,
                "value": value("value1"), "value2": value("value2"), "style": style,
            }));
        }
    }
    // the sheet's own names: Print_Titles are the rows printed on every page
    if let Some(names) = ws.kid("names") {
        for n in names.kids_named("namedrange") {
            if n.attr("name") == Some("Print_Titles") {
                let refers = n.attr("refersto").unwrap_or("");
                let rows: Vec<u32> = refers
                    .split(',')
                    .flat_map(|part| {
                        let part = part.rsplit('!').next().unwrap_or(part);
                        let p: Vec<_> = part.split(':').collect();
                        let first = p.first().and_then(|r| r.trim_start_matches(['=', 'R']).parse::<u32>().ok());
                        let last = p.get(1).and_then(|r| r.trim_start_matches('R').parse::<u32>().ok()).or(first);
                        match (first, last, part.contains('C')) {
                            (Some(a), Some(b), false) => vec![a - 1, b - 1],
                            _ => vec![],
                        }
                    })
                    .collect();
                if rows.len() == 2 {
                    let at = sheet.more.entry("print").or_insert_with(|| json!({}));
                    at["titleRows"] = json!(rows);
                }
            }
        }
    }
    sheet
}

/// The workbook as the page's cells and layers: `{ sheets, names, styles }`.
pub fn workbook(bytes: &[u8]) -> Result<Value, String> {
    let text = decode_doc(bytes);
    let root = tree(&text);
    let book = root.find("workbook").ok_or("not a workbook")?;
    let (base, resolved) = styles_of(book);
    let mut styles = Styles::new(&base);
    let mut ids: HashMap<String, (usize, Option<String>)> = HashMap::new();
    for (id, s) in &resolved {
        ids.insert(id.clone(), (styles.id(s), s.num_fmt.clone()));
    }
    let default_fmt = base.num_fmt.clone();
    let base_id = |id: Option<&str>| -> (usize, Option<String>) {
        id.and_then(|i| ids.get(i).cloned()).unwrap_or((0, default_fmt.clone()))
    };
    let mut sheets: Vec<Sheet> = book.kids_named("worksheet").map(|ws| read_sheet(ws, &base_id)).collect();
    if sheets.is_empty() {
        return Err("no sheets".into());
    }
    unique_names(&mut sheets);
    // workbook names, in the page's notation; Excel's own (_FilterDatabase, Print_Area, Print_Titles) stay out
    let mut names = Vec::new();
    if let Some(ns) = book.kid("names") {
        for n in ns.kids_named("namedrange") {
            let (Some(name), Some(refers)) = (n.attr("name"), n.attr("refersto")) else { continue };
            if name.starts_with('_') || name.starts_with("Print_") || yes(n.attr("hidden")) {
                continue;
            }
            let a1 = r1c1::formula(refers, 1, 1);
            let a1 = a1.trim_start_matches('=');
            if a1.contains('!') {
                names.push(json!([name, a1]));
            }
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

    const BOOK: &str = r##"<?xml version="1.0"?>
<?mso-application progid="Excel.Sheet"?>
<Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet"
 xmlns:o="urn:schemas-microsoft-com:office:office"
 xmlns:x="urn:schemas-microsoft-com:office:excel"
 xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet"
 xmlns:html="http://www.w3.org/TR/REC-html40">
 <Styles>
  <Style ss:ID="Default" ss:Name="Normal">
   <Alignment ss:Vertical="Center"/>
   <Font ss:FontName="宋体" x:CharSet="134" ss:Size="11" ss:Color="#000000"/>
  </Style>
  <Style ss:ID="sHead" ss:Parent="sBold">
   <Interior ss:Color="#FFFF00" ss:Pattern="Solid"/>
   <Borders>
    <Border ss:Position="Bottom" ss:LineStyle="Continuous" ss:Weight="2" ss:Color="#FF0000"/>
   </Borders>
   <Alignment ss:Horizontal="Center" ss:Vertical="Center" ss:WrapText="1"/>
  </Style>
  <Style ss:ID="sBold"><Font ss:FontName="Arial" ss:Bold="1" ss:Size="12"/></Style>
  <Style ss:ID="sPct"><NumberFormat ss:Format="Percent"/></Style>
  <Style ss:ID="sDate"><NumberFormat ss:Format="Short Date"/></Style>
 </Styles>
 <Names>
  <NamedRange ss:Name="Scores" ss:RefersTo="=成绩!R2C2:R3C2"/>
  <NamedRange ss:Name="_FilterDatabase" ss:RefersTo="=成绩!R1C1:R3C3" ss:Hidden="1"/>
 </Names>
 <Worksheet ss:Name="成绩">
  <Names><NamedRange ss:Name="Print_Titles" ss:RefersTo="=成绩!R1"/></Names>
  <Table ss:ExpandedColumnCount="5" ss:ExpandedRowCount="6" x:FullColumns="1" ss:DefaultColumnWidth="54" ss:DefaultRowHeight="14.25">
   <Column ss:Width="90"/>
   <Column ss:Index="3" ss:Width="30" ss:Span="1" ss:Hidden="1"/>
   <Row ss:Height="20" ss:StyleID="sHead">
    <Cell ss:MergeAcross="1"><Data ss:Type="String">姓名与分数</Data><Comment ss:Author="Ann"><ss:Data xmlns="http://www.w3.org/TR/REC-html40"><B>Ann:</B>&#10;check <Font>this</Font></ss:Data></Comment></Cell>
    <Cell ss:Index="4" ss:HRef="https://example.com/x" ss:HRefScreenTip="tip"><Data ss:Type="String">link</Data></Cell>
   </Row>
   <Row>
    <Cell><Data ss:Type="String">张三</Data></Cell>
    <Cell><Data ss:Type="Number">90.5</Data></Cell>
    <Cell ss:StyleID="sPct"><Data ss:Type="Number">0.25</Data></Cell>
    <Cell ss:StyleID="sDate"><Data ss:Type="DateTime">2023-01-05T00:00:00.000</Data></Cell>
   </Row>
   <Row ss:Hidden="1">
    <Cell><Data ss:Type="String">李四</Data></Cell>
    <Cell><Data ss:Type="Number">70</Data></Cell>
    <Cell><Data ss:Type="Boolean">1</Data></Cell>
   </Row>
   <Row ss:Index="5">
    <Cell ss:Index="2" ss:Formula="=SUM(R[-3]C:R[-2]C)"><Data ss:Type="Number">160.5</Data></Cell>
    <Cell ss:Formula="=Sheet2!R1C1&amp;&quot;R1&quot;"><Data ss:Type="String">x</Data></Cell>
    <Cell ss:MergeDown="1"><Data ss:Type="Error">#DIV/0!</Data></Cell>
   </Row>
  </Table>
  <WorksheetOptions xmlns="urn:schemas-microsoft-com:office:excel">
   <PageSetup><Layout x:Orientation="Landscape"/><PageMargins x:Bottom="0.75" x:Left="0.7" x:Right="0.7" x:Top="0.75"/></PageSetup>
   <FitToPage/>
   <DoNotDisplayGridlines/>
   <FreezePanes/><FrozenNoSplit/><SplitHorizontal>1</SplitHorizontal><TopRowBottomPane>1</TopRowBottomPane>
   <TabColorIndex>10</TabColorIndex>
  </WorksheetOptions>
  <DataValidation xmlns="urn:schemas-microsoft-com:office:excel">
   <Range>R2C5:R10C5</Range><Type>List</Type><Value>&quot;达标,待改进&quot;</Value>
  </DataValidation>
  <DataValidation xmlns="urn:schemas-microsoft-com:office:excel">
   <Range>R2C6</Range><Type>List</Type><CellRangeList/><Value>R2C1:R3C1</Value>
  </DataValidation>
  <ConditionalFormatting xmlns="urn:schemas-microsoft-com:office:excel">
   <Range>R2C2:R3C2</Range>
   <Condition><Qualifier>Greater</Qualifier><Value1>80</Value1><Format Style='color:#9C0006;background:#FFC7CE'/></Condition>
  </ConditionalFormatting>
 </Worksheet>
 <Worksheet ss:Name="Sheet2">
  <Table><Row><Cell><Data ss:Type="Number">1</Data></Cell></Row></Table>
  <WorksheetOptions xmlns="urn:schemas-microsoft-com:office:excel"><Visible>SheetHidden</Visible></WorksheetOptions>
 </Worksheet>
</Workbook>"##;

    #[test]
    fn known_by_its_bytes() {
        assert!(looks(BOOK.as_bytes()));
        assert!(!looks(b"<html><table><tr><td>1</td></tr></table></html>"));
        assert!(!looks(b"a,b\n1,2\n"));
    }

    #[test]
    fn cells_formulas_and_layers() {
        let m = workbook(BOOK.as_bytes()).unwrap();
        let s = &m["sheets"][0];
        assert_eq!(s["name"], "成绩");
        let rows = &s["rows"];
        assert_eq!(rows[0][0], "姓名与分数");
        assert_eq!(rows[1][1], json!({ "n": 90.5 }));
        assert_eq!(rows[1][2], json!({ "n": 0.25, "fmt": "%" }));
        assert_eq!(rows[1][3], json!({ "n": 44931.0, "fmt": "date" }));
        assert_eq!(rows[2][2], "TRUE");
        assert_eq!(rows[4][1]["f"], "=SUM(B2:B3)");
        assert_eq!(rows[4][1]["c"]["n"], 160.5);
        assert_eq!(rows[4][2]["f"], "=Sheet2!$A$1&\"R1\"");
        assert_eq!(rows[4][3], "#DIV/0!");
        assert_eq!(s["merges"], json!([{ "r": 0, "c": 0, "r2": 0, "c2": 1 }, { "r": 4, "c": 3, "r2": 5, "c2": 3 }]));
        assert_eq!(s["widths"], json!({ "0": 120.0, "2": 40.0, "3": 40.0 }));
        assert_eq!(s["colHidden"], json!([2, 3]));
        assert_eq!(s["rowHidden"], json!([2]));
        assert_eq!(s["rowH"]["0"], 26.7);
        assert_eq!(s["defW"], 72.0);
        assert_eq!(s["defH"], 19.0);
        assert_eq!(s["freeze"], json!({ "r": 1, "c": 0 }));
        assert_eq!(s["grid"], false);
        assert_eq!(s["tab"], "#ff0000");
        assert_eq!(s["print"]["landscape"], true);
        assert_eq!(s["print"]["fit"], true);
        assert_eq!(s["print"]["margins"]["l"], 0.7);
        assert_eq!(s["print"]["titleRows"], json!([0, 0]));
        assert_eq!(s["links"]["0,3"], json!({ "url": "https://example.com/x", "tip": "tip" }));
        assert_eq!(s["notes"]["0,0"]["who"], "Ann");
        assert_eq!(s["notes"]["0,0"]["text"], "check this");
        assert_eq!(s["dv"][0]["list"], json!(["达标", "待改进"]));
        assert_eq!(s["dv"][0]["ranges"][0], json!({ "r": 1, "c": 4, "r2": 9, "c2": 4 }));
        assert_eq!(s["dv"][1]["src"], "$A$2:$A$3");
        assert_eq!(s["cf"][0]["op"], "gt");
        assert_eq!(s["cf"][0]["value"], "80");
        assert_eq!(s["cf"][0]["style"], json!({ "font": { "color": "#9c0006" }, "fill": "#ffc7ce" }));
        assert_eq!(m["sheets"][1]["hidden"], "hidden");
        assert_eq!(m["names"], json!([["Scores", "成绩!$B$2:$B$3"]]));

        // styles: the header row's style is its parent's bold Arial over the default, with its own fill and border
        let styles = &m["styles"];
        assert_eq!(styles[0], json!({ "font": { "name": "宋体", "sz": 11.0, "color": "#000000" }, "v": "center" }));
        let head = &styles[s["sty"][0][0].as_u64().unwrap() as usize];
        assert_eq!(head["font"], json!({ "name": "Arial", "sz": 12.0, "b": true, "color": "#000000" }));
        assert_eq!(head["fill"], "#ffff00");
        assert_eq!(head["border"]["b"], json!({ "style": "medium", "color": "#ff0000" }));
        assert_eq!((head["h"].as_str(), head["wrap"].as_bool()), (Some("center"), Some(true)));
        assert_eq!(s["rowSty"]["0"], s["sty"][0][0]);
        let pct = &styles[s["sty"][1][2].as_u64().unwrap() as usize];
        assert_eq!(pct["numFmt"], "0.00%");
    }

    #[test]
    fn damaged_is_an_error_or_what_it_has() {
        assert!(workbook(b"<Workbook xmlns=\"urn:schemas-microsoft-com:office:spreadsheet\"></Workbook>").is_err());
        let cut = &BOOK[..BOOK.find("<Row ss:Hidden").unwrap()];
        let m = workbook(cut.as_bytes()).unwrap();
        assert_eq!(m["sheets"][0]["rows"][1][0], "张三");
    }
}
