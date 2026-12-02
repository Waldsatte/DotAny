//! The PDF tool's writer (`pdf/src-tauri/src/save.rs`), compiled into the phone app, reads one module of the family's
//! shared Rust crate: `dotany_base::limits`. The whole crate brings the desktop's windows, file watching and dialogs,
//! which have no phone build, so the phone gets that one module, the same file, under the same name.

#[path = "../../../shared/rust/src/limits.rs"]
pub mod limits;
