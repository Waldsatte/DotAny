//! DotAny Academic's typesetting. A project is set in a folder of its own that stays between runs, with what TeX wrote
//! beside it (.aux, .toc, .bbl): one TeX pass is then enough, about a second for a 28-page thesis instead of three.
//! When that pass changed what TeX wrote down (a label moved, a citation was added), the answer says `again` and the
//! page asks once more. Only the files that changed are written again, so a thesis's pictures are written once.
//!
//! LaTeX is set by Tectonic (XeTeX, with BibTeX and biber), Typst documents by Typst. Typst has no SyncTeX, so for it
//! the page and the source don't point at each other. With a TeX distribution installed on the computer (`installed`),
//! LaTeX is set by it instead (`own`): by pdfLaTeX, XeLaTeX or LuaLaTeX as the document asks, with its own packages and
//! never the network; an installed Typst sets Typst documents in place of the kit's.
//!
//! Without a network the engine tries each missing package three times, which takes about 20 seconds. Once a run has
//! found the network gone, the next minute's runs read the package cache only; a package that isn't in it is then
//! reported as missing for want of a network.

pub mod doi;
pub mod engines;
pub mod installed;
pub mod logs;
mod own;
pub mod prepare;
pub mod project;
pub mod zotero;

use flate2::read::GzDecoder;
use logs::{Stopped, Warning};
use prepare::EpsKind;
use serde::Serialize;
use std::collections::HashMap;
use std::fs;
use std::io::Read;
use std::path::{Component, Path, PathBuf};
use std::process::Command;
use std::time::{Duration, Instant};

/// The preview's PDF isn't compressed: the page reads it straight away and it is never kept, and for a thesis with
/// photographs that halves the time of the step that writes it. A saved PDF is set again without this line.
const PREVIEW: &str = "\\AddToHook{shipout/firstpage}{\\special{dvipdfmx:config z 0}}";
/// The packages in `texmf` (gbt7714 v3, whose styles follow GB/T 7714-2025) use one expl3 function that Tectonic's own
/// default bundle, TeX Live 2022 with LaTeX of 2021-11-15, doesn't have yet; this makes it from one it has, if it's
/// missing. Newer bundles have it, and the line does nothing there.
const KERNEL: &str =
    "\\ExplSyntaxOn\\cs_if_exist:NF\\msg_warning:nnnV{\\cs_generate_variant:Nn\\msg_warning:nnnn{nnnV}}\\ExplSyntaxOff";
/// Tectonic's TeX doesn't know which system it runs on (`\c_sys_platform_str` is `unknown`). ctex, and the thesis
/// classes that ask the same question, then set Chinese in the Fandol fonts instead of the system's SimSun, SimHei,
/// KaiTi and FangSong, with no warning: a thesis looks right but fails a format check that asks for SimSun. On
/// Windows this line says so before the document class is read; where the platform is already known it does nothing.
/// (On macOS ctex finds the system's fonts by itself, by a file only macOS has.)
#[cfg(windows)]
const PLATFORM: &str = "\\ExplSyntaxOn\\str_if_eq:VnT\\c_sys_platform_str{unknown}{\\str_gset:Nn\\c_sys_platform_str{windows}\\prg_set_conditional:Nnn\\sys_if_platform_windows:{p,T,F,TF}{\\prg_return_true:}\\prg_set_conditional:Nnn\\sys_if_platform_unix:{p,T,F,TF}{\\prg_return_false:}}\\ExplSyntaxOff";
#[cfg(not(windows))]
const PLATFORM: &str = "";
const OFFLINE_FOR: Duration = Duration::from_secs(60);

/// Where the engines are and where projects are set.
#[derive(Debug, Clone, PartialEq)]
pub struct Setup {
    pub tectonic: PathBuf,
    pub typst: PathBuf,
    /// `typst` is an installed Typst, not the kit's
    pub own_typst: bool,
    /// an installed TeX distribution, which sets LaTeX in place of Tectonic
    pub tex: Option<installed::Tex>,
    /// the package bundle Tectonic reads (`--bundle`), a `.ttb` by URL or path; without one, Tectonic's own default
    /// (TeX Live 2022)
    pub bundle: Option<String>,
    /// packages found before the engine's bundle
    pub texmf: Option<PathBuf>,
    /// where projects' folders go; emptied when the engine starts
    pub work: PathBuf,
    /// Tectonic's package cache (its own TECTONIC_CACHE_DIR)
    pub cache: Option<PathBuf>,
    /// a folder put first on the PATH of Tectonic's runs, for the programs it runs by name (biber)
    pub helpers: Option<PathBuf>,
}

/// A file of the project, by its path in the project ("chapters/model.tex") and its bytes.
pub struct File {
    pub name: String,
    pub bytes: Vec<u8>,
}

/// What one run asks: the project's id, its main file, every file's name, and the files that changed since the last
/// run of this project (all of them the first time).
pub struct Request {
    pub project: String,
    pub main: String,
    pub names: Vec<String>,
    pub changed: Vec<File>,
    /// the run makes the PDF that is saved: compressed, and every pass TeX needs
    pub final_copy: bool,
}

#[derive(Debug, Serialize, Default)]
pub struct Near {
    /// font families swapped for TeX Gyre
    pub fonts: Vec<String>,
    /// EPS pictures stood in for
    pub eps: Vec<(String, EpsKind)>,
    /// characters a font had no shape for
    pub missing: Vec<String>,
}

#[derive(Debug, Serialize)]
#[serde(tag = "status", rename_all = "lowercase")]
pub enum Answer {
    /// the PDF is ready: fetch it with `pdf(project, run)`
    Ok {
        run: u64,
        /// the SyncTeX map, its file names the project's own; empty for Typst
        synctex: String,
        near: Near,
        warnings: Vec<Warning>,
        /// what TeX wrote down changed: one more run settles it
        again: bool,
        ms: u64,
        /// the installed tool that set it ("TeX Live 2025 (pdfLaTeX)", "Typst"); none for the kit's
        #[serde(skip_serializing_if = "Option::is_none")]
        by: Option<String>,
    },
    /// the engine stopped at an error in the document
    Stopped {
        #[serde(flatten)]
        at: Stopped,
        typst: bool,
    },
    /// a package isn't in the cache and there is no network to fetch it
    Offline { package: String },
    /// the installed TeX distribution doesn't have a file of a package (`ctex.sty`) or a program (`biber`); `manager`
    /// is what the distribution's packages are installed with ("tlmgr", "MiKTeX Console")
    Uninstalled { package: String, manager: String },
    /// the engine itself couldn't be run
    NoEngine { detail: String },
    /// the engine doesn't know this project (it was started again): send every file
    Resend,
}

