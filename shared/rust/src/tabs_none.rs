//! Tabs (tabs.rs) on a system that doesn't have them yet: no window is ever one.

use serde_json::Value;
use tauri::WebviewWindow;

pub(crate) fn join() {}
pub(crate) fn hand_off(_tool: &crate::Tool) -> bool {
    false
}
pub(crate) fn takes(_label: &str) -> bool {
    false
}
pub(crate) fn starts_hidden() -> bool {
    false
}
pub(crate) fn script(_name: &str) -> String {
    String::new()
}
pub(crate) fn prepare(_window: &WebviewWindow) {}
pub(crate) fn ready(_label: &str) -> bool {
    false
}
pub(crate) fn close_all(_label: &str) -> bool {
    false
}
pub(crate) fn control(_label: &str, _action: &str) -> bool {
    false
}
pub(crate) fn maximized(_label: &str) -> Option<bool> {
    None
}
pub(crate) fn whole(_label: &str) -> Option<(u32, u32)> {
    None
}
pub(crate) fn leave(_window: &WebviewWindow) -> bool {
    false
}
pub(crate) fn here() -> bool {
    false
}
pub fn make(_tool: &str, _ext: &str) -> bool {
    false
}
pub fn open_path(_path: &str) -> bool {
    false
}
#[tauri::command]
pub fn tabs_say(_window: WebviewWindow, _msg: Value) {}
