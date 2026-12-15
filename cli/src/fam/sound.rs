//! Sounds: length, format and tags read with lofty, the tag reader DotAny Audio uses; converting is the hub's
//! converter (Audio's own readers and writers, dotany-sound); trimming, fades, evening out, reverb, tags and cover
//! are Audio's own editing and Save As, through a job.

use crate::answer::Answer;
use crate::args::Call;
use crate::fail::{Fail, What, from_reason};
use crate::fam::paged;
use crate::job::{self, Ask};
use crate::kind::AUDIO;
use crate::place::Work;
use lofty::file::{AudioFile, TaggedFileExt};
use lofty::tag::Accessor;
use serde_json::{Map, Value, json};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

pub const WRITES: &[&str] = &["mp3", "flac", "wav", "aiff", "ogg"];

pub fn info(file: &Path) -> Result<Answer, Fail> {
    if !file.exists() {
        return Err(Fail::at(file, What::Missing));
    }
    let mut v = json!({
        "format": crate::kind::ext(file),
        "size": std::fs::metadata(file).map(|m| m.len()).unwrap_or(0),
    });
    // tracker modules and the old formats aren't lofty's: their format and size are what there is
    // a damaged file must not take the whole command down with it
    if let Ok(Ok(t)) = std::panic::catch_unwind(|| lofty::read_from_path(file)) {
        let p = t.properties();
        v["seconds"] = ((p.duration().as_secs_f64() * 1000.0).round() / 1000.0).into();
        if let Some(r) = p.sample_rate() {
            v["sampleRate"] = r.into();
        }
        if let Some(c) = p.channels() {
            v["channels"] = c.into();
        }
        if let Some(b) = p.audio_bitrate() {
            v["kbps"] = b.into();
        }
        let mut tags = Map::new();
        if let Some(tag) = t.primary_tag().or_else(|| t.first_tag()) {
            for (k, val) in
                [("title", tag.title()), ("artist", tag.artist()), ("album", tag.album()), ("genre", tag.genre())]
            {
                if let Some(val) = val.filter(|s| !s.trim().is_empty()) {
                    tags.insert(k.into(), val.into_owned().into());
                }
            }
            if let Some(n) = tag.track() {
                tags.insert("track".into(), n.into());
            }
        }
        if !tags.is_empty() {
            v["tags"] = Value::Object(tags);
        }
    }
    Ok(Answer::Json(v))
}

/// What Audio's editing is asked to do, from the command's options; `None` when nothing is.
pub fn edits(call: &Call) -> Result<Option<Map<String, Value>>, Fail> {
    let mut m = Map::new();
    if let Some(t) = call.get("trim") {
        let ts = crate::range::times(t).unwrap_or_default();
        if ts.len() != 2 || ts[1] <= ts[0] {
            return Err(Fail::usage("--trim takes where to start and where to end, like 0:05,1:30."));
        }
        m.insert("trim".into(), json!(ts));
    }
    for (opt, key) in [("fade-in", "fadeIn"), ("fade-out", "fadeOut")] {
        if let Some(t) = call.get(opt) {
            match crate::range::times(t).as_deref() {
                Some([s]) if *s > 0.0 => {
                    m.insert(key.into(), json!(s));
                }
                _ => return Err(Fail::usage(format!("--{opt} takes one length, like 2 or 0:02.5."))),
            }
        }
    }
    if call.flag("normalize") {
        m.insert("normalize".into(), true.into());
    }
    let mut tags = Map::new();
    for k in ["title", "artist", "album"] {
        if let Some(t) = call.get(k) {
            tags.insert(k.into(), t.into());
        }
    }
    if !tags.is_empty() {
        m.insert("tags".into(), Value::Object(tags));
    }
    Ok((!m.is_empty()).then_some(m))
}

/// The changes `edit` makes to a sound, as `ask` names them.
const EDIT_KEYS: [&str; 9] = ["trim", "fadeIn", "fadeOut", "normalize", "reverb", "title", "artist", "album", "cover"];
/// The adjust panel's reverb spaces, besides off.
const SPACES: [&str; 2] = ["room", "hall"];
/// Seconds Audio may take over an edit: a long song with a reverb is a long convolution.
const LIMIT_EDIT: u64 = 1800;

/// Seconds, from a number or from a time as people write it (`1:05.5`).
fn secs(v: &Value) -> Option<f64> {
    let t = match v {
        Value::Number(n) => n.as_f64()?,
        Value::String(s) => match crate::range::times(s.trim())?.as_slice() {
            [t] => *t,
            _ => return None,
        },
        _ => return None,
    };
    (t.is_finite() && t >= 0.0).then_some(t)
}

