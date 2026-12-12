//! The typesetting kit: Tectonic, Typst and biber, `texmf/`, and the packages most papers use laid out as Tectonic's
//! cache. It doesn't ship with the program, which every update would then carry again: the program downloads it once,
//! when it first opens, into its data folder, and a window shows how far that has come.
//!
//! **What and from where** is `kit.json`, built into the program: the address the files are under, and for each system
//! the files by name, with each one's size and SHA-256. A file is taken only when its SHA-256 is the one written there,
//! so the program can't be given anything but the files it was built to take, wherever they came from.
//!
//! **Getting** downloads the files one by one into `kit/` in the data folder, each named `.part` until it has all its
//! bytes and its SHA-256 is right. A download cut short (no network, the window closed) is taken up at the byte it
//! stopped at the next time; a `.part` that turns out wrong is deleted and the file downloaded from the start. The
//! system's own curl downloads (Windows 10 and later and macOS carry it, and the DOI lookup uses it too), with the
//! system's certificates and proxy, so the program needs no web library of its own. It writes to this program's pipe,
//! not to the file: when the program ends, curl ends with it and nothing more is written.
//!
//! **Unpacking**: every file is a `.tar.xz`. What is under `packages/` goes into Tectonic's cache (`packages/` in the
//! data folder), a file at a time through a temporary name, keeping a file the cache already has; everything else goes
//! into `engines.part/`, which becomes `engines/` whole once every file is out. `engines/kit.txt`, written last, names
//! the files the kit was made from: a later program whose kit.json names other files gets those, and `kit/` is emptied.
//!
//! Engines found elsewhere come first, and then nothing is downloaded: `DOTANY_ACADEMIC_ENGINES`, or `engines/` beside
//! the program (a build for development).
//!
//! Tests: under an automated test (`dotany_base::testing`) nothing is downloaded, unless `DOTANY_ACADEMIC_KIT_URL`
//! points the downloads at a server on this computer (http://127.0.0.1:…/ only, and only in a build for tests).

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::fs;
use std::io::{self, Read, Write};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::sync::Mutex;

/// One file of the kit.
#[derive(Debug, Clone, Deserialize)]
pub struct Part {
    pub name: String,
    pub size: u64,
    pub sha256: String,
}

#[derive(Debug, Deserialize)]
pub struct Kit {
    /// the address the files are under, ending in "/"
    pub base: String,
    pub windows: Vec<Part>,
    pub macos: Vec<Part>,
}

pub fn kit() -> Kit {
    serde_json::from_str(include_str!("../kit.json")).expect("kit.json is the kit's list")
}

impl Kit {
    /// This system's files.
    pub fn parts(&self) -> &[Part] {
        if cfg!(target_os = "macos") { &self.macos } else { &self.windows }
    }
}

/// What a window shows. `state`: "ready" (nothing to do), "waiting" (not started), "getting" (downloading),
/// "unpacking", or "stopped" with `why`: "offline" (no answer), "space" (the disk is full) or "failed" (anything else:
/// a file that isn't the one asked for, an answer that isn't a file). `got` of `total` bytes, downloaded or unpacked.
#[derive(Debug, Clone, Serialize, PartialEq)]
pub struct Status {
    pub state: &'static str,
    pub got: u64,
    pub total: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub why: Option<&'static str>,
}

static NOW: Mutex<Option<Status>> = Mutex::new(None);

fn set(s: Status) {
    *NOW.lock().unwrap_or_else(|e| e.into_inner()) = Some(s);
}

/// Engines that need no kit: `DOTANY_ACADEMIC_ENGINES`, or `engines/` with Tectonic in it beside the program.
pub fn found_elsewhere() -> Option<PathBuf> {
    if let Some(dir) = std::env::var_os("DOTANY_ACADEMIC_ENGINES") {
        return Some(PathBuf::from(dir));
    }
    let beside = std::env::current_exe().ok()?.parent()?.join("engines");
    beside.join(exe_name("tectonic")).is_file().then_some(beside)
}

pub fn exe_name(name: &str) -> String {
    if cfg!(windows) { format!("{name}.exe") } else { name.to_string() }
}

/// The names the kit is made from, as `engines/kit.txt` holds them.
fn stamp(parts: &[Part]) -> String {
    parts.iter().map(|p| p.name.as_str()).collect::<Vec<_>>().join("\n")
}

