//! The TeX distribution and the Typst already installed on this computer: each folder on the PATH, then the places
//! their installers put them by default. A program started from the Finder on macOS gets a short PATH
//! (`/usr/bin:/bin:/usr/sbin:/sbin`), so there the PATH is the one the person's login shell makes (`shell_path`, the
//! only thing run to find them) followed by the program's own, and the default places matter as much as the PATH.
//!
//! The programs a TeX run calls on by name (biber, BibTeX) are taken from the PATH when a folder ahead of the
//! distribution's own has one, as a terminal would take them (`Tex::helper`).
//!
//! - **TeX:** a folder with both `pdflatex` and `xelatex` in it. TeX Live puts them in `texlive/<year>/bin/<platform>`
//!   (`C:\texlive\2025\bin\windows`; `win32` up to 2022; `/usr/local/texlive/2025/bin/universal-darwin`, which MacTeX
//!   also links as `/Library/TeX/texbin`); TinyTeX, a smaller TeX Live, in `%APPDATA%\TinyTeX\bin\windows` (in
//!   `%ProgramData%\TinyTeX` when the user's `%APPDATA%` has a space or a character outside ASCII, as it has under a
//!   Chinese user name), `~/Library/TinyTeX/bin/universal-darwin` or `~/.TinyTeX/bin/…`; MiKTeX in `miktex\bin\x64` under
//!   `%LOCALAPPDATA%\Programs\MiKTeX` (installed for one user) or `Program Files\MiKTeX` (for all). The newest TeX Live
//!   year comes first. A folder holding `initexmf` or `miktex-pdftex` is MiKTeX's; any other is a TeX Live.
//! - **Typst:** `typst` on the PATH; on Windows also where `cargo install`, winget and Scoop put it (`~\.cargo\bin`,
//!   `%LOCALAPPDATA%\Microsoft\WinGet\Links` and `…\WinGet\Packages\Typst.Typst_*`, `~\scoop\shims`); on macOS where
//!   Homebrew (`/opt/homebrew/bin`, `/usr/local/bin`), MacPorts (`/opt/local/bin`) and cargo put it.
//!
//! Where to look is `Places`, made from this computer's environment by `Places::here`; tests make one over a folder of
//! their own, with either system's layout.

use std::fs;
use std::path::{Path, PathBuf};

/// Whose layout the places follow.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Os {
    Windows,
    Mac,
}

impl Os {
    pub fn here() -> Os {
        if cfg!(target_os = "macos") { Os::Mac } else { Os::Windows }
    }

    fn exe(self, name: &str) -> String {
        match self {
            Os::Windows => format!("{name}.exe"),
            Os::Mac => name.to_string(),
        }
    }
}

/// Which TeX distribution a folder of programs belongs to.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Distro {
    TexLive,
    MiKTeX,
}

/// An installed TeX distribution: the folder its programs are in.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Tex {
    pub bin: PathBuf,
    pub distro: Distro,
    /// what it is called where the program names it: "TeX Live 2025", "TeX Live", "MiKTeX"
    pub name: String,
    os: Os,
    /// the PATH's folders it was found with, in order
    pub path: Vec<PathBuf>,
}

impl Tex {
    /// One of its programs by name ("pdflatex", "biber").
    pub fn program(&self, name: &str) -> PathBuf {
        self.bin.join(self.os.exe(name))
    }

    /// A program a run calls on by name ("biber", "bibtex"), the one a terminal would run: the first in a PATH folder
    /// ahead of the distribution's own, else the distribution's. A biber the person put ahead on the PATH (to replace
    /// one that won't start on their system) is then the one used. Nothing ahead counts when the distribution's folder
    /// isn't on the PATH, as a program of the same name there may belong to another distribution.
    pub fn helper(&self, name: &str) -> PathBuf {
        let exe = self.os.exe(name);
        let ahead = self.path.iter().position(|d| *d == self.bin).map_or(&[][..], |i| &self.path[..i]);
        ahead.iter().map(|d| d.join(&exe)).find(|p| p.is_file()).unwrap_or_else(|| self.program(name))
    }

    /// The program its own packages are installed with, as the person knows it.
    pub fn manager(&self) -> &'static str {
        match self.distro {
            Distro::TexLive => "tlmgr",
            Distro::MiKTeX => "MiKTeX Console",
        }
    }
}

