//! Everything DotAny writes to the registry, all under HKEY_CURRENT_USER: DotAny installs for one person and asks for
//! no administrator rights. Tests set DOTANY_SETUP_HIVE to a throwaway key (`Software\DotAnySetupTest\<id>`); every
//! path below is then written inside it instead, so a test never touches the real keys.
//!
//! What gets written for each tool, so Windows lists it under "Open with" and on the Default apps page, and opens the
//! types it takes in it:
//! - `Software\Classes\DotAny.<Tool>.<ext>`: a ProgID with an icon and an open command (ours alone).
//! - `Software\Classes\.<ext>\OpenWithProgids`: one value naming that ProgID (the key is shared with other programs).
//! - `Software\Classes\.<ext>`'s default value = that ProgID, by the release's claim rules (`claim` in payload.json).
//!   A type in `never` (html, htm…) is only listed. One in `polite` (code and
//!   data files) becomes ours only while neither HKCU nor HKLM names another program there. Every other type becomes
//!   ours: a program the person had in HKCU waits in the same key, value `DotAny.Before`, and is put back when DotAny
//!   goes; one set for the whole computer (HKLM) needs nothing, since ours only stands over it. A choice the person made
//!   in Windows (`UserChoice`) always comes first, and is never touched. Put back or removed only while the value still
//!   names us; a program that took the type after us keeps it, through upgrades too.
//! - `Software\Classes\.<ext>\DotAny.<Tool>.<ext>\ShellNew`: a copy of the "New" entry of the program the type had (ours
//!   alone). Explorer's New menu reads `ShellNew` under the ProgID the type's default value names, so once that value
//!   names us, a type that had its entry only under its earlier program's ProgID (Word, Excel, PowerPoint, WPS keep
//!   theirs there) would drop out of the menu.
//! - `Software\Classes\Applications\dotany-<tool>.exe`: the program's name and the types it supports (ours alone).
//! - `Software\DotAny\<Tool>\Capabilities` and a value in `Software\RegisteredApplications`, for the Default apps page.
//! - `Software\Microsoft\Windows\CurrentVersion\Uninstall\DotAny`: the entry in Settings → Apps.
//! - `Software\Microsoft\Windows\CurrentVersion\Run`, value `DotAny`: start the hub with Windows, if switched on.
//! - `Software\Microsoft\Windows NT\CurrentVersion\Fonts`, one value per HarmonyOS Sans file (`DotAny <file> (TrueType)`):
//!   they become the person's own Windows fonts where they are, in `<root>\fonts` beside their licence, without a copy.
//!   Every DotAny page then uses the one copy Windows keeps for all programs instead of loading the files itself. The
//!   values are ours alone, so a font the person installed is never touched.

use crate::manifest::{ClaimRules, Component, RegItem};
use std::io;
use std::path::Path;
use winreg::enums::{
    HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE, KEY_READ, KEY_WRITE, REG_DWORD, REG_NONE, RegDisposition, RegType,
};
use winreg::{RegKey, RegValue};

pub const UNINSTALL: &str = r"Software\Microsoft\Windows\CurrentVersion\Uninstall\DotAny";
pub const RUN: &str = r"Software\Microsoft\Windows\CurrentVersion\Run";
pub const OURS: &str = r"Software\DotAny";
pub const REGISTERED: &str = r"Software\RegisteredApplications";
pub const CLASSES: &str = r"Software\Classes";
pub const FONTS: &str = r"Software\Microsoft\Windows NT\CurrentVersion\Fonts";

/// A family font that becomes a Windows font: HarmonyOS Sans SC, 17 MB, which every page would otherwise load for
/// itself, and the fonts one language needs (HarmonyOS Sans TC, Noto Sans JP DotAny, Pretendard). Stack Sans and Onest
/// DotAny stay fonts only the pages load (0.26 MB and 30 KB, nothing to save), so they never sit in the person's font
/// menus beside a Stack Sans or an Onest of their own.
pub fn is_font(path: &str) -> bool {
    let p = path.replace('\\', "/").to_ascii_lowercase();
    let Some(file) = p.strip_prefix("fonts/") else { return false };
    ["harmonyos", "notosansjp-dotany-", "pretendard-"].iter().any(|f| file.starts_with(f))
        && (file.ends_with(".ttf") || file.ends_with(".otf"))
}

/// The value that makes one font file a Windows font for this person.
pub fn font_value(path: &str) -> String {
    let file = path.replace('\\', "/");
    let stem = file.rsplit('/').next().unwrap_or(&file);
    let (stem, ext) = stem.rsplit_once('.').unwrap_or((stem, ""));
    format!("DotAny {stem} ({})", if ext.eq_ignore_ascii_case("otf") { "OpenType" } else { "TrueType" })
}

/// In a type's own key while we are its default: the program the person had before, put back when we go.
pub const BEFORE: &str = "DotAny.Before";

#[derive(Clone, Debug)]
pub enum Data {
    Sz(String),
    Dword(u32),
    /// A value with no data, as OpenWithProgids wants.
    Empty,
    /// A value copied as it was found, whatever its type.
    Raw(RegType, Vec<u8>),
}

#[derive(Clone, Debug)]
pub struct Write {
    /// Relative to the tree's key for a tree, or the whole key for a value.
    pub key: String,
    /// "" is the key's default value.
    pub name: String,
    pub data: Data,
}

#[derive(Clone, Debug)]
pub enum Op {
    Tree { key: String, values: Vec<Write> },
    Value(Write),
}

impl Op {
    pub fn item(&self) -> RegItem {
        match self {
            Op::Tree { key, .. } => RegItem::Tree { key: key.clone() },
            Op::Value(w) => RegItem::Value { key: w.key.clone(), name: w.name.clone() },
        }
    }
}

