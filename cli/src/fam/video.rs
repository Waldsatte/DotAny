//! Films: their facts, their subtitles as text, pictures of their frames, and edits (a lossless cut, a title, a cover).
//!
//! The container is read by DotAny Video's own readers (MP4 and Matroska), which only read bytes and never decode:
//! the facts the file states and the words of its subtitle tracks. What only decoding tells (the frame rate, the
//! sound tracks' languages, a film in AVI or WMV, the pictures themselves) is the system's: Media Foundation on
//! Windows, AVFoundation on macOS. A film protected by DRM is never decoded.
//!
//! An edit is DotAny Video's own save: a new container written around the original's samples, which are copied
//! unread, so nothing is decoded or encoded. It is written to a new file; the original is only read.

use crate::fail::{Fail, What};
use crate::range::clock;
use serde_json::{Value, json};
use std::path::{Path, PathBuf};

// DotAny Video's readers, built in from its own sources. They reach each other, and the family's guard on declared
// lengths, as siblings (`super::media`, `super::limits`), so they are declared side by side here. Parts of them only
// Video's window uses (the player's) are not called from this program.
#[allow(dead_code)]
#[path = "../../../video/src-tauri/src/formats.rs"]
mod formats;
#[allow(dead_code)]
#[path = "../../../shared/rust/src/limits.rs"]
mod limits;
#[allow(dead_code)]
#[path = "../../../video/src-tauri/src/media.rs"]
mod media;
#[allow(dead_code)]
#[path = "../../../video/src-tauri/src/mkv.rs"]
mod mkv;
#[allow(dead_code)]
#[path = "../../../video/src-tauri/src/mp4.rs"]
mod mp4;

use formats::Container;
use media::{Cover, Cue, Edit, Facts, Media, SubTrack};

/// What the system's decoding tells about a film.
#[derive(Debug, Default, Clone, PartialEq)]
struct Probe {
    seconds: f64,
    width: u32,
    height: u32,
    frame_rate: Option<f64>,
    video: Option<String>,
    audio: Vec<Audio>,
}

#[derive(Debug, Default, Clone, PartialEq)]
struct Audio {
    language: Option<String>,
    title: Option<String>,
    codec: Option<String>,
    channels: u32,
    sample_rate: u32,
}

/// One frame, 8-bit RGB, rows from the top.
struct Picture {
    rgb: Vec<u8>,
    width: u32,
    height: u32,
}

/// Why the system's decoding gave nothing.
#[derive(Debug, Clone, PartialEq)]
enum Sys {
    Drm,
    Unreadable,
    /// a film with sound only
    NoPictures,
    /// the system has no decoder for these pictures; the codec, when it is known
    NoDecoder(Option<String>),
    Failed(String),
}

/// The file's container, by its first bytes, and Video's reading of it.
fn open(p: &Path) -> Result<(Container, Media), Fail> {
    let kind = match formats::sniff_file(p) {
        Ok(Some(k)) => k,
        Ok(None) => {
            let name = p.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
            return Err(Fail::at(p, if formats::allowed_name(&name) { What::Damaged } else { What::Unknown }));
        }
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Err(Fail::at(p, What::Missing)),
        Err(_) => return Err(Fail::at(p, What::Unreadable)),
    };
    Ok((kind, Media::open(p, kind)))
}

/// An MP4 whose tracks are encrypted names them `encv` and `enca`.
fn protected(f: &Facts) -> bool {
    f.video.as_deref() == Some("encv") || f.audio.as_deref() == Some("enca")
}

fn round3(x: f64) -> f64 {
    (x * 1000.0).round() / 1000.0
}

/// A codec as people know it, from an MP4 or QuickTime four-character code, a Matroska codec ID, or what the system
/// calls it. Anything not known is given as the file names it.
fn codec_name(raw: &str) -> String {
    let k = raw.trim().to_ascii_lowercase();
    let name = match k.as_str() {
        "avc1" | "avc3" | "h264" | "x264" | "v_mpeg4/iso/avc" => "H.264",
        "hvc1" | "hev1" | "hevc" | "h265" | "v_mpegh/iso/hevc" => "HEVC",
        "av01" | "v_av1" => "AV1",
        "vp09" | "vp90" | "v_vp9" => "VP9",
        "vp08" | "vp80" | "v_vp8" => "VP8",
        "mp4v" | "v_mpeg4/iso/asp" | "v_mpeg4/iso/sp" | "xvid" | "divx" | "dx50" | "fmp4" => "MPEG-4 Part 2",
        "mp2v" | "mpg2" | "mpeg-2" | "v_mpeg2" => "MPEG-2",
        "mp1v" | "v_mpeg1" => "MPEG-1",
        "wmv3" => "WMV 9",
        "wvc1" => "VC-1",
        "wmv1" | "wmv2" => "WMV",
        "mjpg" | "mjpa" | "jpeg" | "v_mjpeg" => "Motion JPEG",
        "ap4h" | "ap4x" | "apch" | "apcn" | "apcs" | "apco" | "v_prores" => "ProRes",
        "theora" | "v_theora" => "Theora",
        "mp4a" | "aac" | "a_aac" => "AAC",
        ".mp3" | "mp3" | "a_mpeg/l3" => "MP3",
        "mp2" | "a_mpeg/l2" => "MP2",
        "ac-3" | "ac3" | "a_ac3" => "AC-3",
        "ec-3" | "eac3" | "a_eac3" => "E-AC-3",
        "opus" | "a_opus" => "Opus",
        "vorbis" | "a_vorbis" => "Vorbis",
        "flac" | "a_flac" => "FLAC",
        "alac" | "a_alac" => "ALAC",
        "dts" | "a_dts" => "DTS",
        "truehd" | "a_truehd" => "TrueHD",
        "wma" => "WMA",
        "lpcm" | "sowt" | "twos" | "in24" | "in32" | "fl32" | "fl64" | "pcm" => "PCM",
        _ if k.starts_with("a_aac") => "AAC",
        _ if k.starts_with("a_pcm") => "PCM",
        _ => return raw.trim().to_string(),
    };
    name.to_string()
}

/// A subtitle track's name for a heading: its title and language, whichever the file gives.
fn label(t: &SubTrack, i: usize) -> String {
    let name = t.name.as_deref().map(str::trim).filter(|n| !n.is_empty());
    let lang = t.language.as_deref().map(str::trim).filter(|l| !l.is_empty());
    match (name, lang) {
        (Some(n), Some(l)) if !n.eq_ignore_ascii_case(l) => format!("{n} ({l})"),
        (Some(n), _) => n.to_string(),
        (None, Some(l)) => l.to_string(),
        (None, None) => format!("track {}", i + 1),
    }
}

pub fn info(p: &Path) -> Result<Value, Fail> {
    let (kind, media) = open(p)?;
    let facts = media.facts();
    let probe = sys::probe(p);
    if let (Media::Sealed(_), Err(e)) = (&media, &probe) {
        // nothing in the file could be read, and the system can't open it either
        return Err(sys_fail(p, kind, e.clone()));
    }
    let probe = probe.unwrap_or_default();
    let seconds = if facts.duration > 0.0 { facts.duration } else { probe.seconds };
    let (width, height) = if facts.width > 0 { (facts.width, facts.height) } else { (probe.width, probe.height) };
    let video = facts.video.as_deref().map(codec_name).or(probe.video.clone());
    let audio = facts.audio.as_deref().map(codec_name).or_else(|| probe.audio.first().and_then(|a| a.codec.clone()));
    let audio_tracks: Vec<Value> = probe
        .audio
        .iter()
        .map(|a| {
            json!({
                "language": a.language,
                "title": a.title,
                "codec": a.codec,
                "channels": (a.channels > 0).then_some(a.channels),
                "sample_rate": (a.sample_rate > 0).then_some(a.sample_rate),
            })
        })
        .collect();
    let subtitle_tracks: Vec<Value> = facts
        .subtitles
        .iter()
        .map(|t| {
            json!({
                "language": t.language,
                "title": t.name,
                // words that can be read, or pictures that can't
                "kind": match t.kind { "srt" | "ass" | "vtt" | "tx3g" => "text", "picture" => "pictures", _ => "other" },
                "default": t.default,
                "forced": t.forced,
            })
        })
        .collect();
    Ok(json!({
        "format": kind.label(),
        "seconds": round3(seconds),
        "width": width,
        "height": height,
        "frame_rate": probe.frame_rate.map(round3),
        "video_codec": video,
        "audio_codec": audio,
        "title": facts.title,
        "protected": protected(&facts),
        "audio_tracks": audio_tracks,
        "subtitle_tracks": subtitle_tracks,
    }))
}

