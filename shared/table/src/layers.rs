//! A sheet as Sheets' page receives it from the readers in this crate: its cells, and the layers on top of them (styles,
//! sizes, hidden rows and columns, merges, panes, links, notes, validations, conditional formats, pictures and charts,
//! print settings). JSON has no sets or maps keyed by numbers, so:
//! - `widths`, `rowH`, `rowSty`, `colSty`, `rowLevel`, `colLevel` are objects keyed by the index as text (`{"3": 80}`);
//! - `rowHidden`, `colHidden`, `rowCollapsed`, `colCollapsed` are arrays of indices;
//! - `links` and `notes` are objects keyed by `"r,c"`;
//! - `sty` is an array of rows, each an array of style ids (0, the default style, where a cell has none of its own).
//!
//! Every layer is left out when the sheet has nothing in it.

use serde_json::{Map, Value, json};
use std::collections::{BTreeMap, BTreeSet};

#[derive(Default)]
pub struct Sheet {
    pub name: String,
    pub rows: Vec<Vec<Value>>,
    pub sty: Vec<Vec<usize>>,
    pub widths: BTreeMap<u32, f64>,
    pub row_h: BTreeMap<u32, f64>,
    pub row_sty: BTreeMap<u32, usize>,
    pub col_sty: BTreeMap<u32, usize>,
    pub row_hidden: BTreeSet<u32>,
    pub col_hidden: BTreeSet<u32>,
    pub row_level: BTreeMap<u32, u8>,
    pub col_level: BTreeMap<u32, u8>,
    pub row_collapsed: BTreeSet<u32>,
    pub col_collapsed: BTreeSet<u32>,
    pub merges: Vec<(u32, u32, u32, u32)>,
    pub links: Map<String, Value>,
    pub notes: Map<String, Value>,
    pub dv: Vec<Value>,
    pub cf: Vec<Value>,
    pub objs: Vec<Value>,
    /// Anything else, as it goes to the page: `freeze`, `grid`, `tab`, `hidden`, `print`, `defW`, `defH`.
    pub more: Map<String, Value>,
}

/// Cells beyond these aren't kept: a row or column index past Excel's own limits is a damaged file.
pub const MAX_ROW: u32 = 1_048_576;
pub const MAX_COL: u32 = 16_384;

fn round1(x: f64) -> f64 {
    (x * 10.0).round() / 10.0
}

pub fn key(r: u32, c: u32) -> String {
    format!("{r},{c}")
}

pub fn rect(r: u32, c: u32, r2: u32, c2: u32) -> Value {
    json!({ "r": r, "c": c, "r2": r2, "c2": c2 })
}

impl Sheet {
    pub fn new(name: &str) -> Self {
        Sheet { name: name.to_string(), ..Default::default() }
    }

    pub fn put(&mut self, r: u32, c: u32, v: Value) {
        if r >= MAX_ROW || c >= MAX_COL {
            return;
        }
        let (r, c) = (r as usize, c as usize);
        if self.rows.len() <= r {
            self.rows.resize(r + 1, Vec::new());
        }
        let row = &mut self.rows[r];
        if row.len() <= c {
            row.resize(c + 1, Value::Null);
        }
        row[c] = v;
    }

    pub fn get(&self, r: u32, c: u32) -> Option<&Value> {
        self.rows.get(r as usize).and_then(|row| row.get(c as usize)).filter(|v| !v.is_null())
    }

    pub fn style(&mut self, r: u32, c: u32, id: usize) {
        if r >= MAX_ROW
            || c >= MAX_COL
            || (id == 0 && self.sty.get(r as usize).is_none_or(|row| row.len() <= c as usize))
        {
            return;
        }
        let (r, c) = (r as usize, c as usize);
        if self.sty.len() <= r {
            self.sty.resize(r + 1, Vec::new());
        }
        let row = &mut self.sty[r];
        if row.len() <= c {
            row.resize(c + 1, 0);
        }
        row[c] = id;
    }