struct Project {
    dir: PathBuf,
    /// the bytes last written for each file, so a file that hasn't changed isn't written again
    written: HashMap<String, Vec<u8>>,
    names: Vec<String>,
    pdf: Option<(u64, Vec<u8>)>,
    /// what the bibliography program last read, with an installed TeX (`own::bib_input`)
    bib_seen: Option<u64>,
}

pub struct Engine {
    setup: Setup,
    projects: HashMap<String, Project>,
    runs: u64,
    offline_at: Option<Instant>,
    /// never fetch a package: every run reads the package cache only
    cache_only: bool,
}

/// A path inside the project: no drive, no root, no "..".
fn inside(name: &str) -> Option<PathBuf> {
    let p = Path::new(name);
    p.components().all(|c| matches!(c, Component::Normal(_) | Component::CurDir)).then(|| p.to_path_buf())
}

const WROTE: [&str; 6] = ["aux", "toc", "lof", "lot", "bbl", "out"];
const STYLE: [&str; 9] = ["bst", "cls", "sty", "bbx", "cbx", "lbx", "clo", "cfg", "def"];

fn ext(name: &str) -> String {
    Path::new(name).extension().map(|e| e.to_string_lossy().to_ascii_lowercase()).unwrap_or_default()
}

pub(crate) fn walk(dir: &Path, out: &mut Vec<PathBuf>) {
    let Ok(list) = fs::read_dir(dir) else { return };
    for e in list.flatten() {
        let p = e.path();
        if p.is_dir() { walk(&p, out) } else { out.push(p) }
    }
}

/// What TeX wrote down for the next pass, to see whether a pass changed it.
fn notes(dir: &Path) -> HashMap<PathBuf, Vec<u8>> {
    let mut all = Vec::new();
    walk(dir, &mut all);
    all.into_iter()
        .filter(|p| WROTE.contains(&ext(&p.to_string_lossy()).as_str()))
        .filter_map(|p| fs::read(&p).ok().map(|b| (p, b)))
        .collect()
}

fn stem(main: &str) -> &str {
    main.rsplit_once('.').map(|(s, _)| s).unwrap_or(main)
}

/// The name a main file is set under when its own has anything but ASCII letters, digits, `.`, `-` and `_`: a copy
/// beside it, `dotany-main.tex`. biber is given `<job>.bcf` by that name. On Windows it can't open a file whose name has
/// a character outside ASCII (`论文.tex`: "Cannot find '...bcf'"), and Tectonic quotes a name with a space
/// (`main (1).tex`, as Windows names a copy) and then looks for `"main (1)".bcf`; either way every document with a
/// biblatex bibliography would stop. `None` for a plain name, which is set as it is.
fn ascii_main(main: &str) -> Option<String> {
    let (folder, name) = main.rsplit_once('/').map(|(f, n)| (Some(f), n)).unwrap_or((None, main));
    if name.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_')) {
        return None;
    }
    Some(match folder {
        Some(f) => format!("{f}/{MAIN_ALIAS}"),
        None => MAIN_ALIAS.to_string(),
    })
}
const MAIN_ALIAS: &str = "dotany-main.tex";

impl Engine {
    pub fn new(setup: Setup) -> Engine {
        // the folders of an earlier start are of no use to this one
        let _ = fs::remove_dir_all(&setup.work);
        Engine { setup, projects: HashMap::new(), runs: 0, offline_at: None, cache_only: false }
    }

    /// What the engine sets with.
    pub fn setup(&self) -> &Setup {
        &self.setup
    }

    /// An engine that never goes online: Tectonic reads its package cache only, as it does for a minute after a run
    /// found no network, and a package that isn't there is answered as `Offline`.
    pub fn without_network(mut self) -> Engine {
        self.cache_only = true;
        self
    }

    /// Whether the runs from now on stay off the network (`without_network`), as a setting that can change between
    /// runs says.
    pub fn set_without_network(&mut self, on: bool) {
        self.cache_only = on;
    }

