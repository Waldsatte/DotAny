//! The words of one paragraph: emphasis, code, links, maths, footnotes, highlights, the few HTML elements that only
//! shape text, and pictures among the words. What is not read as any of these stays as the characters it is written in.

use super::read::{Refs, is_html_block, label};
use super::tex;
use crate::docx::{Font, Link, MATH_CHAR, Math, Run};

/// The article's light block behind inline code, and the grey behind marked words.
pub const CODE_FILL: &str = "E2E0DA";
pub const MARK_FILL: &str = "CCCBC7";
pub const MONO: &str = "Consolas";

pub enum Out {
    Run(Run),
    Picture(Picture),
    /// A footnote, by its label
    Cited(String),
    /// A footnote written where it stands: `^[words]`
    Noted(String),
}
pub struct Picture {
    pub target: String,
    pub alt: String,
    pub width: Option<u32>,
    pub height: Option<u32>,
    /// As the file writes it, for one that can't be shown
    pub raw: String,
}

#[derive(Clone, Copy, PartialEq)]
enum Look {
    Bold,
    Italic,
    Under,
    Strike,
    Mark,
    Sup,
    Sub,
    Code,
}
enum Piece {
    Text(String),
    Done(Out),
    Delim(Delim),
    /// An HTML element that opens or closes a look
    Tag(Look, bool),
    /// `<a href>` and `</a>`
    Anchor(Option<String>),
}
struct Delim {
    c: char,
    n: usize,
    orig: usize,
    open: bool,
    close: bool,
    opens: Vec<Look>,
    closes: Vec<Look>,
}
struct Bracket {
    at: usize,
    image: bool,
    active: bool,
    delims: usize,
    src: usize,
}

const ASCII_PUNCT: &str = "!\"#$%&'()*+,-./:;<=>?@[\\]^_`{|}~";
fn space(c: Option<char>) -> bool {
    c.is_none_or(char::is_whitespace)
}
fn punct(c: Option<char>) -> bool {
    c.is_some_and(|c| !c.is_alphanumeric() && !c.is_whitespace() && !is_mark(c))
}
/// Combining marks and joiners belong to the letter before them.
fn is_mark(c: char) -> bool {
    matches!(c as u32, 0x300..=0x36F | 0x200C..=0x200D | 0x20D0..=0x20FF | 0xFE00..=0xFE0F)
}
fn text_of(s: &[char]) -> String {
    s.iter().collect()
}
fn find(s: &[char], from: usize, what: &str) -> Option<usize> {
    let what: Vec<char> = what.chars().collect();
    (from..(s.len() + 1).saturating_sub(what.len())).find(|i| s[*i..*i + what.len()] == what[..])
}
fn starts(s: &[char], at: usize, what: &str) -> bool {
    what.chars().enumerate().all(|(k, c)| s.get(at + k) == Some(&c))
}

/// `html`: the words of an HTML block, where Markdown's own marks are only characters.
pub fn read(src: &str, refs: &Refs, html: bool) -> Vec<Out> {
    let mut r = Reader { s: src.chars().collect(), refs, pieces: Vec::new(), delims: Vec::new(), brackets: Vec::new() };
    r.run(html);
    r.emphasis(0);
    flatten(r.pieces)
}

struct Reader<'a> {
    s: Vec<char>,
    refs: &'a Refs,
    pieces: Vec<Piece>,
    /// Where the delimiter runs stand among the pieces
    delims: Vec<usize>,
    brackets: Vec<Bracket>,
}

