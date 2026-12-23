//! A forgiving tokenizer for HTML and XML: start and end tags with their attributes, text with its entities decoded,
//! comments. It never fails: broken markup ends up as text or is skipped. HTML's raw-text elements (`script`, `style`)
//! keep their content as one text token. Element and attribute names keep their case and prefix; `local` and
//! `Tag::attr` compare names without the prefix and without case.

#[derive(Debug, Clone, PartialEq)]
pub enum Tok {
    Open(Tag),
    Close(String),
    Text(String),
    Comment(String),
}

#[derive(Debug, Clone, PartialEq, Default)]
pub struct Tag {
    pub name: String,
    pub attrs: Vec<(String, String)>,
    pub empty: bool,
}

/// A name without its namespace prefix, in lower case (`ss:Width` is `width`).
pub fn local(name: &str) -> String {
    name.rsplit(':').next().unwrap_or(name).to_ascii_lowercase()
}

impl Tag {
    pub fn is(&self, name: &str) -> bool {
        local(&self.name) == name
    }

    /// The attribute of this local name (any prefix, any case).
    pub fn attr(&self, name: &str) -> Option<&str> {
        self.attrs.iter().find(|(k, _)| local(k) == name).map(|(_, v)| v.as_str())
    }

    /// The attribute with exactly this prefixed name, case aside (`x:num`, not `ss:num`).
    pub fn attr_full(&self, name: &str) -> Option<&str> {
        self.attrs.iter().find(|(k, _)| k.eq_ignore_ascii_case(name)).map(|(_, v)| v.as_str())
    }
}

pub fn tokenize(src: &str, html: bool) -> Vec<Tok> {
    let b = src.as_bytes();
    let mut out = Vec::new();
    let mut i = 0;
    let mut text_from = 0;
    let flush = |out: &mut Vec<Tok>, from: usize, to: usize| {
        if to > from {
            out.push(Tok::Text(decode_entities(&src[from..to])));
        }
    };
    while i < b.len() {
        if b[i] != b'<' {
            i += 1;
            continue;
        }
        let rest = &src[i..];
        if rest.starts_with("<!--") {
            flush(&mut out, text_from, i);
            let end = rest[4..].find("-->").map(|e| i + 4 + e).unwrap_or(b.len());
            out.push(Tok::Comment(src[i + 4..end].to_string()));
            i = (end + 3).min(b.len());
            text_from = i;
            continue;
        }
        if rest.starts_with("<![CDATA[") {
            flush(&mut out, text_from, i);
            let end = rest[9..].find("]]>").map(|e| i + 9 + e).unwrap_or(b.len());
            out.push(Tok::Text(src[i + 9..end].to_string()));
            i = (end + 3).min(b.len());
            text_from = i;
            continue;
        }
        if rest.starts_with("<!") || rest.starts_with("<?") {
            // a doctype, a processing instruction, or MSO's <![if !supportMisalignedColumns]> markers
            flush(&mut out, text_from, i);
            let end = rest.find('>').map(|e| i + e).unwrap_or(b.len());
            if rest.starts_with("<?") {
                out.push(Tok::Comment(src[i + 1..end].to_string()));
            } else if rest.starts_with("<![") {
                // `[if supportMisalignedColumns]`, `[endif]`: what follows is only for older readers
                out.push(Tok::Comment(src[i + 2..end].to_string()));
            }
            i = (end + 1).min(b.len());
            text_from = i;
            continue;
        }
        if rest.starts_with("</") {
            let name_end = rest[2..]
                .find(|c: char| c.is_whitespace() || c == '>' || c == '/')
                .map(|e| e + 2)
                .unwrap_or(rest.len());
            let name = &rest[2..name_end];
            if name.is_empty() || !name.chars().next().unwrap().is_alphabetic() {
                i += 1;
                continue;
            }
            flush(&mut out, text_from, i);
            let end = rest.find('>').map(|e| i + e).unwrap_or(b.len());
            out.push(Tok::Close(name.to_string()));
            i = (end + 1).min(b.len());
            text_from = i;
            continue;
        }
        let first = rest[1..].chars().next();
        if !first.is_some_and(|c| c.is_alphabetic() || c == '_') {
            i += 1;
            continue;
        }
        flush(&mut out, text_from, i);
        let (tag, after) = parse_tag(src, i);
        i = after;
        text_from = i;
        let lname = local(&tag.name);
        let raw = html && !tag.empty && matches!(lname.as_str(), "script" | "style" | "textarea" | "title");
        out.push(Tok::Open(tag));
        if raw {
            // raw text up to the matching end tag
            let lower = src[i..].to_ascii_lowercase();
            let close = format!("</{lname}");
            let end = lower.find(&close).map(|e| i + e).unwrap_or(b.len());
            if end > i {
                let t = &src[i..end];
                out.push(Tok::Text(if lname == "title" || lname == "textarea" {
                    decode_entities(t)
                } else {
                    t.into()
                }));
            }
            i = end;
            text_from = i;
        }
    }
    flush(&mut out, text_from, b.len());
    out
}

