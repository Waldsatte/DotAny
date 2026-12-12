//! A text file as an EPUB book, for reading in an e-book reader. Each line with words is a paragraph. Chapters start at
//! the lines a novel uses for them (第一章 …, 第12回, 序章, Chapter 3, Prologue …); the words before the first one, if
//! any, are a chapter of their own, and a text without any is one chapter named after the book. The book is EPUB 3 with
//! an EPUB 2 table of contents (toc.ncx) as well, which older readers look for.

use regex::Regex;
use std::fmt::Write as _;
use std::io::{Cursor, Write};
use std::sync::OnceLock;
use zip::write::SimpleFileOptions;
use zip::{CompressionMethod, ZipWriter};

/// A chapter heading: a short line that starts the way a chapter's title does.
fn chapter_line(line: &str) -> bool {
    static HEAD: OnceLock<Regex> = OnceLock::new();
    let re = HEAD.get_or_init(|| {
        Regex::new(concat!(
            r"^(?:",
            r"第[0-9０-９零〇一二三四五六七八九十百千万两]+[章回节卷集部篇幕话](?:$|[\s　:：、.·\-—]+\S.*)",
            r"|(?:序章|序言|楔子|引子|前言|尾声|后记|番外|终章)(?:$|[\s　:：、.·\-—0-9一二三四五六七八九十]+.*)",
            r"|(?i:chapter|part|book)\s+(?:[0-9]+|[ivxlc]+|one|two|three|four|five|six|seven|eight|nine|ten)\b.*",
            r"|(?i:prologue|epilogue|preface|introduction|afterword)\b.*",
            r")$"
        ))
        .unwrap()
    });
    let t = line.trim_matches(|c: char| c.is_whitespace() || c == '\u{3000}');
    !t.is_empty() && t.chars().count() <= 40 && re.is_match(t)
}

struct Chapter {
    title: String,
    paragraphs: Vec<String>,
}

/// The chapters of a text: its paragraphs, gathered under the chapter lines.
fn chapters(title: &str, text: &str) -> Vec<Chapter> {
    let mut out: Vec<Chapter> = Vec::new();
    let mut lead = Chapter { title: title.to_string(), paragraphs: Vec::new() };
    for line in text.lines() {
        let words = line.trim_matches(|c: char| c.is_whitespace() || c == '\u{3000}' || c == '\u{feff}');
        if words.is_empty() {
            continue;
        }
        if chapter_line(line) {
            out.push(Chapter { title: words.to_string(), paragraphs: Vec::new() });
        } else if let Some(ch) = out.last_mut() {
            ch.paragraphs.push(words.to_string());
        } else {
            lead.paragraphs.push(words.to_string());
        }
    }
    if !lead.paragraphs.is_empty() || out.is_empty() {
        out.insert(0, lead);
    }
    out
}

fn esc(s: &str) -> String {
    let mut o = String::with_capacity(s.len());
    for c in s.chars() {
        match c {
            '&' => o.push_str("&amp;"),
            '<' => o.push_str("&lt;"),
            '>' => o.push_str("&gt;"),
            '"' => o.push_str("&quot;"),
            // characters XML can't hold
            c if (c as u32) < 0x20 && c != '\t' => {}
            c => o.push(c),
        }
    }
    o
}

/// The book's language, as the text shows it: Chinese or Japanese where it is written in those scripts, otherwise English.
fn language(text: &str) -> &'static str {
    let sample: String = text.chars().take(4000).collect();
    if sample.chars().any(|c| matches!(c as u32, 0x3040..=0x30FF)) {
        "ja"
    } else if sample.chars().any(|c| matches!(c as u32, 0xAC00..=0xD7AF)) {
        "ko"
    } else if sample.chars().filter(|c| matches!(*c as u32, 0x4E00..=0x9FFF)).count() * 5 > sample.chars().count() {
        "zh"
    } else {
        "en"
    }
}

/// A stable identifier from the book's words, in the form of a UUID: the same text makes the same book.
fn identifier(title: &str, text: &str) -> String {
    // FNV-1a, twice over, for 128 bits
    let fnv = |seed: u64| {
        let mut h = seed;
        for b in title.bytes().chain([0]).chain(text.bytes()) {
            h ^= b as u64;
            h = h.wrapping_mul(0x100000001b3);
        }
        h
    };
    let (a, b) = (fnv(0xcbf29ce484222325), fnv(0x84222325cbf29ce4));
    format!(
        "{:08x}-{:04x}-5{:03x}-{:04x}-{:012x}",
        a >> 32,
        (a >> 16) & 0xffff,
        a & 0xfff,
        (b >> 48 & 0x3fff) | 0x8000,
        b & 0xffff_ffff_ffff
    )
}

