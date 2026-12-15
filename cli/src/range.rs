//! Pages and times as people write them: `1-3,7`, `10-`, `1:30`, `0:01:30.5`.

/// Page numbers from 1: single numbers, spans, and a span open at its end.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Pages(Vec<(u32, Option<u32>)>);

impl Pages {
    pub fn parse(s: &str) -> Option<Pages> {
        let mut out = Vec::new();
        for part in s.split(',') {
            let part = part.trim();
            if part.is_empty() {
                return None;
            }
            let span = match part.split_once('-') {
                Some((a, "")) => (a.trim().parse().ok()?, None),
                Some((a, b)) => {
                    let (a, b): (u32, u32) = (a.trim().parse().ok()?, b.trim().parse().ok()?);
                    if b < a {
                        return None;
                    }
                    (a, Some(b))
                }
                None => {
                    let n = part.parse().ok()?;
                    (n, Some(n))
                }
            };
            if span.0 == 0 {
                return None;
            }
            out.push(span);
        }
        Some(Pages(out))
    }

    /// The numbers, in the order written, each once, within `1..=count`.
    pub fn within(&self, count: u32) -> Vec<u32> {
        let mut out = Vec::new();
        for &(a, b) in &self.0 {
            for n in a..=b.unwrap_or(count).min(count) {
                if !out.contains(&n) {
                    out.push(n);
                }
            }
        }
        out
    }

    /// The span `from..=to`, written back as text: `21-40`.
    pub fn span(from: u32, to: u32) -> String {
        if from == to { from.to_string() } else { format!("{from}-{to}") }
    }
}

/// One time: seconds, `m:ss` or `h:mm:ss`, with a fraction allowed on the seconds.
pub fn time(s: &str) -> Option<f64> {
    let parts: Vec<&str> = s.trim().split(':').collect();
    if parts.is_empty() || parts.len() > 3 || parts.iter().any(|p| p.is_empty()) {
        return None;
    }
    let mut total = 0.0;
    for (i, p) in parts.iter().enumerate() {
        let last = i == parts.len() - 1;
        let v: f64 = if last { p.parse().ok()? } else { p.parse::<u32>().ok()? as f64 };
        if !v.is_finite() || v < 0.0 || (i > 0 && v >= 60.0) {
            return None;
        }
        total = total * 60.0 + v;
    }
    Some(total)
}

/// Several times, with commas.
pub fn times(s: &str) -> Option<Vec<f64>> {
    s.split(',').map(time).collect()
}

/// A time as people read it: `1:05`, `1:02:03.5`.
pub fn clock(t: f64) -> String {
    let whole = t.floor() as u64;
    let frac = t - whole as f64;
    let (h, m, s) = (whole / 3600, whole / 60 % 60, whole % 60);
    let tail = if frac >= 0.0005 {
        format!("{:.3}", frac).trim_start_matches('0').trim_end_matches('0').to_string()
    } else {
        String::new()
    };
    if h > 0 { format!("{h}:{m:02}:{s:02}{tail}") } else { format!("{m}:{s:02}{tail}") }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pages_as_people_write_them() {
        let p = Pages::parse("2,4, 9-11,10-").unwrap();
        assert_eq!(p.within(12), vec![2, 4, 9, 10, 11, 12]);
        assert_eq!(Pages::parse("3").unwrap().within(2), Vec::<u32>::new());
        for bad in ["", "0", "5-3", "a", "1,,2", "-4"] {
            assert!(Pages::parse(bad).is_none(), "{bad}");
        }
        assert_eq!(Pages::span(21, 40), "21-40");
        assert_eq!(Pages::span(7, 7), "7");
    }

    #[test]
    fn times_as_people_write_them() {
        assert_eq!(time("90"), Some(90.0));
        assert_eq!(time("1:30"), Some(90.0));
        assert_eq!(time("0:01:30.5"), Some(90.5));
        assert_eq!(time("1:75"), None);
        assert_eq!(time("x"), None);
        assert_eq!(times("5,1:00"), Some(vec![5.0, 60.0]));
        assert_eq!(clock(65.0), "1:05");
        assert_eq!(clock(3723.5), "1:02:03.5");
    }
}