/// A start tag at `at` (which is '<'): the tag, and where the text after it starts.
fn parse_tag(src: &str, at: usize) -> (Tag, usize) {
    let b = src.as_bytes();
    let mut i = at + 1;
    let start = i;
    while i < b.len() && !(b[i].is_ascii_whitespace() || b[i] == b'>' || b[i] == b'/') {
        i += 1;
    }
    let mut tag = Tag { name: src[start..i].to_string(), ..Default::default() };
    loop {
        while i < b.len() && b[i].is_ascii_whitespace() {
            i += 1;
        }
        if i >= b.len() {
            return (tag, i);
        }
        if b[i] == b'>' {
            return (tag, i + 1);
        }
        if b[i] == b'/' {
            if b.get(i + 1) == Some(&b'>') {
                tag.empty = true;
                return (tag, i + 2);
            }
            i += 1;
            continue;
        }
        let ks = i;
        while i < b.len()
            && !(b[i].is_ascii_whitespace()
                || b[i] == b'='
                || b[i] == b'>'
                || (b[i] == b'/' && b.get(i + 1) == Some(&b'>')))
        {
            i += 1;
        }
        let key = src[ks..i].to_string();
        while i < b.len() && b[i].is_ascii_whitespace() {
            i += 1;
        }
        let mut value = String::new();
        if i < b.len() && b[i] == b'=' {
            i += 1;
            while i < b.len() && b[i].is_ascii_whitespace() {
                i += 1;
            }
            if i < b.len() && (b[i] == b'"' || b[i] == b'\'') {
                let q = b[i];
                let vs = i + 1;
                let ve = src[vs..].find(q as char).map(|e| vs + e).unwrap_or(b.len());
                value = decode_entities(&src[vs..ve]);
                i = (ve + 1).min(b.len());
            } else {
                let vs = i;
                while i < b.len() && !(b[i].is_ascii_whitespace() || b[i] == b'>') {
                    i += 1;
                }
                value = decode_entities(&src[vs..i]);
            }
        }
        if key.is_empty() {
            i += 1;
            continue;
        }
        tag.attrs.push((key, value));
    }
}

/// `&amp;`, `&#20013;`, `&#x4E2D;`, `&nbsp;` and the other common named entities.
pub fn decode_entities(s: &str) -> String {
    if !s.contains('&') {
        return s.to_string();
    }
    let mut out = String::with_capacity(s.len());
    let mut rest = s;
    while let Some(at) = rest.find('&') {
        out.push_str(&rest[..at]);
        rest = &rest[at..];
        let end = rest[1..].find(|c: char| !(c.is_ascii_alphanumeric() || c == '#')).map(|e| e + 1);
        let (name, len) = match end {
            Some(e) => (&rest[1..e], if rest[e..].starts_with(';') { e + 1 } else { e }),
            None => (&rest[1..], rest.len()),
        };
        let ch: Option<String> = if let Some(num) = name.strip_prefix('#') {
            let n = match num.strip_prefix(['x', 'X']) {
                Some(h) => u32::from_str_radix(h, 16).ok(),
                None => num.parse::<u32>().ok(),
            };
            n.map(|n| char::from_u32(n).unwrap_or('\u{fffd}').to_string())
        } else {
            named_entity(name).map(str::to_string)
        };
        match ch {
            Some(c) if !name.is_empty() => {
                out.push_str(&c);
                rest = &rest[len..];
            }
            _ => {
                out.push('&');
                rest = &rest[1..];
            }
        }
    }
    out.push_str(rest);
    out
}

