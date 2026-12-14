//! The writer's Zotero library, read through the local API that the Zotero desktop program (version 7 and later)
//! serves on this computer at `http://127.0.0.1:23119/api/`. Nothing here leaves the computer: the requests go to the
//! Zotero program running beside this one, and only while a citation is being written.
//!
//! The local API is off until the writer turns it on in Zotero (Settings › Advanced, "Allow other applications on this
//! computer to communicate with Zotero"); while it is off every request answers 403. Zotero 6 serves the same port for
//! its browser connector but has no `/api/`, and answers 404. Reads need no key.
//!
//! This module builds the addresses and reads the answers, which is tested without Zotero; `ask` asks, through the
//! system's curl.

use serde::{Deserialize, Serialize};
use std::path::Path;

/// Where Zotero serves its local API. 127.0.0.1 rather than `localhost`, which can resolve to ::1 first while Zotero
/// listens on IPv4 only.
pub const BASE: &str = "http://127.0.0.1:23119/api/";

/// How many works a search offers at most: the citation menu shows about this many rows without scrolling.
pub const SHOWN: usize = 8;

/// What the local API's answer to `GET /api/` says about Zotero on this computer.
#[derive(Serialize, Debug, Clone, Copy, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Status {
    /// Zotero is running and lets other programs read its library.
    Ready,
    /// Zotero is running, with the setting that lets other programs read its library turned off (403).
    Off,
    /// Zotero is running but has no local API: Zotero 6 or older (404).
    Old,
    /// Zotero isn't running, but its data folder is on this computer.
    Closed,
    /// No sign of Zotero.
    None,
}

/// The status from what `GET /api/` answered: the HTTP code, or nothing when no program answered on the port.
pub fn status_of(code: Option<u16>, installed: bool) -> Status {
    match code {
        Some(200..=299) => Status::Ready,
        Some(403) => Status::Off,
        Some(404) => Status::Old,
        // something else answers on Zotero's port, or Zotero is starting: treat it as not there yet
        Some(_) | None if installed => Status::Closed,
        Some(_) | None => Status::None,
    }
}

/// Whether Zotero keeps its library on this computer, in its default data folder (`Zotero` in the home folder, on
/// every system). A library moved elsewhere isn't seen here; it is found anyway as soon as Zotero runs.
pub fn installed(home: &Path) -> bool {
    home.join("Zotero").join("zotero.sqlite").is_file()
}

/// Percent-encodes a query parameter's value.
fn encode(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for b in s.bytes() {
        if b.is_ascii_alphanumeric() || b"-._~".contains(&b) {
            out.push(b as char);
        } else {
            out.push_str(&format!("%{b:02X}"));
        }
    }
    out
}

/// The address that searches the library's top-level items (not the attachments and notes filed under them) by
/// title, creator and year, for what the writer typed. A few more than are shown are asked for: standalone notes and
/// attachments at the top level are left out afterwards. None for nothing worth searching for.
pub fn search_url(typed: &str) -> Option<String> {
    let q = typed.split_whitespace().collect::<Vec<_>>().join(" ");
    if q.chars().count() < 2 || q.chars().count() > 120 {
        return None;
    }
    Some(format!(
        "{BASE}users/0/items/top?q={}&qmode=titleCreatorYear&itemType=-attachment&limit={}&format=json",
        encode(&q),
        SHOWN + 4
    ))
}

/// The address that searches every field of the library's top-level items for a DOI (`10.1038/nature14539`), so
/// that a work is found by the DOI it has in Zotero. None for anything that isn't a DOI.
pub fn doi_search_url(doi: &str) -> Option<String> {
    let doi = doi.trim();
    let plain = doi.starts_with("10.") && doi.contains('/') && doi.len() <= 200 && !doi.contains(char::is_whitespace);
    plain.then(|| {
        format!(
            "{BASE}users/0/items/top?q={}&qmode=everything&itemType=-attachment&limit={}&format=json",
            encode(doi),
            SHOWN + 4
        )
    })
}