/// Where to look, as this computer says.
#[derive(Debug, Clone, Default)]
pub struct Places {
    pub os: Option<Os>,
    /// the PATH's folders, in order
    pub path: Vec<PathBuf>,
    /// the system drive's root on Windows (`C:\`), `/` on macOS
    pub root: PathBuf,
    pub home: Option<PathBuf>,
    /// `%APPDATA%`, `%LOCALAPPDATA%` and `%ProgramData%` (Windows)
    pub appdata: Option<PathBuf>,
    pub local_appdata: Option<PathBuf>,
    pub program_data: Option<PathBuf>,
    /// `%ProgramFiles%`, `%ProgramW6432%` and `%ProgramFiles(x86)%` (Windows), those that are set
    pub program_files: Vec<PathBuf>,
}

impl Places {
    pub fn here() -> Places {
        let var = |k: &str| std::env::var_os(k).filter(|v| !v.is_empty()).map(PathBuf::from);
        let os = Os::here();
        let root = match os {
            Os::Windows => {
                let drive = std::env::var("SystemDrive").unwrap_or_else(|_| "C:".into());
                PathBuf::from(format!("{}\\", drive.trim_end_matches(['\\', '/'])))
            }
            Os::Mac => PathBuf::from("/"),
        };
        let mut program_files = Vec::new();
        for k in ["ProgramFiles", "ProgramW6432", "ProgramFiles(x86)"] {
            if let Some(p) = var(k) {
                if !program_files.contains(&p) {
                    program_files.push(p);
                }
            }
        }
        let mut path: Vec<PathBuf> = if os == Os::Mac { shell_path() } else { Vec::new() };
        for d in std::env::var_os("PATH").map(|p| std::env::split_paths(&p).collect::<Vec<_>>()).unwrap_or_default() {
            if !path.contains(&d) {
                path.push(d);
            }
        }
        Places {
            os: Some(os),
            path,
            root,
            home: var(if os == Os::Windows { "USERPROFILE" } else { "HOME" }),
            appdata: var("APPDATA"),
            local_appdata: var("LOCALAPPDATA"),
            program_data: var("ProgramData"),
            program_files,
        }
    }

    fn os(&self) -> Os {
        self.os.unwrap_or_else(Os::here)
    }

    /// The folders a TeX distribution may be in, PATH first.
    fn tex_dirs(&self) -> Vec<PathBuf> {
        let mut dirs = self.path.clone();
        match self.os() {
            Os::Windows => {
                for year in years(&self.root.join("texlive")) {
                    for platform in ["windows", "win64", "win32"] {
                        dirs.push(year.join("bin").join(platform));
                    }
                }
                // TinyTeX's installer puts it in %ProgramData% when %APPDATA% has a space or a character past ASCII
                for a in self.appdata.iter().chain(self.program_data.iter()) {
                    for platform in ["windows", "win32"] {
                        dirs.push(a.join("TinyTeX").join("bin").join(platform));
                    }
                }
                let mut miktex: Vec<PathBuf> =
                    self.local_appdata.iter().map(|l| l.join("Programs").join("MiKTeX")).collect();
                for p in &self.program_files {
                    miktex.push(p.join("MiKTeX"));
                    miktex.push(p.join("MiKTeX 2.9"));
                }
                for m in miktex {
                    dirs.push(m.join("miktex").join("bin").join("x64"));
                    dirs.push(m.join("miktex").join("bin"));
                }
            }
            Os::Mac => {
                dirs.push(self.root.join("Library/TeX/texbin"));
                let platforms = ["universal-darwin", "x86_64-darwin", "x86_64-darwinlegacy"];
                for year in years(&self.root.join("usr/local/texlive")) {
                    for platform in platforms {
                        dirs.push(year.join("bin").join(platform));
                    }
                }
                if let Some(h) = &self.home {
                    for tiny in [h.join("Library/TinyTeX"), h.join(".TinyTeX")] {
                        for platform in platforms {
                            dirs.push(tiny.join("bin").join(platform));
                        }
                    }
                }
                for d in ["opt/homebrew/bin", "usr/local/bin", "opt/local/bin"] {
                    dirs.push(self.root.join(d));
                }
            }
        }
        dirs
    }

