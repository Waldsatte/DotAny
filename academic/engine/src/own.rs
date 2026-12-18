//! Setting LaTeX with a TeX distribution installed on the computer (TeX Live, MiKTeX, TinyTeX) instead of Tectonic.
//!
//! The document is set by the engine it is written for (`installed::program_for`): pdfLaTeX, XeLaTeX or LuaLaTeX, with
//! the distribution's own packages and fonts and nothing fetched from the network. MiKTeX is run with its installer
//! turned off, so a missing package stops the run instead of opening a dialog or downloading it; the answer then names
//! the package and the program it is installed with.
//!
//! Passes are made here, as Tectonic makes them for the kit: on a project's first run (and for a saved PDF) TeX runs
//! until what it writes down settles, with BibTeX when the .aux names a bibliography database and biber when TeX wrote a
//! .bcf; after that one pass, and the bibliography program again only when its input changed. TeX is run with
//! `-file-line-error`, and its log is read into the lines Tectonic writes ("error: file:line: message", "warning:
//! file:line: Overfull …"), so the rest of the engine reads both the same way.

use crate::installed::{Program, Tex};
use std::collections::hash_map::DefaultHasher;
use std::fs;
use std::hash::{Hash, Hasher};
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

/// In front of the main file for the preview, which is never kept: an uncompressed PDF, as for Tectonic (pdfTeX by its
/// own settings, XeTeX through the driver). Each part does nothing in an engine without it.
pub const PREVIEW: &str = "\\ifdefined\\pdfcompresslevel\\pdfcompresslevel=0 \\pdfobjcompresslevel=0 \\fi\
\\ifdefined\\XeTeXversion\\ifdefined\\AddToHook\\AddToHook{shipout/firstpage}{\\special{dvipdfmx:config z 0}}\\fi\\fi";

/// The main file as an installed TeX gets it: as written, with the preview's line in front on its first line (so
/// every line keeps its number) and no byte order mark.
pub fn main_text(text: &str, final_copy: bool) -> String {
    let text = text.strip_prefix('\u{FEFF}').unwrap_or(text);
    if final_copy { text.to_string() } else { format!("{PREVIEW}{text}") }
}

/// The main file as it was written, without what `main_text` put in front.
pub fn as_written(text: &str) -> &str {
    text.strip_prefix(PREVIEW).unwrap_or(text)
}

/// Files a distribution's packages are made of: a missing one is installed with the distribution's package manager.
const PACKAGE_FILES: [&str; 13] =
    ["sty", "cls", "clo", "def", "cfg", "fd", "ldf", "bbx", "cbx", "lbx", "dbx", "bst", "tfm"];

/// The file a run stopped for want of, when it is a package's file the project doesn't have itself.
pub fn uninstalled(text: &str, names: &[String]) -> Option<String> {
    let own = |file: &str| names.iter().any(|n| n == file || n.rsplit('/').next() == Some(file));
    let missing = crate::logs::not_found(text)
        // BibTeX: "I couldn't open style file plainnat.bst"
        .or_else(|| text.split_once("I couldn't open style file ").map(|(_, r)| word(r)))
        // "Font \OT1/cmr/m/n/10=ecrm1000 at 10pt not loadable: Metric (TFM) file not found"
        .or_else(|| {
            text.lines().find(|l| l.contains("Metric (TFM) file not found")).and_then(|l| {
                let font = l.split_once('=')?.1.split([' ', ':']).next()?;
                (!font.is_empty()).then(|| format!("{font}.tfm"))
            })
        })?;
    let ext = missing.rsplit_once('.').map(|(_, e)| e.to_ascii_lowercase()).unwrap_or_default();
    (PACKAGE_FILES.contains(&ext.as_str()) && !own(&missing)).then_some(missing)
}

/// The package of the distribution's that holds `file` (a missing `ctexart.cls`, a program such as `biber`, a font
/// such as `FandolSong-Regular`), to name in place of the file: TeX Live's package manager installs a package by its
/// name (`tlmgr install ctex`) and refuses a file's (`ctexart.cls`: "package not present in repository"). It is read
/// from the copy of the package repository's list that tlmgr keeps beside the installation once it has been used
/// (`tlpkg/texlive.tlpdb.main.*`, every package with its files), with nothing fetched. Fandol, the fonts xeCJK and
/// ctex fall back to when no Chinese font is set, is the `fandol` package in every distribution. `None` when the
/// list isn't there or doesn't have the file.
pub fn package_of(tex: &Tex, file: &str) -> Option<String> {
    if file.starts_with("Fandol") {
        return Some("fandol".into());
    }
    if tex.distro != crate::installed::Distro::TexLive {
        return None;
    }
    let bin = fs::canonicalize(&tex.bin).unwrap_or_else(|_| tex.bin.clone());
    let tlpkg = bin.ancestors().nth(2)?.join("tlpkg");
    let newest = fs::read_dir(&tlpkg)
        .ok()?
        .flatten()
        .filter(|e| e.file_name().to_string_lossy().starts_with("texlive.tlpdb.main."))
        .max_by_key(|e| e.metadata().and_then(|m| m.modified()).ok())?;
    package_in(&read_text(&newest.path()), file)
}

