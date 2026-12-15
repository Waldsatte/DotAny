//! Pictures, as DotAny Image reads and writes them (the hub's converter's, from the dotany-picture crate Image builds
//! from): facts, a picture to look at, and turning, cropping and resizing before writing.

use crate::answer::Answer;
use crate::args::Call;
use crate::fail::{Fail, What, from_reason};
use crate::place;
use dotany_convert::parts::picture::{self as pic, Edits};
use std::path::{Path, PathBuf};

/// The longer side of a picture made to look at: enough to read, small enough to send.
const LOOK_SIDE: u32 = 2048;
/// What DotAny writes pictures as.
pub const WRITES: &[&str] = &["png", "jpg", "webp", "tiff", "bmp"];

fn exists(file: &Path) -> Result<(), Fail> {
    if file.exists() { Ok(()) } else { Err(Fail::at(file, What::Missing)) }
}

pub fn info(file: &Path) -> Result<Answer, Fail> {
    exists(file)?;
    pic::facts(file).map(Answer::Json).map_err(|r| from_reason(file, &r))
}

pub fn look(file: &Path) -> Result<Answer, Fail> {
    exists(file)?;
    let png = pic::png_to_look_at(file, LOOK_SIDE).map_err(|r| from_reason(file, &r))?;
    let to = place::look_dir(file)?.join("picture.png");
    std::fs::write(&to, png).map_err(|_| Fail::at(file, What::Failed("couldn't keep the picture".into())))?;
    Ok(Answer::Pictures(vec![to], None))
}

/// The edits the command was given, checked.
pub fn edits(call: &Call) -> Result<Edits, Fail> {
    let rotate = call.number("rotate").unwrap_or(0) as i32;
    if !matches!(rotate, 0 | 90 | 180 | 270) {
        return Err(Fail::usage("--rotate takes 90, 180 or 270."));
    }
    let crop = match call.get("crop") {
        None => None,
        Some(c) => {
            let n: Vec<u32> = c.split(',').filter_map(|p| p.trim().parse().ok()).collect();
            if n.len() != 4 || n[2] == 0 || n[3] == 0 {
                return Err(Fail::usage(format!(
                    "--crop takes four whole numbers, X,Y,WIDTH,HEIGHT, like 0,0,800,600, not \u{201c}{c}\u{201d}."
                )));
            }
            Some((n[0], n[1], n[2], n[3]))
        }
    };
    for side in ["width", "height"] {
        if call.number(side) == Some(0) {
            return Err(Fail::usage(format!("--{side} must be 1 or more.")));
        }
    }
    Ok(Edits { rotate, crop, width: call.number("width"), height: call.number("height") })
}

/// Another format, the edits, or both.
pub fn convert(file: &Path, call: &Call, to: Option<&str>) -> Result<Vec<PathBuf>, Fail> {
    exists(file)?;
    let e = edits(call)?;
    let own = crate::kind::ext(file);
    let own = match own.as_str() {
        "jpeg" | "jfif" => "jpg".to_string(),
        "tif" => "tiff".to_string(),
        o => o.to_string(),
    };
    let to = match to {
        Some(t) => t.to_string(),
        None if WRITES.contains(&own.as_str()) => own.clone(),
        None => "png".into(),
    };
    if !WRITES.contains(&to.as_str()) {
        return Err(Fail::at(file, What::CantMake { to, can: WRITES.iter().map(|s| s.to_string()).collect() }));
    }
    if e == Edits::default() && to == own {
        return Err(Fail::at(
            file,
            What::NotFor(format!(
                "The image is already {to}. Say what to change: --to, --width, --height, --crop or --rotate."
            )),
        ));
    }
    let facts = pic::facts(file).map_err(|r| from_reason(file, &r))?;
    let (w, h) = (facts["width"].as_u64().unwrap_or(0) as u32, facts["height"].as_u64().unwrap_or(0) as u32);
    if pic::edited_size(w, h, &e).is_none() {
        let (tw, th) = if e.rotate % 180 == 90 { (h, w) } else { (w, h) };
        return Err(Fail::at(
            file,
            What::Edit(format!(
                "The crop falls outside the image, which is {tw} × {th} pixels{}.",
                if e.rotate != 0 { " once turned" } else { "" }
            )),
        ));
    }
    let quality = call.number("quality").unwrap_or(85).clamp(10, 100) as u8;
    let mut out = dotany_convert::parts::Outputs::new(file);
    pic::edit(file, &to, &e, quality, &mut out).map_err(|r| from_reason(file, &r))?;
    Ok(out.commit())
}

// ---------- `edit`: changing a picture in place, with DotAny Image's own adjustments and drawing ----------
//
// Image's colour sliders and its drawing tools (pen strokes and text) are drawn by its page, and a save lays the
// drawing over the pixels in Image's own pipeline (turn, crop, sliders, drawing, size). So an edit runs as an Image job
// (`jobEdit` in image/src/main.js). This side reads and checks the request, works out every number against the
// picture's size, and hands the page the edit in the page's own shape: the turn as Image's matrix, the crop, the
// output size, the sliders, and the drawing as Image's own items in the coordinates Image draws them in.

