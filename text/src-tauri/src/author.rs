//! The name a new Word comment is signed with: the person signed in to the computer, as the system shows them (their
//! full name where the account has one, otherwise the account name).

/// The signed-in person's name; empty if the system gives none.
#[tauri::command]
pub fn comment_author() -> String {
    let name = shown_name().unwrap_or_default();
    let name = name.trim();
    if !name.is_empty() {
        return name.to_string();
    }
    std::env::var(if cfg!(windows) { "USERNAME" } else { "USER" }).unwrap_or_default().trim().to_string()
}

#[cfg(windows)]
fn shown_name() -> Option<String> {
    // EXTENDED_NAME_FORMAT's NameDisplay; a local account without a full name gives none
    const NAME_DISPLAY: i32 = 3;
    #[link(name = "secur32")]
    extern "system" {
        fn GetUserNameExW(format: i32, name: *mut u16, size: *mut u32) -> u8;
    }
    let mut buf = vec![0u16; 256];
    let mut size = buf.len() as u32;
    // SAFETY: the buffer holds `size` UTF-16 units, and the call writes no more than that, ending with a 0
    let ok = unsafe { GetUserNameExW(NAME_DISPLAY, buf.as_mut_ptr(), &mut size) };
    if ok == 0 || size == 0 {
        return None;
    }
    Some(String::from_utf16_lossy(&buf[..size as usize]))
}

#[cfg(target_os = "macos")]
fn shown_name() -> Option<String> {
    // the account's full name, as System Settings › Users & Groups shows it
    let out = std::process::Command::new("/usr/bin/id").arg("-F").output().ok()?;
    out.status.success().then(|| String::from_utf8_lossy(&out.stdout).into_owned())
}

#[cfg(not(any(windows, target_os = "macos")))]
fn shown_name() -> Option<String> {
    None
}