/// The words of one ASS line: a drawing (`{\p1}` … `{\p0}`) is a shape, not words; other `{…}` are styling; `\N` is a
/// new line, `\h` a space that doesn't break. As DotAny Video's page reads them.
fn ass_words(raw: &str) -> String {
    let mut out = String::new();
    let mut drawing = false;
    let mut rest = raw;
    while !rest.is_empty() {
        if let Some(body) = rest.strip_prefix('{') {
            let end = body.find('}').map_or(body.len(), |e| e + 1);
            let tag = &body[..end.min(body.len())];
            let p = tag.find("\\p").and_then(|i| tag[i + 2..].chars().next());
            match p {
                Some('0') => drawing = false,
                Some(c) if c.is_ascii_digit() => drawing = true,
                _ => {}
            }
            rest = &body[end.min(body.len())..];
            continue;
        }
        let c = rest.chars().next().unwrap_or_default();
        rest = &rest[c.len_utf8()..];
        if drawing {
            continue;
        }
        if c == '\\' {
            match rest.chars().next() {
                Some('N' | 'n') => {
                    out.push('\n');
                    rest = &rest[1..];
                    continue;
                }
                Some('h') => {
                    out.push(' ');
                    rest = &rest[1..];
                    continue;
                }
                _ => {}
            }
        }
        out.push(c);
    }
    lines(&out)
}

/// The other kinds are plain lines, which may carry `<i>`-style tags or an ASS-style `{\an8}`.
fn plain_words(raw: &str) -> String {
    let mut out = String::new();
    let mut rest = raw;
    while let Some(c) = rest.chars().next() {
        let skip_to = match c {
            '<' => rest.find('>'),
            '{' if rest[1..].starts_with('\\') => rest.find('}'),
            _ => None,
        };
        match skip_to {
            Some(end) => rest = &rest[end + 1..],
            None => {
                if c != '\r' {
                    out.push(c);
                }
                rest = &rest[c.len_utf8()..];
            }
        }
    }
    lines(&out)
}

fn lines(s: &str) -> String {
    s.split('\n').map(str::trim).filter(|l| !l.is_empty()).collect::<Vec<_>>().join("\n")
}

/// A track's cues as lines `[m:ss] words`, in time order. An ASS line in a film starts with ReadOrder, Layer, Style,
/// Name, the three margins and Effect; the words come after. Lines on screen at the same time (a sign above the
/// speech) are one line, joined by " / ".
fn cue_lines(cues: &[Cue], kind: &str) -> Vec<String> {
    let mut shown: Vec<(f64, f64, String)> = Vec::new();
    for c in cues {
        let words = if kind == "ass" {
            ass_words(&c.text.splitn(9, ',').nth(8).unwrap_or_default())
        } else {
            plain_words(&c.text)
        };
        if words.is_empty() || c.b <= c.a {
            continue;
        }
        shown.push((c.a, c.b, words));
    }
    shown.sort_by(|x, y| x.0.total_cmp(&y.0).then(x.1.total_cmp(&y.1)));
    let mut merged: Vec<(f64, f64, String)> = Vec::new();
    for (a, b, words) in shown {
        match merged.iter_mut().find(|m| m.0 == a && m.1 == b) {
            Some(m) if !m.2.split('\n').any(|l| l == words) => m.2 = format!("{}\n{words}", m.2),
            Some(_) => {}
            None => merged.push((a, b, words)),
        }
    }
    merged.into_iter().map(|(a, _, words)| format!("[{}] {}", clock(a.floor()), words.replace('\n', " / "))).collect()
}

const NO_SUBTITLES: &str = "This video has no subtitles.";
const ONLY_PICTURES: &str = "This video's subtitles are images, so there is no text to read.";

pub fn read(p: &Path) -> Result<String, Fail> {
    let (_, media) = open(p)?;
    let facts = media.facts();
    let mut sections = Vec::new();
    let mut pictures = Vec::new();
    for (i, t) in facts.subtitles.iter().enumerate() {
        if t.kind == "picture" {
            pictures.push(label(t, i));
            continue;
        }
        if !matches!(t.kind, "srt" | "ass" | "vtt" | "tx3g") {
            continue;
        }
        let Ok(cues) = media.cues(p, i) else { continue };
        let lines = cue_lines(&cues, t.kind);
        if !lines.is_empty() {
            sections.push(format!("## Subtitles: {}\n\n{}", label(t, i), lines.join("\n")));
        }
    }
    if sections.is_empty() {
        return Ok(if pictures.is_empty() { NO_SUBTITLES } else { ONLY_PICTURES }.to_string());
    }
    if !pictures.is_empty() {
        sections.push(format!("Image subtitles, not read: {}.", pictures.join(", ")));
    }
    Ok(sections.join("\n\n") + "\n")
}

/// The name of the picture of the frame at `t` seconds: `frame-90500.png` for 90.5.
fn frame_name(t: f64) -> String {
    format!("frame-{}.png", (t * 1000.0).round().max(0.0) as u64)
}

fn past_end(t: f64, length: f64) -> String {
    format!(
        "The video is {} long, so there's no frame at {}. Ask for a time within its length.",
        clock(length.floor()),
        clock(t)
    )
}

/// What to say when the system has no decoder for the pictures.
fn no_decoder(codec: Option<&str>) -> String {
    let named = codec.map(|c| format!(" ({c})")).unwrap_or_default();
    if cfg!(windows) {
        let store = match codec {
            Some("HEVC") => " Install HEVC Video Extensions from the Microsoft Store, then try again.",
            Some("AV1") => " Install AV1 Video Extension from the Microsoft Store, then try again.",
            Some("VP9") | Some("VP8") => " Install VP9 Video Extensions from the Microsoft Store, then try again.",
            _ => "",
        };
        format!("Windows can't decode this video{named}, so no frame can be shown.{store}")
    } else if cfg!(target_os = "macos") {
        format!("macOS can't decode this video{named}, so no frame can be shown.")
    } else {
        "Video frames can be rendered on Windows and macOS only.".to_string()
    }
}

fn sys_fail(p: &Path, kind: Container, e: Sys) -> Fail {
    let what = match e {
        Sys::Drm => What::Drm,
        Sys::Unreadable => What::Unreadable,
        Sys::NoPictures => What::NotFor("This video has audio only, so it has no frames to render.".into()),
        Sys::NoDecoder(codec) => What::Decode(no_decoder(codec.as_deref())),
        Sys::Failed(_) if kind.by_system() => What::Damaged,
        Sys::Failed(s) => What::Failed(s),
    };
    Fail::at(p, what)
}