use crate::job::{self, Ask};
use crate::kind::Tool;
use serde_json::{Map, Value, json};

/// DotAny Image, which does the edit.
pub const IMAGE: Tool = Tool { exe: "dotany-image", name: "Image" };

/// Seconds Image may take for one edit: reading a large photo, drawing, encoding.
const LIMIT_EDIT: u64 = 300;

/// The sliders of Image's colour panel, each a whole number from -100 to 100, zero meaning untouched.
pub const ADJUST: [&str; 6] = ["exposure", "contrast", "saturation", "temperature", "highlights", "shadows"];

/// The kinds of mark an edit draws: each is one or more of Image's own pen strokes, or its text.
pub const MARKS: [&str; 5] = ["line", "arrow", "box", "pen", "text"];

/// Image's own defaults: the pen's colour and width, the text's colour.
const PEN_COLOUR: &str = "#B3261E";
const PEN_WIDTH: f64 = 12.0;
const TEXT_COLOUR: &str = "#FFFFFF";
/// The longest side Image writes from its Save As card.
const MOST_SIDE: u32 = 16384;

/// A point in the finished picture's pixels.
type Pt = (f64, f64);

#[derive(Debug, Clone, PartialEq)]
pub enum Mark {
    Line { from: Pt, to: Pt, colour: String, width: Option<f64> },
    Arrow { from: Pt, to: Pt, colour: String, width: Option<f64> },
    Box { x: f64, y: f64, w: f64, h: f64, colour: String, width: Option<f64> },
    Pen { points: Vec<Pt>, colour: String, width: Option<f64> },
    Text { x: f64, y: f64, text: String, colour: String, size: Option<f64>, bold: bool },
}

/// What an edit asks, read and checked for shape; nothing here depends on the picture yet.
#[derive(Debug, Clone, PartialEq, Default)]
pub struct Asked {
    pub rotate: i32,
    pub crop: Option<(u32, u32, u32, u32)>,
    pub width: Option<u32>,
    pub height: Option<u32>,
    pub quality: Option<u8>,
    /// WebP only: written without loss, as Image's lossless switch does.
    pub lossless: Option<bool>,
    /// In `ADJUST` order.
    pub adjust: [i32; 6],
    pub marks: Vec<Mark>,
}

/// A number given as a number or as text ("90").
fn number(v: &Value) -> Option<f64> {
    let n = match v {
        Value::Number(n) => n.as_f64(),
        Value::String(s) => s.trim().parse().ok(),
        _ => None,
    };
    n.filter(|n| n.is_finite())
}

fn whole(v: &Value) -> Option<i64> {
    number(v).filter(|n| n.fract() == 0.0).map(|n| n as i64)
}

/// A value that may come as JSON written into a string (a command-line option) or as JSON itself.
fn json_in(v: &Value) -> Value {
    match v {
        Value::String(s) => serde_json::from_str(s).unwrap_or_else(|_| v.clone()),
        _ => v.clone(),
    }
}

fn colour(v: Option<&Value>, default: &str, what: &str) -> Result<String, String> {
    let Some(v) = v.filter(|v| !v.is_null()) else { return Ok(default.into()) };
    let s = v.as_str().unwrap_or("").trim();
    let ok = s.len() == 7 && s.starts_with('#') && s[1..].chars().all(|c| c.is_ascii_hexdigit());
    if ok {
        Ok(s.to_ascii_uppercase())
    } else {
        Err(format!("A {what}'s color is written #rrggbb, like #B3261E, not {v}."))
    }
}

fn point(v: Option<&Value>, what: &str, key: &str) -> Result<Pt, String> {
    let p = v.and_then(Value::as_array).filter(|a| a.len() == 2).and_then(|a| Some((number(&a[0])?, number(&a[1])?)));
    p.ok_or_else(|| format!("A {what}'s \u{201c}{key}\u{201d} is a point in pixels, [x, y], like [120, 80]."))
}

fn coord(m: &Map<String, Value>, key: &str, what: &str) -> Result<f64, String> {
    m.get(key).and_then(number).ok_or_else(|| format!("A {what} needs \u{201c}{key}\u{201d}, a number of pixels."))
}

fn optional(m: &Map<String, Value>, key: &str, what: &str) -> Result<Option<f64>, String> {
    match m.get(key) {
        None | Some(Value::Null) => Ok(None),
        Some(v) => {
            number(v).map(Some).ok_or_else(|| format!("A {what}'s \u{201c}{key}\u{201d} is a number of pixels."))
        }
    }
}

