pub mod app;
mod convert;
pub mod feedback;
pub use dotany_base::net;
// the Notices page: the list, its emoji and polls
pub mod notice;
mod system;
// the files open in DotAny's window, each a tab
#[cfg(windows)]
mod tabs;
// the notification area's DotAny
#[cfg(windows)]
mod tray;
#[cfg(windows)]
mod tray_shape;
pub mod update;
