//! TeX maths as notes write it (`$…$`, `$$…$$`), turned into Word's own equations (Office Math). A command this does not
//! know makes the whole equation `None`: the caller then leaves it as it was written, so nothing is dropped in silence.

use crate::docx::xml::{escape_attr, escape_text};

const FONT: &str = r#"<w:rPr><w:rFonts w:ascii="Cambria Math" w:hAnsi="Cambria Math"/></w:rPr>"#;
/// Groups inside groups this deep are not read: a file can't make the reader run out of stack.
const MAX_DEPTH: u32 = 90;

/// The equation as Office Math: an `m:oMathPara` on a line of its own (`display`), else an `m:oMath`.
pub fn omml(src: &str, display: bool) -> Option<String> {
    let mut r = Reader { s: src.trim().chars().collect(), at: 0, depth: 0 };
    let rows = r.rows(&End::Whole, '\0')?;
    let body = if rows.len() == 1 && rows[0].len() == 1 { rows[0][0].clone() } else { array(&rows) };
    if body.is_empty() {
        return None;
    }
    // the document may not name Office Math's namespace, so the equation does
    const NS: &str = r#"xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math""#;
    Some(if display {
        format!("<m:oMathPara {NS}><m:oMath>{body}</m:oMath></m:oMathPara>")
    } else {
        format!("<m:oMath {NS}>{body}</m:oMath>")
    })
}

#[derive(Clone, Copy, PartialEq)]
enum Face {
    /// Letters slanted, as TeX sets a variable
    Italic,
    Upright,
    /// Words among the maths (`\text`)
    Words,
    Bold,
    BoldItalic,
}

