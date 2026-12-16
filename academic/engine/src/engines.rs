//! Where Academic's engines are and how they are set up, without a window: shared by the program, which downloads the
//! typesetting kit into its data folder (`src-tauri/src/kit.rs`), and by anything else that typesets with the kit once
//! it is there.
//!
//! The kit's files are named in `src-tauri/kit.json`, built in here. A kit is ready when `engines/kit.txt` in the data
//! folder names every file that is needed and Tectonic is there. Engines found elsewhere come first:
//! `DOTANY_ACADEMIC_ENGINES`, or `engines/` beside the running program (a build for development).
//!
//! A TeX distribution or a Typst already installed on the computer (`installed`) is used in place of the kit's, unless
//! Academic's setting `dotany-academic-own` is `off` (in `settings.json` in the data folder) or the environment has
//! `DOTANY_ACADEMIC_INSTALLED=off`. Only what they leave is downloaded then: with TeX installed and no Typst, the
//! engines' file of the kit (it carries Typst) without the packages' file; with both, nothing. With Typst alone the
//! whole kit is still needed, since LaTeX is set with Tectonic and its packages.

use crate::Setup;
use crate::installed::{self, Places, Tex};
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

/// The kit's files `engines/kit.txt` in `data` names: those unpacked there.
pub fn got(data: &Path) -> Vec<String> {
    fs::read_to_string(data.join("engines").join("kit.txt"))
        .map(|s| s.lines().map(|l| l.trim().to_string()).filter(|l| !l.is_empty()).collect())
        .unwrap_or_default()
}

/// Whether the kit in `data` has every file of `parts` (nothing is needed when `parts` is empty).
pub fn ready_in(data: &Path, parts: &[Part]) -> bool {
    if parts.is_empty() {
        return true;
    }
    let got = got(data);
    parts.iter().all(|p| got.contains(&p.name)) && data.join("engines").join(exe_name("tectonic")).is_file()
}

/// The tools installed on the computer that typeset in place of the kit's.
#[derive(Debug, Clone, Default, PartialEq)]
pub struct Installed {
    pub tex: Option<Tex>,
    pub typst: Option<PathBuf>,
}

impl Installed {
    /// What `Places::here` finds, unless `DOTANY_ACADEMIC_INSTALLED` is `off`.
    pub fn here() -> Installed {
        if std::env::var("DOTANY_ACADEMIC_INSTALLED").is_ok_and(|v| v.eq_ignore_ascii_case("off")) {
            return Installed::default();
        }
        let places = Places::here();
        Installed { tex: installed::find_tex(&places), typst: installed::find_typst(&places) }
    }

    pub fn any(&self) -> bool {
        self.tex.is_some() || self.typst.is_some()
    }
}

/// Academic's setting that turns the installed tools off: `off`, or absent for on.
pub const OWN_SETTING: &str = "dotany-academic-own";

/// Whether the installed tools are to be used, as Academic's settings in `data` say (on unless turned off).
pub fn own_wanted(data: &Path) -> bool {
    let Ok(raw) = fs::read(data.join("settings.json")) else { return true };
    let Ok(v) = serde_json::from_slice::<serde_json::Value>(&raw) else { return true };
    v.get("values").and_then(|values| values.get(OWN_SETTING)).and_then(|x| x.as_str()) != Some("off")
}

/// The installed tools to typeset with: those `found`, unless Academic's setting in `data` turns them off.
pub fn chosen_from(data: &Path, found: &Installed) -> Installed {
    if own_wanted(data) { found.clone() } else { Installed::default() }
}

/// `chosen_from` what is installed now.
pub fn chosen(data: &Path) -> Installed {
    if own_wanted(data) { Installed::here() } else { Installed::default() }
}

/// The kit's files still needed beside the installed tools in use: none with both TeX and Typst, the engines' file
/// alone (it carries Typst) with TeX only, else all of them.
pub fn needed(kit: &Kit, using: &Installed) -> Vec<Part> {
    match (using.tex.is_some(), using.typst.is_some()) {
        (true, true) => Vec::new(),
        (true, false) => kit.parts().iter().filter(|p| !p.name.contains("-packages-")).cloned().collect(),
        _ => kit.parts().to_vec(),
    }
}

