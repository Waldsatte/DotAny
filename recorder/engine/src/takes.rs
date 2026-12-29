//! Everything recorded so far: one WAV per take in the recordings folder, with a small JSON beside it for when it was
//! made, what was recorded and its marks. A take of the computer and the microphone together also has each of the two by
//! itself, in the `Tracks` folder there, under the take's own name. A take that was still recording when the program
//! stopped short is brought back intact.

use crate::{MIC, wav};
use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::OnceLock;
use std::time::{SystemTime, UNIX_EPOCH};

/// How files are written whole and thrown away, which the program brings: this package has no window and no system
/// layer of its own.
pub struct Disk {
    pub write: fn(&Path, &[u8]) -> Result<(), String>,
    /// To the recycle bin. False when it couldn't go: it is still where it was.
    pub trash: fn(&Path) -> bool,
    /// What a file being written is called until it is whole: such a file isn't a take.
    pub temp: &'static str,
}

static DISK: OnceLock<Disk> = OnceLock::new();

pub fn set_disk(d: Disk) {
    let _ = DISK.set(d);
}

fn disk() -> &'static Disk {
    DISK.get_or_init(|| Disk {
        write: |p, b| fs::write(p, b).map_err(|e| e.to_string()),
        trash: |p| fs::remove_file(p).is_ok(),
        temp: ".~",
    })
}

/// What was recorded: a program (its file), the whole computer or the microphone.
#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq)]
pub struct Source {
    pub id: String,
    /// A program's name; empty for the other two, whose names are the page's to say.
    #[serde(default)]
    pub name: String,
}

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
pub struct Meta {
    pub name: String,
    /// Milliseconds since 1970, when recording began.
    pub created: u64,
    /// Seconds from the start.
    #[serde(default)]
    pub marks: Vec<f64>,
    /// What is written at each mark; one for every mark, often empty.
    #[serde(default)]
    pub notes: Vec<String>,
    /// Nothing here in a take of an earlier version, which recorded the microphone alone.
    #[serde(default)]
    pub sources: Vec<Source>,
    /// Still being written. Left true by a program that stopped short.
    #[serde(default)]
    pub recording: bool,
    /// Brought back after the program stopped short.
    #[serde(default)]
    pub recovered: bool,
    /// Not all of what was heard is in the file: a write to the disk failed, or the disk fell so far behind that sound
    /// had to be dropped (`dropped` says how many samples).
    #[serde(default)]
    pub incomplete: bool,
    #[serde(default)]
    pub dropped: u64,
}

impl Meta {
    /// The computer's sound and the microphone's were both recorded.
    pub fn two(&self) -> bool {
        self.sources.iter().any(|s| s.id == MIC) && self.sources.iter().any(|s| s.id != MIC)
    }

    /// The marks with what is written at each.
    pub fn marks(&self) -> Vec<Mark> {
        let note = |i: usize| self.notes.get(i).cloned().unwrap_or_default();
        self.marks.iter().enumerate().map(|(i, at)| Mark { at: *at, note: note(i) }).collect()
    }

    pub fn set_marks(&mut self, mut marks: Vec<Mark>) {
        marks.retain(|m| m.at.is_finite());
        marks.sort_by(|a, b| a.at.total_cmp(&b.at));
        self.marks = marks.iter().map(|m| m.at.max(0.0)).collect();
        self.notes = marks.into_iter().map(|m| m.note).collect();
    }
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Mark {
    /// Seconds from the start.
    pub at: f64,
    #[serde(default)]
    pub note: String,
}

pub fn now_ms() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0)
}

pub fn meta_path(wav: &Path) -> PathBuf {
    wav.with_extension("json")
}

pub fn read_meta(wav: &Path) -> Option<Meta> {
    serde_json::from_slice(&fs::read(meta_path(wav)).ok()?).ok()
}