/// The package of a tlpdb (`name <package>` followed by its files, each on a line of its own that starts with a space)
/// with a file named `file`: a package's file by its name, a program as `bin/<platform>/<name>[.exe]`, a font as
/// `<name>.otf` (`.ttf`, `.pfb`). A program's package for one platform (`biber.windows`) is named as the package
/// tlmgr installs it with (`biber`).
pub fn package_in(tlpdb: &str, file: &str) -> Option<String> {
    let has_ext = file.rsplit_once('.').is_some_and(|(_, e)| (1..=4).contains(&e.len()));
    let mut wanted: Vec<String> = vec![file.to_string()];
    if !has_ext {
        wanted.extend([".exe", ".otf", ".ttf", ".pfb"].iter().map(|e| format!("{file}{e}")));
    }
    let mut name = "";
    let mut found: Option<&str> = None;
    for line in tlpdb.lines() {
        if let Some(n) = line.strip_prefix("name ") {
            name = n.trim();
        } else if let Some(path) = line.strip_prefix(' ') {
            if name.starts_with("00texlive") {
                continue;
            }
            let path = path.split(' ').next().unwrap_or("");
            let base = path.rsplit('/').next().unwrap_or(path);
            let program = !has_ext && path.contains("bin/");
            if wanted.iter().any(|w| w.eq_ignore_ascii_case(base))
                && (has_ext || program || !base.eq_ignore_ascii_case(file))
            {
                found = Some(name);
                break;
            }
        }
    }
    let found = found?;
    // a platform's part of a program (biber.windows) is installed with the program's own package
    if let Some((stem, _)) = found.rsplit_once('.') {
        if tlpdb.lines().any(|l| l.strip_prefix("name ").is_some_and(|n| n.trim() == stem)) {
            return Some(stem.to_string());
        }
    }
    Some(found.to_string())
}

fn word(s: &str) -> String {
    s.split_whitespace().next().unwrap_or("").to_string()
}

/// A file name as TeX printed it, as the project names it: `./chapters/a.tex` from the main file's folder `thesis`
/// is `thesis/chapters/a.tex`; a path in the project's folder loses the folder. Others are left as they are.
fn project_name(file: &str, folder: &str, root: &str) -> String {
    let f = file.trim().trim_matches('"').replace('\\', "/");
    let root = format!("{}/", root.replace('\\', "/").trim_end_matches('/'));
    let rel = if f.len() >= root.len() && f[..root.len()].eq_ignore_ascii_case(&root) {
        f[root.len()..].to_string()
    } else if f.starts_with('/') || f.get(1..3) == Some(":/") {
        return f;
    } else if folder.is_empty() {
        f
    } else {
        format!("{folder}/{f}")
    };
    let mut parts: Vec<&str> = Vec::new();
    for p in rel.split('/') {
        match p {
            "" | "." => {}
            ".." => {
                parts.pop();
            }
            p => parts.push(p),
        }
    }
    parts.join("/")
}

/// "./main.tex:12: Undefined control sequence.": the file, the line and the message, for a line TeX wrote with
/// `-file-line-error`.
fn file_line(line: &str) -> Option<(&str, u32, &str)> {
    let mut at = 0;
    while let Some(k) = line[at..].find(": ") {
        let end = at + k;
        let head = &line[..end];
        if let Some(colon) = head.rfind(':') {
            let file = &head[..colon];
            if let Ok(n) = head[colon + 1..].parse::<u32>() {
                let named = file.rsplit('/').next().is_some_and(|f| {
                    f.rsplit_once('.').is_some_and(|(s, e)| {
                        !s.is_empty() && (1..=4).contains(&e.len()) && e.chars().all(|c| c.is_ascii_alphanumeric())
                    })
                });
                return (named && !file.is_empty()).then_some((file, n, &line[end + 2..]));
            }
        }
        at = end + 2;
    }
    None
}