/// Where keys are written: HKCU itself, or a test's throwaway key inside it.
#[derive(Clone)]
pub struct Hive {
    prefix: String,
}

impl Hive {
    pub fn from_env() -> Hive {
        let prefix = std::env::var("DOTANY_SETUP_HIVE").unwrap_or_default().trim_matches('\\').to_string();
        Hive { prefix }
    }
    /// A test's throwaway key inside HKCU, as `DOTANY_SETUP_HIVE` names one.
    #[cfg(test)]
    pub fn test(prefix: &str) -> Hive {
        Hive { prefix: prefix.trim_matches('\\').to_string() }
    }
    pub fn is_test(&self) -> bool {
        !self.prefix.is_empty()
    }
    pub fn path(&self, key: &str) -> String {
        if self.prefix.is_empty() { key.to_string() } else { format!("{}\\{}", self.prefix, key) }
    }
    fn hkcu() -> RegKey {
        RegKey::predef(HKEY_CURRENT_USER)
    }
    pub fn exists(&self, key: &str) -> bool {
        Self::hkcu().open_subkey_with_flags(self.path(key), KEY_READ).is_ok()
    }
    pub fn read(&self, key: &str, name: &str) -> Option<String> {
        Self::hkcu().open_subkey_with_flags(self.path(key), KEY_READ).ok()?.get_value::<String, _>(name).ok()
    }
    /// A value the whole computer has, in HKLM, which is only ever read. A test reads `<its key>-machine` in HKCU
    /// instead, so what this computer happens to have can't change a test, and a test can play a system default.
    pub fn read_machine(&self, key: &str, name: &str) -> Option<String> {
        self.open(key, true)?.get_value::<String, _>(name).ok()
    }
    /// Opens a key to read: this person's (HKCU), or the whole computer's (HKLM, or a test's `<its key>-machine`).
    fn open(&self, key: &str, machine: bool) -> Option<RegKey> {
        let (hive, path) = match (machine, self.prefix.is_empty()) {
            (false, _) => (Self::hkcu(), self.path(key)),
            (true, true) => (RegKey::predef(HKEY_LOCAL_MACHINE), key.to_string()),
            (true, false) => (Self::hkcu(), format!("{}-machine\\{}", self.prefix, key)),
        };
        hive.open_subkey_with_flags(path, KEY_READ).ok()
    }
    /// Every value in a key and the keys below it, exactly as found, with `key` relative to the one read. Empty when
    /// the key isn't there.
    pub fn read_tree(&self, key: &str, machine: bool) -> Vec<Write> {
        fn collect(k: &RegKey, at: &str, out: &mut Vec<Write>) {
            for (name, v) in k.enum_values().flatten() {
                out.push(Write { key: at.to_string(), name, data: Data::Raw(v.vtype, v.bytes) });
            }
            for sub in k.enum_keys().flatten() {
                if let Ok(s) = k.open_subkey_with_flags(&sub, KEY_READ) {
                    collect(&s, &if at.is_empty() { sub } else { format!("{at}\\{sub}") }, out);
                }
            }
        }
        let mut out = Vec::new();
        if let Some(k) = self.open(key, machine) {
            collect(&k, "", &mut out);
        }
        out
    }
    pub fn has_value(&self, key: &str, name: &str) -> bool {
        Self::hkcu()
            .open_subkey_with_flags(self.path(key), KEY_READ)
            .map(|k| k.get_raw_value(name).is_ok())
            .unwrap_or(false)
    }

    fn set(key: &RegKey, name: &str, data: &Data) -> io::Result<()> {
        match data {
            Data::Sz(s) => key.set_value(name, s),
            Data::Dword(d) => key.set_raw_value(name, &RegValue { vtype: REG_DWORD, bytes: d.to_le_bytes().to_vec() }),
            Data::Empty => key.set_raw_value(name, &RegValue { vtype: REG_NONE, bytes: vec![] }),
            Data::Raw(vtype, bytes) => {
                key.set_raw_value(name, &RegValue { vtype: vtype.clone(), bytes: bytes.clone() })
            }
        }
    }

    /// Creates the keys above `key` that aren't there yet, and says which: they are ours to remove once empty.
    fn make_parents(&self, key: &str) -> io::Result<Vec<String>> {
        let mut created = Vec::new();
        let parts: Vec<&str> = key.split('\\').collect();
        for n in 1..parts.len() {
            let partial = parts[..n].join("\\");
            let (_, how) = Self::hkcu().create_subkey(self.path(&partial))?;
            if matches!(how, RegDisposition::REG_CREATED_NEW_KEY) {
                created.push(partial);
            }
        }
        Ok(created)
    }

    /// Writes one op. Returns the keys it had to create to hold it (outermost first), which are ours to remove later.
    pub fn apply(&self, op: &Op) -> io::Result<Vec<String>> {
        match op {
            Op::Tree { key, values } => {
                // a tree is ours alone: what was there from an earlier install goes, so nothing stale is left inside
                self.remove_tree(key)?;
                let created = self.make_parents(key)?;
                let (base, _) = Self::hkcu().create_subkey(self.path(key))?;
                for w in values {
                    let k = if w.key.is_empty() {
                        base.open_subkey_with_flags("", KEY_WRITE)?
                    } else {
                        base.create_subkey(&w.key)?.0
                    };
                    Self::set(&k, &w.name, &w.data)?;
                }
                Ok(created)
            }
            Op::Value(w) => {
                let mut created = self.make_parents(&w.key)?;
                let (key, how) = Self::hkcu().create_subkey(self.path(&w.key))?;
                if matches!(how, RegDisposition::REG_CREATED_NEW_KEY) {
                    created.push(w.key.clone());
                }
                Self::set(&key, &w.name, &w.data)?;
                Ok(created)
            }
        }
    }

