//! Trimming a film without encoding it again: a cut lands on a keyframe, and the samples of the part kept are copied
//! byte for byte into a new MP4 or MKV. The reading and the plan of the new file are the desktop Video's own
//! (`video/src-tauri/src/{formats,media,mp4,mkv}.rs`, compiled in by path, see lib.rs); this side only asks and writes.

use crate::formats;
use crate::media::{Edit, Media};
use serde::Serialize;
use std::fs::{self, File};
use std::path::{Path, PathBuf};

#[derive(Serialize)]
pub struct FilmFacts {
    /// Whether the film's insides can be cut (an MP4 or MKV with a picture track that this reader understands).
    can_trim: bool,
    /// Where a cut can land, in seconds from the start, in order.
    keys: Vec<f64>,
    duration: f64,
}

fn open(path: &Path) -> Result<Media, String> {
    let kind = formats::sniff_file(path).map_err(|e| e.to_string())?.ok_or("not a film")?;
    Ok(Media::open(path, kind))
}

/// What the trim screen needs to know about a film. A film that can't be read answers can_trim false, never an error.
#[tauri::command(async)]
pub fn film_facts(path: String) -> FilmFacts {
    match open(Path::new(&path)) {
        Ok(m) => {
            let f = m.facts();
            FilmFacts { can_trim: f.can_trim && !f.keys.is_empty(), keys: f.keys, duration: f.duration }
        }
        Err(_) => FilmFacts { can_trim: false, keys: Vec::new(), duration: 0.0 },
    }
}

/// Writes the part of the film from keyframe `from_key` up to keyframe `to_key` (indices into `keys`; left out, the
/// film's own start or end) into `out`, which may be the film itself. Written through a temporary file beside it, so a
/// cut-off write never leaves half a film. Answers the new file's size.
#[tauri::command(async)]
pub fn film_trim(path: String, from_key: Option<usize>, to_key: Option<usize>, out: String) -> Result<u64, String> {
    let source = PathBuf::from(&path);
    let media = open(&source)?;
    let plan = media.plan(&source, &Edit { from_key, to_key, title: None, cover: None })?;
    let target = PathBuf::from(&out);
    if let Some(dir) = target.parent() {
        fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    }
    let tmp = PathBuf::from(format!("{out}.dotany-tmp"));
    let written = (|| {
        let mut from = File::open(&source)?;
        let mut to = File::create(&tmp)?;
        plan.write_until(&mut from, &mut to, None)?;
        to.sync_all()?;
        drop(to);
        drop(from);
        fs::rename(&tmp, &target)
    })();
    if let Err(e) = written {
        let _ = fs::remove_file(&tmp);
        return Err(e.to_string());
    }
    Ok(plan.size)
}