fn named_entity(n: &str) -> Option<&'static str> {
    Some(match n {
        "amp" | "AMP" => "&",
        "lt" | "LT" => "<",
        "gt" | "GT" => ">",
        "quot" | "QUOT" => "\"",
        "apos" => "'",
        "nbsp" => "\u{a0}",
        "copy" => "©",
        "reg" => "®",
        "trade" => "™",
        "yen" => "¥",
        "euro" => "€",
        "pound" => "£",
        "cent" => "¢",
        "sect" => "§",
        "deg" => "°",
        "plusmn" => "±",
        "times" => "×",
        "divide" => "÷",
        "middot" => "·",
        "bull" => "•",
        "hellip" => "…",
        "ndash" => "–",
        "mdash" => "—",
        "lsquo" => "‘",
        "rsquo" => "’",
        "ldquo" => "“",
        "rdquo" => "”",
        "laquo" => "«",
        "raquo" => "»",
        "para" => "¶",
        "micro" => "µ",
        "frac12" => "½",
        "frac14" => "¼",
        "frac34" => "¾",
        "sup2" => "²",
        "sup3" => "³",
        "ensp" => "\u{2002}",
        "emsp" => "\u{2003}",
        "thinsp" => "\u{2009}",
        "zwj" => "\u{200d}",
        "zwnj" => "\u{200c}",
        "larr" => "←",
        "rarr" => "→",
        "uarr" => "↑",
        "darr" => "↓",
        "check" => "✓",
        _ => return None,
    })
}

/// A web page's or an XML document's bytes as text: a byte-order mark first, then the encoding the document declares
/// (`<meta charset>`, `<?xml encoding?>`), then UTF-8 when the bytes are valid UTF-8, then a guess as Firefox guesses.
/// Bytes that are valid UTF-8 with characters outside ASCII are read as UTF-8 even under another declaration: exports
/// often keep a `charset=gb2312` they no longer are in.
pub fn decode_doc(bytes: &[u8]) -> String {
    if bytes.starts_with(&[0xEF, 0xBB, 0xBF]) || bytes.starts_with(&[0xFF, 0xFE]) || bytes.starts_with(&[0xFE, 0xFF]) {
        return crate::text::decode(bytes, None).text;
    }
    if let Ok(s) = std::str::from_utf8(bytes) {
        return s.to_string();
    }
    let head = String::from_utf8_lossy(&bytes[..bytes.len().min(4096)]).to_ascii_lowercase();
    let declared = ["charset=", "encoding="].iter().find_map(|k| {
        let at = head.find(k)? + k.len();
        let v: String = head[at..]
            .trim_start_matches(['"', '\'', ' '])
            .chars()
            .take_while(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_')
            .collect();
        (!v.is_empty()).then_some(v)
    });
    match declared.filter(|d| encoding_rs::Encoding::for_label(d.as_bytes()).is_some() && !d.starts_with("utf")) {
        Some(d) => crate::text::decode(bytes, Some(&d)).text,
        None => crate::text::decode(bytes, None).text,
    }
}

/// An element of an XML tree: its tag, its children (text runs among them as nameless nodes), and its own text joined.
#[derive(Debug, Clone, Default)]
pub struct Node {
    pub tag: Tag,
    pub kids: Vec<Node>,
    pub text: String,
}

impl Node {
    pub fn is(&self, name: &str) -> bool {
        self.tag.is(name)
    }

    pub fn attr(&self, name: &str) -> Option<&str> {
        self.tag.attr(name)
    }

    /// The first child of this local name.
    pub fn kid(&self, name: &str) -> Option<&Node> {
        self.kids.iter().find(|k| k.is(name))
    }

    pub fn kids_named<'a>(&'a self, name: &'a str) -> impl Iterator<Item = &'a Node> + 'a {
        self.kids.iter().filter(move |k| k.is(name))
    }

    /// The first element of this local name anywhere below, depth first.
    pub fn find(&self, name: &str) -> Option<&Node> {
        for k in &self.kids {
            if k.is(name) {
                return Some(k);
            }
            if let Some(f) = k.find(name) {
                return Some(f);
            }
        }
        None
    }

    /// Every element of this local name below, depth first (not looking inside one found).
    pub fn find_all<'a>(&'a self, name: &str, out: &mut Vec<&'a Node>) {
        for k in &self.kids {
            if k.is(name) {
                out.push(k);
            } else {
                k.find_all(name, out);
            }
        }
    }

    /// All the text inside, children's too, in order.
    pub fn all_text(&self) -> String {
        let mut out = String::new();
        self.collect_text(&mut out);
        out
    }

    fn collect_text(&self, out: &mut String) {
        // a text run is a nameless child, so text and elements come out in the order they were written
        for k in &self.kids {
            if k.tag.name.is_empty() {
                out.push_str(&k.text);
            } else {
                k.collect_text(out);
            }
        }
    }

    /// The text of the first child of this local name, trimmed.
    pub fn kid_text(&self, name: &str) -> Option<String> {
        self.kid(name).map(|k| k.all_text().trim().to_string())
    }
}