    pub fn remove_tree(&self, key: &str) -> io::Result<()> {
        match Self::hkcu().delete_subkey_all(self.path(key)) {
            Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(()),
            other => other,
        }
    }

    pub fn remove_value(&self, key: &str, name: &str) -> io::Result<()> {
        let Ok(k) = Self::hkcu().open_subkey_with_flags(self.path(key), KEY_WRITE) else { return Ok(()) };
        match k.delete_value(name) {
            Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(()),
            other => other,
        }
    }

    /// Removes a key we created, but only once nothing else lives in it.
    pub fn remove_if_empty(&self, key: &str) -> bool {
        let Ok(k) = Self::hkcu().open_subkey_with_flags(self.path(key), KEY_READ) else { return true };
        let empty = k.enum_keys().next().is_none() && k.enum_values().next().is_none();
        drop(k);
        empty && Self::hkcu().delete_subkey(self.path(key)).is_ok()
    }

    pub fn remove(&self, item: &RegItem) -> io::Result<()> {
        match item {
            RegItem::Tree { key } => self.remove_tree(key),
            // a file type's default: put back the program it had before us, while it is still ours; a program that
            // has taken it since keeps it
            RegItem::Value { key, name } if name.is_empty() && is_type_key(key) => {
                if !self.read(key, "").is_some_and(|v| is_ours(&v)) {
                    return self.remove_value(key, BEFORE);
                }
                match self.read(key, BEFORE).filter(|v| !v.is_empty()) {
                    Some(before) => Self::set(&Self::hkcu().create_subkey(self.path(key))?.0, "", &Data::Sz(before))?,
                    None => self.remove_value(key, "")?,
                }
                self.remove_value(key, BEFORE)
            }
            // what waits there goes with the default above, whichever of the two is removed first
            RegItem::Value { key, name }
                if name == BEFORE && is_type_key(key) && self.read(key, "").is_some_and(|v| is_ours(&v)) =>
            {
                Ok(())
            }
            RegItem::Value { key, name } => self.remove_value(key, name),
        }
    }

    /// Removes the created keys that are empty now, deepest first, keeping the ones still in `keep`. Answers the ones
    /// still there, in their first order.
    pub fn sweep(&self, created: &[String], keep: &[String]) -> Vec<String> {
        let mut sorted: Vec<&String> = created.iter().collect();
        sorted.sort_by_key(|k| std::cmp::Reverse(k.matches('\\').count()));
        let mut gone = Vec::new();
        for key in sorted {
            if !keep.contains(key) && self.remove_if_empty(key) {
                gone.push(key.clone());
            }
        }
        created.iter().filter(|k| !gone.contains(k)).cloned().collect()
    }
}

/// One of our ProgIDs: `DotAny.<Tool>.<ext>`.
pub fn is_ours(progid: &str) -> bool {
    progid.starts_with("DotAny.")
}

/// A `polite` type becomes ours only while no other program is its default: not for this person (HKCU) and not for the
/// whole computer (HKLM). An empty value, or one of ours, names nobody else.
pub fn may_claim(user: Option<&str>, machine: Option<&str>) -> bool {
    [user, machine].into_iter().flatten().all(|v| v.is_empty() || is_ours(v))
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Claim {
    Never,
    Polite,
    Take,
}

pub fn claim_for(rules: &ClaimRules, ext: &str) -> Claim {
    let has = |list: &[String]| list.iter().any(|e| e.eq_ignore_ascii_case(ext));
    if has(&rules.never) {
        Claim::Never
    } else if has(&rules.polite) {
        Claim::Polite
    } else {
        Claim::Take
    }
}

/// What to write for a type's default, from what is there now: None to leave it, or the ProgID and the program to keep
/// in `DotAny.Before`. `had_it`: the earlier install (an upgrade) was its default, so a program there now took it from
/// us, and keeps it. `before`: what already waits in the key from that earlier install.
pub fn claim_write(
    claim: Claim,
    user: Option<&str>,
    machine: Option<&str>,
    before: Option<&str>,
    had_it: bool,
) -> Option<Option<String>> {
    let someone = user.filter(|v| !v.is_empty() && !is_ours(v));
    match claim {
        Claim::Never => None,
        Claim::Polite => may_claim(user, machine).then_some(None),
        Claim::Take if someone.is_some() && had_it => None,
        Claim::Take => Some(someone.or(before.filter(|v| !v.is_empty())).map(String::from)),
    }
}

/// The "New" menu entry of the program a type had before us, to copy under our ProgID: looked for under each of
/// `programs` (the earlier programs, nearest first), this person's keys before the computer's. Empty when none has one,
/// as when the entry sits in the type's own key (`.<ext>\ShellNew`), where Explorer finds it whoever is the default.
pub fn earlier_shell_new(hive: &Hive, type_key: &str, programs: &[Option<&str>]) -> Vec<Write> {
    for p in programs.iter().flatten().filter(|p| !p.is_empty() && !is_ours(p)) {
        for machine in [false, true] {
            let found = hive.read_tree(&format!(r"{type_key}\{p}\ShellNew"), machine);
            if !found.is_empty() {
                return found;
            }
        }
    }
    Vec::new()
}

// `Software\Classes\.<ext>`: whose default value says which program opens that type
fn is_type_key(key: &str) -> bool {
    key.strip_prefix(CLASSES)
        .and_then(|k| k.strip_prefix("\\."))
        .is_some_and(|ext| !ext.is_empty() && !ext.contains('\\'))
}

fn sz(key: &str, name: &str, value: impl Into<String>) -> Write {
    Write { key: key.to_string(), name: name.to_string(), data: Data::Sz(value.into()) }
}

pub fn progid(c: &Component, ext: &str) -> String {
    format!("{}{}", progid_prefix(&c.name), ext)
}

/// What every ProgID of the tool called `name` starts with: `DotAny.Text.`, `DotAny.3D.`.
pub fn progid_prefix(name: &str) -> String {
    format!("DotAny.{}.", name.replace(' ', ""))
}

pub struct Facts<'a> {
    pub root: &'a Path,
    pub version: &'a str,
    /// the language the registry's file-type names are written in (words.rs CODES)
    pub lang: &'a str,
    pub size_kb: u32,
    pub date: &'a str,
}