/// Whether there is something to typeset with now: engines found elsewhere, an installed TeX (LaTeX is set with it
/// while the kit's Typst may still be missing), or the kit in `data` with what `using` leaves to it. Nothing is
/// downloaded.
pub fn ready_with(data: &Path, using: &Installed) -> bool {
    found_elsewhere().is_some() || using.tex.is_some() || ready_in(data, &needed(&kit(), using))
}

/// `ready_with` the installed tools Academic's setting in `data` chooses.
pub fn ready(data: &Path) -> bool {
    ready_with(data, &chosen(data))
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

/// Whether the DotAny family's offline mode is on (`dotany-offline` is `on` in the shared `settings.json`), for what
/// typesets or looks up without a window of the family's own (the `dotany` command): it reads the shared folder the
/// programs read, `DOTANY_FAMILY_DATA` when set. Read each time, so a change in DotAny's settings holds from the next
/// request on.
pub fn offline_mode() -> bool {
    let dir = match std::env::var_os("DOTANY_FAMILY_DATA") {
        Some(d) => PathBuf::from(d),
        None => {
            let base = if cfg!(target_os = "macos") {
                std::env::var_os("HOME").map(|h| PathBuf::from(h).join("Library").join("Application Support"))
            } else {
                std::env::var_os("APPDATA").map(PathBuf::from)
            };
            base.unwrap_or_else(std::env::temp_dir).join("DotAny").join("Shared")
        }
    };
    offline_in(&dir)
}

/// Whether offline mode is on in the shared settings in `dir`.
pub fn offline_in(dir: &Path) -> bool {
    fs::read(dir.join("settings.json"))
        .ok()
        .and_then(|raw| serde_json::from_slice::<serde_json::Value>(&raw).ok())
        .is_some_and(|s| s.get("dotany-offline").and_then(|v| v.as_str()) == Some("on"))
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

/// The engines' setup with the kit in `data` and the installed tools Academic's setting there chooses (`setup_with`).
pub fn setup(data: &Path, work: PathBuf) -> Setup {
    setup_with(data, work, &chosen(data))
}

/// The engines' setup with the kit in `data`: the engines, the bundle and `texmf` from the engines' folder, biber
/// found there by name, and Tectonic's package cache in `data/packages`; LaTeX is set with the TeX of `using` when it
/// has one, and Typst with its Typst. `work` is where projects are set; it is emptied when the engine starts, so each
/// user of the engines has a folder of its own.
pub fn setup_with(data: &Path, work: PathBuf, using: &Installed) -> Setup {
    let dir = dir(data);
    Setup {
        tectonic: dir.join(exe_name("tectonic")),
        typst: using.typst.clone().unwrap_or_else(|| dir.join(exe_name("typst"))),
        own_typst: using.typst.is_some(),
        tex: using.tex.clone(),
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
    fn offline_mode_is_read_from_the_family_settings() {
        let dir = std::env::temp_dir().join(format!("dotany-academic-offline-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        assert!(!offline_in(&dir), "no settings yet");
        fs::write(dir.join("settings.json"), r#"{"dotany-offline":"on","dotany-lang":"en"}"#).unwrap();
        assert!(offline_in(&dir));
        fs::write(dir.join("settings.json"), r#"{"dotany-lang":"en"}"#).unwrap();
        assert!(!offline_in(&dir));
        fs::write(dir.join("settings.json"), "not json").unwrap();
        assert!(!offline_in(&dir), "an unreadable file is not offline mode");
        let _ = fs::remove_dir_all(&dir);
    }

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
        let s = setup_with(&data, data.join("work"), &Installed::default());
        assert_eq!(s.tectonic, data.join("engines").join(exe_name("tectonic")));
        assert_eq!(s.typst, data.join("engines").join(exe_name("typst")));
        assert_eq!(s.cache, Some(data.join("packages")));
        assert_eq!(s.helpers, Some(data.join("engines")));
        assert_eq!(s.tex, None);
        assert!(!s.own_typst);
        assert!(!ready_in(&data, kit().parts()));
    }

    fn a_tex() -> Tex {
        let bin = std::env::temp_dir().join(format!("dotany-academic-engines-tex-{}", std::process::id()));
        fs::create_dir_all(&bin).unwrap();
        for n in ["pdflatex", "xelatex"] {
            fs::write(bin.join(exe_name(n)), "").unwrap();
        }
        let places = Places { os: Some(installed::Os::here()), path: vec![bin], ..Places::default() };
        installed::find_tex(&places).unwrap()
    }

    #[test]
    fn only_what_the_installed_tools_leave_is_downloaded() {
        let kit = kit();
        let all = kit.parts().len();
        assert_eq!(needed(&kit, &Installed::default()).len(), all);
        let typst = Some(PathBuf::from("typst"));
        assert_eq!(needed(&kit, &Installed { tex: None, typst: typst.clone() }).len(), all);
        let tex_only: Vec<String> =
            needed(&kit, &Installed { tex: Some(a_tex()), typst: None }).into_iter().map(|p| p.name).collect();
        assert_eq!(tex_only.len(), 1);
        assert!(tex_only[0].contains("-engines-"), "{tex_only:?}");
        assert!(needed(&kit, &Installed { tex: Some(a_tex()), typst }).is_empty());
    }

    #[test]
    fn a_kit_holding_what_is_needed_is_ready() {
        let data = std::env::temp_dir().join(format!("dotany-academic-engines-more-{}", std::process::id()));
        let _ = fs::remove_dir_all(&data);
        fs::create_dir_all(data.join("engines")).unwrap();
        fs::write(data.join("engines").join(exe_name("tectonic")), "").unwrap();
        let parts = kit().parts().to_vec();
        fs::write(data.join("engines/kit.txt"), stamp(&parts[..1])).unwrap();
        assert!(ready_in(&data, &parts[..1]));
        assert!(!ready_in(&data, &parts), "the packages are fetched once they are needed");
        fs::write(data.join("engines/kit.txt"), stamp(&parts)).unwrap();
        assert!(ready_in(&data, &parts[..1]));
        assert!(ready_in(&data, &parts));
        assert!(ready_in(&data, &[]));
        let _ = fs::remove_dir_all(&data);
    }

    #[test]
    fn the_installed_tools_are_used_unless_the_setting_turns_them_off() {
        let data = std::env::temp_dir().join(format!("dotany-academic-engines-own-{}", std::process::id()));
        let _ = fs::remove_dir_all(&data);
        fs::create_dir_all(&data).unwrap();
        let found = Installed { tex: Some(a_tex()), typst: Some(PathBuf::from("C:/typst/typst.exe")) };
        assert!(own_wanted(&data));
        assert_eq!(chosen_from(&data, &found), found);
        fs::write(data.join("settings.json"), r#"{"values":{"dotany-sound":"on"},"recents":[]}"#).unwrap();
        assert!(own_wanted(&data));
        fs::write(data.join("settings.json"), r#"{"values":{"dotany-academic-own":"off"},"recents":[]}"#).unwrap();
        assert!(!own_wanted(&data));
        assert_eq!(chosen_from(&data, &found), Installed::default());
        assert_eq!(chosen(&data), Installed::default());
        let s = setup_with(&data, data.join("work"), &found);
        assert_eq!(s.tex, found.tex);
        assert_eq!(s.typst, PathBuf::from("C:/typst/typst.exe"));
        assert!(s.own_typst);
        // with both installed, nothing of the kit is needed; with TeX, LaTeX is set while the rest comes down
        assert!(ready_with(&data, &found));
        assert!(ready_with(&data, &Installed { tex: found.tex.clone(), typst: None }));
        let _ = fs::remove_dir_all(&data);
    }
}
