//! What a job is: work the `dotany` command hands a tool whose reading or drawing lives in its page (PDF.js, Slides'
//! drawing, three.js, Indigo). The tool starts with `--dotany-job=<file>`, opens the file in a window that is never shown,
//! does the one thing asked with its own code, and writes what came of it to `result`. Plain serde, so the command line
//! program (`cli/`), which has no window, reads and writes the same file through `#[path]`.

use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};

/// The argument that starts a tool on a job: `--dotany-job=C:\…\job.json`.
pub const ARG: &str = "--dotany-job=";

/// What the command asks of the tool.
#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq)]
#[serde(default)]
pub struct Job {
    /// What to do: `read`, `info`, `look`, `save`, or a tool's own (`merge`).
    #[serde(rename = "do")]
    pub what: String,
    /// The file the job is about, an absolute path.
    pub file: String,
    /// More files (merging PDFs: the ones after the first).
    pub more: Vec<String>,
    /// What the job is given beyond the file: pages, the format to save in, a password. The tool reads its own keys.
    pub args: serde_json::Value,
    /// An empty folder of the command's own where the job writes any files it makes; the command moves them beside the
    /// original afterwards, under names that are free.
    pub out: String,
    /// Where the job's answer (`Done`) is written.
    pub result: String,
    /// Seconds the job may take before the tool gives up and says so.
    pub limit: u64,
}

/// What came of a job: `ok` with the answer, or why not.
#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq)]
#[serde(default)]
pub struct Done {
    pub ok: bool,
    /// What the job found: text, facts, and the names of the files it wrote into `out`.
    pub value: serde_json::Value,
    /// Why it failed, in the family's words for a file (`damaged`, `locked`, `password`, `drm`, `unsupported`,
    /// `timeout`, `failed`), and anything more the tool can say.
    pub why: String,
    pub detail: String,
}

impl Job {
    pub fn read(path: &Path) -> Option<Job> {
        let text = std::fs::read_to_string(path).ok()?;
        serde_json::from_str(&text).ok()
    }

    pub fn out_dir(&self) -> PathBuf {
        PathBuf::from(&self.out)
    }
}

/// The job file named on this program's command line, if it was started on one.
pub fn from_args(args: impl Iterator<Item = std::ffi::OsString>) -> Option<PathBuf> {
    args.skip(1).find_map(|a| a.to_string_lossy().strip_prefix(ARG).map(PathBuf::from))
}

/// The answer, written whole: to a part file first, then moved over the name, so the command never reads half of it.
pub fn write_done(result: &Path, done: &Done) -> std::io::Result<()> {
    let part = result.with_extension("part");
    std::fs::write(&part, serde_json::to_vec(done).unwrap_or_default())?;
    std::fs::rename(&part, result)
}

/// A name the page gives a file it writes into `out`: one plain name, never a path that leaves the folder.
pub fn plain_name(name: &str) -> Option<&str> {
    let bad = name.is_empty()
        || name == "."
        || name == ".."
        || name.contains(['/', '\\', ':', '\0'])
        || name.starts_with('.');
    if bad { None } else { Some(name) }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_job_is_found_on_the_command_line_and_only_there() {
        let args = ["dotany-pdf.exe", "--dotany-job=C:\\t\\job.json"].map(std::ffi::OsString::from);
        assert_eq!(from_args(args.into_iter()), Some(PathBuf::from("C:\\t\\job.json")));
        let args = ["dotany-pdf.exe", "C:\\a.pdf"].map(std::ffi::OsString::from);
        assert_eq!(from_args(args.into_iter()), None);
    }

    #[test]
    fn a_job_reads_back_what_was_written() {
        let job = Job {
            what: "read".into(),
            file: "C:\\a.pdf".into(),
            args: serde_json::json!({ "pages": [1, 2] }),
            limit: 60,
            ..Job::default()
        };
        let text = serde_json::to_string(&job).unwrap();
        assert!(text.contains("\"do\":\"read\""));
        assert_eq!(serde_json::from_str::<Job>(&text).unwrap(), job);
        // what a page leaves out is its default
        let done: Done = serde_json::from_str("{\"ok\":true}").unwrap();
        assert!(done.ok && done.why.is_empty());
    }

    #[test]
    fn a_page_writes_only_into_its_own_folder() {
        assert_eq!(plain_name("deck 01.png"), Some("deck 01.png"));
        for bad in ["", ".", "..", "../x.png", "a/b.png", "a\\b.png", "C:x", ".hidden"] {
            assert_eq!(plain_name(bad), None, "{bad:?}");
        }
    }
}
