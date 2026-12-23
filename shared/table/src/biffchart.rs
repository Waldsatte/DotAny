//! A chart in an XLS (a BIFF8 chart substream, BOF type 0x20) as the page's chart model: its type (BAR, LINE, AREA,
//! PIE…, several chart groups make a combination), its series (SERIES with the AI records that say where the name,
//! values and categories are, SERIESTEXT for a name written into the chart, the series' colour), its title (a TEXT
//! linked to the chart by OBJECTLINK), where its legend is (LEGEND), data labels and gridlines. Best effort: whatever
//! isn't understood is left out.

use crate::biff::{Rec, chars, u8a, u16a};
use serde_json::{Value, json};

#[derive(Default)]
struct Series {
    name: Option<String>,
    name_ref: Option<String>,
    vals: Option<String>,
    cats: Option<String>,
    area: Option<String>,
    line: Option<String>,
    group: u16,
}

struct Group {
    icrt: u16,
    kind: &'static str,
    axis: u16,
    stacked: bool,
    // stacked as parts of each category's whole (100%)
    percent: bool,
    // a doughnut: a pie with a hole in the middle
    hole: bool,
}

fn rgb(d: &[u8]) -> String {
    format!("#{:02x}{:02x}{:02x}", u8a(d, 0), u8a(d, 1), u8a(d, 2))
}