/// TeX's log read into Tectonic's lines, ahead of the log itself: "error: <file>:<line>: <message>" for each error,
/// "warning: <file>:<line>: Overfull \hbox (…) in paragraph at lines a--b" for each overfull line (its file found by
/// following the parentheses TeX writes around each file it reads). The log's "!  ==> Fatal error occurred" line, which
/// pdfTeX adds after every error, is left out.
pub fn read_log(log: &str, folder: &str, root: &str) -> String {
    let mut found = String::new();
    let mut files: Vec<Option<String>> = Vec::new();
    for line in log.lines() {
        if let Some((file, n, message)) = file_line(line) {
            found.push_str(&format!("error: {}:{n}: {message}\n", project_name(file, folder, root)));
            continue;
        }
        if line.starts_with("Overfull \\hbox") {
            if let Some(Some(file)) = files.iter().rev().find(|f| f.is_some()) {
                let at = line
                    .split_once("at lines ")
                    .and_then(|(_, r)| r.split("--").next()?.trim().parse::<u32>().ok())
                    .or_else(|| line.split_once("detected at line ").and_then(|(_, r)| word(r).parse().ok()))
                    .unwrap_or(0);
                found.push_str(&format!("warning: {file}:{at}: {line}\n"));
            }
        }
        let chars: Vec<char> = line.chars().collect();
        let mut i = 0;
        while i < chars.len() {
            match chars[i] {
                '(' => {
                    let mut j = i + 1;
                    let quoted = chars.get(j) == Some(&'"');
                    if quoted {
                        j += 1;
                    }
                    let start = j;
                    while j < chars.len() && !matches!(chars[j], '(' | ')') && (quoted || !chars[j].is_whitespace()) {
                        if quoted && chars[j] == '"' {
                            break;
                        }
                        j += 1;
                    }
                    let token: String = chars[start..j].iter().collect();
                    let is_file = token.contains('.')
                        && (token.starts_with("./")
                            || token.starts_with('/')
                            || token.get(1..3) == Some(":/")
                            || token.get(1..3) == Some(":\\")
                            || token.starts_with(|c: char| c.is_alphanumeric()));
                    files.push(is_file.then(|| project_name(&token, folder, root)));
                    i = if quoted && chars.get(j) == Some(&'"') { j + 1 } else { j };
                }
                ')' => {
                    files.pop();
                    i += 1;
                }
                _ => i += 1,
            }
        }
    }
    let kept: Vec<&str> = log.lines().filter(|l| !l.starts_with("!  ==>")).collect();
    format!("{found}{}", kept.join("\n"))
}

/// The SyncTeX map with the project's names for its files: TeX names each by the path it opened it by, from the run's
/// folder (`C:/…/p-1/thesis/./chapters/a.tex`, `./a.tex`).
pub fn synctex_names(map: &str, folder: &str, root: &str) -> String {
    let mut out = String::with_capacity(map.len());
    for line in map.split_inclusive('\n') {
        if let Some(rest) = line.strip_prefix("Input:") {
            if let Some((n, path)) = rest.split_once(':') {
                let end = if path.ends_with("\r\n") {
                    "\r\n"
                } else if path.ends_with('\n') {
                    "\n"
                } else {
                    ""
                };
                let path = &path[..path.len() - end.len()];
                out.push_str(&format!("Input:{n}:{}{end}", project_name(path, folder, root)));
                continue;
            }
        }
        out.push_str(line);
    }
    out
}

/// The SyncTeX map's bytes as text. TeX Live's TeX on Windows writes each file's full path in the system's ANSI code
/// page, not UTF-8 (a run folder under a Chinese user name, `章节/第一章.tex`, comes out in GBK), so a line that isn't
/// UTF-8 is read with `ansi`; the rest of the map is ASCII.
pub fn synctex_text(bytes: &[u8], ansi: impl Fn(&[u8]) -> String) -> String {
    if let Ok(s) = std::str::from_utf8(bytes) {
        return s.to_string();
    }
    let mut out = String::with_capacity(bytes.len());
    for line in bytes.split_inclusive(|b| *b == b'\n') {
        match std::str::from_utf8(line) {
            Ok(s) => out.push_str(s),
            Err(_) => out.push_str(&ansi(line)),
        }
    }
    out
}

/// Bytes in the system's ANSI code page (GBK on a Chinese Windows) as text.
#[cfg(windows)]
pub fn system_ansi(bytes: &[u8]) -> String {
    use windows_sys::Win32::Globalization::{CP_ACP, MultiByteToWideChar};
    let Ok(len) = i32::try_from(bytes.len()) else { return String::from_utf8_lossy(bytes).into_owned() };
    if len == 0 {
        return String::new();
    }
    // SAFETY: the pointers and lengths are those of `bytes` and of `wide`, which is made as long as the first call says
    let n = unsafe { MultiByteToWideChar(CP_ACP, 0, bytes.as_ptr(), len, std::ptr::null_mut(), 0) };
    if n <= 0 {
        return String::from_utf8_lossy(bytes).into_owned();
    }
    let mut wide = vec![0u16; n as usize];
    let n = unsafe { MultiByteToWideChar(CP_ACP, 0, bytes.as_ptr(), len, wide.as_mut_ptr(), n) };
    String::from_utf16_lossy(&wide[..n.max(0) as usize])
}
#[cfg(not(windows))]
pub fn system_ansi(bytes: &[u8]) -> String {
    String::from_utf8_lossy(bytes).into_owned()
}

