//! A command as the program understands it, from the command line or from an MCP call: the same checks either way.

use crate::fail::Fail;
use crate::spec::{self, Given, Takes, Verb};
use std::collections::BTreeMap;
use std::path::PathBuf;

/// Between the values of an option given more than once: a character no text to find or write has.
const LIST_SEP: char = '\u{1f}';

#[derive(Debug)]
pub struct Call {
    pub verb: &'static Verb,
    pub files: Vec<PathBuf>,
    /// What `cite` searches for.
    pub query: String,
    opts: BTreeMap<&'static str, String>,
}

/// What the command line asks for.
#[derive(Debug)]
pub enum Asked {
    Run(Call),
    /// Help on everything, or on one command.
    Help(Option<&'static Verb>),
    Version,
}

impl Call {
    pub fn new(verb: &'static Verb) -> Call {
        Call { verb, files: Vec::new(), query: String::new(), opts: BTreeMap::new() }
    }

    pub fn get(&self, name: &str) -> Option<&str> {
        self.opts.get(name).map(String::as_str)
    }

    pub fn has(&self, name: &str) -> bool {
        self.opts.contains_key(name)
    }

    pub fn flag(&self, name: &str) -> bool {
        self.get(name).is_some_and(|v| v != "false")
    }

    pub fn number(&self, name: &str) -> Option<u32> {
        self.get(name).and_then(|v| v.parse().ok())
    }

    pub fn password(&self) -> Option<&str> {
        self.get("password")
    }

    /// Every value of an option given more than once (`Takes::List`), in the order given.
    pub fn list(&self, name: &str) -> Vec<&str> {
        self.get(name).map(|v| v.split(LIST_SEP).collect()).unwrap_or_default()
    }

    /// Sets an option after checking it belongs to this command and its value is the right kind.
    pub fn set(&mut self, name: &str, value: Option<String>) -> Result<(), Fail> {
        let v = self.verb;
        let Some(o) = spec::opt(name).filter(|o| v.opts.contains(&o.name)) else {
            return Err(Fail::usage(format!(
                "`dotany {}` has no option --{name}. See `dotany {} --help`.",
                v.name, v.name
            )));
        };
        let value = match (o.takes, value) {
            (Takes::Flag, None) => "true".to_string(),
            (Takes::Flag, Some(s)) if s == "true" || s == "false" => s,
            (Takes::Flag, Some(_)) => return Err(Fail::usage(format!("--{name} takes no value."))),
            (_, None) => {
                return Err(Fail::usage(format!("--{name} needs a value: --{name} {}.", o.hint)));
            }
            (Takes::Number, Some(s)) if s.trim().parse::<u32>().is_err() => {
                return Err(Fail::usage(format!("--{name} takes a whole number, not \u{201c}{s}\u{201d}.")));
            }
            (Takes::Range, Some(s)) if crate::range::Pages::parse(&s).is_none() => {
                return Err(Fail::usage(format!(
                    "--{name} takes numbers and spans like 3, 1-5 or 2,4,9-12, not \u{201c}{s}\u{201d}."
                )));
            }
            (Takes::Times, Some(s)) if crate::range::times(&s).is_none() => {
                return Err(Fail::usage(format!(
                    "--{name} takes times like 90, 1:30 or 0:01:30.5, not \u{201c}{s}\u{201d}."
                )));
            }
            // a list's items are kept as written: a text to find may begin or end with a space
            (Takes::List, Some(s)) => {
                let item = s.replace(LIST_SEP, "");
                match self.opts.get_mut(o.name) {
                    Some(was) => {
                        was.push(LIST_SEP);
                        was.push_str(&item);
                    }
                    None => {
                        self.opts.insert(o.name, item);
                    }
                }
                return Ok(());
            }
            (_, Some(s)) => s.trim().to_string(),
        };
        if self.opts.insert(o.name, value).is_some() {
            return Err(Fail::usage(format!("--{name} is given twice.")));
        }
        Ok(())
    }