    /// The places a `typst` program may be, PATH first.
    fn typst_files(&self) -> Vec<PathBuf> {
        let os = self.os();
        let mut dirs = self.path.clone();
        match os {
            Os::Windows => {
                if let Some(h) = &self.home {
                    dirs.push(h.join(".cargo").join("bin"));
                    dirs.push(h.join("scoop").join("shims"));
                }
                if let Some(l) = &self.local_appdata {
                    let winget = l.join("Microsoft").join("WinGet");
                    dirs.push(winget.join("Links"));
                    // a portable package: Packages\Typst.Typst_<source>\typst-<target>\typst.exe
                    for pkg in children(&winget.join("Packages")) {
                        if file_name(&pkg).starts_with("Typst.Typst_") {
                            dirs.push(pkg.clone());
                            dirs.extend(children(&pkg));
                        }
                    }
                }
            }
            Os::Mac => {
                for d in ["opt/homebrew/bin", "usr/local/bin", "opt/local/bin"] {
                    dirs.push(self.root.join(d));
                }
                if let Some(h) = &self.home {
                    dirs.push(h.join(".cargo").join("bin"));
                }
            }
        }
        dirs.into_iter().map(|d| d.join(os.exe("typst"))).collect()
    }
}

/// What `shell_path` prints its PATH between.
const PATH_MARK: &str = "__DOTANY_PATH__";

/// The PATH the person's terminal has on macOS: their login shell's, as its startup files make it (`/etc/zprofile`,
/// `~/.zprofile`, `~/.zshrc`). A program started from the Finder doesn't get it. Asked once per run of the program, of
/// `$SHELL` (zsh when unset) started as an interactive login shell; empty when it doesn't answer within five seconds.
/// The PATH is read between two marks, as a startup file may print words of its own; the reading stops at the second
/// mark rather than at the end of the output, which a program a startup file left running may hold open.
fn shell_path() -> Vec<PathBuf> {
    static PATH: std::sync::OnceLock<Vec<PathBuf>> = std::sync::OnceLock::new();
    PATH.get_or_init(|| {
        use std::io::Read;
        use std::process::{Command, Stdio};
        let shell = std::env::var_os("SHELL").filter(|s| !s.is_empty()).unwrap_or_else(|| "/bin/zsh".into());
        let script = format!("echo {PATH_MARK}; printenv PATH; echo {PATH_MARK}");
        let Ok(mut child) = Command::new(shell)
            .args(["-i", "-l", "-c", &script])
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .spawn()
        else {
            return Vec::new();
        };
        let Some(mut out) = child.stdout.take() else { return Vec::new() };
        let (tx, rx) = std::sync::mpsc::channel();
        std::thread::spawn(move || {
            let mut got = Vec::new();
            let mut buf = [0u8; 4096];
            while let Ok(n) = out.read(&mut buf) {
                if n == 0 {
                    break;
                }
                got.extend_from_slice(&buf[..n]);
                if String::from_utf8_lossy(&got).matches(PATH_MARK).count() >= 2 {
                    break;
                }
            }
            let _ = tx.send(got);
        });
        let got = rx.recv_timeout(std::time::Duration::from_secs(5)).unwrap_or_default();
        let _ = child.kill();
        let _ = child.wait();
        path_between_marks(&String::from_utf8_lossy(&got))
    })
    .clone()
}

/// The folders of the PATH `shell_path`'s shell printed between its marks, in order; empty without both marks.
fn path_between_marks(out: &str) -> Vec<PathBuf> {
    let mut parts = out.split(PATH_MARK);
    let (Some(_), Some(between), Some(_)) = (parts.next(), parts.next(), parts.next()) else { return Vec::new() };
    let mut dirs: Vec<PathBuf> = Vec::new();
    for d in between.trim().split(':').map(str::trim).filter(|d| d.starts_with('/')) {
        let d = PathBuf::from(d);
        if !dirs.contains(&d) {
            dirs.push(d);
        }
    }
    dirs
}

fn file_name(p: &Path) -> String {
    p.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default()
}

fn children(dir: &Path) -> Vec<PathBuf> {
    let mut out: Vec<PathBuf> =
        fs::read_dir(dir).map(|r| r.flatten().map(|e| e.path()).filter(|p| p.is_dir()).collect()).unwrap_or_default();
    out.sort();
    out
}

/// A TeX Live folder's year folders, newest first ("2025" before "2023").
fn years(dir: &Path) -> Vec<PathBuf> {
    let mut found: Vec<(u32, PathBuf)> = children(dir)
        .into_iter()
        .filter_map(|p| {
            let n = file_name(&p);
            (n.len() == 4).then(|| n.parse::<u32>().ok()).flatten().map(|y| (y, p))
        })
        .collect();
    found.sort_by_key(|f| std::cmp::Reverse(f.0));
    found.into_iter().map(|(_, p)| p).collect()
}

