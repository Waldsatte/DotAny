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
        return Err(Fail::at(file, What::NotFor(format!("The image is already {to}. Say what to change: --to, --width, --height, --crop or --rotate."))));
    }
    let facts = pic::facts(file).map_err(|r| from_reason(file, &r))?;
    let (w, h) = (facts["width"].as_u64().unwrap_or(0) as u32, facts["height"].as_u64().unwrap_or(0) as u32);
    if pic::edited_size(w, h, &e).is_none() {
        let (tw, th) = if e.rotate % 180 == 90 { (h, w) } else { (w, h) };
        return Err(Fail::at(file, What::Edit(format!(
            "The crop falls outside the image, which is {tw} × {th} pixels{}.",
            if e.rotate != 0 { " once turned" } else { "" }
        ))));
    }
    let quality = call.number("quality").unwrap_or(85).clamp(10, 100) as u8;
    let mut out = dotany_convert::parts::Outputs::new(file);
    pic::edit(file, &to, &e, quality, &mut out).map_err(|r| from_reason(file, &r))?;
    Ok(out.commit())
}
