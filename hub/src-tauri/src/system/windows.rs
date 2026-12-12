//! What DotAny asks of Windows: starting with Windows, the right-click menu, which program opens a kind of file, the
//! version written into each tool's exe, and one DotAny at a time. Only the current user's part of the registry is
//! ever written, and only keys of our own, so turning a switch off takes away exactly what turning it on added.
//!
//! These variables point the program at throwaway keys under HKCU, for an automated test: DOTANY_HUB_RUN_KEY (Run), DOTANY_HUB_SHELL_ROOT (Software\Classes for
//! the menu), DOTANY_HUB_ASSOC_ROOT (where file types are looked up). With DOTANY_TEST set and no key given, the real
//! keys are never touched.

use std::path::{Path, PathBuf};
use windows_sys::Win32::Foundation::{CloseHandle, ERROR_ALREADY_EXISTS, ERROR_SUCCESS, GetLastError, HANDLE};
use windows_sys::Win32::System::Registry::{
    HKEY, HKEY_CLASSES_ROOT, HKEY_CURRENT_USER, KEY_READ, KEY_WRITE, REG_OPTION_NON_VOLATILE, REG_SZ, RegCloseKey,
    RegCreateKeyExW, RegDeleteTreeW, RegDeleteValueW, RegEnumValueW, RegOpenKeyExW, RegQueryValueExW, RegSetValueExW,
};

fn wide(s: &str) -> Vec<u16> {
    s.encode_utf16().chain(Some(0)).collect()
}

fn testing() -> bool {
    dotany_base::testing()
}

/// A key from the environment, else the real one; in a test without one, a harmless key of our own.
fn key_or(env: &str, real: &str, test: &str) -> (String, bool) {
    match std::env::var(env) {
        Ok(k) if !k.is_empty() => (k, false),
        _ if testing() => (test.to_string(), false),
        _ => (real.to_string(), true),
    }
}

// ---------- the registry, as little of it as we need ----------

pub fn read(root: HKEY, path: &str, name: Option<&str>) -> Option<String> {
    let mut key: HKEY = std::ptr::null_mut();
    let p = wide(path);
    unsafe {
        if RegOpenKeyExW(root, p.as_ptr(), 0, KEY_READ, &mut key) != ERROR_SUCCESS {
            return None;
        }
        let n = name.map(wide);
        let mut buf = vec![0u16; 2048];
        let mut len = (buf.len() * 2) as u32;
        let mut kind = 0u32;
        let r = RegQueryValueExW(
            key,
            n.as_ref().map_or(std::ptr::null(), |n| n.as_ptr()),
            std::ptr::null(),
            &mut kind,
            buf.as_mut_ptr() as *mut u8,
            &mut len,
        );
        RegCloseKey(key);
        if r != ERROR_SUCCESS {
            return None;
        }
        let n = (len as usize / 2).min(buf.len());
        Some(String::from_utf16_lossy(&buf[..n]).trim_end_matches('\0').to_string())
    }
}

fn write(path: &str, name: Option<&str>, value: &str) -> bool {
    let mut key: HKEY = std::ptr::null_mut();
    let p = wide(path);
    unsafe {
        if RegCreateKeyExW(
            HKEY_CURRENT_USER,
            p.as_ptr(),
            0,
            std::ptr::null(),
            REG_OPTION_NON_VOLATILE,
            KEY_WRITE,
            std::ptr::null(),
            &mut key,
            std::ptr::null_mut(),
        ) != ERROR_SUCCESS
        {
            return false;
        }
        let v = wide(value);
        let n = name.map(wide);
        let ok = RegSetValueExW(
            key,
            n.as_ref().map_or(std::ptr::null(), |n| n.as_ptr()),
            0,
            REG_SZ,
            v.as_ptr() as *const u8,
            (v.len() * 2) as u32,
        ) == ERROR_SUCCESS;
        RegCloseKey(key);
        ok
    }
}

fn delete_value(path: &str, name: &str) {
    let mut key: HKEY = std::ptr::null_mut();
    let p = wide(path);
    unsafe {
        if RegOpenKeyExW(HKEY_CURRENT_USER, p.as_ptr(), 0, KEY_WRITE, &mut key) == ERROR_SUCCESS {
            let n = wide(name);
            RegDeleteValueW(key, n.as_ptr());
            RegCloseKey(key);
        }
    }
}

fn delete_tree(path: &str) {
    let p = wide(path);
    unsafe {
        RegDeleteTreeW(HKEY_CURRENT_USER, p.as_ptr());
    }
}

fn exe() -> PathBuf {
    std::env::current_exe().unwrap_or_default()
}