    /// The last check, once everything is in: what the command must be given.
    pub fn finish(mut self) -> Result<Call, Fail> {
        // every file as a full path: a tool started on a job (`job`) runs in its own folder, and a name relative to
        // the caller's folder would mean another file there, or none
        for f in &mut self.files {
            if !f.as_os_str().is_empty() && !f.has_root() {
                *f = std::path::absolute(&*f).unwrap_or_else(|_| f.clone());
            }
        }
        let v = self.verb;
        match v.given {
            Given::File if self.files.len() != 1 => Err(Fail::usage(format!(
                "`dotany {}` takes one file{}. See `dotany {} --help`.",
                v.name,
                if self.files.is_empty() { "" } else { " at a time" },
                v.name
            ))),
            Given::Files if self.files.is_empty() => Err(Fail::usage(format!(
                "`dotany {}` needs at least one file. See `dotany {} --help`.",
                v.name, v.name
            ))),
            Given::Files if v.name == "merge" && self.files.len() < 2 => {
                Err(Fail::usage("`dotany merge` needs two PDFs or more."))
            }
            Given::Query if self.query.trim().is_empty() => {
                Err(Fail::usage("`dotany cite` needs words to search for, or a DOI."))
            }
            Given::Nothing if !self.files.is_empty() => {
                Err(Fail::usage(format!("`dotany {}` takes no files.", v.name)))
            }
            _ => Ok(self),
        }
    }
}

/// The command line, already split by the shell.
pub fn parse(args: &[String]) -> Result<Asked, Fail> {
    let Some(first) = args.first() else { return Ok(Asked::Help(None)) };
    match first.as_str() {
        "-h" | "--help" | "help" => {
            return Ok(Asked::Help(args.get(1).and_then(|n| spec::verb(n))));
        }
        "-V" | "--version" => return Ok(Asked::Version),
        _ => {}
    }
    let Some(verb) = spec::verb(first) else {
        let names: Vec<&str> = spec::VERBS.iter().map(|v| v.name).collect();
        return Err(Fail::usage(format!(
            "There's no command \u{201c}{first}\u{201d}. The commands are {}. See `dotany --help`.",
            names.join(", ")
        )));
    };
    let mut call = Call::new(verb);
    let mut words: Vec<String> = Vec::new();
    let mut i = 1;
    let mut only_files = false;
    while i < args.len() {
        let a = &args[i];
        i += 1;
        if only_files {
            words.push(a.clone());
            continue;
        }
        if a == "--" {
            only_files = true;
        } else if a == "-h" || a == "--help" {
            return Ok(Asked::Help(Some(verb)));
        } else if let Some(rest) = a.strip_prefix("--") {
            let (name, value) = match rest.split_once('=') {
                Some((n, v)) => (n.to_string(), Some(v.to_string())),
                None => {
                    let takes = spec::opt(rest).map(|o| o.takes);
                    if takes.is_some_and(|t| t != Takes::Flag) && i < args.len() {
                        i += 1;
                        (rest.to_string(), Some(args[i - 1].clone()))
                    } else {
                        (rest.to_string(), None)
                    }
                }
            };
            call.set(&name, value)?;
        } else {
            words.push(a.clone());
        }
    }
    match verb.given {
        Given::Query => call.query = words.join(" "),
        _ => call.files = words.into_iter().map(PathBuf::from).collect(),
    }
    call.finish().map(Asked::Run)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn run(line: &str) -> Result<Call, Fail> {
        let args: Vec<String> = line.split_whitespace().map(String::from).collect();
        match parse(&args)? {
            Asked::Run(c) => Ok(c),
            other => panic!("{other:?}"),
        }
    }

    #[test]
    fn options_take_a_value_either_way() {
        let c = run("read a.pdf --pages 1-3").unwrap();
        assert_eq!(c.get("pages"), Some("1-3"));
        let c = run("read --pages=2 a.pdf").unwrap();
        assert_eq!(c.get("pages"), Some("2"));
        assert_eq!(c.files, vec![std::path::absolute("a.pdf").unwrap()]);
    }

    #[test]
    fn files_are_full_paths() {
        let c = run("read sub/a.pdf").unwrap();
        assert!(c.files[0].is_absolute());
        assert!(c.files[0].ends_with("sub/a.pdf"));
        let full = std::env::temp_dir().join("b.pdf");
        let c = run(&format!("read {}", full.display())).unwrap();
        assert_eq!(c.files, vec![full]);
    }

    #[test]
    fn a_flag_takes_nothing() {
        let c = run("convert a.mp3 --normalize --to flac").unwrap();
        assert!(c.flag("normalize"));
        assert_eq!(c.get("to"), Some("flac"));
    }

    #[test]
    fn wrong_options_say_what_to_write() {
        let e = run("read a.pdf --width 3").unwrap_err();
        assert!(e.sentence().contains("has no option --width"), "{}", e.sentence());
        let e = run("read a.pdf --pages one").unwrap_err();
        assert!(e.sentence().contains("like 3, 1-5"), "{}", e.sentence());
        let e = run("read").unwrap_err();
        assert!(e.is_usage());
        let e = run("merge a.pdf").unwrap_err();
        assert!(e.sentence().contains("two PDFs"));
        assert!(parse(&["paint".into()]).unwrap_err().sentence().contains("no command"));
    }

    #[test]
    fn a_list_option_keeps_every_value_in_order() {
        let mut c = Call::new(spec::verb("edit").unwrap());
        c.set("find", Some(" a ".into())).unwrap();
        c.set("find", Some("b".into())).unwrap();
        assert_eq!(c.list("find"), vec![" a ", "b"]);
        assert!(c.list("replace").is_empty());
    }

    #[test]
    fn cite_takes_words() {
        let c = run("cite deep learning lecun").unwrap();
        assert_eq!(c.query, "deep learning lecun");
    }

    #[test]
    fn help_and_version() {
        assert!(matches!(parse(&[]).unwrap(), Asked::Help(None)));
        assert!(matches!(parse(&["read".into(), "--help".into()]).unwrap(), Asked::Help(Some(v)) if v.name == "read"));
        assert!(matches!(parse(&["--version".into()]).unwrap(), Asked::Version));
    }
}
