//! What the tabs have in common on every system: what a tool is started with, a window's place and a half of it as they
//! are said between the programs, and what the page gets.

use serde_json::{Value, json};
use std::path::Path;

/// The variable a tool started as a tab gets: `<the hub's receiving window>:<the hub's process>:<the tab>:<1 for one
/// kept ready with nothing in it>:<left>:<top>:<right>:<bottom>`, the last four where the group's window is.
pub const ENV: &str = "DOTANY_TABS";
/// In its place: the tool ends as soon as it has started (`touch`, on the Mac).
#[cfg_attr(windows, allow(dead_code))]
pub const TOUCH: &str = "touch";
/// What a tool starts the hub with, before the file it was started on: `--opened-with=dotany-text`.
pub const OPENED_WITH: &str = "--opened-with=";

pub type Hear = Box<dyn Fn(u32, Value) + Send + Sync>;

/// Where a window is and is to be: its place when neither maximized nor minimized, and where it is now (they differ
/// while Windows has it snapped). On the Mac both are the same.
#[derive(Clone, Copy, Default, Debug)]
pub struct Place {
    pub normal: [i32; 4],
    pub rect: [i32; 4],
    pub max: bool,
}

impl Place {
    pub fn json(self) -> Value {
        json!({ "normal": self.normal, "rect": self.rect, "max": self.max })
    }

    pub fn read(v: &Value) -> Option<Place> {
        let four = |k: &str| -> Option<[i32; 4]> {
            let a = v.get(k)?.as_array()?;
            let n = |i: usize| a.get(i).and_then(Value::as_i64).map(|x| x as i32);
            Some([n(0)?, n(1)?, n(2)?, n(3)?])
        };
        Some(Place { normal: four("normal")?, rect: four("rect")?, max: v["max"].as_bool().unwrap_or(false) })
    }
}

/// What the tab's page runs before its own scripts. `off`: tabs are turned off.
pub fn page_script(id: Option<u32>, name: &str, off: bool) -> String {
    // a test build can take them from a folder, so a change to them needs no new build
    let from = |file: &str, own: &str| {
        let dir = if crate::TEST_BUILD { std::env::var_os("DOTANY_TABS_PAGE") } else { None };
        dir.and_then(|d| std::fs::read_to_string(Path::new(&d).join(file)).ok()).unwrap_or_else(|| own.to_string())
    };
    let boot = json!({ "id": id, "name": name, "off": off, "css": from("tabs.css", STYLE) });
    format!("window.__DOTANY_TABS__={boot};{}", from("tabs.js", SCRIPT))
}

const SCRIPT: &str = include_str!("../../../web/tabs/tabs.js");
const STYLE: &str = include_str!("../../../web/tabs/tabs.css");

/// The family's curve, cubic-bezier(.2, .7, .2, 1): how far a movement is at `t` of its time.
pub fn ease(t: f64) -> f64 {
    let at = |a: f64, b: f64, s: f64| 3.0 * a * s * (1.0 - s).powi(2) + 3.0 * b * s * s * (1.0 - s) + s.powi(3);
    let (mut lo, mut hi) = (0.0, 1.0);
    for _ in 0..24 {
        let mid = (lo + hi) / 2.0;
        if at(0.2, 0.2, mid) < t { lo = mid } else { hi = mid }
    }
    at(0.7, 1.0, (lo + hi) / 2.0)
}

pub fn base64(bytes: &[u8]) -> String {
    const ABC: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(bytes.len().div_ceil(3) * 4);
    for chunk in bytes.chunks(3) {
        let byte = |i: usize| chunk.get(i).copied().unwrap_or(0) as u32;
        let n = byte(0) << 16 | byte(1) << 8 | byte(2);
        for i in 0..4 {
            out.push(if i <= chunk.len() { ABC[(n >> (18 - 6 * i) & 63) as usize] as char } else { '=' });
        }
    }
    out
}

// ---------- half a window ----------

/// The least a half is, in the page's pixels.
pub const LEAST: f64 = 290.0;
/// The least the window is for two halves.
pub const WIDE: f64 = 2.0 * LEAST + 20.0;
#[derive(Clone, Copy, PartialEq, Default, Debug)]
pub enum Side {
    #[default]
    Whole,
    Left,
    Right,
}

#[derive(Clone, Copy, PartialEq, Default, Debug)]
pub struct Half {
    pub side: Side,
    /// the other half's window
    pub other: isize,
    /// how much of the width is the left one's
    pub k: f64,
}

impl Half {
    pub fn json(self) -> Value {
        json!({ "side": match self.side { Side::Whole => "", Side::Left => "l", Side::Right => "r" }, "other": self.other as i64, "k": self.k })
    }

    pub fn read(v: &Value) -> Half {
        let side = match v["side"].as_str() {
            Some("l") => Side::Left,
            Some("r") => Side::Right,
            _ => Side::Whole,
        };
        Half { side, other: v["other"].as_i64().unwrap_or(0) as isize, k: v["k"].as_f64().unwrap_or(0.5) }
    }
}

/// Where the left half ends, from the left, of `width`.
pub fn cut(width: i32, k: f64, scale: f64) -> i32 {
    let least = LEAST * scale;
    let w = width as f64;
    if w < 2.0 * least { (w / 2.0) as i32 } else { (w * k).round().clamp(least, w - least) as i32 }
}

/// The place of a right half, for a window that is about to be one.
pub fn place(r: [i32; 4]) -> Place {
    Place { normal: r, rect: r, max: false }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_curve_starts_ends_and_only_rises() {
        let steps: Vec<f64> = (0..=20).map(|i| ease(i as f64 / 20.0)).collect();
        assert!(steps[0] < 0.001 && steps[20] > 0.999);
        assert!(steps.windows(2).all(|w| w[1] > w[0]));
    }

    #[test]
    fn base64_as_everyone_writes_it() {
        assert_eq!(base64(b""), "");
        assert_eq!(base64(b"M"), "TQ==");
        assert_eq!(base64(b"Ma"), "TWE=");
        assert_eq!(base64(b"Man"), "TWFu");
    }

    #[test]
    fn a_half_is_never_too_narrow_for_a_page() {
        assert_eq!(cut(1000, 0.5, 1.0), 500);
        assert_eq!(cut(1000, 0.1, 1.0), 290);
        assert_eq!(cut(1000, 0.9, 1.0), 710);
        assert_eq!(cut(1500, 0.1, 1.5), 435);
        // no room for two: the same for both
        assert_eq!(cut(400, 0.9, 1.0), 200);
    }

    #[test]
    fn a_half_reads_as_it_was_said() {
        let h = Half { side: Side::Left, other: -42, k: 0.37 };
        assert_eq!(Half::read(&h.json()), h);
        assert_eq!(Half::read(&Value::Null).side, Side::Whole);
    }
}
