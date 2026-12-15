//! Archives: what is inside is listed and one entry read back out by Archive's own reader (dotany-unpack); extracting
//! and packing (with its encryption, when a password is given) are Archive's own, through a job, so the same safety
//! rules and names apply as in its window.

use crate::answer::Answer;
use crate::args::Call;
use crate::fail::{Fail, What};
use crate::job::{self, Ask};
use crate::kind::ARCHIVE;
use crate::place::{self, Work};
use dotany_unpack::source::{Entry, EntryError, OpenError, Source};
use serde_json::{Value, json};
use std::path::{Path, PathBuf};

/// Entries listed at once.
const MOST_ENTRIES: usize = 2000;

fn open(file: &Path, password: Option<&str>) -> Result<Source, Fail> {
    if !file.exists() {
        return Err(Fail::at(file, What::Missing));
    }
    std::panic::catch_unwind(|| Source::open(file, password)).unwrap_or(Err(OpenError::Damaged)).map_err(|e| {
        Fail::at(
            file,
            match e {
                OpenError::Damaged => What::Damaged,
                OpenError::Locked => What::Password,
                OpenError::WrongPassword => What::WrongPassword,
            },
        )
    })
}

fn b64(s: &str) -> Vec<u8> {
    let val = |c: u8| match c {
        b'A'..=b'Z' => Some(c - b'A'),
        b'a'..=b'z' => Some(c - b'a' + 26),
        b'0'..=b'9' => Some(c - b'0' + 52),
        b'+' | b'-' => Some(62),
        b'/' | b'_' => Some(63),
        _ => None,
    };
    let mut out = Vec::new();
    let (mut acc, mut bits) = (0u32, 0);
    for v in s.bytes().filter_map(val) {
        acc = (acc << 6) | v as u32;
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            out.push((acc >> bits) as u8);
        }
    }
    out
}

/// An entry's path inside the archive: as recorded, or its raw bytes read in the likeliest encoding.
pub fn name_of(e: &Entry) -> String {
    match (&e.n, &e.r) {
        (Some(n), _) => n.clone(),
        (None, Some(r)) => dotany_convert::parts::decode_text(&b64(r)),
        _ => String::new(),
    }
}

fn entry_json(e: &Entry) -> Value {
    let mut v = json!({ "path": name_of(e), "size": e.s });
    if e.d {
        v["folder"] = true.into();
        v.as_object_mut().unwrap().remove("size");
    }
    if let Some(t) = &e.t {
        v["modified"] = t.clone().into();
    }
    v
}

/// `read`: the entries, each with its path inside the archive and size.
pub fn list(file: &Path, call: &Call) -> Result<Answer, Fail> {
    let src = open(file, call.password())?;
    let entries: Vec<Value> = src.entries.iter().take(MOST_ENTRIES).map(entry_json).collect();
    let mut v = json!({ "format": src.kind.name(), "entries": entries });
    if src.entries.len() > MOST_ENTRIES {
        v["note"] = format!(
            "The first {MOST_ENTRIES} of {} entries are listed. Read one with --entry PATH.",
            src.entries.len()
        )
        .into();
    }
    Ok(Answer::Json(v))
}

/// `info`: the format and what it holds, in numbers.
pub fn info(file: &Path, call: &Call) -> Result<Answer, Fail> {
    let src = open(file, call.password())?;
    let files = src.entries.iter().filter(|e| !e.d).count();
    let size: u64 = src.entries.iter().filter(|e| !e.d).map(|e| e.s).sum();
    let packed = std::fs::metadata(file).map(|m| m.len()).unwrap_or(0);
    Ok(Answer::Json(json!({
        "format": src.kind.name(),
        "entries": src.entries.len(),
        "files": files,
        "folders": src.entries.len() - files,
        "size": size,
        "archiveSize": packed,
    })))
}

/// The leaf of an entry's path, safe as a file name.
fn leaf(name: &str) -> Option<String> {
    let leaf = name.trim_end_matches(['/', '\\']).rsplit(['/', '\\']).next()?.trim();
    let clean: String = leaf.chars().filter(|c| !"<>:\"|?*".contains(*c) && !c.is_control()).collect();
    (!clean.is_empty() && clean != "." && clean != "..").then_some(clean)
}

/// One entry written to a folder of our own, to be read like a file on its own. The archive is never changed.
pub fn entry(file: &Path, path: &str, password: Option<&str>) -> Result<(Work, PathBuf), Fail> {
    let mut src = open(file, password)?;
    let want = path.trim_matches(['/', '\\']).replace('\\', "/");
    let found = src
        .entries
        .iter()
        .find(|e| !e.d && name_of(e).trim_matches(['/', '\\']).replace('\\', "/") == want)
        .map(|e| (e.i, name_of(e)));
    let Some((i, name)) = found else {
        return Err(Fail::at(
            file,
            What::Usage(format!(
                "There's no file \u{201c}{path}\u{201d} in the archive. See its entries with `dotany read`."
            )),
        ));
    };
    let work = Work::new()?;
    let to = work.dir.join(leaf(&name).unwrap_or_else(|| "entry".into()));
    let mut out = std::fs::File::create(&to)
        .map_err(|_| Fail::at(file, What::Failed("couldn't write a temporary file".into())))?;
    match src.copy_one(i, password, &mut out) {
        Ok(_) => Ok((work, to)),
        Err(EntryError::Password) if password.is_some() => Err(Fail::at(file, What::WrongPassword)),
        Err(EntryError::Password) => Err(Fail::at(file, What::Password)),
        Err(EntryError::Unsupported) => {
            Err(Fail::at(file, What::Edit("This entry is encrypted in a way DotAny doesn't read.".into())))
        }
        Err(EntryError::Damaged) => Err(Fail::at(file, What::Damaged)),
    }
}

