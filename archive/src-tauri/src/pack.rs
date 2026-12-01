//! Writing a new archive from the page's list: entries still in the open archive are streamed out of it, files added
//! from disk are read from disk. ZIP (AES-256 when there's a password), 7z (AES-256), TAR and TAR.GZ. Never RAR.

use crate::source::{EntryError, Source};
use serde::Deserialize;
use std::collections::HashMap;
use std::fs::File;
use std::io::{self, BufWriter, Read, Write};
use std::path::Path;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};

/// One row of what the archive should hold, as the page has it now.
#[derive(Deserialize, Clone, Debug)]
pub struct Node {
    pub path: String,
    #[serde(default)]
    pub dir: bool,
    /// the entry in the open archive it comes from
    pub i: Option<usize>,
    /// or the file on disk it comes from
    pub add: Option<String>,
    /// seconds since 1970
    pub u: Option<i64>,
    /// the same moment in local time, "YYYY-MM-DD HH:MM", for ZIP's DOS time
    pub t: Option<String>,
}

#[derive(Clone, Copy, PartialEq, Eq, Deserialize, Debug)]
pub enum Format {
    #[serde(rename = "zip")]
    Zip,
    #[serde(rename = "7z")]
    SevenZ,
    #[serde(rename = "tar")]
    Tar,
    #[serde(rename = "tgz")]
    TarGz,
}

#[derive(Clone, Copy, PartialEq, Eq, Deserialize, Debug)]
#[serde(rename_all = "lowercase")]
pub enum Level {
    Fast,
    Std,
    Tight,
}

#[derive(Debug)]
pub enum PackError {
    /// an encrypted entry with no password, or the wrong one
    Password,
    /// an entry in the open archive couldn't be read
    Damaged(String),
    Io(io::Error),
    Cancelled,
}

impl From<io::Error> for PackError {
    fn from(e: io::Error) -> Self {
        if e.kind() == io::ErrorKind::Interrupted {
            return PackError::Cancelled;
        }
        PackError::Io(e)
    }
}

/// A clean path inside an archive: forward slashes, no leading slash, no empty or `.` parts. `..` is refused.
pub fn clean(path: &str) -> Option<String> {
    let mut parts = Vec::new();
    for p in path.split(['/', '\\']) {
        match p {
            "" | "." => {}
            ".." => return None,
            p => parts.push(p),
        }
    }
    (!parts.is_empty()).then(|| parts.join("/"))
}

/// The name an entry is written under: `clean`, and on the Mac composed (NFC), the form Windows and every other system
/// read as the name typed (the Mac's disks give names decomposed).
fn written_name(path: &str) -> Option<String> {
    let name = clean(path)?;
    #[cfg(target_os = "macos")]
    let name = crate::platform::nfc(&name);
    Some(name)
}

fn zip_date(node: &Node) -> Option<zip::DateTime> {
    let t = node.t.as_deref()?;
    let num = |a: usize, b: usize| t.get(a..b).and_then(|s| s.parse::<u16>().ok());
    zip::DateTime::from_date_and_time(
        num(0, 4)?,
        num(5, 7)? as u8,
        num(8, 10)? as u8,
        num(11, 13)? as u8,
        num(14, 16)? as u8,
        num(17, 19).unwrap_or(0) as u8,
    )
    .ok()
}

/// Reads through `inner` while counting bytes for the progress line, and stops when cancelled.
pub struct Counted<'a, R: Read + ?Sized> {
    pub inner: &'a mut R,
    pub done: &'a AtomicU64,
    pub stop: &'a AtomicBool,
}

impl<R: Read + ?Sized> Read for Counted<'_, R> {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        if self.stop.load(Ordering::Relaxed) {
            return Err(io::Error::new(io::ErrorKind::Interrupted, "cancelled"));
        }
        let n = self.inner.read(buf)?;
        self.done.fetch_add(n as u64, Ordering::Relaxed);
        Ok(n)
    }
}

/// Where each kind of writer puts one entry.
trait Sink {
    fn dir(&mut self, path: &str, node: &Node) -> io::Result<()>;
    fn file(&mut self, path: &str, node: &Node, size: u64, data: &mut dyn Read) -> io::Result<()>;
    fn finish(self: Box<Self>) -> io::Result<()>;
}

struct ZipSink<'p> {
    w: zip::ZipWriter<BufWriter<File>>,
    level: i64,
    password: Option<&'p str>,
}

