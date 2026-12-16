//! The pictures beside this one, in the order a person expects: by when each was taken (the default), or by name, 2
//! before 10, ignoring case. The family's (dotany_base::folder), asked about pictures.

use crate::formats;
use std::collections::HashMap;
use std::fs::File;
use std::io::{Read, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};

pub use dotany_base::folder::natural;

/// The order Previous and Next go in.
#[derive(Clone, Copy, Debug, PartialEq)]
pub enum Order {
    /// Oldest first: the time a photo was taken, written in it, or else the time the file was last changed.
    Time,
    Name,
}

/// Every picture we can open in this file's folder, by name.
pub fn pictures_beside(path: &Path) -> Vec<PathBuf> {
    dotany_base::folder::files_beside(path, formats::allowed_name)
}

/// The next picture along, wrapping at the ends. `zone` is the computer's offset from UTC in minutes, for photos whose
/// time doesn't say its own. A file that has just disappeared still has a place: by time, where it was the last time it
/// was seen; by name (or never seen), where its name would sort.
pub fn neighbour(path: &Path, step: i32, order: Order, zone: i32) -> Option<PathBuf> {
    if order == Order::Name {
        return dotany_base::folder::neighbour(path, step, formats::allowed_name);
    }
    let all = pictures_beside(path);
    let name = path.file_name()?;
    let here = all.iter().find(|p| p.file_name().is_some_and(|n| dotany_base::platform::same_name(n, name))).cloned();
    let mut keyed: Vec<(i64, PathBuf)> = all.into_iter().map(|p| (time_of(&p, zone), p)).collect();
    let key = match &here {
        Some(h) => keyed.iter().find(|(_, p)| p == h).map_or(0, |k| k.0),
        None => match known_time(path, zone) {
            Some(k) => k,
            None => return dotany_base::folder::neighbour(path, step, formats::allowed_name),
        },
    };
    // a stable sort: pictures of the same second stay in name order
    keyed.sort_by_key(|k| k.0);
    if keyed.is_empty() || (here.is_some() && keyed.len() == 1) {
        return None;
    }
    let n = keyed.len() as i64;
    let at = match here {
        Some(h) => keyed.iter().position(|(_, p)| p == &h).unwrap_or(0) as i64 + step as i64,
        None => {
            let name = name.to_string_lossy();
            let later = |k: i64, p: &Path| {
                k > key || (k == key && p.file_name().is_some_and(|n| natural(&n.to_string_lossy(), &name).is_gt()))
            };
            let after = keyed.iter().position(|(k, p)| later(*k, p)).unwrap_or(keyed.len());
            if step > 0 { after as i64 } else { after as i64 - 1 }
        }
    };
    Some(keyed.swap_remove(at.rem_euclid(n) as usize).1)
}

pub fn count_beside(path: &Path) -> usize {
    dotany_base::folder::count_beside(path, formats::allowed_name)
}

/// What was read of each picture in the last folder looked at: its size and time as the file system said them, and
/// the time it sorts by. One folder only, so it never grows past the pictures of one folder.
struct Seen {
    dir: PathBuf,
    files: HashMap<PathBuf, (u64, SystemTime, Stamp)>,
}
static SEEN: Mutex<Option<Seen>> = Mutex::new(None);

/// A picture's time as read: the wall clock it was taken by, with its zone when it says one, or the file's own time.
#[derive(Clone, Copy)]
enum Stamp {
    Taken(i64, Option<i32>),
    Changed(i64),
}

impl Stamp {
    fn utc(self, zone: i32) -> i64 {
        match self {
            Stamp::Taken(wall, own) => wall - i64::from(own.unwrap_or(zone)) * 60,
            Stamp::Changed(secs) => secs,
        }
    }
}

fn known_time(path: &Path, zone: i32) -> Option<i64> {
    let seen = SEEN.lock().ok()?;
    seen.as_ref()?.files.get(path).map(|f| f.2.utc(zone))
}

/// The time a picture sorts by, in seconds since 1970 UTC: when it was taken, as its EXIF says, or else when the file
/// was last changed. Read once per picture while it stays the same size and time.
fn time_of(path: &Path, zone: i32) -> i64 {
    let Ok(meta) = std::fs::metadata(path) else { return i64::MAX };
    let (len, changed) = (meta.len(), meta.modified().unwrap_or(UNIX_EPOCH));
    let dir = path.parent().map(Path::to_path_buf).unwrap_or_default();
    if let Ok(mut seen) = SEEN.lock() {
        if seen.as_ref().is_some_and(|s| s.dir == dir) {
            if let Some(&(l, c, k)) = seen.as_ref().and_then(|s| s.files.get(path)) {
                if l == len && c == changed {
                    return k.utc(zone);
                }
            }
        } else {
            *seen = Some(Seen { dir: dir.clone(), files: HashMap::new() });
        }
    }
    let stamp = taken(path).map(|(wall, own)| Stamp::Taken(wall, own)).unwrap_or_else(|| {
        Stamp::Changed(match changed.duration_since(UNIX_EPOCH) {
            Ok(d) => d.as_secs() as i64,
            Err(e) => -(e.duration().as_secs() as i64),
        })
    });
    if let Ok(mut seen) = SEEN.lock() {
        if let Some(s) = seen.as_mut().filter(|s| s.dir == dir) {
            s.files.insert(path.to_path_buf(), (len, changed, stamp));
        }
    }
    stamp.utc(zone)
}

/// The EXIF time in a JPEG (its APP1 segment, reached by skipping the segments before it, so a large photo costs a
/// few small reads) or a TIFF (from its first 256 KB). Other kinds carry it rarely, or at their end, and sort by the
/// file's time.
fn taken(path: &Path) -> Option<(i64, Option<i32>)> {
    let mut f = File::open(path).ok()?;
    let mut head = [0u8; 4];
    f.read_exact(&mut head).ok()?;
    if head[..2] == [0xFF, 0xD8] {
        f.seek(SeekFrom::Start(2)).ok()?;
        // a JPEG's segments before its picture data are few; 64 is far more than any camera writes
        for _ in 0..64 {
            let mut m = [0u8; 4];
            f.read_exact(&mut m).ok()?;
            if m[0] != 0xFF || m[1] == 0xDA || m[1] == 0xD9 {
                return None;
            }
            let len = u16::from_be_bytes([m[2], m[3]]) as usize;
            if len < 2 {
                return None;
            }
            if m[1] == 0xE1 {
                let mut seg = vec![0u8; len - 2];
                f.read_exact(&mut seg).ok()?;
                if let Some(blob) = seg.strip_prefix(b"Exif\0\0") {
                    return crate::exif::taken(blob);
                }
            } else {
                f.seek(SeekFrom::Current(len as i64 - 2)).ok()?;
            }
        }
        return None;
    }
    if &head == b"II*\0" || &head == b"MM\0*" {
        let mut blob = head.to_vec();
        f.take(256 * 1024).read_to_end(&mut blob).ok()?;
        return crate::exif::taken(&blob);
    }
    None
}
