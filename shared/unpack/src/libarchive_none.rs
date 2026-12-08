//! Stands in for `libarchive.rs` when the crate is built without the `libarchive` feature: the same names, nothing of
//! libarchive compiled or linked. Every reader fails to open, so a RAR, LHA, cpio, ar, .deb or RPM is reported damaged;
//! ZIP, 7z, TAR and the single-file formats never come here.

use std::io::{self, Read};
use std::path::Path;

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Format {
    Rar,
    Lha,
    Cpio,
    Ar,
}

pub struct LaEntry {
    pub name: Option<String>,
    pub raw: Option<Vec<u8>>,
    pub dir: bool,
    pub size: u64,
    pub mtime: Option<i64>,
    pub locked: bool,
    pub special: bool,
    pub link: Option<String>,
}

/// Never made: both ways of opening one fail, so its methods are never reached.
pub struct LaReader {
    never: std::convert::Infallible,
}

fn absent() -> io::Error {
    io::Error::new(io::ErrorKind::Unsupported, "built without libarchive")
}

impl LaReader {
    pub fn open(_path: &Path, _format: Format) -> io::Result<LaReader> {
        Err(absent())
    }

    pub fn stream(_from: Box<dyn Read + Send>, _format: Format) -> io::Result<LaReader> {
        Err(absent())
    }

    pub fn next(&mut self) -> io::Result<Option<LaEntry>> {
        match self.never {}
    }
}

impl Read for LaReader {
    fn read(&mut self, _buf: &mut [u8]) -> io::Result<usize> {
        match self.never {}
    }
}