fn mark(v: &Value) -> Result<Mark, String> {
    let m =
        v.as_object().ok_or("Each mark is an object with a \u{201c}kind\u{201d}: line, arrow, box, pen or text.")?;
    let kind = m.get("kind").and_then(Value::as_str).unwrap_or("");
    let width = |what: &str| optional(m, "width", what);
    Ok(match kind {
        "line" | "arrow" => {
            let (from, to) = (point(m.get("from"), kind, "from")?, point(m.get("to"), kind, "to")?);
            if kind == "arrow" && from == to {
                return Err(
                    "An arrow needs \u{201c}from\u{201d} and \u{201c}to\u{201d} at two different points.".into()
                );
            }
            let colour = colour(m.get("color"), PEN_COLOUR, kind)?;
            if kind == "line" {
                Mark::Line { from, to, colour, width: width("line")? }
            } else {
                Mark::Arrow { from, to, colour, width: width("arrow")? }
            }
        }
        "box" => {
            let (w, h) = (coord(m, "w", "box")?, coord(m, "h", "box")?);
            if w <= 0.0 || h <= 0.0 {
                return Err("A box's \u{201c}w\u{201d} and \u{201c}h\u{201d} must be more than 0.".into());
            }
            Mark::Box {
                x: coord(m, "x", "box")?,
                y: coord(m, "y", "box")?,
                w,
                h,
                colour: colour(m.get("color"), PEN_COLOUR, "box")?,
                width: width("box")?,
            }
        }
        "pen" => {
            let list = m.get("points").and_then(Value::as_array).filter(|a| !a.is_empty());
            let list =
                list.ok_or("A pen mark needs \u{201c}points\u{201d}, a list of [x, y], like [[10, 10], [40, 25]].")?;
            let points = list.iter().map(|p| point(Some(p), "pen mark", "points")).collect::<Result<Vec<_>, _>>()?;
            Mark::Pen { points, colour: colour(m.get("color"), PEN_COLOUR, "pen mark")?, width: width("pen mark")? }
        }
        "text" => {
            let text = m.get("text").and_then(Value::as_str).unwrap_or("");
            if text.trim().is_empty() {
                return Err("A text mark needs \u{201c}text\u{201d}, the words to write.".into());
            }
            let bold = match m.get("bold") {
                None | Some(Value::Null) => false,
                Some(Value::Bool(b)) => *b,
                Some(_) => return Err("A text mark's \u{201c}bold\u{201d} is true or false.".into()),
            };
            Mark::Text {
                x: coord(m, "x", "text mark")?,
                y: coord(m, "y", "text mark")?,
                text: text.replace("\r\n", "\n"),
                colour: colour(m.get("color"), TEXT_COLOUR, "text mark")?,
                size: optional(m, "size", "text mark")?,
                bold,
            }
        }
        k => {
            return Err(format!(
                "A mark's \u{201c}kind\u{201d} is one of {}, not \u{201c}{k}\u{201d}.",
                MARKS.join(", ")
            ));
        }
    })
}

/// Reads `ask` (see `edit`). The text of an error says what to write instead.
pub fn read_ask(ask: &Value) -> Result<Asked, String> {
    let mut a = Asked::default();
    let get = |k: &str| ask.get(k).filter(|v| !v.is_null());
    if let Some(v) = get("rotate") {
        a.rotate = whole(v).filter(|r| matches!(r, 0 | 90 | 180 | 270)).ok_or("rotate takes 90, 180 or 270.")? as i32;
    }
    if let Some(v) = get("crop") {
        let n: Vec<i64> = match v {
            Value::Array(l) => l.iter().filter_map(whole).collect(),
            Value::String(s) => s.split(',').filter_map(|p| p.trim().parse().ok()).collect(),
            _ => Vec::new(),
        };
        if n.len() != 4 || n.iter().any(|x| *x < 0 || *x > u32::MAX as i64) || n[2] == 0 || n[3] == 0 {
            return Err(format!(
                "crop takes four whole numbers, \"x,y,w,h\" in pixels, like \"0,0,800,600\", not {v}."
            ));
        }
        a.crop = Some((n[0] as u32, n[1] as u32, n[2] as u32, n[3] as u32));
    }
    for (side, to) in [("width", &mut a.width), ("height", &mut a.height)] {
        if let Some(v) = get(side) {
            let n = whole(v).filter(|n| (1..=MOST_SIDE as i64).contains(n));
            *to = Some(n.ok_or(format!("{side} is a whole number of pixels from 1 to {MOST_SIDE}."))? as u32);
        }
    }
    if let Some(v) = get("quality") {
        let q = whole(v).filter(|q| (10..=100).contains(q));
        a.quality = Some(q.ok_or("quality is a whole number from 10 to 100.")? as u8);
    }
    if let Some(v) = get("lossless") {
        a.lossless = Some(v.as_bool().ok_or("lossless is true or false.")?);
    }
    if let Some(v) = get("adjust") {
        let v = json_in(v);
        let m = v.as_object().ok_or_else(|| {
            format!("adjust is an object of sliders, like {{\"exposure\": 20}}: {}.", ADJUST.join(", "))
        })?;
        for (k, n) in m {
            let at = ADJUST
                .iter()
                .position(|a| a == k)
                .ok_or_else(|| format!("adjust takes {}, not \u{201c}{k}\u{201d}.", ADJUST.join(", ")))?;
            a.adjust[at] = whole(n).filter(|n| (-100..=100).contains(n)).ok_or_else(|| {
                format!("adjust's \u{201c}{k}\u{201d} is a whole number from -100 to 100, 0 leaving it as it is.")
            })? as i32;
        }
    }
    if let Some(v) = get("marks") {
        let v = json_in(v);
        let list = match &v {
            Value::Array(l) => l.clone(),
            Value::Object(_) => vec![v.clone()],
            _ => {
                return Err(
                    "marks is a list of marks, like [{\"kind\": \"box\", \"x\": 10, \"y\": 10, \"w\": 200, \"h\": 120}]."
                        .into(),
                );
            }
        };
        a.marks = list.iter().map(mark).collect::<Result<_, _>>()?;
    }
    Ok(a)
}