// ---------- starting with Windows: DotAny only, never the tools ----------

const RUN_NAME: &str = "DotAny";

fn run_key() -> String {
    key_or("DOTANY_HUB_RUN_KEY", r"Software\Microsoft\Windows\CurrentVersion\Run", r"Software\DotAnyTest\Run").0
}

pub fn autostart() -> bool {
    if packaged() {
        return startup_task().and_then(|t| t.State()).is_ok_and(is_on);
    }
    read(HKEY_CURRENT_USER, &run_key(), Some(RUN_NAME)).is_some()
}

pub fn set_autostart(on: bool) -> bool {
    if packaged() {
        return set_startup_task(on);
    }
    let key = run_key();
    if on {
        write(&key, Some(RUN_NAME), &format!("\"{}\" --autostart", exe().display()))
    } else {
        delete_value(&key, RUN_NAME);
        true
    }
}

// A packaged DotAny (the Microsoft Store's) can't use the Run key: its write would land in the package's private copy of
// the registry, which Windows never reads at login. Its manifest declares a startup task instead (`STARTUP_TASK`, the
// same id as in installer/msix/manifest.mjs), and the switch asks Windows to turn that on or off. Turning it on can fail:
// once the person has turned DotAny off in Task Manager's Startup apps, or a policy has, only they can turn it back on
// there, and Windows answers with that state instead.

/// The startup task's id in the package's manifest.
const STARTUP_TASK: &str = "DotAnyStartup";

fn packaged() -> bool {
    dotany_base::platform::packaged()
}

fn startup_task() -> windows::core::Result<windows::ApplicationModel::StartupTask> {
    use windows::ApplicationModel::StartupTask;
    use windows::core::HSTRING;
    StartupTask::GetAsync(&HSTRING::from(STARTUP_TASK))?.join()
}

fn is_on(state: windows::ApplicationModel::StartupTaskState) -> bool {
    use windows::ApplicationModel::StartupTaskState;
    state == StartupTaskState::Enabled || state == StartupTaskState::EnabledByPolicy
}

fn set_startup_task(on: bool) -> bool {
    let Ok(task) = startup_task() else { return false };
    if on { task.RequestEnableAsync().and_then(|r| r.join()).is_ok_and(is_on) } else { task.Disable().is_ok() }
}

/// Whether Windows started this DotAny at login. DotAny from the installer is started with `--autostart` (the Run key's
/// command) and needs nothing here; a packaged one is started with no arguments, and only its activation says why.
pub fn started_at_login() -> bool {
    use windows::ApplicationModel::Activation::ActivationKind;
    use windows::ApplicationModel::AppInstance;
    packaged()
        && AppInstance::GetActivatedEventArgs().and_then(|a| a.Kind()).is_ok_and(|k| k == ActivationKind::StartupTask)
}

// ---------- updates of a packaged DotAny: the Microsoft Store's ----------

/// Asks the Microsoft Store whether it has a newer version of this package: its version when it has, None when this is
/// the newest. An error when the Store can't be asked: offline, or a package the Store didn't install (one registered
/// by hand while it is being made has no Store listing to compare with).
pub fn store_update() -> windows::core::Result<Option<String>> {
    use windows::Services::Store::StoreContext;
    let updates = StoreContext::GetDefault()?.GetAppAndOptionalStorePackageUpdatesAsync()?.join()?;
    if updates.Size()? == 0 {
        return Ok(None);
    }
    let v = updates.GetAt(0)?.Package()?.Id()?.Version()?;
    Ok(Some(format!("{}.{}.{}", v.Major, v.Minor, v.Build)))
}

/// Opens DotAny's page in the Microsoft Store app, where its Update button is. The Store finds the page by the
/// package's family name, so this works before and after the listing's own id is known. Answers the link.
pub fn open_store_page() -> Option<String> {
    let page = format!("ms-windows-store://pdp/?PFN={}", dotany_base::platform::package_family_name()?);
    if !testing() {
        open_link(&page);
    }
    Some(page)
}

// ---------- a DotAny from DotAny-Setup.exe, seen from the Microsoft Store's ----------

/// The folder of a DotAny that DotAny-Setup.exe installed, as its entry in Settings › Apps names it, while its
/// uninstaller is there. A packaged program reads the real registry wherever its own copy has nothing. Never in a test.
pub fn installed_copy() -> Option<PathBuf> {
    if testing() {
        return None;
    }
    let key = r"Software\Microsoft\Windows\CurrentVersion\Uninstall\DotAny";
    let root = PathBuf::from(read(HKEY_CURRENT_USER, key, Some("InstallLocation"))?);
    root.join("uninstall.exe").is_file().then_some(root)
}