/// Everything one install writes, for these components. The Run value is separate: see `autostart`. `had`: what the
/// earlier install wrote, on an upgrade.
pub fn registration(
    hive: &Hive,
    facts: &Facts,
    components: &[&Component],
    rules: &ClaimRules,
    had: &[RegItem],
) -> Vec<Op> {
    let root = facts.root.display().to_string();
    let mut ops = Vec::new();
    let mut ours = vec![sz("", "InstallLocation", &root), sz("", "Version", facts.version)];
    for c in components {
        for f in c.files.iter().filter(|f| is_font(f)) {
            ops.push(Op::Value(sz(FONTS, &font_value(f), facts.root.join(f.replace('/', "\\")).display().to_string())));
        }
    }
    for c in components {
        let Some(exe) = &c.exe else { continue };
        if c.formats.is_empty() {
            continue;
        }
        let path = facts.root.join(exe).display().to_string();
        let open = format!("\"{path}\" \"%1\"");
        let icon = format!("\"{path}\",0");
        let app = format!("DotAny {}", c.name);
        for ext in &c.formats {
            let id = progid(c, ext);
            let kind = crate::words::file_kind(facts.lang, ext);
            ops.push(Op::Tree {
                key: format!(r"{CLASSES}\{id}"),
                values: vec![sz("", "", kind), sz("DefaultIcon", "", &icon), sz(r"shell\open\command", "", &open)],
            });
            ops.push(Op::Value(Write {
                key: format!(r"{CLASSES}\.{ext}\OpenWithProgids"),
                name: id.clone(),
                data: Data::Empty,
            }));
            let type_key = format!(r"{CLASSES}\.{ext}");
            let had_it = had.contains(&RegItem::Value { key: type_key.clone(), name: String::new() });
            let (user, machine, before) =
                (hive.read(&type_key, ""), hive.read_machine(&type_key, ""), hive.read(&type_key, BEFORE));
            if let Some(keep) =
                claim_write(claim_for(rules, ext), user.as_deref(), machine.as_deref(), before.as_deref(), had_it)
            {
                // Explorer's New menu follows the default value to `ShellNew` under the ProgID it names: the earlier
                // program's entry comes along under ours, or the type leaves the menu
                let shell_new = earlier_shell_new(hive, &type_key, &[keep.as_deref(), machine.as_deref()]);
                if !shell_new.is_empty() {
                    let values = shell_new
                        .into_iter()
                        .map(|w| Write {
                            key: if w.key.is_empty() { "ShellNew".into() } else { format!(r"ShellNew\{}", w.key) },
                            ..w
                        })
                        .collect();
                    ops.push(Op::Tree { key: format!(r"{type_key}\{id}"), values });
                }
                if let Some(keep) = keep {
                    ops.push(Op::Value(sz(&type_key, BEFORE, keep)));
                }
                ops.push(Op::Value(sz(&type_key, "", id)));
            }
        }
        let mut apps =
            vec![sz("", "FriendlyAppName", &app), sz("DefaultIcon", "", &icon), sz(r"shell\open\command", "", &open)];
        apps.extend(c.formats.iter().map(|e| sz("SupportedTypes", &format!(".{e}"), "")));
        ops.push(Op::Tree { key: format!(r"{CLASSES}\Applications\{exe}"), values: apps });
        let caps = format!(r"{}\Capabilities", c.name);
        ours.push(sz(&caps, "ApplicationName", &app));
        ours.push(sz(&caps, "ApplicationDescription", &app));
        ours.push(sz(&caps, "ApplicationIcon", &icon));
        ours.extend(c.formats.iter().map(|e| sz(&format!(r"{caps}\FileAssociations"), &format!(".{e}"), progid(c, e))));
        ops.push(Op::Value(sz(REGISTERED, &app, hive.path(&format!(r"{OURS}\{caps}")))));
    }
    ops.push(Op::Tree { key: OURS.to_string(), values: ours });
    let uninstaller = facts.root.join("uninstall.exe").display().to_string();
    ops.push(Op::Tree {
        key: UNINSTALL.to_string(),
        values: vec![
            sz("", "DisplayName", "DotAny"),
            sz("", "DisplayVersion", facts.version),
            sz("", "Publisher", "DotAny"),
            sz("", "DisplayIcon", format!("\"{uninstaller}\",0")),
            sz("", "InstallLocation", &root),
            sz("", "InstallDate", facts.date.replace('-', "")),
            sz("", "UninstallString", format!("\"{uninstaller}\"")),
            sz("", "QuietUninstallString", format!("\"{uninstaller}\" --quiet")),
            Write { key: String::new(), name: "EstimatedSize".into(), data: Data::Dword(facts.size_kb) },
            Write { key: String::new(), name: "NoModify".into(), data: Data::Dword(1) },
            Write { key: String::new(), name: "NoRepair".into(), data: Data::Dword(1) },
        ],
    });
    ops
}