/// Whether the kit in `data` is the one this program takes.
pub fn ready_in(data: &Path, parts: &[Part]) -> bool {
    let engines = data.join("engines");
    fs::read_to_string(engines.join("kit.txt")).is_ok_and(|s| s.trim() == stamp(parts))
        && engines.join(exe_name("tectonic")).is_file()
}

/// Where things stand, for a window.
pub fn status(data: &Path) -> Status {
    let total = kit().parts().iter().map(|p| p.size).sum();
    // under an automated test nothing is downloaded unless the test serves a kit (the pages are then LaTeX.js's)
    let untouched = dotany_base::testing() && std::env::var_os("DOTANY_ACADEMIC_KIT_URL").is_none();
    if untouched || found_elsewhere().is_some() || ready_in(data, kit().parts()) {
        return Status { state: "ready", got: total, total, why: None };
    }
    NOW.lock().unwrap_or_else(|e| e.into_inner()).clone().unwrap_or(Status {
        state: "waiting",
        got: 0,
        total,
        why: None,
    })
}

/// Starts getting the kit, unless it is there or already on its way. Answers where things stand.
pub fn start(data: &Path) -> Status {
    let now = status(data);
    if matches!(now.state, "ready" | "getting" | "unpacking") {
        return now;
    }
    let first = Status { state: "getting", got: 0, total: now.total, why: None };
    set(first.clone());
    let data = data.to_path_buf();
    std::thread::spawn(move || {
        let kit = kit();
        let total = first.total;
        let end = match get(&base(&kit), kit.parts(), &data) {
            Ok(()) => Status { state: "ready", got: total, total, why: None },
            Err(why) => {
                let got = NOW.lock().unwrap_or_else(|e| e.into_inner()).as_ref().map_or(0, |s| s.got);
                Status { state: "stopped", got, total, why: Some(why) }
            }
        };
        set(end);
    });
    first
}

/// The address the files are under: kit.json's, or in a build for tests one on this computer.
fn base(kit: &Kit) -> String {
    if dotany_base::TEST_BUILD {
        if let Ok(url) = std::env::var("DOTANY_ACADEMIC_KIT_URL") {
            if url.starts_with("http://127.0.0.1:") {
                return if url.ends_with('/') { url } else { url + "/" };
            }
        }
    }
    kit.base.clone()
}

/// Why a step stopped, as `Status::why` says it.
type Why = &'static str;

fn from_io(e: &io::Error) -> Why {
    // ERROR_DISK_FULL, ERROR_HANDLE_DISK_FULL on Windows; ENOSPC, EDQUOT elsewhere
    let full = if cfg!(windows) { [112, 39] } else { [28, if cfg!(target_os = "macos") { 69 } else { 122 }] };
    if e.raw_os_error().is_some_and(|c| full.contains(&c)) { "space" } else { "failed" }
}

/// Downloads what is missing, then unpacks it all.
fn get(base: &str, parts: &[Part], data: &Path) -> Result<(), Why> {
    let dl = data.join("kit");
    fs::create_dir_all(&dl).map_err(|e| from_io(&e))?;
    let total: u64 = parts.iter().map(|p| p.size).sum();
    // what is already here counts from the start
    let mut done = 0;
    for p in parts {
        let file = dl.join(&p.name);
        if file.is_file() && !sum_is(&file, &p.sha256) {
            let _ = fs::remove_file(&file);
        }
        let have = if file.is_file() { p.size } else { part_len(&dl, p) };
        set(Status { state: "getting", got: done + have, total, why: None });
        if !file.is_file() {
            fetch(&format!("{base}{}", p.name), p, &dl, &|got| {
                set(Status { state: "getting", got: done + got, total, why: None })
            })?;
        }
        done += p.size;
    }
    unpack(parts, data, &|got| set(Status { state: "unpacking", got, total, why: None }))?;
    let _ = fs::remove_dir_all(&dl);
    Ok(())
}

fn part_path(dl: &Path, p: &Part) -> PathBuf {
    dl.join(format!("{}.part", p.name))
}

/// How much of a file a download cut short left, or 0 when what it left can't be the start of the file.
fn part_len(dl: &Path, p: &Part) -> u64 {
    let part = part_path(dl, p);
    match fs::metadata(&part) {
        Ok(m) if m.len() <= p.size => m.len(),
        Ok(_) => {
            let _ = fs::remove_file(&part);
            0
        }
        Err(_) => 0,
    }
}

