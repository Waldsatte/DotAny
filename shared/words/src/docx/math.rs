//! Office Math, the equations Word writes (OMML), as MathML: a browser draws MathML on its own, and Word reads it
//! back from the clipboard as an equation it can edit. Only for showing: the file keeps its own equation untouched.

use super::xml::{El, Node, escape_text};

const NS: &str = "http://www.w3.org/1998/Math/MathML";

/// One `m:oMath` or `m:oMathPara` as a `<math>` element. `display` sets it on a line of its own.
pub(crate) fn mathml(el: &El, src: &str, display: bool) -> String {
    let c = Conv { src };
    let body = if el.name == "m:oMathPara" {
        // a paragraph of equations holds one m:oMath per line
        let lines: Vec<String> = el.els().filter(|e| e.name == "m:oMath").map(|e| c.row(e, false)).collect();
        if lines.len() == 1 {
            lines.into_iter().next().unwrap_or_default()
        } else {
            table("", lines.into_iter().map(|l| vec![l]))
        }
    } else {
        c.row(el, false)
    };
    let shown = if display { " display=\"block\"" } else { "" };
    format!("<math xmlns=\"{NS}\"{shown}>{body}</math>")
}

/// Where an equation array's `&` stood, among its run's signs; the array cuts its rows into cells there.
const ALIGN: char = '\u{1}';
/// A `#` as a run draws it; in a row of an equation array, what follows it is the equation's number.
const NUMBER: &str = "<mo>#</mo>";

/// The children an equation shows. A field in an equation (Word's SEQ number in `#(…)`) is runs holding a
/// `w:fldChar` begin, separate and end; between begin and separate is the field's code, as `w:instrText` or, typed in
/// by hand, as plain `m:t`. The code and the marks are left out and the field's result stays.
fn shown(el: &El) -> Vec<&El> {
    // one entry per field still open: true while in its code
    let mut open: Vec<bool> = Vec::new();
    let mut out = Vec::new();
    for e in el.els() {
        let mark = (e.name == "m:r").then(|| e.child("w:fldChar")).flatten();
        match mark.and_then(|m| m.attr("w:fldCharType")).as_deref() {
            Some("begin") => open.push(true),
            Some("separate") => {
                if let Some(code) = open.last_mut() {
                    *code = false;
                }
            }
            Some("end") => {
                open.pop();
            }
            _ if mark.is_none() && !open.contains(&true) => out.push(e),
            _ => {}
        }
    }
    out
}

fn table(attrs: &str, rows: impl Iterator<Item = Vec<String>>) -> String {
    let mut out = format!("<mtable{attrs}>");
    for row in rows {
        out.push_str("<mtr>");
        for cell in row {
            out.push_str("<mtd>");
            out.push_str(&cell);
            out.push_str("</mtd>");
        }
        out.push_str("</mtr>");
    }
    out.push_str("</mtable>");
    out
}

/// A property of an Office Math element, as `m:val`: `Some("")` is a property set to nothing, which differs from
/// one left out (a delimiter with an empty `m:begChr` has no opening bracket; one without has a round one).
fn prop(el: &El, props: &str, name: &str) -> Option<String> {
    el.child(props).and_then(|p| p.child(name)).map(|c| c.attr("m:val").unwrap_or_else(|| "on".into()))
}

/// A switch property: on when present, unless its value turns it off.
fn flag(el: &El, props: &str, name: &str) -> bool {
    prop(el, props, name).is_some_and(|v| !matches!(v.as_str(), "0" | "off" | "false"))
}

struct Conv<'a> {
    src: &'a str,
}