pub fn frames(p: &Path, at: &[f64], dir: &Path) -> Result<Vec<PathBuf>, Fail> {
    let (kind, media) = open(p)?;
    let facts = media.facts();
    if protected(&facts) {
        return Err(Fail::at(p, What::Drm));
    }
    if let Some(t) = at.iter().find(|t| !t.is_finite() || **t < 0.0) {
        return Err(Fail::usage(format!("{t} isn't a time in the video. Give times like 90, 1:30 or 0:01:30.5.")));
    }
    let length =
        if facts.duration > 0.0 { facts.duration } else { sys::probe(p).map_err(|e| sys_fail(p, kind, e))?.seconds };
    if length > 0.0 {
        if let Some(&t) = at.iter().find(|t| **t > length) {
            return Err(Fail::at(p, What::Edit(past_end(t, length))));
        }
    }
    let pictures = sys::grab(p, at).map_err(|e| sys_fail(p, kind, e))?;
    let mut out = Vec::new();
    for (&t, pic) in at.iter().zip(pictures) {
        let to = dir.join(frame_name(t));
        image::save_buffer_with_format(
            &to,
            &pic.rgb,
            pic.width,
            pic.height,
            image::ExtendedColorType::Rgb8,
            image::ImageFormat::Png,
        )
        .map_err(|_| Fail::at(p, What::Failed("couldn't save a frame in the temporary folder".into())))?;
        out.push(to);
    }
    Ok(out)
}

// ---------- edits: DotAny Video's save, without its window ----------

/// The largest picture taken as a cover, as DotAny Video takes one.
const LARGEST_COVER: u64 = 64 << 20;

/// What an edit asks for. `trim` is the times asked for, in seconds; either end left out is the film's own.
#[derive(Debug, Default, Clone, PartialEq)]
struct Ask {
    trim: Option<(Option<f64>, Option<f64>)>,
    title: Option<String>,
    cover: Option<PathBuf>,
}

const TRIM_SHAPE: &str =
    "trim takes {\"from\": …, \"to\": …} with times like 90, \"1:30\" or \"0:01:30.5\"; either may be left out.";

/// A time given as seconds or as text people write (`1:30`).
fn ask_time(v: &Value) -> Result<Option<f64>, Fail> {
    let t = match v {
        Value::Null => return Ok(None),
        Value::Number(n) => n.as_f64(),
        Value::String(s) => crate::range::time(s),
        _ => None,
    };
    match t {
        Some(t) if t.is_finite() && t >= 0.0 => Ok(Some(t)),
        _ => Err(Fail::usage(format!("{v} isn't a time in the video. {TRIM_SHAPE}"))),
    }
}

/// The keys an edit of a film takes: `trim`, `title`, `cover`. A key given as null is left out.
fn parse_ask(ask: &Value) -> Result<Ask, Fail> {
    let map = match ask {
        Value::Object(m) => m,
        Value::Null => return Ok(Ask::default()),
        _ => return Err(Fail::usage("A video's edit is an object with trim, title or cover.")),
    };
    let mut out = Ask::default();
    for (k, v) in map {
        if v.is_null() {
            continue;
        }
        match k.as_str() {
            "trim" => {
                let Value::Object(t) = v else { return Err(Fail::usage(TRIM_SHAPE)) };
                if let Some(other) = t.keys().find(|k| *k != "from" && *k != "to") {
                    return Err(Fail::usage(format!("trim has no \"{other}\". {TRIM_SHAPE}")));
                }
                let from = t.get("from").map(ask_time).transpose()?.flatten();
                let to = t.get("to").map(ask_time).transpose()?.flatten();
                if from.is_none() && to.is_none() {
                    return Err(Fail::usage(TRIM_SHAPE));
                }
                if let (Some(a), Some(b)) = (from, to) {
                    if b <= a {
                        return Err(Fail::usage("The end of a cut has to come after its start."));
                    }
                }
                out.trim = Some((from, to));
            }
            "title" => {
                let Value::String(s) = v else {
                    return Err(Fail::usage("title takes text. Give \"\" to remove the video's title."));
                };
                out.title = Some(s.clone());
            }
            "cover" => {
                let Value::String(s) = v else {
                    return Err(Fail::usage("cover takes the path of a JPG or PNG image."));
                };
                if s.trim().is_empty() {
                    return Err(Fail::usage("cover takes the path of a JPG or PNG image."));
                }
                let p = PathBuf::from(s);
                out.cover = Some(std::path::absolute(&p).unwrap_or(p));
            }
            other => {
                return Err(Fail::usage(format!(
                    "A video's {other} can't be changed. Its edits are trim, title and cover."
                )));
            }
        }
    }
    Ok(out)
}

/// The keyframe nearest `t` among `keys[lo..=hi]`; the earlier one when two are as near. As DotAny Video's trim grips
/// find theirs.
fn nearest_key(keys: &[f64], t: f64, lo: usize, hi: usize) -> usize {
    let mut best = lo;
    for i in lo..=hi.min(keys.len().saturating_sub(1)) {
        if (keys[i] - t).abs() < (keys[best] - t).abs() {
            best = i;
        }
    }
    best
}

/// Where a cut lands, as DotAny Video's trim grips land: only on a keyframe or the very ends of the film, since the
/// samples are copied, not re-encoded. The start goes to the nearest keyframe (the first one is the film's start); the
/// end goes to the nearest keyframe after the start, or to the film's end when that is nearer. Answers the start's
/// keyframe (0: not cut) and the end's (None: not cut).
fn snap(keys: &[f64], length: f64, from: Option<f64>, to: Option<f64>) -> (usize, Option<usize>) {
    let n = keys.len();
    let a = match from {
        Some(t) if n > 0 => nearest_key(keys, t, 0, n - 1),
        _ => 0,
    };
    let b = match to {
        Some(t) if a + 1 < n => {
            let i = nearest_key(keys, t, a + 1, n - 1);
            if (length - t).abs() < (keys[i] - t).abs() { None } else { Some(i) }
        }
        _ => None,
    };
    (a, b)
}

/// The time a cut's end landed on, said against the time asked for.
fn moved(asked: Option<f64>, actual: f64) -> &'static str {
    match asked {
        None => "end",
        Some(t) if (actual - t).abs() < 0.0005 => "exact",
        Some(t) if actual < t => "earlier",
        Some(_) => "later",
    }
}

/// The parts of a file's state that change when it is written: its length and when it was last written.
fn stamp(p: &Path) -> Option<(u64, std::time::SystemTime)> {
    let m = std::fs::metadata(p).ok()?;
    Some((m.len(), m.modified().ok()?))
}

const NOT_REWRITTEN: &str = "This video's structure can't be rewritten, so it wasn't changed.";

/// The cover asked for, read as DotAny Video reads one: a JPG or PNG, by its first bytes.
fn read_cover(p: &Path) -> Result<Cover, Fail> {
    let meta = std::fs::metadata(p).map_err(|e| {
        Fail::at(p, if e.kind() == std::io::ErrorKind::NotFound { What::Missing } else { What::Unreadable })
    })?;
    if !meta.is_file() {
        return Err(Fail::at(p, What::Missing));
    }
    if meta.len() > LARGEST_COVER {
        return Err(Fail::at(p, What::Edit("The cover image is larger than 64 MB. Use a smaller one.".into())));
    }
    let bytes = std::fs::read(p).map_err(|_| Fail::at(p, What::Unreadable))?;
    Cover::from_bytes(bytes).ok_or_else(|| Fail::at(p, What::Edit("A cover has to be a JPG or PNG image.".into())))
}