/// Now, in UTC, as EPUB's dcterms:modified writes it (2026-12-11T08:30:00Z).
fn modified() -> String {
    let secs =
        std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0) as i64;
    let (days, rest) = (secs.div_euclid(86400), secs.rem_euclid(86400));
    // days since 1970 to a date (Howard Hinnant's civil_from_days)
    let z = days + 719468;
    let era = z.div_euclid(146097);
    let doe = z - era * 146097;
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = yoe + era * 400 + if m <= 2 { 1 } else { 0 };
    format!("{y:04}-{m:02}-{d:02}T{:02}:{:02}:{:02}Z", rest / 3600, rest / 60 % 60, rest % 60)
}

const CSS: &str = "body { margin: 0 5%; line-height: 1.75; }\n\
h1 { margin: 2em 0 1.2em; font-size: 1.4em; line-height: 1.4; text-align: center; }\n\
p { margin: 0 0 .6em; text-indent: 2em; text-align: justify; }\n\
html[lang=\"en\"] p { text-indent: 0; }\n";

fn page(lang: &str, title: &str, body: &str) -> String {
    format!(
        "<?xml version=\"1.0\" encoding=\"utf-8\"?>\n<!DOCTYPE html>\n\
<html xmlns=\"http://www.w3.org/1999/xhtml\" xmlns:epub=\"http://www.idpf.org/2007/ops\" lang=\"{lang}\" xml:lang=\"{lang}\">\n\
<head><meta charset=\"utf-8\"/><title>{}</title><link rel=\"stylesheet\" href=\"style.css\"/></head>\n<body>\n{body}</body>\n</html>\n",
        esc(title)
    )
}