impl Conv<'_> {
    /// The children as one row. `arr` is set inside an equation array, where `&` marks where the lines align.
    fn row(&self, el: &El, arr: bool) -> String {
        let mut out = String::from("<mrow>");
        for e in shown(el) {
            out.push_str(&self.node(e, arr));
        }
        out.push_str("</mrow>");
        out
    }

    /// A named part (m:e, m:num, m:sub …) as a row; an empty row when it's missing.
    fn part(&self, el: &El, name: &str, arr: bool) -> String {
        el.child(name).map(|e| self.row(e, arr)).unwrap_or_else(|| "<mrow></mrow>".into())
    }

    fn node(&self, el: &El, arr: bool) -> String {
        let part = |name: &str| self.part(el, name, arr);
        match el.name.as_str() {
            "m:r" => self.run(el, arr),
            "m:f" => {
                let (num, den) = (part("m:num"), part("m:den"));
                match prop(el, "m:fPr", "m:type").as_deref() {
                    Some("lin") => format!("<mrow>{num}<mo>/</mo>{den}</mrow>"),
                    Some("noBar") => format!("<mfrac linethickness=\"0\">{num}{den}</mfrac>"),
                    _ => format!("<mfrac>{num}{den}</mfrac>"),
                }
            }
            "m:sSub" => format!("<msub>{}{}</msub>", part("m:e"), part("m:sub")),
            "m:sSup" => format!("<msup>{}{}</msup>", part("m:e"), part("m:sup")),
            "m:sSubSup" => format!("<msubsup>{}{}{}</msubsup>", part("m:e"), part("m:sub"), part("m:sup")),
            "m:sPre" => {
                format!(
                    "<mmultiscripts>{}<mprescripts/>{}{}</mmultiscripts>",
                    part("m:e"),
                    part("m:sub"),
                    part("m:sup")
                )
            }
            "m:rad" => {
                let deg = el.child("m:deg").filter(|d| d.els().next().is_some());
                match deg {
                    Some(d) if !flag(el, "m:radPr", "m:degHide") => {
                        format!("<mroot>{}{}</mroot>", part("m:e"), self.row(d, arr))
                    }
                    _ => format!("<msqrt>{}</msqrt>", part("m:e")),
                }
            }
            "m:d" => {
                // a delimiter left out is a round bracket; one set to nothing is none
                let beg = prop(el, "m:dPr", "m:begChr").unwrap_or_else(|| "(".into());
                let end = prop(el, "m:dPr", "m:endChr").unwrap_or_else(|| ")".into());
                let sep = prop(el, "m:dPr", "m:sepChr").unwrap_or_else(|| "|".into());
                let mut out = String::from("<mrow>");
                if !beg.is_empty() {
                    out.push_str(&format!("<mo fence=\"true\" form=\"prefix\">{}</mo>", escape_text(&beg)));
                }
                for (i, e) in el.els().filter(|e| e.name == "m:e").enumerate() {
                    if i > 0 && !sep.is_empty() {
                        out.push_str(&format!("<mo separator=\"true\">{}</mo>", escape_text(&sep)));
                    }
                    out.push_str(&self.row(e, arr));
                }
                if !end.is_empty() {
                    out.push_str(&format!("<mo fence=\"true\" form=\"postfix\">{}</mo>", escape_text(&end)));
                }
                out.push_str("</mrow>");
                out
            }
            "m:nary" => {
                let chr = prop(el, "m:naryPr", "m:chr").filter(|c| !c.is_empty()).unwrap_or_else(|| "∫".into());
                let op = format!("<mo>{}</mo>", escape_text(&chr));
                let sub = (!flag(el, "m:naryPr", "m:subHide")).then(|| part("m:sub")).filter(|s| s != "<mrow></mrow>");
                let sup = (!flag(el, "m:naryPr", "m:supHide")).then(|| part("m:sup")).filter(|s| s != "<mrow></mrow>");
                // limits go above and below a sum or a product, beside an integral, unless the file says
                let beside = match prop(el, "m:naryPr", "m:limLoc").as_deref() {
                    Some("subSup") => true,
                    Some("undOvr") => false,
                    _ => matches!(chr.as_str(), "∫" | "∬" | "∭" | "∮" | "∯" | "∰" | "∱" | "∲" | "∳"),
                };
                let (both, low, high) =
                    if beside { ("msubsup", "msub", "msup") } else { ("munderover", "munder", "mover") };
                let big = match (sub, sup) {
                    (Some(a), Some(b)) => format!("<{both}>{op}{a}{b}</{both}>"),
                    (Some(a), None) => format!("<{low}>{op}{a}</{low}>"),
                    (None, Some(b)) => format!("<{high}>{op}{b}</{high}>"),
                    (None, None) => op,
                };
                format!("<mrow>{big}{}</mrow>", part("m:e"))
            }
            "m:func" => format!("<mrow>{}<mo>\u{2061}</mo>{}</mrow>", part("m:fName"), part("m:e")),
            "m:acc" => {
                let chr = prop(el, "m:accPr", "m:chr").filter(|c| !c.is_empty()).unwrap_or_else(|| "\u{0302}".into());
                format!("<mover accent=\"true\">{}<mo>{}</mo></mover>", part("m:e"), escape_text(&chr))
            }
            "m:bar" => {
                if prop(el, "m:barPr", "m:pos").as_deref() == Some("top") {
                    format!("<mover accent=\"true\">{}<mo>\u{00AF}</mo></mover>", part("m:e"))
                } else {
                    format!("<munder accentunder=\"true\">{}<mo>_</mo></munder>", part("m:e"))
                }
            }
            "m:groupChr" => {
                let chr =
                    prop(el, "m:groupChrPr", "m:chr").filter(|c| !c.is_empty()).unwrap_or_else(|| "\u{23DF}".into());
                let mark = format!("<mo>{}</mo>", escape_text(&chr));
                if prop(el, "m:groupChrPr", "m:pos").as_deref() == Some("top") {
                    format!("<mover>{}{mark}</mover>", part("m:e"))
                } else {
                    format!("<munder>{}{mark}</munder>", part("m:e"))
                }
            }
            "m:limLow" => format!("<munder>{}{}</munder>", part("m:e"), part("m:lim")),
            "m:limUpp" => format!("<mover>{}{}</mover>", part("m:e"), part("m:lim")),
            "m:m" => table(
                "",
                el.els()
                    .filter(|r| r.name == "m:mr")
                    .map(|r| r.els().filter(|e| e.name == "m:e").map(|e| self.row(e, arr)).collect()),
            ),
            // rows lined up at their & marks: the cells are set alternately to the right and to the left of a mark,
            // as Word sets them. What follows a # in a row is that row's equation number, which Word sets at the
            // right margin; it becomes the row's label (mlabeledtr, label first), for the page to set there.
            "m:eqArr" => {
                let rows: Vec<(Vec<String>, Option<String>)> =
                    el.els().filter(|e| e.name == "m:e").map(|e| self.aligned(e)).collect();
                let attrs = if rows.iter().any(|(r, _)| r.len() > 1) { " columnalign=\"right left\"" } else { "" };
                let mut out = format!("<mtable{attrs}>");
                for (cells, number) in rows {
                    let tag = if number.is_some() { "mlabeledtr" } else { "mtr" };
                    out.push_str(&format!("<{tag}>"));
                    if let Some(n) = number {
                        out.push_str(&format!("<mtd><mrow>{n}</mrow></mtd>"));
                    }
                    for cell in cells {
                        out.push_str(&format!("<mtd>{cell}</mtd>"));
                    }
                    out.push_str(&format!("</{tag}>"));
                }
                out.push_str("</mtable>");
                out
            }
            "m:borderBox" => format!("<menclose notation=\"box\">{}</menclose>", part("m:e")),
            "m:phant" => {
                if flag(el, "m:phantPr", "m:show") {
                    part("m:e")
                } else {
                    format!("<mphantom>{}</mphantom>", part("m:e"))
                }
            }
            // properties say how to draw, not what is written; Word's own run properties are its look
            name if name.ends_with("Pr") || name.starts_with("w:") => String::new(),
            _ => self.row(el, arr),
        }
    }

    /// One row of an equation array, cut into cells at its & marks, and its number: what follows the first # in a
    /// run of the row itself. Only a mark in a run of the row itself counts; one inside a fraction or a script is
    /// dropped, and a # there stays a sign.
    fn aligned(&self, el: &El) -> (Vec<String>, Option<String>) {
        let mut cells = vec![String::new()];
        let mut number: Option<String> = None;
        for c in shown(el) {
            let s = self.node(c, true);
            if let Some(n) = number.as_mut() {
                n.push_str(&s.replace(ALIGN, ""));
                continue;
            }
            let s = match (c.name == "m:r").then(|| s.split_once(NUMBER)).flatten() {
                Some((before, after)) => {
                    number = Some(after.replace(ALIGN, ""));
                    before.to_string()
                }
                None => s,
            };
            if c.name == "m:r" {
                for (k, piece) in s.split(ALIGN).enumerate() {
                    if k > 0 {
                        cells.push(String::new());
                    }
                    cells.last_mut().unwrap().push_str(piece);
                }
            } else {
                cells.last_mut().unwrap().push_str(&s.replace(ALIGN, ""));
            }
        }
        (cells.into_iter().map(|c| format!("<mrow>{c}</mrow>")).collect(), number)
    }

    /// A run of maths text, split as a reader takes it: numbers, letters, and the signs between them.
    fn run(&self, el: &El, arr: bool) -> String {
        let text: String = el.els().filter(|e| e.name == "m:t").map(|e| e.text(self.src)).collect();
        let rpr = el.child("m:rPr");
        // text set as words in an equation (Word's "normal text") stays words
        if rpr.is_some_and(|p| p.child("m:nor").is_some()) {
            return format!("<mtext>{}</mtext>", escape_text(&text));
        }
        // m:sty p is upright: names (sin, max, units) and anything set plain
        let upright = rpr.and_then(|p| p.child("m:sty")).and_then(|s| s.attr("m:val")).as_deref() == Some("p");
        let chars: Vec<char> = text.chars().collect();
        let mut out = String::new();
        let mut i = 0;
        while i < chars.len() {
            let c = chars[i];
            if arr && c == '&' {
                out.push(ALIGN);
                i += 1;
            } else if c.is_whitespace() {
                i += 1;
            } else if c.is_ascii_digit() {
                let start = i;
                while i < chars.len()
                    && (chars[i].is_ascii_digit()
                        || (chars[i] == '.' && chars.get(i + 1).is_some_and(|d| d.is_ascii_digit())))
                {
                    i += 1;
                }
                out.push_str(&format!("<mn>{}</mn>", escape_text(&chars[start..i].iter().collect::<String>())));
            } else if c.is_alphabetic() {
                if upright {
                    let start = i;
                    while i < chars.len() && chars[i].is_alphabetic() {
                        i += 1;
                    }
                    let word: String = chars[start..i].iter().collect();
                    // one letter is drawn slanted unless told otherwise; a longer name is upright already
                    let normal = if i - start == 1 { " mathvariant=\"normal\"" } else { "" };
                    out.push_str(&format!("<mi{normal}>{}</mi>", escape_text(&word)));
                } else {
                    out.push_str(&format!("<mi>{}</mi>", escape_text(&c.to_string())));
                    i += 1;
                }
            } else {
                // Word keeps the hyphen an equation was typed with, and draws it as a minus sign
                let sign = if c == '-' { '\u{2212}' } else { c };
                // a bracket typed among the signs keeps the size of the text, as in Word: only a bracket of Word's
                // own (m:d) grows with what it holds, where a browser would grow every bracket to its row
                let fixed = if "()[]{}|‖⟨⟩".contains(c) { " stretchy=\"false\"" } else { "" };
                out.push_str(&format!("<mo{fixed}>{}</mo>", escape_text(&sign.to_string())));
                i += 1;
            }
        }
        out
    }
}