impl Reader<'_> {
    fn text(&mut self, t: &str) {
        match self.pieces.last_mut() {
            Some(Piece::Text(s)) => s.push_str(t),
            _ => self.pieces.push(Piece::Text(t.into())),
        }
    }
    fn done(&mut self, o: Out) {
        self.pieces.push(Piece::Done(o));
    }

    fn run(&mut self, html: bool) {
        let mut i = 0;
        while i < self.s.len() {
            let c = self.s[i];
            let special = match c {
                '<' => self.angle(i),
                '&' => entity(&self.s[i..]).map(|(t, n)| {
                    self.text(&t);
                    i + n
                }),
                '\n' => {
                    if let Some(Piece::Text(t)) = self.pieces.last_mut() {
                        t.truncate(t.trim_end_matches(' ').len());
                    }
                    self.text(if html { " " } else { "\n" });
                    Some(i + 1 + self.s[i + 1..].iter().take_while(|c| **c == ' ').count())
                }
                _ if html => None,
                '\\' => match self.s.get(i + 1) {
                    Some('\n') => Some(i + 1),
                    Some(n) if ASCII_PUNCT.contains(*n) => {
                        let n = n.to_string();
                        self.text(&n);
                        Some(i + 2)
                    }
                    _ => None,
                },
                '`' => Some(self.code(i)),
                '$' => self.maths(i),
                '^' if self.s.get(i + 1) == Some(&'[') => find(&self.s, i + 2, "]").map(|end| {
                    self.done(Out::Noted(text_of(&self.s[i + 2..end])));
                    end + 1
                }),
                '!' if self.s.get(i + 1) == Some(&'[') => Some(self.wiki(i, true).unwrap_or_else(|| {
                    self.open(i + 2, true);
                    i + 2
                })),
                '[' => Some(self.wiki(i, false).or_else(|| self.cited(i)).unwrap_or_else(|| {
                    self.open(i + 1, false);
                    i + 1
                })),
                ']' => self.close(i),
                '*' | '_' | '~' | '=' => Some(self.delim(i)),
                'h' | 'w' | 'H' | 'W' if i == 0 || !self.s[i - 1].is_ascii_alphanumeric() => self.bare(i),
                _ => None,
            };
            match special {
                Some(to) => i = to,
                None => {
                    self.text(&c.to_string());
                    i += 1;
                }
            }
        }
    }

    fn open(&mut self, src: usize, image: bool) {
        self.brackets.push(Bracket { at: self.pieces.len(), image, active: true, delims: self.delims.len(), src });
        self.pieces.push(Piece::Text(if image { "![".into() } else { "[".into() }));
        // the words after it are pieces of their own
        self.pieces.push(Piece::Text(String::new()));
    }

    fn code(&mut self, i: usize) -> usize {
        let n = self.s[i..].iter().take_while(|c| **c == '`').count();
        let mut at = i + n;
        while at < self.s.len() {
            if self.s[at] != '`' {
                at += 1;
                continue;
            }
            let m = self.s[at..].iter().take_while(|c| **c == '`').count();
            if m == n {
                let code = text_of(&self.s[i + n..at]).replace('\n', " ");
                let inner = code.strip_prefix(' ').and_then(|c| c.strip_suffix(' ')).filter(|c| !c.trim().is_empty());
                let run = Run { t: inner.unwrap_or(&code).into(), ..code_look() };
                self.done(Out::Run(run));
                return at + n;
            }
            at += m;
        }
        self.text(&"`".repeat(n));
        i + n
    }

    fn maths(&mut self, i: usize) -> Option<usize> {
        let two = self.s.get(i + 1) == Some(&'$');
        let from = i + if two { 2 } else { 1 };
        let mut end = from;
        // the closing mark: not escaped, and for a single one no space before it and no digit after ($5 and $10)
        loop {
            match self.s.get(end)? {
                '\\' => end += 1,
                '\n' if self.s.get(end + 1) == Some(&'\n') => return None,
                '$' if two && self.s.get(end + 1) != Some(&'$') => {}
                '$' => break,
                _ => {}
            }
            end += 1;
        }
        let src = text_of(&self.s[from..end]);
        let after = end + if two { 2 } else { 1 };
        let words = src.trim();
        if words.is_empty()
            || (!two && (words.len() != src.len() || self.s.get(after).is_some_and(char::is_ascii_digit)))
        {
            return None;
        }
        match equation(words, false) {
            Some(run) => self.done(Out::Run(run)),
            None => {
                let raw = text_of(&self.s[i..after]);
                self.text(&raw);
            }
        }
        Some(after)
    }

    /// Obsidian's links and embeds: `[[note#heading|words]]`, `![[picture.png|480]]`.
    fn wiki(&mut self, i: usize, embed: bool) -> Option<usize> {
        let from = i + if embed { 3 } else { 2 };
        if self.s.get(from - 1) != Some(&'[') {
            return None;
        }
        let end = find(&self.s, from, "]]")?;
        let inner = text_of(&self.s[from..end]);
        if inner.trim().is_empty() || inner.contains(['\n', '[']) {
            return None;
        }
        let (to, shown) = inner.split_once('|').map_or((inner.as_str(), None), |(a, b)| (a, Some(b)));
        if embed && is_picture(to) {
            let (width, height) = shown.map_or((None, None), size);
            self.done(Out::Picture(Picture {
                target: to.trim().into(),
                alt: file_name(to).into(),
                width,
                height,
                raw: text_of(&self.s[i..end + 2]),
            }));
        } else {
            let words = match shown.map(str::trim).filter(|s| !s.is_empty()) {
                Some(w) => w.to_string(),
                None => to.trim().trim_start_matches('#').replace("#^", " > ").replace('#', " > "),
            };
            self.text(&words);
        }
        Some(end + 2)
    }

    fn cited(&mut self, i: usize) -> Option<usize> {
        if self.s.get(i + 1) != Some(&'^') {
            return None;
        }
        let end = find(&self.s, i + 2, "]")?;
        let id = label(&text_of(&self.s[i + 2..end]));
        if !self.refs.notes.contains_key(&id) {
            return None;
        }
        self.done(Out::Cited(id));
        Some(end + 1)
    }

    fn close(&mut self, i: usize) -> Option<usize> {
        let op = self.brackets.pop().filter(|b| b.active)?;
        let words = text_of(&self.s[op.src..i]);
        let (href, end) = self.address(i + 1, &words)?;
        self.emphasis(op.delims);
        self.delims.truncate(op.delims);
        let inner = flatten(self.pieces.split_off(op.at).into_iter().skip(1).collect());
        if op.image {
            let mut alt: String = inner.iter().map(words_in).collect();
            // Obsidian writes a picture's width after its words: ![words|480](picture.png)
            let (mut width, mut height) = (None, None);
            if let Some((a, b)) = alt.rsplit_once('|').map(|(a, b)| (a.to_string(), b.to_string())) {
                (width, height) = size(&b);
                if width.is_some() {
                    alt = a;
                }
            } else if size(&alt).0.is_some() {
                (width, height) = size(&alt);
                alt = String::new();
            }
            let raw = text_of(&self.s[op.src - 2..end]);
            self.done(Out::Picture(Picture { target: href, alt, width, height, raw }));
        } else {
            for o in inner {
                self.done(linked(o, &href));
            }
            // no link inside a link
            self.brackets.iter_mut().filter(|b| !b.image).for_each(|b| b.active = false);
        }
        Some(end)
    }

    /// The address after a closing bracket: `(destination "title")`, `[label]`, `[]` or nothing (the words are the
    /// label), and where it ends.
    fn address(&self, i: usize, words: &str) -> Option<(String, usize)> {
        let s = &self.s;
        let blanks = |mut j: usize| {
            while s.get(j).is_some_and(|c| c.is_whitespace()) {
                j += 1;
            }
            j
        };
        if s.get(i) == Some(&'(') {
            let mut j = blanks(i + 1);
            let href;
            if s.get(j) == Some(&'<') {
                let end = find(s, j, ">")?;
                href = text_of(&s[j + 1..end]);
                j = end + 1;
            } else {
                let from = j;
                let mut deep = 0;
                while let Some(c) = s.get(j) {
                    match c {
                        '\\' if s.get(j + 1).is_some_and(|c| ASCII_PUNCT.contains(*c)) => j += 1,
                        c if c.is_whitespace() => {
                            // a picture's name with spaces in it, as people write it
                            let close = s[j..].iter().position(|c| *c == ')')?;
                            let rest = text_of(&s[j..j + close]);
                            if rest.contains(['"', '\'', '\n', '(']) || !is_picture(&rest) {
                                break;
                            }
                            j += close - 1;
                        }
                        '(' => deep += 1,
                        ')' if deep == 0 => break,
                        ')' => deep -= 1,
                        _ => {}
                    }
                    j += 1;
                }
                href = text_of(&s[from..j]);
            }
            let k = blanks(j);
            if let Some(q) = s.get(k).filter(|c| k > j && "\"'(".contains(**c)) {
                let q = if *q == '(' { ')' } else { *q };
                let mut m = k + 1;
                while *s.get(m)? != q {
                    m += if s[m] == '\\' { 2 } else { 1 };
                }
                j = blanks(m + 1);
            } else {
                j = k;
            }
            return (s.get(j) == Some(&')')).then(|| (unescape(&href), j + 1));
        }
        let mut name = words.to_string();
        let mut end = i;
        if s.get(i) == Some(&'[') {
            if let Some(close) = find(s, i, "]") {
                let l = text_of(&s[i + 1..close]);
                if !l.trim().is_empty() {
                    name = l;
                }
                end = close + 1;
            }
        }
        self.refs.links.get(&label(&name)).map(|h| (unescape(h), end))
    }

    fn delim(&mut self, i: usize) -> usize {
        let c = self.s[i];
        let n = self.s[i..].iter().take_while(|x| **x == c).count();
        let before = i.checked_sub(1).map(|k| self.s[k]);
        let after = self.s.get(i + n).copied();
        let left = !space(after) && (!punct(after) || space(before) || punct(before));
        let right = !space(before) && (!punct(before) || space(after) || punct(after));
        let (open, close) = match c {
            '_' => (left && (!right || punct(before)), right && (!left || punct(after))),
            // Chinese has no spaces between its words: ==重点，== is marked all the same
            '=' => (!space(after), !space(before)),
            _ => (left, right),
        };
        let marks = match c {
            '~' => n <= 2,
            '=' => n == 2,
            _ => true,
        };
        if !marks || !(open || close) {
            self.text(&c.to_string().repeat(n));
            return i + n;
        }
        self.delims.push(self.pieces.len());
        self.pieces.push(Piece::Delim(Delim { c, n, orig: n, open, close, opens: vec![], closes: vec![] }));
        i + n
    }

    /// CommonMark's emphasis over the delimiter runs from `bottom` on.
    fn emphasis(&mut self, bottom: usize) {
        let runs = self.delims[bottom.min(self.delims.len())..].to_vec();
        // where a search for an opener of each kind last came up empty: no need to look below it again
        let mut floors: std::collections::HashMap<(char, bool, usize), usize> = Default::default();
        let mut ci = 0;
        while ci < runs.len() {
            let (c, n, orig, both) = match &self.pieces[runs[ci]] {
                Piece::Delim(d) if d.close && d.n > 0 => (d.c, d.n, d.orig, d.open),
                _ => {
                    ci += 1;
                    continue;
                }
            };
            let kind = (c, both, orig % 3);
            let floor = floors.get(&kind).copied().unwrap_or(0);
            let found = (floor..ci).rev().find(|k| match &self.pieces[runs[*k]] {
                Piece::Delim(o) if o.c == c && o.open && o.n > 0 => {
                    if c == '~' || c == '=' {
                        o.n == n
                    } else {
                        !((o.close || both) && (o.orig + orig) % 3 == 0 && (o.orig % 3 != 0 || orig % 3 != 0))
                    }
                }
                _ => false,
            });
            let Some(k) = found else {
                floors.insert(kind, ci);
                ci += 1;
                continue;
            };
            let have = match &self.pieces[runs[k]] {
                Piece::Delim(o) => o.n,
                _ => 0,
            };
            let (used, look) = match c {
                '~' => (n, Look::Strike),
                '=' => (n, Look::Mark),
                _ if have >= 2 && n >= 2 => (2, Look::Bold),
                _ => (1, Look::Italic),
            };
            for (at, opening) in [(runs[k], true), (runs[ci], false)] {
                if let Piece::Delim(d) = &mut self.pieces[at] {
                    d.n -= used;
                    if opening { d.opens.push(look) } else { d.closes.push(look) }
                }
            }
            // the runs between them can no longer match anything outside
            for at in &runs[k + 1..ci] {
                if let Piece::Delim(d) = &mut self.pieces[*at] {
                    (d.open, d.close) = (false, false);
                }
            }
            if n == used {
                ci += 1;
            }
        }
    }

    /// `<https://…>`, `<name@place>`, a comment, or an element that only shapes text.
    fn angle(&mut self, i: usize) -> Option<usize> {
        if starts(&self.s, i, "<!--") {
            return find(&self.s, i + 4, "-->").map(|e| e + 3);
        }
        // an attribute's value may hold a > of its own
        let mut quoted = None;
        let mut end = i + 1;
        loop {
            let c = *self.s.get(end)?;
            match quoted {
                Some(q) if c == q => quoted = None,
                Some(_) => {}
                None if c == '>' => break,
                None if c == '<' => return None,
                None if (c == '"' || c == '\'') && self.s[end - 1] == '=' => quoted = Some(c),
                None => {}
            }
            end += 1;
        }
        let inner = text_of(&self.s[i + 1..end]);
        if !inner.contains(char::is_whitespace) {
            if inner.contains("://") || inner.starts_with("mailto:") {
                let run = Run { t: inner.clone(), ..Default::default() };
                self.done(linked(Out::Run(run), &inner));
                return Some(end + 1);
            }
            if inner
                .split_once('@')
                .is_some_and(|(a, b)| !a.is_empty() && b.contains('.') && !inner.contains(['/', ':']))
            {
                let run = Run { t: inner.clone(), ..Default::default() };
                self.done(linked(Out::Run(run), &format!("mailto:{inner}")));
                return Some(end + 1);
            }
        }
        let closing = inner.starts_with('/');
        let body = inner.trim_start_matches('/');
        let name: String = body.chars().take_while(char::is_ascii_alphanumeric).collect::<String>().to_lowercase();
        let after = body[name.len()..].chars().next();
        if name.is_empty() || !(after.is_none() || after == Some('/') || space(after)) {
            return None;
        }
        let look = match name.as_str() {
            "b" | "strong" => Look::Bold,
            "i" | "em" | "cite" | "dfn" | "var" => Look::Italic,
            "u" | "ins" => Look::Under,
            "s" | "del" | "strike" => Look::Strike,
            "mark" => Look::Mark,
            "sup" => Look::Sup,
            "sub" => Look::Sub,
            "code" | "kbd" | "samp" | "tt" => Look::Code,
            "br" => {
                self.text("\n");
                // the line break the file has after it is the same one
                return Some(end + 1 + usize::from(self.s.get(end + 1) == Some(&'\n')));
            }
            "img" if !closing => {
                let px = |n| attr(body, n).and_then(|v| v.trim_end_matches("px").parse::<u32>().ok());
                self.done(Out::Picture(Picture {
                    target: attr(body, "src").unwrap_or_default(),
                    alt: attr(body, "alt").unwrap_or_default(),
                    width: px("width"),
                    height: px("height"),
                    raw: format!("<{inner}>"),
                }));
                return Some(end + 1);
            }
            "a" => {
                self.pieces.push(Piece::Anchor(if closing { None } else { attr(body, "href") }));
                return Some(end + 1);
            }
            "script" | "style" if !closing => {
                let rest = text_of(&self.s[end..]).to_lowercase();
                let close = format!("</{name}>");
                let skip = rest.find(&close).map(|k| rest[..k].chars().count() + close.chars().count());
                return Some(skip.map_or(self.s.len(), |k| end + k));
            }
            "span" | "font" | "small" | "abbr" | "bdi" | "bdo" | "q" | "time" | "wbr" | "script" | "style" => {
                return Some(end + 1);
            }
            n if is_html_block(n) => return Some(end + 1),
            // something that only looks like an element (Vec<String>) is words
            _ => return None,
        };
        self.pieces.push(Piece::Tag(look, !closing));
        Some(end + 1)
    }

    /// A web address written bare, without the punctuation after it.
    fn bare(&mut self, i: usize) -> Option<usize> {
        let lower = text_of(&self.s[i..self.s.len().min(i + 8)]).to_lowercase();
        let web = lower.starts_with("http://") || lower.starts_with("https://");
        if !web && !lower.starts_with("www.") {
            return None;
        }
        // Chinese goes on right after an address, so its punctuation ends one
        let mut end = i + self.s[i..]
            .iter()
            .take_while(|c| !c.is_whitespace() && !"<>[]`|，。；：、！？（）《》“”".contains(**c))
            .count();
        loop {
            let url = &self.s[i..end];
            let last = *url.last()?;
            let unpaired =
                last == ')' && url.iter().filter(|c| **c == ')').count() > url.iter().filter(|c| **c == '(').count();
            if !"?!.,:*_~'\";=".contains(last) && !unpaired {
                break;
            }
            end -= 1;
        }
        let url = text_of(&self.s[i..end]);
        let host = url.split_once("://").map_or(url.as_str(), |(_, h)| h);
        if host.len() < 4 || (!web && !host[4..].contains('.')) {
            return None;
        }
        let href = if web { url.clone() } else { format!("http://{url}") };
        self.done(linked(Out::Run(Run { t: url, ..Default::default() }), &href));
        Some(end)
    }
}

