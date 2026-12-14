//! Sounds: length, format and tags read with lofty, the tag reader DotAny Audio uses; converting is the hub's
//! converter (Audio's own readers and writers, dotany-sound); trimming, fades, evening out and tags are Audio's own
//! editing and Save As, through a job.

use crate::answer::Answer;
use crate::args::Call;
use crate::fail::{Fail, What, from_reason};
use crate::fam::paged;
use crate::kind::AUDIO;
use lofty::file::{AudioFile, TaggedFileExt};
use lofty::tag::Accessor;
use serde_json::{Map, Value, json};
use std::path::{Path, PathBuf};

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
            for (k, val) in [("title", tag.title()), ("artist", tag.artist()), ("album", tag.album()), ("genre", tag.genre())] {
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

pub fn convert(file: &Path, call: &Call, to: Option<&str>) -> Result<Vec<PathBuf>, Fail> {
    if !file.exists() {
        return Err(Fail::at(file, What::Missing));
    }
    let own = match crate::kind::ext(file).as_str() {
        "aif" => "aiff".to_string(),
        "oga" => "ogg".to_string(),
        o => o.to_string(),
    };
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
        None if to == own => Err(Fail::at(file, What::NotFor(format!(
            "The audio file is already {to}. Say what to change: --to, --trim, --fade-in, --fade-out, --normalize or a tag."
        )))),
        // M4A is read through the system, which only Audio does
        None if own == "m4a" => paged::make(AUDIO, "edit", file, &[], json!({ "format": to }), &to),
        None => dotany_convert::convert(&[file.to_path_buf()], &to, &Default::default(), |_| {})
            .map_err(|e| from_reason(&e.file, &e.reason)),
    }
}