    /// The layers alone, into a sheet object that already has its name and rows (XLS: calamine's cells).
    pub fn layers_into(&self, o: &mut Map<String, Value>) {
        let nums =
            |m: &BTreeMap<u32, f64>| Value::Object(m.iter().map(|(k, v)| (k.to_string(), json!(round1(*v)))).collect());
        let ids = |m: &BTreeMap<u32, usize>| Value::Object(m.iter().map(|(k, v)| (k.to_string(), json!(v))).collect());
        let lv = |m: &BTreeMap<u32, u8>| Value::Object(m.iter().map(|(k, v)| (k.to_string(), json!(v))).collect());
        let set = |s: &BTreeSet<u32>| Value::Array(s.iter().map(|x| json!(x)).collect());
        if self.sty.iter().any(|r| r.iter().any(|x| *x != 0)) {
            let mut sty = self.sty.clone();
            for r in sty.iter_mut() {
                while r.last() == Some(&0) {
                    r.pop();
                }
            }
            while sty.last().is_some_and(|r| r.is_empty()) {
                sty.pop();
            }
            o.insert("sty".into(), json!(sty));
        }
        let mut add = |k: &str, v: Value, empty: bool| {
            if !empty {
                o.insert(k.into(), v);
            }
        };
        add("widths", nums(&self.widths), self.widths.is_empty());
        add("rowH", nums(&self.row_h), self.row_h.is_empty());
        add("rowSty", ids(&self.row_sty), self.row_sty.is_empty());
        add("colSty", ids(&self.col_sty), self.col_sty.is_empty());
        add("rowHidden", set(&self.row_hidden), self.row_hidden.is_empty());
        add("colHidden", set(&self.col_hidden), self.col_hidden.is_empty());
        add("rowLevel", lv(&self.row_level), self.row_level.is_empty());
        add("colLevel", lv(&self.col_level), self.col_level.is_empty());
        add("rowCollapsed", set(&self.row_collapsed), self.row_collapsed.is_empty());
        add("colCollapsed", set(&self.col_collapsed), self.col_collapsed.is_empty());
        add(
            "merges",
            Value::Array(self.merges.iter().map(|m| rect(m.0, m.1, m.2, m.3)).collect()),
            self.merges.is_empty(),
        );
        add("links", Value::Object(self.links.clone()), self.links.is_empty());
        add("notes", Value::Object(self.notes.clone()), self.notes.is_empty());
        add("dv", Value::Array(self.dv.clone()), self.dv.is_empty());
        add("cf", Value::Array(self.cf.clone()), self.cf.is_empty());
        add("objs", Value::Array(self.objs.clone()), self.objs.is_empty());
        for (k, v) in &self.more {
            o.insert(k.clone(), v.clone());
        }
    }

    pub fn to_value(&self) -> Value {
        let mut o = Map::new();
        o.insert("name".into(), json!(self.name));
        o.insert("rows".into(), json!(self.rows));
        self.layers_into(&mut o);
        Value::Object(o)
    }

    pub fn col_px(&self, c: u32) -> f64 {
        if self.col_hidden.contains(&c) {
            return 0.0;
        }
        self.widths.get(&c).copied().or_else(|| self.more.get("defW").and_then(Value::as_f64)).unwrap_or(64.0)
    }

    pub fn row_px(&self, r: u32) -> f64 {
        if self.row_hidden.contains(&r) {
            return 0.0;
        }
        self.row_h.get(&r).copied().or_else(|| self.more.get("defH").and_then(Value::as_f64)).unwrap_or(20.0)
    }

    /// The cell and offset (px) where something `w` by `h` px starting at cell `r`,`c` plus `dx`,`dy` ends.
    pub fn end_of(&self, r: u32, c: u32, dx: f64, dy: f64, w: f64, h: f64) -> Value {
        let (mut c2, mut x) = (c, dx + w);
        while c2 < MAX_COL - 1 && x > self.col_px(c2) && self.col_px(c2) >= 0.0 {
            x -= self.col_px(c2);
            c2 += 1;
            if c2 - c > 2000 {
                break;
            }
        }
        let (mut r2, mut y) = (r, dy + h);
        while r2 < MAX_ROW - 1 && y > self.row_px(r2) {
            y -= self.row_px(r2);
            r2 += 1;
            if r2 - r > 20000 {
                break;
            }
        }
        json!({ "r": r2, "c": c2, "dx": round1(x), "dy": round1(y) })
    }