/// What a bibliography program reads, as one number: the control file TeX wrote for biber, or the .aux lines BibTeX
/// reads, and every .bib and .bst in the project. The program runs again only when it changed.
pub fn bib_input(dir: &Path, base: &Path, biber: bool) -> u64 {
    let mut h = DefaultHasher::new();
    if biber {
        fs::read(job_file(base, "bcf")).unwrap_or_default().hash(&mut h);
    } else {
        let mut all = Vec::new();
        crate::walk(dir, &mut all);
        all.sort();
        for p in &all {
            if p.extension().is_some_and(|e| e == "aux") {
                for l in read_text(p).lines() {
                    if l.starts_with("\\citation") || l.starts_with("\\bibdata") || l.starts_with("\\bibstyle") {
                        l.hash(&mut h);
                    }
                }
            }
        }
    }
    let mut all = Vec::new();
    crate::walk(dir, &mut all);
    all.sort();
    for p in all {
        if p.extension().is_some_and(|e| e.eq_ignore_ascii_case("bib") || e.eq_ignore_ascii_case("bst")) {
            p.hash(&mut h);
            fs::read(&p).unwrap_or_default().hash(&mut h);
        }
    }
    h.finish()
}

/// A file TeX wrote, as text: its bytes outside UTF-8 (a file name in another encoding, 8-bit output) don't lose the rest.
pub fn read_text(p: &Path) -> String {
    fs::read(p).map(|b| String::from_utf8_lossy(&b).into_owned()).unwrap_or_default()
}

/// A file of the job `base` (a path without the extension, which may hold dots itself): `base` + "." + `ext`.
pub fn job_file(base: &Path, ext: &str) -> PathBuf {
    let mut s = base.as_os_str().to_os_string();
    s.push(".");
    s.push(ext);
    s.into()
}

/// Which bibliography program the last TeX pass asks for: biber when it wrote a .bcf (biblatex), BibTeX when the .aux
/// names a database.
pub fn bib_program(base: &Path) -> Option<&'static str> {
    if job_file(base, "bcf").is_file() {
        return Some("biber");
    }
    let aux = read_text(&job_file(base, "aux"));
    aux.lines().any(|l| l.starts_with("\\bibdata{")).then_some("bibtex")
}

/// How to run the distribution's programs in a project's folder.
pub struct Runner<'a> {
    pub tex: &'a Tex,
    pub program: Program,
    /// the main file's folder, where everything is run
    pub cwd: PathBuf,
    /// the main file's name there
    pub file: String,
    /// folders of the project's own classes and styles, searched before the distribution's
    pub style_dirs: Vec<PathBuf>,
    pub temp: Option<PathBuf>,
    /// where biber unpacks itself (`PAR_GLOBAL_TMPDIR`): TeX Live's biber on Windows is a packed Perl program like
    /// the kit's, and stops the same way when the temporary folder won't take its files
    pub unpack: Option<PathBuf>,
}

/// One program's run: its exit code and what it printed.
pub struct Ran {
    pub code: i32,
    pub out: String,
}