/// Asks the Zotero program on this computer: the HTTP code and the body, or None when nothing answers on its port.
/// The system's curl asks, as for a DOI; never through a proxy, since the address is this computer. Only addresses
/// under `BASE` are asked.
pub fn ask(url: &str, seconds: &str) -> Option<(u16, String)> {
    if !url.starts_with(BASE) {
        return None;
    }
    let mut c = std::process::Command::new("curl");
    c.args([
        "-s",
        "--noproxy",
        "*",
        "--connect-timeout",
        "1",
        "--max-time",
        seconds,
        "-H",
        "Zotero-API-Version: 3",
        "-w",
        "\n%{http_code}",
        url,
    ]);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        // CREATE_NO_WINDOW: curl is a console program; without it each request flashes a console window
        c.creation_flags(0x0800_0000);
    }
    let out = c.output().ok()?;
    let text = String::from_utf8_lossy(&out.stdout);
    let (body, code) = text.rsplit_once('\n').unwrap_or(("", &text));
    let code: u16 = code.trim().parse().ok()?;
    (code != 0).then(|| (code, body.to_string()))
}

/// The address of one item as BibTeX, Zotero's own export. Item keys are eight letters and digits; anything else is
/// not asked for.
pub fn bibtex_url(key: &str) -> Option<String> {
    let plain = key.len() == 8 && key.bytes().all(|b| b.is_ascii_uppercase() || b.is_ascii_digit());
    plain.then(|| format!("{BASE}users/0/items/{key}?format=bibtex"))
}

/// One work from the library, as the citation menu shows it.
#[derive(Serialize, Debug, PartialEq, Eq)]
pub struct Work {
    /// the item's key in Zotero, for fetching its BibTeX
    pub key: String,
    pub title: String,
    /// "Dennard et al.", "Smith and Jones": Zotero's own summary of the creators, in the language of Zotero's own
    /// interface ("Dennard 等" in Chinese), so only for showing
    pub who: String,
    /// the first creator's family name (or the one name of an organisation), the start of a key made for the work
    pub family: String,
    pub year: String,
    pub doi: String,
    /// the citation key the writer gave the item in Zotero (its Citation Key field, or Better BibTeX's pinned key in
    /// Extra), to be kept in the .bib; empty when there is none
    pub cite_key: String,
}

#[derive(Deserialize)]
struct Item {
    key: String,
    #[serde(default)]
    meta: Meta,
    #[serde(default)]
    data: Data,
}

#[derive(Deserialize, Default)]
#[serde(default, rename_all = "camelCase")]
struct Meta {
    creator_summary: String,
    parsed_date: String,
}

#[derive(Deserialize, Default)]
#[serde(default, rename_all = "camelCase")]
struct Data {
    item_type: String,
    title: String,
    case_name: String,
    #[serde(rename = "DOI")]
    doi: String,
    citation_key: String,
    extra: String,
    creators: Vec<Creator>,
    date: String,
}

#[derive(Deserialize, Default)]
#[serde(default, rename_all = "camelCase")]
struct Creator {
    last_name: String,
    name: String,
}

/// A line `Name: value` of the Extra field, where Zotero keeps what its fields have no place for.
fn extra_line<'a>(extra: &'a str, name: &str) -> Option<&'a str> {
    extra.lines().find_map(|l| {
        let (k, v) = l.split_once(':')?;
        (k.trim().eq_ignore_ascii_case(name)).then(|| v.trim()).filter(|v| !v.is_empty())
    })
}

/// The first four-digit number in a date as Zotero writes it ("1974-10", "October 1974", "2017").
fn year_in(s: &str) -> String {
    let b = s.as_bytes();
    (0..b.len().saturating_sub(3))
        .find(|&i| {
            b[i..i + 4].iter().all(u8::is_ascii_digit)
                && (i == 0 || !b[i - 1].is_ascii_digit())
                && (i + 4 == b.len() || !b[i + 4].is_ascii_digit())
        })
        .map(|i| s[i..i + 4].to_string())
        .unwrap_or_default()
}

/// A citation key as BibTeX takes it: no spaces, braces, commas, quotes or percent signs.
fn usable_key(k: &str) -> bool {
    !k.is_empty() && !k.chars().any(|c| c.is_whitespace() || "{}(),\"'#%~\\".contains(c))
}

