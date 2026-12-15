// Colours as the custom colour picker (colour-picker.js) works with them: '#RRGGBB' in capitals, three 0–255 channels,
// and hue, saturation and value (0–360, 0–1, 0–1). Nothing here touches the page, so it can be tested on its own.

const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

/** Three channels (rounded, held to 0–255) as '#RRGGBB'. */
export const toHex = (r, g, b) =>
  '#'
  + [r, g, b]
    .map((v) => clamp(Math.round(v), 0, 255).toString(16).padStart(2, '0'))
    .join('')
    .toUpperCase();

/** '#RRGGBB' as its three channels. */
export const fromHex = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));

/** Channels to [hue 0–360, saturation 0–1, value 0–1]; a grey's hue is 0. */
export function toHsv(r, g, b) {
  r /= 255;
  g /= 255;
  b /= 255;
  const x = Math.max(r, g, b),
    d = x - Math.min(r, g, b);
  let h = 0;
  if (d) h = x === r ? ((g - b) / d + 6) % 6 : x === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [h * 60, x ? d / x : 0, x];
}

/** Hue, saturation and value back to three channels, 0–255 and not rounded. */
export function fromHsv(h, s, v) {
  const c = v * s,
    x = c * (1 - Math.abs(((h / 60) % 2) - 1)),
    m = v - c,
    t = [
      [c, x, 0],
      [x, c, 0],
      [0, c, x],
      [0, x, c],
      [x, 0, c],
      [c, 0, x],
    ][Math.floor(h / 60) % 6];
  return t.map((n) => (n + m) * 255);
}

/**
 * The colour of one pixel of a canvas, as '#RRGGBB', or null where there is none to read: outside the canvas, or a
 * pixel left fully transparent. `x` and `y` are in the canvas's own pixels and are rounded down. A partly transparent
 * pixel is read as it shows over white, which is what is under a page's drawing.
 */
export function pixelHex(canvas, x, y) {
  x = Math.floor(x);
  y = Math.floor(y);
  if (!canvas || x < 0 || y < 0 || x >= canvas.width || y >= canvas.height) return null;
  const d = canvas.getContext('2d', { willReadFrequently: true }).getImageData(x, y, 1, 1).data;
  if (!d[3]) return null;
  const a = d[3] / 255,
    over = (v) => v * a + 255 * (1 - a);
  return toHex(over(d[0]), over(d[1]), over(d[2]));
}
