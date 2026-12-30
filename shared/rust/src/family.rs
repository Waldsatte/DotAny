//! What the whole family shares between programs, in `%APPDATA%\DotAny\Shared`: one list of recent files that every
//! tool writes to and DotAny (the hub) reads, the settings every tool follows (appearance, the top bar's labels,
//! sound, language, autosave and offline mode), and the update DotAny has downloaded and checked, which every tool
//! shows.
//! Each program changes these files under a lock, so two tools saving at once never lose each other's line.
//!
//! The folder is `DOTANY_FAMILY_DATA` when set. When it isn't, but the tool's own data folder was moved (a test), it is
//! `family` inside that folder, so a test never reaches the real list.

use crate::atomic::atomic_write;
use crate::watcher::{self, FileWatch};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

/// The settings every tool follows: every setting of the family's own (appearance, the top bar's labels, sound,
/// language, Text's autosave, which any tool that saves in place would follow, and offline mode). A tool's own
/// settings stay its own: Recorder's microphone, Video's volume, Text's recent formats, PDF's dimmed pages, Books'
/// reading choices.
pub const SHARED_KEYS: [&str; 7] =
    ["dotany-theme", "dotany-scheme", "dotany-sound", "dotany-lang", "dotany-labels", "dotany-autosave", OFFLINE];
/// Offline mode: "on" while no program of the family may reach the internet (`offline`). Only DotAny's settings set it.
pub const OFFLINE: &str = "dotany-offline";
/// The keys that were shared first: a settings file that exists but has no `SEEDED` entry already holds every
/// program's choice of these.
const FIRST_KEYS: [&str; 3] = ["dotany-theme", "dotany-sound", "dotany-lang"];
/// In the shared settings, the keys some program has already brought in or someone has set, comma-separated, so a
/// choice made since is never overwritten by an older one a tool still keeps.
pub const SEEDED: &str = "dotany-shared-seeded";
/// How many files the shared list holds. Past it the tool with the most files gives up its oldest (`trim`), so every
/// tool keeps at least its own newest eight.
pub const MAX_RECENT: usize = 200;

pub fn is_shared(key: &str) -> bool {
    SHARED_KEYS.contains(&key)
}

/// One file somebody opened or saved: where it is, which tool (its settings folder name: "Audio", "3D"), and when.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Recent {
    pub path: String,
    pub tool: String,
    /// Milliseconds since 1970; 0 for what a tool had before the list was shared.
    #[serde(default)]
    pub at: u64,
}

#[derive(Default, Serialize, Deserialize, Clone, Debug)]
pub struct Recents {
    #[serde(default)]
    pub files: Vec<Recent>,
    /// The tools whose own old lists were already brought in, so a list cleared in DotAny stays cleared.
    #[serde(default)]
    pub imported: Vec<String>,
}

/// The shared folder of this program, once `join` has found it: `offline` reads the setting from there.
static JOINED: std::sync::OnceLock<PathBuf> = std::sync::OnceLock::new();

/// Whether offline mode is on in the shared settings in `dir`.
pub fn offline_in(dir: &Path) -> bool {
    settings(dir).is_some_and(|s| s.get(OFFLINE).is_some_and(|v| v == "on"))
}

/// Whether offline mode is on for this program: read from the shared settings each time, so a change made in another
/// program holds from the next request on. False before the program joined the family (nothing is shared yet).
pub fn offline() -> bool {
    JOINED.get().is_some_and(|d| offline_in(d))
}

pub fn dir(tool_env: &str) -> PathBuf {
    if let Some(d) = std::env::var_os("DOTANY_FAMILY_DATA") {
        return PathBuf::from(d);
    }
    if let Some(d) = std::env::var_os(tool_env) {
        return PathBuf::from(d).join("family");
    }
    crate::platform::data_dir("Shared")
}

fn recents_file(dir: &Path) -> PathBuf {
    dir.join("recents.json")
}

pub fn settings_file(dir: &Path) -> PathBuf {
    dir.join("settings.json")
}