/// One thing in a row, before what is next to it is known.
enum Atom {
    Chars(String, Face),
    Xml(String),
    /// A big operator, which takes its limits and then what it works on
    Big(char),
    /// A named function (`\sin`, `\lim`): its name, and whether its limits go under it
    Func(&'static str, bool),
    /// A brace over (`true`) or under something, which takes its label as a limit
    Brace(String, bool),
    /// An alignment mark or a space: never what a script stands on
    Gap(String),
}

enum End {
    Whole,
    Brace,
    Bracket,
    /// `\end{name}`
    Env(String),
}

struct Reader {
    s: Vec<char>,
    at: usize,
    depth: u32,
}

fn chars(text: &str, face: Face) -> String {
    let look = match face {
        Face::Italic => "",
        Face::Upright => r#"<m:rPr><m:sty m:val="p"/></m:rPr>"#,
        Face::Words => "<m:rPr><m:nor/></m:rPr>",
        Face::Bold => r#"<m:rPr><m:sty m:val="b"/></m:rPr>"#,
        Face::BoldItalic => r#"<m:rPr><m:sty m:val="bi"/></m:rPr>"#,
    };
    format!("<m:r>{look}{FONT}<m:t xml:space=\"preserve\">{}</m:t></m:r>", escape_text(text))
}
fn e(inner: &str) -> String {
    format!("<m:e>{inner}</m:e>")
}
/// Rows of cells as an equation array, whose alignment marks are the `&` in its words.
fn array(rows: &[Vec<String>]) -> String {
    let rows: String = rows.iter().map(|r| e(&r.join(&chars("&", Face::Italic)))).collect();
    format!("<m:eqArr>{rows}</m:eqArr>")
}
fn matrix(rows: &[Vec<String>], jc: &[&str]) -> String {
    let wide = rows.iter().map(Vec::len).max().unwrap_or(1).max(1);
    let cols: String = (0..wide)
        .map(|k| {
            let jc = jc.get(k).or(jc.last()).unwrap_or(&"center");
            format!(r#"<m:mc><m:mcPr><m:count m:val="1"/><m:mcJc m:val="{jc}"/></m:mcPr></m:mc>"#)
        })
        .collect();
    let body: String = rows
        .iter()
        .map(|r| {
            format!("<m:mr>{}</m:mr>", (0..wide).map(|k| e(r.get(k).map_or("", String::as_str))).collect::<String>())
        })
        .collect();
    format!("<m:m><m:mPr><m:mcs>{cols}</m:mcs></m:mPr>{body}</m:m>")
}
fn fence(open: &str, close: &str, parts: &[String]) -> String {
    let sep = if parts.len() > 1 { r#"<m:sepChr m:val="|"/>"# } else { "" };
    let parts: String = parts.iter().map(|p| e(p)).collect();
    format!(
        r#"<m:d><m:dPr><m:begChr m:val="{}"/>{sep}<m:endChr m:val="{}"/></m:dPr>{parts}</m:d>"#,
        escape_attr(open),
        escape_attr(close)
    )
}
fn scripts(base: &str, sub: Option<&str>, sup: Option<&str>) -> String {
    match (sub, sup) {
        (Some(a), Some(b)) => format!("<m:sSubSup>{}<m:sub>{a}</m:sub><m:sup>{b}</m:sup></m:sSubSup>", e(base)),
        (Some(a), None) => format!("<m:sSub>{}<m:sub>{a}</m:sub></m:sSub>", e(base)),
        (None, Some(b)) => format!("<m:sSup>{}<m:sup>{b}</m:sup></m:sSup>", e(base)),
        (None, None) => base.to_string(),
    }
}
fn under(base: &str, lim: &str) -> String {
    format!("<m:limLow>{}<m:lim>{lim}</m:lim></m:limLow>", e(base))
}
fn over(base: &str, lim: &str) -> String {
    format!("<m:limUpp>{}<m:lim>{lim}</m:lim></m:limUpp>", e(base))
}
fn accent(c: char, inner: &str) -> String {
    format!(r#"<m:acc><m:accPr><m:chr m:val="{c}"/></m:accPr>{}</m:acc>"#, e(inner))
}
fn bar(top: bool, inner: &str) -> String {
    format!(r#"<m:bar><m:barPr><m:pos m:val="{}"/></m:barPr>{}</m:bar>"#, if top { "top" } else { "bot" }, e(inner))
}

impl Reader {
    fn deeper(&mut self) -> Option<()> {
        self.depth += 1;
        (self.depth <= MAX_DEPTH).then_some(())
    }
    fn peek(&self) -> Option<char> {
        self.s.get(self.at).copied()
    }
    fn blanks(&mut self) {
        loop {
            match self.peek() {
                Some(c) if c.is_whitespace() => self.at += 1,
                // a TeX comment, to the end of its line
                Some('%') => {
                    while self.peek().is_some_and(|c| c != '\n') {
                        self.at += 1;
                    }
                }
                _ => return,
            }
        }
    }
    /// The command at the reader, without its backslash: a word, or one other character.
    fn command(&self) -> Option<String> {
        if self.peek() != Some('\\') {
            return None;
        }
        let word: String = self.s[self.at + 1..].iter().take_while(|c| c.is_ascii_alphabetic()).collect();
        if !word.is_empty() {
            return Some(word);
        }
        self.s.get(self.at + 1).map(char::to_string)
    }
    fn take(&mut self, name: &str) -> bool {
        self.blanks();
        if self.command().as_deref() != Some(name) {
            return false;
        }
        self.at += 1 + name.chars().count();
        true
    }
    /// The words between braces, as they are.
    fn raw(&mut self) -> Option<String> {
        self.blanks();
        if self.peek() != Some('{') {
            let c = self.peek()?;
            self.at += 1;
            return Some(c.to_string());
        }
        self.at += 1;
        let (from, mut deep) = (self.at, 0);
        while let Some(c) = self.peek() {
            match c {
                '\\' => self.at += 1,
                '{' => deep += 1,
                '}' if deep == 0 => {
                    self.at += 1;
                    return Some(self.s[from..self.at - 1].iter().collect());
                }
                '}' => deep -= 1,
                _ => {}
            }
            self.at += 1;
        }
        None
    }
    /// One argument: a group, or the next thing alone.
    fn arg(&mut self) -> Option<String> {
        self.blanks();
        if self.peek() == Some('{') {
            self.at += 1;
            return self.row(&End::Brace);
        }
        let a = self.atom()?;
        Some(plain(a))
    }
    fn row(&mut self, end: &End) -> Option<String> {
        let rows = self.rows(end, '&')?;
        match rows.as_slice() {
            [one] => Some(one.concat()),
            many => Some(array(many)),
        }
    }

    /// The rows and cells up to `end`, which is taken. `mark`: a character that is a mark here and not a cell's end.
    fn rows(&mut self, end: &End, mark: char) -> Option<Vec<Vec<String>>> {
        self.deeper()?;
        let mut rows = vec![vec![String::new()]];
        loop {
            self.blanks();
            let done = match end {
                End::Whole => self.at >= self.s.len(),
                End::Brace => self.peek() == Some('}'),
                End::Bracket => self.peek() == Some(']'),
                End::Env(_) => self.command().as_deref() == Some("end"),
            };
            if done {
                match end {
                    End::Whole => {}
                    End::Brace | End::Bracket => self.at += 1,
                    End::Env(name) => {
                        self.at += "\\end".len();
                        if self.raw()? != *name {
                            return None;
                        }
                    }
                }
                break;
            }
            let c = self.peek()?;
            if c == '&' && mark != '&' {
                self.at += 1;
                rows.last_mut()?.push(String::new());
                continue;
            }
            if c == '\\' && matches!(self.command().as_deref(), Some("\\" | "cr" | "newline")) {
                self.at += 1 + self.command()?.chars().count();
                if self.peek() == Some('*') {
                    self.at += 1;
                }
                // the space a line asks for below it: `\\[4pt]`
                if self.peek() == Some('[') {
                    let close = self.s[self.at..].iter().position(|c| *c == ']')?;
                    let inside: String = self.s[self.at + 1..self.at + close].iter().collect();
                    if inside.trim_start_matches('-').starts_with(|c: char| c.is_ascii_digit() || c == '.') {
                        self.at += close + 1;
                    }
                }
                rows.push(vec![String::new()]);
                continue;
            }
            if self.take("hline") {
                continue;
            }
            let part = self.whole()?;
            rows.last_mut()?.last_mut()?.push_str(&part);
        }
        // a last line break has no row after it
        if rows.len() > 1 && rows.last()?.iter().all(String::is_empty) {
            rows.pop();
        }
        self.depth -= 1;
        Some(rows)
    }

    /// The next thing with its scripts and, for an operator or a function, what it works on.
    fn whole(&mut self) -> Option<String> {
        self.deeper()?;
        let out = self.whole_in()?;
        self.depth -= 1;
        Some(out)
    }
    fn whole_in(&mut self) -> Option<String> {
        let atom = self.atom()?;
        if let Atom::Gap(x) = atom {
            return Some(x);
        }
        let (mut sub, mut sup): (Option<String>, Option<String>) = (None, None);
        let mut beside = None;
        loop {
            self.blanks();
            if self.take("limits") {
                beside = Some(false);
            } else if self.take("nolimits") {
                beside = Some(true);
            } else if self.peek() == Some('_') && sub.is_none() {
                self.at += 1;
                sub = Some(self.arg()?);
            } else if self.peek() == Some('^') {
                self.at += 1;
                let more = self.arg()?;
                sup = Some(sup.unwrap_or_default() + &more);
            } else if self.peek() == Some('\'') {
                let from = self.at;
                while self.peek() == Some('\'') {
                    self.at += 1;
                }
                let primes = "′".repeat(self.at - from);
                sup = Some(sup.unwrap_or_default() + &chars(&primes, Face::Italic));
            } else {
                break;
            }
        }
        let (sub, sup) = (sub.as_deref(), sup.as_deref());
        match atom {
            Atom::Big(c) => {
                let integral = ('∫'..='∳').contains(&c);
                let loc = if beside.unwrap_or(integral) { "subSup" } else { "undOvr" };
                let hide = |name: &str, gone: bool| {
                    if gone { format!(r#"<m:{name} m:val="1"/>"#) } else { String::new() }
                };
                let on = self.operand()?;
                Some(format!(
                    r#"<m:nary><m:naryPr><m:chr m:val="{c}"/><m:limLoc m:val="{loc}"/>{}{}</m:naryPr><m:sub>{}</m:sub><m:sup>{}</m:sup><m:e>{on}</m:e></m:nary>"#,
                    hide("subHide", sub.is_none()),
                    hide("supHide", sup.is_none()),
                    sub.unwrap_or_default(),
                    sup.unwrap_or_default(),
                ))
            }
            Atom::Func(name, limits) => {
                let name = chars(name, Face::Upright);
                let name = if limits && beside != Some(true) {
                    let low = sub.map_or(name.clone(), |s| under(&name, s));
                    sup.map_or(low.clone(), |s| over(&low, s))
                } else {
                    scripts(&name, sub, sup)
                };
                self.blanks();
                // before a bracket, a relation or nothing the name stands by itself
                let next = self.peek();
                let word = next.is_some_and(|c| c.is_alphanumeric())
                    || (next == Some('\\')
                        && self.command().is_some_and(|c| GREEK.iter().any(|g| g.0 == c) || c == "frac"));
                if !word {
                    return Some(name);
                }
                let on = self.whole()?;
                Some(format!("<m:func><m:fName>{name}</m:fName><m:e>{on}</m:e></m:func>"))
            }
            Atom::Brace(x, top) => Some(match (top, sup, sub) {
                (true, Some(l), None) => over(&x, l),
                (false, None, Some(l)) => under(&x, l),
                _ => scripts(&x, sub, sup),
            }),
            // limits asked for on something that is no operator: over and under it
            other if beside == Some(false) => {
                let base = plain(other);
                let low = sub.map_or(base.clone(), |s| under(&base, s));
                Some(sup.map_or(low.clone(), |s| over(&low, s)))
            }
            other => Some(scripts(&plain(other), sub, sup)),
        }
    }

    /// What a big operator works on: the next thing. Word shows an empty box where there is none, so then it is a
    /// character that takes no room.
    fn operand(&mut self) -> Option<String> {
        self.blanks();
        let nothing = || Some(chars("\u{200B}", Face::Italic));
        match self.peek() {
            None | Some('}' | ']' | '&' | ')' | '=' | '+' | ',') => nothing(),
            Some('\\') if matches!(self.command().as_deref(), Some("\\" | "right" | "end" | "cr" | "middle")) => {
                nothing()
            }
            _ => self.whole(),
        }
    }

    fn delimiter(&mut self) -> Option<String> {
        self.blanks();
        if let Some(name) = self.command() {
            self.at += 1 + name.chars().count();
            return Some(
                match name.as_str() {
                    "{" | "lbrace" => "{",
                    "}" | "rbrace" => "}",
                    "|" | "Vert" | "lVert" | "rVert" => "‖",
                    "vert" | "lvert" | "rvert" => "|",
                    "langle" => "⟨",
                    "rangle" => "⟩",
                    "lfloor" => "⌊",
                    "rfloor" => "⌋",
                    "lceil" => "⌈",
                    "rceil" => "⌉",
                    "uparrow" => "↑",
                    "downarrow" => "↓",
                    "backslash" => "\\",
                    _ => return None,
                }
                .into(),
            );
        }
        let c = self.peek()?;
        self.at += 1;
        Some(match c {
            '.' => String::new(),
            '<' => "⟨".into(),
            '>' => "⟩".into(),
            '(' | ')' | '[' | ']' | '|' | '/' => c.to_string(),
            _ => return None,
        })
    }

    fn atom(&mut self) -> Option<Atom> {
        self.deeper()?;
        let out = self.atom_in()?;
        self.depth -= 1;
        Some(out)
    }
    fn atom_in(&mut self) -> Option<Atom> {
        self.blanks();
        let c = self.peek()?;
        if c == '\\' {
            let name = self.command()?;
            self.at += 1 + name.chars().count();
            return self.named(&name);
        }
        self.at += 1;
        Some(match c {
            '{' => Atom::Xml(self.row(&End::Brace)?),
            '}' | '^' | '_' | '#' | '$' => return None,
            '&' => Atom::Gap(chars("&", Face::Italic)),
            '~' => Atom::Gap(chars("\u{A0}", Face::Italic)),
            '-' => Atom::Chars("−".into(), Face::Italic),
            '*' => Atom::Chars("∗".into(), Face::Italic),
            '0'..='9' => {
                let from = self.at - 1;
                while self.peek().is_some_and(|c| c.is_ascii_digit())
                    || (self.peek() == Some('.') && self.s.get(self.at + 1).is_some_and(char::is_ascii_digit))
                {
                    self.at += 1;
                }
                Atom::Chars(self.s[from..self.at].iter().collect(), Face::Italic)
            }
            // Chinese and the like are words, not variables
            c if c.is_alphabetic() && c as u32 >= 0x2E80 => Atom::Chars(c.into(), Face::Words),
            c => Atom::Chars(c.into(), Face::Italic),
        })
    }

    fn named(&mut self, name: &str) -> Option<Atom> {
        if let Some((_, c)) = GREEK.iter().chain(SIGNS).find(|(n, _)| *n == name) {
            return Some(Atom::Chars(
                (*c).into(),
                if c.chars().all(|c| ('Α'..='Ω').contains(&c)) { Face::Upright } else { Face::Italic },
            ));
        }
        if let Some((_, c)) = BIG.iter().find(|(n, _)| *n == name) {
            return Some(Atom::Big(*c));
        }
        if let Some((n, limits)) = FUNCS.iter().find(|(n, _)| *n == name) {
            return Some(Atom::Func(n, *limits));
        }
        if let Some((_, c)) = ACCENTS.iter().find(|(n, _)| *n == name) {
            return Some(Atom::Xml(accent(*c, &self.arg()?)));
        }
        if let Some((_, gap)) = GAPS.iter().find(|(n, _)| *n == name) {
            return Some(Atom::Gap(if gap.is_empty() { String::new() } else { chars(gap, Face::Italic) }));
        }
        let xml = match name {
            "{" | "}" | "%" | "$" | "#" | "&" | "_" => return Some(Atom::Chars(name.into(), Face::Upright)),
            "|" => return Some(Atom::Chars("‖".into(), Face::Italic)),
            "frac" | "dfrac" | "tfrac" | "cfrac" => {
                let (a, b) = (self.arg()?, self.arg()?);
                format!("<m:f><m:num>{a}</m:num><m:den>{b}</m:den></m:f>")
            }
            "binom" | "dbinom" | "tbinom" => {
                let (a, b) = (self.arg()?, self.arg()?);
                let f =
                    format!(r#"<m:f><m:fPr><m:type m:val="noBar"/></m:fPr><m:num>{a}</m:num><m:den>{b}</m:den></m:f>"#);
                fence("(", ")", &[f])
            }
            "sqrt" => {
                self.blanks();
                let deg = if self.peek() == Some('[') {
                    self.at += 1;
                    Some(self.row(&End::Bracket)?)
                } else {
                    None
                };
                let inner = self.arg()?;
                match deg {
                    Some(d) => format!("<m:rad><m:deg>{d}</m:deg>{}</m:rad>", e(&inner)),
                    None => format!(r#"<m:rad><m:radPr><m:degHide m:val="1"/></m:radPr><m:deg/>{}</m:rad>"#, e(&inner)),
                }
            }
            "overline" => bar(true, &self.arg()?),
            "underline" => bar(false, &self.arg()?),
            "overbrace" | "underbrace" => {
                let (top, inner) = (name == "overbrace", self.arg()?);
                let (c, pos, jc) = if top { ('⏞', "top", "bot") } else { ('⏟', "bot", "top") };
                let x = format!(
                    r#"<m:groupChr><m:groupChrPr><m:chr m:val="{c}"/><m:pos m:val="{pos}"/><m:vertJc m:val="{jc}"/></m:groupChrPr>{}</m:groupChr>"#,
                    e(&inner)
                );
                return Some(Atom::Brace(x, top));
            }
            "overset" | "stackrel" => {
                let (a, b) = (self.arg()?, self.arg()?);
                over(&b, &a)
            }
            "underset" => {
                let (a, b) = (self.arg()?, self.arg()?);
                under(&b, &a)
            }
            "xrightarrow" | "xleftarrow" => {
                let arrow = chars(if name == "xrightarrow" { "⟶" } else { "⟵" }, Face::Italic);
                self.blanks();
                let low = if self.peek() == Some('[') {
                    self.at += 1;
                    Some(self.row(&End::Bracket)?)
                } else {
                    None
                };
                let base = low.map_or(arrow.clone(), |l| under(&arrow, &l));
                over(&base, &self.arg()?)
            }
            "boxed" => format!("<m:borderBox>{}</m:borderBox>", e(&self.arg()?)),
            "text" | "textrm" | "textnormal" | "mbox" | "hbox" | "textsf" | "texttt" | "textit" => {
                words(&self.raw()?, Face::Words)?
            }
            "textbf" => words(&self.raw()?, Face::Bold)?,
            "mathrm" | "operatorname" | "mathsf" | "mathtt" => {
                // \operatorname* asks for limits below; one with none is the same
                if self.peek() == Some('*') {
                    self.at += 1;
                }
                self.face(Face::Upright)?
            }
            "mathbf" => self.face(Face::Bold)?,
            "boldsymbol" | "bm" => self.face(Face::BoldItalic)?,
            "mathit" | "mathnormal" => self.arg()?,
            "mathbb" | "mathcal" | "mathscr" | "mathfrak" => {
                let raw = self.raw()?;
                let out: Option<String> =
                    raw.chars().filter(|c| !c.is_whitespace()).map(|c| lettered(c, name)).collect();
                chars(&out?, Face::Upright)
            }
            "left" => {
                let open = self.delimiter()?;
                let mut parts = Vec::new();
                loop {
                    // up to \middle or \right
                    let mut part = String::new();
                    loop {
                        self.blanks();
                        match self.command().as_deref() {
                            Some("right" | "middle") => break,
                            _ => part.push_str(&self.whole()?),
                        }
                    }
                    parts.push(part);
                    if self.take("right") {
                        break;
                    }
                    self.take("middle");
                    if self.delimiter()? != "|" {
                        return None;
                    }
                }
                let close = self.delimiter()?;
                fence(&open, &close, &parts)
            }
            "big" | "Big" | "bigg" | "Bigg" | "bigl" | "bigr" | "Bigl" | "Bigr" | "biggl" | "biggr" | "Biggl"
            | "Biggr" | "bigm" | "Bigm" => return Some(Atom::Chars(self.delimiter()?, Face::Italic)),
            "begin" => return self.environment(),
            "not" => {
                let Atom::Chars(t, f) = self.atom()? else { return None };
                return Some(Atom::Chars(t + "\u{338}", f));
            }
            "pmod" => {
                let inner = self.arg()?;
                format!(
                    "{}{}{inner}{}",
                    chars("\u{2003}(", Face::Upright),
                    chars("mod\u{2009}", Face::Upright),
                    chars(")", Face::Upright)
                )
            }
            "bmod" | "mod" => chars("\u{2005}mod\u{2005}", Face::Upright),
            "tag" => {
                let n = self.raw()?;
                chars(&format!("\u{2003}({n})"), Face::Words)
            }
            // colours and sizes change nothing an equation says
            "textcolor" => {
                self.raw()?;
                self.arg()?
            }
            "color" | "label" => {
                self.raw()?;
                return Some(Atom::Gap(String::new()));
            }
            "displaystyle" | "textstyle" | "scriptstyle" | "scriptscriptstyle" | "nonumber" | "notag" => {
                return Some(Atom::Gap(String::new()));
            }
            _ => return None,
        };
        Some(Atom::Xml(xml))
    }

    /// A group in another face: letters only. One that holds more (a command, a script) is set as it would be anyway.
    fn face(&mut self, face: Face) -> Option<String> {
        self.blanks();
        let from = self.at;
        let raw = self.raw()?;
        if raw.chars().any(|c| "\\^_{}&~$%".contains(c)) {
            self.at = from;
            return self.arg();
        }
        let text: String = raw.chars().filter(|c| !c.is_whitespace()).collect();
        Some(chars(&text, face))
    }

    fn environment(&mut self) -> Option<Atom> {
        let name = self.raw()?;
        let mut jc = vec!["center"];
        let kind = name.trim_end_matches('*');
        if kind == "array" {
            let spec = self.raw()?;
            jc = spec
                .chars()
                .filter_map(|c| match c {
                    'l' => Some("left"),
                    'c' => Some("center"),
                    'r' => Some("right"),
                    _ => None,
                })
                .collect();
        } else if kind == "alignedat" || kind == "alignat" {
            self.raw()?;
        }
        let rows = self.rows(&End::Env(name.clone()), '\0')?;
        Some(Atom::Xml(match kind {
            "matrix" | "smallmatrix" | "array" => matrix(&rows, &jc),
            "pmatrix" => fence("(", ")", &[matrix(&rows, &jc)]),
            "bmatrix" => fence("[", "]", &[matrix(&rows, &jc)]),
            "Bmatrix" => fence("{", "}", &[matrix(&rows, &jc)]),
            "vmatrix" => fence("|", "|", &[matrix(&rows, &jc)]),
            "Vmatrix" => fence("‖", "‖", &[matrix(&rows, &jc)]),
            "cases" => fence("{", "", &[matrix(&rows, &["left"])]),
            "rcases" => fence("", "}", &[matrix(&rows, &["left"])]),
            "aligned" | "align" | "split" | "gathered" | "gather" | "eqnarray" | "alignedat" | "alignat"
            | "equation" | "multline" => {
                if rows.len() == 1 {
                    rows[0].concat()
                } else {
                    array(&rows)
                }
            }
            _ => return None,
        }))
    }
}

fn plain(a: Atom) -> String {
    match a {
        Atom::Chars(t, f) => chars(&t, f),
        Atom::Xml(x) | Atom::Gap(x) | Atom::Brace(x, _) => x,
        Atom::Big(c) => chars(&c.to_string(), Face::Italic),
        Atom::Func(n, _) => chars(n, Face::Upright),
    }
}

/// `\text{…}`: words, and the maths a `$…$` among them holds.
fn words(raw: &str, face: Face) -> Option<String> {
    let mut out = String::new();
    for (k, part) in raw.split('$').enumerate() {
        if part.is_empty() {
            continue;
        }
        if k % 2 == 1 {
            let mut r = Reader { s: part.chars().collect(), at: 0, depth: 1 };
            out.push_str(&r.row(&End::Whole)?);
            continue;
        }
        let part =
            part.replace("\\ ", " ").replace("\\%", "%").replace("\\_", "_").replace("\\&", "&").replace('~', "\u{A0}");
        if part.contains('\\') || part.contains('{') {
            return None;
        }
        out.push_str(&chars(&part, face));
    }
    Some(out)
}

/// A letter in one of TeX's alphabets, as the character Unicode has for it.
fn lettered(c: char, alphabet: &str) -> Option<char> {
    let known: &[(char, char)] = match alphabet {
        "mathbb" => &[('C', 'ℂ'), ('H', 'ℍ'), ('N', 'ℕ'), ('P', 'ℙ'), ('Q', 'ℚ'), ('R', 'ℝ'), ('Z', 'ℤ')],
        "mathfrak" => &[('C', 'ℭ'), ('H', 'ℌ'), ('I', 'ℑ'), ('R', 'ℜ'), ('Z', 'ℨ')],
        _ => &[
            ('B', 'ℬ'),
            ('E', 'ℰ'),
            ('F', 'ℱ'),
            ('H', 'ℋ'),
            ('I', 'ℐ'),
            ('L', 'ℒ'),
            ('M', 'ℳ'),
            ('R', 'ℛ'),
            ('e', 'ℯ'),
            ('g', 'ℊ'),
            ('o', 'ℴ'),
        ],
    };
    if let Some((_, l)) = known.iter().find(|(k, _)| *k == c) {
        return Some(*l);
    }
    let base = match alphabet {
        "mathbb" => 0x1D538,
        "mathfrak" => 0x1D504,
        _ => 0x1D49C,
    };
    match c {
        'A'..='Z' => char::from_u32(base + (c as u32 - 'A' as u32)),
        'a'..='z' => char::from_u32(base + 26 + (c as u32 - 'a' as u32)),
        '0'..='9' if alphabet == "mathbb" => char::from_u32(0x1D7D8 + (c as u32 - '0' as u32)),
        _ => None,
    }
}

const ACCENTS: &[(&str, char)] = &[
    ("hat", '\u{302}'),
    ("widehat", '\u{302}'),
    ("tilde", '\u{303}'),
    ("widetilde", '\u{303}'),
    ("bar", '\u{305}'),
    ("vec", '\u{20D7}'),
    ("overrightarrow", '\u{20D7}'),
    ("overleftarrow", '\u{20D6}'),
    ("dot", '\u{307}'),
    ("ddot", '\u{308}'),
    ("dddot", '\u{20DB}'),
    ("check", '\u{30C}'),
    ("breve", '\u{306}'),
    ("acute", '\u{301}'),
    ("grave", '\u{300}'),
    ("mathring", '\u{30A}'),
];
const GAPS: &[(&str, &str)] = &[
    (",", "\u{2009}"),
    ("thinspace", "\u{2009}"),
    (":", "\u{2005}"),
    (">", "\u{2005}"),
    (";", "\u{2004}"),
    ("!", ""),
    (" ", "\u{A0}"),
    ("\n", "\u{A0}"),
    ("quad", "\u{2003}"),
    ("qquad", "\u{2003}\u{2003}"),
];
const BIG: &[(&str, char)] = &[
    ("sum", '∑'),
    ("prod", '∏'),
    ("coprod", '∐'),
    ("int", '∫'),
    ("iint", '∬'),
    ("iiint", '∭'),
    ("oint", '∮'),
    ("oiint", '∯'),
    ("bigcup", '⋃'),
    ("bigcap", '⋂'),
    ("bigvee", '⋁'),
    ("bigwedge", '⋀'),
    ("bigoplus", '⨁'),
    ("bigotimes", '⨂'),
    ("bigsqcup", '⨆'),
];
/// The names TeX sets upright, and whether what stands below one goes under it.
const FUNCS: &[(&str, bool)] = &[
    ("sin", false),
    ("cos", false),
    ("tan", false),
    ("cot", false),
    ("sec", false),
    ("csc", false),
    ("arcsin", false),
    ("arccos", false),
    ("arctan", false),
    ("sinh", false),
    ("cosh", false),
    ("tanh", false),
    ("coth", false),
    ("log", false),
    ("ln", false),
    ("lg", false),
    ("exp", false),
    ("dim", false),
    ("ker", false),
    ("deg", false),
    ("hom", false),
    ("arg", false),
    ("det", true),
    ("gcd", true),
    ("lim", true),
    ("max", true),
    ("min", true),
    ("sup", true),
    ("inf", true),
    ("limsup", true),
    ("liminf", true),
    ("Pr", true),
];
const GREEK: &[(&str, &str)] = &[
    ("alpha", "α"),
    ("beta", "β"),
    ("gamma", "γ"),
    ("delta", "δ"),
    ("epsilon", "ϵ"),
    ("varepsilon", "ε"),
    ("zeta", "ζ"),
    ("eta", "η"),
    ("theta", "θ"),
    ("vartheta", "ϑ"),
    ("iota", "ι"),
    ("kappa", "κ"),
    ("lambda", "λ"),
    ("mu", "μ"),
    ("nu", "ν"),
    ("xi", "ξ"),
    ("omicron", "ο"),
    ("pi", "π"),
    ("varpi", "ϖ"),
    ("rho", "ρ"),
    ("varrho", "ϱ"),
    ("sigma", "σ"),
    ("varsigma", "ς"),
    ("tau", "τ"),
    ("upsilon", "υ"),
    ("phi", "ϕ"),
    ("varphi", "φ"),
    ("chi", "χ"),
    ("psi", "ψ"),
    ("omega", "ω"),
    ("Gamma", "Γ"),
    ("Delta", "Δ"),
    ("Theta", "Θ"),
    ("Lambda", "Λ"),
    ("Xi", "Ξ"),
    ("Pi", "Π"),
    ("Sigma", "Σ"),
    ("Upsilon", "Υ"),
    ("Phi", "Φ"),
    ("Psi", "Ψ"),
    ("Omega", "Ω"),
];
const SIGNS: &[(&str, &str)] = &[
    ("cdot", "⋅"),
    ("times", "×"),
    ("div", "÷"),
    ("pm", "±"),
    ("mp", "∓"),
    ("ast", "∗"),
    ("star", "⋆"),
    ("circ", "∘"),
    ("bullet", "∙"),
    ("oplus", "⊕"),
    ("ominus", "⊖"),
    ("otimes", "⊗"),
    ("oslash", "⊘"),
    ("odot", "⊙"),
    ("cap", "∩"),
    ("cup", "∪"),
    ("sqcap", "⊓"),
    ("sqcup", "⊔"),
    ("wedge", "∧"),
    ("land", "∧"),
    ("vee", "∨"),
    ("lor", "∨"),
    ("neg", "¬"),
    ("lnot", "¬"),
    ("setminus", "∖"),
    ("wr", "≀"),
    ("dagger", "†"),
    ("ddagger", "‡"),
    ("le", "≤"),
    ("leq", "≤"),
    ("leqslant", "⩽"),
    ("ge", "≥"),
    ("geq", "≥"),
    ("geqslant", "⩾"),
    ("lt", "<"),
    ("gt", ">"),
    ("ne", "≠"),
    ("neq", "≠"),
    ("ll", "≪"),
    ("gg", "≫"),
    ("approx", "≈"),
    ("equiv", "≡"),
    ("cong", "≅"),
    ("sim", "∼"),
    ("simeq", "≃"),
    ("asymp", "≍"),
    ("propto", "∝"),
    ("doteq", "≐"),
    ("triangleq", "≜"),
    ("coloneqq", "≔"),
    ("prec", "≺"),
    ("succ", "≻"),
    ("preceq", "⪯"),
    ("succeq", "⪰"),
    ("lesssim", "≲"),
    ("gtrsim", "≳"),
    ("in", "∈"),
    ("notin", "∉"),
    ("ni", "∋"),
    ("subset", "⊂"),
    ("supset", "⊃"),
    ("subseteq", "⊆"),
    ("supseteq", "⊇"),
    ("subsetneq", "⊊"),
    ("supsetneq", "⊋"),
    ("mid", "∣"),
    ("nmid", "∤"),
    ("parallel", "∥"),
    ("perp", "⊥"),
    ("bot", "⊥"),
    ("top", "⊤"),
    ("vdash", "⊢"),
    ("dashv", "⊣"),
    ("models", "⊨"),
    ("vDash", "⊨"),
    ("to", "→"),
    ("rightarrow", "→"),
    ("gets", "←"),
    ("leftarrow", "←"),
    ("leftrightarrow", "↔"),
    ("Rightarrow", "⇒"),
    ("Leftarrow", "⇐"),
    ("Leftrightarrow", "⇔"),
    ("implies", "⟹"),
    ("impliedby", "⟸"),
    ("iff", "⟺"),
    ("longrightarrow", "⟶"),
    ("longleftarrow", "⟵"),
    ("longleftrightarrow", "⟷"),
    ("Longrightarrow", "⟹"),
    ("Longleftarrow", "⟸"),
    ("Longleftrightarrow", "⟺"),
    ("mapsto", "↦"),
    ("longmapsto", "⟼"),
    ("hookrightarrow", "↪"),
    ("hookleftarrow", "↩"),
    ("rightharpoonup", "⇀"),
    ("rightharpoondown", "⇁"),
    ("rightleftharpoons", "⇌"),
    ("uparrow", "↑"),
    ("downarrow", "↓"),
    ("updownarrow", "↕"),
    ("Uparrow", "⇑"),
    ("Downarrow", "⇓"),
    ("nearrow", "↗"),
    ("searrow", "↘"),
    ("rightsquigarrow", "⇝"),
    ("forall", "∀"),
    ("exists", "∃"),
    ("nexists", "∄"),
    ("emptyset", "∅"),
    ("varnothing", "∅"),
    ("infty", "∞"),
    ("partial", "∂"),
    ("nabla", "∇"),
    ("hbar", "ℏ"),
    ("ell", "ℓ"),
    ("Re", "ℜ"),
    ("Im", "ℑ"),
    ("wp", "℘"),
    ("aleph", "ℵ"),
    ("imath", "ı"),
    ("jmath", "ȷ"),
    ("angle", "∠"),
    ("measuredangle", "∡"),
    ("triangle", "△"),
    ("square", "□"),
    ("blacksquare", "■"),
    ("diamond", "⋄"),
    ("therefore", "∴"),
    ("because", "∵"),
    ("prime", "′"),
    ("degree", "°"),
    ("cdots", "⋯"),
    ("dots", "…"),
    ("ldots", "…"),
    ("dotsc", "…"),
    ("dotsb", "⋯"),
    ("vdots", "⋮"),
    ("ddots", "⋱"),
    ("colon", ":"),
    ("lbrace", "{"),
    ("rbrace", "}"),
    ("lbrack", "["),
    ("rbrack", "]"),
    ("langle", "⟨"),
    ("rangle", "⟩"),
    ("lfloor", "⌊"),
    ("rfloor", "⌋"),
    ("lceil", "⌈"),
    ("rceil", "⌉"),
    ("vert", "|"),
    ("lvert", "|"),
    ("rvert", "|"),
    ("Vert", "‖"),
    ("lVert", "‖"),
    ("rVert", "‖"),
    ("backslash", "\\"),
    ("checkmark", "✓"),
];

#[cfg(test)]
mod tests {
    use super::omml;

    fn words(src: &str) -> String {
        let x = omml(src, false).unwrap_or_else(|| panic!("{src}: not read"));
        let mut out = String::new();
        for part in x.split("<m:t xml:space=\"preserve\">").skip(1) {
            out.push_str(part.split("</m:t>").next().unwrap());
        }
        out
    }

    #[test]
    fn what_notes_write_becomes_office_math() {
        for (src, want) in [
            (
                r"\hat f(\xi)=\int_{-\infty}^{\infty} f(x)\,e^{-2\pi i x\xi}\,dx",
                "f(ξ)=−∞∞f(x)\u{2009}e−2πixξ\u{2009}dx",
            ),
            (r"\frac{a}{b}+\sqrt[3]{x}", "ab+3x"),
            (r"\begin{pmatrix}a&b\\c&d\end{pmatrix}", "abcd"),
            (r"|x|=\begin{cases}x&x\ge0\\-x&x<0\end{cases}", "|x|=xx≥0−xx&lt;0"),
            (r"\begin{aligned}a&=b\\&=c\end{aligned}", "a&amp;=b&amp;=c"),
            (r"\left\{x\,\middle|\,x>0\right\}", "x\u{2009}\u{2009}x&gt;0"),
            (r"\lim_{x\to0}\frac{\sin x}{x}=1", "limx→0sinxx=1"),
            (r"\mathbb{R}^n,\ \mathcal L,\ \mathbf{v}", "ℝn,\u{a0}ℒ,\u{a0}v"),
            (r"f''(x) \text{ 当 $x>0$ 时}", "f′′(x) 当 x&gt;0 时"),
            (r"\sum_{i=1}^n", "i=1n\u{200b}"),
            (r"a \not= b \tag{3}", "a=\u{338}b\u{2003}(3)"),
            (r"50\% \text{折}", "50%折"),
        ] {
            assert_eq!(words(src), want, "{src}");
        }
        assert!(omml(r"\vec v", false).unwrap().contains("m:acc"));
        assert!(omml("x", true).unwrap().starts_with("<m:oMathPara xmlns:m="));
    }

    /// A command that is not known gives the equation back to the caller whole.
    #[test]
    fn what_is_not_known_is_not_guessed_at() {
        for src in [r"\ce{H2O}", r"\begin{tikzcd}a\end{tikzcd}", "a^", "{a", r"\left( a", "", r"\frac{a}", "}"] {
            assert_eq!(omml(src, false), None, "{src}");
        }
        for deep in ["{", r"\sum", r"\hat", r"\left(", "x^{"] {
            assert_eq!(omml(&deep.repeat(5000), false), None);
        }
    }
}