pub fn write_meta(wav: &Path, meta: &Meta) -> Result<(), String> {
    (disk().write)(&meta_path(wav), &serde_json::to_vec_pretty(meta).unwrap())
}

/// A take's two parts.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Track {
    Computer,
    Mic,
}

pub const TRACKS: [Track; 2] = [Track::Computer, Track::Mic];
const TRACKS_DIR: &str = "Tracks";

/// Where a part of the take is, or would be.
pub fn track_path(wav: &Path, t: Track) -> PathBuf {
    let stem = wav.file_stem().map(|s| s.to_string_lossy().into_owned()).unwrap_or_default();
    let part = match t {
        Track::Computer => "Computer",
        Track::Mic => "Microphone",
    };
    wav.with_file_name(TRACKS_DIR).join(format!("{stem} - {part}.wav"))
}

/// Both parts are there, as long as the take itself.
pub fn has_tracks(wav: &Path) -> bool {
    let frames = |p: &Path| wav::open_info(p).map(|i| i.frames());
    let whole = frames(wav);
    whole.is_some() && TRACKS.iter().all(|t| frames(&track_path(wav, *t)) == whole)
}

pub fn drop_tracks(wav: &Path) {
    TRACKS.iter().for_each(|t| drop(fs::remove_file(track_path(wav, *t))));
    // goes only when nothing is in it
    let _ = fs::remove_dir(wav.with_file_name(TRACKS_DIR));
}

/// A file name for a new take: its name, made safe, and numbered if the name is taken.
pub fn new_path(dir: &Path, name: &str) -> PathBuf {
    let safe: String =
        name.chars().map(|c| if "\\/:*?\"<>|".contains(c) || c.is_control() { '-' } else { c }).collect();
    let safe = safe.trim().trim_end_matches('.');
    let safe = if safe.is_empty() { "Recording" } else { safe };
    let mut path = dir.join(format!("{safe}.wav"));
    let mut n = 2;
    while path.exists() || meta_path(&path).exists() || TRACKS.iter().any(|t| track_path(&path, *t).exists()) {
        path = dir.join(format!("{safe} ({n}).wav"));
        n += 1;
    }
    path
}

#[derive(Serialize, Clone, Debug)]
pub struct Row {
    pub path: String,
    pub name: String,
    pub created: u64,
    pub rate: u32,
    pub frames: u64,
    pub marks: Vec<Mark>,
    pub sources: Vec<Source>,
    pub recovered: bool,
    pub incomplete: bool,
    pub live: bool,
}

fn files(dir: &Path) -> Vec<PathBuf> {
    let Ok(read) = fs::read_dir(dir) else { return Vec::new() };
    read.flatten()
        .map(|e| e.path())
        .filter(|p| p.extension().is_some_and(|e| e.eq_ignore_ascii_case("wav")) && p.is_file())
        .filter(|p| !p.file_name().is_some_and(|n| n.to_string_lossy().starts_with(disk().temp)))
        .collect()
}

/// Every take, newest first. `live` is the one being recorded right now, if any.
pub fn list(dir: &Path, live: Option<&Path>) -> Vec<Row> {
    let mut rows: Vec<Row> = files(dir)
        .into_iter()
        .filter_map(|p| {
            let meta = read_meta(&p)?;
            let info = wav::open_info(&p);
            Some(Row {
                rate: info.map_or(48000, |i| i.rate),
                frames: info.map_or(0, |i| i.frames()),
                marks: meta.marks(),
                live: live.is_some_and(|l| l.file_name() == p.file_name()),
                path: p.to_string_lossy().into_owned(),
                name: meta.name,
                created: meta.created,
                sources: meta.sources,
                recovered: meta.recovered,
                incomplete: meta.incomplete,
            })
        })
        .collect();
    rows.sort_by(|a, b| b.created.cmp(&a.created).then_with(|| b.path.cmp(&a.path)));
    rows
}