/// The pieces as runs, each with the looks open where it stands.
fn flatten(pieces: Vec<Piece>) -> Vec<Out> {
    let mut on = [0i32; 8];
    let mut href: Option<String> = None;
    let mut out: Vec<Out> = Vec::new();
    let mut put = |o: Out, on: &[i32; 8], href: &Option<String>| {
        let mut o = o;
        if let Out::Run(r) = &mut o {
            if r.t.is_empty() {
                return;
            }
            let has = |l: Look| on[l as usize] > 0;
            if has(Look::Code) && r.shd.is_none() && r.math.is_none() {
                let look = code_look();
                (r.sz, r.shd, r.font) = (look.sz, look.shd, look.font);
            }
            r.b |= has(Look::Bold);
            r.i |= has(Look::Italic);
            r.u |= has(Look::Under);
            r.s |= has(Look::Strike);
            if has(Look::Mark) && r.shd.is_none() {
                r.shd = Some(MARK_FILL.into());
            }
            if has(Look::Sup) || has(Look::Sub) {
                r.va = Some(if has(Look::Sup) { "superscript" } else { "subscript" }.into());
            }
        }
        if let (Some(h), Out::Run(Run { link: None, .. })) = (href, &o) {
            o = linked(o, h);
        }
        if let (Some(Out::Run(last)), Out::Run(r)) = (out.last_mut(), &o) {
            let same = Run { t: last.t.clone(), ..r.clone() } == *last;
            if same && r.math.is_none() {
                last.t.push_str(&r.t);
                return;
            }
        }
        out.push(o);
    };
    let words = |t: String| Out::Run(Run { t, ..Default::default() });
    for p in pieces {
        match p {
            Piece::Text(t) => put(words(t), &on, &href),
            Piece::Done(o) => put(o, &on, &href),
            Piece::Tag(l, open) => on[l as usize] = (on[l as usize] + if open { 1 } else { -1 }).max(0),
            Piece::Anchor(h) => href = h,
            Piece::Delim(d) => {
                d.closes.iter().for_each(|l| on[*l as usize] = (on[*l as usize] - 1).max(0));
                put(words(d.c.to_string().repeat(d.n)), &on, &href);
                d.opens.iter().for_each(|l| on[*l as usize] += 1);
            }
        }
    }
    out
}