/// Start the hub with Windows. `--autostart` asks it to get ready without a window; the hub's own settings switch
/// writes the same value.
pub fn autostart(root: &Path) -> Op {
    Op::Value(sz(RUN, "DotAny", format!("\"{}\" --autostart", root.join("dotany.exe").display())))
}

/// The user's environment, where PATH lives.
pub const ENVIRONMENT: &str = "Environment";

/// Where the `dotany` command is installed: a folder of its own, so PATH gains only that one program.
pub const BIN: &str = "bin";

fn same_dir(a: &str, b: &str) -> bool {
    let norm = |s: &str| s.trim().trim_end_matches(['\\', '/']).to_ascii_lowercase();
    !a.trim().is_empty() && norm(a) == norm(b)
}

/// PATH with `dir` added at its end, or `None` when it is already there.
pub fn path_with(old: &str, dir: &str) -> Option<String> {
    if old.split(';').any(|p| same_dir(p, dir)) {
        return None;
    }
    let old = old.trim_end_matches(';');
    Some(if old.is_empty() { dir.to_string() } else { format!("{old};{dir}") })
}

/// PATH without `dir`, every other entry as it was, or `None` when it isn't there.
pub fn path_without(old: &str, dir: &str) -> Option<String> {
    if !old.split(';').any(|p| same_dir(p, dir)) {
        return None;
    }
    Some(old.split(';').filter(|p| !same_dir(p, dir)).collect::<Vec<_>>().join(";"))
}

impl Hive {
    /// The user's PATH as stored, and whether it is the kind that expands %VARIABLES% (it usually is).
    fn user_path(&self) -> (String, bool) {
        let Ok(k) = Self::hkcu().open_subkey_with_flags(self.path(ENVIRONMENT), KEY_READ) else {
            return (String::new(), true);
        };
        match k.get_raw_value("Path") {
            Ok(v) => {
                let words: Vec<u16> = v.bytes.chunks_exact(2).map(|c| u16::from_le_bytes([c[0], c[1]])).collect();
                let text = String::from_utf16_lossy(&words).trim_end_matches('\0').to_string();
                (text, v.vtype != winreg::enums::REG_SZ)
            }
            Err(_) => (String::new(), true),
        }
    }

    fn set_user_path(&self, value: &str, expand: bool) -> io::Result<()> {
        let (k, _) = Self::hkcu().create_subkey(self.path(ENVIRONMENT))?;
        if value.is_empty() {
            return match k.delete_value("Path") {
                Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(()),
                other => other,
            };
        }
        let bytes: Vec<u8> = value.encode_utf16().chain(Some(0)).flat_map(u16::to_le_bytes).collect();
        let vtype = if expand { winreg::enums::REG_EXPAND_SZ } else { winreg::enums::REG_SZ };
        k.set_raw_value("Path", &RegValue { bytes: bytes.into(), vtype })
    }

    /// Puts `dir` on the user's PATH, once, after everything already there.
    pub fn put_on_path(&self, dir: &Path) -> io::Result<()> {
        let (old, expand) = self.user_path();
        match path_with(&old, &dir.display().to_string()) {
            Some(new) => self.set_user_path(&new, expand),
            None => Ok(()),
        }
    }

    /// Takes `dir` off the user's PATH, leaving every other entry as it was.
    pub fn take_off_path(&self, dir: &Path) -> io::Result<()> {
        let (old, expand) = self.user_path();
        match path_without(&old, &dir.display().to_string()) {
            Some(new) => self.set_user_path(&new, expand),
            None => Ok(()),
        }
    }
}

/// Tells running programs the environment changed, so a terminal opened afterwards finds the new PATH.
pub fn announce_environment() {
    use windows_sys::Win32::UI::WindowsAndMessaging::{
        HWND_BROADCAST, SMTO_ABORTIFHUNG, SendMessageTimeoutW, WM_SETTINGCHANGE,
    };
    let what: Vec<u16> = "Environment".encode_utf16().chain(Some(0)).collect();
    let mut result = 0usize;
    unsafe {
        SendMessageTimeoutW(
            HWND_BROADCAST,
            WM_SETTINGCHANGE,
            0,
            what.as_ptr() as isize,
            SMTO_ABORTIFHUNG,
            2000,
            &mut result,
        );
    }
}

