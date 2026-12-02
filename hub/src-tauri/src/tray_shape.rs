//! The notification area's icon (`tray.rs`), drawn from DotAny's shape in plain arithmetic: nothing here asks Windows or
//! Tauri for anything, so its tests run on their own.

// the family's colours: the day card's text, the night card's, and the accent
pub const DAY_TEXT: [u8; 3] = [0x15, 0x14, 0x13];
pub const NIGHT_TEXT: [u8; 3] = [0xE6, 0xE6, 0xE6];
pub const ACCENT: [u8; 3] = [0xFF, 0x6A, 0x00];

/// Where the shape sits at `size` pixels, in whole pixels so every edge is sharp: the margin, a square's outer size, the
/// gap between squares and the line. From Lucide's 24-unit box, as in DotAny's own icon (squares 7 wide on a line of
/// 1.75, so 8.75 outside, 2.25 apart), each rounded to a pixel; the gap gives a pixel when the margins would differ.
/// The line is never thinner than its 24-unit width rounds to, and 2 pixels from 20 up.
pub fn layout(size: u32) -> (u32, u32, u32, u32) {
    let unit = size as f32 / 24.0;
    let square = (8.75 * unit).round() as u32;
    let mut gap = ((2.25 * unit).round() as u32).max(1);
    if (size - 2 * square - gap) % 2 == 1 {
        gap += 1;
    }
    let margin = (size - 2 * square - gap) / 2;
    let line = if size >= 20 { ((1.75 * unit).round() as u32).max(2) } else { 1 };
    (margin, square, gap, line)
}

/// DotAny's shape at `size` pixels, as RGBA: three squares drawn as lines in `ink` and, in the fourth's place, the dot
/// in `dot` (Lucide layout-grid with its fourth square given to a dot). Each pixel is the cover of 8 × 8 samples.
pub fn draw(size: u32, ink: [u8; 3], dot: [u8; 3]) -> Vec<u8> {
    const N: u32 = 8;
    let (m, sq, g, w) = layout(size);
    let unit = size as f32 / 24.0;
    let (m, sq, g, w) = (m as f32, sq as f32, g as f32, w as f32);
    let half = sq / 2.0;
    // Lucide's corner of 1 unit, measured on the line's middle
    let outer_r = (1.0 * unit + w / 2.0).min(half);
    let inner_r = (outer_r - w).max(0.0);
    let first = m + half;
    let second = m + sq + g + half;
    let squares = [(first, first), (second, first), (first, second)];
    // the dot: Lucide's radius against its square, 3.08 of 4.375
    let dot_r = half * 3.08 / 4.375;
    let mut out = vec![0u8; (size * size * 4) as usize];
    for py in 0..size {
        for px in 0..size {
            let (mut on_ink, mut on_dot) = (0u32, 0u32);
            for sy in 0..N {
                for sx in 0..N {
                    let x = px as f32 + (sx as f32 + 0.5) / N as f32;
                    let y = py as f32 + (sy as f32 + 0.5) / N as f32;
                    if ((x - second).powi(2) + (y - second).powi(2)).sqrt() <= dot_r {
                        on_dot += 1;
                    } else if squares.iter().any(|&(cx, cy)| {
                        rounded_box(x - cx, y - cy, half, outer_r) <= 0.0
                            && rounded_box(x - cx, y - cy, half - w, inner_r) > 0.0
                    }) {
                        on_ink += 1;
                    }
                }
            }
            let cover = on_ink + on_dot;
            if cover == 0 {
                continue;
            }
            let c = if on_dot >= on_ink { dot } else { ink };
            let i = ((py * size + px) * 4) as usize;
            out[i..i + 3].copy_from_slice(&c);
            out[i + 3] = (cover * 255 / (N * N)) as u8;
        }
    }
    out
}

/// Signed distance from the edge of a square `half` from its middle to each side, with corners of `r`, centred on the
/// origin: negative inside.
fn rounded_box(x: f32, y: f32, half: f32, r: f32) -> f32 {
    let (qx, qy) = (x.abs() - (half - r), y.abs() - (half - r));
    let outside = (qx.max(0.0).powi(2) + qy.max(0.0).powi(2)).sqrt();
    outside + qx.max(qy).min(0.0) - r
}

#[cfg(test)]
mod tests {
    use super::*;

    fn px(img: &[u8], size: u32, x: u32, y: u32) -> &[u8] {
        let i = ((y * size + x) * 4) as usize;
        &img[i..i + 4]
    }

    #[test]
    fn whole_pixels_and_even_margins() {
        for size in [16, 20, 24, 32] {
            let (m, sq, g, w) = layout(size);
            assert_eq!(2 * m + 2 * sq + g, size, "{size}");
            assert!(w >= 1 && 2 * w < sq, "{size}: a line, and room inside the square");
        }
        assert_eq!(layout(24), (2, 9, 2, 2));
    }

    #[test]
    fn the_shape_is_three_squares_and_a_dot() {
        for size in [16, 20, 24, 32] {
            let (m, sq, g, _) = layout(size);
            let img = draw(size, DAY_TEXT, ACCENT);
            // a square's empty middle, the dot's middle, a corner outside everything
            let mid = m + sq / 2;
            let far = m + sq + g + sq / 2;
            assert_eq!(px(&img, size, mid, mid)[3], 0, "{size}: the square is drawn as a line");
            assert_eq!(px(&img, size, far, far), &[0xFF, 0x6A, 0x00, 255], "{size}: the dot is solid orange");
            assert_eq!(px(&img, size, 0, 0)[3], 0);
            // the middle of the first square's left side is solid ink: the line sits on whole pixels
            assert_eq!(px(&img, size, m, mid), &[DAY_TEXT[0], DAY_TEXT[1], DAY_TEXT[2], 255], "{size}");
            assert_eq!(px(&img, size, m - 1, mid)[3], 0, "{size}: and nothing beside it");
        }
    }

    #[test]
    fn without_an_update_the_dot_is_the_ink() {
        let img = draw(16, NIGHT_TEXT, NIGHT_TEXT);
        assert!(img.chunks(4).all(|p| p[3] == 0 || p[..3] == NIGHT_TEXT));
    }

    #[test]
    fn a_rounded_box_is_measured_from_its_edge() {
        assert!(rounded_box(3.5, 0.0, 3.5, 1.0).abs() < 1e-5);
        assert!(rounded_box(0.0, -3.5, 3.5, 1.0).abs() < 1e-5);
        assert!(rounded_box(0.0, 0.0, 3.5, 1.0) < 0.0);
        assert!(rounded_box(5.0, 5.0, 3.5, 1.0) > 0.0);
    }
}