/// The works in the local API's answer to a search, in its order, notes and attachments left out, at most `SHOWN`.
/// An answer that isn't the list a search returns gives nothing.
pub fn works(json: &str) -> Vec<Work> {
    let Ok(items) = serde_json::from_str::<Vec<Item>>(json) else { return Vec::new() };
    items
        .into_iter()
        .filter(|i| !matches!(i.data.item_type.as_str(), "note" | "attachment" | "annotation"))
        .map(|i| {
            let d = i.data;
            let title = if d.title.trim().is_empty() { d.case_name } else { d.title };
            let family = d
                .creators
                .first()
                .map(|c| if c.last_name.trim().is_empty() { c.name.trim() } else { c.last_name.trim() })
                .unwrap_or_default()
                .to_string();
            let who = if i.meta.creator_summary.trim().is_empty() { family.clone() } else { i.meta.creator_summary };
            let year = Some(year_in(&i.meta.parsed_date)).filter(|y| !y.is_empty()).unwrap_or_else(|| year_in(&d.date));
            let doi = if d.doi.trim().is_empty() {
                extra_line(&d.extra, "DOI").unwrap_or_default().to_string()
            } else {
                d.doi.trim().to_string()
            };
            let cite_key = [d.citation_key.trim(), extra_line(&d.extra, "Citation Key").unwrap_or_default()]
                .into_iter()
                .find(|k| usable_key(k))
                .unwrap_or_default()
                .to_string();
            Work {
                key: i.key,
                title: title.split_whitespace().collect::<Vec<_>>().join(" "),
                who,
                family,
                year,
                doi,
                cite_key,
            }
        })
        .take(SHOWN)
        .collect()
}

