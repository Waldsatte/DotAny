//! A note's blocks: CommonMark with GitHub's additions (tables, task lists, alerts, footnotes) and Obsidian's (callouts
//! with titles, `%%comments%%`), read as the reading view does (`text/src/md-read.js`). Whatever is no block of its own
//! is a paragraph, so every file reads.

use std::collections::HashMap;

pub enum Node {
    Para(String),
    Heading(u32, String),
    Rule,
    Code(String),
    Math(String),
    Html(String),
    Quote { callout: Option<Callout>, kids: Vec<Node> },
    List { ordered: bool, start: u32, items: Vec<Item> },
    Table { head: Vec<String>, align: Vec<Option<&'static str>>, rows: Vec<Vec<String>> },
}
/// `> [!type] title`
pub struct Callout {
    pub kind: String,
    pub title: String,
}
pub struct Item {
    pub kids: Vec<Node>,
    /// A task, and whether it is done
    pub task: Option<bool>,
}

/// What a note holds besides its blocks: link references and footnotes, by label.
#[derive(Default)]
pub struct Refs {
    pub links: HashMap<String, String>,
    pub notes: HashMap<String, Vec<Node>>,
}

/// Quotes and lists inside each other this deep are read as text: a file can't make the reader run out of stack.
const MAX_DEPTH: u32 = 32;

pub fn read(text: &str, refs: &mut Refs) -> Vec<Node> {
    let text =
        text.trim_start_matches('\u{feff}').replace("\r\n", "\n").replace(['\r'], "\n").replace('\0', "\u{fffd}");
    let mut lines: Vec<String> = without_comments(&text).split('\n').map(expand_indent).collect();
    // the properties at the top of a note describe the file; they are not part of what it says
    if lines.first().is_some_and(|l| l.trim_end() == "---") {
        let end = lines.iter().skip(1).position(|l| matches!(l.trim_end(), "---" | "..."));
        // words between two lines are words, not properties
        if let Some(end) = end.filter(|end| lines[1..end + 1].iter().all(|l| property(l))) {
            lines.drain(..end + 2);
        }
    }
    blocks(&lines, refs, 0)
}

/// A line a note's properties (YAML) may have: `name: value`, more of the value before, a comment, or nothing.
fn property(l: &str) -> bool {
    let named = l.split_once(':').is_some_and(|(k, v)| {
        !k.trim().is_empty() && !k.starts_with(['*', '>', '[', '`']) && (v.is_empty() || v.starts_with([' ', '\t']))
    });
    blank(l) || l.starts_with([' ', '#', ']', '}']) || l == "-" || l.starts_with("- ") || named
}

/// `%%…%%` is a note to oneself, which no reading view shows. One that is never closed is kept as words, and so is one
/// in code.
fn without_comments(text: &str) -> String {
    if !text.contains("%%") {
        return text.into();
    }
    let mut out = String::with_capacity(text.len());
    let mut fenced: Option<(char, usize)> = None;
    let mut rest = text;
    while !rest.is_empty() {
        let line_end = rest.find('\n').map_or(rest.len(), |i| i + 1);
        let line = &rest[..line_end];
        let mark = fence(line.trim_end_matches('\n'));
        if let Some((c, n)) = fenced {
            if mark.as_ref().is_some_and(|m| m.0 == c && m.1 >= n && m.2.trim().is_empty()) {
                fenced = None;
            }
        } else if let Some(m) = mark {
            fenced = Some((m.0, m.1));
        } else if let Some(at) =
            line.match_indices("%%").map(|m| m.0).find(|i| line[..*i].matches('`').count() % 2 == 0)
        {
            if let Some(close) = rest[at + 2..].find("%%") {
                out.push_str(&rest[..at]);
                rest = &rest[at + 2 + close + 2..];
                continue;
            }
        }
        out.push_str(line);
        rest = &rest[line_end..];
    }
    out
}

/// A tab in a line's indent counts to the next stop of four, as CommonMark reads it.
fn expand_indent(line: &str) -> String {
    let body = line.trim_start_matches([' ', '\t']);
    let mut col = 0;
    for c in line[..line.len() - body.len()].chars() {
        col += if c == '\t' { 4 - col % 4 } else { 1 };
    }
    " ".repeat(col) + body
}
fn indent(l: &str) -> usize {
    l.len() - l.trim_start_matches(' ').len()
}
fn blank(l: &str) -> bool {
    l.chars().all(|c| c == ' ' || c == '\t')
}
/// The line without its indent, where that is less than code's.
fn near(l: &str) -> Option<&str> {
    let n = indent(l);
    (n < 4).then(|| &l[n..])
}
/// The line with up to `n` spaces of its indent taken off.
fn dedent(l: &str, n: usize) -> &str {
    &l[indent(l).min(n)..]
}
pub fn label(s: &str) -> String {
    s.split_whitespace().collect::<Vec<_>>().join(" ").to_lowercase()
}

/// An opening fence: its character, how many, and what follows.
fn fence(l: &str) -> Option<(char, usize, &str)> {
    let s = near(l)?;
    let c = s.chars().next().filter(|c| *c == '`' || *c == '~')?;
    let n = s.chars().take_while(|x| *x == c).count();
    (n >= 3 && !(c == '`' && s[n..].contains('`'))).then(|| (c, n, &s[n..]))
}
fn atx(l: &str) -> Option<(u32, &str)> {
    let s = near(l)?;
    let n = s.chars().take_while(|c| *c == '#').count();
    let rest = &s[n..];
    if !(1..=6).contains(&n) || !(rest.is_empty() || rest.starts_with([' ', '\t'])) {
        return None;
    }
    let t = rest.trim();
    let open = t.trim_end_matches('#');
    Some((n as u32, if open.is_empty() || open.ends_with([' ', '\t']) { open.trim_end() } else { t }))
}
fn rule(l: &str) -> bool {
    let Some(s) = near(l) else { return false };
    let mut marks = s.chars().filter(|c| *c != ' ' && *c != '\t');
    let Some(c) = marks.next().filter(|c| "*-_".contains(*c)) else { return false };
    let mut n = 1;
    marks.all(|x| {
        n += 1;
        x == c
    }) && n >= 3
}
fn quote(l: &str) -> Option<&str> {
    near(l)?.strip_prefix('>')
}
fn math(l: &str) -> Option<&str> {
    near(l)?.strip_prefix("$$")
}
fn setext(l: &str) -> Option<u32> {
    let s = near(l)?.trim_end();
    let c = s.chars().next()?;
    ((c == '=' || c == '-') && s.chars().all(|x| x == c)).then_some(if c == '=' { 1 } else { 2 })
}
fn footnote(l: &str) -> Option<(&str, &str)> {
    let s = near(l)?.strip_prefix("[^")?;
    let end = s.find("]:")?;
    let id = &s[..end];
    (!id.is_empty() && !id.contains([']', ' '])).then(|| (id, s[end + 2..].trim_start()))
}

struct Marker {
    ordered: bool,
    mark: char,
    start: u32,
    indent: usize,
    rest: String,
    empty: bool,
}
fn marker(l: &str) -> Option<Marker> {
    let lead = indent(l);
    let s = near(l)?;
    let digits = s.chars().take_while(char::is_ascii_digit).count();
    let (ordered, mark, n) = if digits > 0 && digits <= 9 {
        (true, s[digits..].chars().next().filter(|c| *c == '.' || *c == ')')?, digits + 1)
    } else {
        (false, s.chars().next().filter(|c| "-+*".contains(*c))?, 1)
    };
    let after = &s[n..];
    if !(after.is_empty() || after.starts_with([' ', '\t'])) {
        return None;
    }
    let after = expand_indent(after);
    let pad = indent(&after);
    let empty = blank(&after);
    let taken = if empty || pad > 4 { 1 } else { pad };
    Some(Marker {
        ordered,
        mark,
        start: if ordered { s[..digits].parse().unwrap_or(1) } else { 1 },
        indent: lead + n + taken,
        rest: if empty { String::new() } else { after[taken..].into() },
        empty,
    })
}

const HTML_BLOCKS: &str = " address article aside base basefont blockquote body caption center col colgroup dd details dialog dir div dl dt fieldset figcaption figure footer form frame frameset h1 h2 h3 h4 h5 h6 head header hr html iframe legend li link main menu menuitem nav noframes ol optgroup option p param picture search section summary table tbody td tfoot th thead title tr track ul script pre style textarea ";
pub fn is_html_block(name: &str) -> bool {
    HTML_BLOCKS.contains(&format!(" {name} "))
}
/// Whether an HTML block starts here: 1 one that ends at its closing tag, 2 a comment, 3 one that ends at a blank line.
fn html(l: &str, in_para: bool) -> u8 {
    let Some(s) = near(l).and_then(|s| s.strip_prefix('<')) else { return 0 };
    if s.starts_with("!--") {
        return 2;
    }
    let name: String =
        s.trim_start_matches('/').chars().take_while(char::is_ascii_alphanumeric).collect::<String>().to_lowercase();
    if name.is_empty() {
        return 0;
    }
    if !s.starts_with('/') && matches!(name.as_str(), "script" | "pre" | "style" | "textarea") {
        return 1;
    }
    if is_html_block(&name) {
        return 3;
    }
    // any other whole tag alone on its line
    let whole = s.trim_end();
    let alone =
        whole.ends_with('>') && whole.matches('>').count() == 1 && !whole.contains("://") && !whole.contains('@');
    if !in_para && alone { 3 } else { 0 }
}

fn interrupts(l: &str) -> bool {
    blank(l)
        || atx(l).is_some()
        || fence(l).is_some()
        || rule(l)
        || quote(l).is_some()
        || math(l).is_some()
        || html(l, true) > 0
        || marker(l).is_some_and(|m| !m.empty && (!m.ordered || m.start == 1))
}
fn starts_block(l: &str) -> bool {
    interrupts(l) || marker(l).is_some()
}

fn blocks(lines: &[String], refs: &mut Refs, depth: u32) -> Vec<Node> {
    let mut out = Vec::new();
    let mut i = 0;
    while i < lines.len() {
        let l = &lines[i];
        if blank(l) {
            i += 1;
            continue;
        }
        if indent(l) >= 4 {
            let mut j = i;
            while j < lines.len() && (blank(&lines[j]) || indent(&lines[j]) >= 4) {
                j += 1;
            }
            let mut body: Vec<&str> = lines[i..j].iter().map(|s| dedent(s, 4)).collect();
            while body.last().is_some_and(|s| blank(s)) {
                body.pop();
            }
            out.push(Node::Code(body.join("\n")));
            i = j;
            continue;
        }
        if let Some((c, n, info)) = fence(l) {
            let closes = |s: &str| {
                near(s).is_some_and(|s| {
                    let t = s.trim_end();
                    t.len() >= n && t.chars().all(|x| x == c)
                })
            };
            let end = (i + 1..lines.len()).find(|j| closes(&lines[*j])).unwrap_or(lines.len());
            let body = lines[i + 1..end].iter().map(|s| dedent(s, indent(l))).collect::<Vec<_>>().join("\n");
            let kind = info.split_whitespace().next().unwrap_or("").to_lowercase();
            out.push(if kind == "math" { Node::Math(body) } else { Node::Code(body) });
            i = end + 1;
            continue;
        }
        if let Some(first) = math(l) {
            let one = first.trim_end().strip_suffix("$$").filter(|s| !s.trim().is_empty());
            if let Some(one) = one.filter(|s| !s.contains("$$")) {
                out.push(Node::Math(one.into()));
                i += 1;
                continue;
            }
            // up to the line that closes it; with none, or with words after it, it is a paragraph like any other
            let end = (i + 1..lines.len())
                .take_while(|j| !blank(&lines[*j]) || depth == 0)
                .find(|j| lines[*j].contains("$$"));
            if let Some(end) = end.filter(|j| !first.contains("$$") && lines[*j].trim_end().ends_with("$$")) {
                let mut body = vec![first.to_string()];
                body.extend(lines[i + 1..end].iter().cloned());
                body.push(lines[end].trim_end().trim_end_matches('$').to_string());
                out.push(Node::Math(body.join("\n")));
                i = end + 1;
                continue;
            }
        }
        if let Some((level, text)) = atx(l) {
            out.push(Node::Heading(level, text.into()));
            i += 1;
            continue;
        }
        if rule(l) {
            out.push(Node::Rule);
            i += 1;
            continue;
        }
        if depth < MAX_DEPTH && quote(l).is_some() {
            let mut inner = Vec::new();
            let mut lazy = false;
            while let Some(s) = lines.get(i) {
                if let Some(rest) = quote(s) {
                    let rest = expand_indent(rest.strip_prefix(' ').unwrap_or(rest));
                    lazy = !blank(&rest) && fence(&rest).is_none() && indent(&rest) < 4;
                    inner.push(rest);
                } else if lazy && !starts_block(s) {
                    inner.push(s.clone());
                } else {
                    break;
                }
                i += 1;
            }
            let callout = inner.first().and_then(|s| callout(s));
            if callout.is_some() {
                inner.remove(0);
            }
            out.push(Node::Quote { callout, kids: blocks(&inner, refs, depth + 1) });
            continue;
        }
        if let Some(first) = marker(l).filter(|_| depth < MAX_DEPTH) {
            let (node, end) = list(lines, i, first, refs, depth);
            out.push(node);
            i = end;
            continue;
        }
        if let Some((id, first)) = footnote(l).filter(|_| depth < MAX_DEPTH) {
            let mut inner = vec![first.to_string()];
            i += 1;
            while let Some(s) = lines.get(i) {
                if blank(s) {
                    // a blank line belongs to the note only if an indented line follows
                    let next = (i..lines.len()).find(|j| !blank(&lines[*j]));
                    match next.filter(|j| indent(&lines[*j]) >= 4) {
                        Some(j) => {
                            inner.resize(inner.len() + j - i, String::new());
                            i = j;
                            continue;
                        }
                        None => break,
                    }
                }
                if indent(s) >= 4 {
                    inner.push(s[4..].into());
                } else if !starts_block(s) && footnote(s).is_none() {
                    inner.push(s.clone());
                } else {
                    break;
                }
                i += 1;
            }
            let kids = blocks(&inner, refs, depth + 1);
            refs.notes.entry(label(id)).or_insert(kids);
            continue;
        }
        match html(l, false) {
            0 => {}
            kind => {
                let mut j = i;
                if kind == 3 {
                    while j < lines.len() && !blank(&lines[j]) {
                        j += 1;
                    }
                } else {
                    let ends = |s: &str| {
                        let s = s.to_lowercase();
                        if kind == 2 {
                            s.contains("-->")
                        } else {
                            ["</script>", "</pre>", "</style>", "</textarea>"].iter().any(|t| s.contains(t))
                        }
                    };
                    j = (i..lines.len()).find(|j| ends(&lines[*j])).map_or(lines.len(), |j| j + 1);
                }
                out.push(Node::Html(lines[i..j].join("\n")));
                i = j;
                continue;
            }
        }
        if l.contains('|') {
            if let Some(align) = lines.get(i + 1).and_then(|s| delimiter_row(s)) {
                let head = cells(l);
                if head.len() == align.len() {
                    let mut rows = Vec::new();
                    i += 2;
                    while let Some(s) = lines.get(i).filter(|s| !interrupts(s)) {
                        let mut row = cells(s);
                        // words past the last column are kept in it
                        if row.len() > head.len() {
                            let more = row.split_off(head.len()).join(" ");
                            if let Some(last) = row.last_mut().filter(|_| !more.trim().is_empty()) {
                                *last = format!("{last} {more}");
                            }
                        }
                        row.resize(head.len(), String::new());
                        rows.push(row);
                        i += 1;
                    }
                    out.push(Node::Table { head, align, rows });
                    continue;
                }
            }
        }
        // a paragraph, up to a blank line or something that interrupts it; a line of = or - under it makes it a heading
        let mut j = i + 1;
        let mut level = None;
        while let Some(s) = lines.get(j) {
            level = setext(s);
            if level.is_some() || interrupts(s) {
                break;
            }
            j += 1;
        }
        let text = lines[i..j].iter().map(|s| s.trim_start_matches([' ', '\t'])).collect::<Vec<_>>().join("\n");
        let text = take_refs(&text, refs);
        i = if level.is_some() { j + 1 } else { j };
        if !text.trim().is_empty() {
            out.push(match level {
                Some(n) => Node::Heading(n, text.trim().replace('\n', " ")),
                None => Node::Para(text.trim_end_matches([' ', '\t']).into()),
            });
        }
    }
    out
}

/// `[!type]`, an optional `+` or `-` for whether it starts folded, and the title. Obsidian also takes `[!type|look]`.
fn callout(l: &str) -> Option<Callout> {
    let s = l.trim().strip_prefix("[!")?;
    let end = s.find(']')?;
    let kind = s[..end].split('|').next().unwrap_or("").trim().to_lowercase();
    if kind.is_empty() || !kind.chars().all(|c| c.is_alphanumeric() || "-_ ".contains(c)) {
        return None;
    }
    let rest = &s[end + 1..];
    let rest = rest.strip_prefix(['+', '-']).unwrap_or(rest);
    Some(Callout { kind, title: rest.trim().into() })
}

fn delimiter_row(l: &str) -> Option<Vec<Option<&'static str>>> {
    near(l)?;
    if !l.contains('-') || !l.chars().all(|c| "|:- \t".contains(c)) {
        return None;
    }
    cells(l)
        .iter()
        .map(|c| {
            let dashes = c.trim_start_matches(':').trim_end_matches(':');
            if dashes.is_empty() || !dashes.chars().all(|x| x == '-') {
                return None;
            }
            Some(match (c.starts_with(':'), c.ends_with(':')) {
                (true, true) => Some("center"),
                (false, true) => Some("right"),
                _ => None,
            })
        })
        .collect()
}

