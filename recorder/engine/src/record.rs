//! Recording: a thread opens the lit sources, adds them up (`mix`) and writes the result to the take's file as it comes,
//! so whatever was heard is on disk within a few hundredths of a second and survives the program stopping short. The
//! computer's part and the microphone's are written by themselves too; when only one of them was ever lit, those go at
//! the end. The same thread tells the page the line's new bars. Sources can be lit and put out while it records.

use crate::mix::{Mixer, Moment, Voice};
use crate::stream::{Stream, Want};
use crate::takes::{self, Meta, Source, Track};
use crate::{COMPUTER, MIC, system, wav};
use serde::Serialize;
use std::fs::{File, OpenOptions};
use std::io::{self, BufWriter, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::mpsc::{Sender, channel};
use std::sync::{Arc, Mutex};
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

/// What the page hears while recording: the new bars since the last message, and how far along it is.
#[derive(Serialize, Clone, Debug, Default)]
pub struct Live {
    pub frames: u64,
    /// The computer's left and right, and the microphone.
    pub bars: Vec<[f32; 3]>,
    /// How loud the microphone was in each hundredth of a second.
    pub mic: Vec<f32>,
    /// The microphone went away. What was recorded is kept, and the other sources go on.
    pub lost: bool,
    /// The disk stopped taking the sound; what reached it is kept.
    pub failed: bool,
    /// The recording has ended by itself.
    pub over: bool,
}

pub type Tell = Box<dyn FnMut(Live) + Send>;

#[derive(Debug, PartialEq)]
pub enum Failed {
    /// No microphone to record from, or it couldn't be opened.
    NoMic,
    /// None of the sources could be opened.
    NoSource,
    Disk(String),
}

/// Shared between the page's commands and the writing thread.
#[derive(Default)]
struct Shared {
    frames: AtomicU64,
    paused: Arc<AtomicBool>,
    stop: AtomicBool,
    /// Samples a source gave while its ring was full.
    dropped: AtomicU64,
    /// What is lit now, and whether that has changed since the thread last looked.
    lit: Mutex<Vec<Source>>,
    changed: AtomicBool,
}

pub struct Recording {
    pub path: PathBuf,
    pub rate: u32,
    pub meta: Meta,
    shared: Arc<Shared>,
    thread: Option<JoinHandle<Result<(), String>>>,
}

/// One WAV being written: its header is behind until `keep`.
struct Out {
    file: BufWriter<File>,
    rate: u32,
    channels: u16,
    bytes: u64,
}

impl Out {
    fn new(path: &Path, rate: u32, channels: u16) -> io::Result<Out> {
        let mut how = OpenOptions::new();
        how.write(true).create_new(true);
        // only this program writes the take while it records; others may read it (on the Mac every file is open to others
        // that way, there is no sharing to set)
        #[cfg(windows)]
        std::os::windows::fs::OpenOptionsExt::share_mode(&mut how, 1 /* FILE_SHARE_READ */);
        let mut file = BufWriter::with_capacity(1 << 16, how.open(path)?);
        file.write_all(&wav::header(rate, channels, 0))?;
        file.flush()?;
        Ok(Out { file, rate, channels, bytes: 0 })
    }

    /// Straight to the system: if the program stops short now, what was heard is already in the file.
    fn put(&mut self, bytes: &[u8]) -> io::Result<()> {
        self.file.write_all(bytes)?;
        self.file.flush()?;
        self.bytes += bytes.len() as u64;
        Ok(())
    }

    /// All the way to the disk, with the header saying how long it is so far.
    fn keep(&mut self) -> io::Result<()> {
        self.file.flush()?;
        let f = self.file.get_mut();
        f.seek(SeekFrom::Start(0))?;
        f.write_all(&wav::header(self.rate, self.channels, self.bytes))?;
        f.seek(SeekFrom::End(0))?;
        f.sync_data()
    }
}

fn sample(v: f32) -> [u8; 2] {
    ((v.clamp(-1.0, 1.0) * 32768.0).round().clamp(-32768.0, 32767.0) as i16).to_le_bytes()
}

/// Starts writing a new take at `path`, with what is lit. The file and its JSON exist before the first sample does.
pub fn start(
    path: PathBuf,
    name: String,
    lit: Vec<Source>,
    mic: Option<String>,
    tell: Tell,
) -> Result<Recording, Failed> {
    let rate = if crate::tones() { 48000 } else { system::rate(mic.as_deref()) };
    let shared = Arc::new(Shared { lit: Mutex::new(lit.clone()), ..Default::default() });
    // the sources first, so that a missing one leaves nothing behind
    let mut sources = Sources::new(rate, mic, shared.paused.clone());
    sources.want(&lit, true);
    if !sources.opened(&lit)? {
        return Err(Failed::NoSource);
    }
    let sources = sources.apart();
    let meta = Meta { name, created: takes::now_ms(), recording: true, sources: lit, ..Default::default() };
    takes::write_meta(&path, &meta).map_err(Failed::Disk)?;
    let undo = |e: String| {
        let _ = std::fs::remove_file(&path);
        let _ = std::fs::remove_file(takes::meta_path(&path));
        takes::drop_tracks(&path);
        Failed::Disk(e)
    };
    let out = Out::new(&path, rate, 2).map_err(|e| undo(e.to_string()))?;
    let parts = |t: Track, channels| {
        let p = takes::track_path(&path, t);
        std::fs::create_dir_all(p.parent().unwrap_or(&p)).and_then(|_| Out::new(&p, rate, channels))
    };
    // a take without its parts is still a take: only its sound has to be writable
    let parts = parts(Track::Computer, 2).and_then(|c| Ok((c, parts(Track::Mic, 1)?))).ok();
    let (thread_shared, thread_path, thread_meta) = (shared.clone(), path.clone(), meta.clone());
    let thread = std::thread::Builder::new()
        .name("recorder".into())
        .spawn(move || run(sources, out, parts, thread_shared, tell, thread_path, thread_meta))
        .map_err(|e| undo(e.to_string()))?;
    Ok(Recording { path, rate, meta, shared, thread: Some(thread) })
}

struct Line {
    key: u64,
    id: String,
    want: Want,
    stream: Stream,
}

/// The streams of what is lit. A program can have several first processes, and can be closed and opened again: they are
/// looked for once a second.
struct Sources {
    rate: u32,
    mic: Option<String>,
    paused: Arc<AtomicBool>,
    lines: Vec<Line>,
    voices: Vec<(u64, Voice)>,
    next: u64,
    looked: Instant,
    from: Instant,
    /// How long the recording has stood still, all pauses together.
    still: Duration,
    since: Option<Instant>,
    lost: bool,
}

/// What crosses to the recording thread.
type Apart = Sources;

impl Sources {
    fn new(rate: u32, mic: Option<String>, paused: Arc<AtomicBool>) -> Sources {
        let now = Instant::now();
        let (lines, voices) = (Vec::new(), Vec::new());
        let still = Duration::ZERO;
        Sources { rate, mic, paused, lines, voices, next: 1, looked: now, from: now, still, since: None, lost: false }
    }

    fn apart(self) -> Apart {
        self
    }

    fn now(&self) -> Duration {
        let at = self.since.unwrap_or_else(Instant::now);
        at.duration_since(self.from).saturating_sub(self.still)
    }

    /// What each lit source comes down to: a microphone, the computer, or the processes a program has now.
    fn wants(lit: &[Source], mic: &Option<String>) -> Vec<(String, Want)> {
        let mut out = Vec::new();
        #[cfg_attr(not(windows), allow(unused_mut))]
        let mut roots: Vec<(String, u32)> = Vec::new();
        for s in lit {
            match s.id.as_str() {
                MIC => out.push((s.id.clone(), Want::Mic(mic.clone()))),
                COMPUTER => out.push((s.id.clone(), Want::Computer)),
                id if crate::tones() => out.push((id.to_string(), Want::Program(1))),
                #[cfg(windows)]
                id => roots.extend(system::roots(Path::new(id)).into_iter().map(|p| (id.to_string(), p))),
                #[cfg(not(windows))]
                _ => {}
            }
        }
        // a program started by another lit one is already in that one's sound
        #[cfg(windows)]
        {
            let all: Vec<u32> = roots.iter().map(|r| r.1).collect();
            roots.retain(|(_, p)| !all.iter().any(|q| q != p && system::under(*p, *q)));
        }
        out.extend(roots.into_iter().map(|(id, p)| (id, Want::Program(p))));
        out
    }

    /// Opens what is missing and puts out what is no longer lit. From the start everything is there at once; later it
    /// swells.
    fn want(&mut self, lit: &[Source], start: bool) {
        self.looked = Instant::now();
        let wants = Self::wants(lit, &self.mic);
        for l in &self.lines {
            let on = wants.iter().any(|w| w.0 == l.id && w.1 == l.want);
            if let Some((_, v)) = self.voices.iter_mut().find(|(k, _)| *k == l.key) {
                v.light(on);
            }
        }
        for (id, want) in wants {
            // one that couldn't be opened, or went, is tried again; a microphone that went stays away until lit anew
            self.lines.retain(|l| !(l.id == id && l.want == want && l.stream.dead() && id != MIC));
            if self.lines.iter().any(|l| l.id == id && l.want == want) {
                continue;
            }
            let (key, now) = (self.next, self.now());
            self.next += 1;
            let stream = Stream::open(want.clone(), self.rate, self.paused.clone());
            self.voices.push((key, Voice::new(id == MIC, if start { 1.0 } else { 0.0 }, now)));
            self.lines.push(Line { key, id, want, stream });
        }
        self.tidy();
    }

    /// Whether anything can be recorded; the microphone, when it is wanted, must be.
    fn opened(&mut self, lit: &[Source]) -> Result<bool, Failed> {
        let ok: Vec<bool> = self.lines.iter().map(|l| l.stream.wait()).collect();
        if lit.iter().any(|s| s.id == MIC) && self.lines.iter().zip(&ok).any(|(l, ok)| l.id == MIC && !ok) {
            return Err(Failed::NoMic);
        }
        Ok(ok.contains(&true))
    }

    fn tidy(&mut self) {
        let voices = &mut self.voices;
        self.lines.retain(|l| {
            let over = voices.iter().any(|(k, v)| *k == l.key && v.over());
            !over
        });
        let lines = &self.lines;
        voices.retain(|(k, _)| lines.iter().any(|l| l.key == *k));
    }

    /// Moves what has arrived to the voices, and says which got something. A microphone that has gone is let go of.
    fn gather(&mut self, dropped: &AtomicU64) -> Vec<u64> {
        let mut came = Vec::new();
        for l in &mut self.lines {
            let Some((_, v)) = self.voices.iter_mut().find(|(k, _)| *k == l.key) else { continue };
            let n = l.stream.rx.slots();
            for _ in 0..n {
                if let Ok(f) = l.stream.rx.pop() {
                    v.give(f);
                }
            }
            if n > 0 {
                came.push(l.key);
            }
            dropped.fetch_add(l.stream.state.dropped.swap(0, Ordering::AcqRel), Ordering::AcqRel);
            if l.id == MIC && l.stream.dead() {
                self.lost = true;
            }
        }
        if self.lost {
            self.lines.retain(|l| l.id != MIC);
            self.tidy();
        }
        came
    }
}

#[allow(clippy::too_many_arguments)]
fn run(
    mut sources: Apart,
    mut out: Out,
    mut parts: Option<(Out, Out)>,
    shared: Arc<Shared>,
    mut tell: Tell,
    path: PathBuf,
    mut meta: Meta,
) -> Result<(), String> {
    let rate = sources.rate;
    let mut mixer = Mixer::new(rate);
    let mut line = wav::Line::<3>::new(rate);
    let (mut bars, mut mic) = (Vec::new(), Vec::new());
    let (mut peak, mut in_hop) = (0f32, 0u64);
    let mut moments: Vec<Moment> = Vec::new();
    let mut bytes: [Vec<u8>; 3] = Default::default();
    let (mut last_send, mut last_sync) = (Instant::now(), Instant::now());
    let mut result = Ok(());
    // tests: a disk that stalls once (the rings fill) or stops taking writes, at a known moment
    let test_ms = |name: &str| std::env::var(name).ok().and_then(|v| v.parse::<u64>().ok()).map(Duration::from_millis);
    let (mut stall, fail_after) =
        (test_ms("DOTANY_RECORDER_TEST_STALL_MS"), test_ms("DOTANY_RECORDER_TEST_FAIL_AFTER_MS"));
    let began = Instant::now();
    let mut first = true;
    loop {
        let stopping = shared.stop.load(Ordering::Acquire);
        let paused = shared.paused.load(Ordering::Acquire);
        match (paused, sources.since) {
            (true, None) => sources.since = Some(Instant::now()),
            (false, Some(at)) => {
                sources.still += at.elapsed();
                sources.since = None;
            }
            _ => {}
        }
        let changed = shared.changed.swap(false, Ordering::AcqRel);
        if changed || sources.looked.elapsed() >= Duration::from_secs(1) {
            let lit = shared.lit.lock().unwrap().clone();
            if changed {
                sources.lost = false;
                // what was ever lit is what the take holds
                let known = meta.sources.len();
                for s in &lit {
                    if !meta.sources.iter().any(|x| x.id == s.id) {
                        meta.sources.push(s.clone());
                    }
                }
                if meta.sources.len() > known {
                    // marks made meanwhile are in the file, not here
                    let mut now = takes::read_meta(&path).unwrap_or_else(|| meta.clone());
                    now.sources = meta.sources.clone();
                    let _ = takes::write_meta(&path, &now);
                }
            }
            if !sources.lost {
                sources.want(&lit, false);
            } else {
                sources.want(&lit.into_iter().filter(|s| s.id != MIC).collect::<Vec<_>>(), false);
            }
        }
        let was_lost = sources.lost;
        let came = sources.gather(&shared.dropped);
        let lost = sources.lost && !was_lost;
        let now = sources.now();
        if std::mem::take(&mut first) {
            mixer.align(&mut sources.voices);
        }
        moments.clear();
        if paused && came.is_empty() {
            mixer.still(&mut sources.voices, now);
        } else {
            mixer.mix(&mut sources.voices, &came, now, &mut moments);
            sources.tidy();
        }
        bytes.iter_mut().for_each(Vec::clear);
        for m in &moments {
            m.all.iter().for_each(|v| bytes[0].extend(sample(*v)));
            m.computer.iter().for_each(|v| bytes[1].extend(sample(*v)));
            bytes[2].extend(sample(m.mic));
            line.push([m.computer[0], m.computer[1], m.mic], &mut bars);
            peak = peak.max(m.mic.abs());
            in_hop += 1;
            if in_hop * wav::HOPS >= rate as u64 {
                mic.push(peak.min(1.0));
                (peak, in_hop) = (0.0, 0);
            }
        }
        let mut failed = false;
        if !moments.is_empty() {
            let wrote = if fail_after.is_some_and(|d| began.elapsed() >= d) {
                Err(io::Error::other("test: the disk stopped taking writes"))
            } else {
                out.put(&bytes[0])
            };
            match wrote {
                Ok(()) => {
                    shared.frames.store(out.bytes / 4, Ordering::Release);
                    let part = parts.as_mut().map(|(c, m)| c.put(&bytes[1]).and_then(|_| m.put(&bytes[2])));
                    if part.is_some_and(|p| p.is_err()) {
                        parts = None;
                    }
                }
                // what couldn't be written isn't counted as written, and the take ends: never shown as whole
                Err(e) => {
                    result = Err(e.to_string());
                    failed = true;
                }
            }
        }
        if last_sync.elapsed() >= Duration::from_secs(1) {
            let _ = out.keep();
            if let Some((c, m)) = &mut parts {
                let _ = c.keep().and_then(|_| m.keep());
            }
            last_sync = Instant::now();
        }
        // with the microphone gone and nothing else lit there is nothing more to record
        let over = failed || (sources.lost && sources.lines.is_empty());
        if last_send.elapsed() >= Duration::from_millis(30) || stopping || lost || over {
            if stopping || over {
                line.end(&mut bars);
            }
            let (bars, mic) = (std::mem::take(&mut bars), std::mem::take(&mut mic));
            tell(Live { frames: out.bytes / 4, bars, mic, lost, failed, over });
            last_send = Instant::now();
        }
        if stopping || over {
            break;
        }
        if stall.is_some_and(|_| began.elapsed() >= Duration::from_millis(600)) {
            std::thread::sleep(stall.take().unwrap());
        }
        std::thread::sleep(Duration::from_millis(10));
    }
    drop(sources);
    let kept = parts.is_some_and(|(mut c, mut m)| c.keep().and_then(|_| m.keep()).is_ok());
    if !kept || !meta.two() {
        takes::drop_tracks(&path);
    }
    out.keep().map_err(|e| e.to_string())?;
    result
}

impl Recording {
    pub fn seconds(&self) -> f64 {
        self.frames() as f64 / self.rate as f64
    }

    pub fn frames(&self) -> u64 {
        self.shared.frames.load(Ordering::Acquire)
    }

    pub fn pause(&self, paused: bool) {
        self.shared.paused.store(paused, Ordering::Release);
    }

    /// What is recorded from now on.
    pub fn light(&self, lit: Vec<Source>) {
        *self.shared.lit.lock().unwrap() = lit;
        self.shared.changed.store(true, Ordering::Release);
    }

    /// The marks as they now are. The JSON beside the take keeps them at once.
    pub fn set_marks(&mut self, marks: Vec<takes::Mark>) {
        self.meta.set_marks(marks);
        self.save(|_| {});
    }

    /// Writes what this end knows into the JSON; which sources there were is the thread's to say.
    fn save(&mut self, change: impl FnOnce(&mut Meta)) {
        if let Some(there) = takes::read_meta(&self.path) {
            self.meta.sources = there.sources;
        }
        change(&mut self.meta);
        let _ = takes::write_meta(&self.path, &self.meta);
    }

    /// Stops and closes the file with its final header. The take is said to be whole only when it is: a write that
    /// failed, or sound a ring had to drop, leaves it marked incomplete, with the count.
    pub fn finish(mut self) -> Result<Meta, String> {
        self.shared.stop.store(true, Ordering::Release);
        let done =
            self.thread.take().map(|t| t.join().unwrap_or_else(|_| Err("recording thread".into()))).unwrap_or(Ok(()));
        let dropped = self.shared.dropped.load(Ordering::Acquire);
        self.save(|m| {
            m.recording = false;
            m.dropped = dropped;
            m.incomplete = done.is_err() || dropped > 0;
        });
        done.map(|_| self.meta.clone())
    }
}

/// Tells the test when the recording says something.
#[doc(hidden)]
pub fn told() -> (Tell, std::sync::mpsc::Receiver<Live>) {
    let (tx, rx): (Sender<Live>, _) = channel();
    (Box::new(move |l| drop(tx.send(l))), rx)
}
