//! What went wrong, said the way the family says it: the file, what happened, what to do. No codes.

use std::path::Path;

#[derive(Debug, Clone, PartialEq)]
pub enum What {
    /// The command line itself is wrong; the text says how and what to write instead.
    Usage(String),
    Missing,
    Unreadable,
    Damaged,
    Password,
    WrongPassword,
    Drm,
    /// DotAny doesn't read this format at all.
    Unknown,
    /// This command doesn't apply to this kind of file; the text says what does.
    NotFor(String),
    /// The format asked for can't be made from this file; the formats that can.
    CantMake {
        to: String,
        can: Vec<String>,
    },
    TooLarge,
    Unwritable,
    /// Another program has the file open, so it can't be replaced.
    InUse,
    /// The file's drive has no Recycle Bin (a network share), so the previous version couldn't be kept.
    NoTrash,
    /// The edit was done but the new version couldn't take the original's place; the text says where each one is.
    Swap(String),
    /// A DotAny tool this needs isn't installed.
    NoTool(&'static str),
    /// A DotAny tool took too long.
    Timeout(&'static str),
    /// A piece of DotAny is missing (LAME, Windows' PDF reader…).
    NoPart(String),
    /// Something the change asked for doesn't fit the file: a crop outside the picture, every page deleted.
    Edit(String),
    /// Typesetting stopped; the text says where and why.
    Typeset(String),
    /// Zotero isn't running, or found nothing.
    Library(String),
    /// The system can't decode the film's pictures; the text says which and what to install.
    Decode(String),
    Failed(String),
}

#[derive(Debug, Clone, PartialEq)]
pub struct Fail {
    pub file: Option<String>,
    pub what: What,
}

impl Fail {
    pub fn usage(text: impl Into<String>) -> Fail {
        Fail { file: None, what: What::Usage(text.into()) }
    }

    pub fn at(file: &Path, what: What) -> Fail {
        Fail { file: Some(file.display().to_string()), what }
    }

    pub fn is_usage(&self) -> bool {
        matches!(self.what, What::Usage(_))
    }

    /// What happened and what to do, without the file's name.
    pub fn sentence(&self) -> String {
        match &self.what {
            What::Usage(s) => s.clone(),
            What::Missing => "There's no file at this path. Check the path and try again.".into(),
            What::Unreadable => "Couldn't read the file. Close any program using it, then try again.".into(),
            What::Damaged => "The file is damaged, so it wasn't opened.".into(),
            What::Password => {
                "The file is password-protected. Ask its owner for the password and run again with --password.".into()
            }
            What::WrongPassword => "The password is wrong. Ask for the right one and run again with --password.".into(),
            What::Drm => "The file is protected by DRM, so it can't be opened. DotAny never removes DRM.".into(),
            What::Unknown => "DotAny doesn't open this kind of file.".into(),
            What::NotFor(s) => s.clone(),
            What::CantMake { to, can } if can.is_empty() => format!("This file can't be converted to {to}."),
            What::CantMake { to, can } => {
                format!("This file can't be converted to {to}. It can be converted to {}.", can.join(", "))
            }
            What::TooLarge => {
                "The file is too large for the memory free now. Close other programs, or take part of it with \
                 --pages or --rows."
                    .into()
            }
            What::Unwritable => "Couldn't save beside it: the folder is read only, full, or not allowed. Copy the \
                                 file to another folder and try again."
                .into(),
            What::InUse => "Another program has the file open. Close it there, then try again.".into(),
            What::NoTrash => {
                #[cfg(target_os = "macos")]
                let bin = "the Trash";
                #[cfg(not(target_os = "macos"))]
                let bin = "the Recycle Bin";
                format!(
                    "This drive has no {bin}, so the previous version couldn't be kept and nothing was changed. \
                     Copy the file to a local folder and edit it there."
                )
            }
            What::Swap(s) => s.clone(),
            What::NoTool(name) => {
                format!("This needs DotAny {name}, which isn't installed. Install it, then try again.")
            }
            What::Timeout(name) => {
                format!("DotAny {name} took too long and was stopped. Try fewer pages at a time with --pages.")
            }
            What::NoPart(part) => format!("{part} is missing from DotAny. Install DotAny again, then try again."),
            What::Edit(s) | What::Typeset(s) | What::Library(s) | What::Decode(s) => s.clone(),
            What::Failed(s) if s.is_empty() => "Something went wrong. Try again.".into(),
            What::Failed(s) => format!("Something went wrong: {s}. Try again."),
        }
    }

    /// One line for standard error: `dotany: report.docx: The file is damaged, so it wasn't opened.`
    pub fn line(&self) -> String {
        match &self.file {
            Some(f) => format!("dotany: {f}: {}", self.sentence()),
            None => format!("dotany: {}", self.sentence()),
        }
    }
}

/// The converter's reasons, in the same words.
pub fn from_reason(file: &Path, r: &dotany_convert::Reason) -> Fail {
    use dotany_convert::Reason as R;
    let what = match r {
        R::Refused(_) => What::Unknown,
        R::Damaged => What::Damaged,
        R::Unreadable if !file.exists() => What::Missing,
        R::Unreadable => What::Unreadable,
        R::Locked => What::Password,
        R::Unwritable => What::Unwritable,
        R::TooLarge => What::TooLarge,
        R::Missing(part) => What::NoPart(part.clone()),
    };
    Fail::at(file, what)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_line_names_the_file_then_says_what_to_do() {
        let f = Fail::at(Path::new("a.pdf"), What::Password);
        assert_eq!(
            f.line(),
            "dotany: a.pdf: The file is password-protected. Ask its owner for the password and run again with --password."
        );
        assert_eq!(Fail::usage("Name a file.").line(), "dotany: Name a file.");
    }

    #[test]
    fn what_can_be_made_instead_is_listed() {
        let f =
            Fail::at(Path::new("a.mp3"), What::CantMake { to: "pdf".into(), can: vec!["flac".into(), "wav".into()] });
        assert!(f.sentence().ends_with("It can be converted to flac, wav."));
    }
}