/// Uninstalls that copy the way someone moving to the Store's DotAny wants: quietly, keeping the settings, and handing
/// the kinds of file they chose DotAny for to the packaged programs (the uninstaller's `--to-store`). The uninstaller
/// runs on from a copy of itself in %TEMP%, so its answer is read from the log it writes: false while it isn't done
/// within two minutes or says it couldn't (a DotAny program of that copy still open).
pub fn remove_installed_copy(root: &Path, log: &Path) -> bool {
    use std::os::windows::process::CommandExt;
    let _ = std::fs::remove_file(log);
    let started = std::process::Command::new(root.join("uninstall.exe"))
        .args(["--quiet", "--to-store", "--log"])
        .arg(log)
        .creation_flags(0x0800_0000) // CREATE_NO_WINDOW
        .status();
    if !started.is_ok_and(|s| s.success()) {
        return false;
    }
    for _ in 0..240 {
        if let Ok(text) = std::fs::read_to_string(log) {
            return serde_json::from_str::<serde_json::Value>(&text).is_ok_and(|v| v["ok"] == true);
        }
        std::thread::sleep(std::time::Duration::from_millis(500));
    }
    false
}

/// The program a ProgID's open command starts: its first word, or what its opening quotes hold.
fn command_program(command: &str) -> &str {
    let c = command.trim_start();
    match c.strip_prefix('"') {
        Some(rest) => rest.split('"').next().unwrap_or(""),
        None => c.split_whitespace().next().unwrap_or(""),
    }
}

/// The names of a key's values.
fn value_names(root: HKEY, path: &str) -> Vec<String> {
    let mut key: HKEY = std::ptr::null_mut();
    let p = wide(path);
    let mut names = Vec::new();
    unsafe {
        if RegOpenKeyExW(root, p.as_ptr(), 0, KEY_READ, &mut key) != ERROR_SUCCESS {
            return names;
        }
        for i in 0.. {
            let mut buf = vec![0u16; 512];
            let mut len = buf.len() as u32;
            let r = RegEnumValueW(
                key,
                i,
                buf.as_mut_ptr(),
                &mut len,
                std::ptr::null(),
                std::ptr::null_mut(),
                std::ptr::null_mut(),
                std::ptr::null_mut(),
            );
            if r != ERROR_SUCCESS {
                break;
            }
            names.push(String::from_utf16_lossy(&buf[..len as usize]));
        }
        RegCloseKey(key);
    }
    names
}

/// Runs reg.exe with `args`, without a window; whether it succeeded.
fn reg_exe(args: &[&str]) -> bool {
    use std::os::windows::process::CommandExt;
    std::process::Command::new("reg.exe")
        .args(args)
        .creation_flags(0x0800_0000) // CREATE_NO_WINDOW
        .status()
        .is_ok_and(|s| s.success())
}

/// Every kind of file each program of this package opens, as its manifest (AppxManifest.xml, beside this program)
/// declares them: (the program's exe, the extensions without the dot). Empty when not packaged.
pub fn package_file_types() -> Vec<(String, Vec<String>)> {
    let Some(text) =
        std::env::current_exe().ok().and_then(|e| std::fs::read_to_string(e.with_file_name("AppxManifest.xml")).ok())
    else {
        return Vec::new();
    };
    file_types_in(&text)
}

// The package has one application, DotAny, and each tool's kinds of file are an extension of it that names the tool's
// exe (installer/msix/manifest.mjs); an extension that names none starts the application's own.
fn file_types_in(text: &str) -> Vec<(String, Vec<String>)> {
    let attr = |tag: &str, name: &str| {
        let at = tag.find(&format!(" {name}=\""))? + name.len() + 3;
        tag[at..].split('"').next().map(str::to_string)
    };
    let mut out: Vec<(String, Vec<String>)> = Vec::new();
    let mut add = |exe: String, exts: Vec<String>| match out.iter_mut().find(|(e, _)| *e == exe) {
        Some((_, have)) => have.extend(exts),
        None => out.push((exe, exts)),
    };
    for app in text.split("<Application ").skip(1) {
        let Some(app_exe) = app.split('>').next().and_then(|t| attr(t, "Executable")) else { continue };
        add(app_exe.clone(), Vec::new());
        for ext in app.split("<uap:Extension ").skip(1) {
            let head = ext.split('>').next().unwrap_or("");
            if !head.contains("\"windows.fileTypeAssociation\"") {
                continue;
            }
            let body = ext.split("</uap:Extension>").next().unwrap_or("");
            let exts = body
                .split("<uap:FileType>")
                .skip(1)
                .filter_map(|t| t.split('<').next()?.strip_prefix('.').map(str::to_ascii_lowercase))
                .collect();
            add(attr(head, "Executable").unwrap_or_else(|| app_exe.clone()), exts);
        }
    }
    out
}

