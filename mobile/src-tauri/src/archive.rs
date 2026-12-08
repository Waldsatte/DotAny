//! Archives the page can't read by itself: a 7z, a TAR in bzip2 or xz or one file compressed with them, and a ZIP that
//! has locked entries or entries packed in a way the page doesn't undo (deflate64, bzip2, LZMA, PPMd, xz). They are
//! listed and unpacked here, through dotany-unpack, the crate the desktop's Archive reads with; the page shows them the
//! same way as the archives it reads itself.
//!
//! Unpacking walks the archive once, in its own order, and writes each wanted entry straight to its file: a solid 7z
//! is decoded once however many of its files are taken, and no entry's bytes ever cross to the page.

use dotany_unpack::source::{Entry, EntryError, OpenError, Source};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::fs;
use std::io::{self, Write};
use std::path::{Component, Path, PathBuf};
use std::sync::Mutex;
use tauri::ipc::Channel;

#[derive(Serialize)]
pub struct Listing {
    /// the format as the desktop's Archive names it: zip, 7z, tar.bz2, xz …
    kind: &'static str,
    entries: Vec<Entry>,
}

/// What is inside. Fails with "locked" (a 7z whose names are encrypted, asked without a password), "wrong" (asked with
/// the wrong one) or "damaged".
#[tauri::command(async)]
pub fn archive_list(path: String, password: Option<String>) -> Result<Listing, String> {
    match Source::open(Path::new(&path), password.as_deref()) {
        Ok(src) => Ok(Listing { kind: src.kind.name(), entries: src.entries }),
        Err(OpenError::Locked) => Err("locked".into()),
        Err(OpenError::WrongPassword) => Err("wrong".into()),
        Err(OpenError::Damaged) => Err("damaged".into()),
    }
}

/// One entry to take out, and the file it becomes.
#[derive(Deserialize)]
pub struct Out {
    i: usize,
    to: String,
}

/// Sent for each entry as it is done: written, or why not ("password", "unsupported", "damaged").
#[derive(Serialize, Clone)]
pub struct Step {
    i: usize,
    ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    why: Option<EntryError>,
}

// the unpacking jobs the page has called off; each job removes its own number when it ends
static STOPPED: Mutex<Option<HashSet<u32>>> = Mutex::new(None);

fn stopped(job: u32) -> bool {
    STOPPED.lock().map(|s| s.as_ref().is_some_and(|s| s.contains(&job))).unwrap_or(false)
}

/// Calls off an unpacking job: the entry being written is left unfinished and removed, and nothing more is written.
#[tauri::command]
pub fn archive_stop(job: u32) {
    if let Ok(mut s) = STOPPED.lock() {
        s.get_or_insert_with(HashSet::new).insert(job);
    }
}

/// How a run ended: `finished` is false when it was called off; `sent` counts the steps sent, so the page can wait
/// for the last of them, which may arrive after the answer.
#[derive(Serialize)]
pub struct Done {
    finished: bool,
    sent: usize,
}

/// Takes the given entries out, each into its own file (through a temporary file beside it, so an entry cut short never
/// leaves half a file). `job` is the page's number for this run, for `archive_stop`.
#[tauri::command(async)]
pub fn archive_extract(path: String, password: Option<String>, out: Vec<Out>, job: u32, on: Channel<Step>) -> Result<Done, String> {
    let sent = std::cell::Cell::new(0);
    let result = extract(&path, password.as_deref(), out, job, &|step| {
        if on.send(step).is_ok() {
            sent.set(sent.get() + 1);
        }
    })
    .map(|finished| Done { finished, sent: sent.get() });
    if let Ok(mut s) = STOPPED.lock() {
        if let Some(s) = s.as_mut() {
            s.remove(&job);
        }
    }
    result
}

fn extract(path: &str, password: Option<&str>, out: Vec<Out>, job: u32, tell: &dyn Fn(Step)) -> Result<bool, String> {
    let mut targets: HashMap<usize, PathBuf> = HashMap::new();
    for o in out {
        let to = PathBuf::from(&o.to);
        // the page names every target inside the app's folders; a path that climbs out is never written
        if to.components().any(|c| matches!(c, Component::ParentDir)) || to.file_name().is_none() {
            return Err("bad path".into());
        }
        targets.insert(o.i, to);
    }
    let mut src = Source::open(Path::new(path), password).map_err(|e| match e {
        OpenError::Locked => "locked",
        OpenError::WrongPassword => "wrong",
        OpenError::Damaged => "damaged",
    })?;
    let mut halted = false;
    let walked = src.walk(password, &|i| targets.contains_key(&i), &mut |i, r| {
        if stopped(job) {
            halted = true;
            return Ok(false);
        }
        let Some(to) = targets.get(&i) else { return Ok(true) };
        let why = match r {
            Ok(r) => match write_entry(r, to, job) {
                Ok(()) => None,
                Err(e) if is_stop(&e) => {
                    halted = true;
                    return Ok(false);
                }
                // a wrong password can surface only as the decoder fails (ZipCrypto's check byte lets one in 256 pass)
                Err(e) if e.kind() == io::ErrorKind::InvalidInput || e.to_string().to_lowercase().contains("password") => {
                    Some(EntryError::Password)
                }
                Err(_) => Some(EntryError::Damaged),
            },
            Err(e) => Some(e),
        };
        tell(Step { i, ok: why.is_none(), why });
        Ok(true)
    });
    if halted {
        return Ok(false);
    }
    walked.map(|_| true).map_err(|_| "damaged".to_string())
}

fn write_entry(from: &mut dyn io::Read, to: &Path, job: u32) -> io::Result<()> {
    if let Some(dir) = to.parent() {
        fs::create_dir_all(dir)?;
    }
    let tmp = PathBuf::from(format!("{}.dotany-tmp", to.display()));
    let result = (|| {
        let mut f = Stoppable { f: fs::File::create(&tmp)?, job };
        io::copy(from, &mut f)?;
        f.f.sync_all()?;
        drop(f);
        fs::rename(&tmp, to)
    })();
    if result.is_err() {
        let _ = fs::remove_file(&tmp);
    }
    result
}

/// The error a called-off job's file gives. Not `Interrupted`: `io::copy` would take that as "try again".
#[derive(Debug)]
struct Stop;
impl std::fmt::Display for Stop {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("stopped")
    }
}
impl std::error::Error for Stop {}

fn is_stop(e: &io::Error) -> bool {
    e.get_ref().is_some_and(|e| e.is::<Stop>())
}

/// A file that refuses more bytes once its job is called off, so a large entry stops partway.
struct Stoppable {
    f: fs::File,
    job: u32,
}

impl Write for Stoppable {
    fn write(&mut self, buf: &[u8]) -> io::Result<usize> {
        if stopped(self.job) {
            return Err(io::Error::other(Stop));
        }
        self.f.write(buf)
    }
    fn flush(&mut self) -> io::Result<()> {
        self.f.flush()
    }
}