fn zip_options<'p>(
    level: i64,
    password: Option<&'p str>,
    node: &Node,
    size: u64,
) -> zip::write::FileOptions<'p, 'static, ()> {
    let mut o = zip::write::FileOptions::<'p, 'static, ()>::default()
        .compression_method(zip::CompressionMethod::Deflated)
        .compression_level(Some(level))
        .large_file(size >= 0xFFFF_FFFF);
    if let Some(t) = zip_date(node) {
        o = o.last_modified_time(t);
    }
    if let Some(pw) = password {
        o = o.with_aes_encryption(zip::AesMode::Aes256, pw);
    }
    o
}

impl Sink for ZipSink<'_> {
    fn dir(&mut self, path: &str, node: &Node) -> io::Result<()> {
        let mut o = zip::write::SimpleFileOptions::default();
        if let Some(t) = zip_date(node) {
            o = o.last_modified_time(t);
        }
        self.w.add_directory(format!("{path}/"), o).map_err(io::Error::other)
    }
    fn file(&mut self, path: &str, node: &Node, size: u64, data: &mut dyn Read) -> io::Result<()> {
        let o = zip_options(self.level, self.password, node, size);
        self.w.start_file(path, o).map_err(io::Error::other)?;
        io::copy(data, &mut self.w)?;
        Ok(())
    }
    fn finish(self: Box<Self>) -> io::Result<()> {
        let mut out = self.w.finish().map_err(io::Error::other)?;
        out.flush()
    }
}

struct TarSink<W: Write> {
    b: tar::Builder<W>,
    pax: usize,
    finish_inner: fn(W) -> io::Result<()>,
}

fn tar_header(node: &Node, size: u64, dir: bool) -> tar::Header {
    let mut h = tar::Header::new_gnu();
    h.set_size(size);
    h.set_mode(if dir { 0o755 } else { 0o644 });
    h.set_mtime(node.u.unwrap_or(0).max(0) as u64);
    h.set_entry_type(if dir { tar::EntryType::Directory } else { tar::EntryType::Regular });
    h
}

impl<W: Write> TarSink<W> {
    /// A name that isn't plain ASCII, or is too long for the old header, goes in a PAX record first: PAX names are
    /// UTF-8 by definition, so every reader (Windows' own tar among them) reads them the same. The header itself then
    /// carries a short ASCII stand-in, for readers that know no PAX.
    fn name(&mut self, path: &str) -> io::Result<String> {
        if path.is_ascii() && path.len() < 100 {
            return Ok(path.to_string());
        }
        let record = |k: &str, v: &str| {
            let body = format!(" {k}={v}\n");
            let mut n = body.len() + 1;
            while format!("{n}{body}").len() != n {
                n += 1;
            }
            format!("{n}{body}")
        };
        let pax = record("path", path);
        let mut h = tar::Header::new_ustar();
        h.set_entry_type(tar::EntryType::XHeader);
        h.set_size(pax.len() as u64);
        h.set_mode(0o644);
        self.pax += 1;
        h.set_path(format!("PaxHeader/{}", self.pax))?;
        h.set_cksum();
        self.b.append(&h, pax.as_bytes())?;
        let dir = path.ends_with('/');
        let ext = Path::new(path.trim_end_matches('/'))
            .extension()
            .and_then(|e| e.to_str())
            .filter(|e| e.is_ascii() && e.len() < 12)
            .map(|e| format!(".{e}"))
            .unwrap_or_default();
        Ok(format!("dotany-{}{ext}{}", self.pax, if dir { "/" } else { "" }))
    }
}

impl<W: Write> Sink for TarSink<W> {
    fn dir(&mut self, path: &str, node: &Node) -> io::Result<()> {
        let name = self.name(&format!("{path}/"))?;
        let mut h = tar_header(node, 0, true);
        h.set_path(&name)?;
        h.set_cksum();
        self.b.append(&h, io::empty())
    }
    fn file(&mut self, path: &str, node: &Node, size: u64, data: &mut dyn Read) -> io::Result<()> {
        let name = self.name(path)?;
        let mut h = tar_header(node, size, false);
        h.set_path(&name)?;
        h.set_cksum();
        // a tar header states the size first; a source that turns out shorter is padded, longer is cut, and the
        // entry's CRC check upstream reports it as damaged
        let mut exact = data.take(size).chain(io::repeat(0).take(size));
        let exact = (&mut exact).take(size);
        self.b.append(&h, exact)
    }
    fn finish(self: Box<Self>) -> io::Result<()> {
        let inner = self.b.into_inner()?;
        (self.finish_inner)(inner)
    }
}

struct SevenZSink {
    w: sevenz_rust2::ArchiveWriter<BufWriter<File>>,
}