/// Image's turn for a clockwise rotation: the matrix its page and its `Geo` use (`Geo::CW` is [0, -1, 1, 0]).
fn geo(rotate: i32) -> [i8; 4] {
    match rotate {
        90 => [0, -1, 1, 0],
        180 => [-1, 0, 0, -1],
        270 => [0, 1, -1, 0],
        _ => [1, 0, 0, 1],
    }
}

/// The edit worked out for one picture, in Image's page's own terms.
#[derive(Debug, Clone, PartialEq)]
pub struct Plan {
    pub geo: [i8; 4],
    /// In the turned picture's pixels; `None` for all of it.
    pub crop: Option<(u32, u32, u32, u32)>,
    /// The finished picture's size.
    pub size: (u32, u32),
    pub quality: Option<u8>,
    pub lossless: Option<bool>,
    pub adjust: [i32; 6],
    /// Image's own drawing items (`{t: 'brush', …}`, `{t: 'text', …}`), in the turned picture's pixels before the
    /// size changes, where Image draws them.
    pub items: Vec<Value>,
    pub done: Map<String, Value>,
}

impl Plan {
    pub fn changes_nothing(&self) -> bool {
        self.done.is_empty()
    }

    /// What the page's `edit` job takes, with `name` the file it writes into the job's folder.
    pub fn args(&self, name: &str) -> Value {
        let adjust: Map<String, Value> =
            ADJUST.iter().zip(self.adjust).map(|(k, v)| (k.to_string(), v.into())).collect();
        json!({
            "name": name,
            "geo": self.geo,
            "crop": self.crop.map(|(x, y, w, h)| json!({ "x": x, "y": y, "w": w, "h": h })),
            "w": self.size.0,
            "h": self.size.1,
            "quality": self.quality,
            "lossless": self.lossless,
            "adjust": adjust,
            "items": self.items,
            "done": self.done
        })
    }
}

/// Lays `asked` on a picture of `w` × `h` (upright) whose format is `kind` (its extension, as DotAny writes it). The
/// error is a sentence about this picture.
pub fn plan(asked: &Asked, kind: &str, w: u32, h: u32) -> Result<Plan, String> {
    let label = kind.to_uppercase();
    let lossy = matches!(kind, "jpg" | "webp");
    // what Image's own tools allow for the format: a GIF is only turned and cropped, a GIF or an icon keeps its size
    let only_turn_and_crop = kind == "gif";
    let keeps_size = matches!(kind, "gif" | "ico");
    let (tw, th) = if asked.rotate % 180 == 90 { (h, w) } else { (w, h) };
    let crop = match asked.crop {
        Some((0, 0, cw, ch)) if cw == tw && ch == th => None,
        Some((x, y, cw, ch)) => {
            if x.checked_add(cw).is_none_or(|r| r > tw) || y.checked_add(ch).is_none_or(|b| b > th) {
                return Err(format!(
                    "The crop falls outside the image, which is {tw} × {th} pixels{}.",
                    if asked.rotate != 0 { " once turned" } else { "" }
                ));
            }
            Some((x, y, cw, ch))
        }
        None => None,
    };
    let (nw, nh) = crop.map_or((tw, th), |c| (c.2, c.3));
    let sizes = Edits { rotate: 0, crop: None, width: asked.width, height: asked.height };
    let size = pic::edited_size(nw, nh, &sizes).unwrap_or((nw, nh));
    if size.0 > MOST_SIDE || size.1 > MOST_SIDE {
        return Err(format!(
            "The image would be {} × {} pixels, and DotAny writes no side longer than {MOST_SIDE}.",
            size.0, size.1
        ));
    }
    let resized = size != (nw, nh);
    let adjusted = asked.adjust.iter().filter(|v| **v != 0).count();
    if keeps_size && resized {
        return Err(format!("DotAny doesn't resize {label} images. It can turn and crop them."));
    }
    if only_turn_and_crop && (adjusted > 0 || !asked.marks.is_empty()) {
        return Err(format!("DotAny can only turn and crop {label} images, not change their colors or draw on them."));
    }
    let quality = asked.quality.filter(|_| lossy);
    let lossless = asked.lossless.filter(|l| *l && kind == "webp");
    let at = (crop.map_or(0, |c| c.0) as f64, crop.map_or(0, |c| c.1) as f64);
    let scale = (size.0 as f64 / nw as f64, size.1 as f64 / nh as f64);
    let items = draw(&asked.marks, size, at, scale)?;

    let mut done = Map::new();
    let mut count = |k: &str, n: usize| {
        if n > 0 {
            done.insert(k.into(), n.into());
        }
    };
    count("rotate", (asked.rotate != 0) as usize);
    count("crop", crop.is_some() as usize);
    count("resize", resized as usize);
    count("quality", (quality.is_some() && lossless.is_none()) as usize);
    count("lossless", lossless.is_some() as usize);
    count("adjust", adjusted);
    count("marks", asked.marks.len());
    Ok(Plan { geo: geo(asked.rotate), crop, size, quality, lossless, adjust: asked.adjust, items, done })
}