impl Runner<'_> {
    fn command(&self, program: &Path) -> Command {
        let mut c = Command::new(program);
        c.current_dir(&self.cwd).stdin(Stdio::null());
        // the distribution's own programs first, for those TeX runs by name (repstopdf for an EPS picture), then the
        // PATH the distribution was found with (on macOS the login shell's, which a program started from the Finder
        // lacks: a biber put on it may itself need programs from there)
        let mut path = vec![self.tex.bin.clone()];
        let own = std::env::var_os("PATH").map(|p| std::env::split_paths(&p).collect::<Vec<_>>()).unwrap_or_default();
        for d in self.tex.path.iter().cloned().chain(own) {
            if !path.contains(&d) {
                path.push(d);
            }
        }
        if let Ok(p) = std::env::join_paths(path) {
            c.env("PATH", p);
        }
        if !self.style_dirs.is_empty() {
            // a trailing separator keeps the distribution's own folders after these
            let sep = if cfg!(windows) { ";" } else { ":" };
            let mut list = String::from(".");
            for d in &self.style_dirs {
                list.push_str(sep);
                list.push_str(&d.to_string_lossy());
            }
            list.push_str(sep);
            c.env("TEXINPUTS", &list).env("BSTINPUTS", &list);
        }
        if let Some(t) = &self.temp {
            c.env("TEMP", t).env("TMP", t).env("TMPDIR", t);
        }
        if let Some(u) = &self.unpack {
            c.env("PAR_GLOBAL_TMPDIR", u);
        }
        crate::hide_window(&mut c);
        c
    }

    fn output(mut c: Command) -> Result<Ran, String> {
        let o = c.output().map_err(|e| e.to_string())?;
        Ok(Ran {
            code: o.status.code().unwrap_or(-1),
            out: format!("{}{}", String::from_utf8_lossy(&o.stdout), String::from_utf8_lossy(&o.stderr)),
        })
    }

    /// The TeX program's path, or `Err` with its name when the distribution doesn't have it.
    pub fn tex_program(&self) -> Result<PathBuf, String> {
        let p = self.tex.program(self.program.command());
        if p.is_file() { Ok(p) } else { Err(self.program.command().to_string()) }
    }

    /// One TeX pass. `Err` when the program couldn't be started.
    pub fn tex_pass(&self, program: &Path) -> Result<Ran, String> {
        let mut c = self.command(program);
        c.args(["-interaction=nonstopmode", "-halt-on-error", "-file-line-error", "-synctex=1"]);
        // A document is set as soon as it is opened, so it may come from anywhere: \write18 is held to the
        // distribution's list of safe programs (repstopdf for an EPS picture) even where texmf.cnf or MiKTeX's settings
        // let it run any command.
        if self.tex.distro == crate::installed::Distro::MiKTeX {
            // MiKTeX installs a missing package as it is asked for, in a dialog or from the network
            c.args(["--restrict-write18", "--disable-installer"]);
            c.args(["--max-print-line=10000", "--error-line=254", "--half-error-line=238"]);
        } else {
            c.arg("-shell-restricted");
        }
        // TeX Live reads these from the environment: long lines unbroken, and the whole line where TeX stopped
        c.env("max_print_line", "10000").env("error_line", "254").env("half_error_line", "238");
        c.arg(&self.file);
        Self::output(c)
    }

    /// biber or BibTeX on the job, the one a terminal would run (`Tex::helper`). `Err(name)` when there is none.
    pub fn bib(&self, which: &str) -> Result<Ran, String> {
        let job = self.file.rsplit_once('.').map(|(s, _)| s).unwrap_or(&self.file).to_string();
        if which == "bibtex" && cfg!(windows) {
            if let Some(ran) = self.bibtex_ascii(&job) {
                return ran;
            }
        }
        self.bib_job(which, &job)
    }

    fn bib_job(&self, which: &str, job: &str) -> Result<Ran, String> {
        let p = self.tex.helper(which);
        if !p.is_file() {
            return Err(which.to_string());
        }
        let mut c = self.command(&p);
        c.arg(job);
        Self::output(c).map_err(|_| which.to_string())
    }

    /// BibTeX on a copy of the job's .aux with ASCII names only (`ascii_aux`), when the .aux names a file outside
    /// ASCII; its .bbl and .blg are then the job's. `None` when every name is ASCII.
    fn bibtex_ascii(&self, job: &str) -> Option<Result<Ran, String>> {
        let read = |name: &str| fs::read(self.cwd.join(name)).ok().map(|b| String::from_utf8_lossy(&b).into_owned());
        let (aux, copies) = ascii_aux(&read(&format!("{job}.aux"))?, &read)?;
        let made: Vec<PathBuf> = std::iter::once(self.cwd.join(format!("{BIBTEX_JOB}.aux")))
            .chain(copies.iter().map(|(alias, _)| self.cwd.join(alias)))
            .collect();
        let _ = fs::write(&made[0], aux);
        for (alias, original) in &copies {
            let _ = fs::copy(self.cwd.join(original), self.cwd.join(alias));
        }
        let ran = self.bib_job("bibtex", BIBTEX_JOB).map(|mut r| {
            for (alias, original) in &copies {
                r.out = r.out.replace(alias.as_str(), original);
            }
            r.out = r.out.replace(BIBTEX_JOB, job);
            r
        });
        for ext in ["bbl", "blg"] {
            let from = self.cwd.join(format!("{BIBTEX_JOB}.{ext}"));
            if fs::copy(&from, self.cwd.join(format!("{job}.{ext}"))).is_ok() {
                let _ = fs::remove_file(from);
            }
        }
        for p in made {
            let _ = fs::remove_file(p);
        }
        Some(ran)
    }
}

/// The job BibTeX is run on when the document's .aux names a file outside ASCII (`ascii_aux`).
pub const BIBTEX_JOB: &str = "dotany-bibtex";

