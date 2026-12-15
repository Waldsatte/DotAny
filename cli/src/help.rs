//! `--help`, made from the tables in spec.rs: what it does first, then how to write it, then real examples.

use crate::spec::{self, Given, OPTS, Takes, VERBS, Verb};

fn usage(v: &Verb) -> String {
    let given = match v.given {
        Given::File => " <file>",
        Given::Files => " <file>...",
        Given::Query => " <words or DOI>",
        Given::Nothing => "",
    };
    let opts = if v.opts.is_empty() { "" } else { " [options]" };
    format!("dotany {}{given}{opts}", v.name)
}

/// Text wrapped at `width` characters of text, each line after the first indented by `indent` (not counted in `width`).
fn wrap(text: &str, width: usize, indent: usize) -> String {
    let mut out = String::new();
    let mut line = 0;
    for w in text.split_whitespace() {
        if line > 0 && line + 1 + w.chars().count() > width {
            out.push('\n');
            out.push_str(&" ".repeat(indent));
            line = 0;
        } else if line > 0 {
            out.push(' ');
            line += 1;
        }
        out.push_str(w);
        line += w.chars().count();
    }
    out
}

/// Everything: what the program is, its commands, its rules.
pub fn all() -> String {
    let mut s = format!("{}\n\nUsage: dotany <command> [options]\n\nCommands:\n", spec::ABOUT);
    for v in VERBS {
        s.push_str(&format!("  {:<10}{}\n", v.name, wrap(v.summary, 68, 12)));
    }
    s.push_str("\nExamples:\n");
    for v in VERBS.iter().filter(|v| !v.examples.is_empty()).take(4) {
        let (cmd, what) = v.examples[0];
        s.push_str(&format!("  {cmd}\n      {}\n", wrap(what, 74, 6)));
    }
    s.push_str(&format!("\n{}\n\nSee `dotany <command> --help` for options.\n", wrap(spec::RULES, 80, 0)));
    s
}

/// One command.
pub fn one(v: &Verb) -> String {
    let mut s = format!("{}\n", wrap(v.summary, 80, 0));
    if !v.about.is_empty() {
        s.push_str(&format!("\n{}\n", wrap(v.about, 80, 0)));
    }
    s.push_str(&format!("\nUsage: {}\n", usage(v)));
    if !v.opts.is_empty() {
        s.push_str("\nOptions:\n");
        for name in v.opts {
            let o = OPTS.iter().find(|o| o.name == *name).expect("spec.rs checks this");
            let head = match o.takes {
                Takes::Flag => format!("--{}", o.name),
                Takes::List => format!("--{} {}...", o.name, o.hint),
                _ => format!("--{} {}", o.name, o.hint),
            };
            s.push_str(&format!("  {head:<24}{}\n", wrap(spec::about_for(v, o.name), 54, 26)));
        }
    }
    if !v.examples.is_empty() {
        s.push_str("\nExamples:\n");
        for (cmd, what) in v.examples {
            s.push_str(&format!("  {cmd}\n      {}\n", wrap(what, 74, 6)));
        }
    }
    s
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn every_command_says_what_it_does_first_then_examples() {
        for v in VERBS {
            let h = one(v);
            assert!(h.starts_with(v.summary.split_whitespace().next().unwrap()), "{}", v.name);
            assert!(h.contains(&usage(v)));
            if !v.examples.is_empty() {
                assert!(h.contains("Examples:"));
            }
            assert!(h.lines().all(|l| l.chars().count() <= 100), "{}", v.name);
        }
        let a = all();
        assert!(a.starts_with(spec::ABOUT));
        for v in VERBS {
            assert!(a.contains(&format!("  {:<10}", v.name)));
        }
    }

    #[test]
    fn wrapping_keeps_every_word() {
        let w = wrap("one two three four five", 9, 2);
        assert_eq!(w, "one two\n  three\n  four five");
    }

    #[test]
    fn no_line_of_help_is_wider_than_80() {
        let mut pages = vec![all()];
        pages.extend(VERBS.iter().map(one));
        for page in pages {
            for line in page.lines() {
                assert!(line.chars().count() <= 80, "{} characters: {line}", line.chars().count());
            }
        }
    }
}
