//! Cell references: column letters, and formulas written in R1C1 notation (Excel 2003 XML's `ss:Formula`, its named
//! ranges, validations and conditional formats) rewritten in the A1 notation the page writes. `R2C3` is `$C$2`,
//! `R[-1]C[2]` is relative to the cell the formula is in, `R2` and `C3` alone are whole rows and columns.

/// A column's letters from its 0-based index: 0 is A, 26 is AA.
pub fn col_name(mut c: u32) -> String {
    let mut s = Vec::new();
    loop {
        s.push(b'A' + (c % 26) as u8);
        if c < 26 {
            break;
        }
        c = c / 26 - 1;
    }
    s.reverse();
    String::from_utf8(s).unwrap()
}

#[derive(Clone, Copy, Debug, PartialEq)]
enum Part {
    Abs(i64),
    Rel(i64),
}

#[derive(Clone, Copy, Debug, PartialEq)]
enum Ref {
    Cell(Part, Part),
    Row(Part),
    Col(Part),
}

fn ident(c: char) -> bool {
    c.is_alphanumeric() || c == '_' || c == '.'
}

/// `R…` or `C…` at `i`: the reference and how many characters it takes.
fn parse_ref(s: &[char], i: usize) -> Option<(Ref, usize)> {
    let part = |j: usize| -> Option<(Option<Part>, usize)> {
        if s.get(j) == Some(&'[') {
            let end = (j..s.len()).find(|&k| s[k] == ']')?;
            let n: i64 = s[j + 1..end].iter().collect::<String>().trim().parse().ok()?;
            return Some((Some(Part::Rel(n)), end + 1 - j));
        }
        let digits = s[j..].iter().take_while(|c| c.is_ascii_digit()).count();
        if digits == 0 {
            return Some((None, 0));
        }
        let n: i64 = s[j..j + digits].iter().collect::<String>().parse().ok()?;
        Some((Some(Part::Abs(n)), digits))
    };
    let mut j = i;
    let mut row = None;
    let mut col = None;
    let (mut has_r, mut has_c) = (false, false);
    if matches!(s.get(j), Some('R' | 'r')) {
        has_r = true;
        let (p, len) = part(j + 1)?;
        row = p;
        j += 1 + len;
    }
    if matches!(s.get(j), Some('C' | 'c')) {
        has_c = true;
        let (p, len) = part(j + 1)?;
        col = p;
        j += 1 + len;
    }
    if !has_r && !has_c {
        return None;
    }
    // a function's or a name's own letters (ROUND(, COUNT, RC4X) are not a reference
    if s.get(j).is_some_and(|c| ident(*c) || *c == '(' || *c == '!') {
        return None;
    }
    let row = row.unwrap_or(Part::Rel(0));
    let col = col.unwrap_or(Part::Rel(0));
    let r = match (has_r, has_c) {
        (true, true) => Ref::Cell(row, col),
        (true, false) => Ref::Row(row),
        _ => Ref::Col(col),
    };
    Some((r, j - i))
}

fn resolve(p: Part, base: i64) -> (i64, bool) {
    match p {
        Part::Abs(n) => (n.max(1), true),
        Part::Rel(k) => ((base + k).max(1), false),
    }
}

fn row_text(p: Part, row: i64) -> String {
    let (n, abs) = resolve(p, row);
    format!("{}{n}", if abs { "$" } else { "" })
}

fn col_text(p: Part, col: i64) -> String {
    let (n, abs) = resolve(p, col);
    format!("{}{}", if abs { "$" } else { "" }, col_name((n - 1) as u32))
}

/// An R1C1 formula (`=SUM(R[-3]C:R[-1]C)`) in A1 notation, for the cell at `row`, `col` (1-based).
pub fn formula(f: &str, row: u32, col: u32) -> String {
    let s: Vec<char> = f.chars().collect();
    let (row, col) = (row as i64, col as i64);
    let mut out = String::with_capacity(f.len() + 8);
    let mut i = 0;
    while i < s.len() {
        let c = s[i];
        if c == '"' || c == '\'' {
            // text in quotes and quoted sheet names are copied as they are ("" and '' are the quote itself)
            out.push(c);
            i += 1;
            while i < s.len() {
                out.push(s[i]);
                if s[i] == c {
                    if s.get(i + 1) == Some(&c) {
                        out.push(c);
                        i += 2;
                        continue;
                    }
                    i += 1;
                    break;
                }
                i += 1;
            }
            continue;
        }
        if ident(c) {
            if let Some((r, len)) = parse_ref(&s, i) {
                let before = out.trim_end().ends_with(':');
                let after = s[i + len..].iter().find(|c| !c.is_whitespace()) == Some(&':');
                let lone = !before && !after;
                match r {
                    Ref::Cell(rp, cp) => {
                        out.push_str(&col_text(cp, col));
                        out.push_str(&row_text(rp, row));
                    }
                    Ref::Row(rp) => {
                        let t = row_text(rp, row);
                        out.push_str(&if lone { format!("{t}:{t}") } else { t });
                    }
                    Ref::Col(cp) => {
                        let t = col_text(cp, col);
                        out.push_str(&if lone { format!("{t}:{t}") } else { t });
                    }
                }
                i += len;
                continue;
            }
            // the rest of a name, a function or a number goes across as it is
            while i < s.len() && ident(s[i]) {
                out.push(s[i]);
                i += 1;
            }
            continue;
        }
        out.push(c);
        i += 1;
    }
    out
}