    /// Writes the project's files and sets it. One run at a time: the caller holds the engine.
    pub fn typeset(&mut self, req: Request) -> Answer {
        let id: String =
            req.project.chars().filter(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == '_').take(64).collect();
        if !self.projects.contains_key(&id) {
            // a project this engine hasn't seen needs all its files
            if req.changed.len() < req.names.len() {
                return Answer::Resend;
            }
            let dir = self.setup.work.join(format!("p-{id}"));
            self.projects.insert(
                id.clone(),
                Project { dir, written: HashMap::new(), names: Vec::new(), pdf: None, bib_seen: None },
            );
        }
        self.runs += 1;
        let run = self.runs;
        let typst = ext(&req.main) == "typ";
        let own_tex = self.setup.tex.is_some();
        let project = self.projects.get_mut(&id).expect("inserted above");
        let dir = project.dir.clone();
        if fs::create_dir_all(&dir).is_err() {
            return Answer::NoEngine { detail: format!("can't make {}", dir.display()) };
        }
        let mut eps = Vec::new();
        for f in req.changed {
            let Some(rel) = inside(&f.name) else { continue };
            // an installed TeX reads EPS pictures itself, and needs nothing in front of the document
            let bytes = if !typst && own_tex && f.name == req.main {
                own::main_text(&String::from_utf8_lossy(&f.bytes), req.final_copy).into_bytes()
            } else if own_tex {
                f.bytes
            } else if !typst && prepare::is_eps(&f.name) {
                let (png, kind) = prepare::eps_stand_in(&f.bytes);
                eps.push((f.name.clone(), kind));
                png
            } else if !typst && f.name == req.main {
                let before =
                    if req.final_copy { format!("{KERNEL}{PLATFORM}") } else { format!("{KERNEL}{PLATFORM}{PREVIEW}") };
                prepare::main_text(&String::from_utf8_lossy(&f.bytes), &before).into_bytes()
            } else {
                f.bytes
            };
            if project.written.get(&f.name) == Some(&bytes) {
                continue;
            }
            let p = dir.join(rel);
            if let Some(parent) = p.parent() {
                let _ = fs::create_dir_all(parent);
            }
            if !typst && f.name == req.main {
                if let Some(alias) = ascii_main(&f.name).as_deref().and_then(inside) {
                    let _ = fs::write(dir.join(alias), &bytes);
                }
            }
            if fs::write(&p, &bytes).is_ok() {
                project.written.insert(f.name, bytes);
            }
        }
        // a file the project no longer has goes from its folder too
        let gone: Vec<String> = project.written.keys().filter(|n| !req.names.contains(n)).cloned().collect();
        for name in gone {
            if let Some(rel) = inside(&name) {
                let _ = fs::remove_file(dir.join(rel));
            }
            project.written.remove(&name);
        }
        project.names = req.names.clone();
        if !typst && !own_tex {
            // beside the main file, which may be in a folder of the project's (a dropped folder whose only main file is
            // thesis/main.tex): Tectonic looks for the package in the main file's folder, not the project's
            let _ = fs::write(dir.join(prepare::XETEX_FIX_NAME), prepare::XETEX_FIX);
            if let Some(folder) = req.main.rsplit_once('/').and_then(|(f, _)| inside(f)) {
                let _ = fs::write(dir.join(folder).join(prepare::XETEX_FIX_NAME), prepare::XETEX_FIX);
            }
        }
        let answer = if typst {
            self.typst(&id, &req.main, run)
        } else if let Some(tex) = self.setup.tex.clone() {
            self.own_tex(&id, &req.main, run, &tex, req.final_copy)
        } else {
            self.tectonic(&id, &req.main, run, eps, req.final_copy)
        };
        answer
    }

    fn tectonic(&mut self, id: &str, main: &str, run: u64, eps: Vec<(String, EpsKind)>, final_copy: bool) -> Answer {
        let project = &self.projects[id];
        let (dir, names) = (project.dir.clone(), project.names.clone());
        // a main file with an awkward name is set as a plainly named copy, and the copy's name is put back in what is
        // reported
        let alias = ascii_main(main);
        let own_name = |text: String| match &alias {
            Some(_) => text.replace(MAIN_ALIAS, main.rsplit('/').next().unwrap_or(main)),
            None => text,
        };
        let main = alias.as_deref().unwrap_or(main);
        let base = stem(main);
        // the first run of a project makes as many passes as TeX needs; after that, one, and the page asks again
        let first = final_copy || !dir.join(format!("{base}.aux")).exists();
        let mut before = if first { None } else { Some(notes(&dir)) };
        let cached_only = self.cache_only || self.offline_at.is_some_and(|t| t.elapsed() < OFFLINE_FOR);
        let started = Instant::now();
        // TeX and BibTeX look for a class, package or style by name in the run's folder only; a template that keeps
        // them in a folder of its own (Springer Nature's bst/) has that folder searched too
        let mut style_dirs: Vec<PathBuf> = names
            .iter()
            .filter(|n| n.contains('/') && STYLE.contains(&ext(n).as_str()))
            .filter_map(|n| inside(n)?.parent().map(|p| dir.join(p)))
            .collect();
        style_dirs.dedup();
        let fonts = system_font_dirs();
        let scratch = ascii_temp();
        let unpack = biber_home(setup_data(&self.setup).as_deref());
        let setup = &self.setup;
        // one run of Tectonic: every pass TeX needs (whole), or one
        let pass = |whole: bool| -> Result<(i32, String), String> {
            let mut c = Command::new(&setup.tectonic);
            c.current_dir(&dir).args(["-X", "compile", main, "--synctex", "--keep-logs", "-k"]);
            for d in style_dirs.iter().chain(setup.texmf.iter()).chain(fonts.iter()) {
                c.arg("-Z").arg(format!("search-path={}", d.display()));
            }
            if let Some(bundle) = &setup.bundle {
                c.arg("--bundle").arg(bundle);
            }
            if !whole {
                c.args(["-r", "0"]);
            }
            if cached_only {
                c.arg("--only-cached");
            }
            if let Some(cache) = &setup.cache {
                c.env("TECTONIC_CACHE_DIR", cache);
            }
            if let Some(helpers) = &setup.helpers {
                let mut all = vec![helpers.clone()];
                all.extend(
                    std::env::var_os("PATH").map(|p| std::env::split_paths(&p).collect::<Vec<_>>()).unwrap_or_default(),
                );
                if let Ok(path) = std::env::join_paths(all) {
                    c.env("PATH", path);
                }
            }
            if let Some(t) = &scratch {
                c.env("TEMP", t).env("TMP", t);
            }
            if let Some(u) = &unpack {
                c.env("PAR_GLOBAL_TMPDIR", u);
            }
            hide_window(&mut c);
            let o = c.output().map_err(|e| e.to_string())?;
            Ok((
                o.status.code().unwrap_or(-1),
                format!("{}{}", String::from_utf8_lossy(&o.stdout), String::from_utf8_lossy(&o.stderr)),
            ))
        };
        let (mut code, mut out) = match pass(first) {
            Ok(r) => r,
            Err(detail) => return Answer::NoEngine { detail },
        };
        // Tectonic 0.17.0 opens its connection to a .ttb bundle only when it checks the bundle's digest, which it does
        // once a week; a package fetched by a run between two checks finds no connection and Tectonic panics
        // (tectonic-typesetting/tectonic#1410). Forgetting when the bundle was last checked makes the next run check
        // it, one request of 70 bytes, and that opens the connection.
        if code != 0 && !cached_only && setup.bundle.is_some() && logs::panicked(&out) {
            if let Some(cache) = &setup.cache {
                recheck_bundle(cache);
                (code, out) = match pass(first) {
                    Ok(r) => r,
                    Err(detail) => return Answer::NoEngine { detail },
                };
            }
        }
        // What TeX wrote down for the next pass can stop that pass inside a file the writer never sees: an .aux of a
        // run cut off while it wrote, a .bbl in a reference style the document no longer loads the package of. The
        // notes are thrown away and the document set from the start, once.
        if code != 0 && !first && logs::stopped_in_notes(&out) {
            for p in notes(&dir).into_keys() {
                let _ = fs::remove_file(p);
            }
            before = None;
            (code, out) = match pass(true) {
                Ok(r) => r,
                Err(detail) => return Answer::NoEngine { detail },
            };
        }
        let out = own_name(out);
        let pdf = dir.join(format!("{base}.pdf"));
        let log = own_name(fs::read_to_string(dir.join(format!("{base}.log"))).unwrap_or_default());
        let unfetched = logs::unfetched(&out);
        if unfetched.is_some() {
            self.offline_at = Some(Instant::now());
        } else if !cached_only && code == 0 {
            self.offline_at = None;
        }
        if code != 0 || !pdf.exists() {
            let missing = unfetched.or_else(|| if cached_only { logs::not_found(&out) } else { None });
            if let Some(package) = missing {
                return Answer::Offline { package };
            }
            return Answer::Stopped { at: logs::stopped(&out, &names), typst: false };
        }
        let mut synctex = String::new();
        if let Ok(gz) = fs::read(dir.join(format!("{base}.synctex.gz"))) {
            let mut text = String::new();
            if GzDecoder::new(&gz[..]).read_to_string(&mut text).is_ok() {
                synctex = logs::synctex_own_names(&own_name(text), &dir.to_string_lossy());
            }
        }
        let near = Near { fonts: logs::swapped_fonts(&log), eps, missing: logs::missing_chars(&log) };
        let again = before.is_some_and(|b| b != notes(&dir));
        let warnings = logs::warnings(&out, &log, &names);
        let Ok(bytes) = fs::read(&pdf) else { return Answer::NoEngine { detail: "no PDF".into() } };
        self.projects.get_mut(id).expect("known").pdf = Some((run, bytes));
        Answer::Ok { run, synctex, near, warnings, again, ms: started.elapsed().as_millis() as u64, by: None }
    }

