//! Notices: the short announcements on the hub's Notices page, with the emoji people put on them and, for some, a poll.
//!
//! What goes over the network, and when:
//! - `GET https://dotany.app/notices`: the list, with how many of each emoji and how many votes per option. Fetched at
//!   most once a day while DotAny runs, and again when the Notices page is opened. Nothing is sent with it.
//! - `POST https://dotany.app/notices/react` `{ "id", "emoji", "on" }`: only when a person presses an emoji.
//! - `POST https://dotany.app/notices/vote` `{ "id", "option", "from" }`: only when a person picks an option.
//!
//! None of these carries anything that tells one person or computer from another. Which emoji this person pressed and
//! which option they picked stay on this computer (`notices/mine.json`), so that the page can show them and a second
//! press takes the first back.
//!
//! Only https to dotany.app is let through, no redirect is followed (`net`), and in offline mode nothing is sent.
//! Tests: `DOTANY_NOTICE_URL` names a receiver on this computer (`http://127.0.0.1:…/notices` or `localhost`), only in a
//! build for tests; any other address there is ignored.

use crate::net::{self, Fail, Url};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

pub const ADDRESS: &str = "https://dotany.app/notices";

/// The emoji a notice can be given, in the order the picker shows them. The receiver takes no others.
pub const EMOJI: [&str; 14] = ["👍", "❤️", "🎉", "㊗️", "🙌", "🙏", "💯", "😂", "😮", "🥹", "🤔", "👀", "🔥", "✨"];

/// The languages a notice may be written in: the hub's own.
pub const LANGS: [&str; 16] =
    ["zh", "zh-Hant", "en", "ja", "ko", "es-419", "pt-BR", "fr", "de", "it", "pl", "ru", "uk", "tr", "id", "vi"];

/// A picture bigger than this, or a list with more notices than this, is not shown.
const MAX_ART: usize = 64 * 1024;
const MAX_NOTICES: usize = 30;

pub struct Place {
    pub base: String,
    pub local: bool,
}

impl Place {
    pub fn from_env() -> Place {
        match std::env::var("DOTANY_NOTICE_URL") {
            Ok(u) if dotany_base::TEST_BUILD && net::parse(&u).is_some_and(|p| crate::update::is_local(&p.host)) => {
                Place { base: u.trim_end_matches('/').to_string(), local: true }
            }
            _ => Place { base: ADDRESS.to_string(), local: false },
        }
    }

    /// https to dotany.app on its usual port; http only to a test receiver here.
    pub fn allowed(&self, u: &Url) -> bool {
        (u.secure && u.host == "dotany.app" && u.port == 443) || (self.local && crate::update::is_local(&u.host))
    }
}