fn code_look() -> Run {
    Run {
        sz: Some(21),
        shd: Some(CODE_FILL.into()),
        font: Some(Font { latin: Some(MONO.into()), east: None }),
        ..Default::default()
    }
}

/// An equation as one character of the paragraph; `None` where it holds something that can't be carried.
pub fn equation(src: &str, display: bool) -> Option<Run> {
    let omml = tex::omml(src, display)?;
    let math = Math { omml, src: src.into(), mathml: String::new(), display, fixed: false };
    Some(Run { t: MATH_CHAR.into(), math: Some(math), ..Default::default() })
}

/// The run with a link on it, where the address is one Word can follow; a link to another note is only its words.
fn linked(o: Out, href: &str) -> Out {
    let h = href.trim();
    let lower = h.to_lowercase();
    let good = ["http://", "https://", "mailto:"].iter().any(|s| lower.starts_with(s))
        && h.len() <= 4096
        && !h.chars().any(char::is_control);
    match o {
        Out::Run(r) if good && r.math.is_none() => {
            Out::Run(Run { link: Some(Link { href: h.into(), tag: None }), ..r })
        }
        o => o,
    }
}

fn words_in(o: &Out) -> String {
    match o {
        Out::Run(r) => r.math.as_ref().map_or_else(|| r.t.clone(), |m| m.src.clone()),
        Out::Picture(p) => p.alt.clone(),
        Out::Cited(_) => String::new(),
        Out::Noted(t) => format!(" ({t})"),
    }
}
/// The words alone, on one line, for a footnote: a link says where it goes.
pub fn plain(outs: &[Out]) -> String {
    let mut s = String::new();
    for o in outs {
        s.push_str(&words_in(o));
        if let Out::Run(Run { link: Some(l), t, .. }) = o {
            if !l.href.contains(t.trim()) {
                s.push_str(&format!(" ({})", l.href));
            }
        }
    }
    s.split_whitespace().collect::<Vec<_>>().join(" ")
}