    /// Sets a LaTeX project with the installed TeX distribution (see `own`).
    fn own_tex(&mut self, id: &str, main: &str, run: u64, tex: &installed::Tex, final_copy: bool) -> Answer {
        let project = &self.projects[id];
        let (dir, names) = (project.dir.clone(), project.names.clone());
        let alias = ascii_main(main);
        let own_name = |text: String| match &alias {
            Some(_) => text.replace(MAIN_ALIAS, main.rsplit('/').next().unwrap_or(main)),
            None => text,
        };
        let set = alias.as_deref().unwrap_or(main);
        let (folder, file) = set.rsplit_once('/').unwrap_or(("", set));
        let base = dir.join(stem(set));
        let root = dir.to_string_lossy().to_string();
        // the engine the document is written for, from its sources as written
        let sources: Vec<(String, String)> = names
            .iter()
            .filter(|n| matches!(ext(n).as_str(), "tex" | "cls" | "sty" | "ltx"))
            .filter_map(|n| inside(n).and_then(|p| fs::read_to_string(dir.join(p)).ok()).map(|t| (n.clone(), t)))
            .map(|(n, t)| if n == main { (n, own::as_written(&t).to_string()) } else { (n, t) })
            .collect();
        let borrowed: Vec<(&str, &str)> = sources.iter().map(|(n, t)| (n.as_str(), t.as_str())).collect();
        let program = installed::program_for(main, &borrowed);
        let mut style_dirs: Vec<PathBuf> = names
            .iter()
            .filter(|n| n.contains('/') && STYLE.contains(&ext(n).as_str()))
            .filter_map(|n| inside(n)?.parent().map(|p| dir.join(p)))
            .collect();
        style_dirs.dedup();
        let runner = own::Runner {
            tex,
            program,
            cwd: if folder.is_empty() { dir.clone() } else { dir.join(folder) },
            file: file.to_string(),
            style_dirs,
            temp: ascii_temp(),
            unpack: biber_home(setup_data(&self.setup).as_deref()),
        };
        // named by the package it is installed with when the distribution says which (`own::package_of`)
        let uninstalled = |file: String| Answer::Uninstalled {
            package: own::package_of(tex, &file).unwrap_or(file),
            manager: tex.manager().to_string(),
        };
        let tex_program = match runner.tex_program() {
            Ok(p) => p,
            Err(name) => return uninstalled(name),
        };
        let first = final_copy || !own::job_file(&base, "aux").exists();
        let mut before = if first { None } else { Some(notes(&dir)) };
        let started = Instant::now();
        let log_of = |ran: &own::Ran| {
            let log = own::read_text(&own::job_file(&base, "log"));
            own_name(own::read_log(if log.is_empty() { &ran.out } else { &log }, folder, &root))
        };
        // one TeX pass; an earlier pass's PDF and log go first, so a pass that makes none isn't read as one that did
        let pass = || {
            let _ = fs::remove_file(own::job_file(&base, "pdf"));
            let _ = fs::remove_file(own::job_file(&base, "log"));
            runner.tex_pass(&tex_program)
        };
        // the answer when a pass stopped
        let stopped = |ran: &own::Ran, out: &str| -> Option<Answer> {
            if ran.code == 0 && own::job_file(&base, "pdf").exists() {
                return None;
            }
            if let Some(package) = own::uninstalled(out, &names) {
                return Some(uninstalled(package));
            }
            let at = logs::stopped(out, &names);
            // a font of the distribution's own that isn't installed (Fandol, which xeCJK falls back to) is a package
            // to install, not a font for the system
            if let Some(package) = at.font.as_deref().and_then(|f| own::package_of(tex, f)) {
                return Some(Answer::Uninstalled { package, manager: tex.manager().to_string() });
            }
            Some(Answer::Stopped { at, typst: false })
        };
        let mut prev = notes(&dir);
        let mut ran = match pass() {
            Ok(r) => r,
            Err(detail) => return Answer::NoEngine { detail },
        };
        let mut out = log_of(&ran);
        // a pass stopped inside what an earlier pass wrote down: those notes go, and the document is set from the start
        if !first && stopped(&ran, &out).is_some() && logs::stopped_in_notes(&out) {
            for p in notes(&dir).into_keys() {
                let _ = fs::remove_file(p);
            }
            before = None;
            self.projects.get_mut(id).expect("known").bib_seen = None;
            prev = HashMap::new();
            ran = match pass() {
                Ok(r) => r,
                Err(detail) => return Answer::NoEngine { detail },
            };
            out = log_of(&ran);
        }
        if let Some(answer) = stopped(&ran, &out) {
            return answer;
        }
        // a whole run passes until what TeX writes down settles (five passes at most); a single pass runs the
        // bibliography program after it when what that reads changed, and the page asks again
        let whole = before.is_none();
        let mut passes = 1;
        loop {
            let mut bib_ran = false;
            if let Some(which) = own::bib_program(&base) {
                let input = own::bib_input(&dir, &base, which == "biber");
                if self.projects[id].bib_seen != Some(input) || !own::job_file(&base, "bbl").exists() {
                    let b = match runner.bib(which) {
                        Ok(b) => b,
                        Err(name) => return uninstalled(name),
                    };
                    let said = own_name(b.out);
                    if let Some(package) = own::uninstalled(&said, &names) {
                        return uninstalled(package);
                    }
                    if let Some(message) = own::bib_failed(which, &own::Ran { code: b.code, out: said }) {
                        return Answer::Stopped { at: Stopped { message, ..Default::default() }, typst: false };
                    }
                    self.projects.get_mut(id).expect("known").bib_seen = Some(input);
                    bib_ran = true;
                }
            }
            if !whole || passes >= 5 {
                break;
            }
            let now = notes(&dir);
            let log = own::read_text(&own::job_file(&base, "log"));
            if !bib_ran && now == prev && !own::asks_again(&log) {
                break;
            }
            prev = now;
            ran = match pass() {
                Ok(r) => r,
                Err(detail) => return Answer::NoEngine { detail },
            };
            passes += 1;
            out = log_of(&ran);
            if let Some(answer) = stopped(&ran, &out) {
                return answer;
            }
        }
        let log = own_name(own::read_text(&own::job_file(&base, "log")));
        let mut synctex = String::new();
        if let Ok(gz) = fs::read(own::job_file(&base, "synctex.gz")) {
            let mut bytes = Vec::new();
            if GzDecoder::new(&gz[..]).read_to_end(&mut bytes).is_ok() {
                let text = own::synctex_text(&bytes, own::system_ansi);
                synctex = own::synctex_names(&own_name(text), folder, &root);
            }
        }
        let near = Near { fonts: Vec::new(), eps: Vec::new(), missing: logs::missing_chars(&log) };
        let again = before.is_some_and(|b| b != notes(&dir));
        let warnings = logs::warnings(&out, &log, &names);
        let Ok(bytes) = fs::read(own::job_file(&base, "pdf")) else {
            return Answer::NoEngine { detail: "no PDF".into() };
        };
        self.projects.get_mut(id).expect("known").pdf = Some((run, bytes));
        Answer::Ok {
            run,
            synctex,
            near,
            warnings,
            again,
            ms: started.elapsed().as_millis() as u64,
            by: Some(format!("{} ({})", tex.name, program.label())),
        }
    }

