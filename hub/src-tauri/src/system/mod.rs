//! What DotAny asks of the operating system, the same functions on each: Windows' in `windows.rs` (the registry, one
//! DotAny through a mutex), the Mac's in `macos.rs`.
//!
//! - starting with the system: `autostart`, `set_autostart`, `started_at_login` (the Mac's login item; Windows: a
//!   packaged DotAny's startup task, which passes no `--autostart`)
//! - the file manager's menu: `shell_menu`, `set_shell_menu`
//! - which program opens a kind of file: `opens_with_dotany`, `open_default_apps` (Windows also
//!   `open_packaged_default_apps`, for the Microsoft Store's DotAny)
//! - a tool's version: `version_of`
//! - one DotAny at a time: `single`, `wait_for_knock`, `Single`
//! - the Mac only: the programs running from DotAny's .apps, before an update replaces them: `open_from`
//! - an update downloaded and checked, said once as a system notification: `notify`; a click on it opens the Tools page
//!   (`TOOLS_LINK` on Windows, the notification's own delegate on the Mac)
//! - Windows only, the Microsoft Store's DotAny: its updates, `store_update` and `open_store_page`; a DotAny that
//!   DotAny-Setup.exe installed beside it, `installed_copy` and `remove_installed_copy`, and the kinds of file
//!   chosen for that one, `restore_chosen`

/// What opens DotAny on its Tools page: a click on the update notification, by way of this link on Windows.
pub const TOOLS_LINK: &str = "dotany://tools";

#[cfg(windows)]
mod windows;
#[cfg(windows)]
pub use self::windows::*;
#[cfg(target_os = "macos")]
mod macos;
#[cfg(target_os = "macos")]
pub use self::macos::*;
