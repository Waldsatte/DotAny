//! Tables: workbooks, CSV and TSV, dBase tables and SQLite databases, read as DotAny Sheets reads them (the hub's
//! converter's readers, from the dotany-table crate Sheets uses).

use crate::answer::Answer;
use crate::args::Call;
use crate::fail::{Fail, What, from_reason};
use crate::range::Pages;
use serde_json::{Value, json};
use std::path::{Path, PathBuf};

/// Rows of each sheet given at once when none are named.
pub const ROWS: u32 = 500;

fn data(file: &Path) -> Result<Value, Fail> {
    if !file.exists() {
        return Err(Fail::at(file, What::Missing));
    }
    dotany_convert::parts::table::read_data(file).map_err(|r| from_reason(file, &r))
}

fn sheets_of(v: &Value) -> Vec<Value> {
    v["sheets"].as_array().cloned().unwrap_or_default()
}

/// The sheets and rows asked for, and a note where more rows remain.
pub fn pick(v: Value, sheet: Option<&str>, rows: Option<&str>) -> Result<Value, String> {
    let mut sheets = sheets_of(&v);
    if let Some(name) = sheet {
        let names: Vec<String> = sheets.iter().filter_map(|s| s["name"].as_str().map(String::from)).collect();
        sheets.retain(|s| s["name"].as_str().is_some_and(|n| n.eq_ignore_ascii_case(name)));
        if sheets.is_empty() {
            return Err(format!("There's no sheet \u{201c}{name}\u{201d}. The sheets are {}.", names.join(", ")));
        }
    }
    let range = rows.and_then(Pages::parse);
    let mut notes = Vec::new();
    for s in &mut sheets {
        let all = s["rows"].as_array().cloned().unwrap_or_default();
        let count = all.len() as u32;
        let wanted: Vec<u32> = match &range {
            Some(r) => r.within(count),
            None => (1..=count.min(ROWS)).collect(),
        };
        let kept: Vec<Value> = wanted.iter().map(|n| all[*n as usize - 1].clone()).collect();
        s["rowCount"] = count.into();
        if range.is_none() && count > ROWS {
            notes.push(format!(
                "Rows 1\u{2013}{ROWS} of {count} shown for \u{201c}{}\u{201d}. Read on with --rows {}.",
                s["name"].as_str().unwrap_or(""),
                Pages::span(ROWS + 1, (2 * ROWS).min(count))
            ));
        }
        if range.is_some() && wanted.len() != count as usize {
            s["shownRows"] = rows.unwrap_or("").trim().into();
        }
        s["rows"] = kept.into();
    }
    let mut out = json!({ "sheets": sheets });
    let mut all_notes: Vec<String> = v["note"].as_str().map(String::from).into_iter().collect();
    all_notes.extend(notes);
    if !all_notes.is_empty() {
        out["note"] = all_notes.join(" ").into();
    }
    Ok(out)
}

pub fn read(file: &Path, call: &Call) -> Result<Answer, Fail> {
    let v = data(file)?;
    pick(v, call.get("sheet"), call.get("rows")).map(Answer::Json).map_err(|s| Fail::at(file, What::Usage(s)))
}

pub fn info(file: &Path) -> Result<Answer, Fail> {
    let v = data(file)?;
    let sheets: Vec<Value> = sheets_of(&v)
        .iter()
        .map(|s| {
            let rows = s["rows"].as_array().map_or(0, Vec::len);
            let cols = s["rows"]
                .as_array()
                .map_or(0, |r| r.iter().map(|r| r.as_array().map_or(0, Vec::len)).max().unwrap_or(0));
            let formulas = s["rows"].as_array().map_or(0, |r| {
                r.iter()
                    .flat_map(|r| r.as_array().cloned().unwrap_or_default())
                    .filter(|c| c.get("formula").is_some())
                    .count()
            });
            let mut o = json!({ "name": s["name"], "rows": rows, "columns": cols });
            if formulas > 0 {
                o["formulas"] = formulas.into();
            }
            o
        })
        .collect();
    let mut out = json!({ "format": crate::kind::ext(file), "sheets": sheets });
    if let Some(n) = v.get("note") {
        out["note"] = n.clone();
    }
    Ok(Answer::Json(out))
}

pub fn convert(file: &Path, to: &str) -> Result<Vec<PathBuf>, Fail> {
    let ext = crate::kind::ext(file);
    let same = (to == "csv" && ext == "csv") || (to == "tsv" && (ext == "tsv" || ext == "tab"));
    if same {
        let mut out = dotany_convert::parts::Outputs::new(file);
        dotany_convert::parts::table::as_utf8(file, &mut out).map_err(|r| from_reason(file, &r))?;
        return Ok(out.commit());
    }
    if !matches!(to, "xlsx" | "csv" | "tsv") || (to == "xlsx" && ext == "xlsx") {
        let can = ["xlsx", "csv", "tsv"].iter().filter(|f| **f != ext).map(|s| s.to_string()).collect();
        return Err(Fail::at(file, What::CantMake { to: to.into(), can }));
    }
    dotany_convert::convert(&[file.to_path_buf()], to, &Default::default(), |_| {})
        .map_err(|e| from_reason(&e.file, &e.reason))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn book(rows: usize) -> Value {
        let rows: Vec<Value> = (0..rows).map(|i| json!([i])).collect();
        json!({ "sheets": [{ "name": "Data", "rows": rows }, { "name": "Other", "rows": [] }] })
    }

    #[test]
    fn the_first_rows_say_how_to_read_on() {
        let v = pick(book(1200), None, None).unwrap();
        assert_eq!(v["sheets"][0]["rows"].as_array().unwrap().len(), ROWS as usize);
        assert_eq!(v["sheets"][0]["rowCount"], 1200);
        assert!(v["note"].as_str().unwrap().contains("Read on with --rows 501-1000"));
    }

    #[test]
    fn a_sheet_and_rows_by_name_and_number() {
        let v = pick(book(10), Some("data"), Some("2-3")).unwrap();
        assert_eq!(v["sheets"].as_array().unwrap().len(), 1);
        assert_eq!(v["sheets"][0]["rows"], json!([[1], [2]]));
        assert!(pick(book(1), Some("Nope"), None).unwrap_err().contains("The sheets are Data, Other."));
    }
}