pub fn is_picture(name: &str) -> bool {
    let name = name.trim().to_lowercase();
    [".png", ".jpg", ".jpeg", ".gif", ".webp", ".svg", ".bmp", ".avif"].iter().any(|e| name.ends_with(e))
}
pub fn file_name(path: &str) -> &str {
    path.trim().rsplit(['/', '\\']).next().unwrap_or("")
}
/// `480` or `480x320`
fn size(s: &str) -> (Option<u32>, Option<u32>) {
    let s = s.trim();
    let n = |s: &str| s.parse::<u32>().ok().filter(|n| (1..=10_000).contains(n));
    match s.split_once('x') {
        Some((w, h)) if n(w).is_some() && n(h).is_some() => (n(w), n(h)),
        _ => (n(s), None),
    }
}

/// An attribute of an element, by its name.
pub fn attr(tag: &str, name: &str) -> Option<String> {
    let lower = tag.to_ascii_lowercase();
    let mut from = 0;
    while let Some(k) = lower[from..].find(name) {
        let at = from + k;
        from = at + name.len();
        let rest = tag[from..].trim_start();
        if !lower[..at].ends_with(|c: char| c.is_whitespace() || c == '"' || c == '\'') || !rest.starts_with('=') {
            continue;
        }
        let v = rest[1..].trim_start();
        let v = match v.chars().next() {
            Some(q @ ('"' | '\'')) => v[1..].split(q).next().unwrap_or(""),
            _ => v.split(|c: char| c.is_whitespace() || c == '>').next().unwrap_or("").trim_end_matches('/'),
        };
        return Some(entities(v));
    }
    None
}