// ---------- the linear format ----------

/// Function names the editor sets upright, as Word does.
const FN: [&str; 26] = [
    "sin", "cos", "tan", "cot", "sec", "csc", "sinh", "cosh", "tanh", "arcsin", "arccos", "arctan", "ln", "log", "lg",
    "exp", "lim", "max", "min", "sup", "inf", "det", "dim", "ker", "deg", "arg",
];
/// Brackets the editor reads as a pair; any opening one may close with any closing one, as `[0,1)`.
const OPENERS: &str = "([{⟨⌊⌈〖";
const CLOSERS: &str = ")]}⟩⌋⌉〗";
/// Characters the editor reads as structure; written into a run's text, each is escaped with a backslash.
const SPECIAL: &str = "\\^_/&@\"▒■█√∛∜\u{2061}〖〗∑∏∐∫∬∭∮⋃⋂⁰¹²³⁴⁵⁶⁷⁸⁹⁺⁻⁼⁽⁾ⁿⁱ₀₁₂₃₄₅₆₇₈₉₊₋₌₍₎";

/// One `m:oMath` or `m:oMathPara` in Word's linear format (UnicodeMath), as the editor reads it back, and whether
/// that holds all of it. Where it can't (an accent, a box, a bracket on one side only …), the text is still the
/// closest reading, but editing it would lose what it leaves out.
pub(crate) fn linear(el: &El, src: &str) -> (String, bool) {
    let mut l = Lin { src, exact: true, look: None };
    let text = if el.name == "m:oMathPara" {
        let lines: Vec<String> = el.els().filter(|e| e.name == "m:oMath").map(|e| l.row(e, false).s).collect();
        if lines.len() != 1 {
            l.exact = false;
        }
        lines.join(" ")
    } else {
        l.row(el, false).s
    };
    let exact = l.exact && balanced(&text);
    (text, exact)
}

