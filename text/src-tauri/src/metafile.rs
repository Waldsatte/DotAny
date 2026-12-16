//! A Windows metafile (EMF, or WMF) drawn into a bitmap a page can show: the preview Word keeps of an embedded object,
//! such as a ChemDraw structure. Windows' own GDI plays the metafile, twice, onto white and onto black, so the
//! background it leaves untouched comes out transparent; the result is a 32-bit BMP with its alpha. Elsewhere there is
//! no GDI, and nothing is drawn (`bitmap` answers None).

/// The longest side drawn, in pixels.
const MAX_SIDE: f64 = 2400.0;

/// The metafile in `bytes` (`wmf` for the older kind) as a BMP, at twice its size at 96 dpi.
#[cfg(windows)]
pub fn bitmap(bytes: &[u8], wmf: bool) -> Option<Vec<u8>> {
    use windows_sys::Win32::Graphics::Gdi::*;
    // SAFETY: each handle is checked as it is made, used only while alive, and released below in every case
    unsafe {
        let (meta, w_mm100, h_mm100) = if wmf { open_wmf(bytes)? } else { open_emf(bytes)? };
        let scale = 2.0 * 96.0 / 2540.0;
        let (mut w, mut h) = (w_mm100 as f64 * scale, h_mm100 as f64 * scale);
        let shrink = (MAX_SIDE / w.max(h)).min(1.0);
        w = (w * shrink).round().max(1.0);
        h = (h * shrink).round().max(1.0);
        let (w, h) = (w as i32, h as i32);
        let white = play(meta, w, h, 0xFF);
        let black = play(meta, w, h, 0x00);
        DeleteEnhMetaFile(meta);
        let (white, black) = (white?, black?);
        let mut out = vec![0u8; white.len()];
        for i in (0..white.len()).step_by(4) {
            // what the drawing covers is the same on both; what it doesn't is the background showing through
            let a = 255 - (white[i + 1] as i32 - black[i + 1] as i32).clamp(0, 255);
            for c in 0..3 {
                out[i + c] = if a == 0 { 0 } else { ((black[i + c] as i32 * 255 + a / 2) / a).min(255) as u8 };
            }
            out[i + 3] = a as u8;
        }
        Some(bmp(&out, w, h))
    }
}

#[cfg(not(windows))]
pub fn bitmap(_bytes: &[u8], _wmf: bool) -> Option<Vec<u8>> {
    None
}

/// An EMF and its frame's size in hundredths of a millimetre.
#[cfg(windows)]
unsafe fn open_emf(bytes: &[u8]) -> Option<(windows_sys::Win32::Graphics::Gdi::HENHMETAFILE, i32, i32)> {
    use windows_sys::Win32::Graphics::Gdi::*;
    let meta = SetEnhMetaFileBits(bytes.len() as u32, bytes.as_ptr());
    if meta.is_null() {
        return None;
    }
    let mut head: ENHMETAHEADER = std::mem::zeroed();
    if GetEnhMetaFileHeader(meta, std::mem::size_of::<ENHMETAHEADER>() as u32, &mut head) == 0 {
        DeleteEnhMetaFile(meta);
        return None;
    }
    let f = head.rclFrame;
    let (w, h) = (f.right - f.left, f.bottom - f.top);
    if w <= 0 || h <= 0 {
        DeleteEnhMetaFile(meta);
        return None;
    }
    Some((meta, w, h))
}

