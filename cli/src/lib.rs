//! `dotany`: the DotAny family's reading and converting for scripts and harnesses. Run with a command it is a
//! command line (`dotany read report.docx`); run as `dotany mcp` it is an MCP server on standard input and output.
//! Both are made from one table of commands (`spec`). The work is the tools' own: the hub's converter and the crates
//! the tools build from where the work has no window, and the tool itself, started on a job with its window never
//! shown, where the work lives in its page (`job`).
//!
//! Its rules: `edit` changes the file named, saved in its own format, after moving the previous version to the
//! Recycle Bin (the Trash on macOS); every other command leaves the original as it is and puts what it makes beside
//! it under a free name. Nothing else is deleted; only the files named are read (there is no listing of folders);
//! the network is used only where DotAny Academic uses it (fetching a LaTeX package, looking a DOI up at doi.org);
//! DRM is never removed, and a password is used only when given.

mod answer;
mod args;
mod edit;
mod fail;
mod fam;
mod help;
mod job;
mod kind;
mod locked;
mod mcp;
mod place;
mod range;
mod spec;
mod verbs;

use std::ffi::OsString;
use std::io::Write;

/// Runs the command line; answers the exit code: 0 done, 1 a file couldn't be done, 2 the command was wrong.
pub fn run(args: Vec<OsString>) -> i32 {
    let args: Vec<String> = args.into_iter().map(|a| a.to_string_lossy().into_owned()).collect();
    let asked = match args::parse(&args) {
        Ok(a) => a,
        Err(f) => {
            eprintln!("{}", f.line());
            return 2;
        }
    };
    let call = match asked {
        args::Asked::Help(None) => return print(&help::all()),
        args::Asked::Help(Some(v)) => return print(&help::one(v)),
        args::Asked::Version => return print(&format!("dotany {}\n", env!("CARGO_PKG_VERSION"))),
        args::Asked::Run(c) => c,
    };
    if call.verb.name == "mcp" {
        return mcp::serve();
    }
    let outcome = verbs::run(&call);
    if let Some(a) = &outcome.answer {
        print(&a.printed());
        if let answer::Answer::Pictures(_, Some(note)) = a {
            eprintln!("{note}");
        }
    }
    for f in &outcome.failed {
        eprintln!("{}", f.line());
    }
    match outcome.failed.first() {
        None => 0,
        Some(f) if f.is_usage() && outcome.answer.is_none() => 2,
        Some(_) => 1,
    }
}

fn print(s: &str) -> i32 {
    let mut out = std::io::stdout().lock();
    // a reader that went away (`dotany read big.pdf | head`) is not an error of ours
    let _ = out.write_all(s.as_bytes()).and_then(|_| out.flush());
    0
}
