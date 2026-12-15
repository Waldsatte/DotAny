//! Work only a tool's own page can do (PDF.js reading a PDF, Slides drawing a deck, three.js, Indigo): the tool is
//! started on a job file, opens the file in a window that is never shown, does the one thing asked with its own code
//! and writes what came of it. The job file's shape is the tools' own (`shared/rust/src/jobfile.rs`).

use crate::fail::{Fail, What};
use crate::kind::Tool;
use crate::place::Work;
use serde_json::Value;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::time::{Duration, Instant};

#[path = "../../shared/rust/src/jobfile.rs"]
#[allow(dead_code)]
mod jobfile;
use jobfile::{ARG, Done, Job};

/// What a tool is asked.
pub struct Ask<'a> {
    pub tool: Tool,
    pub what: &'a str,
    pub file: &'a Path,
    pub more: &'a [PathBuf],
    pub args: Value,
    /// Seconds the tool may take.
    pub limit: u64,
}

/// What the tool answered, and the folder its files are in (gone when this is dropped).
pub struct Answer {
    pub value: Value,
    // held, not read: the tool's folder is removed when the answer is dropped
    #[allow(dead_code)]
    pub work: Work,
    out: PathBuf,
}

impl Answer {
    /// The folder the tool wrote its files into.
    pub fn out(&self) -> PathBuf {
        self.out.clone()
    }
}

/// Where the tools are: beside this program, or one folder up from its `bin` folder (how DotAny installs it); on the
/// Mac, the other programs in the DotAny folder.
fn program(tool: Tool) -> Option<PathBuf> {
    let me = std::env::current_exe().ok()?;
    let mut dirs: Vec<PathBuf> = Vec::new();
    if let Some(d) = std::env::var_os("DOTANY_TOOLS") {
        dirs.push(PathBuf::from(d));
    }
    let here = me.parent()?.to_path_buf();
    dirs.push(here.clone());
    if let Some(up) = here.parent() {
        dirs.push(up.to_path_buf());
    }
    #[cfg(windows)]
    let name = format!("{}.exe", tool.exe);
    #[cfg(not(windows))]
    let name = tool.exe.to_string();
    for d in &dirs {
        let p = d.join(&name);
        if p.is_file() {
            return Some(p);
        }
    }
    // the Mac: …/DotAny/DotAny.app/Contents/Helpers/dotany, and each tool a .app in the same DotAny folder
    #[cfg(target_os = "macos")]
    for a in me.ancestors() {
        if a.extension().is_some_and(|e| e == "app") {
            let folder = a.parent()?;
            for entry in std::fs::read_dir(folder).ok()?.flatten() {
                let p = entry.path().join("Contents").join("MacOS").join(&name);
                if p.is_file() {
                    return Some(p);
                }
            }
            break;
        }
    }
    None
}

/// The tools' words for what went wrong, as the command says it.
fn why_to(tool: Tool, file: &Path, why: &str, detail: &str, password_given: bool) -> Fail {
    let what = match why {
        "damaged" => What::Damaged,
        "password" | "locked" if password_given => What::WrongPassword,
        "password" | "locked" => What::Password,
        "drm" => What::Drm,
        // a sentence from the tool says what doesn't fit ("no pages left"); anything else is a format it doesn't take
        "unsupported" if detail.trim().contains(' ') => What::Edit(sentence(detail)),
        "unsupported" => What::Unknown,
        "toolarge" => What::TooLarge,
        "timeout" => What::Timeout(tool.name),
        "missing" => What::Missing,
        "unreadable" if !file.exists() => What::Missing,
        "unreadable" => What::Unreadable,
        _ => What::Failed(detail.to_string()),
    };
    Fail::at(file, what)
}

/// The sentence for a format a file can't become, the format named as people write it (PDF, DOCX).
fn cant_convert(format: &str) -> String {
    format!("DotAny can't convert this file to {}.", format.trim_start_matches('.').to_uppercase())
}

fn sentence(s: &str) -> String {
    let s = s.trim().trim_end_matches('.');
    let mut c = s.chars();
    match c.next() {
        Some(f) => format!("{}{}.", f.to_uppercase(), c.as_str()),
        None => String::new(),
    }
}

fn absolute(p: &Path) -> String {
    std::path::absolute(p).unwrap_or_else(|_| p.to_path_buf()).to_string_lossy().into_owned()
}

/// Runs the job and waits for it. The tool's own watchdog ends it at `limit`; this waits a little longer, then stops it.
pub fn run(ask: Ask) -> Result<Answer, Fail> {
    run_in(ask, None)
}