/// The BibTeX in an item's export, or None when the answer holds no entry.
pub fn bibtex(body: &str) -> Option<String> {
    let t = body.trim_start_matches('\u{feff}').trim();
    t.contains('@').then(|| t.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn what_api_answers_says_where_zotero_is() {
        assert_eq!(status_of(Some(200), false), Status::Ready);
        assert_eq!(status_of(Some(403), true), Status::Off);
        assert_eq!(status_of(Some(404), true), Status::Old);
        assert_eq!(status_of(None, true), Status::Closed);
        assert_eq!(status_of(None, false), Status::None);
        assert_eq!(status_of(Some(500), false), Status::None);
    }

    #[test]
    fn a_search_asks_for_top_level_items_by_title_creator_and_year() {
        assert_eq!(
            search_url("  Attention   is all "),
            Some(format!(
                "{BASE}users/0/items/top?q=Attention%20is%20all&qmode=titleCreatorYear\
                 &itemType=-attachment&limit=12&format=json"
            ))
        );
        assert!(search_url("短沟道").unwrap().contains("q=%E7%9F%AD%E6%B2%9F%E9%81%93&"));
        assert!(search_url("a&b=c").unwrap().contains("q=a%26b%3Dc&"));
        assert_eq!(search_url("a"), None);
        assert_eq!(search_url("   "), None);
        assert_eq!(search_url(&"x".repeat(121)), None);
    }

    #[test]
    fn a_doi_is_searched_for_in_every_field() {
        assert_eq!(
            doi_search_url(" 10.1038/nature14539 "),
            Some(format!(
                "{BASE}users/0/items/top?q=10.1038%2Fnature14539&qmode=everything\
                 &itemType=-attachment&limit=12&format=json"
            ))
        );
        assert_eq!(doi_search_url("attention is all you need"), None);
        assert_eq!(doi_search_url("10.1038"), None);
    }

    #[test]
    fn only_zotero_is_asked() {
        assert_eq!(ask("https://example.org/", "1"), None);
    }

    #[test]
    fn only_an_item_key_is_fetched() {
        assert_eq!(
            bibtex_url("ABCD2345"),
            Some(format!("{BASE}users/0/items/ABCD2345?format=bibtex"))
        );
        assert_eq!(bibtex_url("abcd2345"), None);
        assert_eq!(bibtex_url("ABCD234"), None);
        assert_eq!(bibtex_url("../ABCDE"), None);
    }

    const ANSWER: &str = r#"[
      {"key":"QW8E2ZQ3","version":12,"library":{"type":"user","id":0},
       "meta":{"creatorSummary":"Vaswani et al.","parsedDate":"2017-06-12","numChildren":2},
       "data":{"key":"QW8E2ZQ3","itemType":"preprint","title":"Attention  Is All\nYou Need",
               "creators":[{"creatorType":"author","firstName":"Ashish","lastName":"Vaswani"}],
               "date":"2017-06-12","DOI":"10.48550/arXiv.1706.03762","extra":"arXiv: 1706.03762"}},
      {"key":"N0TE0001","meta":{},"data":{"itemType":"note","note":"<p>to read</p>"}},
      {"key":"DENN1974","meta":{"creatorSummary":"Dennard et al.","parsedDate":"1974-10"},
       "data":{"itemType":"journalArticle","title":"Design of ion-implanted MOSFET's with very small physical dimensions",
               "citationKey":"","extra":"Citation Key: dennard1974\nDOI: 10.1109/JSSC.1974.1050511","date":"Oct 1974"}},
      {"key":"CASE0001","meta":{},
       "data":{"itemType":"case","caseName":"Marbury v. Madison","creators":[{"name":"Supreme Court"}],"date":"1803",
               "citationKey":"marbury"}},
      {"key":"BADKEY01","meta":{},"data":{"itemType":"book","title":"T","citationKey":"has space"}},
      {"key":"SHANG024","meta":{"creatorSummary":"Shang 等","parsedDate":"2024-03-01"},
       "data":{"itemType":"journalArticle","title":"生物大分子的量子计算模拟",
               "creators":[{"creatorType":"author","firstName":"Honghui","lastName":"Shang"},
                           {"creatorType":"author","firstName":"Yi","lastName":"Fan"}]}}
    ]"#;

    #[test]
    fn a_search_answer_becomes_the_works_shown() {
        let w = works(ANSWER);
        assert_eq!(w.len(), 5, "the note is left out");
        assert_eq!(
            w[0],
            Work {
                key: "QW8E2ZQ3".into(),
                title: "Attention Is All You Need".into(),
                who: "Vaswani et al.".into(),
                family: "Vaswani".into(),
                year: "2017".into(),
                doi: "10.48550/arXiv.1706.03762".into(),
                cite_key: String::new(),
            }
        );
        // a DOI and a pinned key kept in Extra
        assert_eq!(w[1].doi, "10.1109/JSSC.1974.1050511");
        assert_eq!(w[1].cite_key, "dennard1974");
        assert_eq!(w[1].year, "1974");
        // a case has a case name instead of a title, and an institution instead of a person
        assert_eq!(
            (w[2].title.as_str(), w[2].who.as_str(), w[2].year.as_str()),
            ("Marbury v. Madison", "Supreme Court", "1803")
        );
        assert_eq!(w[2].cite_key, "marbury");
        assert_eq!(w[2].family, "Supreme Court");
        // a key BibTeX can't take is not kept
        assert_eq!(w[3].cite_key, "");
        // Zotero writes its summary in its own interface's language; the family name comes from the creators
        assert_eq!((w[4].who.as_str(), w[4].family.as_str()), ("Shang 等", "Shang"));
    }

    #[test]
    fn anything_but_a_list_gives_no_works() {
        assert!(works("").is_empty());
        assert!(works("Forbidden").is_empty());
        assert!(works(r#"{"error":"x"}"#).is_empty());
    }

    #[test]
    fn at_most_shown_works() {
        let many = format!(
            "[{}]",
            (0..20)
                .map(|i| format!(r#"{{"key":"K{i:07}","data":{{"itemType":"book","title":"B{i}"}}}}"#))
                .collect::<Vec<_>>()
                .join(",")
        );
        assert_eq!(works(&many).len(), SHOWN);
    }

    #[test]
    fn years_come_from_any_way_of_writing_a_date() {
        assert_eq!(year_in("1974-10"), "1974");
        assert_eq!(year_in("October 1974"), "1974");
        assert_eq!(year_in("12345"), "");
        assert_eq!(year_in(""), "");
    }

    #[test]
    fn an_export_is_bibtex_only_when_it_holds_an_entry() {
        assert_eq!(bibtex("\u{feff}\n@article{x,\n title={T}\n}\n").as_deref(), Some("@article{x,\n title={T}\n}"));
        assert_eq!(bibtex("   "), None);
    }

    #[test]
    fn zotero_is_installed_where_its_library_is() {
        let home = std::env::temp_dir().join(format!("dotany-zotero-home-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&home);
        assert!(!installed(&home));
        std::fs::create_dir_all(home.join("Zotero")).unwrap();
        std::fs::write(home.join("Zotero").join("zotero.sqlite"), b"").unwrap();
        assert!(installed(&home));
        let _ = std::fs::remove_dir_all(&home);
    }
}
