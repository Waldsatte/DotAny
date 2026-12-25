//! DotAny in Windows' notification area, while it runs. The Mac has none: DotAny is in the Dock there.
//!
//! - **The icon** is DotAny's own shape (Lucide layout-grid with its fourth square given to a dot) in one colour that
//!   follows the taskbar, light on a dark taskbar and dark on a light one, drawn here at the size Windows asks for. While
//!   an update is downloaded and checked, waiting for Update, the dot is the family's orange; nothing else is added (the
//!   brand's own mark already has an orange dot, and a badge beside it would look like a second one).
//! - **A left click** (or a double click) brings DotAny's window back. Hovering says "DotAny", and "DotAny · Update
//!   ready to install" while one is.
//! - **The right-click menu** is Windows' own, light or dark as Windows is set: Open DotAny, Check for Updates (Update
//!   while there is a newer version: it installs straight away, as the Tools page's Update does), and Quit DotAny.
//! - The main window's close button, Alt+F4 and the taskbar's Close hide the window here and DotAny keeps running
//!   (`hub_to_tray`, `keep_on_close`); Quit DotAny ends it.
//!
//! The words are the page's, in the person's language (`hub_tray_words`); the icon appears once they have come, a
//! moment after DotAny starts, so it never shows in the wrong language.

use crate::tray_shape::{ACCENT, DAY_TEXT, NIGHT_TEXT, draw};
use crate::update::Status;
use serde::Deserialize;
use std::sync::Mutex;
use tauri::image::Image;
use tauri::menu::{Menu, MenuItem, PredefinedMenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIcon, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Manager};

/// The menu's and the tooltip's words, from the page.
#[derive(Deserialize, Clone, Default, PartialEq)]
pub struct Words {
    open: String,
    check: String,
    update: String,
    quit: String,
    ready: String,
}

#[derive(Default)]
pub struct Tray {
    icon: Mutex<Option<TrayIcon>>,
    words: Mutex<Option<Words>>,
    /// what the icon, the menu and the tooltip last showed: (light taskbar, ready, newer, words)
    shown: Mutex<Option<(bool, bool, bool, Words)>>,
}

const OPEN: &str = "open";
const UPDATE: &str = "update";
const QUIT: &str = "quit";

/// The page's words came (DotAny started, or the language changed): the icon appears, or takes them.
pub fn set_words(app: &AppHandle, words: Words) {
    *app.state::<Tray>().words.lock().unwrap() = Some(words);
    let a = app.clone();
    let _ = app.run_on_main_thread(move || {
        let first = a.state::<Tray>().icon.lock().unwrap().is_none();
        if first {
            build(&a);
            watch_taskbar(&a);
        }
        refresh_now(&a);
    });
}

/// Whether the window can go to the notification area: the icon is there to bring it back. A test's desktop has no
/// notification area: `DOTANY_TEST_TRAY` says it had one.
pub fn is_shown(app: &AppHandle) -> bool {
    app.state::<Tray>().icon.lock().unwrap().is_some()
        || (dotany_base::testing() && std::env::var_os("DOTANY_TEST_TRAY").is_some())
}

/// The person closing the main window from outside the page (Alt+F4, the taskbar's Close, the window menu's Close)
/// does what its close button does: the window goes to the notification area and DotAny keeps running. All three
/// reach the window as `WM_SYSCOMMAND` with `SC_CLOSE`, which is caught here before Windows turns it into `WM_CLOSE`.
/// A plain `WM_CLOSE` (the installer ending DotAny to update it) and the end of a Windows session are left alone, and
/// so is every close before the icon is there to bring the window back.
pub fn keep_on_close(window: &tauri::WebviewWindow) {
    use windows_sys::Win32::Foundation::HWND;
    use windows_sys::Win32::UI::Shell::SetWindowSubclass;
    let inner = window.clone();
    let _ = window.run_on_main_thread(move || unsafe {
        let Ok(hwnd) = inner.hwnd() else { return };
        let data = Box::into_raw(Box::new(inner));
        if SetWindowSubclass(hwnd.0 as HWND, Some(close_proc), CLOSE_SUBCLASS, data as usize) == 0 {
            drop(Box::from_raw(data));
        }
    });
}

