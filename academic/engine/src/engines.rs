//! Where Academic's engines are and how they are set up, without a window: shared by the program, which downloads the
//! typesetting kit into its data folder (`src-tauri/src/kit.rs`), and by anything else that typesets with the kit once
//! it is there.
//!
//! The kit's files are named in `src-tauri/kit.json`, built in here. A kit is ready when `engines/kit.txt` in the data
//! folder names exactly those files and Tectonic is there. Engines found elsewhere come first:
//! `DOTANY_ACADEMIC_ENGINES`, or `engines/` beside the running program (a build for development).

use crate::Setup;
use serde::Deserialize;
use std::fs;
use std::path::{Path, PathBuf};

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
    serde_json::from_str(include_str!("../../src-tauri/kit.json")).expect("kit.json is the kit's list")
}

impl Kit {
    /// This system's files.
    pub fn parts(&self) -> &[Part] {
        if cfg!(target_os = "macos") { &self.macos } else { &self.windows }
    }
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
pub fn stamp(parts: &[Part]) -> String {
    parts.iter().map(|p| p.name.as_str()).collect::<Vec<_>>().join("\n")
}

/// Whether the kit in `data` is the one this program takes.
pub fn ready_in(data: &Path, parts: &[Part]) -> bool {
    let engines = data.join("engines");
    fs::read_to_string(engines.join("kit.txt")).is_ok_and(|s| s.trim() == stamp(parts))
        && engines.join(exe_name("tectonic")).is_file()
}

/// Whether there are engines to typeset with now: found elsewhere, or the kit in `data`. Nothing is downloaded.
pub fn ready(data: &Path) -> bool {
    found_elsewhere().is_some() || ready_in(data, kit().parts())
}

/// Academic's data folder, where the kit and the package cache are: `DOTANY_ACADEMIC_DATA`, or `DotAny/Academic` in
/// the system's folder for programs' data (`%APPDATA%` on Windows, `~/Library/Application Support` on macOS), the same
/// folder the program's own settings are kept in.
pub fn data_dir() -> PathBuf {
    if let Some(dir) = std::env::var_os("DOTANY_ACADEMIC_DATA") {
        return PathBuf::from(dir);
    }
    let base = if cfg!(target_os = "macos") {
        std::env::var_os("HOME").map(|h| PathBuf::from(h).join("Library").join("Application Support"))
    } else {
        std::env::var_os("APPDATA").map(PathBuf::from)
    };
    base.unwrap_or_else(std::env::temp_dir).join("DotAny").join("Academic")
}

/// Where the engines are: found elsewhere, or the kit in the data folder.
pub fn dir(data: &Path) -> PathBuf {
    found_elsewhere().unwrap_or_else(|| data.join("engines"))
}

/// The package bundle the kit's packages are from, and Tectonic's when the engines' folder names none.
pub const BUNDLE: &str = include_str!("../../engines/bundle.txt");

/// The package bundle Tectonic reads, named on the first line of `bundle.txt` in the engines' folder (`BUNDLE` when it
/// has none): a URL, or a path to a `.ttb` file (taken from that folder when it is relative).
pub fn bundle(dir: &Path) -> Option<String> {
    let text = fs::read_to_string(dir.join("bundle.txt")).unwrap_or_else(|_| BUNDLE.to_string());
    let line = text.trim_start_matches('\u{feff}').lines().next()?.trim();
    if line.is_empty() {
        None
    } else if line.contains("://") {
        Some(line.to_string())
    } else {
        let path = dir.join(line);
        Some(file_url(&std::path::absolute(&path).unwrap_or(path)))
    }
}

/// Tectonic takes `--bundle` as a URL whenever it parses as one, and a Windows path such as `C:\b.ttb` does (with
/// the scheme `c`), after which it finds no bundle at all. A `file:` URL is read back as a path on every system.
pub fn file_url(path: &Path) -> String {
    let mut s = path.to_string_lossy().replace('\\', "/");
    if let Some(rest) = s.strip_prefix("//?/UNC/") {
        s = format!("//{rest}");
    } else if let Some(rest) = s.strip_prefix("//?/") {
        s = rest.to_string();
    }
    let s = s.replace('%', "%25").replace('#', "%23").replace('?', "%3F");
    if s.starts_with("//") {
        format!("file:{s}")
    } else if s.starts_with('/') {
        format!("file://{s}")
    } else {
        format!("file:///{s}")
    }
}

/// The engines' setup with the kit in `data`: the engines, the bundle and `texmf` from the engines' folder, biber
/// found there by name, and Tectonic's package cache in `data/packages`. `work` is where projects are set; it is
/// emptied when the engine starts, so each user of the engines has a folder of its own.
pub fn setup(data: &Path, work: PathBuf) -> Setup {
    let dir = dir(data);
    Setup {
        tectonic: dir.join(exe_name("tectonic")),
        typst: dir.join(exe_name("typst")),
        bundle: bundle(&dir),
        texmf: Some(dir.join("texmf")).filter(|d| d.is_dir()),
        // Tectonic runs biber by name: it is found in the engines' folder
        helpers: Some(dir.clone()),
        work,
        // the packages fetched once stay for every later run, and for runs without a network
        cache: Some(data.join("packages")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn without_bundle_txt_the_kits_bundle_is_read() {
        let none = std::env::temp_dir().join("dotany-academic-no-engines-here");
        assert_eq!(bundle(&none).as_deref(), Some(BUNDLE.trim()));
        assert!(BUNDLE.trim().starts_with("https://"));
    }

    #[test]
    fn a_local_bundle_is_passed_as_a_file_url() {
        assert_eq!(
            file_url(Path::new(r"C:\Program Files\DotAny\engines\b.ttb")),
            "file:///C:/Program Files/DotAny/engines/b.ttb"
        );
        assert_eq!(file_url(Path::new(r"\\?\E:\x\b#1.ttb")), "file:///E:/x/b%231.ttb");
        assert_eq!(file_url(Path::new(r"\\server\share\b.ttb")), "file://server/share/b.ttb");
        assert_eq!(file_url(Path::new("/opt/tex/b.ttb")), "file:///opt/tex/b.ttb");
    }

    #[test]
    fn the_setup_takes_the_engines_and_the_cache_from_the_data_folder() {
        if found_elsewhere().is_some() {
            return;
        }
        let data = std::env::temp_dir().join("dotany-academic-engines-setup");
        let s = setup(&data, data.join("work"));
        assert_eq!(s.tectonic, data.join("engines").join(exe_name("tectonic")));
        assert_eq!(s.cache, Some(data.join("packages")));
        assert_eq!(s.helpers, Some(data.join("engines")));
        assert!(!ready_in(&data, kit().parts()));
    }
}