// ---------- the list ----------

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
pub struct Feed {
    pub v: u32,
    pub notices: Vec<Notice>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct Notice {
    pub id: String,
    /// when it was published, in milliseconds
    pub at: u64,
    /// the languages it is for; none means every language
    #[serde(default)]
    pub langs: Option<Vec<String>>,
    /// the picture: one SVG document, shown only as an image
    pub art: String,
    pub text: BTreeMap<String, Text>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub poll: Option<Poll>,
    #[serde(default)]
    pub reacts: BTreeMap<String, u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub votes: Option<Vec<u64>>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct Text {
    pub title: String,
    #[serde(default)]
    pub body: Vec<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub options: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct Poll {
    /// when voting closes, in milliseconds
    pub ends: u64,
}

fn good_id(id: &str) -> bool {
    (1..=40).contains(&id.len()) && id.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
}

/// A picture is shown only as an image, where nothing in it can run; one that is not an SVG document, or that is too
/// big, is left out anyway.
fn good_art(art: &str) -> bool {
    let head = art.trim_start();
    art.len() <= MAX_ART && head.starts_with("<svg") && !art.to_ascii_lowercase().contains("<script")
}

/// The notices that can be shown: each well formed, with words in Chinese or English at least, a poll's options the
/// same in number in every language (2 to 4) and as many vote counts, only the known emoji; newest first, at most 30.
/// Anything else is dropped one notice at a time, so one bad notice never hides the rest.
pub fn clean(mut feed: Feed) -> Feed {
    feed.notices.retain_mut(|n| {
        if !good_id(&n.id) || !good_art(&n.art) {
            return false;
        }
        n.text.retain(|lang, _| LANGS.contains(&lang.as_str()));
        if !n.text.contains_key("zh") && !n.text.contains_key("en") {
            return false;
        }
        if let Some(langs) = &mut n.langs {
            langs.retain(|l| LANGS.contains(&l.as_str()));
        }
        n.reacts.retain(|e, c| EMOJI.contains(&e.as_str()) && *c > 0);
        match &n.poll {
            Some(_) => {
                let counts: Vec<usize> = n.text.values().map(|t| t.options.len()).collect();
                let k = counts[0];
                if !(2..=4).contains(&k) || counts.iter().any(|&c| c != k) {
                    return false;
                }
                let votes = n.votes.get_or_insert_with(Vec::new);
                votes.resize(k, 0);
            }
            None => n.votes = None,
        }
        true
    });
    feed.notices.sort_by(|a, b| b.at.cmp(&a.at));
    feed.notices.truncate(MAX_NOTICES);
    feed
}

/// Reads an answer to `GET /notices`; an answer of another kind is an error.
pub fn read_feed(bytes: &[u8]) -> Option<Feed> {
    let feed: Feed = serde_json::from_slice(bytes).ok()?;
    (feed.v == 1).then(|| clean(feed))
}

/// Fetches the list.
pub fn fetch(place: &Place, agent: &str) -> Result<Feed, Fail> {
    let allowed = |u: &Url| place.allowed(u);
    let bytes = net::get_small(agent, &place.base, &allowed, net::QUICK)?;
    read_feed(&bytes).ok_or_else(|| Fail::Refused("not a list of notices".into()))
}

// ---------- pressing an emoji, picking an option ----------

#[derive(Debug, Clone, PartialEq)]
pub enum Answer {
    /// counted; the notice's numbers as they are now
    Reacts(BTreeMap<String, u64>),
    Votes(Vec<u64>),
    /// the poll had closed; its final numbers
    Ended(Vec<u64>),
    /// the notice is no longer there
    Gone,
    Offline,
    TooMany,
    Refused,
}

impl Answer {
    pub fn word(&self) -> &'static str {
        match self {
            Answer::Reacts(_) | Answer::Votes(_) => "ok",
            Answer::Ended(_) => "ended",
            Answer::Gone => "gone",
            Answer::Offline => "offline",
            Answer::TooMany => "many",
            Answer::Refused => "refused",
        }
    }
}

/// What an answer from `/notices/react` or `/notices/vote` means.
pub fn outcome(status: u16, answer: &[u8]) -> Answer {
    let v = serde_json::from_slice::<serde_json::Value>(answer).ok();
    let result = v.as_ref().and_then(|v| v.get("result")).and_then(|r| r.as_str());
    let votes = || {
        v.as_ref()
            .and_then(|v| v.get("votes"))
            .and_then(|a| a.as_array())
            .map(|a| a.iter().filter_map(|n| n.as_u64()).collect())
    };
    match (status, result) {
        (200, Some("ok")) => {
            if let Some(r) = v.as_ref().and_then(|v| v.get("reacts")).and_then(|r| r.as_object()) {
                let mut m = BTreeMap::new();
                for (e, n) in r {
                    if let Some(n) = n.as_u64().filter(|&n| n > 0 && EMOJI.contains(&e.as_str())) {
                        m.insert(e.clone(), n);
                    }
                }
                Answer::Reacts(m)
            } else if let Some(votes) = votes() {
                Answer::Votes(votes)
            } else {
                Answer::Refused
            }
        }
        (409, Some("ended")) => votes().map(Answer::Ended).unwrap_or(Answer::Refused),
        (404, Some("gone")) => Answer::Gone,
        (429, _) => Answer::TooMany,
        _ => Answer::Refused,
    }
}

fn send(place: &Place, agent: &str, path: &str, body: serde_json::Value) -> Answer {
    let allowed = |u: &Url| place.allowed(u);
    let url = format!("{}/{path}", place.base);
    match net::post(agent, &url, &allowed, "application/json", body.to_string().as_bytes(), net::QUICK) {
        Ok((status, answer)) => outcome(status, &answer),
        Err(Fail::Offline(_)) => Answer::Offline,
        Err(_) => Answer::Refused,
    }
}

/// One press of an emoji: `on` adds this person's one, off takes it back.
pub fn react(place: &Place, agent: &str, id: &str, emoji: &str, on: bool) -> Answer {
    if !good_id(id) || !EMOJI.contains(&emoji) {
        return Answer::Refused;
    }
    send(place, agent, "react", serde_json::json!({ "id": id, "emoji": emoji, "on": on }))
}

/// One vote, or a change of it: `from` is the option picked before.
pub fn vote(place: &Place, agent: &str, id: &str, option: usize, from: Option<usize>) -> Answer {
    if !good_id(id) || option > 3 || from.is_some_and(|f| f > 3 || f == option) {
        return Answer::Refused;
    }
    send(place, agent, "vote", serde_json::json!({ "id": id, "option": option, "from": from }))
}

// ---------- kept on this computer ----------

/// What this person did: the emoji they pressed and the option they picked, per notice; the newest notice they have
/// seen; when the list was last fetched.
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq)]
pub struct Mine {
    #[serde(default)]
    pub reacts: BTreeMap<String, Vec<String>>,
    #[serde(default)]
    pub votes: BTreeMap<String, usize>,
    #[serde(default)]
    pub seen: String,
    #[serde(default)]
    pub fetched: u64,
}