/// The TeX distribution to typeset with: the first folder of `Places::tex_dirs` with both `pdflatex` and `xelatex`.
pub fn find_tex(places: &Places) -> Option<Tex> {
    let os = places.os();
    places.tex_dirs().into_iter().find_map(|bin| {
        if !bin.join(os.exe("pdflatex")).is_file() || !bin.join(os.exe("xelatex")).is_file() {
            return None;
        }
        let miktex = ["initexmf", "miktex-pdftex", "miktex"].iter().any(|n| bin.join(os.exe(n)).is_file());
        let (distro, name) =
            if miktex { (Distro::MiKTeX, "MiKTeX".to_string()) } else { (Distro::TexLive, texlive_name(&bin)) };
        Some(Tex { bin, distro, name, os, path: places.path.clone() })
    })
}

/// "TeX Live 2025": the year from `release-texlive.txt` at the top of the installation (two folders above `bin/<platform>`,
/// past a link such as `/Library/TeX/texbin`), else from a `texlive/<year>` folder in its path; "TeX Live" without one.
fn texlive_name(bin: &Path) -> String {
    let real = fs::canonicalize(bin).unwrap_or_else(|_| bin.to_path_buf());
    let year_in = |text: &str| -> Option<String> {
        text.split(|c: char| !c.is_ascii_digit()).find(|w| w.len() == 4 && w.starts_with("20")).map(str::to_string)
    };
    let from_release = real
        .ancestors()
        .nth(2)
        .and_then(|top| fs::read_to_string(top.join("release-texlive.txt")).ok())
        .and_then(|t| t.lines().next().and_then(year_in));
    let from_path = || {
        let parts: Vec<String> = real.components().map(|c| c.as_os_str().to_string_lossy().into_owned()).collect();
        parts.windows(2).find_map(|w| {
            (w[0].eq_ignore_ascii_case("texlive") && w[1].len() == 4 && w[1].chars().all(|c| c.is_ascii_digit()))
                .then(|| w[1].clone())
        })
    };
    match from_release.or_else(from_path) {
        Some(year) => format!("TeX Live {year}"),
        None => "TeX Live".to_string(),
    }
}

/// The installed Typst: the first `typst` program of `Places::typst_files`.
pub fn find_typst(places: &Places) -> Option<PathBuf> {
    places.typst_files().into_iter().find(|p| p.is_file())
}

/// Which TeX engine sets a LaTeX document with an installed distribution.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Program {
    PdfLaTeX,
    XeLaTeX,
    LuaLaTeX,
}

impl Program {
    /// The program's name in the distribution's folder.
    pub fn command(self) -> &'static str {
        match self {
            Program::PdfLaTeX => "pdflatex",
            Program::XeLaTeX => "xelatex",
            Program::LuaLaTeX => "lualatex",
        }
    }

    pub fn label(self) -> &'static str {
        match self {
            Program::PdfLaTeX => "pdfLaTeX",
            Program::XeLaTeX => "XeLaTeX",
            Program::LuaLaTeX => "LuaLaTeX",
        }
    }
}