    /// The size (px) of what runs from `from` to `to` (each `{ r, c, dx, dy }`).
    pub fn size_of(&self, from: &Value, to: &Value) -> (f64, f64) {
        let g = |v: &Value, k: &str| v[k].as_f64().unwrap_or(0.0);
        let (r, c, r2, c2) = (g(from, "r") as u32, g(from, "c") as u32, g(to, "r") as u32, g(to, "c") as u32);
        let w: f64 = (c..c2.min(c + 2000)).map(|k| self.col_px(k)).sum::<f64>() - g(from, "dx") + g(to, "dx");
        let h: f64 = (r..r2.min(r + 20000)).map(|k| self.row_px(k)).sum::<f64>() - g(from, "dy") + g(to, "dy");
        (round1(w.max(0.0)), round1(h.max(0.0)))
    }

    /// Whether the sheet holds nothing at all.
    pub fn is_blank(&self) -> bool {
        self.rows.iter().all(|r| r.iter().all(|v| v.is_null() || v.as_str().is_some_and(|s| s.trim().is_empty())))
            && self.objs.is_empty()
    }
}

/// A note as the page keeps one.
pub fn note(who: &str, text: &str) -> Value {
    json!({ "who": who, "time": "", "text": text, "replies": [] })
}

/// A number cell; `fmt` from its number format.
pub fn number(n: f64, code: Option<&str>) -> Value {
    let fmt = code.map(crate::style::fmt_of).unwrap_or("");
    if fmt.is_empty() { json!({ "n": n }) } else { json!({ "n": n, "fmt": fmt }) }
}

/// Sheet names made unique, as a workbook needs them: "Sheet1", "Sheet1 (2)"; none empty, none over 31 characters, none
/// with the characters Excel refuses in one.
pub fn unique_names(sheets: &mut [Sheet]) {
    let mut seen: BTreeSet<String> = BTreeSet::new();
    for (i, s) in sheets.iter_mut().enumerate() {
        let clean: String = s
            .name
            .chars()
            .filter(|c| !matches!(c, ':' | '\\' | '/' | '?' | '*' | '[' | ']'))
            .collect::<String>()
            .trim()
            .trim_matches('\'')
            .chars()
            .take(31)
            .collect();
        let base = if clean.is_empty() { format!("Sheet{}", i + 1) } else { clean };
        let mut name = base.clone();
        let mut n = 2;
        while seen.contains(&name.to_lowercase()) {
            let tail = format!(" ({n})");
            name = format!("{}{tail}", base.chars().take(31 - tail.chars().count()).collect::<String>());
            n += 1;
        }
        seen.insert(name.to_lowercase());
        s.name = name;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn layers_are_left_out_when_empty() {
        let mut s = Sheet::new("A");
        s.put(1, 2, json!("x"));
        s.style(5, 5, 0);
        assert_eq!(s.to_value(), json!({ "name": "A", "rows": [[], [null, null, "x"]] }));
        s.style(1, 2, 3);
        s.widths.insert(2, 80.04);
        s.row_hidden.insert(4);
        s.merges.push((0, 0, 1, 1));
        s.links.insert(key(1, 2), json!({ "url": "https://example.com" }));
        let v = s.to_value();
        assert_eq!(v["sty"], json!([[], [0, 0, 3]]));
        assert_eq!(v["widths"], json!({ "2": 80.0 }));
        assert_eq!(v["rowHidden"], json!([4]));
        assert_eq!(v["merges"], json!([{ "r": 0, "c": 0, "r2": 1, "c2": 1 }]));
        assert_eq!(v["links"]["1,2"]["url"], "https://example.com");
    }

    #[test]
    fn names_are_made_unique() {
        let mut v = vec![Sheet::new("Data"), Sheet::new("data"), Sheet::new(""), Sheet::new("a/b")];
        unique_names(&mut v);
        let n: Vec<&str> = v.iter().map(|s| s.name.as_str()).collect();
        assert_eq!(n, ["Data", "data (2)", "Sheet3", "ab"]);
    }
}