/// The marks as Image's own items. They are asked for in the finished picture's pixels; Image draws them on the turned
/// and cropped picture before its size changes, so each point goes back through the size change and the crop.
fn draw(marks: &[Mark], size: (u32, u32), at: Pt, scale: (f64, f64)) -> Result<Vec<Value>, String> {
    let (w, h) = (size.0 as f64, size.1 as f64);
    // the ranges of Image's pen and text sliders, for a picture of this size
    let most_pen = 120f64.max((w.max(h) / 16.0).round());
    let most_text = 120f64.max((h / 3.0).round());
    let k = (scale.0 + scale.1) / 2.0;
    let to = |(x, y): Pt| [at.0 + x / scale.0, at.1 + y / scale.1];
    let pen_width = |v: Option<f64>| -> Result<f64, String> {
        let v = v.unwrap_or(PEN_WIDTH);
        if (2.0..=most_pen).contains(&v) {
            Ok(v)
        } else {
            Err(format!("A mark's width is from 2 to {most_pen} pixels on this image."))
        }
    };
    let mut strokes = Vec::new();
    let mut stroke = |points: &[Pt], colour: &str, width: f64| {
        let pts: Vec<f64> = points.iter().flat_map(|p| to(*p)).collect();
        strokes.push(json!({ "t": "brush", "color": colour, "size": width / k, "pts": pts }));
    };
    let mut texts = Vec::new();
    for m in marks {
        match m {
            Mark::Line { from, to: end, colour, width } => stroke(&[*from, *end], colour, pen_width(*width)?),
            Mark::Arrow { from, to: tip, colour, width } => {
                let width = pen_width(*width)?;
                stroke(&[*from, *tip], colour, width);
                for wing in arrow_head(*from, *tip, width) {
                    stroke(&[*tip, wing], colour, width);
                }
            }
            Mark::Box { x, y, w: bw, h: bh, colour, width } => {
                let width = pen_width(*width)?;
                let c = [(*x, *y), (x + bw, *y), (x + bw, y + bh), (*x, y + bh)];
                // four straight strokes: Image's pen draws one stroke through several points as a smooth curve
                for i in 0..4 {
                    stroke(&[c[i], c[(i + 1) % 4]], colour, width);
                }
            }
            Mark::Pen { points, colour, width } => stroke(points, colour, pen_width(*width)?),
            Mark::Text { x, y, text, colour, size, bold } => {
                let size = size.unwrap_or_else(|| 16f64.max((h / 16.0).round()));
                if !(12.0..=most_text).contains(&size) {
                    return Err(format!("A text mark's size is from 12 to {most_text} pixels on this image."));
                }
                // Image's text is one line: each line of the text becomes an item of its own, a line's height lower
                for (n, line) in text.split('\n').enumerate() {
                    if line.trim().is_empty() {
                        continue;
                    }
                    let p = to((*x, y + n as f64 * size * 1.2));
                    texts.push(json!({
                        "t": "text", "x": p[0], "y": p[1], "text": line, "color": colour, "size": size / k, "bold": bold
                    }));
                }
            }
        }
    }
    // text over strokes, as Image draws them when the words come after the pen
    strokes.extend(texts);
    Ok(strokes)
}

/// The two ends of an arrow's head at `tip`, pointing back along the shaft.
fn arrow_head(from: Pt, tip: Pt, width: f64) -> [Pt; 2] {
    let (dx, dy) = (from.0 - tip.0, from.1 - tip.1);
    let len = (dx * dx + dy * dy).sqrt();
    let head = (width * 4.0).max(12.0).min(len * 0.5);
    let (ux, uy) = (dx / len, dy / len);
    let turn = |a: f64| (tip.0 + head * (ux * a.cos() - uy * a.sin()), tip.1 + head * (ux * a.sin() + uy * a.cos()));
    [turn(0.5), turn(-0.5)]
}

/// The format a picture is written in, by its extension as DotAny writes it, when DotAny writes that format.
fn written_as(file: &Path) -> Result<String, Fail> {
    let ext = crate::kind::ext(file);
    let kind = match ext.as_str() {
        "jpeg" | "jfif" | "jpg" => "jpg",
        "tif" | "tiff" => "tiff",
        "png" | "webp" | "gif" | "bmp" | "ico" => ext.as_str(),
        _ => {
            return Err(Fail::at(
                file,
                What::Edit(format!(
                    "DotAny only reads {} images, so it can't change this one. Convert it to PNG and edit that.",
                    ext.to_uppercase()
                )),
            ));
        }
    };
    Ok(kind.to_string())
}