/// The engine a document asks for, from its main file and the project's own classes and packages (`sources`, by name,
/// as written):
///
/// 1. a `% !TEX program = xelatex` line at the top of the main file (TeXShop's, TeXstudio's and Overleaf's way of
///    naming it; also `TS-program`);
/// 2. LuaLaTeX for LuaTeX-only packages (`luatexja`, `luacode`, `\directlua`);
/// 3. pdfLaTeX for the CJK package, which only pdfLaTeX runs;
/// 4. XeLaTeX for what needs a Unicode engine: `fontspec`, `xeCJK`, `ctex` and its classes, `unicode-math`,
///    `polyglossia`, a `\set…font`, or text in a script past Latin (Chinese, Greek, Cyrillic …) anywhere in them;
/// 5. otherwise pdfLaTeX, which templates written for it (most journals' and conferences') are made for.
pub fn program_for(main: &str, sources: &[(&str, &str)]) -> Program {
    let main_text = sources.iter().find(|(n, _)| *n == main).map_or("", |(_, t)| t);
    for line in main_text.lines().take(30) {
        let l = line.trim_start();
        let Some(rest) = l.strip_prefix('%') else { continue };
        let rest = rest.trim_start();
        let Some(rest) =
            rest.strip_prefix("!TEX").or_else(|| rest.strip_prefix("!TeX")).or_else(|| rest.strip_prefix("!tex"))
        else {
            continue;
        };
        let rest = rest.trim_start();
        let lower = rest.to_ascii_lowercase();
        let Some(value) = lower
            .strip_prefix("ts-program")
            .or_else(|| lower.strip_prefix("program"))
            .and_then(|r| r.trim_start().strip_prefix('='))
        else {
            continue;
        };
        match value.trim() {
            "xelatex" | "xetex" => return Program::XeLaTeX,
            "lualatex" | "luatex" | "lualatexmk" => return Program::LuaLaTeX,
            "pdflatex" | "pdftex" | "latex" => return Program::PdfLaTeX,
            _ => {}
        }
    }
    let code: Vec<String> = sources.iter().map(|(_, t)| uncommented(t)).collect();
    let has = |words: &[&str]| code.iter().any(|t| words.iter().any(|w| t.contains(w)));
    if has(&["luatexja", "luacode", "\\directlua", "{ltjs", "{ltjarticle", "{ltjbook"]) {
        return Program::LuaLaTeX;
    }
    if has(&["{CJKutf8}", "{CJK}", ",CJKutf8}", "{CJKutf8,"]) {
        return Program::PdfLaTeX;
    }
    if has(&[
        "fontspec",
        "xeCJK",
        "{ctex",
        ",ctex",
        "]{ctex",
        "unicode-math",
        "polyglossia",
        "xunicode",
        "xltxtra",
        "mathspec",
        "\\setmainfont",
        "\\setsansfont",
        "\\setmonofont",
        "\\setCJK",
        "\\setmathfont",
    ]) {
        return Program::XeLaTeX;
    }
    // a file named in Chinese (\input{章节/第一章}) says nothing of the text
    if code.iter().any(|t| without_paths(t).chars().any(past_latin)) {
        return Program::XeLaTeX;
    }
    Program::PdfLaTeX
}

/// A character pdfLaTeX's default encodings have no glyph for: past Latin and IPA, outside the punctuation, currency
/// and letter-like symbols its text commands cover.
fn past_latin(c: char) -> bool {
    let n = c as u32;
    n >= 0x0370 && !(0x2000..=0x214F).contains(&n) && c != '\u{FEFF}'
}

/// A LaTeX source without the files it names: the argument of each command that reads a file by name.
fn without_paths(text: &str) -> String {
    const READS: [&str; 12] = [
        "\\input",
        "\\include",
        "\\includeonly",
        "\\InputIfFileExists",
        "\\subfile",
        "\\bibliography",
        "\\addbibresource",
        "\\includegraphics",
        "\\includepdf",
        "\\lstinputlisting",
        "\\inputminted",
        "\\import",
    ];
    let mut out = String::with_capacity(text.len());
    let mut rest = text;
    while let Some(at) = rest.find('\\') {
        out.push_str(&rest[..at]);
        let after = &rest[at..];
        let name_len = 1 + after[1..].find(|c: char| !c.is_ascii_alphabetic()).unwrap_or(after.len() - 1);
        let name = &after[..name_len];
        out.push_str(name);
        rest = &after[name_len..];
        if READS.contains(&name) {
            // a starred form, an optional argument, then up to two arguments in braces (\import{dir}{file})
            let mut r = rest.trim_start().strip_prefix('*').unwrap_or(rest.trim_start());
            for _ in 0..2 {
                let t = r.trim_start();
                if let Some(o) = t.strip_prefix('[') {
                    r = o.find(']').map_or(t, |e| &o[e + 1..]);
                }
                let t = r.trim_start();
                let Some(b) = t.strip_prefix('{') else { break };
                let Some(e) = b.find('}') else { break };
                r = &b[e + 1..];
                if name != "\\import" {
                    break;
                }
            }
            rest = r;
        }
    }
    out.push_str(rest);
    out
}

