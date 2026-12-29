//! The files a note names: a picture or another note is found from the note's folder, from the vault's, or by its name
//! alone anywhere in the vault, as Obsidian finds it. Only files on this computer that the note names are read.

use std::cell::OnceCell;
use std::collections::HashMap;
use std::path::{Path, PathBuf};

/// How much of a folder is looked through for a name: a vault is a person's notes; a folder that is none may be anything.
const VAULT: (usize, u32) = (40_000, 12);
const FOLDER: (usize, u32) = (2_000, 2);

pub struct Vault {
    dir: Option<PathBuf>,
    root: Option<PathBuf>,
    names: OnceCell<HashMap<String, PathBuf>>,
}

impl Vault {
    pub fn new(dir: Option<&Path>) -> Self {
        let dir = dir.and_then(|d| std::path::absolute(d).ok());
        let root = dir
            .as_ref()
            .and_then(|d| d.ancestors().take(16).find(|a| a.join(".obsidian").is_dir()))
            .map(Path::to_path_buf);
        Vault { dir, root, names: OnceCell::new() }
    }
    pub fn is_obsidian(&self) -> bool {
        self.root.is_some()
    }

    /// The file a note names, `ext` being what the name may leave out.
    pub fn find(&self, name: &str, ext: &str) -> Option<PathBuf> {
        let plain = crate::beside::unlink(name);
        [name, plain.as_str()].iter().find_map(|n| self.look(n.trim(), ext))
    }
    fn look(&self, name: &str, ext: &str) -> Option<PathBuf> {
        // an address, or a folder on another computer, is not fetched
        if name.is_empty() || name.contains("://") || name.starts_with("\\\\") || name.starts_with("//") {
            return None;
        }
        let dir = self.dir.as_ref()?;
        let names = [name.to_string(), format!("{name}{ext}")];
        for base in [Some(dir), self.root.as_ref()].into_iter().flatten() {
            for n in &names {
                let n = if base == dir { n.as_str() } else { n.trim_start_matches('/') };
                let full = base.join(n);
                if full.is_file() {
                    return Some(full);
                }
            }
        }
        let known = self.names.get_or_init(|| self.index());
        names.iter().find_map(|n| {
            let last = n.rsplit(['/', '\\']).next()?.to_lowercase();
            known.get(&last).cloned()
        })
    }

    fn index(&self) -> HashMap<String, PathBuf> {
        let mut out = HashMap::new();
        let Some(dir) = &self.dir else { return out };
        let (root, (mut left, deepest)) = self.root.as_ref().map_or((dir, FOLDER), |r| (r, VAULT));
        let mut folders = std::collections::VecDeque::from([(root.clone(), 0)]);
        while let Some((folder, depth)) = folders.pop_front() {
            let Ok(entries) = std::fs::read_dir(&folder) else { continue };
            for e in entries.flatten() {
                if left == 0 {
                    return out;
                }
                left -= 1;
                let name = e.file_name().to_string_lossy().to_lowercase();
                let Ok(kind) = e.file_type() else { continue };
                if kind.is_dir() && depth < deepest && !name.starts_with('.') && name != "node_modules" {
                    folders.push_back((e.path(), depth + 1));
                } else if kind.is_file() {
                    // the nearest to the top wins, as folders are read in that order
                    out.entry(name).or_insert_with(|| e.path());
                }
            }
        }
        out
    }
}