pub fn now_ms() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as u64).unwrap_or(0)
}

fn read<T: for<'a> Deserialize<'a> + Default>(path: &Path) -> Option<T> {
    let raw = std::fs::read(path).ok()?;
    match serde_json::from_slice(&raw) {
        Ok(v) => Some(v),
        Err(_) => {
            // set aside, never overwritten blindly
            let _ = std::fs::rename(path, path.with_extension("broken.json"));
            Some(T::default())
        }
    }
}

fn write<T: Serialize>(path: &Path, value: &T) {
    if let Some(d) = path.parent() {
        let _ = std::fs::create_dir_all(d);
    }
    if let Ok(raw) = serde_json::to_vec_pretty(value) {
        let _ = atomic_write(path, &raw);
    }
}

/// Changes a shared file under the family's lock: read, change, write, as one step among all the programs.
fn change<T: for<'a> Deserialize<'a> + Serialize + Default, R>(path: &Path, f: impl FnOnce(&mut T) -> R) -> R {
    let _lock = path.parent().and_then(|d| crate::platform::lock_file(&d.join(".lock")));
    let mut value: T = read(path).unwrap_or_default();
    let r = f(&mut value);
    write(path, &value);
    r
}

// ---------- recent files ----------

pub fn recents(dir: &Path) -> Recents {
    read(&recents_file(dir)).unwrap_or_default()
}

/// The newest of one tool's files, as its own empty window and file menu list them.
pub fn recents_of(dir: &Path, tool: &str, n: usize) -> Vec<String> {
    recents(dir).files.into_iter().filter(|r| r.tool == tool).take(n).map(|r| r.path).collect()
}

/// `path` was opened or saved in `tool`, just now: first on the list, and nowhere else on it.
pub fn add_recent(dir: &Path, tool: &str, path: &str) {
    change(&recents_file(dir), |list: &mut Recents| {
        list.files.retain(|r| !crate::platform::same_name(r.path.as_ref(), path.as_ref()));
        list.files.insert(0, Recent { path: path.to_string(), tool: tool.to_string(), at: now_ms() });
        trim(&mut list.files, MAX_RECENT);
    });
}

/// Brings the list down to `max` files. Each one that goes is the oldest of the tool that has the most: paging through
/// a folder of pictures puts every one of them on the list, and must not push the other tools' files off it.
fn trim(files: &mut Vec<Recent>, max: usize) {
    while files.len() > max {
        let mut counts = std::collections::HashMap::new();
        for r in files.iter() {
            *counts.entry(r.tool.as_str()).or_insert(0usize) += 1;
        }
        let most = counts.values().copied().max().unwrap_or(0);
        // of the tools that share the most, the one whose oldest file is furthest down
        let Some(i) = files.iter().rposition(|r| counts[r.tool.as_str()] == most) else { return };
        files.remove(i);
    }
}

/// A file on the list was renamed where it is: it keeps its place under its new name.
pub fn rename_recent(dir: &Path, from: &str, to: &str) {
    change(&recents_file(dir), |list: &mut Recents| {
        rename_in(&mut list.files, |r| &mut r.path, from, to);
    });
}

/// `from` becomes `to` in a list of paths, in its place; an entry that already had the new name goes (it is this file
/// now). A name changed only in its case is the same entry on a system that ignores case.
pub(crate) fn rename_in<T>(list: &mut Vec<T>, path: impl Fn(&mut T) -> &mut String, from: &str, to: &str) {
    let same = |a: &str, b: &str| crate::platform::same_name(a.as_ref(), b.as_ref());
    if !same(from, to) {
        list.retain_mut(|r| !same(path(r), to));
    }
    for r in list.iter_mut() {
        let p = path(r);
        if same(p, from) {
            *p = to.to_string();
        }
    }
}

pub fn forget_recent(dir: &Path, path: &str) {
    change(&recents_file(dir), |list: &mut Recents| list.files.retain(|r| r.path != path));
}