pub fn sha256_of(file: &Path) -> Option<String> {
    let mut f = fs::File::open(file).ok()?;
    let mut h = Sha256::new();
    let mut buf = vec![0; 1 << 16];
    loop {
        match f.read(&mut buf) {
            Ok(0) => break,
            Ok(n) => h.update(&buf[..n]),
            Err(_) => return None,
        }
    }
    Some(h.finalize().iter().map(|b| format!("{b:02x}")).collect())
}

fn sum_is(file: &Path, sha256: &str) -> bool {
    sha256_of(file).is_some_and(|s| s.eq_ignore_ascii_case(sha256))
}

/// What curl's exit code says: no answer, or an answer that isn't the file.
fn curl_why(code: Option<i32>) -> Why {
    match code {
        // couldn't resolve a name, connect, or get through a proxy; timed out; TLS failed; nothing came, or it broke off
        Some(5 | 6 | 7 | 28 | 35 | 52 | 55 | 56 | 92) => "offline",
        _ => "failed",
    }
}

/// Downloads one file into `.part`, from the byte an earlier download stopped at, then checks it and gives it its name.
fn fetch(url: &str, p: &Part, dl: &Path, said: &dyn Fn(u64)) -> Result<(), Why> {
    let part = part_path(dl, p);
    for attempt in 0..2 {
        let have = part_len(dl, p);
        if have < p.size {
            let mut c = Command::new("curl");
            c.args(["-sS", "-L", "--fail", "--proto", "=https,http", "--connect-timeout", "20"]);
            // a download that stalls for a minute isn't coming
            c.args(["--speed-limit", "1", "--speed-time", "60"]);
            if have > 0 {
                c.args(["-C", &have.to_string()]);
            }
            c.args(["-o", "-", url]).stdin(Stdio::null()).stdout(Stdio::piped()).stderr(Stdio::null());
            #[cfg(windows)]
            {
                use std::os::windows::process::CommandExt;
                // CREATE_NO_WINDOW: curl is a console program
                c.creation_flags(0x0800_0000);
            }
            let Ok(mut child) = c.spawn() else { return Err("failed") };
            let mut out = child.stdout.take().ok_or("failed")?;
            let mut f = fs::OpenOptions::new().create(true).append(true).open(&part).map_err(|e| from_io(&e))?;
            let mut got = have;
            let mut buf = vec![0; 1 << 16];
            let wrote = loop {
                match out.read(&mut buf) {
                    Ok(0) => break Ok(()),
                    Ok(n) => {
                        got += n as u64;
                        if got > p.size {
                            break Err("failed");
                        }
                        if let Err(e) = f.write_all(&buf[..n]) {
                            break Err(from_io(&e));
                        }
                        said(got);
                    }
                    Err(_) => break Err("offline"),
                }
            };
            drop(f);
            if wrote.is_err() {
                let _ = child.kill();
            }
            let code = child.wait().ok().and_then(|s| s.code());
            wrote?;
            match code {
                Some(0) => {}
                // the server doesn't take up a download where it stopped: from the start, once
                Some(33) if attempt == 0 => {
                    let _ = fs::remove_file(&part);
                    continue;
                }
                c => return Err(curl_why(c)),
            }
        }
        if part_len(dl, p) == p.size && sum_is(&part, &p.sha256) {
            return fs::rename(&part, dl.join(&p.name)).map_err(|e| from_io(&e));
        }
        // all its bytes, and not the file: never taken; once more from the start
        let _ = fs::remove_file(&part);
    }
    Err("failed")
}

/// Takes every file of the kit out of `data/kit/`: `packages/` into the cache, the rest into `engines/`.
fn unpack(parts: &[Part], data: &Path, said: &dyn Fn(u64)) -> Result<(), Why> {
    let staging = data.join("engines.part");
    let _ = fs::remove_dir_all(&staging);
    fs::create_dir_all(&staging).map_err(|e| from_io(&e))?;
    let cache = data.join("packages");
    let mut done = 0;
    for p in parts {
        let file = fs::File::open(data.join("kit").join(&p.name)).map_err(|e| from_io(&e))?;
        let counted = Counted { inner: file, got: 0, said: &|n| said(done + n) };
        unpack_tar(lzma_rust2::XzReader::new(counted, true), &staging, &cache)?;
        done += p.size;
    }
    fs::write(staging.join("kit.txt"), stamp(parts)).map_err(|e| from_io(&e))?;
    let engines = data.join("engines");
    let _ = fs::remove_dir_all(&engines);
    fs::rename(&staging, &engines).map_err(|e| from_io(&e))
}

