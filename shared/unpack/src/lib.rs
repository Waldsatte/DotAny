//! Archives as DotAny Archive reads them, kept once: Archive uses this crate, and so does the hub's converter
//! (`shared/convert`), so a fix here reaches both.
//! - `source`: what's inside an archive, and reading it back out entry by entry, as a stream;
//! - `codec`: gzip, bzip2, xz and zstd, around one file, a TAR or a cpio, undone in Rust;
//! - `libarchive`: RAR, LHA, cpio and ar through libarchive's readers, built from vendor/ by build.rs (the
//!   `libarchive` feature, on by default);
//! - `mark`: the system's "came from the internet" mark an archive carries, given to each file written out of it;
//! - `pack` (the `pack` feature): writing a new archive, ZIP, 7z, TAR or TAR.GZ, from a list of entries.
//!
//! RAR, LHA, cpio and ar are only read: no code for writing them is compiled in.

pub mod codec;
#[cfg(feature = "libarchive")]
mod libarchive;
// built without libarchive: the same names, and every reader fails to open
#[cfg(not(feature = "libarchive"))]
#[path = "libarchive_none.rs"]
mod libarchive;
pub mod mark;
#[cfg(feature = "pack")]
pub mod pack;
pub mod source;