fn nt_time(node: &Node) -> Option<sevenz_rust2::NtTime> {
    let u = node.u?;
    let t = std::time::UNIX_EPOCH.checked_add(std::time::Duration::from_secs(u.max(0) as u64))?;
    sevenz_rust2::NtTime::try_from(t).ok()
}

/// The attributes 7-Zip itself gives every entry. Without any, a reader has to guess: libarchive (the Mac's tar,
/// Windows' tar.exe) then makes a folder `0644`, which nobody can enter. With these it makes folders `0755` and files
/// `0644`, the modes this program's TAR has too. No Unix modes beside them: the program carries none.
const ATTR_DIRECTORY: u32 = 0x10;
const ATTR_ARCHIVE: u32 = 0x20;

impl Sink for SevenZSink {
    fn dir(&mut self, path: &str, node: &Node) -> io::Result<()> {
        let mut e = sevenz_rust2::ArchiveEntry::new_directory(path);
        e.has_windows_attributes = true;
        e.windows_attributes = ATTR_DIRECTORY;
        if let Some(t) = nt_time(node) {
            e.last_modified_date = t;
            e.has_last_modified_date = true;
        }
        self.w.push_archive_entry::<&[u8]>(e, None).map_err(|e| io::Error::other(e.to_string()))?;
        Ok(())
    }
    fn file(&mut self, path: &str, node: &Node, size: u64, data: &mut dyn Read) -> io::Result<()> {
        let mut e = sevenz_rust2::ArchiveEntry::new_file(path);
        e.has_windows_attributes = true;
        e.windows_attributes = ATTR_ARCHIVE;
        if let Some(t) = nt_time(node) {
            e.last_modified_date = t;
            e.has_last_modified_date = true;
        }
        // an empty file has no data at all, as 7-Zip writes it: nothing to compress or lock
        if size == 0 {
            io::copy(data, &mut io::sink())?;
            self.w.push_archive_entry::<&[u8]>(e, None).map_err(|e| io::Error::other(e.to_string()))?;
            return Ok(());
        }
        // a cancelled or failed read surfaces through the writer as its own error; keep the real one
        let mut failure: Option<io::Error> = None;
        let mut guard = Guarded { inner: data, failure: &mut failure };
        let r = self.w.push_archive_entry(e, Some(&mut guard));
        if let Some(f) = failure {
            return Err(f);
        }
        r.map_err(|e| io::Error::other(e.to_string()))?;
        Ok(())
    }
    fn finish(self: Box<Self>) -> io::Result<()> {
        let mut out = self.w.finish()?;
        out.flush()
    }
}

struct Guarded<'a, 'b> {
    inner: &'a mut dyn Read,
    failure: &'b mut Option<io::Error>,
}

impl Read for Guarded<'_, '_> {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        match self.inner.read(buf) {
            Ok(n) => Ok(n),
            Err(e) => {
                let copy = io::Error::new(e.kind(), e.to_string());
                *self.failure = Some(e);
                Err(copy)
            }
        }
    }
}

fn sink<'p>(format: Format, level: Level, password: Option<&'p str>, file: File) -> io::Result<Box<dyn Sink + 'p>> {
    let out = BufWriter::with_capacity(1 << 20, file);
    Ok(match format {
        Format::Zip => Box::new(ZipSink {
            w: zip::ZipWriter::new(out),
            level: match level {
                Level::Fast => 1,
                Level::Std => 6,
                Level::Tight => 9,
            },
            password,
        }),
        Format::Tar => Box::new(TarSink { b: tar::Builder::new(out), pax: 0, finish_inner: |mut w| w.flush() }),
        Format::TarGz => {
            let gz = flate2::write::GzEncoder::new(
                out,
                flate2::Compression::new(match level {
                    Level::Fast => 1,
                    Level::Std => 6,
                    Level::Tight => 9,
                }),
            );
            Box::new(TarSink { b: tar::Builder::new(gz), pax: 0, finish_inner: |w| w.finish()?.flush() })
        }
        Format::SevenZ => {
            let mut w = sevenz_rust2::ArchiveWriter::new(out).map_err(|e| io::Error::other(e.to_string()))?;
            let lzma = sevenz_rust2::encoder_options::Lzma2Options::from_level(match level {
                Level::Fast => 1,
                Level::Std => 5,
                Level::Tight => 9,
            });
            let mut methods: Vec<sevenz_rust2::EncoderConfiguration> = Vec::new();
            if let Some(pw) = password {
                methods.push(
                    sevenz_rust2::encoder_options::AesEncoderOptions::new(sevenz_rust2::Password::from(pw)).into(),
                );
            }
            methods.push(lzma.into());
            w.set_content_methods(methods);
            // names stay readable without the password, as 7-Zip does by default; the contents are what it locks
            w.set_encrypt_header(false);
            Box::new(SevenZSink { w })
        }
    })
}