/// A WMF, with or without the 22-byte "placeable" header that gives its size (Word's have it), made an EMF.
#[cfg(windows)]
unsafe fn open_wmf(bytes: &[u8]) -> Option<(windows_sys::Win32::Graphics::Gdi::HENHMETAFILE, i32, i32)> {
    use windows_sys::Win32::Graphics::Gdi::*;
    use windows_sys::Win32::System::DataExchange::{METAFILEPICT, SetWinMetaFileBits};
    let u16_at = |i: usize| bytes.get(i..i + 2).map(|b| i16::from_le_bytes([b[0], b[1]]) as i32);
    let (body, w, h) = if bytes.starts_with(&[0xD7, 0xCD, 0xC6, 0x9A]) {
        let (l, t, r, b, inch) = (u16_at(6)?, u16_at(8)?, u16_at(10)?, u16_at(12)?, u16_at(14)?.max(1));
        (&bytes[22..], (r - l).abs() * 2540 / inch, (b - t).abs() * 2540 / inch)
    } else {
        (bytes, 0, 0)
    };
    let pict = METAFILEPICT { mm: MM_ANISOTROPIC, xExt: w, yExt: h, hMF: std::ptr::null_mut() };
    let meta = SetWinMetaFileBits(body.len() as u32, body.as_ptr(), std::ptr::null_mut(), &pict);
    if meta.is_null() {
        return None;
    }
    if w > 0 && h > 0 {
        return Some((meta, w, h));
    }
    let mut head: ENHMETAHEADER = std::mem::zeroed();
    GetEnhMetaFileHeader(meta, std::mem::size_of::<ENHMETAHEADER>() as u32, &mut head);
    let f = head.rclFrame;
    let (w, h) = (f.right - f.left, f.bottom - f.top);
    if w <= 0 || h <= 0 {
        DeleteEnhMetaFile(meta);
        return None;
    }
    Some((meta, w, h))
}

/// The metafile played onto a w × h background of one grey, as top-down BGRA rows.
#[cfg(windows)]
unsafe fn play(meta: windows_sys::Win32::Graphics::Gdi::HENHMETAFILE, w: i32, h: i32, grey: u8) -> Option<Vec<u8>> {
    use windows_sys::Win32::Foundation::RECT;
    use windows_sys::Win32::Graphics::Gdi::*;
    let dc = CreateCompatibleDC(std::ptr::null_mut());
    if dc.is_null() {
        return None;
    }
    let mut info: BITMAPINFO = std::mem::zeroed();
    info.bmiHeader.biSize = std::mem::size_of::<BITMAPINFOHEADER>() as u32;
    info.bmiHeader.biWidth = w;
    info.bmiHeader.biHeight = -h;
    info.bmiHeader.biPlanes = 1;
    info.bmiHeader.biBitCount = 32;
    info.bmiHeader.biCompression = BI_RGB;
    let mut bits: *mut std::ffi::c_void = std::ptr::null_mut();
    let dib = CreateDIBSection(dc, &info, DIB_RGB_COLORS, &mut bits, std::ptr::null_mut(), 0);
    if dib.is_null() || bits.is_null() {
        DeleteDC(dc);
        return None;
    }
    let len = (w as usize) * (h as usize) * 4;
    std::ptr::write_bytes(bits as *mut u8, grey, len);
    let was = SelectObject(dc, dib);
    SetBkMode(dc, TRANSPARENT as i32);
    let rect = RECT { left: 0, top: 0, right: w, bottom: h };
    let played = PlayEnhMetaFile(dc, meta, &rect) != 0;
    GdiFlush();
    let out = played.then(|| std::slice::from_raw_parts(bits as *const u8, len).to_vec());
    SelectObject(dc, was);
    DeleteObject(dib);
    DeleteDC(dc);
    out
}