/// Takes the last run left mid-recording come back whole: the header is brought up to the sound that reached the disk,
/// and the take says it was found again. One still held by another Recorder window is left to it.
pub fn recover(dir: &Path) -> Vec<String> {
    let mut found = Vec::new();
    for p in files(dir) {
        let meta = read_meta(&p);
        if meta.as_ref().is_some_and(|m| !m.recording) {
            continue;
        }
        // another window writing it holds it shut to writers; then it isn't ours to touch
        let Ok(info) = wav::repair(&p) else { continue };
        let mut meta = meta.unwrap_or_else(|| Meta {
            name: p.file_stem().map(|s| s.to_string_lossy().into_owned()).unwrap_or_default(),
            created: fs::metadata(&p)
                .and_then(|m| m.modified())
                .ok()
                .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                .map_or(0, |d| d.as_millis() as u64),
            ..Default::default()
        });
        meta.recording = false;
        meta.recovered = true;
        // the parts were a moment ahead of the take or behind it: all three end where the shortest does
        let parts: Vec<_> = TRACKS.iter().map(|t| track_path(&p, *t)).collect();
        let lengths: Vec<_> = parts.iter().filter_map(|t| wav::repair(t).ok().map(|i| i.frames())).collect();
        if meta.two() && lengths.len() == 2 {
            let short = lengths.into_iter().fold(info.frames(), u64::min);
            parts.iter().chain([&p]).for_each(|f| drop(wav::shorten(f, short)));
        } else {
            drop_tracks(&p);
        }
        if write_meta(&p, &meta).is_ok() {
            found.push(p.to_string_lossy().into_owned());
        }
    }
    found
}

/// A take goes to the recycle bin with everything that belongs to it. The sound first: a WAV another program holds (a
/// player, OneDrive) stays with its JSON, so it stays in the list and can be deleted later, instead of becoming a file
/// nobody lists.
pub fn remove(p: &Path) -> bool {
    if p.exists() && !(disk().trash)(p) {
        return false;
    }
    for f in TRACKS.iter().map(|t| track_path(p, *t)).chain([meta_path(p)]) {
        if f.exists() {
            (disk().trash)(&f);
        }
    }
    let _ = fs::remove_dir(p.with_file_name(TRACKS_DIR));
    true
}

/// What belongs to the take at `from` follows it to its new name: `to` is the take's new file, which is there already.
pub fn follow(from: &Path, to: &Path) {
    for (was, now) in belongings(from).into_iter().zip(belongings(to)) {
        if was.exists() {
            let _ = fs::rename(was, now);
        }
    }
    if let Some(mut m) = read_meta(to) {
        m.name = to.file_stem().map(|s| s.to_string_lossy().into_owned()).unwrap_or(m.name);
        let _ = write_meta(to, &m);
    }
}

fn belongings(p: &Path) -> [PathBuf; 3] {
    [meta_path(p), track_path(p, Track::Computer), track_path(p, Track::Mic)]
}