/// What BibTeX reads, with ASCII file names only. TeX Live's BibTeX on Windows opens a file by its name's bytes in the
/// system's code page, while TeX writes the .aux in UTF-8: a database named `参考文献.bib` ("I couldn't open database
/// file") or a chapter `\include`d from `章节/第一章` ("I couldn't open auxiliary file", and its citations are lost
/// without an error) is never found. This is the .aux's `\citation`, `\bibdata` and `\bibstyle` lines with each
/// `\@input{x.aux}` read in its place (by `read`, from the run's folder), and each database or style named outside
/// ASCII given as a copy `dotany-bib-N.bib` (`.bst`): the text, and the copies to make as (copy, original). `None`
/// when every name is ASCII.
pub fn ascii_aux(aux: &str, read: &dyn Fn(&str) -> Option<String>) -> Option<(String, Vec<(String, String)>)> {
    fn gather(aux: &str, read: &dyn Fn(&str) -> Option<String>, depth: u32, out: &mut Vec<String>, odd: &mut bool) {
        for line in aux.lines().map(str::trim_end) {
            if let Some(name) = line.strip_prefix("\\@input{").and_then(|r| r.strip_suffix('}')) {
                *odd |= !name.is_ascii();
                if depth < 16 {
                    if let Some(text) = read(name) {
                        gather(&text, read, depth + 1, out, odd);
                    }
                }
            } else if line.starts_with("\\citation{")
                || line.starts_with("\\bibdata{")
                || line.starts_with("\\bibstyle{")
            {
                if !line.starts_with("\\citation{") {
                    *odd |= !line.is_ascii();
                }
                out.push(line.to_string());
            }
        }
    }
    let (mut lines, mut odd) = (Vec::new(), false);
    gather(aux, read, 0, &mut lines, &mut odd);
    if !odd {
        return None;
    }
    let mut copies: Vec<(String, String)> = Vec::new();
    for line in &mut lines {
        for (command, ext) in [("\\bibdata{", "bib"), ("\\bibstyle{", "bst")] {
            let Some(names) = line.strip_prefix(command).and_then(|r| r.strip_suffix('}')) else { continue };
            let names: Vec<String> = names
                .split(',')
                .map(|n| {
                    let n = n.trim();
                    if n.is_ascii() {
                        return n.to_string();
                    }
                    let file = if n.to_ascii_lowercase().ends_with(&format!(".{ext}")) {
                        n.to_string()
                    } else {
                        format!("{n}.{ext}")
                    };
                    let alias = format!("dotany-bib-{}", copies.len() + 1);
                    copies.push((format!("{alias}.{ext}"), file));
                    alias
                })
                .collect();
            *line = format!("{command}{}}}", names.join(","));
        }
    }
    let mut text = lines.join("\n");
    text.push('\n');
    Some((text, copies))
}

/// What a bibliography program's run that failed says, when it stops the document: biber's first "ERROR - …", BibTeX
/// missing a database. `None` for what TeX can go on without (BibTeX finding no \citation yet).
pub fn bib_failed(which: &str, ran: &Ran) -> Option<String> {
    if which == "biber" {
        if ran.code == 0 {
            return None;
        }
        let m = ran
            .out
            .lines()
            .find_map(|l| l.strip_prefix("ERROR - "))
            .or_else(|| ran.out.lines().map(str::trim).rfind(|l| !l.is_empty()))
            .unwrap_or("");
        return Some(format!("biber: {m}"));
    }
    ran.out
        .lines()
        .find(|l| {
            l.starts_with("I couldn't open database file")
                || l.starts_with("I couldn't open file name")
                || l.starts_with("I couldn't open auxiliary file")
        })
        .map(|l| format!("bibtex: {}", l.trim()))
}