fn cells(l: &str) -> Vec<String> {
    let s = l.trim();
    let s = s.strip_prefix('|').unwrap_or(s);
    let s = if s.ends_with('|') && !s.ends_with("\\|") { &s[..s.len() - 1] } else { s };
    let mut out = vec![String::new()];
    let mut it = s.chars().peekable();
    while let Some(c) = it.next() {
        let last = out.len() - 1;
        match c {
            '\\' if it.peek() == Some(&'|') => {
                it.next();
                out[last].push('|');
            }
            '|' => out.push(String::new()),
            c => out[last].push(c),
        }
    }
    out.iter().map(|c| c.trim().to_string()).collect()
}

fn list(lines: &[String], mut i: usize, first: Marker, refs: &mut Refs, depth: u32) -> (Node, usize) {
    let (ordered, mark, start) = (first.ordered, first.mark, first.start);
    let mut items = Vec::new();
    let mut next = Some(first);
    while let Some(m) = next.take() {
        let mut in_fence = fence(&m.rest).is_some();
        let mut lazy = !m.empty;
        let mut inner = vec![m.rest];
        i += 1;
        // an item that starts empty holds nothing past a blank line
        if !(m.empty && lines.get(i).is_some_and(|s| blank(s))) {
            while let Some(s) = lines.get(i) {
                if blank(s) {
                    inner.push(String::new());
                    lazy = false;
                } else if indent(s) >= m.indent {
                    let rest = &s[m.indent..];
                    in_fence ^= fence(rest).is_some();
                    lazy = !in_fence;
                    inner.push(rest.into());
                } else if lazy && !in_fence && !starts_block(s) {
                    inner.push(s.trim_start().into());
                } else {
                    break;
                }
                i += 1;
            }
        }
        let mut kids = blocks(&inner, refs, depth + 1);
        let mut task = None;
        let mut emptied = false;
        let more = kids.len() > 1;
        if let Some(Node::Para(t)) = kids.first_mut() {
            let mut cs = t.chars();
            if let (Some('['), Some(x), Some(']')) = (cs.next(), cs.next(), cs.next()) {
                let rest = cs.as_str();
                // Obsidian takes any character between the brackets for a task that is no longer open
                if (rest.starts_with([' ', '\t']) && !rest.trim().is_empty())
                    || (rest.trim().is_empty() && (more || x == ' '))
                {
                    task = Some(x != ' ');
                    let rest = rest.trim_start().to_string();
                    emptied = rest.is_empty() && more;
                    *t = rest;
                }
            }
        }
        if emptied {
            kids[0] = Node::Para(String::new());
        }
        items.push(Item { kids, task });
        next = lines
            .get(i)
            .filter(|s| !rule(s))
            .and_then(|s| marker(s))
            .filter(|n| n.ordered == ordered && n.mark == mark);
    }
    (Node::List { ordered, start, items }, i)
}

