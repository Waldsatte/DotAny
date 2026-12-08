//! A window's page printed to a PDF file, with no print panel: what its `@media print` rules put on paper, as Print…
//! would, written to a file the family's way. For a tool that saves a PDF of what it shows (Text's Save As).
//!
//! Each system's printer does it (`platform::print_to_pdf`). On Windows WebView2 prints on the sheet and with the margins
//! the caller gives: give the same as the page's `@page` rule, so the page and the printer agree whichever of the two
//! wins. On the Mac WKWebView prints on the paper the program prints on, with the page's own `@page` margins, as Print…
//! does there.
//!
//! The printer writes to a file of the program's own in the system's temporary folder; only a whole PDF is then written
//! to the person's path (`atomic_write`), so a failed print leaves nothing behind.

use crate::atomic::{WriteError, WriteFailure, atomic_write};
use crate::platform;
use std::fs;
use std::path::{Path, PathBuf};
use tauri::WebviewWindow;

/// A sheet and its margins, in inches. The Mac uses neither (see the module's note).
#[derive(Clone, Copy, Debug)]
pub struct Sheet {
    pub width: f64,
    pub height: f64,
    pub top: f64,
    pub right: f64,
    pub bottom: f64,
    pub left: f64,
}

/// The window's page printed to a PDF at `path`. Answers the PDF's size in bytes.
pub fn print_pdf(window: &WebviewWindow, path: &Path, sheet: Sheet) -> Result<u64, WriteError> {
    let other = |detail: String| WriteError { kind: WriteFailure::Other, detail };
    let temp = temp_file();
    let printed = platform::print_to_pdf(window, &temp, sheet).and_then(|_| fs::read(&temp).map_err(|e| e.to_string()));
    let _ = fs::remove_file(&temp);
    let bytes = printed.map_err(other)?;
    if !bytes.starts_with(b"%PDF") {
        return Err(other("not a pdf".into()));
    }
    atomic_write(path, &bytes)?;
    Ok(bytes.len() as u64)
}

/// A file of this process's own in the system's temporary folder, a new one each time.
fn temp_file() -> PathBuf {
    static N: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
    let n = N.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
    let dir = std::env::temp_dir().join(format!("dotany-print-{}", std::process::id()));
    let _ = fs::create_dir_all(&dir);
    dir.join(format!("{n}.pdf"))
}