/// Whether something else already has a name that would come with `to`. (Only the letters' case differing is the take
/// itself.)
pub fn taken(from: &Path, to: &Path) -> bool {
    let low = |p: &Path| p.to_string_lossy().to_lowercase();
    belongings(from).iter().zip(belongings(to)).any(|(a, b)| b.exists() && low(a) != low(&b))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn dir(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("dotany-recorder-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&d);
        fs::create_dir_all(d.join(TRACKS_DIR)).unwrap();
        d
    }
    fn put(p: &Path, channels: u16, frames: usize) {
        let body = vec![1u8; frames * channels as usize * 2];
        fs::write(p, [wav::header(48000, channels, 0).as_slice(), &body].concat()).unwrap();
    }
    fn both() -> Vec<Source> {
        [MIC, "C:\\a.exe"].map(|id| Source { id: id.into(), name: String::new() }).to_vec()
    }

    #[test]
    fn a_take_is_renamed_and_deleted_whole() {
        let d = dir("whole");
        let (a, b) = (d.join("a.wav"), d.join("课.wav"));
        put(&a, 2, 100);
        put(&track_path(&a, Track::Computer), 2, 100);
        put(&track_path(&a, Track::Mic), 1, 100);
        write_meta(&a, &Meta { name: "a".into(), sources: both(), ..Default::default() }).unwrap();
        assert!(has_tracks(&a));
        assert!(!taken(&a, &b));
        fs::rename(&a, &b).unwrap();
        follow(&a, &b);
        assert!(has_tracks(&b) && !meta_path(&a).exists());
        assert_eq!(list(&d, None)[0].name, "课");
        put(&d.join("Tracks/c - Computer.wav"), 2, 1);
        assert!(taken(&b, &d.join("c.wav")), "a part of that name is there");
        fs::remove_file(d.join("Tracks/c - Computer.wav")).unwrap();
        assert!(remove(&b));
        assert_eq!(fs::read_dir(&d).unwrap().count(), 0, "nothing left, the empty folder neither");
        let _ = fs::remove_dir_all(&d);
    }

    #[test]
    fn a_take_cut_short_comes_back_with_its_parts() {
        let d = dir("short");
        let a = d.join("a.wav");
        put(&a, 2, 100);
        put(&track_path(&a, Track::Computer), 2, 90);
        put(&track_path(&a, Track::Mic), 1, 95);
        write_meta(&a, &Meta { name: "a".into(), recording: true, sources: both(), ..Default::default() }).unwrap();
        // the microphone alone: the parts are only the take again, and go
        let b = d.join("b.wav");
        put(&b, 2, 50);
        put(&track_path(&b, Track::Computer), 2, 50);
        let mic = vec![Source { id: MIC.into(), name: String::new() }];
        write_meta(&b, &Meta { name: "b".into(), recording: true, sources: mic, ..Default::default() }).unwrap();
        assert_eq!(recover(&d).len(), 2);
        assert!(has_tracks(&a) && wav::open_info(&a).unwrap().frames() == 90);
        assert!(!track_path(&b, Track::Computer).exists() && wav::open_info(&b).unwrap().frames() == 50);
        assert!(list(&d, None).iter().all(|r| r.recovered));
        assert!(recover(&d).is_empty(), "once");
        let _ = fs::remove_dir_all(&d);
    }

    #[test]
    fn an_earlier_versions_take_is_read() {
        let d = dir("old");
        let a = d.join("a.wav");
        put(&a, 1, 10);
        fs::write(meta_path(&a), br#"{"name":"a","created":5,"marks":[2.0,1.5]}"#).unwrap();
        let r = &list(&d, None)[0];
        assert_eq!((r.marks.len(), r.marks[0].note.as_str(), r.sources.len()), (2, "", 0));
        let mut m = read_meta(&a).unwrap();
        m.set_marks(vec![Mark { at: 3.0, note: "b".into() }, Mark { at: 1.0, note: "a".into() }]);
        assert_eq!((m.marks, m.notes), (vec![1.0, 3.0], vec!["a".to_string(), "b".into()]));
        let _ = fs::remove_dir_all(&d);
    }

    // Windows' sharing modes: on the Mac another program holding the file never stops it going
    #[cfg(windows)]
    #[test]
    fn a_take_whose_sound_is_held_keeps_its_record() {
        use std::os::windows::fs::OpenOptionsExt;
        let d = dir("held");
        let a = d.join("a.wav");
        put(&a, 1, 10);
        fs::write(meta_path(&a), b"{}").unwrap();
        // another program has it open and shares nothing, as a player can
        let held = fs::OpenOptions::new().read(true).share_mode(0).open(&a).unwrap();
        assert!(!remove(&a));
        assert!(a.exists() && meta_path(&a).exists(), "both stay");
        drop(held);
        assert!(remove(&a));
        assert!(!a.exists() && !meta_path(&a).exists(), "both go");
        let _ = fs::remove_dir_all(&d);
    }
}