    /// Typst sets the whole project in about half a second, every time from the start.
    fn typst(&mut self, id: &str, main: &str, run: u64) -> Answer {
        let project = &self.projects[id];
        let (dir, names) = (project.dir.clone(), project.names.clone());
        let pdf = dir.join(format!("{}.pdf", stem(main)));
        let started = Instant::now();
        let mut c = Command::new(&self.setup.typst);
        c.current_dir(&dir).args(["compile", main]).arg(&pdf).args(["--root", ".", "--diagnostic-format", "short"]);
        if self.cache_only {
            // Typst fetches a package it doesn't have on its own and has no switch against it: a package not in its
            // folders is answered here, and any fetch left goes to a proxy that isn't there, so it fails at once
            if let Some(package) = names.iter().filter(|n| ext(n) == "typ").find_map(|n| {
                let text = fs::read_to_string(dir.join(n)).unwrap_or_default();
                typst_packages(&text).into_iter().find(|p| !typst_package_dirs().iter().any(|d| d.join(&p.1).is_dir()))
            }) {
                return Answer::Offline { package: package.0 };
            }
            for v in ["HTTPS_PROXY", "HTTP_PROXY", "ALL_PROXY", "https_proxy", "http_proxy", "all_proxy"] {
                c.env(v, "http://127.0.0.1:9");
            }
            c.env_remove("NO_PROXY").env_remove("no_proxy");
        }
        hide_window(&mut c);
        let (code, out) = match c.output() {
            Ok(o) => (
                o.status.code().unwrap_or(-1),
                format!("{}{}", String::from_utf8_lossy(&o.stdout), String::from_utf8_lossy(&o.stderr)),
            ),
            Err(e) => return Answer::NoEngine { detail: e.to_string() },
        };
        if code != 0 || !pdf.exists() {
            return Answer::Stopped { at: logs::typst_error(&out, &dir.to_string_lossy(), &names), typst: true };
        }
        let Ok(bytes) = fs::read(&pdf) else { return Answer::NoEngine { detail: "no PDF".into() } };
        self.projects.get_mut(id).expect("known").pdf = Some((run, bytes));
        Answer::Ok {
            run,
            synctex: String::new(),
            near: Near::default(),
            warnings: Vec::new(),
            again: false,
            ms: started.elapsed().as_millis() as u64,
            by: self.setup.own_typst.then(|| "Typst".to_string()),
        }
    }