/// This subclass's id on the window (the shared frame's is 1).
const CLOSE_SUBCLASS: usize = 0x7472;

unsafe extern "system" fn close_proc(
    hwnd: windows_sys::Win32::Foundation::HWND,
    msg: u32,
    w: windows_sys::Win32::Foundation::WPARAM,
    l: windows_sys::Win32::Foundation::LPARAM,
    _id: usize,
    data: usize,
) -> windows_sys::Win32::Foundation::LRESULT {
    use windows_sys::Win32::UI::Shell::{DefSubclassProc, RemoveWindowSubclass};
    use windows_sys::Win32::UI::WindowsAndMessaging::{SC_CLOSE, WM_NCDESTROY, WM_SYSCOMMAND};
    let window = &*(data as *const tauri::WebviewWindow);
    match msg {
        // the low four bits of the command are Windows' own
        WM_SYSCOMMAND if (w & 0xFFF0) == SC_CLOSE as usize && is_shown(window.app_handle()) => {
            // its tabs close first
            if crate::tabs::on() {
                crate::tabs::leave(false);
                return 0;
            }
            // through Tauri, so its own record of the window being shown stays true and `show_main` brings it back;
            // once this message is answered, not from inside it
            let hidden = window.clone();
            if window.run_on_main_thread(move || drop(hidden.hide())).is_ok() {
                return 0;
            }
        }
        WM_NCDESTROY => {
            RemoveWindowSubclass(hwnd, Some(close_proc), CLOSE_SUBCLASS);
            let result = DefSubclassProc(hwnd, msg, w, l);
            drop(Box::from_raw(data as *mut tauri::WebviewWindow));
            return result;
        }
        _ => {}
    }
    DefSubclassProc(hwnd, msg, w, l)
}

/// The update's state changed: the dot, the menu's second line and the tooltip follow it.
pub fn status(app: &AppHandle) {
    refresh(app);
}

fn build(app: &AppHandle) {
    let built = TrayIconBuilder::with_id("dotany")
        .tooltip("DotAny")
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id.as_ref() {
            OPEN => crate::app::show_main(app, None),
            UPDATE => {
                let app = app.clone();
                std::thread::spawn(move || crate::app::tray_update(&app));
            }
            QUIT => crate::app::quit(app),
            _ => {}
        })
        .on_tray_icon_event(|icon, event| match event {
            TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. }
            | TrayIconEvent::DoubleClick { button: MouseButton::Left, .. } => {
                crate::app::show_main(icon.app_handle(), None)
            }
            _ => {}
        })
        .build(app);
    if let Ok(icon) = built {
        *app.state::<Tray>().icon.lock().unwrap() = Some(icon);
    }
}

/// Everything the icon shows is changed on the main thread, one change after another: the icon's own calls wait for
/// that thread, so a check or a download on a thread of its own only asks for it.
fn refresh(app: &AppHandle) {
    let a = app.clone();
    let _ = app.run_on_main_thread(move || refresh_now(&a));
}

fn refresh_now(app: &AppHandle) {
    let tray = app.state::<Tray>();
    let Some(words) = tray.words.lock().unwrap().clone() else { return };
    let s: Status = crate::app::update_now(app);
    let ready = s.state == "ready";
    let newer = ready || !s.newer.is_empty();
    let light = taskbar_is_light();
    let now = (light, ready, newer, words.clone());
    let mut shown = tray.shown.lock().unwrap();
    if shown.as_ref() == Some(&now) {
        return;
    }
    let guard = tray.icon.lock().unwrap();
    let Some(icon) = guard.as_ref() else { return };
    let size = icon_size();
    let ink = if light { DAY_TEXT } else { NIGHT_TEXT };
    let rgba = draw(size, ink, if ready { ACCENT } else { ink });
    let _ = icon.set_icon(Some(Image::new_owned(rgba, size, size)));
    let tip = if ready { format!("DotAny · {}", words.ready) } else { "DotAny".to_string() };
    let _ = icon.set_tooltip(Some(tip));
    if let Ok(menu) = menu(app, &words, newer) {
        let _ = icon.set_menu(Some(menu));
    }
    *shown = Some(now);
}

