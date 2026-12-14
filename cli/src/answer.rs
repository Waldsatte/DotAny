//! What a command gives back. On the command line: Markdown or JSON as it is, or one path per line. Over MCP: the same
//! text, and pictures as pictures.

use serde_json::Value;
use std::path::PathBuf;

#[derive(Debug)]
pub enum Answer {
    /// Markdown or plain text.
    Text(String),
    Json(Value),
    /// New files beside the originals.
    Made(Vec<PathBuf>),
    /// Pictures to look at, in DotAny's temporary folder, and what to say with them (how to see more).
    Pictures(Vec<PathBuf>, Option<String>),
}

impl Answer {
    /// What the command line prints, ending with a new line.
    pub fn printed(&self) -> String {
        let mut s = match self {
            Answer::Text(t) => t.clone(),
            Answer::Json(v) => serde_json::to_string_pretty(v).unwrap_or_default(),
            Answer::Made(p) | Answer::Pictures(p, _) => {
                p.iter().map(|p| p.display().to_string()).collect::<Vec<_>>().join("\n")
            }
        };
        if !s.ends_with('\n') && !s.is_empty() {
            s.push('\n');
        }
        s
    }
}

/// Several files' answers as one: made files and pictures run on, anything else in order.
pub fn join(answers: Vec<Answer>) -> Answer {
    if answers.len() == 1 {
        return answers.into_iter().next().unwrap();
    }
    let mut made = Vec::new();
    let mut pics = Vec::new();
    let mut notes: Vec<String> = Vec::new();
    let mut texts = Vec::new();
    for a in answers {
        match a {
            Answer::Made(p) => made.extend(p),
            Answer::Pictures(p, note) => {
                pics.extend(p);
                notes.extend(note);
            }
            other => texts.push(other.printed()),
        }
    }
    if !texts.is_empty() {
        return Answer::Text(texts.join("\n"));
    }
    if pics.is_empty() {
        Answer::Made(made)
    } else {
        Answer::Pictures(pics, (!notes.is_empty()).then(|| notes.join(" ")))
    }
}