/// Whether TeX's log asks for another pass.
pub fn asks_again(log: &str) -> bool {
    log.contains("Rerun to get")
        || log.contains("Label(s) may have changed")
        || log.contains("Please rerun LaTeX")
        || log.contains("rerunfilecheck Warning: File")
        || log.contains("Please (re)run")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_main_file_keeps_its_line_numbers_and_comes_back_as_written() {
        let t = main_text("\u{FEFF}% !TEX program = xelatex\n\\documentclass{article}", false);
        assert!(t.starts_with(PREVIEW));
        assert_eq!(t.lines().count(), 2);
        assert_eq!(as_written(&t), "% !TEX program = xelatex\n\\documentclass{article}");
        assert_eq!(main_text("\\documentclass{article}", true), "\\documentclass{article}");
    }

    #[test]
    fn errors_and_overfull_lines_are_read_as_tectonic_writes_them() {
        let log = "This is pdfTeX, Version 3.141592653-2.6-1.40.27 (TeX Live 2025)\n\
(./dotany-main.tex (c:/texlive/2025/texmf-dist/tex/latex/base/article.cls\n\
Document Class: article 2024/06/29 v1.4n Standard LaTeX document class\n\
(c:/texlive/2025/texmf-dist/tex/latex/base/size10.clo)) (./chapters/intro.tex\n\
Overfull \\hbox (12.5pt too wide) in paragraph at lines 7--9\n\
[]\\OT1/cmr/m/n/10 text\n\
) (hyperref) note (see the transcript)\n\
./chapters/model.tex:5: Undefined control sequence.\n\
l.5   I_D = \\fracc\n\
                    {a}{b}\n\
!  ==> Fatal error occurred, no output PDF file produced!\n";
        let out = read_log(log, "thesis", "E:/work/p-1");
        assert!(out.contains("error: thesis/chapters/model.tex:5: Undefined control sequence.\n"), "{out}");
        assert!(out.contains(
            "warning: thesis/chapters/intro.tex:7: Overfull \\hbox (12.5pt too wide) in paragraph at lines 7--9"
        ));
        assert!(!out.contains("Fatal error"));
        let names = vec!["thesis/chapters/model.tex".to_string(), "thesis/chapters/intro.tex".to_string()];
        let s = crate::logs::stopped(&out, &names);
        assert_eq!((s.file.as_str(), s.line), ("thesis/chapters/model.tex", 5));
        assert_eq!(s.message, "Undefined control sequence.");
        assert_eq!(s.context, "  I_D = \\fracc");
        let w = crate::logs::warnings(&out, "", &names);
        assert_eq!(w, vec![crate::logs::Warning::Wide { file: "thesis/chapters/intro.tex".into(), line: 7, pt: 12.5 }]);
    }

    #[test]
    fn an_error_in_a_bbl_is_one_in_the_notes() {
        let out = read_log("./main.bbl:26: Undefined control sequence.\nl.26 \\foo\n", "", "/w/p");
        assert!(crate::logs::stopped_in_notes(&out));
    }

    #[test]
    fn a_missing_package_is_one_to_install_and_a_missing_chapter_is_not() {
        let names = vec!["main.tex".to_string(), "mystyle.sty".to_string()];
        let log = "./main.tex:3: LaTeX Error: File `ctex.sty' not found.\n";
        assert_eq!(uninstalled(log, &names).as_deref(), Some("ctex.sty"));
        assert_eq!(uninstalled("./main.tex:9: LaTeX Error: File `chap2.tex' not found.\n", &names), None);
        assert_eq!(uninstalled("./main.tex:3: LaTeX Error: File `mystyle.sty' not found.\n", &names), None);
        assert_eq!(
            uninstalled("I couldn't open style file gbt7714-numerical.bst\n", &names).as_deref(),
            Some("gbt7714-numerical.bst")
        );
        let tfm = "./main.tex:4: Font \\T1/cmr/m/n/10=ecrm1000 at 10.0pt not loadable: Metric (TFM) file not found.";
        assert_eq!(uninstalled(tfm, &names).as_deref(), Some("ecrm1000.tfm"));
    }

    #[test]
    fn synctex_names_are_the_projects() {
        let map = "SyncTeX Version:1\nInput:1:E:/work/p-1/thesis/./dotany-main.tex\nInput:2:./chapters/a.tex\r\n\
                   Input:3:c:/texlive/2025/texmf-dist/tex/latex/base/article.cls\nOutput:pdf\n";
        let out = synctex_names(map, "thesis", "e:\\work\\p-1");
        assert!(out.contains("Input:1:thesis/dotany-main.tex\n"), "{out}");
        assert!(out.contains("Input:2:thesis/chapters/a.tex\r\n"));
        assert!(out.contains("Input:3:c:/texlive/2025/texmf-dist/tex/latex/base/article.cls\n"));
    }

    #[test]
    fn a_synctex_map_in_the_ansi_code_page_is_read() {
        let gbk = |b: &[u8]| encoding_rs::GBK.decode_without_bom_handling(b).0.into_owned();
        // as XeTeX on a Chinese Windows writes it: the folder 我的论文 and the file 章节/第一章.tex in GBK
        let mut map =
            b"SyncTeX Version:1\nInput:1:E:/T/\xce\xd2\xb5\xc4\xc2\xdb\xce\xc4/p-1/./dotany-main.tex\n".to_vec();
        map.extend_from_slice(
            b"Input:2:E:/T/\xce\xd2\xb5\xc4\xc2\xdb\xce\xc4/p-1/./\xd5\xc2\xbd\xda/\xb5\xda\xd2\xbb\xd5\xc2.tex\n",
        );
        map.extend_from_slice(b"Output:pdf\n");
        let text = synctex_text(&map, gbk);
        let out = synctex_names(&text, "", "E:\\T\\我的论文\\p-1");
        assert!(out.contains("Input:1:dotany-main.tex\n"), "{out}");
        assert!(out.contains("Input:2:章节/第一章.tex\n"), "{out}");
        assert!(out.ends_with("Output:pdf\n"));
        // a map in UTF-8 is read as it is
        assert_eq!(synctex_text("Input:1:./章节/a.tex\n".as_bytes(), gbk), "Input:1:./章节/a.tex\n");
    }

    #[test]
    fn bibtex_reads_ascii_names_for_a_chinese_database_and_chapter() {
        let aux = "\\relax \n\\@input{章节/第一章.aux}\n\\citation{a}\n\\bibstyle{plain}\n\\bibdata{参考文献,more}\n\\newlabel{x}{{1}{1}}\n";
        let chapter = "\\relax \n\\citation{k}\n\\citation{中文键}\n\\@writefile{toc}{x}\n";
        let read = |name: &str| (name == "章节/第一章.aux").then(|| chapter.to_string());
        let (text, copies) = ascii_aux(aux, &read).unwrap();
        assert_eq!(
            text,
            "\\citation{k}\n\\citation{中文键}\n\\citation{a}\n\\bibstyle{plain}\n\\bibdata{dotany-bib-1,more}\n"
        );
        assert_eq!(copies, vec![("dotany-bib-1.bib".to_string(), "参考文献.bib".to_string())]);
        // names in ASCII (a citation key outside it is fine): BibTeX reads the job's own .aux
        let plain = "\\@input{chapters/one.aux}\n\\citation{中文键}\n\\bibdata{refs}\n";
        assert_eq!(ascii_aux(plain, &|_: &str| Some("\\citation{b}\n".to_string())), None);
    }

    #[test]
    fn a_missing_file_is_named_by_the_package_it_is_installed_with() {
        let tlpdb = "name 00texlive.image\nrunfiles size=1\n source/biber/biber.exe\n\n\
                     name ctex\ncategory Package\nrunfiles size=2\n RELOC/tex/latex/ctex/ctexart.cls\n RELOC/tex/latex/ctex/ctex.sty\n\n\
                     name biber\ndepend biber.ARCH\n\n\
                     name biber.windows\nbinfiles arch=windows size=1\n bin/windows/biber.exe\n\n\
                     name fandol\nrunfiles size=1\n RELOC/fonts/opentype/public/fandol/FandolSong-Regular.otf\n\n\
                     name natbib\nrunfiles size=1\n RELOC/bibtex/bst/natbib/plainnat.bst\n";
        assert_eq!(package_in(tlpdb, "ctexart.cls").as_deref(), Some("ctex"));
        assert_eq!(package_in(tlpdb, "plainnat.bst").as_deref(), Some("natbib"));
        assert_eq!(package_in(tlpdb, "biber").as_deref(), Some("biber"));
        assert_eq!(package_in(tlpdb, "FandolSong-Regular").as_deref(), Some("fandol"));
        assert_eq!(package_in(tlpdb, "nothing.sty"), None);
        // a file that only the repository's sources have is no package's to install
        assert_eq!(package_in("name 00texlive.image\n source/x/only.sty\n", "only.sty"), None);
    }

    #[test]
    fn a_failed_biber_is_said_in_its_words() {
        let ran = Ran {
            code: 2,
            out: "INFO - This is Biber 2.20\nERROR - Cannot find 'refs.bib'!\nINFO - ERRORS: 1\n".into(),
        };
        assert_eq!(bib_failed("biber", &ran).as_deref(), Some("biber: Cannot find 'refs.bib'!"));
        let bibtex = Ran { code: 2, out: "I found no \\citation commands---while reading file main.aux\n".into() };
        assert_eq!(bib_failed("bibtex", &bibtex), None);
        let nodb = Ran { code: 2, out: "I couldn't open database file refs.bib\n---line 3 of file main.aux\n".into() };
        assert_eq!(bib_failed("bibtex", &nodb).as_deref(), Some("bibtex: I couldn't open database file refs.bib"));
        // a chapter's .aux BibTeX can't open loses that chapter's citations: said, not left as [?]
        let noaux = Ran { code: 2, out: "I couldn't open auxiliary file chapters/one.aux\n".into() };
        assert_eq!(
            bib_failed("bibtex", &noaux).as_deref(),
            Some("bibtex: I couldn't open auxiliary file chapters/one.aux")
        );
    }
}
