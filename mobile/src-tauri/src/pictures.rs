//! A PDF made of pictures, one to a page, each page the picture's own size: what a picture becomes when it is saved or
//! converted as a PDF. The page draws each picture on white and encodes it as a JPEG; those bytes go into the PDF as they
//! are (a JPEG is one of the picture codings a PDF holds natively), so nothing is encoded a second time.

use lopdf::{dictionary, Document, Object, ObjectId, Stream};
use serde::Deserialize;
use std::fs;

#[derive(Deserialize)]
pub struct Picture {
    /// A JPEG file in RGB.
    path: String,
    /// Its size in pixels.
    width: u32,
    height: u32,
}

/// Writes the pictures into `out`, one page each, and answers the number of pages.
#[tauri::command(async)]
pub fn pictures_pdf(pictures: Vec<Picture>, out: String) -> Result<u32, String> {
    if pictures.is_empty() {
        return Err("no pictures".into());
    }
    let mut pics = Vec::with_capacity(pictures.len());
    for p in &pictures {
        pics.push((fs::read(&p.path).map_err(|e| e.to_string())?, p.width, p.height));
    }
    let bytes = make(&pics)?;
    crate::write_all(&out, &bytes)?;
    Ok(pics.len() as u32)
}

/// The largest page side a PDF reader is required to handle, in points.
const MAX_SIDE: f32 = 14400.0;

fn make(pics: &[(Vec<u8>, u32, u32)]) -> Result<Vec<u8>, String> {
    let mut doc = Document::with_version("1.7");
    let pages_id: ObjectId = doc.new_object_id();
    let mut kids: Vec<Object> = Vec::with_capacity(pics.len());
    for (jpeg, w, h) in pics {
        if *w == 0 || *h == 0 {
            return Err("empty picture".into());
        }
        let mut img = Stream::new(
            dictionary! {
                "Type" => "XObject",
                "Subtype" => "Image",
                "Width" => *w as i64,
                "Height" => *h as i64,
                "ColorSpace" => "DeviceRGB",
                "BitsPerComponent" => 8,
                "Filter" => "DCTDecode",
            },
            jpeg.clone(),
        );
        // already compressed: deflating a JPEG again only costs time
        img.allows_compression = false;
        let img_id = doc.add_object(img);
        // a pixel is 0.75 pt (96 to the inch), so the page is the size the picture has on a screen; a very large
        // picture is scaled down to the largest page readers must open
        let scale = (MAX_SIDE / (*w.max(h) as f32 * 0.75)).min(1.0);
        let (pw, ph) = (*w as f32 * 0.75 * scale, *h as f32 * 0.75 * scale);
        let content = format!("q {pw:.2} 0 0 {ph:.2} 0 0 cm /Im0 Do Q");
        let content_id = doc.add_object(Stream::new(dictionary! {}, content.into_bytes()));
        let page = dictionary! {
            "Type" => "Page",
            "Parent" => pages_id,
            "MediaBox" => vec![0.into(), 0.into(), pw.into(), ph.into()],
            "Contents" => content_id,
            "Resources" => dictionary! { "XObject" => dictionary! { "Im0" => img_id } },
        };
        kids.push(doc.add_object(page).into());
    }
    let count = kids.len() as i64;
    doc.objects.insert(pages_id, Object::Dictionary(dictionary! { "Type" => "Pages", "Kids" => kids, "Count" => count }));
    let catalog = doc.add_object(dictionary! { "Type" => "Catalog", "Pages" => pages_id });
    doc.trailer.set("Root", catalog);
    let mut out = Vec::new();
    doc.save_to(&mut out).map_err(|e| e.to_string())?;
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use image::codecs::jpeg::JpegEncoder;
    use image::{ExtendedColorType, ImageEncoder};

    fn jpeg(w: u32, h: u32) -> Vec<u8> {
        let px: Vec<u8> = (0..w * h).flat_map(|i| [(i % 251) as u8, 120, 200]).collect();
        let mut out = Vec::new();
        JpegEncoder::new_with_quality(&mut out, 85).write_image(&px, w, h, ExtendedColorType::Rgb8).unwrap();
        out
    }

    #[test]
    fn one_page_per_picture_at_its_size() {
        let a = jpeg(40, 30);
        let b = jpeg(16, 64);
        let pdf = make(&[(a.clone(), 40, 30), (b, 16, 64)]).unwrap();
        let doc = Document::load_mem(&pdf).unwrap();
        let pages = doc.get_pages();
        assert_eq!(pages.len(), 2);
        let first = doc.get_dictionary(pages[&1]).unwrap();
        let mb = first.get(b"MediaBox").unwrap().as_array().unwrap();
        assert_eq!(mb[2].as_float().unwrap(), 30.0);
        assert_eq!(mb[3].as_float().unwrap(), 22.5);
        // the JPEG went in byte for byte
        assert!(pdf.windows(a.len()).any(|w| w == a.as_slice()));
    }

    #[test]
    fn a_huge_picture_fits_the_largest_page() {
        let pdf = make(&[(jpeg(8, 8), 40000, 20000)]).unwrap();
        let doc = Document::load_mem(&pdf).unwrap();
        let page = doc.get_dictionary(doc.get_pages()[&1]).unwrap();
        let mb = page.get(b"MediaBox").unwrap().as_array().unwrap();
        assert!((mb[2].as_float().unwrap() - MAX_SIDE).abs() < 0.01);
        assert!((mb[3].as_float().unwrap() - MAX_SIDE / 2.0).abs() < 0.01);
    }

    #[test]
    fn nothing_to_write_is_refused() {
        assert!(make(&[(jpeg(4, 4), 0, 4)]).is_err());
    }
}