/// Link references (`[label]: address "title"`) at a paragraph's start are taken out of it.
fn take_refs(text: &str, refs: &mut Refs) -> String {
    let mut rest = text;
    while let Some(after) = rest.strip_prefix('[').filter(|s| !s.starts_with('^')) {
        let Some(end) = after.find("]:") else { break };
        let name = label(&after[..end]);
        let line_end = after.find('\n').unwrap_or(after.len());
        if name.is_empty() || end > line_end || after[..end].contains(['[', ']']) {
            break;
        }
        let dest = after[end + 2..line_end].trim();
        let (href, title) = match dest.strip_prefix('<').and_then(|d| d.split_once('>')) {
            Some((h, t)) => (h, t.trim()),
            None => dest.split_once([' ', '\t']).map_or((dest, ""), |(h, t)| (h, t.trim())),
        };
        let titled = title.is_empty()
            || (title.len() > 1
                && [('"', '"'), ('\'', '\''), ('(', ')')]
                    .iter()
                    .any(|(a, b)| title.starts_with(*a) && title.ends_with(*b)));
        // words after a bracketed word and a colon are only an address where they look like one
        if !href.contains(['/', '.', '#', ':']) || !titled {
            break;
        }
        refs.links.entry(name).or_insert_with(|| href.into());
        rest = after[line_end..].trim_start_matches('\n');
    }
    rest.into()
}