/// Edits `file` the way DotAny Video saves one: a cut at keyframes (no re-encoding), a new title, a new cover from a
/// JPG or PNG. The edited film, in the same container, is written to `out`; `file` is only read. With nothing asked,
/// `out` isn't written.
pub fn edit(file: &Path, ask: &Value, out: &Path) -> Result<Value, Fail> {
    let asked = parse_ask(ask).map_err(|f| Fail { file: Some(file.display().to_string()), ..f })?;
    let before = stamp(file);
    let (kind, media) = open(file)?;
    if !matches!(kind, Container::Mp4 | Container::Matroska | Container::Webm) {
        return Err(Fail::at(
            file,
            What::NotFor(format!(
                "{} videos can't be edited, only MP4, MOV, M4V, MKV and WebM.",
                kind.label().to_ascii_uppercase()
            )),
        ));
    }
    let facts = media.facts();
    if protected(&facts) {
        return Err(Fail::at(file, What::Drm));
    }
    if asked == Ask::default() {
        return Ok(json!({ "saved": false, "done": {}, "notFound": [] }));
    }
    if matches!(media, Media::Sealed(_)) || !facts.can_tag {
        return Err(Fail::at(file, What::Edit(NOT_REWRITTEN.into())));
    }

    let mut done = serde_json::Map::new();
    let mut answer = serde_json::Map::new();
    let (mut from_key, mut to_key) = (None, None);
    if let Some((from, to)) = asked.trim {
        let (keys, length) = (&facts.keys, facts.duration);
        if !facts.can_trim || keys.is_empty() || length <= 0.0 {
            return Err(Fail::at(
                file,
                What::Edit(
                    "This video can't be cut without re-encoding, so it wasn't changed. Its title and cover can \
                     still be changed."
                        .into(),
                ),
            ));
        }
        if let Some(t) = [from, to].into_iter().flatten().find(|t| *t > length + 0.0005) {
            return Err(Fail::at(
                file,
                What::Edit(format!(
                    "The video is {} long, so it can't be cut at {}. Give times within its length.",
                    clock(length.floor()),
                    clock(t)
                )),
            ));
        }
        let (a, b) = snap(keys, length, from, to);
        if a == 0 && b.is_none() {
            let listed = if keys.len() <= 12 {
                format!(" Its keyframes are at {}.", keys.iter().map(|k| clock(*k)).collect::<Vec<_>>().join(", "))
            } else {
                String::new()
            };
            return Err(Fail::at(
                file,
                What::Edit(format!(
                    "A cut lands on a keyframe, and the ones nearest these times are the video's start and end, so \
                     nothing would be cut.{listed}"
                )),
            ));
        }
        let (at_from, at_to) = (if a == 0 { 0.0 } else { keys[a] }, b.map_or(length, |k| keys[k]));
        answer.insert(
            "trim".into(),
            json!({
                "from": round3(at_from),
                "to": round3(at_to),
                "snapped": {
                    "from": if from.is_none() { "start" } else { moved(from, at_from) },
                    "to": moved(to, at_to),
                },
            }),
        );
        (from_key, to_key) = ((a > 0).then_some(a), b);
        done.insert("trim".into(), json!(1));
    }
    let cover = asked.cover.as_deref().map(read_cover).transpose()?;
    if asked.title.is_some() {
        done.insert("title".into(), json!(1));
    }
    if cover.is_some() {
        done.insert("cover".into(), json!(1));
    }
    let change = Edit { from_key, to_key, title: asked.title, cover };

    let plan = media.plan(file, &change).map_err(|s| {
        Fail::at(file, if s.contains("structure") { What::Edit(NOT_REWRITTEN.into()) } else { What::Failed(s) })
    })?;
    let written = (|| -> std::io::Result<()> {
        let mut source = std::fs::File::open(file)?;
        let mut made = std::fs::File::create(out)?;
        plan.write_until(&mut source, &mut made, None)?;
        made.sync_all()
    })();
    // the plan says where the samples were when the film was read: a film written to meanwhile gave a mix of two
    let changed = stamp(file) != before;
    if written.is_err() || changed {
        let _ = std::fs::remove_file(out);
        let what = if changed {
            What::Failed("the video changed while it was being edited".into())
        } else if !file.exists() {
            What::Missing
        } else {
            What::Unwritable
        };
        return Err(Fail::at(file, what));
    }
    answer.insert("saved".into(), json!(true));
    answer.insert("done".into(), Value::Object(done));
    answer.insert("notFound".into(), json!([]));
    Ok(Value::Object(answer))
}

/// Media Foundation: a source reader for the facts only decoding gives, and, with its video processing on (which
/// turns any decoder's output into RGB32), for the frames.
#[cfg(windows)]
mod sys {
    use super::{Audio, Picture, Probe, Sys, codec_name};
    use std::mem::ManuallyDrop;
    use std::path::Path;
    use windows::Win32::Media::MediaFoundation::*;
    use windows::Win32::System::Com::StructuredStorage::{
        PROPVARIANT, PROPVARIANT_0, PROPVARIANT_0_0, PROPVARIANT_0_0_0, PropVariantClear,
    };
    use windows::Win32::System::Com::{COINIT_MULTITHREADED, CoInitializeEx, CoUninitialize};
    use windows::Win32::System::Variant::{VT_I8, VT_LPWSTR, VT_UI8};
    use windows::core::{GUID, HSTRING, Interface};

    /// The most samples read after a seek to reach the time asked for: a key frame is rarely more than ten seconds
    /// before it.
    const MOST_SAMPLES: usize = 20_000;
    /// A frame larger than this (in pixels) is damage, not a film.
    const LARGEST: u64 = 1 << 27;

    /// COM and Media Foundation for one piece of work, ended when dropped.
    struct Started {
        com: bool,
    }

    impl Started {
        fn new() -> Result<Started, Sys> {
            // RPC_E_CHANGED_MODE: the thread already has COM its own way, which Media Foundation works in too
            let com = unsafe { CoInitializeEx(None, COINIT_MULTITHREADED) }.is_ok();
            if let Err(e) = unsafe { MFStartup(MF_VERSION, MFSTARTUP_NOSOCKET) } {
                if com {
                    unsafe { CoUninitialize() };
                }
                return Err(Sys::Failed(e.message()));
            }
            Ok(Started { com })
        }
    }

    impl Drop for Started {
        fn drop(&mut self) {
            unsafe {
                let _ = MFShutdown();
                if self.com {
                    CoUninitialize();
                }
            }
        }
    }

    fn from_error(e: windows::core::Error) -> Sys {
        let c = e.code().0 as u32;
        // the content-protection codes (0xC00D71xx), and Windows Media DRM's older ones (0xC00D27xx-0xC00D28xx)
        let drm = c == MF_E_DRM_UNSUPPORTED.0 as u32
            || c & 0xFFFF_FF00 == 0xC00D_7100
            || (0xC00D_2700..=0xC00D_28FF).contains(&c);
        if drm {
            Sys::Drm
        } else if c == MF_E_UNSUPPORTED_BYTESTREAM_TYPE.0 as u32 {
            Sys::NoDecoder(None)
        } else if [0x8007_0002, 0x8007_0003, 0x8007_0005, 0x8007_0020].contains(&c) {
            // not found, no path, access denied, in use by another program
            Sys::Unreadable
        } else {
            Sys::Failed(e.message())
        }
    }

    /// A Media Foundation subtype's codec. Most are a four-character code or a WAVE format tag in the first field of
    /// the base GUID {XXXXXXXX-0000-0010-8000-00AA00389B71}.
    pub(super) fn codec_of_subtype(g: GUID) -> Option<String> {
        const MPEG2: u128 = 0xe06d8026_db46_11cf_b4d1_00805f6cbbea;
        const DDPLUS: u128 = 0xa7fb87af_2d02_42fb_a4d4_05cd93843bdd;
        match g.to_u128() {
            MPEG2 => return Some("MPEG-2".into()),
            DDPLUS => return Some("E-AC-3".into()),
            _ => {}
        }
        if g.data2 != 0 || g.data3 != 0x0010 || g.data4 != [0x80, 0x00, 0x00, 0xAA, 0x00, 0x38, 0x9B, 0x71] {
            return None;
        }
        let tag = match g.data1 {
            0x0001 | 0x0003 => "pcm",
            0x0050 => "mp2",
            0x0055 => "mp3",
            0x0160..=0x0163 => "wma",
            0x1610 => "aac",
            0x2000 => "ac3",
            0x2001 => "dts",
            0x6C61 => "alac",
            0x704F => "opus",
            0xF1AC => "flac",
            n if n > 0xFFFF => {
                let s: String = n.to_le_bytes().iter().map(|&b| b as char).collect();
                return Some(codec_name(&s));
            }
            _ => return None,
        };
        Some(codec_name(tag))
    }