/// Top-down BGRA rows as a BMP a browser draws with its transparency: a BITMAPV5HEADER with the alpha mask.
pub fn bmp(bgra: &[u8], w: i32, h: i32) -> Vec<u8> {
    const HEAD: u32 = 14 + 124;
    let size = HEAD + bgra.len() as u32;
    let mut b = Vec::with_capacity(size as usize);
    b.extend(b"BM");
    b.extend(size.to_le_bytes());
    b.extend(0u32.to_le_bytes());
    b.extend(HEAD.to_le_bytes());
    b.extend(124u32.to_le_bytes());
    b.extend(w.to_le_bytes());
    b.extend((-h).to_le_bytes());
    b.extend(1u16.to_le_bytes());
    b.extend(32u16.to_le_bytes());
    // BI_BITFIELDS, the size of the pixels, 2835 pixels a metre (72 dpi) each way, no palette
    for v in [3u32, bgra.len() as u32, 2835, 2835, 0, 0] {
        b.extend(v.to_le_bytes());
    }
    // the masks: red, green, blue, alpha
    for v in [0x00FF_0000u32, 0x0000_FF00, 0x0000_00FF, 0xFF00_0000] {
        b.extend(v.to_le_bytes());
    }
    // LCS_sRGB, then the unused endpoints, gamma, intent and profile fields
    b.extend(0x7352_4742u32.to_le_bytes());
    b.extend([0u8; 36 + 12]);
    b.extend(4u32.to_le_bytes());
    b.extend([0u8; 12]);
    b.extend(bgra);
    b
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_bmp_header_holds_its_size_and_alpha() {
        let b = bmp(&[1, 2, 3, 4, 5, 6, 7, 8], 2, 1);
        assert_eq!(&b[..2], b"BM");
        assert_eq!(u32::from_le_bytes(b[2..6].try_into().unwrap()) as usize, b.len());
        assert_eq!(u32::from_le_bytes(b[10..14].try_into().unwrap()), 138);
        assert_eq!(u32::from_le_bytes(b[14..18].try_into().unwrap()), 124);
        assert_eq!(i32::from_le_bytes(b[22..26].try_into().unwrap()), -1, "top-down");
        assert_eq!(u32::from_le_bytes(b[66..70].try_into().unwrap()), 0xFF00_0000, "alpha mask");
        assert_eq!(&b[138..], &[1, 2, 3, 4, 5, 6, 7, 8]);
    }

    #[test]
    fn nothing_that_isnt_a_metafile_is_drawn() {
        assert_eq!(bitmap(b"not a metafile", false), None);
        assert_eq!(bitmap(b"not a metafile", true), None);
    }

    /// A small EMF made by Windows itself, a black rectangle's outline in a 20 × 10 mm frame: drawn with its lines, the
    /// paper left transparent.
    #[cfg(windows)]
    #[test]
    fn an_emf_is_drawn_with_a_transparent_background() {
        use windows_sys::Win32::Graphics::Gdi::*;
        let bytes = unsafe {
            let frame = windows_sys::Win32::Foundation::RECT { left: 0, top: 0, right: 2000, bottom: 1000 };
            let dc = CreateEnhMetaFileW(std::ptr::null_mut(), std::ptr::null(), &frame, std::ptr::null());
            let pen = CreatePen(PS_SOLID, 3, 0);
            SelectObject(dc, pen);
            SelectObject(dc, GetStockObject(NULL_BRUSH));
            Rectangle(dc, 10, 10, 60, 30);
            let meta = CloseEnhMetaFile(dc);
            DeleteObject(pen);
            let n = GetEnhMetaFileBits(meta, 0, std::ptr::null_mut());
            let mut v = vec![0u8; n as usize];
            GetEnhMetaFileBits(meta, n, v.as_mut_ptr());
            DeleteEnhMetaFile(meta);
            v
        };
        let b = bitmap(&bytes, false).expect("drawn");
        let w = i32::from_le_bytes(b[18..22].try_into().unwrap());
        let h = -i32::from_le_bytes(b[22..26].try_into().unwrap());
        // 20 mm × 10 mm at twice 96 dpi
        assert!((150..=152).contains(&w) && (75..=76).contains(&h), "{w}×{h}");
        let px = &b[138..];
        let alphas: Vec<u8> = px.chunks(4).map(|p| p[3]).collect();
        assert!(alphas.contains(&0), "the paper is transparent");
        assert!(alphas.contains(&255), "the lines are solid");
        assert!(px.chunks(4).filter(|p| p[3] == 255).all(|p| p[0] < 40 && p[1] < 40 && p[2] < 40), "and black");
    }
}
