// The arithmetic of three page tools, apart from the page so it can be tested on its own: the snapshot tool's
// rectangle and the sharpness it is drawn at, the eyedropper's spot on a page's canvas, and the colour a redaction is
// burned into the saved page with. Page coordinates are the page's own units (points, 1/72 in), unturned.

/** The ink the window draws in: a redaction left at its first colour is this on screen. */
export const INK = '#151413';

/** The colour a redaction is filled with in the saved file: true black for the ink (and for one made before redactions
 * had colours, or by the `dotany` command), otherwise the colour chosen. */
export const redactFill = (m) => (!m.color || m.color.toUpperCase() === INK ? '#000000' : m.color);

/** A redaction drawn into a page's picture (the canvas context already in the page's units): what the save writes. */
export function paintRedact(g, m) {
  g.fillStyle = redactFill(m);
  g.fillRect(m.x, m.y, m.w, m.h);
}

/** A colour kept from an earlier session, if it still reads as one: '#RRGGBB', else the fallback. */
export const keptColour = (v, fallback) =>
  typeof v === 'string' && /^#[0-9a-f]{6}$/i.test(v) ? v.toUpperCase() : fallback;

// smaller than this on either side is a click, not a rectangle
export const MIN_SIDE = 4;

/** The rectangle between two corners, held inside the page; null when it is too small to be meant. */
export function captureRect(a, b, w, h) {
  const x0 = Math.max(0, Math.min(a.x, b.x)),
    y0 = Math.max(0, Math.min(a.y, b.y)),
    x1 = Math.min(w, Math.max(a.x, b.x)),
    y1 = Math.min(h, Math.max(a.y, b.y));
  if (x1 - x0 < MIN_SIDE || y1 - y0 < MIN_SIDE) return null;
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

// 300 dots to the inch: print sharpness, enough for a chart's thin lines and small words
export const CAPTURE_DPI = 300;
// a picture past this many pixels, or this wide or tall, is drawn less sharp: canvases have their limits
export const CAPTURE_PX = 40e6;
export const CAPTURE_SIDE = 16384;

/**
 * How many pixels a page unit becomes in a snapshot of w by h units: 300 dots to the inch, or what the screen shows
 * when zoomed in further (zoom: CSS pixels per unit; dpr: the screen's device pixels per CSS pixel), whichever is
 * sharper, held under CAPTURE_PX pixels and CAPTURE_SIDE a side.
 */
export function captureScale(w, h, zoom, dpr) {
  const want = Math.max(CAPTURE_DPI / 72, zoom * (dpr || 1));
  return Math.min(want, Math.sqrt(CAPTURE_PX / (w * h)), CAPTURE_SIDE / Math.max(w, h));
}

/** Where a page point falls on the page's canvas, in the canvas's pixels: the canvas holds the whole page, unturned. */
export const canvasSpot = (canvas, pw, ph, p) => ({ x: (p.x * canvas.width) / pw, y: (p.y * canvas.height) / ph });