    fn reader(p: &Path, pictures: bool) -> Result<IMFSourceReader, Sys> {
        let full = std::path::absolute(p).unwrap_or_else(|_| p.to_path_buf());
        unsafe {
            let mut attrs = None;
            MFCreateAttributes(&mut attrs, 1).map_err(from_error)?;
            let attrs = attrs.ok_or_else(|| Sys::Failed("no attributes".into()))?;
            if pictures {
                attrs.SetUINT32(&MF_SOURCE_READER_ENABLE_VIDEO_PROCESSING, 1).map_err(from_error)?;
            }
            MFCreateSourceReaderFromURL(&HSTRING::from(full.as_os_str()), &attrs).map_err(from_error)
        }
    }

    enum Said {
        Number(u64),
        Text(String),
    }

    /// An attribute of the film (`stream` MF_SOURCE_READER_MEDIASOURCE) or of one of its streams.
    fn said(r: &IMFSourceReader, stream: u32, key: &GUID) -> Option<Said> {
        unsafe {
            let mut v = r.GetPresentationAttribute(stream, key).ok()?;
            let inner = &v.Anonymous.Anonymous;
            let out = match inner.vt {
                VT_UI8 => Some(Said::Number(inner.Anonymous.uhVal)),
                VT_LPWSTR if !inner.Anonymous.pwszVal.is_null() => {
                    inner.Anonymous.pwszVal.to_string().ok().map(Said::Text)
                }
                _ => None,
            };
            let _ = PropVariantClear(&mut v);
            out
        }
    }

    fn text(r: &IMFSourceReader, stream: u32, key: &GUID) -> Option<String> {
        match said(r, stream, key) {
            Some(Said::Text(s)) => Some(s.trim().to_string()).filter(|s| !s.is_empty()),
            _ => None,
        }
    }

    /// Two numbers packed in one attribute: width and height, numerator and denominator.
    fn pair(v: u64) -> (u32, u32) {
        ((v >> 32) as u32, v as u32)
    }

    pub(super) fn probe(p: &Path) -> Result<Probe, Sys> {
        let _mf = Started::new()?;
        let r = reader(p, false)?;
        let mut out = Probe::default();
        if let Some(Said::Number(n)) = said(&r, MF_SOURCE_READER_MEDIASOURCE.0 as u32, &MF_PD_DURATION) {
            out.seconds = n as f64 / 1e7;
        }
        for i in 0..64u32 {
            let mt = match unsafe { r.GetNativeMediaType(i, 0) } {
                Ok(m) => m,
                Err(e) if e.code() == MF_E_INVALIDSTREAMNUMBER => break,
                Err(_) => continue,
            };
            let (major, sub) = unsafe { (mt.GetGUID(&MF_MT_MAJOR_TYPE).ok(), mt.GetGUID(&MF_MT_SUBTYPE).ok()) };
            let codec = sub.and_then(codec_of_subtype);
            if major == Some(MFMediaType_Video) && out.video.is_none() && out.width == 0 {
                if let Ok(v) = unsafe { mt.GetUINT64(&MF_MT_FRAME_SIZE) } {
                    (out.width, out.height) = pair(v);
                }
                if let Ok(v) = unsafe { mt.GetUINT64(&MF_MT_FRAME_RATE) } {
                    let (n, d) = pair(v);
                    out.frame_rate = (n > 0 && d > 0).then(|| n as f64 / d as f64);
                }
                out.video = codec;
            } else if major == Some(MFMediaType_Audio) {
                out.audio.push(Audio {
                    language: text(&r, i, &MF_SD_LANGUAGE).filter(|l| !l.eq_ignore_ascii_case("und")),
                    title: text(&r, i, &MF_SD_STREAM_NAME),
                    codec,
                    channels: unsafe { mt.GetUINT32(&MF_MT_AUDIO_NUM_CHANNELS) }.unwrap_or(0),
                    sample_rate: unsafe { mt.GetUINT32(&MF_MT_AUDIO_SAMPLES_PER_SECOND) }.unwrap_or(0),
                });
            }
        }
        if out.seconds == 0.0 && out.video.is_none() && out.audio.is_empty() {
            return Err(Sys::NoDecoder(None));
        }
        Ok(out)
    }

    /// The RGB32 output's width, height and stride (negative when its rows run from the bottom).
    fn layout(r: &IMFSourceReader, stream: u32) -> Result<(u32, u32, i32), Sys> {
        unsafe {
            let mt = r.GetCurrentMediaType(stream).map_err(from_error)?;
            let (w, h) = pair(mt.GetUINT64(&MF_MT_FRAME_SIZE).map_err(from_error)?);
            if w == 0 || h == 0 || w as u64 * h as u64 > LARGEST {
                return Err(Sys::Failed("the frame size isn't valid for a video".into()));
            }
            let stride = mt.GetUINT32(&MF_MT_DEFAULT_STRIDE).map(|s| s as i32).unwrap_or(w as i32 * 4);
            Ok((w, h, stride))
        }
    }

    /// The sample's pixels as RGB, cut to `shown` (a decoder may pad 1080 rows to 1088).
    fn picture(s: &IMFSample, (w, h, stride): (u32, u32, i32), shown: Option<(u32, u32)>) -> Result<Picture, Sys> {
        let (ow, oh) = match shown {
            Some((sw, sh)) if sw > 0 && sh > 0 => (sw.min(w), sh.min(h)),
            _ => (w, h),
        };
        let (ow_, oh_) = (ow as usize, oh as usize);
        let mut rgb = Vec::with_capacity(ow_ * oh_ * 3);
        let mut take = |row: &[u8]| {
            for px in row[..ow_ * 4].chunks_exact(4) {
                rgb.extend_from_slice(&[px[2], px[1], px[0]]);
            }
        };
        unsafe {
            let buf = s.ConvertToContiguousBuffer().map_err(from_error)?;
            if let Ok(two) = buf.cast::<IMF2DBuffer>() {
                let (mut scan0, mut pitch) = (std::ptr::null_mut(), 0i32);
                two.Lock2D(&mut scan0, &mut pitch).map_err(from_error)?;
                if scan0.is_null() || (pitch.unsigned_abs() as usize) < ow_ * 4 {
                    let _ = two.Unlock2D();
                    return Err(Sys::Failed("the picture's rows are shorter than the picture".into()));
                }
                for y in 0..oh_ {
                    let row = scan0.offset(y as isize * pitch as isize);
                    take(std::slice::from_raw_parts(row, ow_ * 4));
                }
                let _ = two.Unlock2D();
            } else {
                let (mut ptr, mut len) = (std::ptr::null_mut(), 0u32);
                buf.Lock(&mut ptr, None, Some(&mut len)).map_err(from_error)?;
                let abs = stride.unsigned_abs() as usize;
                if ptr.is_null() || abs < ow_ * 4 || (len as usize) < abs * h as usize {
                    let _ = buf.Unlock();
                    return Err(Sys::Failed("the picture is smaller than its size says".into()));
                }
                for y in 0..oh_ {
                    let at = if stride < 0 { h as usize - 1 - y } else { y };
                    take(std::slice::from_raw_parts(ptr.add(at * abs), ow_ * 4));
                }
                let _ = buf.Unlock();
            }
        }
        Ok(Picture { rgb, width: ow, height: oh })
    }