/// `extract`: Archive's own Extract into a new folder beside the archive.
pub fn extract(file: &Path, call: &Call) -> Result<Answer, Fail> {
    if !file.exists() {
        return Err(Fail::at(file, What::Missing));
    }
    let mut args = serde_json::Map::new();
    if let Some(p) = call.password() {
        args.insert("password".into(), p.into());
    }
    if let Some(e) = call.get("entry") {
        args.insert("entries".into(), json!(e.split(',').map(str::trim).collect::<Vec<_>>()));
    }
    // the job extracts into a folder beside the archive, so what it made is moved, not copied
    let here = Work::beside(file)?;
    let a = job::run_into(
        Ask { tool: ARCHIVE, what: "extract", file, more: &[], args: args.into(), limit: 3600 },
        &here.dir,
    )?;
    let made = a.value["folder"].as_str().map(PathBuf::from).filter(|p| p.starts_with(&here.dir) && p.exists());
    let Some(made) = made else {
        return Err(Fail::at(file, What::Failed("DotAny Archive extracted nothing".into())));
    };
    let name = made.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or_default();
    let to = place::move_dir_beside(file, &made, &name)?;
    Ok(Answer::Made(vec![to]))
}

/// The password a new archive is locked with: Archive's own AES-256 in a ZIP or a 7z (the 7z's names stay readable, as
/// its Save As leaves them). A TAR has no encryption of its own, so a password for one is refused rather than dropped.
fn pack_password<'p>(to: &str, password: Option<&'p str>) -> Result<Option<&'p str>, What> {
    match password {
        None => Ok(None),
        Some("") => Err(What::Usage("The password is empty. Give one with --password, or leave it out.".into())),
        Some(_) if to == "tar" => {
            Err(What::Edit("A tar archive can't be locked with a password; pack it as zip or 7z instead.".into()))
        }
        Some(p) => Ok(Some(p)),
    }
}

/// `compress`: Archive's own writer, the new archive beside the first item.
pub fn compress(files: &[PathBuf], call: &Call) -> Result<Answer, Fail> {
    let first = &files[0];
    for f in files {
        if !f.exists() {
            return Err(Fail::at(f, What::Missing));
        }
    }
    let to = call
        .get("to")
        .map(|t| t.trim_start_matches('.').to_lowercase())
        .ok_or_else(|| Fail::usage("Say which archive to make with --to: zip, 7z or tar."))?;
    if !matches!(to.as_str(), "zip" | "7z" | "tar") {
        return Err(Fail::usage(format!("DotAny packs into zip, 7z or tar, not {to}.")));
    }
    let stem =
        first.file_name().map(|n| dotany_convert::parts::stem_of(Path::new(n))).unwrap_or_else(|| "archive".into());
    let stem =
        if first.is_dir() { first.file_name().map(|n| n.to_string_lossy().into_owned()).unwrap_or(stem) } else { stem };
    let mut args = json!({ "format": to, "name": format!("out.{to}") });
    if let Some(p) = pack_password(&to, call.password()).map_err(|w| Fail::at(first, w))? {
        args["password"] = p.into();
    }
    let a = job::run(Ask { tool: ARCHIVE, what: "compress", file: first, more: &files[1..], args, limit: 3600 })?;
    let made = a.out().join(format!("out.{to}"));
    if !made.is_file() {
        return Err(Fail::at(first, What::Failed("DotAny Archive packed nothing".into())));
    }
    Ok(Answer::Made(place::keep_beside(first, &[(made, Some(stem), to)])?))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_raw_name_is_read_in_its_likeliest_encoding() {
        // "abc" in base64
        assert_eq!(b64("YWJj"), b"abc");
        let e = Entry { i: 0, n: None, r: Some("YWJj".into()), d: false, s: 3, c: 3, t: None, u: None, l: false };
        assert_eq!(name_of(&e), "abc");
    }

    #[test]
    fn a_password_locks_a_zip_or_a_7z_and_is_refused_for_a_tar() {
        assert_eq!(pack_password("zip", Some("pw")), Ok(Some("pw")));
        assert_eq!(pack_password("7z", Some("pw")), Ok(Some("pw")));
        assert_eq!(pack_password("tar", None), Ok(None));
        assert!(matches!(pack_password("tar", Some("pw")), Err(What::Edit(s)) if s.contains("zip or 7z")));
        assert!(matches!(pack_password("zip", Some("")), Err(What::Usage(_))));
    }

    #[test]
    fn an_entry_leaf_is_a_safe_name() {
        assert_eq!(leaf("docs/report.pdf").as_deref(), Some("report.pdf"));
        assert_eq!(leaf("a\\b:c.txt").as_deref(), Some("bc.txt"));
        assert_eq!(leaf("x/.."), None);
    }
}