/// Why reading one entry out of the open archive failed, from the error its reader gave.
fn read_failure(e: io::Error, name: &str, read_password: Option<&str>) -> PackError {
    let text = e.to_string().to_lowercase();
    if e.kind() == io::ErrorKind::Interrupted {
        PackError::Cancelled
    } else if e.kind() == io::ErrorKind::InvalidData || text.contains("checksum") || text.contains("password") {
        if read_password.is_some() && text.contains("password") {
            PackError::Password
        } else {
            PackError::Damaged(name.to_string())
        }
    } else {
        PackError::Io(e)
    }
}

/// One step of writing, in the order the new archive holds its entries.
enum Step<'a> {
    Dir(String, &'a Node),
    /// a file streamed straight out of the open archive, by its index there
    Stream(String, &'a Node, usize),
    /// a file read out of the open archive before the rest (`set_aside`), written from where it was put
    AsideFile(String, &'a Node, usize),
    /// a file added from disk
    Disk(String, &'a Node, &'a str),
}

/// The steps for `nodes`, in their order: a folder that holds an entry is always written before it, so every reader
/// meets a folder before what's in it. Of the files that come out of the open archive, the longest run that already
/// stands in the archive's own order is streamed in one pass; the rest (the ones that were moved) are read out first.
fn steps<'a>(nodes: &'a [Node], order: &HashMap<usize, usize>) -> Vec<Step<'a>> {
    let dirs: HashMap<String, &Node> =
        nodes.iter().filter(|n| n.dir).filter_map(|n| written_name(&n.path).map(|p| (p, n))).collect();
    let mut written: std::collections::HashSet<String> = std::collections::HashSet::new();
    let mut out: Vec<Step> = Vec::new();
    let folders_of = |p: &str, out: &mut Vec<Step<'a>>, written: &mut std::collections::HashSet<String>| {
        let mut at = 0;
        while let Some(k) = p[at..].find('/') {
            let up = &p[..at + k];
            if let Some(n) = dirs.get(up) {
                if written.insert(up.to_string()) {
                    out.push(Step::Dir(up.to_string(), n));
                }
            }
            at += k + 1;
        }
    };
    for n in nodes {
        let Some(p) = written_name(&n.path) else { continue };
        folders_of(&p, &mut out, &mut written);
        if n.dir {
            if written.insert(p.clone()) {
                out.push(Step::Dir(p, n));
            }
        } else if let Some(i) = n.i.filter(|i| order.contains_key(i)) {
            out.push(Step::Stream(p, n, i));
        } else if let Some(from) = n.add.as_deref() {
            out.push(Step::Disk(p, n, from));
        }
    }
    let ranks: Vec<usize> =
        out.iter().filter_map(|s| if let Step::Stream(_, _, i) = s { Some(order[i]) } else { None }).collect();
    let mut aside = set_aside(&ranks).into_iter();
    for s in out.iter_mut() {
        if let Step::Stream(p, n, i) = s {
            if aside.next() == Some(true) {
                let (p, n, i) = (std::mem::take(p), *n, *i);
                *s = Step::AsideFile(p, n, i);
            }
        }
    }
    out
}

/// Which of these positions (each entry's place in the archive's own order, in the order they are to be written) are
/// read out ahead of the one pass: all but one longest increasing run, so as few as can be.
fn set_aside(ranks: &[usize]) -> Vec<bool> {
    // patience sorting: `tails[k]` is the index of the smallest last rank of a run k + 1 long
    let mut tails: Vec<usize> = Vec::new();
    let mut back: Vec<Option<usize>> = vec![None; ranks.len()];
    for (j, &r) in ranks.iter().enumerate() {
        let k = tails.partition_point(|&t| ranks[t] < r);
        back[j] = k.checked_sub(1).map(|k| tails[k]);
        if k == tails.len() {
            tails.push(j);
        } else {
            tails[k] = j;
        }
    }
    let mut aside = vec![true; ranks.len()];
    let mut at = tails.last().copied();
    while let Some(j) = at {
        aside[j] = false;
        at = back[j];
    }
    aside
}

/// The files read out ahead of the one pass, each in a file of its own, in a folder that goes when this does.
struct Aside {
    dir: std::path::PathBuf,
}

