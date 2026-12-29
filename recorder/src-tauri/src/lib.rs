pub mod app;
#[cfg(any(windows, target_os = "macos"))]
mod dragout;
mod encode;
#[cfg(target_os = "macos")]
mod mic_mac;
mod stream;

use dotany_recorder_engine::wav;