    /// The PDF of a project's run, once: the page fetches it right after the answer.
    pub fn pdf(&mut self, project: &str, run: u64) -> Option<Vec<u8>> {
        let p = self.projects.get_mut(project)?;
        match &p.pdf {
            Some((n, _)) if *n == run => p.pdf.take().map(|(_, b)| b),
            _ => None,
        }
    }

    /// What TeX wrote down in the project's last run: every .aux, and the longest .bbl (the bibliography's), for a
    /// Word copy of the document that keeps TeX's numbers and reference list.
    pub fn noted(&self, project: &str) -> (Vec<String>, String) {
        let Some(p) = self.projects.get(project) else { return (Vec::new(), String::new()) };
        let mut all = Vec::new();
        walk(&p.dir, &mut all);
        let (mut aux, mut bbl) = (Vec::new(), String::new());
        for f in all {
            let e = ext(&f.to_string_lossy());
            let Ok(text) = fs::read_to_string(&f) else { continue };
            if e == "aux" {
                aux.push(text)
            } else if e == "bbl" && text.len() > bbl.len() {
                bbl = text
            }
        }
        (aux, bbl)
    }

    /// A project's folder goes when its window closes.
    pub fn forget(&mut self, project: &str) {
        if let Some(p) = self.projects.remove(project) {
            let _ = fs::remove_dir_all(p.dir);
        }
    }
}

/// The system's font folders, those that exist. fontspec loads a font named by its file (`\setmainfont{times.ttf}`,
/// `\setCJKmainfont{SIMSUN.TTC}`, as many school templates do) through TeX's file search, not through the system's
/// font list; TeX Live finds such files because its search includes these folders (OSFONTDIR), Tectonic's does not.
/// They come last, after the project's own folders and `texmf`, so a font a template ships with is found first.
fn system_font_dirs() -> Vec<PathBuf> {
    let mut dirs: Vec<PathBuf> = Vec::new();
    #[cfg(windows)]
    {
        if let Some(w) = std::env::var_os("WINDIR").or_else(|| std::env::var_os("SystemRoot")) {
            dirs.push(PathBuf::from(w).join("Fonts"));
        }
        // fonts installed for the user alone
        if let Some(l) = std::env::var_os("LOCALAPPDATA") {
            dirs.push(PathBuf::from(l).join("Microsoft").join("Windows").join("Fonts"));
        }
    }
    #[cfg(target_os = "macos")]
    {
        dirs.extend(
            ["/System/Library/Fonts", "/System/Library/Fonts/Supplemental", "/Library/Fonts"].map(PathBuf::from),
        );
        if let Some(h) = std::env::var_os("HOME") {
            dirs.push(PathBuf::from(h).join("Library").join("Fonts"));
        }
    }
    dirs.retain(|d| d.is_dir());
    dirs
}

/// The packages a Typst source imports from a namespace (`#import "@preview/cetz:0.3.4"`): each as written, and as
/// the folder Typst keeps it in under a package folder (`preview/cetz/0.3.4`).
fn typst_packages(text: &str) -> Vec<(String, PathBuf)> {
    let text = &typst_uncommented(text);
    let mut out: Vec<(String, PathBuf)> = Vec::new();
    for (i, _) in text.match_indices("\"@") {
        let spec = &text[i + 2..];
        let Some(end) = spec.find('"') else { continue };
        let spec = &spec[..end];
        let Some((ns, rest)) = spec.split_once('/') else { continue };
        let Some((name, version)) = rest.split_once(':') else { continue };
        let plain = |s: &str| !s.is_empty() && s.chars().all(|c| c.is_ascii_alphanumeric() || "-_.".contains(c));
        let written = format!("@{spec}");
        if [ns, name, version].iter().all(|s| plain(s)) && !out.iter().any(|(w, _)| *w == written) {
            out.push((written, [ns, name, version].iter().collect()));
        }
    }
    out
}

/// A Typst source without its comments (`// …` to the end of the line, `/* … */`, which nest), so an import that is
/// commented out isn't asked for. Strings are kept whole: `"https://…"` holds no comment.
fn typst_uncommented(text: &str) -> String {
    let mut out = String::with_capacity(text.len());
    let mut chars = text.chars().peekable();
    let (mut string, mut depth) = (false, 0usize);
    while let Some(c) = chars.next() {
        if depth > 0 {
            match (c, chars.peek()) {
                ('*', Some('/')) => {
                    chars.next();
                    depth -= 1;
                }
                ('/', Some('*')) => {
                    chars.next();
                    depth += 1;
                }
                ('\n', _) => out.push('\n'),
                _ => {}
            }
            continue;
        }
        if string {
            out.push(c);
            match c {
                '\\' => out.extend(chars.next()),
                '"' => string = false,
                _ => {}
            }
            continue;
        }
        match (c, chars.peek()) {
            ('"', _) => {
                string = true;
                out.push(c);
            }
            ('/', Some('/')) => {
                while chars.peek().is_some_and(|&n| n != '\n') {
                    chars.next();
                }
            }
            ('/', Some('*')) => {
                chars.next();
                depth = 1;
            }
            _ => out.push(c),
        }
    }
    out
}

/// The folders Typst looks for a package in: its data folder (packages put there by hand) and its cache (packages it
/// fetched), each as `TYPST_PACKAGE_PATH` and `TYPST_PACKAGE_CACHE_PATH` name them, or the system's own.
fn typst_package_dirs() -> Vec<PathBuf> {
    let home = std::env::var_os("HOME").map(PathBuf::from);
    let (data, cache) = if cfg!(windows) {
        (std::env::var_os("APPDATA").map(PathBuf::from), std::env::var_os("LOCALAPPDATA").map(PathBuf::from))
    } else if cfg!(target_os = "macos") {
        let lib = home.map(|h| h.join("Library"));
        (lib.as_ref().map(|l| l.join("Application Support")), lib.map(|l| l.join("Caches")))
    } else {
        (
            std::env::var_os("XDG_DATA_HOME")
                .map(PathBuf::from)
                .or_else(|| home.as_ref().map(|h| h.join(".local/share"))),
            std::env::var_os("XDG_CACHE_HOME").map(PathBuf::from).or_else(|| home.map(|h| h.join(".cache"))),
        )
    };
    let mut dirs = Vec::new();
    for (var, base) in [("TYPST_PACKAGE_PATH", data), ("TYPST_PACKAGE_CACHE_PATH", cache)] {
        match std::env::var_os(var) {
            Some(d) => dirs.push(PathBuf::from(d)),
            None => dirs.extend(base.map(|b| b.join("typst").join("packages"))),
        }
    }
    dirs
}