impl Aside {
    fn new() -> io::Result<Aside> {
        let n = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map(|d| d.as_nanos()).unwrap_or(0);
        let dir = std::env::temp_dir().join("DotAny Archive").join(format!("order-{}-{n}", std::process::id()));
        std::fs::create_dir_all(&dir)?;
        Ok(Aside { dir })
    }
    fn file(&self, i: usize) -> std::path::PathBuf {
        self.dir.join(i.to_string())
    }
}

impl Drop for Aside {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.dir);
    }
}

/// One step that isn't streamed out of the open archive. What was read out ahead was counted for the progress line when
/// it was read, so it isn't counted again here.
fn put_step(
    s: &Step,
    w: &mut dyn Sink,
    aside: Option<&Aside>,
    sizes: &HashMap<usize, u64>,
    done: &AtomicU64,
    now: &dyn Fn(&str),
    stop: &AtomicBool,
) -> Result<(), PackError> {
    match s {
        Step::Dir(p, n) => w.dir(p, n)?,
        Step::AsideFile(p, n, i) => {
            let mut f = aside.and_then(|a| File::open(a.file(*i)).ok()).ok_or_else(|| PackError::Damaged(p.clone()))?;
            let uncounted = AtomicU64::new(0);
            let mut counted = Counted { inner: &mut f, done: &uncounted, stop };
            now(p);
            w.file(p, n, sizes.get(i).copied().unwrap_or(0), &mut counted)?;
        }
        Step::Disk(p, n, from) => {
            let mut f = File::open(from)?;
            let size = f.metadata()?.len();
            let mut counted = Counted { inner: &mut f, done, stop };
            now(p);
            w.file(p, n, size, &mut counted)?;
        }
        Step::Stream(..) => {}
    }
    Ok(())
}