pub fn clear_recents(dir: &Path) {
    change(&recents_file(dir), |list: &mut Recents| list.files.clear());
}

/// Once per tool: the list it kept before the list was shared joins the end of the shared one.
pub fn import_recents(dir: &Path, tool: &str, own: &[String]) {
    change(&recents_file(dir), |list: &mut Recents| {
        if list.imported.iter().any(|t| t == tool) {
            return;
        }
        list.imported.push(tool.to_string());
        for p in own {
            if !list.files.iter().any(|r| crate::platform::same_name(r.path.as_ref(), p.as_ref())) {
                list.files.push(Recent { path: p.clone(), tool: tool.to_string(), at: 0 });
            }
        }
        trim(&mut list.files, MAX_RECENT);
    });
}

// ---------- an update waiting to be installed ----------

/// An update DotAny (the hub) has downloaded and checked and that waits for Update: the release's version, and each tool
/// it brings a newer version of (by its settings folder, "Text", "3D") with that version. DotAny writes it and takes it
/// away; every tool reads it, also while it runs (`watch_update`), so an open tool says so under its top bar. Only
/// DotAny goes online for it.
#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq)]
pub struct UpdateReady {
    pub version: String,
    #[serde(default)]
    pub tools: BTreeMap<String, String>,
}

fn update_file(dir: &Path) -> PathBuf {
    dir.join("update.json")
}

/// The update waiting, or None. A file that can't be read says nothing: DotAny writes it whole again next time.
pub fn update_ready(dir: &Path) -> Option<UpdateReady> {
    serde_json::from_slice(&std::fs::read(update_file(dir)).ok()?).ok()
}

/// DotAny: an update now waits (`Some`), or none does any more. Nothing is written when nothing changed, so the tools
/// watching aren't told the same thing again.
pub fn set_update_ready(dir: &Path, ready: Option<&UpdateReady>) {
    let path = update_file(dir);
    let _ = std::fs::create_dir_all(dir);
    let _lock = crate::platform::lock_file(&dir.join(".lock"));
    if update_ready(dir).as_ref() == ready {
        return;
    }
    match ready {
        Some(r) => write(&path, r),
        None => {
            let _ = std::fs::remove_file(&path);
        }
    }
}

/// The version waiting for the tool with this settings folder, when it is newer than the one running.
pub fn update_for(dir: &Path, folder: &str, running: &str) -> Option<String> {
    update_ready(dir)?.tools.get(folder).filter(|v| newer(v, running)).cloned()
}

/// Whether version `a` is newer than `b`, number by number ("1.0.10" is newer than "1.0.9"); what follows a "-" (a
/// pre-release) is not compared.
pub fn newer(a: &str, b: &str) -> bool {
    let parts = |v: &str| -> Vec<u64> {
        v.split('-').next().unwrap_or("").split('.').map(|n| n.trim().parse().unwrap_or(0)).collect()
    };
    let (a, b) = (parts(a), parts(b));
    for i in 0..a.len().max(b.len()) {
        let (x, y) = (a.get(i).copied().unwrap_or(0), b.get(i).copied().unwrap_or(0));
        if x != y {
            return x > y;
        }
    }
    false
}

/// Calls back when DotAny writes or takes away the update waiting.
pub fn watch_update(dir: &Path, on_change: impl Fn() + Send + 'static) -> Option<FileWatch> {
    let _ = std::fs::create_dir_all(dir);
    watcher::watch(&update_file(dir), on_change)
}

// ---------- settings every tool follows ----------

/// The shared settings, or None before any program wrote them.
pub fn settings(dir: &Path) -> Option<BTreeMap<String, String>> {
    let path = settings_file(dir);
    if !path.is_file() {
        return None;
    }
    read(&path)
}

