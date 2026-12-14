pub mod app;
pub mod formats;
pub mod media;
pub mod mkv;
pub mod mp4;
pub mod platform;
mod stream;
// the family's atomic save, as Video's own code reaches it
pub use dotany_base::atomic;
// the family's guard on lengths a file declares, reached by the readers as their sibling (`super::limits`), so that they
// are also built into other crates without this one
pub use dotany_base::limits;