/// `edit`: the picture changed as `ask` says, written in its own format to `out` by DotAny Image.
///
/// `ask`, each key optional, done in this order: `rotate` (90, 180, 270, clockwise), `crop` ("x,y,w,h" in pixels of the
/// turned picture), `width`/`height` (1–16384; one alone keeps the proportions), `quality` (10–100, JPG and WebP),
/// `lossless` (WebP), `adjust` ({exposure, contrast, saturation, temperature, highlights, shadows}: -100–100), `marks`
/// (a list of line, arrow, box, pen and text, in pixels of the finished picture). Answers
/// `{"saved": true, "done": {"rotate": 1, …}, "notFound": []}`, or `"saved": false` when nothing would change, and then
/// writes nothing.
pub fn edit(file: &Path, ask: &Value, out: &Path) -> Result<Value, Fail> {
    exists(file)?;
    let asked = read_ask(ask).map_err(Fail::usage)?;
    let kind = written_as(file)?;
    let facts = pic::facts(file).map_err(|r| from_reason(file, &r))?;
    let (w, h) = (facts["width"].as_u64().unwrap_or(0) as u32, facts["height"].as_u64().unwrap_or(0) as u32);
    let plan = plan(&asked, &kind, w, h).map_err(|s| Fail::at(file, What::Edit(s)))?;
    if plan.changes_nothing() {
        return Ok(json!({ "saved": false, "done": {}, "notFound": [] }));
    }
    let name = format!("edited.{}", crate::kind::ext(file));
    // the job's folder goes beside `out`, so the result moves into place on the same disk
    let base = out.parent().unwrap_or(Path::new(".")).join("image-job");
    let ask = Ask { tool: IMAGE, what: "edit", file, more: &[], args: plan.args(&name), limit: LIMIT_EDIT };
    let answer = job::run_into(ask, &base);
    let kept = answer.as_ref().is_ok_and(|a| {
        let made = a.out().join(&name);
        made.is_file() && (std::fs::rename(&made, out).is_ok() || std::fs::copy(&made, out).is_ok())
    });
    let _ = std::fs::remove_dir_all(&base);
    let a = answer?;
    if !kept {
        return Err(Fail::at(file, What::Failed("DotAny Image saved nothing".into())));
    }
    let done = a.value.get("done").cloned().filter(Value::is_object).unwrap_or_else(|| plan.done.clone().into());
    Ok(json!({ "saved": true, "done": done, "notFound": [] }))
}

#[cfg(test)]
mod edit_tests {
    use super::*;

    #[test]
    fn the_usual_keys_are_read_as_convert_reads_them() {
        let a = read_ask(&json!({ "rotate": "90", "crop": "10,20,300,200", "width": 150, "quality": 80 })).unwrap();
        assert_eq!(
            (a.rotate, a.crop, a.width, a.height, a.quality),
            (90, Some((10, 20, 300, 200)), Some(150), None, Some(80))
        );
        assert_eq!(read_ask(&json!({ "crop": [0, 0, 5, 5] })).unwrap().crop, Some((0, 0, 5, 5)));
        assert!(read_ask(&json!({ "rotate": 45 })).is_err());
        assert!(read_ask(&json!({ "crop": "0,0,0,10" })).is_err());
        assert!(read_ask(&json!({ "quality": 5 })).is_err());
        assert!(read_ask(&json!({ "width": 0 })).is_err());
        assert!(read_ask(&json!({ "width": 20000 })).is_err());
        assert!(read_ask(&json!({ "lossless": "yes" })).is_err());
        assert_eq!(read_ask(&json!({})).unwrap(), Asked::default());
        assert_eq!(read_ask(&json!({ "rotate": null, "password": "x" })).unwrap(), Asked::default());
    }

    #[test]
    fn sliders_are_images_own_and_stay_in_range() {
        let a = read_ask(&json!({ "adjust": { "exposure": 20, "shadows": -35 } })).unwrap();
        assert_eq!(a.adjust, [20, 0, 0, 0, 0, -35]);
        // as a command-line option gives it: JSON in a string
        assert_eq!(read_ask(&json!({ "adjust": "{\"contrast\": 10}" })).unwrap().adjust, [0, 10, 0, 0, 0, 0]);
        let e = read_ask(&json!({ "adjust": { "brightness": 10 } })).unwrap_err();
        assert!(e.contains("exposure, contrast, saturation, temperature, highlights, shadows"), "{e}");
        assert!(read_ask(&json!({ "adjust": { "exposure": 101 } })).is_err());
        assert!(read_ask(&json!({ "adjust": { "exposure": 2.5 } })).is_err());
        assert!(read_ask(&json!({ "adjust": 5 })).is_err());
    }