    pub(super) fn grab(p: &Path, times: &[f64]) -> Result<Vec<Picture>, Sys> {
        let _mf = Started::new()?;
        let r = reader(p, true)?;
        let first = MF_SOURCE_READER_FIRST_VIDEO_STREAM.0 as u32;
        unsafe {
            let native = r.GetNativeMediaType(first, 0).map_err(|_| Sys::NoPictures)?;
            let codec = native.GetGUID(&MF_MT_SUBTYPE).ok().and_then(codec_of_subtype);
            let shown = native.GetUINT64(&MF_MT_FRAME_SIZE).ok().map(pair);
            r.SetStreamSelection(MF_SOURCE_READER_ALL_STREAMS.0 as u32, false).map_err(from_error)?;
            r.SetStreamSelection(first, true).map_err(from_error)?;
            let want = MFCreateMediaType().map_err(from_error)?;
            want.SetGUID(&MF_MT_MAJOR_TYPE, &MFMediaType_Video).map_err(from_error)?;
            want.SetGUID(&MF_MT_SUBTYPE, &MFVideoFormat_RGB32).map_err(from_error)?;
            if let Err(e) = r.SetCurrentMediaType(first, None, &want) {
                return Err(match from_error(e) {
                    Sys::Drm => Sys::Drm,
                    _ => Sys::NoDecoder(codec),
                });
            }
            let mut size = layout(&r, first)?;
            let mut out = Vec::new();
            for &t in times {
                let target = (t * 1e7).round() as i64;
                let at = PROPVARIANT {
                    Anonymous: PROPVARIANT_0 {
                        Anonymous: ManuallyDrop::new(PROPVARIANT_0_0 {
                            vt: VT_I8,
                            Anonymous: PROPVARIANT_0_0_0 { hVal: target },
                            ..Default::default()
                        }),
                    },
                };
                r.SetCurrentPosition(&GUID::zeroed(), &at).map_err(from_error)?;
                // the seek lands on the key frame before the time; the frame shown at the time is read up to
                let (mut last, mut chosen): (Option<IMFSample>, Option<IMFSample>) = (None, None);
                for _ in 0..MOST_SAMPLES {
                    let (mut flags, mut ts, mut sample) = (0u32, 0i64, None);
                    r.ReadSample(first, 0, None, Some(&mut flags), Some(&mut ts), Some(&mut sample))
                        .map_err(from_error)?;
                    let flags = flags as i32;
                    if flags & MF_SOURCE_READERF_ERROR.0 != 0 {
                        return Err(Sys::Failed("the video stopped decoding".into()));
                    }
                    if flags & MF_SOURCE_READERF_CURRENTMEDIATYPECHANGED.0 != 0 {
                        size = layout(&r, first)?;
                    }
                    if let Some(s) = sample {
                        let dur = s.GetSampleDuration().unwrap_or(0);
                        let covers = if dur > 0 { ts + dur > target } else { ts >= target };
                        if covers {
                            // with no duration to go by, a frame past the time is later than the one shown at it
                            chosen = Some(match last.take() {
                                Some(l) if dur <= 0 && ts > target => l,
                                _ => s,
                            });
                            break;
                        }
                        last = Some(s);
                    }
                    if flags & MF_SOURCE_READERF_ENDOFSTREAM.0 != 0 {
                        chosen = last.take();
                        break;
                    }
                }
                let s = chosen.ok_or_else(|| Sys::Failed("no frame was decoded at this time".into()))?;
                out.push(picture(&s, size, shown)?);
            }
            Ok(out)
        }
    }
}

/// AVFoundation, through the Objective-C runtime: an asset's tracks for the facts, and its image generator for the
/// frames, with no tolerance so the frame is the one at the time asked for.
#[cfg(target_os = "macos")]
mod sys {
    use super::{Audio, Picture, Probe, Sys, codec_name};
    use objc2::encode::{Encode, Encoding, RefEncode};
    use objc2::msg_send;
    use objc2::rc::{Retained, autoreleasepool};
    use objc2::runtime::{AnyClass, AnyObject, Bool};
    use objc2_foundation::{NSString, NSURL};
    use std::ffi::c_void;
    use std::path::Path;

    /// CoreMedia's time: `value / timescale` seconds.
    #[repr(C)]
    #[derive(Clone, Copy)]
    struct CMTime {
        value: i64,
        timescale: i32,
        flags: u32,
        epoch: i64,
    }

    unsafe impl Encode for CMTime {
        const ENCODING: Encoding = Encoding::Struct("?", &[i64::ENCODING, i32::ENCODING, u32::ENCODING, i64::ENCODING]);
    }

    unsafe impl RefEncode for CMTime {
        const ENCODING_REF: Encoding = Encoding::Pointer(&Self::ENCODING);
    }

    impl CMTime {
        fn seconds(self) -> f64 {
            // flags bit 0: the time is valid
            if self.flags & 1 == 1 && self.timescale > 0 { self.value as f64 / self.timescale as f64 } else { 0.0 }
        }
    }

    /// CoreGraphics' size, as AVAssetTrack's naturalSize answers it.
    #[repr(C)]
    #[derive(Clone, Copy)]
    struct CGSize {
        width: f64,
        height: f64,
    }

    unsafe impl Encode for CGSize {
        const ENCODING: Encoding = Encoding::Struct("CGSize", &[f64::ENCODING, f64::ENCODING]);
    }

    #[repr(transparent)]
    #[derive(Clone, Copy)]
    struct CGImageRef(*mut c_void);

    unsafe impl Encode for CGImageRef {
        const ENCODING: Encoding = Encoding::Pointer(&Encoding::Struct("CGImage", &[]));
    }

    #[repr(C)]
    struct CGRect {
        x: f64,
        y: f64,
        width: f64,
        height: f64,
    }

    /// CoreAudio's description of a sound stream.
    #[repr(C)]
    struct StreamDescription {
        sample_rate: f64,
        format: u32,
        format_flags: u32,
        bytes_per_packet: u32,
        frames_per_packet: u32,
        bytes_per_frame: u32,
        channels: u32,
        bits_per_channel: u32,
        reserved: u32,
    }

    #[link(name = "AVFoundation", kind = "framework")]
    extern "C" {}

    #[link(name = "CoreMedia", kind = "framework")]
    extern "C" {
        fn CMTimeMakeWithSeconds(seconds: f64, timescale: i32) -> CMTime;
        fn CMFormatDescriptionGetMediaSubType(desc: *const c_void) -> u32;
        fn CMAudioFormatDescriptionGetStreamBasicDescription(desc: *const c_void) -> *const StreamDescription;
    }

    #[link(name = "CoreGraphics", kind = "framework")]
    extern "C" {
        fn CGImageGetWidth(image: *mut c_void) -> usize;
        fn CGImageGetHeight(image: *mut c_void) -> usize;
        fn CGImageRelease(image: *mut c_void);
        fn CGColorSpaceCreateDeviceRGB() -> *mut c_void;
        fn CGColorSpaceRelease(space: *mut c_void);
        fn CGBitmapContextCreate(
            data: *mut c_void,
            width: usize,
            height: usize,
            bits_per_component: usize,
            bytes_per_row: usize,
            space: *mut c_void,
            info: u32,
        ) -> *mut c_void;
        fn CGContextDrawImage(context: *mut c_void, rect: CGRect, image: *mut c_void);
        fn CGContextRelease(context: *mut c_void);
    }

    /// kCGImageAlphaPremultipliedLast | kCGBitmapByteOrder32Big: bytes in the order R, G, B, A.
    const RGBA: u32 = 1 | (4 << 12);
    const LARGEST: usize = 1 << 27;

    fn fourcc(n: u32) -> String {
        n.to_be_bytes().iter().map(|&b| b as char).collect()
    }

    fn asset(p: &Path) -> Result<Retained<AnyObject>, Sys> {
        let full = std::path::absolute(p).unwrap_or_else(|_| p.to_path_buf());
        let path = NSString::from_str(&full.to_string_lossy());
        let class = AnyClass::get(c"AVURLAsset").ok_or_else(|| Sys::Failed("AVFoundation isn't available".into()))?;
        let made: Option<Retained<AnyObject>> = unsafe {
            let url = NSURL::fileURLWithPath(&path);
            msg_send![class, URLAssetWithURL: &*url, options: std::ptr::null::<AnyObject>()]
        };
        made.ok_or(Sys::Unreadable)
    }

