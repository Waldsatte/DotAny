//! A recording DotAny Recorder made of the computer and the microphone at once keeps each by itself too, in the folder
//! `Tracks` beside it: `<name> - Computer.wav` and `<name> - Microphone.wav`. Opened with them, the two can be made
//! louder and quieter apart (`Pcm::parts`, `Recipe::parts`). Without them, or once the recording has been changed since,
//! it is a sound like any other.

use crate::decode::read_file;
use crate::store::Pcm;
use std::path::{Path, PathBuf};
use std::sync::atomic::AtomicU64;

/// The names are DotAny Recorder's (`takes::track_path` in its engine).
fn paths(song: &Path) -> Option<[PathBuf; 2]> {
    let stem = song.file_stem()?.to_string_lossy().into_owned();
    let dir = song.with_file_name("Tracks");
    Some(["Computer", "Microphone"].map(|p| dir.join(format!("{stem} - {p}.wav"))))
}

/// The sound with its parts, if it has them. `seq` and `current` as in `read_file`.
pub fn find(song: &Path, pcm: Pcm, temp_dir: &Path, seq: u64, current: &AtomicU64) -> Pcm {
    let Some(paths) = paths(song) else { return pcm };
    if !paths.iter().all(|p| p.is_file()) {
        return pcm;
    }
    let read = |p: &Path| read_file(p, temp_dir, seq, current).ok().map(|d| d.pcm);
    match (read(&paths[0]), read(&paths[1])) {
        (Some(computer), Some(mic)) => pcm.with_parts([computer, mic]),
        _ => pcm,
    }
}