    #[test]
    fn every_kind_of_mark_is_read() {
        let a = read_ask(&json!({ "marks": [
            { "kind": "line", "from": [0, 0], "to": [10, 10] },
            { "kind": "arrow", "from": [0, 0], "to": [50, 0], "color": "#1f4fa8", "width": 6 },
            { "kind": "box", "x": 5, "y": 5, "w": 20, "h": 10 },
            { "kind": "pen", "points": [[1, 1], [2, 3], [4, 4]] },
            { "kind": "text", "x": 10, "y": 10, "text": "Look here", "size": 30, "bold": true },
        ] }))
        .unwrap();
        assert_eq!(a.marks.len(), 5);
        assert_eq!(
            a.marks[0],
            Mark::Line { from: (0.0, 0.0), to: (10.0, 10.0), colour: PEN_COLOUR.into(), width: None }
        );
        assert!(matches!(&a.marks[1], Mark::Arrow { colour, width: Some(w), .. } if colour == "#1F4FA8" && *w == 6.0));
        assert!(matches!(&a.marks[3], Mark::Pen { points, .. } if points.len() == 3));
        assert!(
            matches!(&a.marks[4], Mark::Text { colour, bold: true, size: Some(s), .. } if colour == TEXT_COLOUR && *s == 30.0)
        );
        // one mark alone, and marks as JSON in a string
        let one = json!({ "marks": { "kind": "line", "from": [0, 0], "to": [1, 1] } });
        assert_eq!(read_ask(&one).unwrap().marks.len(), 1);
        assert_eq!(read_ask(&json!({ "marks": "[{\"kind\":\"pen\",\"points\":[[1,2]]}]" })).unwrap().marks.len(), 1);
    }

    #[test]
    fn a_wrong_mark_says_what_to_write() {
        for (bad, says) in [
            (json!({ "kind": "circle" }), "line, arrow, box, pen, text"),
            (json!({ "kind": "line", "from": [0], "to": [1, 1] }), "[x, y]"),
            (json!({ "kind": "arrow", "from": [3, 3], "to": [3, 3] }), "two different points"),
            (json!({ "kind": "box", "x": 0, "y": 0, "w": 0, "h": 5 }), "more than 0"),
            (json!({ "kind": "box", "x": 0, "w": 5, "h": 5 }), "\u{201c}y\u{201d}"),
            (json!({ "kind": "pen", "points": [] }), "points"),
            (json!({ "kind": "text", "x": 0, "y": 0, "text": " " }), "words to write"),
            (json!({ "kind": "text", "x": 0, "y": 0, "text": "a", "bold": "yes" }), "true or false"),
            (json!({ "kind": "line", "from": [0, 0], "to": [1, 1], "color": "red" }), "#rrggbb"),
            (json!(3), "an object"),
        ] {
            let e = read_ask(&json!({ "marks": [bad] })).unwrap_err();
            assert!(e.contains(says), "{e}");
        }
    }

    fn plan_of(ask: Value, kind: &str) -> Result<Plan, String> {
        plan(&read_ask(&ask).unwrap(), kind, 400, 300)
    }

    #[test]
    fn nothing_to_change_is_said_as_such() {
        assert!(plan_of(json!({}), "jpg").unwrap().changes_nothing());
        // the whole picture as the crop, its own size, quality where there is none, sliders at zero, lossless on a JPG
        let same = json!({ "crop": "0,0,400,300", "width": 400, "quality": 50, "lossless": true, "adjust": { "exposure": 0 } });
        assert!(plan_of(same, "png").unwrap().changes_nothing());
        assert!(!plan_of(json!({ "quality": 50 }), "jpg").unwrap().changes_nothing());
        assert!(!plan_of(json!({ "lossless": true }), "webp").unwrap().changes_nothing());
        let p = plan_of(
            json!({ "rotate": 90, "adjust": { "exposure": 10, "contrast": -5 }, "marks": [{ "kind": "box", "x": 1, "y": 1, "w": 5, "h": 5 }] }),
            "jpg",
        )
        .unwrap();
        assert_eq!(Value::from(p.done), json!({ "rotate": 1, "adjust": 2, "marks": 1 }));
    }

    #[test]
    fn the_turn_crop_and_size_are_images_own() {
        let p = plan_of(json!({ "rotate": 270, "crop": "0,0,200,100", "width": 100 }), "webp").unwrap();
        assert_eq!((p.geo, p.crop, p.size), ([0, 1, -1, 0], Some((0, 0, 200, 100)), (100, 50)));
        assert_eq!(geo(90), [0, -1, 1, 0]);
        assert_eq!(geo(180), [-1, 0, 0, -1]);
        let args = p.args("edited.webp");
        assert_eq!(args["crop"], json!({ "x": 0, "y": 0, "w": 200, "h": 100 }));
        assert_eq!((args["w"].clone(), args["h"].clone()), (json!(100), json!(50)));
        assert_eq!(args["name"], json!("edited.webp"));
        assert_eq!(
            args["adjust"],
            json!({ "exposure": 0, "contrast": 0, "saturation": 0, "temperature": 0, "highlights": 0, "shadows": 0 })
        );
        assert_eq!((args["quality"].clone(), args["lossless"].clone()), (Value::Null, Value::Null));
        // turned, the picture is 300 wide and 400 high
        let e = plan_of(json!({ "rotate": 90, "crop": "0,0,400,300" }), "jpg").unwrap_err();
        assert!(e.contains("300 × 400 pixels once turned"), "{e}");
    }