    fn tracks(asset: &AnyObject, kind: &str) -> Vec<Retained<AnyObject>> {
        unsafe {
            let kind = NSString::from_str(kind);
            let list: Option<Retained<AnyObject>> = msg_send![asset, tracksWithMediaType: &*kind];
            let Some(list) = list else { return Vec::new() };
            let n: usize = msg_send![&*list, count];
            (0..n).map(|i| msg_send![&*list, objectAtIndex: i]).collect()
        }
    }

    fn first_description(track: &AnyObject) -> Option<*const c_void> {
        unsafe {
            let list: Option<Retained<AnyObject>> = msg_send![track, formatDescriptions];
            let list = list?;
            let n: usize = msg_send![&*list, count];
            if n == 0 {
                return None;
            }
            let d: *mut AnyObject = msg_send![&*list, objectAtIndex: 0usize];
            (!d.is_null()).then_some(d as *const c_void)
        }
    }

    fn language(track: &AnyObject) -> Option<String> {
        let l: Option<Retained<NSString>> = unsafe { msg_send![track, languageCode] };
        l.map(|s| s.to_string()).filter(|s| !s.is_empty() && s != "und")
    }

    fn title(track: &AnyObject) -> Option<String> {
        unsafe {
            let items: Option<Retained<AnyObject>> = msg_send![track, commonMetadata];
            let items = items?;
            let n: usize = msg_send![&*items, count];
            (0..n).find_map(|i| {
                let item: Retained<AnyObject> = msg_send![&*items, objectAtIndex: i];
                let key: Option<Retained<NSString>> = msg_send![&*item, commonKey];
                if key.map(|k| k.to_string()) != Some("title".into()) {
                    return None;
                }
                let value: Option<Retained<NSString>> = msg_send![&*item, stringValue];
                value.map(|v| v.to_string()).filter(|v| !v.trim().is_empty())
            })
        }
    }

    pub(super) fn probe(p: &Path) -> Result<Probe, Sys> {
        autoreleasepool(|_| {
            let asset = asset(p)?;
            let mut out = Probe::default();
            let length: CMTime = unsafe { msg_send![&*asset, duration] };
            out.seconds = length.seconds();
            if let Some(v) = tracks(&asset, "vide").first() {
                let size: CGSize = unsafe { msg_send![&**v, naturalSize] };
                (out.width, out.height) = (size.width.abs().round() as u32, size.height.abs().round() as u32);
                let rate: f32 = unsafe { msg_send![&**v, nominalFrameRate] };
                out.frame_rate = (rate > 0.0).then_some(rate as f64);
                out.video =
                    first_description(v).map(|d| codec_name(&fourcc(unsafe { CMFormatDescriptionGetMediaSubType(d) })));
            }
            for a in tracks(&asset, "soun") {
                let d = first_description(&a);
                let stream = d.map(|d| unsafe { CMAudioFormatDescriptionGetStreamBasicDescription(d) });
                let (channels, sample_rate) = match stream {
                    Some(s) if !s.is_null() => unsafe { ((*s).channels, (*s).sample_rate.round() as u32) },
                    _ => (0, 0),
                };
                out.audio.push(Audio {
                    language: language(&a),
                    title: title(&a),
                    codec: d.map(|d| codec_name(&fourcc(unsafe { CMFormatDescriptionGetMediaSubType(d) }))),
                    channels,
                    sample_rate,
                });
            }
            if out.video.is_none() && out.audio.is_empty() {
                // AVFoundation doesn't open this kind of film at all (MKV, WebM, AVI)
                return Err(Sys::NoDecoder(None));
            }
            Ok(out)
        })
    }

    pub(super) fn grab(p: &Path, times: &[f64]) -> Result<Vec<Picture>, Sys> {
        autoreleasepool(|_| {
            let asset = asset(p)?;
            let video = tracks(&asset, "vide");
            let Some(v) = video.first() else {
                return Err(if tracks(&asset, "soun").is_empty() { Sys::NoDecoder(None) } else { Sys::NoPictures });
            };
            let codec =
                first_description(v).map(|d| codec_name(&fourcc(unsafe { CMFormatDescriptionGetMediaSubType(d) })));
            let class = AnyClass::get(c"AVAssetImageGenerator")
                .ok_or_else(|| Sys::Failed("AVFoundation isn't available".into()))?;
            let generator: Retained<AnyObject> = unsafe { msg_send![class, assetImageGeneratorWithAsset: &*asset] };
            let exact = CMTime { value: 0, timescale: 1, flags: 1, epoch: 0 };
            unsafe {
                let _: () = msg_send![&*generator, setAppliesPreferredTrackTransform: Bool::YES];
                let _: () = msg_send![&*generator, setRequestedTimeToleranceBefore: exact];
                let _: () = msg_send![&*generator, setRequestedTimeToleranceAfter: exact];
            }
            let mut out = Vec::new();
            for &t in times {
                let at = unsafe { CMTimeMakeWithSeconds(t, 600) };
                let mut error: *mut AnyObject = std::ptr::null_mut();
                let image: CGImageRef = unsafe {
                    msg_send![&*generator, copyCGImageAtTime: at, actualTime: std::ptr::null_mut::<CMTime>(), error: &mut error]
                };
                if image.0.is_null() {
                    return Err(Sys::NoDecoder(codec));
                }
                let picture = unsafe { rgb_of(image.0) };
                unsafe { CGImageRelease(image.0) };
                out.push(picture?);
            }
            Ok(out)
        })
    }

    /// The image drawn into a bitmap of known layout, then its RGB.
    unsafe fn rgb_of(image: *mut c_void) -> Result<Picture, Sys> {
        unsafe {
            let (w, h) = (CGImageGetWidth(image), CGImageGetHeight(image));
            if w == 0 || h == 0 || w.saturating_mul(h) > LARGEST {
                return Err(Sys::Failed("the frame size isn't valid for a video".into()));
            }
            let mut px = vec![0u8; w * h * 4];
            let space = CGColorSpaceCreateDeviceRGB();
            let context = CGBitmapContextCreate(px.as_mut_ptr().cast(), w, h, 8, w * 4, space, RGBA);
            CGColorSpaceRelease(space);
            if context.is_null() {
                return Err(Sys::Failed("couldn't draw the frame".into()));
            }
            CGContextDrawImage(context, CGRect { x: 0.0, y: 0.0, width: w as f64, height: h as f64 }, image);
            CGContextRelease(context);
            let rgb = px.chunks_exact(4).flat_map(|c| [c[0], c[1], c[2]]).collect();
            Ok(Picture { rgb, width: w as u32, height: h as u32 })
        }
    }
}

/// Elsewhere there is no system decoding to call on: only what the container says.
#[cfg(not(any(windows, target_os = "macos")))]
mod sys {
    use super::{Picture, Probe, Sys};
    use std::path::Path;

    pub(super) fn probe(_: &Path) -> Result<Probe, Sys> {
        Err(Sys::NoDecoder(None))
    }