/// The package's one command-line alias, DotAny's (installer/msix/manifest.mjs): an application may have only one, and
/// the package has one application. Windows puts it in %LOCALAPPDATA%\Microsoft\WindowsApps.
const ALIAS: &str = "dotany.exe";

/// `dotany.exe --open-with dotany-text.exe <file>`: how something outside the package starts a tool in it, through
/// DotAny's alias (a kind of file chosen for a tool before the package came, `restore_chosen`).
pub const OPEN_WITH: &str = "--open-with";

/// A start that is `OPEN_WITH`, a tool's exe and its arguments: the tool beside this program is started with them, as
/// the package's, and this start is done (Some, with the exit code). Only a DotAny tool's exe name is taken.
pub fn open_with(args: &[String]) -> Option<i32> {
    let [flag, exe, rest @ ..] = args else { return None };
    if flag != OPEN_WITH {
        return None;
    }
    let tool = exe.strip_prefix("dotany-").and_then(|e| e.strip_suffix(".exe"));
    let named = tool.is_some_and(|t| !t.is_empty() && t.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit()));
    let path = std::env::current_exe().ok().map(|e| e.with_file_name(exe)).filter(|p| named && p.is_file());
    let started = path.is_some_and(|p| std::process::Command::new(p).args(rest).spawn().is_ok());
    Some(if started { 0 } else { 1 })
}