/// The edit job's args from `ask`, and the changes they make in `ask`'s names; `Err` says what is wrong with `ask`.
/// The cover's path is passed as given: `edit` checks the file itself.
fn edit_args(ask: &Value) -> Result<(Map<String, Value>, Vec<&'static str>), String> {
    let Some(ask) = ask.as_object() else { return Err("An edit is a JSON object of changes.".into()) };
    if let Some(k) = ask.keys().find(|k| !EDIT_KEYS.contains(&k.as_str())) {
        return Err(format!(
            "An audio file can't be edited with \u{201c}{k}\u{201d}. It takes {}.",
            EDIT_KEYS.join(", ")
        ));
    }
    let mut args = Map::new();
    let mut done = Vec::new();
    let mut tags = Map::new();
    for key in EDIT_KEYS {
        let Some(v) = ask.get(key).filter(|v| !v.is_null()) else { continue };
        match key {
            "trim" => {
                let (a, z) = match v {
                    Value::Object(o) => (o.get("from").and_then(secs), o.get("to").and_then(secs)),
                    Value::Array(a) if a.len() == 2 => (secs(&a[0]), secs(&a[1])),
                    _ => (None, None),
                };
                match (a, z) {
                    (Some(a), Some(z)) if z > a => args.insert("trim".into(), json!([a, z])),
                    _ => return Err("trim is { \"from\": seconds, \"to\": seconds }, the end after the start.".into()),
                };
            }
            "fadeIn" | "fadeOut" => match secs(v) {
                Some(t) if t > 0.0 => {
                    args.insert(key.into(), json!(t));
                }
                _ => return Err(format!("{key} is a length in seconds, more than 0.")),
            },
            "normalize" => match v.as_bool() {
                Some(true) => {
                    args.insert("normalize".into(), true.into());
                }
                Some(false) => continue,
                None => return Err("normalize is true or false.".into()),
            },
            "reverb" => {
                let (space, amount) = match v {
                    Value::String(s) => (s.trim().to_lowercase(), None),
                    Value::Object(o) => (
                        o.get("space").and_then(Value::as_str).unwrap_or_default().trim().to_lowercase(),
                        o.get("amount").filter(|a| !a.is_null()),
                    ),
                    _ => (String::new(), None),
                };
                if space == "off" {
                    continue;
                }
                if !SPACES.contains(&space.as_str()) {
                    return Err(
                        "reverb is \"room\" or \"hall\", or { \"space\": \"room\" or \"hall\", \"amount\": 0 to 100 }."
                            .into(),
                    );
                }
                let mut r = json!({ "space": space });
                if let Some(a) = amount {
                    match a.as_f64() {
                        Some(n) if (0.0..=100.0).contains(&n) => r["amount"] = n.round().into(),
                        _ => return Err("The reverb's amount is from 0 to 100.".into()),
                    }
                }
                args.insert("reverb".into(), r);
            }
            "title" | "artist" | "album" => match v.as_str() {
                Some(t) => {
                    tags.insert(key.into(), t.into());
                }
                None => return Err(format!("{key} is text.")),
            },
            "cover" => match v.as_str().map(str::trim).filter(|p| !p.is_empty()) {
                Some(p) => {
                    args.insert("cover".into(), p.into());
                }
                None => return Err("cover is the path of a JPEG or PNG picture.".into()),
            },
            _ => continue,
        }
        done.push(key);
    }
    if !tags.is_empty() {
        args.insert("tags".into(), Value::Object(tags));
    }
    Ok((args, done))
}

/// The format Audio writes for a file of this extension, when it writes it at all.
fn own_format(file: &Path) -> String {
    match crate::kind::ext(file).as_str() {
        "aif" => "aiff".to_string(),
        "oga" => "ogg".to_string(),
        o => o.to_string(),
    }
}

/// The file changed as `ask` says, written to `out` in its own format by Audio's own editing and Save As (the
/// editor's Keep, fades, loudness levelling, reverb, tags and cover). `file` is only read. Nothing asked writes nothing.
pub fn edit(file: &Path, ask: &Value, out: &Path) -> Result<Value, Fail> {
    if !file.exists() {
        return Err(Fail::at(file, What::Missing));
    }
    let (mut args, done) = edit_args(ask).map_err(|s| Fail::at(file, What::Usage(s)))?;
    if done.is_empty() {
        return Ok(json!({ "saved": false, "done": {}, "notFound": [] }));
    }
    let own = own_format(file);
    if !WRITES.contains(&own.as_str()) {
        return Err(Fail::at(
            file,
            What::Edit(format!(
                "DotAny only reads {} files, so this one can't be changed in place; convert it first, for example with \
             --to flac.",
                own.to_uppercase()
            )),
        ));
    }
    if let Some(c) = args.get("cover").and_then(Value::as_str).map(PathBuf::from) {
        let c = std::path::absolute(&c).unwrap_or(c);
        if !c.is_file() {
            return Err(Fail::at(&c, What::Missing));
        }
        if !matches!(crate::kind::ext(&c).as_str(), "jpg" | "jpeg" | "jfif" | "png") {
            return Err(Fail::at(file, What::Edit("The cover must be a JPEG or PNG picture.".into())));
        }
        args.insert("cover".into(), c.to_string_lossy().into_owned().into());
    }
    args.insert("format".into(), own.clone().into());
    // the job writes into a folder of its own beside `out`, so what it made is moved, not copied, into place
    static SEQ: AtomicU64 = AtomicU64::new(0);
    let out = std::path::absolute(out).unwrap_or_else(|_| out.to_path_buf());
    let parent = out.parent().ok_or_else(|| Fail::at(file, What::Unwritable))?;
    let dir = parent.join(format!(".~dotany-edit-{}-{}", std::process::id(), SEQ.fetch_add(1, Ordering::Relaxed)));
    std::fs::create_dir_all(&dir).map_err(|_| Fail::at(file, What::Unwritable))?;
    let work = Work { dir };
    let a = job::run_into(
        Ask { tool: AUDIO, what: "edit", file, more: &[], args: Value::Object(args), limit: LIMIT_EDIT },
        &work.dir,
    )?;
    let made = a.out().join(format!("out.{own}"));
    if !made.is_file() {
        return Err(Fail::at(file, What::Failed("DotAny Audio made nothing".into())));
    }
    if std::fs::rename(&made, &out).is_err() {
        std::fs::copy(&made, &out).map_err(|_| Fail::at(file, What::Unwritable))?;
    }
    let done: Map<String, Value> = done.into_iter().map(|k| (k.to_string(), 1.into())).collect();
    Ok(json!({ "saved": true, "done": done, "notFound": [] }))
}

