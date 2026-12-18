//! Word, Excel and PowerPoint files with a password (ECMA-376 Agile or Standard Encryption). With `--password` the
//! package inside is written to a folder of our own under the file's own name, and the command works on that; an edit
//! is locked again with the same password before it takes the original's place, so the file keeps its password. The
//! tools' own readers and jobs never see an encrypted file. Without `--password`, or with a wrong one, nothing is read.

use crate::args::Call;
use crate::fail::{Fail, What};
use crate::kind::{self, Kind};
use crate::place::Work;
use dotany_office_lock::Error;
use std::io::Read;
use std::path::{Path, PathBuf};

/// A file with a password, opened: the package under the file's own name, and the password that opened it.
pub struct Opened {
    pub file: PathBuf,
    pub password: String,
}

/// Whether `file` is a Word, Excel or PowerPoint file with a password; only a compound file is read through.
fn locked_bytes(file: &Path) -> Option<Vec<u8>> {
    if !matches!(kind::of(file), Some(Kind::Words | Kind::Sheets | Kind::Slides)) {
        return None;
    }
    let mut head = [0u8; 8];
    std::fs::File::open(file).and_then(|mut f| f.read_exact(&mut head)).ok()?;
    if head != dotany_office_lock::CFB {
        return None;
    }
    std::fs::read(file).ok().filter(|b| dotany_office_lock::is_locked(b))
}

/// Whether `file` is a Word, Excel or PowerPoint file with a password.
pub fn has_password(file: &Path) -> bool {
    locked_bytes(file).is_some()
}

/// `file` opened with the password given, into `work` (a folder `in` there, so nothing else in it is named the same);
/// None when the file has no password.
pub fn open(file: &Path, call: &Call, work: &Work) -> Result<Option<Opened>, Fail> {
    let Some(bytes) = locked_bytes(file) else { return Ok(None) };
    let Some(password) = call.password() else { return Err(Fail::at(file, What::Password)) };
    let package = dotany_office_lock::unlock(&bytes, password).map_err(|e| {
        Fail::at(
            file,
            match e {
                Error::Password => What::WrongPassword,
                Error::Damaged => What::Damaged,
                Error::Unsupported => What::NotFor(
                    "The file is encrypted in a way DotAny can't open: only a password opens it here, not a \
                     certificate."
                        .into(),
                ),
            },
        )
    })?;
    let dir = work.dir.join("in");
    let inner = dir.join(file.file_name().unwrap_or("file".as_ref()));
    std::fs::create_dir_all(&dir)
        .and_then(|_| std::fs::write(&inner, package))
        .map_err(|_| Fail::at(file, What::Failed("couldn't write a temporary file".into())))?;
    Ok(Some(Opened { file: inner, password: password.to_string() }))
}

/// A file made from the package, locked with the password again where it is.
pub fn lock_again(made: &Path, opened: &Opened, file: &Path) -> Result<(), Fail> {
    let bytes = std::fs::read(made).map_err(|_| Fail::at(file, What::Failed("the edited file went missing".into())))?;
    let locked = dotany_office_lock::lock(&bytes, &opened.password).map_err(|e| Fail::at(file, What::Failed(e)))?;
    std::fs::write(made, locked).map_err(|_| Fail::at(file, What::Unwritable))
}

/// A failure while working on the package, said of the file the person named.
pub fn of(file: &Path) -> impl Fn(Fail) -> Fail + '_ {
    move |f| Fail { file: f.file.as_ref().map(|_| file.display().to_string()), ..f }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::args::{Asked, parse};

    fn call(args: &[&str]) -> Call {
        match parse(&args.iter().map(|s| s.to_string()).collect::<Vec<_>>()).unwrap() {
            Asked::Run(c) => c,
            _ => unreachable!(),
        }
    }

    #[test]
    fn a_file_with_a_password_is_read_only_with_it() {
        let work = Work::new().unwrap();
        let file = work.dir.join("Report.docx");
        std::fs::write(&file, dotany_office_lock::lock(b"PK\x03\x04 the document", "secret").unwrap()).unwrap();
        let path = file.display().to_string();
        let e = open(&file, &call(&["read", &path]), &work).err().unwrap();
        assert_eq!(e.what, What::Password);
        let e = open(&file, &call(&["read", &path, "--password", "nope"]), &work).err().unwrap();
        assert_eq!(e.what, What::WrongPassword);
        let o = open(&file, &call(&["read", &path, "--password", "secret"]), &work).unwrap().unwrap();
        assert_eq!(o.file.file_name(), file.file_name(), "the package keeps the file's own name");
        assert_eq!(std::fs::read(&o.file).unwrap(), b"PK\x03\x04 the document");

        // an edit made from it is locked again with the same password
        let made = work.dir.join("made.docx");
        std::fs::write(&made, b"PK\x03\x04 edited").unwrap();
        lock_again(&made, &o, &file).unwrap();
        let back = std::fs::read(&made).unwrap();
        assert_eq!(dotany_office_lock::unlock(&back, "secret").unwrap(), b"PK\x03\x04 edited");

        // a file without one, or of another kind, is left as it is
        let plain = work.dir.join("Plain.docx");
        std::fs::write(&plain, b"PK\x03\x04").unwrap();
        assert!(open(&plain, &call(&["read", &plain.display().to_string()]), &work).unwrap().is_none());
        let pdf = work.dir.join("a.pdf");
        std::fs::copy(&file, &pdf).unwrap();
        let pdf_path = pdf.display().to_string();
        assert!(open(&pdf, &call(&["read", &pdf_path, "--password", "secret"]), &work).unwrap().is_none());
    }
}