impl Mine {
    /// Forgets what belongs to notices no longer in the list.
    pub fn trim(&mut self, feed: &Feed) {
        let ids: Vec<&str> = feed.notices.iter().map(|n| n.id.as_str()).collect();
        self.reacts.retain(|id, list| ids.contains(&id.as_str()) && !list.is_empty());
        self.votes.retain(|id, _| ids.contains(&id.as_str()));
    }

    pub fn pressed(&self, id: &str, emoji: &str) -> bool {
        self.reacts.get(id).is_some_and(|l| l.iter().any(|e| e == emoji))
    }

    pub fn set_pressed(&mut self, id: &str, emoji: &str, on: bool) {
        let list = self.reacts.entry(id.to_string()).or_default();
        list.retain(|e| e != emoji);
        if on {
            list.push(emoji.to_string());
        }
    }
}

fn dir(data_dir: &Path) -> PathBuf {
    data_dir.join("notices")
}

fn read_json<T: for<'a> Deserialize<'a> + Default>(path: &Path) -> T {
    std::fs::read(path).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default()
}

fn write_json<T: Serialize>(path: &Path, value: &T) -> bool {
    let Ok(bytes) = serde_json::to_vec(value) else { return false };
    std::fs::create_dir_all(path.parent().unwrap()).is_ok() && dotany_base::atomic::atomic_write(path, &bytes).is_ok()
}

/// The list as last fetched (cleaned again: it may come from an older DotAny).
pub fn kept_feed(data_dir: &Path) -> Feed {
    clean(read_json(&dir(data_dir).join("feed.json")))
}

pub fn keep_feed(data_dir: &Path, feed: &Feed) -> bool {
    write_json(&dir(data_dir).join("feed.json"), feed)
}

pub fn mine(data_dir: &Path) -> Mine {
    read_json(&dir(data_dir).join("mine.json"))
}

pub fn keep_mine(data_dir: &Path, mine: &Mine) -> bool {
    write_json(&dir(data_dir).join("mine.json"), mine)
}

/// Puts an answer's numbers into the kept list, so the page shows them when it opens again.
pub fn apply(feed: &mut Feed, id: &str, answer: &Answer) {
    let Some(n) = feed.notices.iter_mut().find(|n| n.id == id) else { return };
    match answer {
        Answer::Reacts(r) => n.reacts = r.clone(),
        Answer::Votes(v) | Answer::Ended(v) if n.votes.as_ref().is_some_and(|old| old.len() == v.len()) => {
            n.votes = Some(v.clone())
        }
        _ => {}
    }
}