pub(crate) fn chart(recs: &[Rec], refs: &dyn Fn(&[u8]) -> Option<String>) -> Value {
    let mut depth = 0u32;
    let mut series: Vec<Series> = Vec::new();
    let mut groups: Vec<Group> = Vec::new();
    let mut axis = 1u16;
    let mut title: Option<String> = None;
    let mut legend: Option<&str> = None;
    let mut labels = false;
    let mut grid = false;
    let mut in_series: Option<(usize, u32)> = None;
    let mut in_text: Option<(u32, bool, String)> = None;
    let mut in_df: Option<u32> = None;
    for r in recs {
        let d = r.d;
        match r.t {
            0x1033 => depth += 1,
            0x1034 => {
                depth = depth.saturating_sub(1);
                if in_series.is_some_and(|(_, at)| depth < at) {
                    in_series = None;
                }
                if in_df.is_some_and(|at| depth < at) {
                    in_df = None;
                }
                if in_text.as_ref().is_some_and(|(at, _, _)| depth < *at) {
                    let (_, is_title, text) = in_text.take().unwrap();
                    if is_title && !text.is_empty() {
                        title = Some(text);
                    }
                }
            }
            0x1003 => {
                series.push(Series::default());
                in_series = Some((series.len() - 1, depth + 1));
            }
            0x1051 => {
                if let Some((k, _)) = in_series {
                    let cce = u16a(d, 6) as usize;
                    let f = d.get(8..8 + cce).unwrap_or(&[]);
                    let at = refs(f);
                    match u8a(d, 0) {
                        0 if u8a(d, 1) == 2 => series[k].name_ref = at,
                        1 => series[k].vals = at,
                        2 => series[k].cats = at,
                        _ => {}
                    }
                }
            }
            0x100D => {
                let (text, _) = chars(d, 3, u8a(d, 2) as usize);
                if let Some((_, _, t)) = in_text.as_mut() {
                    *t = text;
                } else if let Some((k, _)) = in_series {
                    series[k].name = Some(text);
                }
            }
            0x1025 => in_text = Some((depth + 1, false, String::new())),
            0x1027 => {
                if let Some((_, is_title, _)) = in_text.as_mut() {
                    *is_title = u16a(d, 0) == 1;
                }
            }
            0x1006 => {
                if in_series.is_some() && u16a(d, 0) == 0xFFFF {
                    in_df = Some(depth + 1);
                }
            }
            0x100A => {
                if let (Some((k, _)), Some(_)) = (in_series, in_df) {
                    if u16a(d, 10) & 1 == 0 {
                        series[k].area = Some(rgb(d));
                    }
                }
            }
            0x1007 => {
                if let (Some((k, _)), Some(_)) = (in_series, in_df) {
                    if u16a(d, 8) & 1 == 0 && u16a(d, 4) != 5 {
                        series[k].line = Some(rgb(d));
                    }
                }
            }
            0x100C => {
                if in_series.is_some() && u16a(d, 0) & 0x01 != 0 {
                    labels = true;
                }
            }
            0x1045 => {
                if let Some((k, _)) = in_series {
                    series[k].group = u16a(d, 0);
                }
            }
            0x1041 => axis = u16a(d, 0) + 1,
            0x1014 => groups.push(Group {
                icrt: u16a(d, 18),
                kind: "column",
                axis,
                stacked: false,
                percent: false,
                hole: false,
            }),
            0x1017 | 0x1018 | 0x1019 | 0x101A | 0x101B | 0x103E | 0x103F | 0x1040 | 0x1035 => {
                if let Some(g) = groups.last_mut() {
                    let grbit = u16a(d, if r.t == 0x1017 { 4 } else { 0 });
                    g.kind = match r.t {
                        0x1017 if grbit & 1 != 0 => "bar",
                        0x1017 => "column",
                        0x1019 | 0x1035 => "pie",
                        0x101A | 0x103F => "area",
                        0x101B => "scatter",
                        0x103E | 0x1040 => "radar",
                        _ => "line",
                    };
                    // Bar: fStacked 0x2, f100 0x4; Line and Area: fStacked 0x1, f100 0x2
                    (g.stacked, g.percent) = match r.t {
                        0x1017 => (grbit & 2 != 0, grbit & 2 != 0 && grbit & 4 != 0),
                        0x1018 | 0x101A => (grbit & 1 != 0, grbit & 1 != 0 && grbit & 2 != 0),
                        _ => (false, false),
                    };
                    // Pie: pcDonut (the hole, in percent of the radius) after anStart
                    g.hole = r.t == 0x1019 && u16a(d, 2) > 0;
                }
            }
            0x1015 => {
                legend = Some(match u8a(d, 16) {
                    0 => "bottom",
                    2 => "top",
                    _ => "right",
                })
            }
            0x1021 => {
                if u16a(d, 0) == 1 {
                    grid = true;
                }
            }
            _ => {}
        }
    }
    let group_of = |s: &Series| groups.iter().find(|g| g.icrt == s.group).or(groups.first());
    let kinds: Vec<&str> = series.iter().filter_map(|s| group_of(s).map(|g| g.kind)).collect();
    let combo = kinds.iter().any(|k| *k != kinds[0]);
    let kind = if combo { "combo" } else { kinds.first().copied().unwrap_or("column") };
    let list: Vec<Value> = series
        .iter()
        .map(|s| {
            let g = group_of(s);
            let k = g.map(|g| g.kind).unwrap_or("column");
            let color = if k == "line" { s.line.clone().or(s.area.clone()) } else { s.area.clone().or(s.line.clone()) };
            let mut v = json!({
                "name": s.name, "ref": s.vals, "cat": s.cats, "color": color, "axis": g.map(|g| g.axis).unwrap_or(1),
            });
            if combo {
                v["type"] = json!(k);
            }
            if let Some(r) = &s.name_ref {
                v["nameRef"] = json!(r);
                if s.name.is_none() {
                    v["name"] = json!(r);
                }
            }
            v
        })
        .collect();
    let mut out = json!({
        "type": kind, "title": title, "legend": legend.unwrap_or("none"), "labels": labels, "grid": grid, "series": list,
    });
    if groups.iter().any(|g| g.stacked) {
        out["stacked"] = json!(if groups.iter().any(|g| g.percent) { "percent" } else { "stacked" });
    }
    if groups.iter().any(|g| g.hole) {
        out["hole"] = json!(true);
    }
    out
}