#[cfg(windows)]
pub(crate) fn hide_window(c: &mut Command) {
    use std::os::windows::process::CommandExt;
    // CREATE_NO_WINDOW: the engines are console programs; without it each run flashes a console window
    c.creation_flags(0x0800_0000);
}
#[cfg(not(windows))]
pub(crate) fn hide_window(_: &mut Command) {}

/// A temporary folder for Tectonic's runs when the system's own has a character outside ASCII in its path, as it has
/// when the Windows user name is Chinese (`%TEMP%` is then under a user folder named, say, `张三`). Tectonic runs biber in a folder made
/// there, and biber, a packed Perl program, unpacks itself there too; on Windows it then can't open the `.bcf` it was
/// given ("Can't call method "binmode" on an undefined value" in Biber/Utils.pm) and every document with a biblatex
/// bibliography stops. The folder is in ProgramData (or the Public profile), one per user's temporary folder. `None`
/// when the system's folder is fine, elsewhere than Windows, or when no such folder can be made.
#[cfg(windows)]
fn ascii_temp() -> Option<PathBuf> {
    let own = std::env::temp_dir();
    let own = own.to_string_lossy();
    if own.is_ascii() {
        return None;
    }
    // FNV-1a: a name that stays the same from run to run, so biber unpacks itself once
    let mut h: u64 = 0xcbf2_9ce4_8422_2325;
    for b in own.as_bytes() {
        h = (h ^ *b as u64).wrapping_mul(0x0000_0100_0000_01b3);
    }
    ["ProgramData", "PUBLIC"].iter().find_map(|var| {
        let base = PathBuf::from(std::env::var_os(var)?);
        let dir = base.join("DotAny").join("Academic").join(format!("temp-{h:016x}"));
        (dir.to_string_lossy().is_ascii() && fs::create_dir_all(&dir).is_ok()).then_some(dir)
    })
}
#[cfg(not(windows))]
fn ascii_temp() -> Option<PathBuf> {
    None
}

/// Academic's own folder, the one Tectonic's package cache is in.
fn setup_data(setup: &Setup) -> Option<PathBuf> {
    setup.cache.as_deref()?.parent().map(Path::to_path_buf)
}

/// Where biber unpacks itself (`PAR_GLOBAL_TMPDIR`), the kit's and an installed TeX Live's alike. biber is a packed
/// Perl program: on its first run it writes its own Perl interpreter (an .exe) and libraries into the temporary folder,
/// and when that write is refused (security software that keeps programs from leaving .exe files in the temporary
/// folder) it stops with exit code 255 ("extraction of ... failed (errno=13)") and every biblatex document stops.
/// Academic's own folder, next to its engines, is used instead; under a Windows user name outside ASCII (where biber
/// can't run from such a path) a folder in ProgramData or the Public profile. `None` elsewhere than Windows, or when no
/// such folder can be made.
#[cfg(windows)]
fn biber_home(data: Option<&Path>) -> Option<PathBuf> {
    let own = data.map(|d| d.join("biber"));
    let fallback = || {
        let user = std::env::var("USERNAME").unwrap_or_default();
        let mut h: u64 = 0xcbf2_9ce4_8422_2325;
        for b in user.as_bytes() {
            h = (h ^ *b as u64).wrapping_mul(0x0000_0100_0000_01b3);
        }
        ["ProgramData", "PUBLIC"]
            .iter()
            .filter_map(|var| Some(PathBuf::from(std::env::var_os(var)?)))
            .map(|base| base.join("DotAny").join("Academic").join(format!("biber-{h:016x}")))
            .collect::<Vec<_>>()
    };
    own.into_iter().chain(fallback()).find(|dir| dir.to_string_lossy().is_ascii() && fs::create_dir_all(dir).is_ok())
}
#[cfg(not(windows))]
fn biber_home(_: Option<&Path>) -> Option<PathBuf> {
    None
}

