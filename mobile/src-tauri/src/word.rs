//! Word files (.docx) read into blocks and written back, by the same library as Text on the desktop
//! (`shared/words`). The page edits paragraphs; a block it gives back unchanged is written as the file's own bytes, and
//! what it can't show (tables, text boxes, tracked changes, a field) comes back as a locked block that is kept as it was.

use dotany_words::docx::{self, Block, Docx};
use std::sync::Mutex;

/// The document as last read or written: (the page's session, the path, the document). One page shows one file.
static OPEN: Mutex<Option<(String, String, Docx)>> = Mutex::new(None);

fn base64(bytes: &[u8]) -> String {
    const T: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(bytes.len().div_ceil(3) * 4);
    for c in bytes.chunks(3) {
        let n = (c[0] as u32) << 16 | (*c.get(1).unwrap_or(&0) as u32) << 8 | *c.get(2).unwrap_or(&0) as u32;
        for k in 0..4 {
            if k <= c.len() {
                out.push(T[(n >> (18 - 6 * k) & 63) as usize] as char);
            } else {
                out.push('=');
            }
        }
    }
    out
}

/// The file at `path` as blocks, with its pictures as data URLs keyed by their relationship. An empty file is a new,
/// blank document. Answers "not docx" when the bytes aren't a Word package.
#[tauri::command(async)]
pub fn word_open(path: String, session: String) -> Result<serde_json::Value, String> {
    let bytes = std::fs::read(&path).map_err(|e| e.to_string())?;
    let (word, opened) = if bytes.is_empty() {
        docx::blank()?
    } else {
        docx::open(bytes).map_err(|_| "not docx".to_string())?
    };
    let mut pictures = serde_json::Map::new();
    for b in &opened.blocks {
        if let Block::Image { rel: Some(rel), .. } = b {
            if let Some((data, mime)) = word.media(rel) {
                pictures.insert(rel.clone(), format!("data:{mime};base64,{}", base64(&data)).into());
            }
        }
    }
    let mut out = serde_json::to_value(&opened).map_err(|e| e.to_string())?;
    out["pictures"] = pictures.into();
    *OPEN.lock().unwrap_or_else(|e| e.into_inner()) = Some((session, path, word));
    Ok(out)
}

/// The page's blocks written over the file it opened in this session. Answers the numbers new lists were given, as
/// [key, number] pairs, so the page keeps them; or what went wrong.
#[tauri::command(async)]
pub fn word_save(path: String, session: String, blocks: Vec<Block>) -> Result<Vec<(u32, u32)>, String> {
    let mut held = OPEN.lock().unwrap_or_else(|e| e.into_inner());
    let Some((s, p, word)) = held.as_mut() else { return Err("not open".into()) };
    if *s != session {
        return Err("not open".into());
    }
    // the file may have been renamed since it was opened: this opening writes where it is now
    p.clone_from(&path);
    if word.read_only.is_some() {
        return Err("read only".into());
    }
    // pictures new to the file come as data URLs, so no folder is needed to find them
    let done = word.prepare(&blocks, None)?;
    if done.changed {
        crate::write_all(&path, &done.next.bytes)?;
    }
    *word = done.next;
    Ok(done.assigned)
}

#[cfg(test)]
mod tests {
    use super::base64;

    /// Round trip by hand: `DOTANY_DOCX_DIR=<folder> DOTANY_DOCX_OUT=<folder> cargo test --lib word_dump -- --ignored`
    /// writes each .docx's blocks (as the page gets them) to `<out>/<name>.json`; with a `<name>.back.json` there (the
    /// blocks the page gave back), it says whether the library would change the file, and writes what it would write to
    /// `<name>.out.docx`.
    #[test]
    #[ignore]
    fn word_dump() {
        use dotany_words::docx::{self, Block};
        let dir = std::env::var("DOTANY_DOCX_DIR").unwrap();
        let out = std::path::PathBuf::from(std::env::var("DOTANY_DOCX_OUT").unwrap());
        for e in std::fs::read_dir(dir).unwrap().flatten() {
            let path = e.path();
            if path.extension().and_then(|x| x.to_str()) != Some("docx") {
                continue;
            }
            let stem = path.file_stem().unwrap().to_string_lossy().into_owned();
            let Ok((word, opened)) = docx::open(std::fs::read(&path).unwrap()) else {
                println!("{stem}: not docx");
                continue;
            };
            let back = out.join(format!("{stem}.back.json"));
            if back.exists() {
                let blocks: Vec<Block> = serde_json::from_str(&std::fs::read_to_string(&back).unwrap()).unwrap();
                match word.prepare(&blocks, None) {
                    Ok(d) => {
                        println!("{stem}: changed={} read_only={:?}", d.changed, word.read_only);
                        if d.changed {
                            std::fs::write(out.join(format!("{stem}.out.docx")), &d.next.bytes).unwrap();
                        }
                    }
                    Err(e) => println!("{stem}: error {e}"),
                }
            } else {
                let mut v = serde_json::to_value(&opened).unwrap();
                let mut pics = serde_json::Map::new();
                for b in &opened.blocks {
                    if let Block::Image { rel: Some(rel), .. } = b {
                        if let Some((data, mime)) = word.media(rel) {
                            pics.insert(rel.clone(), format!("data:{mime};base64,{}", base64(&data)).into());
                        }
                    }
                }
                v["pictures"] = pics.into();
                std::fs::write(out.join(format!("{stem}.json")), v.to_string()).unwrap();
            }
        }
    }

    #[test]
    fn base64_pads() {
        assert_eq!(base64(b""), "");
        assert_eq!(base64(b"f"), "Zg==");
        assert_eq!(base64(b"fo"), "Zm8=");
        assert_eq!(base64(b"foo"), "Zm9v");
        assert_eq!(base64(b"foobar"), "Zm9vYmFy");
    }
}
