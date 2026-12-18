//! Pictures as DotAny Image reads them, kept once: Image uses this crate, and so does the hub's converter
//! (`shared/convert`), so a fix here reaches both.
//! - `formats`: what a file really is, from its first bytes, and what is refused;
//! - `metadata`, `exif`: what a picture carries besides pixels (colour profile, EXIF, XMP and so on), read, carried
//!   across and taken out;
//! - `ops`: what happens to pixels: turning, cropping, the sliders, drawing, resizing;
//! - `pcx`, `ilbm`: our own readers for PCX and IFF ILBM;
//! - `encode` (with the `encode` feature): from finished pixels to the bytes of each format Image writes, so Image's
//!   Save As and the converter write the same files.
//!
//! Decoding the other formats stays with each program: Image keeps every frame and page of a picture within its memory
//! budget, the converter reads the first one.

#[cfg(feature = "encode")]
pub mod encode;
pub mod exif;
pub mod formats;
pub mod ilbm;
pub mod metadata;
pub mod ops;
pub mod pcx;
