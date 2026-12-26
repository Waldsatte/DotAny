//! The tabs on Windows: other programs' windows by their handles, WM_COPYDATA, and starting programs.

use super::{Event, STILL, on, send};
use dotany_base::tabs::{ENV, HUB_CLASS, heard};
use std::path::Path;
use std::sync::mpsc::Sender;
use std::time::Duration;
use windows_sys::Win32::Foundation::{HWND, LPARAM, LRESULT, WPARAM};
use windows_sys::Win32::System::LibraryLoader::GetModuleHandleW;
use windows_sys::Win32::UI::WindowsAndMessaging::*;

/// The room of the window's buttons at the right of its top line.
pub const BUTTONS: f64 = 124.0;
/// How long a window stays under one that comes over it at once, in milliseconds: the system does both in one step.
pub const OVERLAP: u64 = 0;
/// Memory to spare: more tools stand ready.
pub const AMPLE: u64 = 6 << 30;
/// With less memory free than this, none: those that stand ready go as well, one at a look.
pub const ROOM: u64 = 3 << 30;
/// And none is started below this: one that went doesn't come back at once.
pub const MAKE: u64 = 4 << 30;

/// The window the tools' messages come to, on a thread of its own: nothing the hub is busy with holds a tool up.
pub fn receive(ready: Sender<isize>) {
    unsafe extern "system" fn proc(hwnd: HWND, msg: u32, w: WPARAM, l: LPARAM) -> LRESULT {
        if msg == WM_COPYDATA {
            if let Some(mut v) = unsafe { heard(l) } {
                // a file opened from outside: its program ends once this has been said, or shows it itself
                if let Some(path) = v["msg"]["outside"].as_str() {
                    if !on() {
                        return 0;
                    }
                    let program = v["msg"]["program"].as_str().map(str::to_string);
                    send(Event::Open(vec![path.to_string()], program));
                    return 1;
                }
                send(Event::From(v["from"].as_u64().unwrap_or(0) as u32, v["msg"].take()));
                return 1;
            }
        }
        unsafe { DefWindowProcW(hwnd, msg, w, l) }
    }
    unsafe {
        let class: Vec<u16> = HUB_CLASS.encode_utf16().chain([0]).collect();
        let mut info: WNDCLASSW = std::mem::zeroed();
        info.lpfnWndProc = Some(proc);
        info.hInstance = GetModuleHandleW(std::ptr::null());
        info.lpszClassName = class.as_ptr();
        RegisterClassW(&info);
        let none = std::ptr::null_mut();
        let hwnd = CreateWindowExW(
            0,
            class.as_ptr(),
            std::ptr::null(),
            0,
            0,
            0,
            0,
            0,
            HWND_MESSAGE,
            none,
            info.hInstance,
            none,
        );
        let _ = ready.send(hwnd as isize);
        let mut m: MSG = std::mem::zeroed();
        while GetMessageW(&mut m, std::ptr::null_mut(), 0, 0) > 0 {
            DispatchMessageW(&m);
        }
    }
}

/// Whether a window's program takes messages (or the window has gone).
pub fn answers(hwnd: isize) -> bool {
    let mut out = 0usize;
    unsafe {
        IsWindow(hwnd as HWND) == 0
            || SendMessageTimeoutW(hwnd as HWND, WM_NULL, 0, 0, SMTO_NORMAL, 1000, &mut out) != 0
    }
}

pub fn visible(hwnd: isize) -> bool {
    unsafe { IsWindowVisible(hwnd as HWND) != 0 }
}

pub fn minimized(hwnd: isize) -> bool {
    unsafe { IsIconic(hwnd as HWND) != 0 }
}

pub fn scale(hwnd: isize) -> f64 {
    #[link(name = "user32")]
    unsafe extern "system" {
        fn GetDpiForWindow(hwnd: HWND) -> u32;
    }
    let dpi = unsafe { GetDpiForWindow(hwnd as HWND) };
    if dpi == 0 { 1.0 } else { dpi as f64 / 96.0 }
}

/// Moves a window without waiting for its program.
pub fn shift(hwnd: isize, x: i32, y: i32) {
    let flags = SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE | SWP_ASYNCWINDOWPOS;
    unsafe { SetWindowPos(hwnd as HWND, std::ptr::null_mut(), x, y, 0, 0, flags) };
}

/// The window that is to go lies under the one that comes, which would else come up unseen behind it: Windows doesn't
/// let every program bring its window to the top, but any window may be moved down.
pub fn put_below(hwnd: isize, over: isize) {
    if hwnd == 0 || over == 0 || hwnd == over {
        return;
    }
    let flags = SWP_NOACTIVATE | SWP_NOMOVE | SWP_NOSIZE | SWP_NOOWNERZORDER | SWP_ASYNCWINDOWPOS;
    unsafe { SetWindowPos(hwnd as HWND, over as HWND, 0, 0, 0, 0, flags) };
}

/// Hides a window whose program doesn't answer.
pub fn hide_now(hwnd: isize) {
    unsafe { ShowWindowAsync(hwnd as HWND, SW_HIDE) };
}

/// Windows' own setting: no motion.
pub fn still() -> bool {
    let mut on = 1i32;
    unsafe { SystemParametersInfoW(SPI_GETCLIENTAREAANIMATION, 0, (&raw mut on).cast(), 0) != 0 && on == 0 }
}