/// Tells Explorer that file types changed, so icons and "Open with" catch up.
pub fn announce() {
    use windows_sys::Win32::UI::Shell::{SHCNE_ASSOCCHANGED, SHCNF_IDLIST, SHChangeNotify};
    unsafe { SHChangeNotify(SHCNE_ASSOCCHANGED as i32, SHCNF_IDLIST, std::ptr::null(), std::ptr::null()) };
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_command_folder_joins_path_once_and_leaves_alone() {
        let dir = r"E:\Programs\DotAny\bin";
        assert_eq!(path_with("%USERPROFILE%\\.cargo\\bin;", dir).unwrap(), format!("%USERPROFILE%\\.cargo\\bin;{dir}"));
        assert_eq!(path_with("", dir).unwrap(), dir);
        assert_eq!(path_with(&format!("x;{}\\", dir.to_uppercase()), dir), None);
        assert_eq!(path_without(&format!("x;{dir};y"), dir).unwrap(), "x;y");
        assert_eq!(path_without("x;y", dir), None);
    }

    #[test]
    fn path_keeps_its_kind_and_every_other_entry() {
        let key = format!(r"Software\DotAny-Test-Path-{}", std::process::id());
        let hive = Hive::test(&key);
        let dir = Path::new(r"C:\DotAny\bin");
        hive.set_user_path("%SystemRoot%\\tools", true).unwrap();
        hive.put_on_path(dir).unwrap();
        hive.put_on_path(dir).unwrap();
        assert_eq!(hive.user_path(), (r"%SystemRoot%\tools;C:\DotAny\bin".to_string(), true));
        hive.take_off_path(dir).unwrap();
        assert_eq!(hive.user_path(), (r"%SystemRoot%\tools".to_string(), true));
        let _ = RegKey::predef(HKEY_CURRENT_USER).delete_subkey_all(&key);
    }

    #[test]
    fn harmonyos_sans_becomes_the_persons_windows_font_where_it_is() {
        let fonts: Component = serde_json::from_value(serde_json::json!({
            "id": "fonts", "shared": true,
            "files": ["fonts/HarmonyOS_SansSC_Regular.ttf", "fonts/StackSansText-wght.ttf", "fonts/OFL-StackSans.txt"]
        }))
        .unwrap();
        let root = Path::new(r"E:\Home\x\AppData\Local\Programs\DotAny");
        let facts = Facts { root, version: "1.0.0", lang: "zh", size_kb: 1, date: "2000-01-02" };
        let values: Vec<(String, String)> =
            registration(&Hive { prefix: String::new() }, &facts, &[&fonts], &rules(), &[])
                .into_iter()
                .filter_map(|op| match op {
                    Op::Value(Write { key, name, data: Data::Sz(path) }) if key == FONTS => Some((name, path)),
                    _ => None,
                })
                .collect();
        assert_eq!(
            values,
            vec![(
                "DotAny HarmonyOS_SansSC_Regular (TrueType)".to_string(),
                r"E:\Home\x\AppData\Local\Programs\DotAny\fonts\HarmonyOS_SansSC_Regular.ttf".to_string()
            ),]
        );
        assert!(is_font("fonts/HarmonyOS_SansSC_Bold.ttf") && !is_font("fonts/StackSansHeadline-wght.ttf"));
        assert!(!is_font("fonts/OnestDotAny-wght.ttf"));
        assert!(!is_font("fonts/LICENSE-HarmonyOS-Sans.txt") && !is_font("dotany.exe"));
        // the fonts one language needs, and not their licences
        for f in [
            "fonts/HarmonyOS_Sans_TC.ttf",
            "fonts/NotoSansJP-DotAny-Regular.ttf",
            "fonts/NotoSansJP-DotAny-Bold.ttf",
            "fonts/Pretendard-Regular.otf",
            "fonts/Pretendard-Bold.otf",
        ] {
            assert!(is_font(f), "{f}");
        }
        assert!(
            !is_font("fonts/OFL-NotoSansJP.txt")
                && !is_font("fonts/OFL-Pretendard.txt")
                && !is_font("Pretendard-Bold.otf")
        );
        assert_eq!(font_value("fonts/Pretendard-Bold.otf"), "DotAny Pretendard-Bold (OpenType)");
        assert_eq!(font_value("fonts/HarmonyOS_Sans_TC.ttf"), "DotAny HarmonyOS_Sans_TC (TrueType)");
    }

    fn rules() -> ClaimRules {
        ClaimRules { never: vec!["html".into(), "nc".into()], polite: vec!["json".into(), "xml".into(), "yaml".into()] }
    }

    #[test]
    fn three_kinds_of_type() {
        let r = rules();
        assert_eq!(claim_for(&r, "html"), Claim::Never);
        assert_eq!(claim_for(&r, "HTML"), Claim::Never);
        assert_eq!(claim_for(&r, "json"), Claim::Polite);
        assert_eq!(claim_for(&r, "mod"), Claim::Take);
        assert_eq!(claim_for(&ClaimRules::default(), "html"), Claim::Take, "a release without lists takes everything");
    }

    #[test]
    fn a_polite_type_is_ours_only_while_nobody_else_is_its_default() {
        assert!(may_claim(None, None));
        assert!(may_claim(Some(""), Some("")));
        assert!(may_claim(Some("DotAny.Text.json"), None));
        assert!(may_claim(None, Some("DotAny.Text.json")));
        assert!(!may_claim(Some("VSCode.json"), None));
        assert!(!may_claim(None, Some("Windows.XmlFile")));
        assert!(!may_claim(Some("DotAny.Text.json"), Some("Windows.XmlFile")));
        assert!(!may_claim(Some(""), Some("SomeoneElse.json")));
    }

    #[test]
    fn what_each_kind_writes() {
        // never: nothing, whoever has it
        assert_eq!(claim_write(Claim::Never, None, None, None, false), None);
        assert_eq!(claim_write(Claim::Never, Some("DotAny.Text.html"), None, None, true), None);
        // polite: only with nobody else on either side, and nothing to keep
        assert_eq!(claim_write(Claim::Polite, None, None, None, false), Some(None));
        assert_eq!(claim_write(Claim::Polite, Some("VSCode.json"), None, None, false), None);
        assert_eq!(claim_write(Claim::Polite, None, Some("Windows.XmlFile"), None, false), None);
        // take: always; the person's program in HKCU is kept, the computer's in HKLM is only stood over
        assert_eq!(claim_write(Claim::Take, None, None, None, false), Some(None));
        assert_eq!(claim_write(Claim::Take, Some(""), None, None, false), Some(None));
        assert_eq!(claim_write(Claim::Take, Some("VLC.mod"), None, None, false), Some(Some("VLC.mod".into())));
        assert_eq!(claim_write(Claim::Take, None, Some("Windows.IsoFile"), None, false), Some(None));
        assert_eq!(
            claim_write(Claim::Take, Some("VLC.mod"), Some("Windows.ModFile"), None, false),
            Some(Some("VLC.mod".into()))
        );
        // an upgrade: still ours, and what waited keeps waiting
        assert_eq!(
            claim_write(Claim::Take, Some("DotAny.Audio.mod"), None, Some("VLC.mod"), true),
            Some(Some("VLC.mod".into()))
        );
        assert_eq!(claim_write(Claim::Take, Some("DotAny.Audio.mod"), None, None, true), Some(None));
        // an upgrade over a program that took it from us since: it keeps it
        assert_eq!(claim_write(Claim::Take, Some("Later.mod"), None, Some("VLC.mod"), true), None);
        // a type the earlier install didn't have: taken, keeping the program there
        assert_eq!(claim_write(Claim::Take, Some("Later.mod"), None, None, false), Some(Some("Later.mod".into())));
    }

    // install, upgrade and uninstall over a test hive, as the engine runs them: every kind of type, every kind of
    // default there before
    #[test]
    fn an_install_takes_its_types_and_the_uninstall_puts_the_earlier_programs_back() {
        let prefix = format!(r"Software\DotAnySetupTest\unit-claim-{}", std::process::id());
        let hive = Hive { prefix: prefix.clone() };
        let hkcu = RegKey::predef(HKEY_CURRENT_USER);
        let class = |ext: &str| format!(r"{CLASSES}\.{ext}");
        let put = |side: &str, ext: &str, value: &str| {
            hkcu.create_subkey(format!(r"{prefix}{side}\{}", class(ext)))
                .unwrap()
                .0
                .set_value("", &value.to_string())
                .unwrap()
        };
        put("", "voc", "Someone.voc"); // the person's program, in HKCU
        put("-machine", "au", "Windows.AuFile"); // the computer's, in HKLM
        put("", "it", ""); // an empty value
        put("", "xm", "DotAny.Audio.xm"); // ours already
        put("", "json", "VSCode.json"); // polite, the person's
        put("-machine", "xml", "Windows.XmlFile"); // polite, the computer's
        put("", "html", "MSEdgeHTM"); // never

        let c: Component = serde_json::from_value(serde_json::json!({
            "id": "audio", "name": "Audio", "exe": "dotany-audio.exe", "files": ["dotany-audio.exe"],
            "formats": ["mod", "voc", "au", "it", "xm", "json", "xml", "yaml", "html", "nc"]
        }))
        .unwrap();
        let r = rules();
        let facts =
            Facts { root: Path::new(r"C:\DotAny"), version: "1.0.0", lang: "en", size_kb: 1, date: "2000-01-02" };
        let default = |ext: &str| hive.read(&class(ext), "");
        let waiting = |ext: &str| hive.read(&class(ext), BEFORE);
        let ours = |ext: &str| Some(format!("DotAny.Audio.{ext}"));
        let s = |v: &str| Some(v.to_string());
        // as engine::commit: what the earlier install had and this one doesn't goes, then this one is written
        let install = |had: &[RegItem]| -> Vec<RegItem> {
            let ops = registration(&hive, &facts, &[&c], &r, had);
            let items: Vec<RegItem> = ops.iter().map(Op::item).collect();
            for item in had.iter().filter(|i| !items.contains(i)) {
                hive.remove(item).unwrap();
            }
            for op in &ops {
                hive.apply(op).unwrap();
            }
            items
        };

        let checked = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            let first = install(&[]);
            for ext in ["mod", "voc", "au", "it", "xm"] {
                assert_eq!(default(ext), ours(ext), ".{ext} is ours");
            }
            assert_eq!(waiting("voc"), s("Someone.voc"), "the person's program waits");
            for ext in ["mod", "au", "it", "xm", "yaml"] {
                assert_eq!(waiting(ext), None, ".{ext} has nothing waiting");
            }
            assert_eq!(default("yaml"), ours("yaml"), "polite, and nobody has it");
            assert_eq!(default("json"), s("VSCode.json"), "polite: the person's program stays");
            assert_eq!(default("xml"), None, "polite: the computer's program stays the default");
            assert_eq!(default("html"), s("MSEdgeHTM"), "never");
            assert_eq!(default("nc"), None, "never");

            // a program takes .mod after the install: the upgrade leaves it there, and .voc's program keeps waiting
            put("", "mod", "Later.mod");
            let second = install(&first);
            assert_eq!(default("mod"), s("Later.mod"));
            assert_eq!((default("voc"), waiting("voc")), (ours("voc"), s("Someone.voc")));
            assert_eq!(default("au"), ours("au"));

            // the uninstall, in the record's order and the other way round
            for order in [false, true] {
                // the second round over a fresh install, its record removed back to front
                let mut items = if order { install(&[]) } else { install(&second) };
                if order {
                    items.reverse();
                }
                for item in &items {
                    hive.remove(item).unwrap();
                }
                assert_eq!((default("voc"), waiting("voc")), (s("Someone.voc"), None), "the person's program is back");
                assert_eq!(default("mod"), s("Later.mod"), "the one that took it keeps it");
                for ext in ["au", "it", "xm", "yaml"] {
                    assert_eq!(default(ext), None, ".{ext}: ours is gone");
                    assert_eq!(waiting(ext), None);
                }
                assert_eq!(
                    hive.read_machine(&class("au"), ""),
                    s("Windows.AuFile"),
                    "the computer's was never touched"
                );
                assert_eq!((default("json"), default("html")), (s("VSCode.json"), s("MSEdgeHTM")));
                // the person's program in place again, for the second round
                put("", "voc", "Someone.voc");
            }
        }));
        let _ = hkcu.delete_subkey_all(&prefix);
        let _ = hkcu.delete_subkey_all(format!("{prefix}-machine"));
        let _ = hkcu.delete_subkey(r"Software\DotAnySetupTest"); // only goes while nothing else is in it
        if let Err(e) = checked {
            std::panic::resume_unwind(e);
        }
    }

    // Office keeps its New menu entry under its own ProgID (`.docx\Word.Document.12\ShellNew`), WPS too: once the type
    // is ours, the entry is copied under our ProgID, value types and all, and goes again with the uninstall
    #[test]
    fn a_type_taken_keeps_its_place_in_the_new_menu() {
        use winreg::enums::{REG_EXPAND_SZ, REG_SZ};
        let prefix = format!(r"Software\DotAnySetupTest\unit-shellnew-{}", std::process::id());
        let hive = Hive { prefix: prefix.clone() };
        let hkcu = RegKey::predef(HKEY_CURRENT_USER);
        let class = |ext: &str| format!(r"{CLASSES}\.{ext}");
        let key = |side: &str, k: &str| hkcu.create_subkey(format!(r"{prefix}{side}\{k}")).unwrap().0;
        let template = r"%ProgramFiles%\Microsoft Office\root\vfs\Windows\ShellNew\excel12.xlsx".to_string();
        // the computer's Office (HKLM): a template and a Config key below
        key("-machine", &class("xlsx")).set_value("", &"Excel.Sheet.12".to_string()).unwrap();
        let office = key("-machine", &format!(r"{}\Excel.Sheet.12\ShellNew", class("xlsx")));
        office.set_value("FileName", &template).unwrap(); // REG_SZ
        office
            .set_raw_value("IconPath", &RegValue { vtype: REG_EXPAND_SZ, bytes: utf16(r"%SystemRoot%\x.ico") })
            .unwrap();
        key("-machine", &format!(r"{}\Excel.Sheet.12\ShellNew\Config", class("xlsx")))
            .set_value("NoExtension", &String::new())
            .unwrap();
        // the person's WPS (HKCU), with an empty file as its entry
        key("", &class("docx")).set_value("", &"KWPS.Document.12".to_string()).unwrap();
        key("", &format!(r"{}\KWPS.Document.12\ShellNew", class("docx")))
            .set_value("NullFile", &String::new())
            .unwrap();
        // an entry in the type's own key: found whoever the default is, nothing to copy
        key("-machine", &class("pptx")).set_value("", &"PowerPoint.Show.12".to_string()).unwrap();
        key("-machine", &format!(r"{}\ShellNew", class("pptx"))).set_value("NullFile", &String::new()).unwrap();

        let c: Component = serde_json::from_value(serde_json::json!({
            "id": "text", "name": "Text", "exe": "dotany-text.exe", "files": ["dotany-text.exe"],
            "formats": ["xlsx", "docx", "pptx", "md"]
        }))
        .unwrap();
        let facts =
            Facts { root: Path::new(r"C:\DotAny"), version: "1.0.0", lang: "en", size_kb: 1, date: "2000-01-02" };
        let ours = |ext: &str| format!(r"{}\DotAny.Text.{ext}\ShellNew", class(ext));
        let install = |had: &[RegItem]| -> Vec<RegItem> {
            let ops = registration(&hive, &facts, &[&c], &rules(), had);
            let items: Vec<RegItem> = ops.iter().map(Op::item).collect();
            for item in had.iter().filter(|i| !items.contains(i)) {
                hive.remove(item).unwrap();
            }
            for op in &ops {
                hive.apply(op).unwrap();
            }
            items
        };

        let checked = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
            // a first install, then an upgrade over one
            for upgrade in [false, true] {
                let record = if upgrade { install(&install(&[])) } else { install(&[]) };
                assert_eq!(hive.read(&class("xlsx"), ""), Some("DotAny.Text.xlsx".into()));
                assert_eq!(hive.read(&ours("xlsx"), "FileName"), Some(template.clone()));
                let icon = hkcu.open_subkey(hive.path(&ours("xlsx"))).unwrap().get_raw_value("IconPath").unwrap();
                assert_eq!((icon.vtype, icon.bytes), (REG_EXPAND_SZ, utf16(r"%SystemRoot%\x.ico")), "copied as it was");
                assert!(hive.has_value(&format!(r"{}\Config", ours("xlsx")), "NoExtension"));
                let null = hkcu.open_subkey(hive.path(&ours("docx"))).unwrap().get_raw_value("NullFile").unwrap();
                assert_eq!(null.vtype, REG_SZ, "the person's program's entry");
                assert!(!hive.exists(&ours("pptx")), "its entry is in the type's own key");
                assert!(!hive.exists(&ours("md")), "no earlier program, no entry");

                for item in &record {
                    hive.remove(item).unwrap();
                }
                assert!(!hive.exists(&format!(r"{}\DotAny.Text.xlsx", class("xlsx"))), "ours goes");
                assert!(!hive.exists(&format!(r"{}\DotAny.Text.docx", class("docx"))));
                assert_eq!(hive.read(&class("docx"), ""), Some("KWPS.Document.12".into()));
                assert!(
                    hive.has_value(&format!(r"{}\KWPS.Document.12\ShellNew", class("docx")), "NullFile"),
                    "theirs stays"
                );
            }
        }));
        let _ = hkcu.delete_subkey_all(&prefix);
        let _ = hkcu.delete_subkey_all(format!("{prefix}-machine"));
        let _ = hkcu.delete_subkey(r"Software\DotAnySetupTest");
        if let Err(e) = checked {
            std::panic::resume_unwind(e);
        }
    }

    fn utf16(s: &str) -> Vec<u8> {
        s.encode_utf16().chain([0]).flat_map(u16::to_le_bytes).collect()
    }
}