/// Sets one shared setting (None takes it away: "follow the system", or the default). From then on no program's older
/// choice is brought in over it.
pub fn set_setting(dir: &Path, key: &str, value: Option<&str>) {
    change(&settings_file(dir), |values: &mut BTreeMap<String, String>| {
        let mut seeded = seeded_keys(values, true);
        if !seeded.iter().any(|k| k == key) {
            seeded.push(key.to_string());
        }
        values.insert(SEEDED.to_string(), seeded.join(","));
        match value {
            Some(v) => {
                values.insert(key.to_string(), v.to_string());
            }
            None => {
                values.remove(key);
            }
        }
    });
}

fn seeded_keys(values: &BTreeMap<String, String>, existed: bool) -> Vec<String> {
    match values.get(SEEDED) {
        Some(list) => list.split(',').filter(|k| !k.is_empty()).map(str::to_string).collect(),
        None if existed => FIRST_KEYS.iter().map(|k| k.to_string()).collect(),
        None => Vec::new(),
    }
}

/// Each program brings its own choices as it starts: a shared key that no program has brought in and nobody has set
/// yet takes this tool's value, so no choice is lost when a setting becomes shared; one already brought in or set is
/// left alone.
pub fn seed_settings(dir: &Path, own: &BTreeMap<String, String>) {
    let path = settings_file(dir);
    let _ = std::fs::create_dir_all(dir);
    let _lock = crate::platform::lock_file(&dir.join(".lock"));
    let existed = path.exists();
    let mut values: BTreeMap<String, String> = if existed { read(&path).unwrap_or_default() } else { BTreeMap::new() };
    let mut seeded = seeded_keys(&values, existed);
    let mut changed = !existed;
    for k in SHARED_KEYS {
        if seeded.iter().any(|s| s == k) {
            continue;
        }
        if values.contains_key(k) {
            seeded.push(k.to_string());
            changed = true;
        } else if let Some(v) = own.get(k) {
            values.insert(k.to_string(), v.clone());
            seeded.push(k.to_string());
            changed = true;
        }
    }
    if changed {
        values.insert(SEEDED.to_string(), seeded.join(","));
        write(&path, &values);
    }
}

/// Brings the shared settings into a tool's own: every shared key as the family has it (absent is "follow the
/// system", or the default). Returns the keys that changed, with their new values.
pub fn follow(own: &mut BTreeMap<String, String>, shared: &BTreeMap<String, String>) -> Vec<(String, Option<String>)> {
    let mut changed = Vec::new();
    for k in SHARED_KEYS {
        let now = shared.get(k).cloned();
        if own.get(k) != now.as_ref() {
            match &now {
                Some(v) => own.insert(k.to_string(), v.clone()),
                None => own.remove(k),
            };
            changed.push((k.to_string(), now));
        }
    }
    changed
}

/// A tool that keeps its own settings joins the family's as it starts: it brings its choices in, then takes the
/// family's. Returns the shared folder, for `set_setting` and `watch_settings`.
pub fn join(tool_env: &str, own: &mut BTreeMap<String, String>) -> PathBuf {
    let dir = dir(tool_env);
    let _ = JOINED.set(dir.clone());
    seed_settings(&dir, own);
    if let Some(shared) = settings(&dir) {
        follow(own, &shared);
    }
    dir
}

/// The shared settings as a page wants them: every shared key, with null for "follow the system".
pub fn page_values(own: &BTreeMap<String, String>) -> serde_json::Value {
    SHARED_KEYS.iter().map(|k| (k.to_string(), own.get(*k).cloned().into())).collect::<serde_json::Map<_, _>>().into()
}

/// Calls back when another program changes the shared settings or the shared list.
pub fn watch(
    dir: &Path,
    on_settings: impl Fn() + Send + 'static,
    on_recents: impl Fn() + Send + 'static,
) -> Vec<FileWatch> {
    let _ = std::fs::create_dir_all(dir);
    [watcher::watch(&settings_file(dir), on_settings), watcher::watch(&recents_file(dir), on_recents)]
        .into_iter()
        .flatten()
        .collect()
}