/// Starts a tool as the tab `tab`; `quiet`: one nobody has asked for yet. `gone` is told when it has ended.
pub fn run(exe: &Path, arg: Option<&str>, tab: &str, quiet: bool, gone: impl FnOnce() + Send + 'static) -> Option<u32> {
    if quiet {
        return start_quietly(exe, tab, gone);
    }
    // a virus scanner may hold a program back for a moment
    let mut child = (0..4).find_map(|n| {
        std::thread::sleep(Duration::from_millis(150 * n));
        std::process::Command::new(exe).args(arg).env(ENV, tab).spawn().ok()
    })?;
    let pid = child.id();
    std::thread::spawn(move || {
        let _ = child.wait();
        gone();
    });
    Some(pid)
}

/// The Mac's.
pub fn touch(_exe: &Path) {}

/// Starts a tool in a window of its own.
pub fn run_alone(exe: &Path, arg: &str) {
    let _ = std::process::Command::new(exe).arg(arg).spawn();
}

/// Nobody has moved the mouse or pressed a key for a moment. A test that says where the pointer is has no hands.
pub fn hands_still() -> bool {
    #[repr(C)]
    struct LastInput {
        size: u32,
        at: u32,
    }
    #[link(name = "user32")]
    unsafe extern "system" {
        fn GetLastInputInfo(info: *mut LastInput) -> i32;
    }
    if dotany_base::TEST_BUILD && std::env::var_os("DOTANY_TABS_POINTER").is_some() {
        return true;
    }
    let mut last = LastInput { size: std::mem::size_of::<LastInput>() as u32, at: 0 };
    let now = unsafe { windows_sys::Win32::System::SystemInformation::GetTickCount() };
    unsafe { GetLastInputInfo(&mut last) == 0 || now.wrapping_sub(last.at) as u128 >= STILL.as_millis() }
}

/// Starts a program nobody has asked for yet, without the ring Windows puts beside the pointer while one starts. `gone`
/// is told when it has ended.
fn start_quietly(exe: &Path, tab: &str, gone: impl FnOnce() + Send + 'static) -> Option<u32> {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::Foundation::CloseHandle;
    use windows_sys::Win32::System::Threading::{
        CREATE_UNICODE_ENVIRONMENT, CreateProcessW, INFINITE, PROCESS_INFORMATION, STARTF_FORCEOFFFEEDBACK,
        STARTUPINFOW, WaitForSingleObject,
    };
    let wide = |s: &std::ffi::OsStr| s.encode_wide().chain([0]).collect::<Vec<u16>>();
    let program = wide(exe.as_os_str());
    let mut line: Vec<u16> = [34].into_iter().chain(exe.as_os_str().encode_wide()).chain([34, 0]).collect();
    // this program's own surroundings, and the tab it is to be
    let mut around: Vec<u16> = Vec::new();
    for (k, v) in std::env::vars_os().filter(|(k, _)| k != ENV) {
        around.extend(k.encode_wide().chain([61]).chain(v.encode_wide()).chain([0]));
    }
    around.extend(format!("{ENV}={tab}").encode_utf16().chain([0, 0]));
    let mut info: PROCESS_INFORMATION = unsafe { std::mem::zeroed() };
    let ok = unsafe {
        let mut start: STARTUPINFOW = std::mem::zeroed();
        start.cb = std::mem::size_of::<STARTUPINFOW>() as u32;
        start.dwFlags = STARTF_FORCEOFFFEEDBACK;
        let none = std::ptr::null();
        CreateProcessW(
            program.as_ptr(),
            line.as_mut_ptr(),
            none,
            none,
            0,
            CREATE_UNICODE_ENVIRONMENT,
            around.as_ptr().cast(),
            std::ptr::null(),
            &start,
            &mut info,
        )
    };
    if ok == 0 {
        return None;
    }
    unsafe { CloseHandle(info.hThread) };
    let process = info.hProcess as isize;
    std::thread::spawn(move || {
        unsafe {
            WaitForSingleObject(process as _, INFINITE);
            CloseHandle(process as _);
        }
        gone();
    });
    Some(info.dwProcessId)
}

pub fn free_memory() -> u64 {
    // a test says how much there is, in MB, in this file
    if dotany_base::TEST_BUILD {
        let said = std::env::var_os("DOTANY_TABS_MEMORY").and_then(|f| std::fs::read_to_string(f).ok());
        if let Some(mb) = said.and_then(|t| t.trim().parse::<u64>().ok()) {
            return mb << 20;
        }
    }
    use windows_sys::Win32::System::SystemInformation::{GlobalMemoryStatusEx, MEMORYSTATUSEX};
    unsafe {
        let mut m: MEMORYSTATUSEX = std::mem::zeroed();
        m.dwLength = std::mem::size_of::<MEMORYSTATUSEX>() as u32;
        // what programs may still ask for (memory and page file together) can run out while much of the memory itself
        // is free: a game asks for far more than it uses. Then programs fail, whoever asks next
        if GlobalMemoryStatusEx(&mut m) == 0 { 0 } else { m.ullAvailPhys.min(m.ullAvailPageFile) }
    }
}

pub fn end_program(pid: u32) {
    use windows_sys::Win32::Foundation::CloseHandle;
    use windows_sys::Win32::System::Threading::{OpenProcess, PROCESS_TERMINATE, TerminateProcess};
    unsafe {
        let p = OpenProcess(PROCESS_TERMINATE, 0, pid);
        if !p.is_null() {
            TerminateProcess(p, 0);
            CloseHandle(p);
        }
    }
}