/// Excel's largest sheet: a whole column or row reaches its end.
pub const LAST_ROW: u32 = 1_048_575;
pub const LAST_COL: u32 = 16_383;

/// R1C1 ranges (`R2C1:R10C1,C3,R5`) as 0-based inclusive rectangles, for the cell at `row`, `col` (1-based).
pub fn ranges(text: &str, row: u32, col: u32) -> Vec<(u32, u32, u32, u32)> {
    let mut out = Vec::new();
    for piece in text.split([',', ' ']).map(str::trim).filter(|p| !p.is_empty()) {
        let piece = piece.rsplit('!').next().unwrap_or(piece);
        let ends: Vec<&str> = piece.split(':').collect();
        let s: Vec<char> = ends[0].chars().collect();
        let Some((a, _)) = parse_ref(&s, 0) else { continue };
        let b = match ends.get(1) {
            Some(e) => {
                let t: Vec<char> = e.chars().collect();
                match parse_ref(&t, 0) {
                    Some((b, _)) => b,
                    None => continue,
                }
            }
            None => a,
        };
        let rect = |r: Ref| -> (u32, u32, u32, u32) {
            let z = |p: Part, base: u32| (resolve(p, base as i64).0 - 1) as u32;
            match r {
                Ref::Cell(rp, cp) => (z(rp, row), z(cp, col), z(rp, row), z(cp, col)),
                Ref::Row(rp) => (z(rp, row), 0, z(rp, row), LAST_COL),
                Ref::Col(cp) => (0, z(cp, col), LAST_ROW, z(cp, col)),
            }
        };
        let (a, b) = (rect(a), rect(b));
        out.push((a.0.min(b.0), a.1.min(b.1), a.2.max(b.2), a.3.max(b.3)));
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn letters() {
        assert_eq!(col_name(0), "A");
        assert_eq!(col_name(25), "Z");
        assert_eq!(col_name(26), "AA");
        assert_eq!(col_name(701), "ZZ");
        assert_eq!(col_name(702), "AAA");
    }

    #[test]
    fn r1c1_formulas_read_as_a1() {
        // the cell is D5 (row 5, column 4)
        assert_eq!(formula("=SUM(R[-3]C:R[-1]C)", 5, 4), "=SUM(D2:D4)");
        assert_eq!(formula("=R1C1+RC[-1]*R[1]C[2]", 5, 4), "=$A$1+C5*F6");
        assert_eq!(formula("=Sheet2!R2C3", 5, 4), "=Sheet2!$C$2");
        assert_eq!(formula("='My Sheet'!R[1]C:R[3]C", 5, 4), "='My Sheet'!D6:D8");
        assert_eq!(formula("=ROUND(RC[-1],2)&\"RC1\"", 5, 4), "=ROUND(C5,2)&\"RC1\"");
        assert_eq!(formula("=SUM(C2)+SUM(R3)", 5, 4), "=SUM($B:$B)+SUM($3:$3)");
        assert_eq!(formula("=SUM(C[-1]:C)", 5, 4), "=SUM(C:D)");
        assert_eq!(formula("=COUNTIF(R2C1:R10C1,\">5\")+CHOOSE(1,2)", 1, 1), "=COUNTIF($A$2:$A$10,\">5\")+CHOOSE(1,2)");
        assert_eq!(formula("=Revenue*1.5E+3", 1, 1), "=Revenue*1.5E+3");
    }

    #[test]
    fn r1c1_ranges() {
        assert_eq!(ranges("R2C1:R10C1", 1, 1), vec![(1, 0, 9, 0)]);
        assert_eq!(ranges("C3", 1, 1), vec![(0, 2, LAST_ROW, 2)]);
        assert_eq!(ranges("R2C2,R4C1:R5C3", 1, 1), vec![(1, 1, 1, 1), (3, 0, 4, 2)]);
    }
}