/// Removes the files in Tectonic's cache that say when each bundle's digest was last checked (`bundles/hashes/*.lock`),
/// so that the next run checks it.
fn recheck_bundle(cache: &Path) {
    let Ok(dir) = fs::read_dir(cache.join("bundles").join("hashes")) else { return };
    for e in dir.flatten() {
        if e.path().extension().is_some_and(|x| x == "lock") {
            let _ = fs::remove_file(e.path());
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_packages_a_typst_source_imports_are_found() {
        let text = "#import \"@preview/cetz:0.3.4\": canvas\n#import \"lib.typ\"\n#import \"@local/mine:1.0.0\"\n\
                    // \"@preview/cetz:0.3.4\" again\n#import \"@bad/../x:1\"\n\
                    // #import \"@preview/off:1.0.0\"\n/* #import \"@preview/block:1.0.0\" /* nested */ still */\n\
                    #link(\"https://typst.app\")[site] // #import \"@preview/after:1.0.0\"";
        let found = typst_packages(text);
        assert_eq!(
            found,
            vec![
                ("@preview/cetz:0.3.4".to_string(), ["preview", "cetz", "0.3.4"].iter().collect::<PathBuf>()),
                ("@local/mine:1.0.0".to_string(), ["local", "mine", "1.0.0"].iter().collect::<PathBuf>()),
            ]
        );
    }

    fn engine(name: &str) -> Engine {
        let work = std::env::temp_dir().join(format!("dotany-academic-engine-test-{name}"));
        Engine::new(Setup {
            tectonic: "no-such-tectonic".into(),
            typst: "no-such-typst".into(),
            own_typst: false,
            tex: None,
            bundle: None,
            texmf: None,
            work,
            cache: None,
            helpers: None,
        })
    }

    #[test]
    fn system_font_folders_are_ones_that_exist() {
        let dirs = system_font_dirs();
        assert!(dirs.iter().all(|d| d.is_dir()));
        #[cfg(windows)]
        assert!(dirs.iter().any(|d| d.join("arial.ttf").exists() || d.ends_with("Fonts")));
    }

    #[test]
    fn a_project_it_does_not_know_is_sent_whole() {
        let mut e = engine("resend");
        let a = e.typeset(Request {
            project: "a".into(),
            main: "main.tex".into(),
            names: vec!["main.tex".into(), "b.tex".into()],
            changed: vec![],
            final_copy: false,
        });
        assert!(matches!(a, Answer::Resend));
    }

    #[test]
    fn files_are_written_inside_the_project_only() {
        let mut e = engine("inside");
        let files = vec![
            File { name: "main.tex".into(), bytes: b"\\documentclass{article}".to_vec() },
            File { name: "../escape.tex".into(), bytes: b"x".to_vec() },
            File { name: "fig/a.eps".into(), bytes: b"%!PS\n%%BoundingBox: 0 0 10 10\n".to_vec() },
        ];
        let names = files.iter().map(|f| f.name.clone()).collect();
        let a = e.typeset(Request {
            project: "p1".into(),
            main: "main.tex".into(),
            names,
            changed: files,
            final_copy: false,
        });
        // no engine here: the run itself fails, after the files are written
        assert!(matches!(a, Answer::NoEngine { .. }));
        let dir = e.setup.work.join("p-p1");
        let main = fs::read_to_string(dir.join("main.tex")).unwrap();
        assert!(main.starts_with(KERNEL) && main.contains("\\RequirePackage{dotany-xetex}\\documentclass"));
        assert!(main.contains(PLATFORM));
        assert!(fs::read(dir.join("fig/a.eps")).unwrap().starts_with(&[137, 80, 78, 71]));
        assert!(dir.join(prepare::XETEX_FIX_NAME).exists());
        assert!(!e.setup.work.join("escape.tex").exists());
    }

    #[test]
    fn an_installed_tex_gets_the_files_as_written() {
        let bin = std::env::temp_dir().join("dotany-academic-engine-test-own-bin");
        fs::create_dir_all(&bin).unwrap();
        for n in ["pdflatex", "xelatex"] {
            // not a program: the run fails once the files are written
            fs::write(bin.join(engines::exe_name(n)), "").unwrap();
        }
        let places = installed::Places { os: Some(installed::Os::here()), path: vec![bin], ..Default::default() };
        let mut e = engine("own");
        e.setup.tex = installed::find_tex(&places);
        assert!(e.setup.tex.is_some());
        let files = vec![
            File { name: "毕业论文.tex".into(), bytes: "\u{FEFF}\\documentclass{article}".as_bytes().to_vec() },
            File { name: "fig/a.eps".into(), bytes: b"%!PS\n%%BoundingBox: 0 0 10 10\n".to_vec() },
        ];
        let names = files.iter().map(|f| f.name.clone()).collect();
        let a = e.typeset(Request {
            project: "o".into(),
            main: "毕业论文.tex".into(),
            names,
            changed: files,
            final_copy: false,
        });
        assert!(matches!(a, Answer::NoEngine { .. }), "{a:?}");
        let dir = e.setup.work.join("p-o");
        let main = fs::read_to_string(dir.join("毕业论文.tex")).unwrap();
        assert_eq!(main, format!("{}\\documentclass{{article}}", own::PREVIEW));
        assert_eq!(fs::read_to_string(dir.join(MAIN_ALIAS)).unwrap(), main);
        assert!(fs::read(dir.join("fig/a.eps")).unwrap().starts_with(b"%!PS"));
        assert!(!dir.join(prepare::XETEX_FIX_NAME).exists());
    }

    #[test]
    fn a_bundle_is_checked_again_once_its_check_times_are_gone() {
        let cache = std::env::temp_dir().join("dotany-academic-engine-test-recheck");
        let hashes = cache.join("bundles").join("hashes");
        let _ = fs::remove_dir_all(&cache);
        fs::create_dir_all(&hashes).unwrap();
        fs::write(hashes.join("https,58,,47,,47,example.org,47,b.ttb"), "digest").unwrap();
        fs::write(hashes.join("https,58,,47,,47,example.org,47,b.lock"), "1797139081").unwrap();
        recheck_bundle(&cache);
        assert!(hashes.join("https,58,,47,,47,example.org,47,b.ttb").exists());
        assert!(!hashes.join("https,58,,47,,47,example.org,47,b.lock").exists());
        recheck_bundle(&std::env::temp_dir().join("dotany-academic-engine-test-no-cache"));
        let _ = fs::remove_dir_all(&cache);
    }

    #[test]
    fn a_main_file_with_an_awkward_name_is_set_as_a_plainly_named_copy() {
        assert_eq!(ascii_main("main.tex"), None);
        assert_eq!(ascii_main("论文/main.tex"), None);
        assert_eq!(ascii_main("毕业论文.tex").as_deref(), Some("dotany-main.tex"));
        assert_eq!(ascii_main("thesis/毕业论文.tex").as_deref(), Some("thesis/dotany-main.tex"));
        assert_eq!(ascii_main("main (1).tex").as_deref(), Some("dotany-main.tex"));
        assert_eq!(ascii_main("thesis-v2.0_final.tex"), None);
    }

    #[cfg(windows)]
    #[test]
    fn biber_unpacks_in_academics_own_folder() {
        let data = std::env::temp_dir().join("dotany-academic-biber-home");
        assert_eq!(biber_home(Some(&data)), Some(data.join("biber")));
        assert!(data.join("biber").is_dir());
        let _ = fs::remove_dir_all(&data);
    }

    #[test]
    fn inside_refuses_paths_out_of_the_project() {
        assert!(inside("a/b.tex").is_some());
        assert!(inside("../a.tex").is_none());
        assert!(inside("/etc/x").is_none());
        assert!(inside("C:/x").is_none() || cfg!(not(windows)));
    }
}