/// The same, with the tool's files written into `base` (a folder beside the original, so they can be moved, not
/// copied, into place).
pub fn run_into(ask: Ask, base: &Path) -> Result<Answer, Fail> {
    run_in(ask, Some(base))
}

fn run_in(ask: Ask, base: Option<&Path>) -> Result<Answer, Fail> {
    if !ask.file.exists() {
        return Err(Fail::at(ask.file, What::Missing));
    }
    let exe = program(ask.tool).ok_or_else(|| Fail::at(ask.file, What::NoTool(ask.tool.name)))?;
    let work = Work::new()?;
    let out = base.unwrap_or(&work.dir).join("out");
    std::fs::create_dir_all(&out)
        .map_err(|_| Fail::at(ask.file, What::Failed("couldn't make a temporary folder".into())))?;
    let password_given = ask.args.get("password").is_some_and(|p| p.is_string());
    // the format a save asks for, for saying it when the tool can't write it
    let format = ask.args.get("format").and_then(|f| f.as_str()).filter(|_| ask.what == "save").map(String::from);
    let job = Job {
        what: ask.what.to_string(),
        file: absolute(ask.file),
        more: ask.more.iter().map(|p| absolute(p)).collect(),
        args: ask.args,
        out: out.to_string_lossy().into_owned(),
        result: work.dir.join("result.json").to_string_lossy().into_owned(),
        limit: ask.limit,
    };
    let job_file = work.dir.join("job.json");
    std::fs::write(&job_file, serde_json::to_vec(&job).unwrap_or_default())
        .map_err(|_| Fail::at(ask.file, What::Failed("couldn't write a temporary file".into())))?;
    // what the tool and its WebView print (Chromium's own log lines) is nothing the caller asked for: the answer is
    // the job's result file, and a tool that ends without one is said as such below
    let mut child = Command::new(&exe)
        .arg(format!("{ARG}{}", job_file.display()))
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|_| Fail::at(ask.file, What::NoTool(ask.tool.name)))?;
    let started = Instant::now();
    let allowed = Duration::from_secs(ask.limit.clamp(5, 1800) + 15);
    loop {
        match child.try_wait() {
            Ok(Some(_)) => break,
            Ok(None) if started.elapsed() > allowed => {
                let _ = child.kill();
                let _ = child.wait();
                return Err(Fail::at(ask.file, What::Timeout(ask.tool.name)));
            }
            Ok(None) => std::thread::sleep(Duration::from_millis(100)),
            Err(_) => break,
        }
    }
    let done: Done =
        std::fs::read_to_string(&job.result).ok().and_then(|t| serde_json::from_str(&t).ok()).ok_or_else(|| {
            Fail::at(ask.file, What::Failed(format!("DotAny {} stopped without an answer", ask.tool.name)))
        })?;
    if !done.ok {
        // a file the tool opens but can't write in the format asked for (Text writes no PDF of a plain .txt): said as
        // such, not as a file it doesn't take
        if let (Some(f), "unsupported") = (format.as_deref(), done.why.as_str()) {
            if !done.detail.trim().contains(' ') {
                return Err(Fail::at(ask.file, What::Edit(cant_convert(f))));
            }
        }
        return Err(why_to(ask.tool, ask.file, &done.why, &done.detail, password_given));
    }
    Ok(Answer { value: done.value, work, out })
}

/// A file a job wrote into its folder, by the path it answered: only inside that folder.
pub fn made(answer: &Answer, path: &str) -> Option<PathBuf> {
    let p = PathBuf::from(path);
    let out = answer.out();
    (p.starts_with(&out) && p.is_file()).then_some(p)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_tools_words_become_the_commands() {
        let t = crate::kind::PDF;
        let f = Path::new("Cargo.toml");
        assert_eq!(why_to(t, f, "password", "", false).what, What::Password);
        assert_eq!(why_to(t, f, "password", "", true).what, What::WrongPassword);
        assert_eq!(why_to(t, f, "timeout", "", false).what, What::Timeout("PDF"));
        assert_eq!(why_to(t, f, "unsupported", "no pages left", false).what, What::Edit("No pages left.".into()));
        assert_eq!(cant_convert("pdf"), "DotAny can't convert this file to PDF.");
    }

    #[test]
    fn a_missing_tool_is_named() {
        let ask = Ask {
            tool: crate::kind::Tool { exe: "dotany-nothing-here", name: "Nothing" },
            what: "read",
            file: Path::new("Cargo.toml"),
            more: &[],
            args: Value::Null,
            limit: 5,
        };
        assert_eq!(run(ask).err().map(|f| f.what), Some(What::NoTool("Nothing")));
    }
}