/// A reader that says how many bytes have gone through it.
struct Counted<'a, R> {
    inner: R,
    got: u64,
    said: &'a dyn Fn(u64),
}

impl<R: Read> Read for Counted<'_, R> {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        let n = self.inner.read(buf)?;
        self.got += n as u64;
        (self.said)(self.got);
        Ok(n)
    }
}

/// One archive's files: under `packages/` into `cache` (a file it has is kept), everything else into `engines`. Only
/// plain files and folders, at names inside those folders; anything else in the archive is passed over.
pub fn unpack_tar(reader: impl Read, engines: &Path, cache: &Path) -> Result<(), Why> {
    let mut tar = tar::Archive::new(reader);
    for entry in tar.entries().map_err(|_| "failed")? {
        let mut entry = entry.map_err(|_| "failed")?;
        let kind = entry.header().entry_type();
        if !(kind.is_file() || kind.is_dir()) {
            continue;
        }
        let path = entry.path().map_err(|_| "failed")?.into_owned();
        let mut names = Vec::new();
        for c in path.components() {
            match c {
                std::path::Component::Normal(n) => names.push(n.to_os_string()),
                std::path::Component::CurDir => {}
                _ => return Err("failed"),
            }
        }
        let Some(first) = names.first() else { continue };
        let (root, rest) = if first == "packages" { (cache, &names[1..]) } else { (engines, &names[..]) };
        let to = rest.iter().fold(root.to_path_buf(), |p, n| p.join(n));
        if kind.is_dir() {
            fs::create_dir_all(&to).map_err(|e| from_io(&e))?;
            continue;
        }
        if root == cache && to.exists() {
            continue;
        }
        if let Some(dir) = to.parent() {
            fs::create_dir_all(dir).map_err(|e| from_io(&e))?;
        }
        // through a temporary name, so a file cut short is never taken for a whole one
        let tmp = to.with_file_name(format!("{}.part", to.file_name().unwrap_or_default().to_string_lossy()));
        let mut f = fs::File::create(&tmp).map_err(|e| from_io(&e))?;
        let copied = io::copy(&mut entry, &mut f);
        drop(f);
        if let Err(e) = copied {
            let _ = fs::remove_file(&tmp);
            // the archive ending early is a bad file; a write that failed is the disk's
            return Err(if e.kind() == io::ErrorKind::UnexpectedEof || e.kind() == io::ErrorKind::InvalidData {
                "failed"
            } else {
                from_io(&e)
            });
        }
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            // the engines themselves, at the top of the archive, are programs whatever the archive says of them
            let program = root == engines && rest.len() == 1;
            let mode = if program { 0o755 } else { entry.header().mode().unwrap_or(0o644) & 0o755 | 0o644 };
            let _ = fs::set_permissions(&tmp, fs::Permissions::from_mode(mode));
        }
        fs::rename(&tmp, &to).map_err(|e| from_io(&e))?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("dotany-academic-kit-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&d);
        fs::create_dir_all(&d).unwrap();
        d
    }

    fn tar_of(files: &[(&str, &[u8])]) -> Vec<u8> {
        let mut b = tar::Builder::new(Vec::new());
        for (name, bytes) in files {
            let mut h = tar::Header::new_gnu();
            h.set_size(bytes.len() as u64);
            h.set_mode(0o755);
            h.set_cksum();
            b.append_data(&mut h, name, *bytes).unwrap();
        }
        b.into_inner().unwrap()
    }

    #[test]
    fn every_file_of_the_kit_has_a_size_and_a_sha256() {
        let kit = kit();
        assert!(kit.base.starts_with("https://") && kit.base.ends_with('/'));
        for p in kit.windows.iter().chain(&kit.macos) {
            assert!(p.name.ends_with(".tar.xz"), "{}", p.name);
            assert!(p.size > 0, "{}", p.name);
            assert!(p.sha256.len() == 64 && p.sha256.bytes().all(|b| b.is_ascii_hexdigit()), "{}", p.name);
        }
        assert!(!kit.windows.is_empty() && !kit.macos.is_empty());
        // the packages are the same file on every system
        for p in &kit.macos {
            assert!(p.name.contains("-macos") || kit.windows.iter().any(|w| w.name == p.name && w.sha256 == p.sha256));
        }
    }

    #[test]
    fn packages_go_into_the_cache_keeping_what_it_has_and_the_rest_into_engines() {
        let root = temp("unpack");
        let (engines, cache) = (root.join("engines.part"), root.join("packages"));
        fs::create_dir_all(&cache).unwrap();
        fs::write(cache.join("formats.fmt"), "made here").unwrap();
        let t = tar_of(&[
            ("tectonic.exe", b"engine"),
            ("texmf/tex/a.sty", b"a"),
            ("packages/formats.fmt", b"shipped"),
            ("packages/bundles/data/b.sty", b"b"),
        ]);
        unpack_tar(&t[..], &engines, &cache).unwrap();
        assert_eq!(fs::read(engines.join("tectonic.exe")).unwrap(), b"engine");
        assert_eq!(fs::read(engines.join("texmf/tex/a.sty")).unwrap(), b"a");
        assert_eq!(fs::read(cache.join("bundles/data/b.sty")).unwrap(), b"b");
        assert_eq!(fs::read_to_string(cache.join("formats.fmt")).unwrap(), "made here");
        assert!(!engines.join("packages").exists());
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn a_name_that_climbs_out_is_refused() {
        let root = temp("climb");
        let mut b = tar::Builder::new(Vec::new());
        let mut h = tar::Header::new_gnu();
        h.set_size(1);
        // set_path refuses "..", so the name is written into the header by hand
        h.as_gnu_mut().unwrap().name[..9].copy_from_slice(b"../x.txt\0");
        h.set_cksum();
        b.append(&h, &b"x"[..]).unwrap();
        let t = b.into_inner().unwrap();
        assert_eq!(unpack_tar(&t[..], &root.join("e"), &root.join("c")), Err("failed"));
        assert!(!root.join("x.txt").exists());
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn the_kit_is_ready_once_kit_txt_names_its_files() {
        let root = temp("ready");
        let parts = vec![
            Part { name: "a.tar.xz".into(), size: 1, sha256: String::new() },
            Part { name: "b.tar.xz".into(), size: 1, sha256: String::new() },
        ];
        assert!(!ready_in(&root, &parts));
        fs::create_dir_all(root.join("engines")).unwrap();
        fs::write(root.join("engines").join(exe_name("tectonic")), "x").unwrap();
        fs::write(root.join("engines/kit.txt"), "a.tar.xz").unwrap();
        assert!(!ready_in(&root, &parts), "a kit made from other files is fetched again");
        fs::write(root.join("engines/kit.txt"), "a.tar.xz\nb.tar.xz\n").unwrap();
        assert!(ready_in(&root, &parts));
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn a_part_longer_than_its_file_is_started_again() {
        let root = temp("part");
        let p = Part { name: "a.tar.xz".into(), size: 3, sha256: String::new() };
        fs::write(part_path(&root, &p), "ab").unwrap();
        assert_eq!(part_len(&root, &p), 2);
        fs::write(part_path(&root, &p), "abcd").unwrap();
        assert_eq!(part_len(&root, &p), 0);
        assert!(!part_path(&root, &p).exists());
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn curl_saying_it_reached_nobody_is_offline_and_anything_else_failed() {
        assert_eq!(curl_why(Some(6)), "offline");
        assert_eq!(curl_why(Some(28)), "offline");
        assert_eq!(curl_why(Some(22)), "failed");
        assert_eq!(curl_why(None), "failed");
    }

    #[test]
    fn sha256_of_a_file() {
        let root = temp("sum");
        fs::write(root.join("abc"), "abc").unwrap();
        assert!(sum_is(&root.join("abc"), "BA7816BF8F01CFEA414140DE5DAE2223B00361A396177A9CB410FF61F20015AD"));
        let _ = fs::remove_dir_all(&root);
    }
}

/// The whole kit from a server of the kit's files, as a release's program gets it: run by hand with the address in
/// DOTANY_ACADEMIC_KIT_TRY (`cargo test -- --ignored kit_try`), into a fresh folder it names at the end.
#[cfg(test)]
mod kit_try {
    #[test]
    #[ignore]
    fn kit_try() {
        let base =
            std::env::var("DOTANY_ACADEMIC_KIT_TRY").expect("DOTANY_ACADEMIC_KIT_TRY: where the kit's files are");
        let data = std::env::temp_dir().join(format!("dotany-academic-kit-try-{}", std::process::id()));
        let kit = super::kit();
        super::get(&base, kit.parts(), &data).unwrap();
        assert!(super::ready_in(&data, kit.parts()));
        eprintln!("the kit is in {}", data.display());
    }
}