/// A LaTeX source without its comments (a `%` not escaped, to the end of its line).
fn uncommented(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    for line in text.lines() {
        let b = line.as_bytes();
        let cut = (0..b.len()).find(|&i| b[i] == b'%' && (i == 0 || b[i - 1] != b'\\'));
        out.push_str(&line[..cut.unwrap_or(line.len())]);
        out.push('\n');
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("dotany-academic-installed-{name}-{}", std::process::id()));
        let _ = fs::remove_dir_all(&d);
        fs::create_dir_all(&d).unwrap();
        d
    }

    fn programs(dir: &Path, os: Os, names: &[&str]) {
        fs::create_dir_all(dir).unwrap();
        for n in names {
            fs::write(dir.join(os.exe(n)), "").unwrap();
        }
    }

    fn windows(root: &Path) -> Places {
        Places {
            os: Some(Os::Windows),
            path: Vec::new(),
            root: root.join("C"),
            home: Some(root.join("C/People/me")),
            appdata: Some(root.join("C/People/me/AppData/Roaming")),
            local_appdata: Some(root.join("C/People/me/AppData/Local")),
            program_data: Some(root.join("C/ProgramData")),
            program_files: vec![root.join("C/Program Files"), root.join("C/Program Files (x86)")],
        }
    }

    fn mac(root: &Path) -> Places {
        Places {
            os: Some(Os::Mac),
            path: vec![PathBuf::from("/usr/bin")],
            root: root.to_path_buf(),
            home: Some(root.join("Users/me")),
            ..Places::default()
        }
    }

    const TEX: &[&str] = &["pdflatex", "xelatex", "lualatex", "bibtex", "biber"];

    #[test]
    fn nothing_installed_finds_nothing() {
        let root = temp("none");
        assert_eq!(find_tex(&windows(&root)), None);
        assert_eq!(find_typst(&windows(&root)), None);
        assert_eq!(find_tex(&mac(&root)), None);
        assert_eq!(find_typst(&mac(&root)), None);
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn the_newest_tex_live_year_is_taken_on_windows() {
        let root = temp("tl-win");
        let p = windows(&root);
        programs(&root.join("C/texlive/2023/bin/windows"), Os::Windows, TEX);
        programs(&root.join("C/texlive/2025/bin/windows"), Os::Windows, TEX);
        fs::write(root.join("C/texlive/2025/release-texlive.txt"), "TeX Live (https://tug.org/texlive) version 2025\n")
            .unwrap();
        let tex = find_tex(&p).unwrap();
        assert_eq!(tex.bin, root.join("C/texlive/2025/bin/windows"));
        assert_eq!(tex.distro, Distro::TexLive);
        assert_eq!(tex.name, "TeX Live 2025");
        assert_eq!(tex.program("biber"), root.join("C/texlive/2025/bin/windows/biber.exe"));
        assert_eq!(tex.manager(), "tlmgr");
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn an_older_tex_live_is_found_in_win32_and_named_by_its_folder() {
        let root = temp("tl-2019");
        programs(&root.join("C/texlive/2019/bin/win32"), Os::Windows, TEX);
        let tex = find_tex(&windows(&root)).unwrap();
        assert_eq!(tex.bin, root.join("C/texlive/2019/bin/win32"));
        assert_eq!(tex.name, "TeX Live 2019");
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn a_folder_without_xelatex_is_passed_over() {
        let root = temp("half");
        programs(&root.join("C/texlive/2025/bin/windows"), Os::Windows, &["pdflatex"]);
        assert_eq!(find_tex(&windows(&root)), None);
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn tinytex_and_miktex_are_found_where_their_installers_put_them_on_windows() {
        let root = temp("tiny-miktex");
        let p = windows(&root);
        let miktex = root.join("C/People/me/AppData/Local/Programs/MiKTeX/miktex/bin/x64");
        programs(&miktex, Os::Windows, &["pdflatex", "xelatex", "initexmf"]);
        let tex = find_tex(&p).unwrap();
        assert_eq!((tex.bin.clone(), tex.distro, tex.name.as_str()), (miktex, Distro::MiKTeX, "MiKTeX"));
        assert_eq!(tex.manager(), "MiKTeX Console");
        // TinyTeX is looked for before MiKTeX
        let tiny = root.join("C/People/me/AppData/Roaming/TinyTeX/bin/windows");
        programs(&tiny, Os::Windows, TEX);
        let tex = find_tex(&p).unwrap();
        assert_eq!((tex.bin, tex.distro), (tiny, Distro::TexLive));
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn tinytex_under_a_chinese_user_name_is_found_in_program_data() {
        let root = temp("tiny-programdata");
        let mut p = windows(&root);
        p.appdata = Some(root.join("C/People/张三/AppData/Roaming"));
        let tiny = root.join("C/ProgramData/TinyTeX/bin/windows");
        programs(&tiny, Os::Windows, TEX);
        let tex = find_tex(&p).unwrap();
        assert_eq!((tex.manager(), tex.bin, tex.distro), ("tlmgr", tiny, Distro::TexLive));
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn miktex_for_all_users_is_in_program_files() {
        let root = temp("miktex-all");
        let bin = root.join("C/Program Files/MiKTeX/miktex/bin/x64");
        programs(&bin, Os::Windows, &["pdflatex", "xelatex", "miktex-pdftex"]);
        let tex = find_tex(&windows(&root)).unwrap();
        assert_eq!((tex.bin, tex.distro), (bin, Distro::MiKTeX));
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn the_path_comes_before_the_default_places() {
        let root = temp("path-first");
        let mut p = windows(&root);
        programs(&root.join("C/texlive/2025/bin/windows"), Os::Windows, TEX);
        let mine = root.join("D/tex/bin");
        programs(&mine, Os::Windows, &["pdflatex", "xelatex", "miktex"]);
        p.path = vec![root.join("D/nothing"), mine.clone()];
        let tex = find_tex(&p).unwrap();
        assert_eq!((tex.bin, tex.distro), (mine, Distro::MiKTeX));
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn a_biber_ahead_of_the_distribution_on_the_path_is_the_one_run() {
        let root = temp("helper");
        let mut p = mac(&root);
        let texbin = root.join("Library/TeX/texbin");
        programs(&texbin, Os::Mac, TEX);
        let mine = root.join("Users/me/bin");
        programs(&mine, Os::Mac, &["biber"]);
        let later = root.join("opt/other/bin");
        programs(&later, Os::Mac, &["bibtex"]);
        p.path = vec![mine.clone(), texbin.clone(), later];
        let tex = find_tex(&p).unwrap();
        assert_eq!(tex.bin, texbin);
        assert_eq!(tex.helper("biber"), mine.join("biber"));
        // one after the distribution's folder isn't taken
        assert_eq!(tex.helper("bibtex"), texbin.join("bibtex"));
        // nor one ahead when the distribution was found outside the PATH
        p.path = vec![mine.clone()];
        let tex = find_tex(&p).unwrap();
        assert_eq!(tex.helper("biber"), texbin.join("biber"));
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn the_login_shells_path_is_read_between_its_marks() {
        let out = format!(
            "Welcome!\n{PATH_MARK}\n/opt/me/bin:/opt/homebrew/bin::/opt/me/bin:/Library/TeX/texbin\n{PATH_MARK}\n"
        );
        assert_eq!(
            path_between_marks(&out),
            ["/opt/me/bin", "/opt/homebrew/bin", "/Library/TeX/texbin"].map(PathBuf::from).to_vec()
        );
        assert!(path_between_marks(&format!("{PATH_MARK}\n/usr/bin")).is_empty());
        assert!(path_between_marks("").is_empty());
    }

    #[test]
    fn tex_live_mactex_and_tinytex_are_found_on_macos() {
        let root = temp("mac-tex");
        let p = mac(&root);
        let tiny = root.join("Users/me/.TinyTeX/bin/universal-darwin");
        programs(&tiny, Os::Mac, TEX);
        assert_eq!(find_tex(&p).unwrap().bin, tiny);
        let tiny_lib = root.join("Users/me/Library/TinyTeX/bin/universal-darwin");
        programs(&tiny_lib, Os::Mac, TEX);
        assert_eq!(find_tex(&p).unwrap().bin, tiny_lib);
        let year = root.join("usr/local/texlive/2024/bin/universal-darwin");
        programs(&year, Os::Mac, TEX);
        let tex = find_tex(&p).unwrap();
        assert_eq!((tex.bin, tex.name.as_str()), (year, "TeX Live 2024"));
        let texbin = root.join("Library/TeX/texbin");
        programs(&texbin, Os::Mac, TEX);
        let tex = find_tex(&p).unwrap();
        assert_eq!((tex.bin.clone(), tex.distro), (texbin, Distro::TexLive));
        assert_eq!(tex.program("pdflatex"), root.join("Library/TeX/texbin/pdflatex"));
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn typst_is_found_where_windows_installers_put_it() {
        let root = temp("typst-win");
        let mut p = windows(&root);
        let winget = root.join("C/People/me/AppData/Local/Microsoft/WinGet/Packages/Typst.Typst_Microsoft.Winget.Source_8wekyb3d8bbwe/typst-x86_64-pc-windows-msvc");
        programs(&winget, Os::Windows, &["typst"]);
        assert_eq!(find_typst(&p), Some(winget.join("typst.exe")));
        let scoop = root.join("C/People/me/scoop/shims");
        programs(&scoop, Os::Windows, &["typst"]);
        assert_eq!(find_typst(&p), Some(scoop.join("typst.exe")));
        let cargo = root.join("C/People/me/.cargo/bin");
        programs(&cargo, Os::Windows, &["typst"]);
        assert_eq!(find_typst(&p), Some(cargo.join("typst.exe")));
        let on_path = root.join("E/tools");
        programs(&on_path, Os::Windows, &["typst"]);
        p.path = vec![on_path.clone()];
        assert_eq!(find_typst(&p), Some(on_path.join("typst.exe")));
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn typst_is_found_where_homebrew_puts_it_on_macos() {
        let root = temp("typst-mac");
        let p = mac(&root);
        let intel = root.join("usr/local/bin");
        programs(&intel, Os::Mac, &["typst"]);
        assert_eq!(find_typst(&p), Some(intel.join("typst")));
        let arm = root.join("opt/homebrew/bin");
        programs(&arm, Os::Mac, &["typst"]);
        assert_eq!(find_typst(&p), Some(arm.join("typst")));
        let _ = fs::remove_dir_all(&root);
    }

    #[test]
    fn the_engine_follows_what_the_document_asks_for() {
        let one = |text: &str| program_for("main.tex", &[("main.tex", text)]);
        assert_eq!(
            one("\\documentclass{IEEEtran}\\usepackage{times}\\begin{document}Hi\\end{document}"),
            Program::PdfLaTeX
        );
        assert_eq!(one("\\documentclass{article}\\usepackage{fontspec}\\setmainfont{Arial}"), Program::XeLaTeX);
        assert_eq!(one("\\documentclass[UTF8]{ctexart}\\begin{document}\\end{document}"), Program::XeLaTeX);
        assert_eq!(one("\\documentclass{article}\\begin{document}中文\\end{document}"), Program::XeLaTeX);
        // files named in Chinese are no Chinese text
        let named = "\\documentclass{article}\\begin{document}\\input{章节/第一章}\\includegraphics[width=2cm]{图片/图.png}\\bibliography{参考文献}\\end{document}";
        assert_eq!(one(named), Program::PdfLaTeX);
        assert_eq!(one("\\documentclass{article}\\begin{document}Ελληνικά\\end{document}"), Program::XeLaTeX);
        // accents, dashes and curly quotes are pdfLaTeX's own
        assert_eq!(one("\\documentclass{article}\\begin{document}Café — “x”\\end{document}"), Program::PdfLaTeX);
        assert_eq!(
            one("\\documentclass{article}\\usepackage{CJKutf8}\\begin{document}中文\\end{document}"),
            Program::PdfLaTeX
        );
        assert_eq!(one("\\documentclass{ltjsarticle}\\begin{document}日本語\\end{document}"), Program::LuaLaTeX);
        // a commented line doesn't count; the magic line does
        assert_eq!(one("%\\usepackage{fontspec}\n\\documentclass{article}"), Program::PdfLaTeX);
        assert_eq!(one("% !TEX program = xelatex\n\\documentclass{article}"), Program::XeLaTeX);
        assert_eq!(
            one("% !TeX TS-program = pdflatex\n\\documentclass{article}\\usepackage{fontspec}"),
            Program::PdfLaTeX
        );
        assert_eq!(one("%!TEX program=lualatex\n\\documentclass{article}"), Program::LuaLaTeX);
    }

    #[test]
    fn a_class_of_the_project_counts_too() {
        let main = "\\documentclass{thesis}\\begin{document}\\end{document}";
        let cls = "\\NeedsTeXFormat{LaTeX2e}\\RequirePackage{xeCJK}";
        assert_eq!(program_for("main.tex", &[("main.tex", main), ("thesis.cls", cls)]), Program::XeLaTeX);
        assert_eq!(program_for("main.tex", &[("main.tex", main)]), Program::PdfLaTeX);
    }
}