/// Whether there is a notice newer than the last one seen, in this language.
pub fn unseen(feed: &Feed, mine: &Mine, lang: &str) -> bool {
    match feed.notices.iter().find(|n| for_lang(n, lang)) {
        Some(n) => n.id != mine.seen,
        None => false,
    }
}

/// Whether a notice is shown to someone whose DotAny is in this language.
pub fn for_lang(n: &Notice, lang: &str) -> bool {
    n.langs.as_ref().is_none_or(|l| l.iter().any(|x| x == lang))
}

#[cfg(test)]
mod tests {
    use super::*;

    const ART: &str =
        r#"<svg viewBox="0 0 400 250" xmlns="http://www.w3.org/2000/svg"><rect width="400" height="250"/></svg>"#;

    fn notice(id: &str, at: u64) -> serde_json::Value {
        serde_json::json!({ "id": id, "at": at, "langs": null, "art": ART,
            "text": { "zh": { "title": "标题", "body": ["正文"] }, "en": { "title": "Title", "body": ["Body"] } },
            "reacts": { "🎉": 3 } })
    }

    fn feed(notices: Vec<serde_json::Value>) -> Vec<u8> {
        serde_json::json!({ "v": 1, "notices": notices }).to_string().into_bytes()
    }

    #[test]
    fn a_list_is_read_newest_first() {
        let f = read_feed(&feed(vec![notice("old", 1), notice("new", 2)])).unwrap();
        assert_eq!(f.notices.iter().map(|n| n.id.as_str()).collect::<Vec<_>>(), ["new", "old"]);
        assert_eq!(f.notices[0].reacts.get("🎉"), Some(&3));
        assert!(read_feed(br#"{"v":2,"notices":[]}"#).is_none(), "another version of the list");
        assert!(read_feed(b"<html>").is_none());
    }

    #[test]
    fn a_bad_notice_is_dropped_alone() {
        let mut script = notice("script", 5);
        script["art"] = serde_json::json!("<svg><script>x()</script></svg>");
        let mut html = notice("html", 4);
        html["art"] = serde_json::json!("<html></html>");
        let mut no_words = notice("words", 3);
        no_words["text"] = serde_json::json!({ "fr": { "title": "Titre", "body": [] } });
        let mut odd = notice("UPPER", 2);
        odd["id"] = serde_json::json!("UPPER");
        let mut emoji = notice("emoji", 1);
        emoji["reacts"] = serde_json::json!({ "🎉": 2, "🍕": 9, "👍": 0 });
        let f = read_feed(&feed(vec![script, html, no_words, odd, emoji])).unwrap();
        assert_eq!(f.notices.len(), 1);
        assert_eq!(f.notices[0].reacts, BTreeMap::from([("🎉".to_string(), 2)]), "unknown emoji and zeros go");
    }

    #[test]
    fn a_poll_has_the_same_options_everywhere() {
        let mut p = notice("poll", 1);
        p["poll"] = serde_json::json!({ "ends": 9 });
        p["text"]["zh"]["options"] = serde_json::json!(["甲", "乙", "丙"]);
        p["text"]["en"]["options"] = serde_json::json!(["A", "B", "C"]);
        p["votes"] = serde_json::json!([4, 5]);
        let f = read_feed(&feed(vec![p.clone()])).unwrap();
        assert_eq!(f.notices[0].votes, Some(vec![4, 5, 0]), "as many counts as options");
        p["text"]["en"]["options"] = serde_json::json!(["A", "B"]);
        assert!(read_feed(&feed(vec![p.clone()])).unwrap().notices.is_empty(), "options differ between languages");
        p["text"]["en"]["options"] = serde_json::json!(["A"]);
        p["text"]["zh"]["options"] = serde_json::json!(["甲"]);
        assert!(read_feed(&feed(vec![p])).unwrap().notices.is_empty(), "one option is no poll");
    }

    #[test]
    fn answers() {
        assert_eq!(
            outcome(200, r#"{"result":"ok","reacts":{"🎉":4,"🍕":1}}"#.as_bytes()),
            Answer::Reacts(BTreeMap::from([("🎉".to_string(), 4)]))
        );
        assert_eq!(outcome(200, br#"{"result":"ok","votes":[1,2]}"#), Answer::Votes(vec![1, 2]));
        assert_eq!(outcome(409, br#"{"result":"ended","votes":[3,4]}"#), Answer::Ended(vec![3, 4]));
        assert_eq!(outcome(404, br#"{"result":"gone"}"#), Answer::Gone);
        assert_eq!(outcome(404, b"<html>not here</html>"), Answer::Refused, "a 404 from something else");
        assert_eq!(outcome(429, b""), Answer::TooMany);
        assert_eq!(outcome(200, b"<html>"), Answer::Refused, "a 200 from something else");
    }

    #[test]
    fn nothing_is_sent_for_what_the_receiver_would_refuse() {
        let place = Place { base: "http://127.0.0.1:9/notices".into(), local: true };
        assert_eq!(react(&place, "t", "ok", "🍕", true), Answer::Refused);
        assert_eq!(react(&place, "t", "Bad Id", "🎉", true), Answer::Refused);
        assert_eq!(vote(&place, "t", "ok", 4, None), Answer::Refused);
        assert_eq!(vote(&place, "t", "ok", 1, Some(1)), Answer::Refused, "the same option again");
    }

    #[test]
    fn only_dotany_app_over_https_or_a_test_receiver_here() {
        let real = Place { base: ADDRESS.into(), local: false };
        assert!(real.allowed(&net::parse(ADDRESS).unwrap()));
        assert!(!real.allowed(&net::parse("http://dotany.app/notices").unwrap()));
        assert!(!real.allowed(&net::parse("http://127.0.0.1:8000/notices").unwrap()));
        assert!(!real.allowed(&net::parse("https://evil.example/notices").unwrap()));
        let test = Place { base: "http://127.0.0.1:8000/notices".into(), local: true };
        assert!(test.allowed(&net::parse("http://127.0.0.1:8000/notices/react").unwrap()));
    }

    #[test]
    fn mine_follows_the_presses_and_the_list() {
        let mut m = Mine::default();
        m.set_pressed("a", "🎉", true);
        m.set_pressed("a", "👍", true);
        m.set_pressed("a", "🎉", false);
        assert!(!m.pressed("a", "🎉") && m.pressed("a", "👍"));
        m.votes.insert("gone".into(), 1);
        m.trim(&read_feed(&feed(vec![notice("a", 1)])).unwrap());
        assert!(m.votes.is_empty() && m.pressed("a", "👍"));
    }

    #[test]
    fn the_dot_shows_for_a_newer_notice_in_this_language() {
        let mut ja = notice("ja-only", 9);
        ja["langs"] = serde_json::json!(["ja"]);
        let f = read_feed(&feed(vec![ja, notice("all", 5)])).unwrap();
        let mut m = Mine { seen: "all".into(), ..Mine::default() };
        assert!(!unseen(&f, &m, "zh"), "the newest for Chinese is seen");
        assert!(unseen(&f, &m, "ja"), "Japanese has a newer one");
        m.seen = "ja-only".into();
        assert!(!unseen(&f, &m, "ja"));
    }

    #[test]
    fn answers_go_into_the_kept_list() {
        let mut p = notice("poll", 1);
        p["poll"] = serde_json::json!({ "ends": 9 });
        p["text"]["zh"]["options"] = serde_json::json!(["甲", "乙"]);
        p["text"]["en"]["options"] = serde_json::json!(["A", "B"]);
        let mut f = read_feed(&feed(vec![p])).unwrap();
        apply(&mut f, "poll", &Answer::Votes(vec![7, 8]));
        apply(&mut f, "poll", &Answer::Votes(vec![1, 2, 3]));
        assert_eq!(f.notices[0].votes, Some(vec![7, 8]), "counts for another number of options are ignored");
        apply(&mut f, "poll", &Answer::Reacts(BTreeMap::from([("👍".to_string(), 1)])));
        assert_eq!(f.notices[0].reacts.len(), 1);
    }
}
