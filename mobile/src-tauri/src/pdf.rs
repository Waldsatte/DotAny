//! Marks made on a PDF page (highlights, pen lines, words added, signatures, a form filled in, pages turned) written
//! into the file. The writing is the PDF tool's own (`save::build`): the page sends the same plan the desktop window
//! does, and the changes are appended after the original bytes, so what wasn't touched stays as it was.
//!
//! Every save starts again from the file as it was when the page opened it, with every mark still on the screen: a
//! mark taken away or undone after an earlier save is gone from the file too, and none is written twice.

use crate::embed;
use crate::save::{self, Fail, Kind, Plan, Source};
use std::collections::HashMap;
use std::sync::{Arc, Mutex, OnceLock};
use tauri::AppHandle;

/// The file as the page opened it: (the page's session, the path, the bytes). One page shows one PDF at a time.
static OPENED: Mutex<Option<(String, String, Arc<Vec<u8>>)>> = Mutex::new(None);
/// The family's font for added words, read once from the app's own pages (`src/fonts`). Latin letters are in it too.
static FONTS: OnceLock<embed::Files> = OnceLock::new();

fn fonts(app: &AppHandle) -> &'static embed::Files {
    FONTS.get_or_init(|| {
        let mut files = embed::Files::new();
        if let Some(a) = app.asset_resolver().get("fonts/HarmonyOS_SansSC_Regular.ttf".into()) {
            files.insert("sans".into(), Arc::new(a.bytes));
        }
        files
    })
}

/// The bytes of the file as this opening of the page first read it. The session alone decides: a file renamed while
/// open is the same file, and reading it again from its new name would start from bytes that already hold the marks,
/// so every mark would be written a second time.
fn opened(session: &str, path: &str) -> Result<Arc<Vec<u8>>, String> {
    let mut held = OPENED.lock().unwrap_or_else(|e| e.into_inner());
    if let Some((s, p, bytes)) = held.as_mut() {
        if s == session {
            *p = path.to_string();
            return Ok(bytes.clone());
        }
    }
    let bytes = Arc::new(std::fs::read(path).map_err(|e| e.to_string())?);
    *held = Some((session.to_string(), path.to_string(), bytes.clone()));
    Ok(bytes)
}

/// The plan written over `path`. `session` names this opening of the page, so a later opening starts from the file as
/// it is then. Answers the new size, or "damaged" when the file can't be read as a PDF again, or what went wrong.
#[tauri::command(async)]
pub fn pdf_save(app: AppHandle, path: String, session: String, plan: String) -> Result<u64, String> {
    let plan: Plan = serde_json::from_str(&plan).map_err(|e| e.to_string())?;
    let bytes = opened(&session, &path)?;
    let mut sources = HashMap::new();
    sources.insert(0, Source { bytes, kind: Kind::Pdf, password: None });
    let files = fonts(&app);
    // a PDF the writer can't follow panics in this one save, not in the app
    let made = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| save::build(&plan, &sources, &HashMap::new(), files)))
        .map_err(|_| "damaged".to_string())?;
    let out = match made {
        Ok(b) => b,
        Err(Fail::Damaged(_)) => return Err("damaged".into()),
        Err(Fail::Other(d)) => return Err(d),
    };
    crate::write_all(&path, &out)?;
    Ok(out.len() as u64)
}
