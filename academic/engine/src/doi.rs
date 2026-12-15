//! Looking a work up by its DOI at doi.org, which answers with the work's BibTeX. Only the DOI is sent. The system's
//! own curl asks (Windows 10 and later and macOS carry it), so nothing here needs a web library of its own.

/// What a lookup came to.
#[derive(Debug, Clone, PartialEq)]
pub enum Lookup {
    /// The work's BibTeX entry, as doi.org gives it.
    Found(String),
    /// doi.org knows no such DOI, or what was given isn't one.
    Missing,
    /// No answer: no network, no name lookup, a timeout, or doi.org failing.
    Offline,
}

/// A DOI as the web address doi.org reads: the characters an address can't hold as they are, percent-encoded.
pub fn url(doi: &str) -> Option<String> {
    let doi = doi.trim();
    let (prefix, _) = doi.split_once('/')?;
    let digits = prefix.strip_prefix("10.")?;
    if !(4..=9).contains(&digits.len())
        || !digits.bytes().all(|b| b.is_ascii_digit())
        || doi.chars().any(char::is_whitespace)
    {
        return None;
    }
    let mut url = String::from("https://doi.org/");
    for b in doi.bytes() {
        if b.is_ascii_alphanumeric() || b"-._~/:;()".contains(&b) {
            url.push(b as char);
        } else {
            url.push_str(&format!("%{b:02X}"));
        }
    }
    Some(url)
}

/// Asks doi.org for the work's BibTeX. Waits up to 20 seconds.
pub fn look_up(doi: &str) -> Lookup {
    let Some(url) = url(doi) else { return Lookup::Missing };
    let mut c = std::process::Command::new("curl");
    c.args([
        "-s",
        "-L",
        "--max-time",
        "20",
        "-H",
        "Accept: application/x-bibtex; charset=utf-8",
        "-w",
        "\n%{http_code}",
        &url,
    ]);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        // CREATE_NO_WINDOW: curl is a console program; without it a lookup from a windowed program flashes a console
        c.creation_flags(0x0800_0000);
    }
    let Ok(out) = c.output() else { return Lookup::Offline };
    let text = String::from_utf8_lossy(&out.stdout);
    let (body, code) = text.rsplit_once('\n').unwrap_or(("", &text));
    match code.trim() {
        "200" if body.trim_start().starts_with('@') => Lookup::Found(body.trim().to_string()),
        // curl reached nobody: no network, no name lookup, a timeout
        _ if !out.status.success() => Lookup::Offline,
        "000" => Lookup::Offline,
        c if c.starts_with('5') => Lookup::Offline,
        _ => Lookup::Missing,
    }
}

#[cfg(test)]
mod tests {
    use super::url;

    #[test]
    fn a_doi_becomes_the_address_doi_org_reads() {
        assert_eq!(url("10.1109/JSSC.1974.1050511").as_deref(), Some("https://doi.org/10.1109/JSSC.1974.1050511"));
        assert_eq!(
            url("10.1002/(SICI)1097-0258<2::AID>3.0.CO;2-X").as_deref(),
            Some("https://doi.org/10.1002/(SICI)1097-0258%3C2::AID%3E3.0.CO;2-X")
        );
        assert_eq!(
            url("10.48550/arXiv.2401.00001#x").as_deref(),
            Some("https://doi.org/10.48550/arXiv.2401.00001%23x")
        );
        assert_eq!(url("11.1000/x"), None);
        assert_eq!(url("10.12/x"), None);
        assert_eq!(url("10.1000/a b"), None);
    }
}
