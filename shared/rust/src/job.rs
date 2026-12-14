//! A tool started on a job (`jobfile`): the `dotany` command asks for something only the tool's page can do. The
//! program then runs as usual with four differences: its window is never shown, it adds nothing to the recent lists,
//! it gives focus to nothing, and it ends once the page says the job is done (`job_done`, `job_write`) or the job's time
//! is up. Everything else (the page, its reading and drawing, its Rust commands) is the tool's own, unchanged.

use crate::jobfile::{self, Done, Job};
use std::path::PathBuf;
use std::sync::OnceLock;
use std::time::Duration;

static JOB: OnceLock<Option<(PathBuf, Job)>> = OnceLock::new();

/// The job this program was started on, if any.
pub fn current() -> Option<&'static Job> {
    JOB.get_or_init(|| {
        let path = jobfile::from_args(std::env::args_os())?;
        let job = Job::read(&path)?;
        Some((path, job))
    })
    .as_ref()
    .map(|(_, j)| j)
}

/// Whether this program is running a job: no window shows, nothing is remembered.
pub fn running() -> bool {
    current().is_some()
}

/// What the page finds in `window.__DOTANY__.job`.
pub(crate) fn boot() -> serde_json::Value {
    current().map(|j| serde_json::to_value(j).unwrap_or_default()).unwrap_or(serde_json::Value::Null)
}

/// Writes the answer and ends the program. A job ends here and nowhere else, so the command always finds an answer.
fn finish(done: Done) -> ! {
    if let Some(job) = current() {
        let _ = jobfile::write_done(std::path::Path::new(&job.result), &done);
    }
    std::process::exit(if done.ok { 0 } else { 1 })
}

/// Started with the program: a job that takes longer than its limit ends with `timeout`, so a page that hangs (a
/// password it can't ask for, a font that never comes) never leaves the command waiting.
pub(crate) fn watch() {
    let Some(job) = current() else { return };
    let limit = Duration::from_secs(job.limit.clamp(5, 1800));
    std::thread::spawn(move || {
        std::thread::sleep(limit);
        finish(Done { ok: false, why: "timeout".into(), ..Done::default() })
    });
}

/// The page's answer. `value` is what it found; files it made are already in the job's folder (`job_write`, or the
/// tool's own save writing to a path in it).
#[tauri::command]
pub fn job_done(value: serde_json::Value) {
    if running() {
        finish(Done { ok: true, value, ..Done::default() })
    }
}

/// The page could not do the job: `why` in the family's words (`damaged`, `password`, …), `detail` anything more.
#[tauri::command]
pub fn job_failed(why: String, detail: Option<String>) {
    if running() {
        finish(Done { ok: false, why, detail: detail.unwrap_or_default(), ..Done::default() })
    }
}

/// A file the page made (a slide's picture, a page's text), written into the job's folder under a plain name. The
/// bytes come as the request's body, the name in its `name` header, as the tools' own `save_bytes` take them.
#[tauri::command]
pub fn job_write(request: tauri::ipc::Request<'_>) -> Result<String, String> {
    let job = current().ok_or("no job")?;
    let name = request.headers().get("name").and_then(|v| v.to_str().ok()).map(percent_decode).ok_or("no name")?;
    let name = jobfile::plain_name(&name).ok_or("bad name")?.to_string();
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else { return Err("no bytes".into()) };
    let target = job.out_dir().join(&name);
    std::fs::write(&target, bytes).map_err(|e| e.to_string())?;
    Ok(target.to_string_lossy().into_owned())
}

/// The page sends a name as `encodeURIComponent` gives it (a header is ASCII).
fn percent_decode(s: &str) -> String {
    let b = s.as_bytes();
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        if b[i] == b'%' && i + 2 < b.len() {
            let hex = std::str::from_utf8(&b[i + 1..i + 3]).unwrap_or("");
            if let Ok(v) = u8::from_str_radix(hex, 16) {
                out.push(v);
                i += 3;
                continue;
            }
        }
        out.push(b[i]);
        i += 1;
    }
    String::from_utf8_lossy(&out).into_owned()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_name_comes_back_as_the_page_wrote_it() {
        assert_eq!(percent_decode("deck%2001.png"), "deck 01.png");
        assert_eq!(percent_decode("%E5%9B%BE1.png"), "图1.png");
        assert_eq!(percent_decode("100%"), "100%");
        assert_eq!(percent_decode("a%2"), "a%2");
    }
}