/// Every bracket closed, none closed before it opened; an escaped one and one inside quotes don't count.
fn balanced(text: &str) -> bool {
    let mut depth = 0i32;
    let (mut escaped, mut quoted) = (false, false);
    for c in text.chars() {
        if escaped {
            escaped = false;
        } else if c == '\\' && !quoted {
            escaped = true;
        } else if c == '"' {
            quoted = !quoted;
        } else if !quoted && OPENERS.contains(c) {
            depth += 1;
        } else if !quoted && CLOSERS.contains(c) {
            depth -= 1;
            if depth < 0 {
                return false;
            }
        }
    }
    depth == 0 && !quoted
}

/// What follows a piece can't touch it without a space between: the editor would read them as one.
#[derive(Clone, Copy, PartialEq)]
enum Tail {
    Free,
    /// A bare script or limit, as in `V_GS`: letters and digits right after would join it.
    Word,
    /// A fraction's last part: any part right after would join it.
    Part,
}

struct Piece {
    s: String,
    /// A fraction: a part right before it would join its numerator.
    takes_before: bool,
    tail: Tail,
}

impl Piece {
    fn new(s: String) -> Self {
        Piece { s, takes_before: false, tail: Tail::Free }
    }
}

fn starts_part(c: char) -> bool {
    c.is_alphanumeric() || OPENERS.contains(c) || "√∛∜■█\"∑∏∐∫∬∭∮⋃⋂∞∂∇".contains(c)
}