fn menu(app: &AppHandle, w: &Words, newer: bool) -> tauri::Result<Menu<tauri::Wry>> {
    let second = if newer { &w.update } else { &w.check };
    Menu::with_items(
        app,
        &[
            &MenuItem::with_id(app, OPEN, &w.open, true, None::<&str>)?,
            &MenuItem::with_id(app, UPDATE, second, true, None::<&str>)?,
            &PredefinedMenuItem::separator(app)?,
            &MenuItem::with_id(app, QUIT, &w.quit, true, None::<&str>)?,
        ],
    )
}

// ---------- the icon ----------

/// The notification area's icon size at this screen's scale: 16 pixels at 100%, 24 at 150%, 32 at 200%.
fn icon_size() -> u32 {
    use windows_sys::Win32::UI::WindowsAndMessaging::{GetSystemMetrics, SM_CXSMICON};
    let s = unsafe { GetSystemMetrics(SM_CXSMICON) };
    if (12..=128).contains(&s) { s as u32 } else { 16 }
}

// ---------- the taskbar's light or dark ----------

const PERSONALIZE: &str = r"Software\Microsoft\Windows\CurrentVersion\Themes\Personalize";

/// The taskbar follows Windows' mode (Settings › Personalization › Colors), not the apps' one. Dark when unsaid, as
/// Windows 10's taskbar is by default.
fn taskbar_is_light() -> bool {
    use windows_sys::Win32::System::Registry::{HKEY_CURRENT_USER, RRF_RT_REG_DWORD, RegGetValueW};
    let (key, name) = (wide(PERSONALIZE), wide("SystemUsesLightTheme"));
    let mut value: u32 = 0;
    let mut len = 4u32;
    let ok = unsafe {
        RegGetValueW(
            HKEY_CURRENT_USER,
            key.as_ptr(),
            name.as_ptr(),
            RRF_RT_REG_DWORD,
            std::ptr::null_mut(),
            (&mut value as *mut u32).cast(),
            &mut len,
        )
    };
    ok == 0 && value != 0
}

/// Redraws the icon whenever Windows' colours are changed: a thread that waits on the key for as long as DotAny runs.
fn watch_taskbar(app: &AppHandle) {
    use windows_sys::Win32::System::Registry::{
        HKEY, HKEY_CURRENT_USER, KEY_NOTIFY, REG_NOTIFY_CHANGE_LAST_SET, RegNotifyChangeKeyValue, RegOpenKeyExW,
    };
    let app = app.clone();
    std::thread::spawn(move || {
        let path = wide(PERSONALIZE);
        let mut key: HKEY = std::ptr::null_mut();
        if unsafe { RegOpenKeyExW(HKEY_CURRENT_USER, path.as_ptr(), 0, KEY_NOTIFY, &mut key) } != 0 {
            return;
        }
        // waits here until a value under the key is written; then once more for the next change
        while unsafe { RegNotifyChangeKeyValue(key, 0, REG_NOTIFY_CHANGE_LAST_SET, std::ptr::null_mut(), 0) } == 0 {
            refresh(&app);
        }
    });
}

/// Windows draws a program's own menus light unless the program says it can take dark ones. Said once, before the
/// first menu: uxtheme's SetPreferredAppMode (exported by number only, 135; Windows 10 1903 and later) with AllowDark,
/// so the menus follow Windows' mode for apps, as Explorer's do; then FlushMenuThemes (136). It changes nothing else
/// DotAny draws: the page draws its own.
pub fn allow_dark_menus() {
    use windows_sys::Win32::System::LibraryLoader::{GetProcAddress, LoadLibraryW};
    unsafe {
        let lib = LoadLibraryW(wide("uxtheme.dll").as_ptr());
        if lib.is_null() {
            return;
        }
        if let Some(set) = GetProcAddress(lib, 135 as *const u8) {
            let set: unsafe extern "system" fn(i32) -> i32 = std::mem::transmute(set);
            set(1); // AllowDark
        }
        if let Some(flush) = GetProcAddress(lib, 136 as *const u8) {
            let flush: unsafe extern "system" fn() = std::mem::transmute(flush);
            flush();
        }
    }
}

fn wide(s: &str) -> Vec<u16> {
    s.encode_utf16().chain(Some(0)).collect()
}