/// Writes `nodes` as a new archive into `out`, in their order. `done` counts bytes read for the progress line.
pub fn write_archive(
    out: &Path,
    format: Format,
    level: Level,
    password: Option<&str>,
    read_password: Option<&str>,
    mut source: Option<&mut Source>,
    nodes: &[Node],
    done: &AtomicU64,
    now: &dyn Fn(&str),
    stop: &AtomicBool,
) -> Result<(), PackError> {
    let pass = if format == Format::Tar || format == Format::TarGz { None } else { password.filter(|p| !p.is_empty()) };
    // each entry's place in the open archive's own order, the order a walk meets them in
    let order: HashMap<usize, usize> =
        source.as_ref().map(|s| s.entries.iter().enumerate().map(|(k, e)| (e.i, k)).collect()).unwrap_or_default();
    let sizes: HashMap<usize, u64> =
        source.as_ref().map(|s| s.entries.iter().map(|e| (e.i, e.s)).collect()).unwrap_or_default();
    let plan = steps(nodes, &order);
    let mut w = sink(format, level, pass, File::create(out)?)?;

    // the files that were moved out of the archive's own order: read out first, in a walk of their own
    let ahead: HashMap<usize, &str> = plan
        .iter()
        .filter_map(|s| if let Step::AsideFile(p, _, i) = s { Some((*i, p.as_str())) } else { None })
        .collect();
    let aside = if ahead.is_empty() { None } else { Some(Aside::new()?) };
    if let (Some(aside), Some(src)) = (&aside, source.as_deref_mut()) {
        let mut failure: Option<PackError> = None;
        let mut left = ahead.len();
        src.walk(read_password, &|i| ahead.contains_key(&i), &mut |i, data| {
            let name = ahead[&i];
            match data {
                Ok(r) => {
                    now(name);
                    let mut counted = Counted { inner: r, done, stop };
                    let copied = File::create(aside.file(i)).and_then(|f| {
                        let mut f = BufWriter::with_capacity(1 << 20, f);
                        io::copy(&mut counted, &mut f)?;
                        f.flush()
                    });
                    if let Err(e) = copied {
                        failure = Some(read_failure(e, name, read_password));
                        return Ok(false);
                    }
                    left -= 1;
                    Ok(left > 0)
                }
                Err(EntryError::Password) => {
                    failure = Some(PackError::Password);
                    Ok(false)
                }
                Err(_) => {
                    failure = Some(PackError::Damaged(name.to_string()));
                    Ok(false)
                }
            }
        })?;
        if let Some(f) = failure {
            return Err(f);
        }
    }

    // everything but the streamed files is written as its turn comes
    let put = |s: &Step, w: &mut dyn Sink| put_step(s, w, aside.as_ref(), &sizes, done, now, stop);

    // the rest of the archive's files in one pass, in its own order, even through a solid 7z or a TAR.GZ; whatever
    // comes before each of them goes in first
    let streamed: HashMap<usize, usize> = plan
        .iter()
        .enumerate()
        .filter_map(|(k, s)| if let Step::Stream(_, _, i) = s { Some((*i, k)) } else { None })
        .collect();
    let mut next = 0;
    if let (false, Some(src)) = (streamed.is_empty(), source) {
        let mut failure: Option<PackError> = None;
        src.walk(read_password, &|i| streamed.contains_key(&i), &mut |i, data| {
            let at = streamed[&i];
            let Step::Stream(p, node, _) = &plan[at] else { return Ok(false) };
            while next < at {
                if let Err(e) = put(&plan[next], w.as_mut()) {
                    failure = Some(e);
                    return Ok(false);
                }
                next += 1;
            }
            next = at + 1;
            match data {
                Ok(r) => {
                    let mut counted = Counted { inner: r, done, stop };
                    now(p);
                    if let Err(e) = w.file(p, node, sizes.get(&i).copied().unwrap_or(0), &mut counted) {
                        failure = Some(read_failure(e, p, read_password));
                        return Ok(false);
                    }
                    Ok(true)
                }
                Err(EntryError::Password) => {
                    failure = Some(PackError::Password);
                    Ok(false)
                }
                Err(_) => {
                    failure = Some(PackError::Damaged(p.clone()));
                    Ok(false)
                }
            }
        })?;
        if let Some(f) = failure {
            return Err(f);
        }
    }
    for s in &plan[next..] {
        put(s, w.as_mut())?;
    }
    if stop.load(Ordering::Relaxed) {
        return Err(PackError::Cancelled);
    }
    w.finish()?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;

    /// A folder of its own for one test, gone when it ends.
    struct Scratch(PathBuf);
    impl Scratch {
        fn new(name: &str) -> Scratch {
            let d = std::env::temp_dir().join(format!("dotany-archive-pack-{name}-{}", std::process::id()));
            let _ = std::fs::remove_dir_all(&d);
            std::fs::create_dir_all(&d).unwrap();
            Scratch(d)
        }
    }
    impl Drop for Scratch {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }

    fn node(path: &str, dir: bool, add: Option<&Path>) -> Node {
        Node { path: path.into(), dir, i: None, add: add.map(|p| p.to_string_lossy().into_owned()), u: None, t: None }
    }

    #[test]
    fn only_what_left_the_archives_order_is_read_out_ahead() {
        assert_eq!(set_aside(&[]), Vec::<bool>::new());
        assert_eq!(set_aside(&[0, 1, 2, 3]), [false; 4]);
        // the last one moved to the front
        assert_eq!(set_aside(&[3, 0, 1, 2]), [true, false, false, false]);
        // the first one moved to the end
        assert_eq!(set_aside(&[1, 2, 3, 0]), [false, false, false, true]);
        // turned round: all but one
        assert_eq!(set_aside(&[2, 1, 0]).iter().filter(|a| **a).count(), 2);
        assert_eq!(set_aside(&[0, 4, 1, 2, 3, 5]), [false, true, false, false, false, false]);
    }

    /// Every entry of an archive as this program reads it, in the archive's own order: name, folder or not, contents.
    fn read_back(path: &Path, password: Option<&str>) -> Vec<(String, bool, Vec<u8>)> {
        let mut src = Source::open(path, password).unwrap();
        let mut data: HashMap<usize, Vec<u8>> = HashMap::new();
        src.walk(password, &|_| true, &mut |i, r| {
            let mut v = Vec::new();
            r.map_err(|_| io::Error::other("unreadable"))?.read_to_end(&mut v)?;
            data.insert(i, v);
            Ok(true)
        })
        .unwrap();
        src.entries
            .iter()
            .map(|e| {
                let name = e.n.clone().unwrap_or_default().trim_end_matches('/').to_string();
                (name, e.d, if e.d { vec![] } else { data.remove(&e.i).unwrap_or_default() })
            })
            .collect()
    }

    /// An archive of every kind this program writes, opened and written again with its entries put in another order
    /// and moved between folders (as the page sends them after a drag): read back, it holds them in exactly that order,
    /// each folder before what's in it, with the right contents; the files read out ahead of the one pass are gone.
    #[test]
    fn a_reordered_archive_is_written_in_the_new_order() {
        let s = Scratch::new("reorder");
        let words = |n: &str| format!("the words of {n}, {}", "x".repeat(n.len() * 300));
        let mut disk = Vec::new();
        for n in ["a.txt", "b.txt", "c.txt", "d.txt"] {
            let p = s.0.join(n);
            std::fs::write(&p, words(n)).unwrap();
            disk.push(p);
        }
        let first = [
            node("a.txt", false, Some(&disk[0])),
            node("b.txt", false, Some(&disk[1])),
            node("sub", true, None),
            node("sub/c.txt", false, Some(&disk[2])),
            node("d.txt", false, Some(&disk[3])),
        ];
        let formats = [(Format::Zip, "zip"), (Format::SevenZ, "7z"), (Format::TarGz, "tar.gz"), (Format::Tar, "tar")];
        let aside_left = || {
            let dir = std::env::temp_dir().join("DotAny Archive");
            let mine = format!("order-{}-", std::process::id());
            std::fs::read_dir(dir)
                .map(|l| l.flatten().any(|e| e.file_name().to_string_lossy().starts_with(&mine)))
                .unwrap_or(false)
        };
        for (from_format, from_ext) in formats {
            let from = s.0.join(format!("first.{from_ext}"));
            let (done, stop) = (AtomicU64::new(0), AtomicBool::new(false));
            write_archive(&from, from_format, Level::Std, None, None, None, &first, &done, &|_| {}, &stop).unwrap();
            let mut src = Source::open(&from, None).unwrap();
            let by_name: HashMap<String, usize> = src
                .entries
                .iter()
                .map(|e| (e.n.clone().unwrap_or_default().trim_end_matches('/').to_string(), e.i))
                .collect();
            let from_archive = |path: &str, was: &str| Node {
                path: path.into(),
                dir: false,
                i: Some(by_name[was]),
                add: None,
                u: None,
                t: None,
            };
            // d.txt to the front, b.txt into sub, sub/c.txt up out of it, sub after b.txt's old place
            let second = [
                from_archive("d.txt", "d.txt"),
                node("sub", true, None),
                from_archive("sub/b.txt", "b.txt"),
                from_archive("c.txt", "sub/c.txt"),
                from_archive("a.txt", "a.txt"),
            ];
            let want = [
                ("d.txt", false, words("d.txt")),
                ("sub", true, String::new()),
                ("sub/b.txt", false, words("b.txt")),
                ("c.txt", false, words("c.txt")),
                ("a.txt", false, words("a.txt")),
            ];
            for (to_format, to_ext) in formats {
                let out = s.0.join(format!("second-{from_ext}.{to_ext}"));
                let (done, stop) = (AtomicU64::new(0), AtomicBool::new(false));
                let r = write_archive(
                    &out,
                    to_format,
                    Level::Std,
                    None,
                    None,
                    Some(&mut src),
                    &second,
                    &done,
                    &|_| {},
                    &stop,
                );
                assert!(r.is_ok(), "{from_ext} to {to_ext}: {r:?}");
                let got = read_back(&out, None);
                let got: Vec<(&str, bool, String)> =
                    got.iter().map(|(n, d, v)| (n.as_str(), *d, String::from_utf8_lossy(v).into_owned())).collect();
                let want: Vec<(&str, bool, String)> = want.iter().map(|(n, d, v)| (*n, *d, v.clone())).collect();
                assert_eq!(got, want, "{from_ext} to {to_ext}");
                // every byte counted once for the progress line
                let total: u64 = want.iter().map(|(_, _, v)| v.len() as u64).sum();
                assert_eq!(done.load(Ordering::Relaxed), total, "{from_ext} to {to_ext}");
                assert!(!aside_left(), "{from_ext} to {to_ext}: the files read out ahead are gone");
            }
        }
    }

    /// A folder listed after what's in it is still written before it.
    #[test]
    fn a_folder_is_written_before_what_is_in_it() {
        let s = Scratch::new("folder-first");
        let f = s.0.join("x.txt");
        std::fs::write(&f, "x").unwrap();
        let nodes = [node("top.txt", false, Some(&f)), node("sub/x.txt", false, Some(&f)), node("sub", true, None)];
        let out = s.0.join("out.zip");
        let (done, stop) = (AtomicU64::new(0), AtomicBool::new(false));
        write_archive(&out, Format::Zip, Level::Std, None, None, None, &nodes, &done, &|_| {}, &stop).unwrap();
        let names: Vec<(String, bool)> = read_back(&out, None).into_iter().map(|(n, d, _)| (n, d)).collect();
        assert_eq!(names, [("top.txt".into(), false), ("sub".into(), true), ("sub/x.txt".into(), false)]);
    }

    /// A folder, an empty folder, a file and an empty file, written by the real 7z sink with and without a password:
    /// every entry carries the attributes 7-Zip gives it, this program reads the archive back, and on the Mac the
    /// system's tar extracts folders anyone can enter.
    #[test]
    fn a_7z_written_here_carries_7zips_attributes() {
        let s = Scratch::new("7z-attributes");
        let (text, empty) = (s.0.join("b.txt"), s.0.join("zero.txt"));
        std::fs::write(&text, "some words").unwrap();
        std::fs::write(&empty, "").unwrap();
        let nodes = [
            node("a", true, None),
            node("a/empty", true, None),
            node("a/b.txt", false, Some(&text)),
            node("a/zero.txt", false, Some(&empty)),
        ];
        for password in [None, Some("pw")] {
            let out = s.0.join(if password.is_some() { "locked.7z" } else { "open.7z" });
            let (done, stop) = (AtomicU64::new(0), AtomicBool::new(false));
            let r =
                write_archive(&out, Format::SevenZ, Level::Std, password, None, None, &nodes, &done, &|_| {}, &stop);
            assert!(r.is_ok(), "{r:?}");

            // as sevenz-rust2 reads it
            let pw = password.map(sevenz_rust2::Password::from).unwrap_or_else(sevenz_rust2::Password::empty);
            let mut f = io::BufReader::new(File::open(&out).unwrap());
            let archive = sevenz_rust2::Archive::read(&mut f, &pw).unwrap();
            let attrs: Vec<(String, bool, bool, u32)> = archive
                .files
                .iter()
                .map(|e| (e.name.clone(), e.is_directory, e.has_windows_attributes, e.windows_attributes))
                .collect();
            assert_eq!(attrs.len(), 4, "{attrs:?}");
            for (name, dir, has, attr) in &attrs {
                assert!(has, "{name} has attributes");
                assert_eq!(*attr, if *dir { 0x10 } else { 0x20 }, "{name}: {attr:#x}");
            }

            // as this program reads it: the names without the password, the contents with it
            let mut src = Source::open(&out, None).unwrap();
            let mut listed: Vec<(String, bool, u64)> =
                src.entries.iter().map(|e| (e.n.clone().unwrap_or_default(), e.d, e.s)).collect();
            listed.sort();
            assert_eq!(
                listed,
                [
                    ("a".into(), true, 0),
                    ("a/b.txt".into(), false, 10),
                    ("a/empty".into(), true, 0),
                    ("a/zero.txt".into(), false, 0)
                ]
            );
            let names: HashMap<usize, String> = src.entries.iter().map(|e| (e.i, e.n.clone().unwrap())).collect();
            let mut read = HashMap::new();
            src.walk(password, &|_| true, &mut |i, data| {
                let mut v = Vec::new();
                data.map_err(|_| io::Error::other("unreadable"))?.read_to_end(&mut v)?;
                read.insert(names[&i].clone(), v);
                Ok(true)
            })
            .unwrap();
            assert_eq!(read.get("a/b.txt").map(Vec::as_slice), Some(&b"some words"[..]), "{read:?}");
            assert_eq!(read.get("a/zero.txt").map(Vec::len), Some(0), "{read:?}");
            if password.is_some() {
                assert!(src.entries.iter().any(|e| e.l), "the contents are locked");
            }
            // no Unix modes are made up for it
            #[cfg(unix)]
            assert!(src.unix_modes().is_empty());

            // the Mac's own tar (libarchive, which can't open a locked 7z)
            #[cfg(target_os = "macos")]
            if password.is_none() {
                use std::os::unix::fs::PermissionsExt;
                let to = s.0.join("by-tar");
                std::fs::create_dir_all(&to).unwrap();
                let st = std::process::Command::new("/usr/bin/tar").arg("-xf").arg(&out).arg("-C").arg(&to).status();
                assert!(st.unwrap().success());
                let mode = |p: &str| std::fs::metadata(to.join(p)).unwrap().permissions().mode() & 0o777;
                eprintln!(
                    "extracted by /usr/bin/tar: a {:o}, a/empty {:o}, a/b.txt {:o}, a/zero.txt {:o}",
                    mode("a"),
                    mode("a/empty"),
                    mode("a/b.txt"),
                    mode("a/zero.txt")
                );
                for d in ["a", "a/empty"] {
                    assert_eq!(mode(d) & 0o700, 0o700, "{d} can be entered: {:o}", mode(d));
                }
                for f in ["a/b.txt", "a/zero.txt"] {
                    assert_eq!(mode(f) & 0o111, 0, "{f} is not runnable: {:o}", mode(f));
                }
                assert_eq!(std::fs::read_to_string(to.join("a/b.txt")).unwrap(), "some words");
                assert!(std::fs::read_dir(to.join("a")).is_ok(), "a can be listed");
            }
        }
    }
}
