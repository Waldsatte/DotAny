//! The converter's readers and writers one piece at a time, for the `dotany` command, which reads files and changes
//! them as well as converting them. Nothing here is a second copy: each piece is the one `convert` itself uses.

/// Outputs beside the original under free names (`name (2).ext`), never over anything.
pub use crate::out::Outputs;

/// Pictures: what one is, one to look at, and turning, cropping and resizing before it is written.
pub mod picture {
    pub use crate::picture::{Edits, edit, edited_size, facts, png_to_look_at};
}

/// Word, rtf, odt, doc, Markdown and text read as Markdown, with comments and tracked changes.
pub mod words {
    pub use crate::words::read_markdown;
}

/// Workbooks, CSV and databases read as data; a text table written again as UTF-8.
pub mod table {
    pub use crate::table::{as_utf8, read_data};
}

/// The extension in lower case, two-part ones (`.tar.gz`) as one.
pub fn ext_of(p: &std::path::Path) -> String {
    crate::ext_of(p)
}

/// The name without its extension.
pub fn stem_of(p: &std::path::Path) -> String {
    crate::stem_of(p)
}

/// The formats a file can be converted to, by its family; `None` when the converter doesn't read it.
pub fn writes_for(p: &std::path::Path) -> Option<(crate::Family, &'static [&'static str])> {
    let (f, _) = crate::family_of(&crate::ext_of(p))?;
    Some((f, crate::writes(f)))
}

/// Words in a text file, in the encoding found as Sheets and Text find it (a BOM, valid UTF-8, or the likeliest
/// guess).
pub fn decode_text(bytes: &[u8]) -> String {
    crate::table::decode_text(bytes)
}