/// Keeps what the person had chosen DotAny for once DotAny-Setup.exe's install is gone. Windows keeps that choice
/// (`UserChoice`, or `UserChoiceLatest` on newer Windows 11) by the ProgID's name, `DotAny.<Tool>.<ext>`, and checks it
/// against that name alone, never the command. Two things then stand in the way, and both are put right here; the
/// choice itself is never touched:
///
/// - The uninstall removes those ProgIDs (an older uninstaller always does), so the choice names nothing. Each ProgID a
///   choice still names whose command is gone, or starts a program that is gone, is written again with its command
///   starting the package's tool through DotAny's command-line alias (`OPEN_WITH`).
/// - The package declares the same kinds of file under ProgIDs of its own (`AppX…`), and the first time a file of a
///   kind opens after a new program declares it, File Explorer asks which program to use. Where DotAny is the choice in
///   force, that question is marked as already asked (ApplicationAssociationToasts), so the file opens in DotAny.
///
/// The keys are written by reg.exe, a program outside the package, so they reach the registry File Explorer reads.
/// Nothing is done without the alias. `kinds`: (ProgID, extension without the dot, the tool's exe). Answers
/// how many kinds were changed.
pub fn restore_chosen(kinds: &[(String, String, String)]) -> usize {
    if testing() {
        return 0;
    }
    let Some(local) = std::env::var_os("LOCALAPPDATA") else { return 0 };
    let Some(family) = dotany_base::platform::package_family_name() else { return 0 };
    let aliases = PathBuf::from(local).join(r"Microsoft\WindowsApps");
    let exts = r"Software\Microsoft\Windows\CurrentVersion\Explorer\FileExts";
    let toasts = r"HKCU\Software\Microsoft\Windows\CurrentVersion\ApplicationAssociationToasts";
    // the alias is a link Windows makes, not a plain file: asked about itself, not about what it leads to
    let there = |p: &Path| std::fs::symlink_metadata(p).is_ok();
    let mut changed = 0;
    for (progid, ext, exe) in kinds {
        let latest = read(HKEY_CURRENT_USER, &format!(r"{exts}\.{ext}\UserChoiceLatest\ProgId"), Some("ProgId"));
        let older = read(HKEY_CURRENT_USER, &format!(r"{exts}\.{ext}\UserChoice"), Some("ProgId"));
        let named = |p: &Option<String>| p.as_deref().is_some_and(|p| p.eq_ignore_ascii_case(progid));
        let alias = aliases.join(ALIAS);
        if !(named(&latest) || named(&older)) || !there(&alias) {
            continue;
        }
        let mut did = false;
        let command = format!(r"Software\Classes\{progid}\shell\open\command");
        let works = read(HKEY_CURRENT_USER, &command, None).is_some_and(|c| there(Path::new(command_program(&c))));
        if !works {
            let open = format!("\"{}\" {OPEN_WITH} {exe} \"%1\"", alias.display());
            did |= reg_exe(&["add", &format!(r"HKCU\{command}"), "/ve", "/d", &open, "/f"]);
        }
        // the choice in force: the newer one where Windows keeps both
        if named(if latest.is_some() { &latest } else { &older }) {
            let ours = value_names(HKEY_CURRENT_USER, &format!(r"Software\Classes\.{ext}\OpenWithProgids"))
                .into_iter()
                .filter(|p| p.starts_with("AppX"))
                .filter(|p| {
                    read(HKEY_CURRENT_USER, &format!(r"Software\Classes\{p}\Application"), Some("AppUserModelID"))
                        .is_some_and(|id| id.starts_with(&format!("{family}!")))
                });
            for appx in ours {
                let asked = format!("{appx}_.{ext}");
                let toasts_key = toasts.trim_start_matches(r"HKCU\");
                if read(HKEY_CURRENT_USER, toasts_key, Some(&asked)).is_none() {
                    did |= reg_exe(&["add", toasts, "/v", &asked, "/t", "REG_DWORD", "/d", "0", "/f"]);
                }
            }
        }
        changed += usize::from(did);
    }
    notify_shell(changed > 0);
    changed
}

// ---------- the right-click menu: Convert with DotAny on the kinds of file it can convert ----------

const VERB: &str = "DotAnyConvert";

fn shell_root() -> (String, bool) {
    key_or("DOTANY_HUB_SHELL_ROOT", r"Software\Classes", r"Software\DotAnyTest\Classes")
}

fn verb_keys(exts: &[&str]) -> Vec<String> {
    let (root, _) = shell_root();
    exts.iter().map(|e| format!(r"{root}\SystemFileAssociations\.{e}\shell\{VERB}")).collect()
}

fn notify_shell(real: bool) {
    use windows_sys::Win32::UI::Shell::{SHCNE_ASSOCCHANGED, SHCNF_IDLIST, SHChangeNotify};
    if real {
        unsafe { SHChangeNotify(SHCNE_ASSOCCHANGED as i32, SHCNF_IDLIST, std::ptr::null(), std::ptr::null()) };
    }
}

pub fn shell_menu(exts: &[&str]) -> bool {
    verb_keys(exts).first().is_some_and(|k| read(HKEY_CURRENT_USER, &format!(r"{k}\command"), None).is_some())
}

/// Adds the verb in the interface's language; several files chosen together go to one window.
pub fn set_shell_menu(exts: &[&str], on: bool, label: &str) -> bool {
    let (_, real) = shell_root();
    let mut ok = true;
    for k in verb_keys(exts) {
        if on {
            ok &= write(&k, Some("MUIVerb"), label);
            ok &= write(&k, Some("Icon"), &format!("\"{}\",0", exe().display()));
            ok &= write(&k, Some("MultiSelectModel"), "Player");
            ok &= write(&format!(r"{k}\command"), None, &format!("\"{}\" --convert \"%1\"", exe().display()));
        } else {
            delete_tree(&k);
        }
    }
    notify_shell(real);
    ok
}

// ---------- which program opens a kind of file: Windows decides, and DotAny only looks ----------

fn is_ours(s: &str) -> bool {
    let s = s.to_ascii_lowercase();
    s.contains("dotany")
}

/// Whether a DotAny program opens `.ext` now: the user's own choice first, then the system's.
pub fn opens_with_dotany(ext: &str) -> bool {
    if let Ok(root) = std::env::var("DOTANY_HUB_ASSOC_ROOT") {
        let Some(prog) = read(HKEY_CURRENT_USER, &format!(r"{root}\.{ext}"), None) else { return false };
        return is_ours(&prog)
            || read(HKEY_CURRENT_USER, &format!(r"{root}\{prog}\shell\open\command"), None)
                .is_some_and(|c| is_ours(&c));
    }
    if testing() {
        return false;
    }
    let prog = read(
        HKEY_CURRENT_USER,
        &format!(r"Software\Microsoft\Windows\CurrentVersion\Explorer\FileExts\.{ext}\UserChoice"),
        Some("ProgId"),
    )
    .or_else(|| read(HKEY_CLASSES_ROOT, &format!(".{ext}"), None));
    let Some(prog) = prog.filter(|p| !p.is_empty()) else { return false };
    is_ours(&prog)
        || read(HKEY_CLASSES_ROOT, &format!(r"{prog}\shell\open\command"), None).is_some_and(|c| is_ours(&c))
        // a packaged program's kind (AppX followed by a hash) names no program; its Application key holds the
        // program's id, `<package family>!<application id>`, and the family starts with the package's name
        || read(HKEY_CLASSES_ROOT, &format!(r"{prog}\Application"), Some("AppUserModelID")).is_some_and(|c| is_ours(&c))
}

/// Windows' own Default apps page, where the person confirms: one program's page when `app` names it (as it is
/// registered in RegisteredApplications), else the whole list. Windows shows the whole list by itself for a name it
/// doesn't know, and on a build that doesn't take the name. Tests only learn what would have opened.
pub fn open_default_apps(app: Option<&str>) -> String {
    let page = default_apps_page(app);
    if !testing() {
        open_link(&page);
    }
    page
}

/// The same for a packaged DotAny. The package has one application, DotAny (`APPLICATION`), which carries every tool's
/// kinds of file (installer/msix/manifest.mjs), so a tool's page is DotAny's page: `key` names a tool, and none, or no
/// package, shows the whole list.
pub fn open_packaged_default_apps(key: Option<&str>) -> String {
    let page = match key.and(dotany_base::platform::package_family_name()) {
        Some(family) => packaged_default_apps_page(&family),
        None => default_apps_page(None),
    };
    if !testing() {
        open_link(&page);
    }
    page
}

/// The package's one application's id, as installer/msix/manifest.mjs names it.
const APPLICATION: &str = "Hub";

fn packaged_default_apps_page(family: &str) -> String {
    format!("ms-settings:defaultapps?registeredAUMID={}", escape(&format!("{family}!{APPLICATION}")))
}

fn default_apps_page(app: Option<&str>) -> String {
    match app {
        Some(name) => format!("ms-settings:defaultapps?registeredAppUser={}", escape(name)),
        None => "ms-settings:defaultapps".to_string(),
    }
}

/// A value in a link's query: letters, digits and - . _ ~ as they are, every other byte as %XX ("DotAny 3D" is
/// "DotAny%203D").
fn escape(s: &str) -> String {
    s.bytes()
        .map(|b| {
            if b.is_ascii_alphanumeric() || b"-._~".contains(&b) {
                (b as char).to_string()
            } else {
                format!("%{b:02X}")
            }
        })
        .collect()
}

/// Opened as a link, the way Settings takes a page and its query. Handed to explorer.exe instead, the query is lost and
/// a Settings window already open doesn't move.
fn open_link(uri: &str) {
    use windows_sys::Win32::UI::Shell::ShellExecuteW;
    use windows_sys::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;
    let (verb, file) = (wide("open"), wide(uri));
    unsafe {
        ShellExecuteW(
            std::ptr::null_mut(),
            verb.as_ptr(),
            file.as_ptr(),
            std::ptr::null(),
            std::ptr::null(),
            SW_SHOWNORMAL,
        );
    }
}

// ---------- a notification when an update is ready, and the dotany: link it opens ----------
//
// Windows shows a desktop program's notification only under an application id it knows. A program without a package
// gets one from a key of its own (Software\Classes\AppUserModelId\<id>, with the name and picture shown), which needs no
// Start menu shortcut and leaves the taskbar's grouping alone. A click on the notification opens `dotany://tools`
// (protocol activation, which needs no COM server): that link starts DotAny, and the running one takes it (`single`).
// Both keys are the hub's own, written when a notification is first shown; the uninstaller removes them (payload.json).

/// The id DotAny's notifications are shown under: the same as the Mac's bundle id.
const APP_ID: &str = "com.dotany.hub";
use super::TOOLS_LINK;

fn register_notifications(picture: &Path) -> bool {
    let (root, _) = shell_root();
    let id = format!(r"{root}\AppUserModelId\{APP_ID}");
    let link = format!(r"{root}\dotany");
    let mut ok = write(&id, Some("DisplayName"), "DotAny");
    ok &= write(&id, Some("IconUri"), &picture.display().to_string());
    ok &= write(&link, None, "URL:DotAny");
    ok &= write(&link, Some("URL Protocol"), "");
    ok &= write(&format!(r"{link}\DefaultIcon"), None, &format!("\"{}\",0", exe().display()));
    ok &= write(&format!(r"{link}\shell\open\command"), None, &format!("\"{}\" \"%1\"", exe().display()));
    ok
}

fn xml_text(s: &str) -> String {
    s.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;").replace('"', "&quot;")
}

fn show_toast(title: &str, body: &str) -> windows::core::Result<()> {
    use windows::Data::Xml::Dom::XmlDocument;
    use windows::UI::Notifications::{ToastNotification, ToastNotificationManager};
    use windows::Win32::System::WinRT::{RO_INIT_MULTITHREADED, RoInitialize};
    use windows::core::HSTRING;
    // this thread's WinRT; already started (by WebView2 or an earlier call) is fine
    let _ = unsafe { RoInitialize(RO_INIT_MULTITHREADED) };
    let xml = format!(
        r#"<toast launch="{TOOLS_LINK}" activationType="protocol"><visual><binding template="ToastGeneric"><text>{}</text><text>{}</text></binding></visual></toast>"#,
        xml_text(title),
        xml_text(body)
    );
    let doc = XmlDocument::new()?;
    doc.LoadXml(&HSTRING::from(xml))?;
    let toast = ToastNotification::CreateToastNotification(&doc)?;
    // a packaged DotAny shows it under the id Windows gave the package's program, with the name and picture in its
    // manifest
    let notifier = if packaged() {
        ToastNotificationManager::CreateToastNotifier()?
    } else {
        ToastNotificationManager::CreateToastNotifierWithId(&HSTRING::from(APP_ID))?
    };
    notifier.Show(&toast)
}

/// Shows a notification, its picture written into `data_dir` for Windows to read. In a test the keys are throwaway ones
/// Windows never reads, so nothing is shown: true once they are written.
pub fn notify(_app: &tauri::AppHandle, data_dir: &Path, title: &str, body: &str) -> bool {
    let picture = data_dir.join("notification.png");
    if !picture.exists() && std::fs::write(&picture, include_bytes!("../../icons/icon.png")).is_err() {
        return false;
    }
    // a packaged DotAny has its id and its dotany: link from the manifest; keys written here would only reach the
    // package's private copy of the registry
    if !packaged() && !register_notifications(&picture) {
        return false;
    }
    testing() || show_toast(title, body).is_ok()
}

// ---------- the version written into a tool's exe ----------

pub fn version_of(path: &Path) -> Option<String> {
    use windows_sys::Win32::Storage::FileSystem::{
        GetFileVersionInfoSizeW, GetFileVersionInfoW, VS_FIXEDFILEINFO, VerQueryValueW,
    };
    let p: Vec<u16> = path.as_os_str().to_string_lossy().encode_utf16().chain(Some(0)).collect();
    unsafe {
        let size = GetFileVersionInfoSizeW(p.as_ptr(), std::ptr::null_mut());
        if size == 0 {
            return None;
        }
        let mut buf = vec![0u8; size as usize];
        if GetFileVersionInfoW(p.as_ptr(), 0, size, buf.as_mut_ptr() as *mut _) == 0 {
            return None;
        }
        let mut info: *mut core::ffi::c_void = std::ptr::null_mut();
        let mut len = 0u32;
        let root = wide("\\");
        if VerQueryValueW(buf.as_ptr() as *const _, root.as_ptr(), &mut info, &mut len) == 0 || info.is_null() {
            return None;
        }
        let f = &*(info as *const VS_FIXEDFILEINFO);
        Some(format!("{}.{}.{}", f.dwFileVersionMS >> 16, f.dwFileVersionMS & 0xffff, f.dwFileVersionLS >> 16))
    }
}

// ---------- one DotAny at a time ----------

/// Held for as long as this DotAny runs. A second start hands its arguments over and leaves.
pub struct Single {
    _mutex: HANDLE,
    pub wake: HANDLE,
}
unsafe impl Send for Single {}
unsafe impl Sync for Single {}

fn names(data_dir: &Path) -> (Vec<u16>, Vec<u16>) {
    // one per data folder, so a test never meets the DotAny someone is using; and the Microsoft Store's DotAny has its own
    // beside one from DotAny-Setup.exe, which shares the folder: knocking on that one, it would leave before it could ask
    // whether to uninstall it
    let mut key = data_dir.to_string_lossy().to_lowercase();
    if dotany_base::platform::packaged() {
        key.push_str("|package");
    }
    let mut h: u64 = 0xcbf29ce484222325;
    for b in key.bytes() {
        h = (h ^ b as u64).wrapping_mul(0x100000001b3);
    }
    (wide(&format!("Local\\DotAnyHub-{h:016x}")), wide(&format!("Local\\DotAnyHubWake-{h:016x}")))
}

/// Ok when this is the first DotAny; Err when another one runs (and has been woken with what this one was asked).
pub fn single(data_dir: &Path, inbox: &Path, args: &[String]) -> Result<Single, ()> {
    use windows_sys::Win32::System::Threading::{CreateEventW, CreateMutexW, SetEvent};
    let (m, e) = names(data_dir);
    unsafe {
        let mutex = CreateMutexW(std::ptr::null(), 1, m.as_ptr());
        let first = GetLastError() != ERROR_ALREADY_EXISTS;
        let wake = CreateEventW(std::ptr::null(), 0, 0, e.as_ptr());
        if first {
            return Ok(Single { _mutex: mutex, wake });
        }
        let _ = std::fs::create_dir_all(inbox);
        let name = format!("{}-{}.json", dotany_base::family::now_ms(), std::process::id());
        let tmp = inbox.join(format!("~{name}"));
        if std::fs::write(&tmp, serde_json::to_vec(args).unwrap_or_default()).is_ok() {
            let _ = std::fs::rename(&tmp, inbox.join(name));
        }
        allow_front();
        SetEvent(wake);
        CloseHandle(wake);
        CloseHandle(mutex);
        Err(())
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn a_commands_program_is_its_first_word() {
        use super::command_program;
        assert_eq!(command_program(r#""E:\DotAny\dotany-text.exe" "%1""#), r"E:\DotAny\dotany-text.exe");
        assert_eq!(command_program(r"C:\x.exe %1"), r"C:\x.exe");
        assert_eq!(command_program(""), "");
    }

    #[test]
    fn a_packages_file_types_are_read_per_program() {
        let m = r#"<Applications>
    <Application Id="Hub" Executable="dotany.exe" EntryPoint="Windows.FullTrustApplication"><Extensions>
      <uap5:Extension Category="windows.appExecutionAlias" Executable="dotany-text.exe" EntryPoint="Windows.FullTrustApplication">
      </uap5:Extension>
      <uap:Extension Category="windows.fileTypeAssociation" Executable="dotany-text.exe" EntryPoint="Windows.FullTrustApplication">
        <uap:FileTypeAssociation Name="dotany.text"><uap:Logo>Assets\Text\Square44x44Logo.png</uap:Logo><uap:SupportedFileTypes>
          <uap:FileType>.txt</uap:FileType>
          <uap:FileType>.MD</uap:FileType>
        </uap:SupportedFileTypes></uap:FileTypeAssociation>
      </uap:Extension>
      <uap:Extension Category="windows.protocol"><uap:Protocol Name="dotany" /></uap:Extension>
      <uap:Extension Category="windows.fileTypeAssociation" Executable="dotany-image.exe" EntryPoint="Windows.FullTrustApplication">
        <uap:FileTypeAssociation Name="dotany.image"><uap:SupportedFileTypes>
          <uap:FileType>.png</uap:FileType>
        </uap:SupportedFileTypes></uap:FileTypeAssociation>
      </uap:Extension>
    </Extensions></Application></Applications>"#;
        assert_eq!(
            super::file_types_in(m),
            vec![
                ("dotany.exe".to_string(), vec![]),
                ("dotany-text.exe".to_string(), vec!["txt".to_string(), "md".to_string()]),
                ("dotany-image.exe".to_string(), vec!["png".to_string()]),
            ]
        );
    }

    use super::*;

    #[test]
    fn open_with_starts_only_a_dotany_tool() {
        let a = |v: &[&str]| v.iter().map(|s| s.to_string()).collect::<Vec<_>>();
        assert_eq!(open_with(&a(&["--autostart"])), None);
        assert_eq!(open_with(&a(&["--open-with"])), None);
        for bad in
            [r"..\x.exe", "cmd.exe", "dotany-.exe", "dotany-Text.exe", "dotany-nothing-here.exe", "dotany-zz9.exe"]
        {
            assert_eq!(open_with(&a(&["--open-with", bad, "file.md"])), Some(1), "{bad}");
        }
    }

    #[test]
    fn every_tools_packaged_page_is_dotanys() {
        assert_eq!(
            packaged_default_apps_page("DotAny.DotAny_y5aktderhpcj8"),
            "ms-settings:defaultapps?registeredAUMID=DotAny.DotAny_y5aktderhpcj8%21Hub"
        );
    }

    #[test]
    fn a_tools_own_default_apps_page() {
        assert_eq!(default_apps_page(None), "ms-settings:defaultapps");
        assert_eq!(default_apps_page(Some("DotAny Text")), "ms-settings:defaultapps?registeredAppUser=DotAny%20Text");
        assert_eq!(default_apps_page(Some("DotAny 3D")), "ms-settings:defaultapps?registeredAppUser=DotAny%203D");
        assert_eq!(escape("a&b=c/d"), "a%26b%3Dc%2Fd");
        assert_eq!(escape("文"), "%E6%96%87");
    }
}

/// Waits for the next start to knock; true when one did.
pub fn wait_for_knock(s: &Single) -> bool {
    use windows_sys::Win32::System::Threading::{INFINITE, WaitForSingleObject};
    unsafe { WaitForSingleObject(s.wake, INFINITE) == 0 }
}

/// The DotAny already running may bring its window to the front: the one knocking has the focus to give.
fn allow_front() {
    use windows_sys::Win32::UI::WindowsAndMessaging::{ASFW_ANY, AllowSetForegroundWindow};
    unsafe {
        AllowSetForegroundWindow(ASFW_ANY);
    }
}