pub fn convert(file: &Path, call: &Call, to: Option<&str>) -> Result<Vec<PathBuf>, Fail> {
    if !file.exists() {
        return Err(Fail::at(file, What::Missing));
    }
    let own = own_format(file);
    let edits = edits(call)?;
    let to = match to {
        Some(t) => t.to_string(),
        None if WRITES.contains(&own.as_str()) => own.clone(),
        None => "flac".into(),
    };
    if !WRITES.contains(&to.as_str()) {
        return Err(Fail::at(file, What::CantMake { to, can: WRITES.iter().map(|s| s.to_string()).collect() }));
    }
    match edits {
        Some(mut args) => {
            args.insert("format".into(), to.clone().into());
            paged::make(AUDIO, "edit", file, &[], Value::Object(args), &to)
        }
        None if to == own => Err(Fail::at(
            file,
            What::NotFor(format!(
                "The audio file is already {to}. Say what to change: --to, --trim, --fade-in, --fade-out, --normalize or a tag."
            )),
        )),
        // M4A is read through the system, which only Audio does
        None if own == "m4a" => paged::make(AUDIO, "edit", file, &[], json!({ "format": to }), &to),
        None => dotany_convert::convert(&[file.to_path_buf()], &to, &Default::default(), |_| {})
            .map_err(|e| from_reason(&e.file, &e.reason)),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn an_edit_is_read_into_audios_own_job_args() {
        let (args, done) = edit_args(&json!({
            "trim": { "from": 1.5, "to": "1:30" },
            "fadeIn": 2,
            "normalize": true,
            "reverb": { "space": "Hall", "amount": 30.4 },
            "title": "Song",
            "album": "Live",
        }))
        .unwrap();
        assert_eq!(args["trim"], json!([1.5, 90.0]));
        assert_eq!(args["fadeIn"], json!(2.0));
        assert_eq!(args["normalize"], json!(true));
        assert_eq!(args["reverb"], json!({ "space": "hall", "amount": 30.0 }));
        assert_eq!(args["tags"], json!({ "title": "Song", "album": "Live" }));
        assert_eq!(done, vec!["trim", "fadeIn", "normalize", "reverb", "title", "album"]);
        let (args, _) = edit_args(&json!({ "reverb": "room", "trim": [0, 5] })).unwrap();
        assert_eq!(args["reverb"], json!({ "space": "room" }));
        assert_eq!(args["trim"], json!([0.0, 5.0]));
    }

    #[test]
    fn nothing_asked_is_no_change() {
        for ask in [json!({}), json!({ "normalize": false, "reverb": "off", "title": null })] {
            assert!(edit_args(&ask).unwrap().1.is_empty(), "{ask}");
        }
    }

    #[test]
    fn an_edit_audio_cant_make_is_refused_with_how_to_write_it() {
        for bad in [
            json!({ "trim": { "from": 5, "to": 2 } }),
            json!({ "fadeOut": 0 }),
            json!({ "reverb": "cave" }),
            json!({ "reverb": { "space": "room", "amount": 140 } }),
            json!({ "title": 7 }),
            json!({ "cover": "" }),
            json!({ "pages": "1-2" }),
            json!([1]),
        ] {
            assert!(edit_args(&bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn a_format_audio_only_reads_is_converted_first() {
        let dir = std::env::temp_dir().join(format!("dotany-sound-test-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let f = dir.join("song.m4a");
        std::fs::write(&f, b"not really").unwrap();
        let e = edit(&f, &json!({ "title": "x" }), &dir.join("out.m4a")).unwrap_err();
        assert!(matches!(&e.what, What::Edit(s) if s.contains("convert it first")), "{e:?}");
        assert_eq!(edit(&f, &json!({}), &dir.join("out.m4a")).unwrap()["saved"], json!(false));
        assert!(!dir.join("out.m4a").exists());
        let _ = std::fs::remove_dir_all(&dir);
    }
}
