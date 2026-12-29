//! The sound under DotAny Recorder, without a window: what can be recorded (the programs making a sound, the whole
//! computer, a microphone), how loud each is, and the recording itself, written to disk as it is heard.
//!
//! - `stream`: one source's sound, arriving in a ring. `system` opens it: `windows` (WASAPI) or `other` (cpal, the
//!   microphone alone).
//! - `mix`: the lit sources brought to one clock and added up. `record`: the thread that writes them to the take's files.
//! - `watch`: the sources and their loudness, for the page to show before and while recording.
//! - `wav`: the one kind of file a take is. `takes`: the files of the recordings folder.

pub mod mix;
pub mod record;
pub mod stream;
pub mod takes;
pub mod watch;
pub mod wav;

#[cfg(windows)]
#[path = "windows.rs"]
pub mod system;
#[cfg(not(windows))]
#[path = "other.rs"]
pub mod system;

use serde::Serialize;

/// One moment of sound, left and right.
pub type Frame = [f32; 2];

/// The whole computer's name among the sources, and the microphone's. A program's is its file's path.
pub const COMPUTER: &str = "pc";
pub const MIC: &str = "mic";

#[derive(Serialize, Clone, Debug, PartialEq)]
pub struct Mic {
    pub id: String,
    pub name: String,
}

/// With DOTANY_RECORDER_TEST_TONE set, every source is a known tone made at a real one's pace: no microphone or program
/// is listened to, and tests can check every sample that reaches the disk.
pub fn tones() -> bool {
    std::env::var_os("DOTANY_RECORDER_TEST_TONE").is_some()
}

/// The inputs the system offers.
pub fn mics() -> Vec<Mic> {
    system::mics()
}

/// Whether programs and the whole computer can be recorded on this system.
pub fn hears_programs() -> bool {
    tones() || system::HEARS_PROGRAMS
}