    #[test]
    fn what_image_cant_do_to_a_format_is_refused() {
        assert!(plan_of(json!({ "adjust": { "exposure": 5 } }), "gif").unwrap_err().contains("only turn and crop GIF"));
        let line = json!({ "marks": [{ "kind": "line", "from": [0, 0], "to": [9, 9] }] });
        assert!(plan_of(line, "gif").unwrap_err().contains("draw on them"));
        assert!(plan_of(json!({ "width": 32 }), "ico").unwrap_err().contains("resize ICO"));
        assert!(plan_of(json!({ "height": 16384 }), "png").unwrap_err().contains("16384"));
        assert!(plan_of(json!({ "rotate": 90, "crop": "0,0,10,10" }), "gif").is_ok());
    }

    #[test]
    fn marks_land_where_image_draws_them() {
        // cropped from (100, 50) and halved: a point of the finished picture is twice as far in, past the crop
        let p = plan_of(
            json!({ "crop": "100,50,200,100", "width": 100, "marks": [
                { "kind": "line", "from": [0, 0], "to": [10, 20], "width": 4 },
                { "kind": "text", "x": 5, "y": 5, "text": "a\n\nb", "size": 12 },
            ] }),
            "png",
        )
        .unwrap();
        assert_eq!(
            p.items[0],
            json!({ "t": "brush", "color": PEN_COLOUR, "size": 8.0, "pts": [100.0, 50.0, 120.0, 90.0] })
        );
        // one item per line of text that has words, each a line's height lower
        assert_eq!(p.items.len(), 3);
        assert_eq!((p.items[1]["x"].clone(), p.items[1]["y"].clone()), (json!(110.0), json!(60.0)));
        assert_eq!((p.items[1]["size"].clone(), p.items[1]["text"].clone()), (json!(24.0), json!("a")));
        let y = p.items[2]["y"].as_f64().unwrap();
        assert!((y - (50.0 + (5.0 + 2.0 * 12.0 * 1.2) * 2.0)).abs() < 1e-9, "{y}");
    }

    #[test]
    fn shapes_are_images_own_pen_strokes() {
        let p = plan_of(
            json!({ "marks": [
                { "kind": "box", "x": 10, "y": 10, "w": 30, "h": 20 },
                { "kind": "arrow", "from": [0, 100], "to": [100, 100] },
            ] }),
            "png",
        )
        .unwrap();
        // four sides, then the shaft and the two sides of the head
        assert_eq!(p.items.len(), 7);
        assert!(p.items.iter().all(|i| i["t"] == "brush" && i["size"] == json!(PEN_WIDTH)));
        assert_eq!(p.items[1]["pts"], json!([40.0, 10.0, 40.0, 30.0]));
        let wing = p.items[5]["pts"].as_array().unwrap();
        // the head starts at the tip and points back along the shaft
        assert_eq!((wing[0].clone(), wing[1].clone()), (json!(100.0), json!(100.0)));
        assert!(wing[2].as_f64().unwrap() < 100.0);
    }

    #[test]
    fn mark_sizes_keep_to_images_sliders() {
        let one = |m: Value| plan_of(json!({ "marks": [m] }), "png");
        assert!(one(json!({ "kind": "line", "from": [0, 0], "to": [1, 1], "width": 1 })).is_err());
        assert!(one(json!({ "kind": "line", "from": [0, 0], "to": [1, 1], "width": 120 })).is_ok());
        assert!(one(json!({ "kind": "text", "x": 0, "y": 0, "text": "a", "size": 8 })).is_err());
        // with no size, Image's own: a sixteenth of the height, at least 16
        let p = one(json!({ "kind": "text", "x": 0, "y": 0, "text": "a" })).unwrap();
        assert_eq!(p.items[0]["size"], json!(19.0));
    }

    #[test]
    fn a_format_dotany_only_reads_is_refused() {
        assert_eq!(written_as(Path::new("a.JPEG")).unwrap(), "jpg");
        assert_eq!(written_as(Path::new("a.tif")).unwrap(), "tiff");
        let e = written_as(Path::new("a.tga")).unwrap_err();
        assert!(e.sentence().contains("only reads TGA"), "{}", e.sentence());
    }

    /// The job ends only when Image's page answers through `job_done`, `job_failed` or `job_write`, so Image lists
    /// them among its commands, and its page takes the `edit` job.
    #[test]
    fn image_takes_the_edit_job() {
        let root = Path::new(env!("CARGO_MANIFEST_DIR")).parent().unwrap();
        let src = std::fs::read_to_string(root.join("image/src-tauri/src/app.rs")).unwrap();
        assert!(["job::job_done", "job::job_failed", "job::job_write"].iter().all(|c| src.contains(c)));
        let page = std::fs::read_to_string(root.join("image/src/main.js")).unwrap();
        assert!(page.contains("edit: (job, kit) => jobEdit(job, kit)"));
    }
}