    pub(super) fn grab(_: &Path, _: &[f64]) -> Result<Vec<Picture>, Sys> {
        Err(Sys::NoDecoder(None))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn cue(a: f64, b: f64, text: &str) -> Cue {
        Cue { a, b, text: text.into() }
    }

    #[test]
    fn cues_become_lines_with_their_time() {
        let cues = [
            cue(65.7, 67.0, "<i>Hello</i>\r\nthere"),
            cue(1.0, 2.0, "{\\an8}First"),
            cue(1.0, 2.0, "Sign"),
            cue(3.0, 3.0, "never shown"),
            cue(4.0, 5.0, "  "),
        ];
        assert_eq!(cue_lines(&cues, "srt"), vec!["[0:01] First / Sign", "[1:05] Hello / there"]);
    }

    #[test]
    fn an_ass_line_gives_its_words_only() {
        let cues = [cue(
            3725.0,
            3726.0,
            "12,0,Default,,0,0,0,,{\\i1}Well,{\\i0} hello\\Nworld{\\p1}m 0 0 l 10 10{\\p0}\\hagain",
        )];
        assert_eq!(cue_lines(&cues, "ass"), vec!["[1:02:05] Well, hello / world again"]);
        assert_eq!(ass_words("{\\p1}m 0 0 l 1 1"), "");
    }

    #[test]
    fn a_frame_is_named_by_its_milliseconds() {
        assert_eq!(frame_name(90.5), "frame-90500.png");
        assert_eq!(frame_name(0.0), "frame-0.png");
        assert_eq!(frame_name(1.0 / 3.0), "frame-333.png");
    }

    #[test]
    fn a_time_past_the_end_says_how_long_the_video_is() {
        assert_eq!(
            past_end(150.0, 92.4),
            "The video is 1:32 long, so there's no frame at 2:30. Ask for a time within its length."
        );
    }

    #[test]
    fn codecs_are_named_as_people_know_them() {
        assert_eq!(codec_name("avc1"), "H.264");
        assert_eq!(codec_name("V_MPEGH/ISO/HEVC"), "HEVC");
        assert_eq!(codec_name("A_AAC/MPEG4/LC"), "AAC");
        assert_eq!(codec_name("aac "), "AAC");
        assert_eq!(codec_name("fLaC"), "FLAC");
        assert_eq!(codec_name("A_PCM/INT/LIT"), "PCM");
        assert_eq!(codec_name("xyz9"), "xyz9");
    }

    #[test]
    fn a_track_is_headed_by_its_title_and_language() {
        let t = |name: Option<&str>, language: Option<&str>| SubTrack {
            name: name.map(Into::into),
            language: language.map(Into::into),
            kind: "srt",
            default: false,
            forced: false,
        };
        assert_eq!(label(&t(Some("English SDH"), Some("eng")), 0), "English SDH (eng)");
        assert_eq!(label(&t(None, Some("chi")), 0), "chi");
        assert_eq!(label(&t(Some(" "), None), 2), "track 3");
    }

    #[test]
    fn a_missing_decoder_says_what_to_install() {
        let s = no_decoder(Some("HEVC"));
        assert!(s.contains("(HEVC)"), "{s}");
        if cfg!(windows) {
            assert!(s.ends_with("Install HEVC Video Extensions from the Microsoft Store, then try again."), "{s}");
        }
    }

    #[test]
    fn a_file_that_is_not_a_film_is_refused() {
        let dir = std::env::temp_dir().join(format!("dotany-cli-video-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let fake = dir.join("fake.mp4");
        std::fs::write(&fake, b"not a film at all, just words").unwrap();
        assert_eq!(read(&fake).unwrap_err().what, What::Damaged);
        assert_eq!(read(&dir.join("gone.mp4")).unwrap_err().what, What::Missing);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_cut_lands_where_the_trim_grips_land() {
        let keys = [0.0, 2.0, 4.0, 6.0, 8.0];
        let length = 9.0;
        // the start goes to the nearest keyframe; the first is the film's start
        assert_eq!(snap(&keys, length, Some(2.9), None), (1, None));
        assert_eq!(snap(&keys, length, Some(0.9), None), (0, None));
        // as near to two: the earlier
        assert_eq!(snap(&keys, length, Some(3.0), None), (1, None));
        // the end goes to a keyframe after the start, or to the film's end when that is nearer
        assert_eq!(snap(&keys, length, None, Some(5.2)), (0, Some(3)));
        assert_eq!(snap(&keys, length, None, Some(8.6)), (0, None));
        // as near to the last keyframe as to the end: the keyframe
        assert_eq!(snap(&keys, length, None, Some(8.5)), (0, Some(4)));
        // the end never lands on or before the start
        assert_eq!(snap(&keys, length, Some(3.9), Some(4.1)), (2, Some(3)));
        // a start on the last keyframe leaves the end at the film's end
        assert_eq!(snap(&keys, length, Some(8.4), Some(8.6)), (4, None));
        // a film without keyframes isn't cut
        assert_eq!(snap(&[], length, Some(3.0), Some(5.0)), (0, None));
    }

    #[test]
    fn where_a_cut_moved_is_said() {
        assert_eq!(moved(Some(3.0), 2.0), "earlier");
        assert_eq!(moved(Some(3.0), 4.0), "later");
        assert_eq!(moved(Some(4.0), 4.0002), "exact");
        assert_eq!(moved(None, 9.0), "end");
    }

    #[test]
    fn an_edit_takes_trim_title_and_cover() {
        let a = parse_ask(&json!({ "trim": { "from": 10, "to": "1:30" }, "title": "Harbour", "cover": null })).unwrap();
        assert_eq!(a.trim, Some((Some(10.0), Some(90.0))));
        assert_eq!(a.title.as_deref(), Some("Harbour"));
        assert_eq!(a.cover, None);
        assert_eq!(parse_ask(&json!({ "trim": { "to": 5.5 } })).unwrap().trim, Some((None, Some(5.5))));
        // an empty title takes the title away
        assert_eq!(parse_ask(&json!({ "title": "" })).unwrap().title.as_deref(), Some(""));
        assert!(parse_ask(&json!({ "cover": "C:/pictures/a.png" })).unwrap().cover.is_some());
        assert_eq!(parse_ask(&json!({})).unwrap(), Ask::default());
        assert_eq!(parse_ask(&Value::Null).unwrap(), Ask::default());
        for bad in [
            json!({ "trim": { "from": 5, "to": 5 } }),
            json!({ "trim": { "from": -1 } }),
            json!({ "trim": {} }),
            json!({ "trim": [1, 2] }),
            json!({ "trim": { "from": 1, "end": 2 } }),
            json!({ "trim": { "from": "soon" } }),
            json!({ "title": 7 }),
            json!({ "cover": "" }),
            json!({ "subtitles": "a.srt" }),
            json!("trim"),
        ] {
            assert!(parse_ask(&bad).unwrap_err().is_usage(), "{bad}");
        }
    }

    #[test]
    fn films_that_are_only_played_are_not_edited() {
        let dir = std::env::temp_dir().join(format!("dotany-cli-video-edit-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let avi = dir.join("old.avi");
        let mut riff = b"RIFF\0\0\0\0AVI LIST".to_vec();
        riff.resize(64, 0);
        std::fs::write(&avi, &riff).unwrap();
        let out = dir.join("made.avi");
        let e = edit(&avi, &json!({ "title": "x" }), &out).unwrap_err();
        assert_eq!(e.what, What::NotFor("AVI videos can't be edited, only MP4, MOV, M4V, MKV and WebM.".into()));
        // an MP4 whose boxes can't be read is played if it can be, never rewritten
        let mp4 = dir.join("odd.mp4");
        let mut head = b"\0\0\0\x18ftypisom".to_vec();
        head.resize(64, 0);
        std::fs::write(&mp4, &head).unwrap();
        let e = edit(&mp4, &json!({ "title": "x" }), &dir.join("made.mp4")).unwrap_err();
        assert_eq!(e.what, What::Edit(NOT_REWRITTEN.into()));
        // nothing asked: nothing written
        let answer = edit(&mp4, &json!({}), &dir.join("made.mp4")).unwrap();
        assert_eq!(answer, json!({ "saved": false, "done": {}, "notFound": [] }));
        assert!(!out.exists() && !dir.join("made.mp4").exists());
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[cfg(windows)]
    #[test]
    fn media_foundation_subtypes_are_named() {
        use windows::core::GUID;
        assert_eq!(
            sys::codec_of_subtype(GUID::from_u128(0x34363248_0000_0010_8000_00aa00389b71)).as_deref(),
            Some("H.264")
        );
        assert_eq!(
            sys::codec_of_subtype(GUID::from_u128(0x00001610_0000_0010_8000_00aa00389b71)).as_deref(),
            Some("AAC")
        );
        assert_eq!(sys::codec_of_subtype(GUID::from_u128(0x12345678_1234_1234_1234_123456789abc)), None);
    }
}
