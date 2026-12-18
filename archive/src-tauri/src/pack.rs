//! Writing a new archive from the page's list, with dotany-unpack's writer (`shared/unpack`, its `pack` module), the
//! one the hub's converter writes with too. What is added here: on the Mac each name is composed (NFC) first, the form
//! Windows and every other system read as the name typed (the Mac's disks give names decomposed).

pub use dotany_unpack::pack::{Counted, Format, Level, Node, PackError};
use dotany_unpack::source::Source;
use std::path::Path;
use std::sync::atomic::{AtomicBool, AtomicU64};

/// Writes `nodes` as a new archive into `out`, in their order. `done` counts bytes read for the progress line.
#[allow(clippy::too_many_arguments)]
pub fn write_archive(
    out: &Path,
    format: Format,
    level: Level,
    password: Option<&str>,
    read_password: Option<&str>,
    source: Option<&mut Source>,
    nodes: &[Node],
    done: &AtomicU64,
    now: &dyn Fn(&str),
    stop: &AtomicBool,
) -> Result<(), PackError> {
    // composing a name never adds or takes away a `/`, `\` or `.`, so composing before the writer cleans the path
    // gives the same name as composing after
    #[cfg(target_os = "macos")]
    let composed: Vec<Node> = nodes.iter().map(|n| Node { path: crate::platform::nfc(&n.path), ..n.clone() }).collect();
    #[cfg(target_os = "macos")]
    let nodes = &composed[..];
    dotany_unpack::pack::write_archive(out, format, level, password, read_password, source, nodes, done, now, stop)
}