/// Calls back when another program changes the shared settings (for a tool that keeps its own recent list).
pub fn watch_settings(dir: &Path, on_settings: impl Fn() + Send + 'static) -> Option<FileWatch> {
    let _ = std::fs::create_dir_all(dir);
    watcher::watch(&settings_file(dir), on_settings)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_renamed_file_keeps_its_place_on_a_list_under_its_new_name() {
        let mut list: Vec<String> = ["C:/a/new.pdf", "C:/a/old.pdf", "C:/b/x.pdf"].map(String::from).into();
        rename_in(&mut list, |p| p, "C:/a/old.pdf", "C:/a/new.pdf");
        // the entry that already had the new name is this file now: one entry, where the renamed one stood
        assert_eq!(list, ["C:/a/new.pdf", "C:/b/x.pdf"]);
        let mut list: Vec<String> = ["C:/a/x.pdf", "C:/a/old.pdf"].map(String::from).into();
        rename_in(&mut list, |p| p, "C:/a/old.pdf", "C:/a/renamed.pdf");
        assert_eq!(list, ["C:/a/x.pdf", "C:/a/renamed.pdf"]);
        // only its case changed: the same entry, renamed
        let mut list: Vec<String> = ["C:/a/report.pdf", "C:/a/y.pdf"].map(String::from).into();
        rename_in(&mut list, |p| p, "C:/a/report.pdf", "C:/a/Report.pdf");
        assert_eq!(list, ["C:/a/Report.pdf", "C:/a/y.pdf"]);
    }

    #[test]
    fn a_full_list_loses_the_oldest_file_of_the_tool_with_the_most() {
        let file = |tool: &str, n: usize| Recent { path: format!("C:/{tool}/{n}"), tool: tool.to_string(), at: 0 };
        // newest first: a hundred pictures paged through after two older documents
        let mut list: Vec<Recent> = (0..100).map(|n| file("Image", n)).collect();
        list.extend([file("Text", 0), file("Text", 1)]);
        trim(&mut list, 10);
        assert_eq!(list.len(), 10);
        assert_eq!(list[..8], (0..8).map(|n| file("Image", n)).collect::<Vec<_>>());
        assert_eq!(list[8..], [file("Text", 0), file("Text", 1)]);
        // even: the one furthest down goes
        let mut list = vec![file("PDF", 0), file("Text", 0), file("PDF", 1), file("Text", 1)];
        trim(&mut list, 3);
        assert_eq!(list, [file("PDF", 0), file("Text", 0), file("PDF", 1)]);
        // room left: nothing goes
        trim(&mut list, 3);
        assert_eq!(list.len(), 3);
    }

    fn own(pairs: &[(&str, &str)]) -> BTreeMap<String, String> {
        pairs.iter().map(|(k, v)| (k.to_string(), v.to_string())).collect()
    }
    fn fresh(name: &str) -> PathBuf {
        let d = std::env::temp_dir().join(format!("dotany-family-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&d);
        d
    }

    #[test]
    fn versions_compare_number_by_number() {
        assert!(newer("1.0.3", "1.0.2"));
        assert!(newer("1.0.10", "1.0.9"));
        assert!(newer("1.1", "1.0.9"));
        assert!(newer("2.0.0", "1.99.99"));
        assert!(!newer("1.0.3", "1.0.3"));
        assert!(!newer("1.0.2", "1.0.3"));
        assert!(!newer("1.0", "1.0.0"));
        assert!(!newer("1.0.3-beta", "1.0.3"));
    }

    #[test]
    fn an_update_is_for_the_tools_it_brings_newer_versions_of() {
        let dir = fresh("update");
        assert_eq!(update_ready(&dir), None, "nothing waits before DotAny says so");
        let ready = UpdateReady {
            version: "1.0.4".into(),
            tools: [("Text".to_string(), "1.0.4".to_string()), ("3D".to_string(), "1.0.4".to_string())].into(),
        };
        set_update_ready(&dir, Some(&ready));
        assert_eq!(update_ready(&dir), Some(ready.clone()));
        assert_eq!(update_for(&dir, "Text", "1.0.3").as_deref(), Some("1.0.4"));
        assert_eq!(update_for(&dir, "3D", "1.0.3").as_deref(), Some("1.0.4"));
        assert_eq!(update_for(&dir, "Sheets", "1.0.3"), None, "a tool the update doesn't change isn't told");
        assert_eq!(update_for(&dir, "Text", "1.0.4"), None, "once installed, the running version is that one");
        // the same again writes nothing, so a tool watching isn't told twice
        let before = std::fs::metadata(update_file(&dir)).unwrap().modified().unwrap();
        std::thread::sleep(std::time::Duration::from_millis(20));
        set_update_ready(&dir, Some(&ready));
        assert_eq!(std::fs::metadata(update_file(&dir)).unwrap().modified().unwrap(), before);
        set_update_ready(&dir, None);
        assert_eq!(update_ready(&dir), None);
        assert_eq!(update_for(&dir, "Text", "1.0.3"), None);
        // a file that can't be read is no update
        std::fs::write(update_file(&dir), "not json").unwrap();
        assert_eq!(update_for(&dir, "Text", "1.0.3"), None);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn offline_mode_is_on_only_when_the_shared_settings_say_on() {
        let dir = fresh("offline");
        assert!(!offline_in(&dir), "no shared settings yet");
        set_setting(&dir, OFFLINE, Some("on"));
        assert!(offline_in(&dir));
        set_setting(&dir, OFFLINE, None);
        assert!(!offline_in(&dir));
        set_setting(&dir, OFFLINE, Some("off"));
        assert!(!offline_in(&dir));
    }

    #[test]
    fn a_file_from_before_brings_in_only_the_newly_shared_keys() {
        let dir = fresh("before");
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(settings_file(&dir), r#"{"dotany-theme":"dark"}"#).unwrap();
        seed_settings(&dir, &own(&[("dotany-sound", "on"), ("dotany-labels", "off"), ("recorder-mic", "x")]));
        let s = settings(&dir).unwrap();
        assert_eq!(s.get("dotany-theme").map(String::as_str), Some("dark"));
        assert_eq!(s.get("dotany-sound"), None, "sound was shared already: the family's choice (none) stands");
        assert_eq!(
            s.get("dotany-labels").map(String::as_str),
            Some("off"),
            "labels weren't: this tool's choice comes in"
        );
        assert_eq!(s.get("recorder-mic"), None, "a tool's own setting stays its own");
        // a second tool's older choice doesn't overwrite it
        seed_settings(&dir, &own(&[("dotany-labels", "on")]));
        assert_eq!(settings(&dir).unwrap().get("dotany-labels").map(String::as_str), Some("off"));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn what_someone_set_is_never_brought_in_again() {
        let dir = fresh("set");
        seed_settings(&dir, &BTreeMap::new());
        set_setting(&dir, "dotany-autosave", None);
        seed_settings(&dir, &own(&[("dotany-autosave", "on")]));
        assert_eq!(settings(&dir).unwrap().get("dotany-autosave"), None, "turned off, stays off");
        // a key nobody has set or brought in yet takes the next tool's choice
        seed_settings(&dir, &own(&[("dotany-labels", "off")]));
        assert_eq!(settings(&dir).unwrap().get("dotany-labels").map(String::as_str), Some("off"));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn follow_reports_what_changed() {
        let mut mine = own(&[("dotany-labels", "off"), ("dotany-theme", "dark"), ("video-volume", "0.5")]);
        let changed = follow(&mut mine, &own(&[("dotany-theme", "dark"), ("dotany-sound", "on")]));
        assert_eq!(
            changed,
            vec![("dotany-sound".to_string(), Some("on".to_string())), ("dotany-labels".to_string(), None)]
        );
        assert_eq!(mine, own(&[("dotany-sound", "on"), ("dotany-theme", "dark"), ("video-volume", "0.5")]));
    }
}