/// An XML document as a tree under a nameless root. End tags close the nearest open element of their name; an end tag
/// with no open element of its name is ignored, so a damaged document still gives what it has.
pub fn tree(src: &str) -> Node {
    let mut stack: Vec<Node> = vec![Node::default()];
    for t in tokenize(src, false) {
        match t {
            Tok::Open(tag) => {
                let empty = tag.empty;
                let node = Node { tag, ..Default::default() };
                if empty {
                    stack.last_mut().unwrap().kids.push(node);
                } else {
                    stack.push(node);
                }
            }
            Tok::Close(name) => {
                let l = local(&name);
                if let Some(at) = stack.iter().rposition(|n| local(&n.tag.name) == l) {
                    if at == 0 {
                        continue;
                    }
                    while stack.len() > at {
                        let n = stack.pop().unwrap();
                        stack.last_mut().unwrap().kids.push(n);
                    }
                }
            }
            Tok::Text(t) => {
                let top = stack.last_mut().unwrap();
                top.text.push_str(&t);
                top.kids.push(Node { text: t, ..Default::default() });
            }
            Tok::Comment(_) => {}
        }
    }
    while stack.len() > 1 {
        let n = stack.pop().unwrap();
        stack.last_mut().unwrap().kids.push(n);
    }
    stack.pop().unwrap()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tags_text_and_entities() {
        let t = tokenize(
            "<td class=xl65 x:num=\"1.5\" style='a:b'>1&nbsp;&lt;2&#x4E2D;&#20013;</td><br><x:Name>S</x:Name>",
            true,
        );
        let Tok::Open(td) = &t[0] else { panic!() };
        assert_eq!(td.attr("class"), Some("xl65"));
        assert_eq!(td.attr_full("x:num"), Some("1.5"));
        assert_eq!(td.attr("style"), Some("a:b"));
        assert_eq!(t[1], Tok::Text("1\u{a0}<2中中".into()));
        assert_eq!(t[2], Tok::Close("td".into()));
        assert!(matches!(&t[3], Tok::Open(br) if br.is("br")));
        assert!(matches!(&t[4], Tok::Open(n) if n.is("name")));
        let t =
            tokenize("<style><!-- td {color:red} --></style><p>a & b</p><!--[if gte mso 9]><xml/><![endif]-->", true);
        assert_eq!(t[1], Tok::Text("<!-- td {color:red} -->".into()));
        assert_eq!(t[4], Tok::Text("a & b".into()));
        assert!(matches!(&t[6], Tok::Comment(c) if c.starts_with("[if gte mso 9]")));
        let t = tokenize("<?xml version=\"1.0\"?><Cell ss:Index=\"3\"/>", false);
        assert!(matches!(&t[1], Tok::Open(c) if c.empty && c.attr("index") == Some("3")));
    }
}