/// The EPUB file for a text file named `title` (its name without the extension).
pub fn book(title: &str, text: &str) -> Result<Vec<u8>, zip::result::ZipError> {
    let lang = language(text);
    let chs = chapters(title, text);
    let id = identifier(title, text);
    let name = |i: usize| format!("ch{:04}.xhtml", i + 1);

    let mut zip = ZipWriter::new(Cursor::new(Vec::new()));
    let stored = SimpleFileOptions::default().compression_method(CompressionMethod::Stored);
    let packed = SimpleFileOptions::default().compression_method(CompressionMethod::Deflated);
    // the first entry, stored as it is: how a reader knows the zip is a book
    zip.start_file("mimetype", stored)?;
    zip.write_all(b"application/epub+zip")?;
    zip.start_file("META-INF/container.xml", packed)?;
    zip.write_all(
        b"<?xml version=\"1.0\" encoding=\"utf-8\"?>\n\
<container version=\"1.0\" xmlns=\"urn:oasis:names:tc:opendocument:xmlns:container\">\n\
<rootfiles><rootfile full-path=\"OEBPS/content.opf\" media-type=\"application/oebps-package+xml\"/></rootfiles>\n\
</container>\n",
    )?;

    let (mut manifest, mut spine, mut nav, mut ncx) = (String::new(), String::new(), String::new(), String::new());
    for (i, ch) in chs.iter().enumerate() {
        let mut body = format!("<h1>{}</h1>\n", esc(&ch.title));
        for p in &ch.paragraphs {
            let _ = writeln!(body, "<p>{}</p>", esc(p));
        }
        zip.start_file(format!("OEBPS/{}", name(i)), packed)?;
        zip.write_all(page(lang, &ch.title, &body).as_bytes())?;
        let _ = writeln!(manifest, "<item id=\"c{i}\" href=\"{}\" media-type=\"application/xhtml+xml\"/>", name(i));
        let _ = writeln!(spine, "<itemref idref=\"c{i}\"/>");
        let _ = writeln!(nav, "<li><a href=\"{}\">{}</a></li>", name(i), esc(&ch.title));
        let _ = writeln!(
            ncx,
            "<navPoint id=\"n{i}\" playOrder=\"{}\"><navLabel><text>{}</text></navLabel><content src=\"{}\"/></navPoint>",
            i + 1,
            esc(&ch.title),
            name(i)
        );
    }

    zip.start_file("OEBPS/style.css", packed)?;
    zip.write_all(CSS.as_bytes())?;
    zip.start_file("OEBPS/nav.xhtml", packed)?;
    let toc = format!("<nav epub:type=\"toc\" id=\"toc\"><h1>{}</h1>\n<ol>\n{nav}</ol></nav>\n", esc(title));
    zip.write_all(page(lang, title, &toc).as_bytes())?;
    zip.start_file("OEBPS/toc.ncx", packed)?;
    zip.write_all(
        format!(
            "<?xml version=\"1.0\" encoding=\"utf-8\"?>\n\
<ncx xmlns=\"http://www.daisy.org/z3986/2005/ncx/\" version=\"2005-1\">\n\
<head><meta name=\"dtb:uid\" content=\"urn:uuid:{id}\"/></head>\n\
<docTitle><text>{}</text></docTitle>\n<navMap>\n{ncx}</navMap>\n</ncx>\n",
            esc(title)
        )
        .as_bytes(),
    )?;
    zip.start_file("OEBPS/content.opf", packed)?;
    zip.write_all(
        format!(
            "<?xml version=\"1.0\" encoding=\"utf-8\"?>\n\
<package xmlns=\"http://www.idpf.org/2007/opf\" version=\"3.0\" unique-identifier=\"uid\" xml:lang=\"{lang}\">\n\
<metadata xmlns:dc=\"http://purl.org/dc/elements/1.1/\">\n\
<dc:identifier id=\"uid\">urn:uuid:{id}</dc:identifier>\n\
<dc:title>{}</dc:title>\n<dc:language>{lang}</dc:language>\n\
<meta property=\"dcterms:modified\">{}</meta>\n</metadata>\n\
<manifest>\n<item id=\"nav\" href=\"nav.xhtml\" media-type=\"application/xhtml+xml\" properties=\"nav\"/>\n\
<item id=\"ncx\" href=\"toc.ncx\" media-type=\"application/x-dtbncx+xml\"/>\n\
<item id=\"css\" href=\"style.css\" media-type=\"text/css\"/>\n{manifest}</manifest>\n\
<spine toc=\"ncx\">\n{spine}</spine>\n</package>\n",
            esc(title),
            modified()
        )
        .as_bytes(),
    )?;
    Ok(zip.finish()?.into_inner())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Read;

    #[test]
    fn a_novel_is_cut_into_chapters_at_its_chapter_lines() {
        let text =
            "作者：某人\n\n第一章 出门\n　　天亮了。\n他出门。\n\n第2章\n雨。\n第十二回　归来\n到家。\n番外\n完。\n";
        let chs = chapters("小说", text);
        let titles: Vec<&str> = chs.iter().map(|c| c.title.as_str()).collect();
        assert_eq!(titles, ["小说", "第一章 出门", "第2章", "第十二回　归来", "番外"]);
        assert_eq!(chs[1].paragraphs, ["天亮了。", "他出门。"]);
        // a line that only mentions a chapter is a paragraph
        assert!(!chapter_line("第一章写得最好，我很喜欢这本书的开头和结尾部分，真的。"));
        assert!(!chapter_line("第一章里他出门了"));
        assert!(chapter_line("Chapter 3: The Road"));
        assert!(chapter_line("PROLOGUE"));
    }

    #[test]
    fn a_text_without_chapters_is_one_chapter_named_after_the_book() {
        let chs = chapters("笔记", "一行\n\n两行\n");
        assert_eq!(chs.len(), 1);
        assert_eq!(chs[0].title, "笔记");
        assert_eq!(chs[0].paragraphs, ["一行", "两行"]);
    }

    #[test]
    fn the_book_is_a_zip_a_reader_opens() {
        let bytes = book("A & B", "Chapter 1\nHello <world>.\nChapter 2\nBye.\n").unwrap();
        let mut zip = zip::ZipArchive::new(Cursor::new(bytes)).unwrap();
        let first = zip.by_index(0).unwrap();
        assert_eq!(first.name().unwrap(), "mimetype");
        assert_eq!(first.compression(), CompressionMethod::Stored);
        drop(first);
        let mut opf = String::new();
        zip.by_name("OEBPS/content.opf").unwrap().read_to_string(&mut opf).unwrap();
        assert!(opf.contains("<dc:title>A &amp; B</dc:title>"));
        assert!(opf.contains("<dc:language>en</dc:language>"));
        assert!(opf.contains("<itemref idref=\"c1\"/>"));
        let mut ch = String::new();
        zip.by_name("OEBPS/ch0001.xhtml").unwrap().read_to_string(&mut ch).unwrap();
        assert!(ch.contains("<p>Hello &lt;world&gt;.</p>"));
        assert!(modified().ends_with('Z') && modified().len() == 20);
    }
}