const NAMED: [(&str, &str); 22] = [
    ("amp", "&"),
    ("lt", "<"),
    ("gt", ">"),
    ("quot", "\""),
    ("apos", "'"),
    ("nbsp", "\u{a0}"),
    ("copy", "©"),
    ("reg", "®"),
    ("trade", "™"),
    ("hellip", "…"),
    ("mdash", "—"),
    ("ndash", "–"),
    ("laquo", "«"),
    ("raquo", "»"),
    ("ldquo", "“"),
    ("rdquo", "”"),
    ("lsquo", "‘"),
    ("rsquo", "’"),
    ("middot", "·"),
    ("times", "×"),
    ("divide", "÷"),
    ("deg", "°"),
];
/// `&name;` or `&#…;` at the start: what it stands for and how long it is. One that is not known is only characters.
fn entity(s: &[char]) -> Option<(String, usize)> {
    let end = s.iter().take(12).position(|c| *c == ';')?;
    let name = text_of(&s[1..end]);
    let made = match name.strip_prefix('#') {
        Some(n) => {
            let cp = n.strip_prefix(['x', 'X']).map_or_else(|| n.parse().ok(), |h| u32::from_str_radix(h, 16).ok())?;
            char::from_u32(cp).filter(|c| !c.is_control() || *c == '\n').unwrap_or('\u{fffd}').to_string()
        }
        None => NAMED.iter().find(|(n, _)| *n == name)?.1.to_string(),
    };
    Some((made, end + 1))
}
fn entities(s: &str) -> String {
    let s: Vec<char> = s.chars().collect();
    let (mut out, mut i) = (String::new(), 0);
    while i < s.len() {
        match if s[i] == '&' { entity(&s[i..]) } else { None } {
            Some((t, n)) => {
                out.push_str(&t);
                i += n;
            }
            None => {
                out.push(s[i]);
                i += 1;
            }
        }
    }
    out
}
fn unescape(s: &str) -> String {
    let mut out = String::new();
    let mut it = s.chars().peekable();
    while let Some(c) = it.next() {
        // a backslash in a path (images\a.png) is no escape
        match it.peek() {
            Some(n) if c == '\\' && ASCII_PUNCT.contains(*n) => out.extend(it.next()),
            _ => out.push(c),
        }
    }
    entities(&out)
}