fn ends_part(c: char) -> bool {
    c.is_alphanumeric() || CLOSERS.contains(c) || "\"∞∂∇".contains(c)
}

fn is_word(t: &str) -> bool {
    FN.contains(&t)
}

/// Text the editor takes whole as one script or limit: letters and digits, with no function name inside a longer word.
fn plain_word(t: &str) -> bool {
    if t.is_empty() || !t.chars().all(char::is_alphanumeric) {
        return false;
    }
    if is_word(t) {
        return true;
    }
    let mut word = String::new();
    for c in t.chars().chain(std::iter::once('0')) {
        if c.is_alphabetic() {
            word.push(c);
        } else if !word.is_empty() {
            if is_word(&word) {
                return false;
            }
            word.clear();
        }
    }
    true
}

struct Lin<'a> {
    src: &'a str,
    exact: bool,
    /// The run properties the equation's runs share (its font and size), which a new equation is written with.
    /// Runs that differ from each other make it inexact.
    look: Option<String>,
}

impl Lin<'_> {
    /// The parts that say something: properties only say how to draw them.
    fn kids<'e>(&mut self, el: &'e El) -> Vec<&'e El> {
        let mut out = Vec::new();
        if el.els().any(|e| e.child("w:fldChar").is_some()) {
            // a field in the equation: the line holds only its result
            self.exact = false;
        }
        for e in shown(el) {
            if e.name.ends_with("Pr") || e.name == "w:proofErr" {
                continue;
            }
            if e.name.starts_with("w:") {
                // a bookmark, a tracked change … inside the equation
                self.exact = false;
                continue;
            }
            out.push(e);
        }
        out
    }

    fn row(&mut self, el: &El, arr: bool) -> Piece {
        let kids = self.kids(el);
        let mut out = Piece::new(String::new());
        for (i, e) in kids.iter().enumerate() {
            let p = self.node(e, arr);
            if p.s.is_empty() {
                continue;
            }
            let first = p.s.chars().next().unwrap_or(' ');
            let last = out.s.chars().last();
            let space = match last {
                None => false,
                Some(c) if c.is_whitespace() => false,
                Some(c) => {
                    (p.takes_before && ends_part(c))
                        || (out.tail == Tail::Part && starts_part(first))
                        || (out.tail == Tail::Word && first.is_alphanumeric())
                }
            };
            if space {
                out.s.push(' ');
            }
            if i == 0 || out.s.is_empty() {
                out.takes_before = p.takes_before;
            }
            out.s.push_str(&p.s);
            out.tail = p.tail;
        }
        out
    }

    /// The text of a run that is one plain token: a word or number the editor reads as one thing.
    fn simple_run(&self, el: &El) -> Option<String> {
        if el.name != "m:r" {
            return None;
        }
        let rpr = el.child("m:rPr");
        if rpr.is_some_and(|p| p.els().any(|c| c.name != "m:sty" || c.attr("m:val").as_deref() != Some("p"))) {
            return None;
        }
        let t: String = el.els().filter(|e| e.name == "m:t").map(|e| e.text(self.src)).collect();
        Some(t)
    }

    /// A script, a limit, or a part of a fraction or a root: bare when the editor would take it whole, else in
    /// brackets, which the editor drops there (so a bracket that shows is written twice: `x^((a+b))`).
    fn operand(&mut self, el: Option<&El>) -> Piece {
        let Some(el) = el else { return Piece::new("()".into()) };
        let kids = self.kids(el);
        if let [one] = kids.as_slice() {
            if let Some(t) = self.simple_run(one) {
                if plain_word(&t) {
                    let p = self.node(one, false);
                    return Piece { tail: Tail::Word, ..p };
                }
            }
        }
        let inner = self.row(el, false);
        Piece::new(format!("({})", inner.s))
    }

    /// What a script sits on: one letter, number, name or bracket as it is, anything else grouped with 〖〗.
    fn base(&mut self, el: Option<&El>) -> Piece {
        let Some(el) = el else { return Piece::new("〖〗".into()) };
        let kids = self.kids(el);
        if let [one] = kids.as_slice() {
            let single = match self.simple_run(one) {
                Some(t) => {
                    t.chars().count() == 1 && t.chars().all(char::is_alphanumeric)
                        || (!t.is_empty() && t.chars().all(|c| c.is_ascii_digit()))
                        || is_word(&t)
                }
                None => one.name == "m:d",
            };
            if single {
                return self.node(one, false);
            }
        }
        Piece::new(format!("〖{}〗", self.row(el, false).s))
    }

    /// What a sum, an integral or a function name applies to: one part as it is, more than one grouped with 〖〗.
    fn body(&mut self, el: Option<&El>) -> Piece {
        let Some(el) = el else { return Piece::new("〖〗".into()) };
        let kids = self.kids(el);
        if let [one] = kids.as_slice() {
            let single = match self.simple_run(one) {
                Some(t) => {
                    t.chars().count() == 1 && t.chars().all(char::is_alphanumeric)
                        || (!t.is_empty() && t.chars().all(|c| c.is_ascii_digit()))
                }
                None => matches!(one.name.as_str(), "m:d" | "m:sSub" | "m:sSup" | "m:sSubSup" | "m:rad"),
            };
            if single {
                return self.node(one, false);
            }
        }
        Piece::new(format!("〖{}〗", self.row(el, false).s))
    }

    fn node(&mut self, el: &El, arr: bool) -> Piece {
        match el.name.as_str() {
            "m:r" => self.run(el, arr),
            "m:f" => {
                if prop(el, "m:fPr", "m:type").is_some_and(|t| t != "bar") {
                    self.exact = false;
                }
                let num = self.operand(el.child("m:num"));
                let den = self.operand(el.child("m:den"));
                Piece { s: format!("{}/{}", num.s, den.s), takes_before: true, tail: Tail::Part }
            }
            "m:sSub" | "m:sSup" | "m:sSubSup" => {
                let mut s = self.base(el.child("m:e")).s;
                let mut tail = Tail::Free;
                if el.name != "m:sSup" {
                    let p = self.operand(el.child("m:sub"));
                    s.push('_');
                    s.push_str(&p.s);
                    tail = p.tail;
                }
                if el.name != "m:sSub" {
                    let p = self.operand(el.child("m:sup"));
                    s.push('^');
                    s.push_str(&p.s);
                    tail = p.tail;
                }
                Piece { s, takes_before: false, tail }
            }
            "m:rad" => {
                let deg = el.child("m:deg").filter(|d| d.els().any(|e| !e.name.ends_with("Pr")));
                match deg {
                    Some(d) if !flag(el, "m:radPr", "m:degHide") => {
                        let d = self.row(d, false).s;
                        let e = el.child("m:e").map(|e| self.row(e, false).s).unwrap_or_default();
                        Piece::new(format!("√({d}&{e})"))
                    }
                    _ => {
                        let p = self.operand(el.child("m:e"));
                        Piece { s: format!("√{}", p.s), ..p }
                    }
                }
            }
            "m:d" => {
                let beg = prop(el, "m:dPr", "m:begChr").unwrap_or_else(|| "(".into());
                let end = prop(el, "m:dPr", "m:endChr").unwrap_or_else(|| ")".into());
                let one = |s: &str, set: &str| s.chars().count() == 1 && set.contains(s) && s != "〖" && s != "〗";
                if !one(&beg, OPENERS) || !one(&end, CLOSERS) {
                    self.exact = false;
                }
                let parts: Vec<&El> = el.els().filter(|e| e.name == "m:e").collect();
                if parts.len() > 1 {
                    self.exact = false;
                }
                let inner: Vec<String> = parts.into_iter().map(|e| self.row(e, false).s).collect();
                let sep = prop(el, "m:dPr", "m:sepChr").unwrap_or_else(|| "|".into());
                Piece::new(format!("{beg}{}{end}", inner.join(&sep)))
            }
            "m:nary" => {
                let chr = prop(el, "m:naryPr", "m:chr").filter(|c| !c.is_empty()).unwrap_or_else(|| "∫".into());
                if chr.chars().count() != 1 || !"∑∏∐∫∬∭∮⋃⋂".contains(chr.as_str()) {
                    self.exact = false;
                }
                let beside_default = "∫∬∭∮".contains(chr.as_str());
                match prop(el, "m:naryPr", "m:limLoc").as_deref() {
                    Some("subSup") if !beside_default => self.exact = false,
                    Some("undOvr") if beside_default => self.exact = false,
                    _ => {}
                }
                let mut s = chr;
                for (name, mark, hide) in [("m:sub", '_', "m:subHide"), ("m:sup", '^', "m:supHide")] {
                    let part = el.child(name).filter(|p| p.els().any(|e| !e.name.ends_with("Pr")));
                    if let Some(p) = part {
                        if flag(el, "m:naryPr", hide) {
                            self.exact = false;
                            continue;
                        }
                        s.push(mark);
                        s.push_str(&self.operand(Some(p)).s);
                    }
                }
                let body = self.body(el.child("m:e"));
                Piece { s: format!("{s}▒{}", body.s), takes_before: false, tail: body.tail }
            }
            "m:func" => {
                let name = el.child("m:fName").map(|n| self.func_name(n)).unwrap_or_default();
                let body = self.body(el.child("m:e"));
                Piece { s: format!("{name}\u{2061}{}", body.s), takes_before: false, tail: body.tail }
            }
            "m:limLow" => {
                let s = self.func_name_of(el);
                Piece::new(s)
            }
            "m:m" => {
                // a column set to the left or right can't be written in the line
                if el.child("m:mPr").is_some_and(|p| {
                    p.els().any(|c| c.name == "m:mcs")
                        && el.raw(self.src).contains("m:mcJc")
                        && !el.raw(self.src).contains("m:mcJc m:val=\"center\"")
                }) {
                    self.exact = false;
                }
                let rows: Vec<String> = el
                    .els()
                    .filter(|r| r.name == "m:mr")
                    .map(|r| {
                        let cells: Vec<String> =
                            r.els().filter(|e| e.name == "m:e").map(|e| self.row(e, false).s).collect();
                        cells.join("&")
                    })
                    .collect();
                Piece::new(format!("■({})", rows.join("@")))
            }
            "m:eqArr" => {
                let rows: Vec<String> = el.els().filter(|e| e.name == "m:e").map(|e| self.row(e, true).s).collect();
                Piece::new(format!("█({})", rows.join("@")))
            }
            _ => {
                // an accent, a bar, a box, a phantom, scripts before … : shown, kept, but not in the line
                self.exact = false;
                match el.child("m:e") {
                    Some(e) => self.row(e, arr),
                    None => self.row(el, arr),
                }
            }
        }
    }

    /// A function's name: a name such as sin, one with scripts (log_2), or a limit under one (lim_(x→0)).
    fn func_name(&mut self, el: &El) -> String {
        let kids = self.kids(el);
        match kids.as_slice() {
            [one] if one.name == "m:limLow" => self.func_name_of(one),
            [one] if matches!(one.name.as_str(), "m:sSub" | "m:sSup" | "m:sSubSup") => {
                let base = one.child("m:e").map(|e| self.kids(e)).unwrap_or_default();
                let named = matches!(base.as_slice(), [b] if self.simple_run(b).is_some_and(|t| is_word(&t)));
                if !named {
                    self.exact = false;
                }
                self.node(one, false).s
            }
            [one] if self.simple_run(one).is_some_and(|t| is_word(&t)) => self.node(one, false).s,
            _ => {
                self.exact = false;
                self.row(el, false).s
            }
        }
    }

    /// A limit under a name: `lim_(x→0)`.
    fn func_name_of(&mut self, el: &El) -> String {
        let base = el.child("m:e").map(|e| self.kids(e)).unwrap_or_default();
        let name = match base.as_slice() {
            [b] => self.simple_run(b).filter(|t| is_word(t)),
            _ => None,
        };
        let name = match name {
            Some(n) => n,
            None => {
                self.exact = false;
                el.child("m:e").map(|e| self.row(e, false).s).unwrap_or_default()
            }
        };
        let lim = self.operand(el.child("m:lim"));
        format!("{name}_{}", lim.s)
    }

    fn run(&mut self, el: &El, arr: bool) -> Piece {
        let mut text = String::new();
        for e in el.els() {
            match e.name.as_str() {
                "m:t" => text.push_str(&e.text(self.src)),
                "m:rPr" | "w:rPr" => {}
                _ => self.exact = false,
            }
        }
        let rpr = el.child("m:rPr");
        if rpr.is_some_and(|p| p.child("m:nor").is_some()) {
            if text.contains('"') {
                self.exact = false;
            }
            return Piece::new(format!("\"{text}\""));
        }
        if let Some(p) = rpr {
            for c in p.els() {
                match (c.name.as_str(), c.attr("m:val").as_deref()) {
                    // plain letters are drawn upright only as a function's name
                    ("m:sty", Some("p")) if text.chars().any(char::is_alphabetic) && !is_word(text.trim()) => {
                        self.exact = false
                    }
                    ("m:sty", Some("p" | "i")) => {}
                    _ => self.exact = false,
                }
            }
        }
        let look = el.child("w:rPr").map(|r| r.raw(self.src).to_string()).unwrap_or_default();
        match &self.look {
            None => self.look = Some(look),
            Some(l) if *l != look => self.exact = false,
            _ => {}
        }
        let mut s = String::new();
        for c in text.chars() {
            if SPECIAL.contains(c) && !(arr && c == '&') {
                s.push('\\');
            }
            s.push(c);
        }
        Piece::new(s)
    }
}

/// An equation written anew by the editor, checked before it goes into a paragraph: one `m:oMath` or `m:oMathPara`
/// that is well formed, holding Office Math and run properties only.
pub(crate) fn omml_ok(omml: &str) -> bool {
    let wrapped = format!("<x>{omml}</x>");
    let Some(root) = super::xml::parse(&wrapped) else { return false };
    let mut els = root.els();
    let (Some(one), None) = (els.next(), els.next()) else { return false };
    if root.kids.iter().any(|k| !matches!(k, Node::El(_))) {
        return false;
    }
    fn fine(el: &El, in_props: bool) -> bool {
        let props = in_props || el.name == "w:rPr";
        (el.name.starts_with("m:") || props)
            && el.kids.iter().all(|k| match k {
                Node::El(e) => fine(e, props),
                Node::Text(..) => true,
                Node::Other(..) => false,
            })
    }
    matches!(one.name.as_str(), "m:oMath" | "m:oMathPara") && fine(one, false)
}
