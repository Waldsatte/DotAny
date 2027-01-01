// Page numbers: what each page's says and where it stands. How a file's pages are numbered is one thing for all of them,
// kept in the file (save.rs) so that it can be changed when the file is opened again:
//   { tmpl, place, start, skip, size }
// tmpl: the words, {n} the page's number and {N} the last one; place: one of PLACES, top or bottom and left, centre or
// right of the page as it is seen; start: the first number; skip: the first page carries none; size: in points.

export const PLACES = ['tl', 'tc', 'tr', 'bl', 'bc', 'br'];
export const SIZES = [8, 18];

const whole = (v, a, b, or) => (Number.isInteger(v) ? Math.min(b, Math.max(a, v)) : or);

/** How a file says its pages are numbered, when that reads as it should; null otherwise. */
export function keptNumbers(v) {
  if (!v || typeof v !== 'object' || typeof v.tmpl !== 'string' || !v.tmpl.includes('{n}')) return null;
  if (v.tmpl.length > 60 || !PLACES.includes(v.place)) return null;
  return {
    tmpl: v.tmpl,
    place: v.place,
    start: whole(v.start, 0, 9999, 1),
    skip: !!v.skip,
    size: whole(v.size, ...SIZES, 10),
  };
}

/** What page `i` (from 0) of `count` says; '' for a first page that carries none. */
export function numberWords(how, i, count) {
  const first = how.skip ? 1 : 0;
  if (i < first) return '';
  const last = how.start + Math.max(0, count - 1 - first);
  return how.tmpl.replaceAll('{n}', how.start + i - first).replaceAll('{N}', last);
}

/**
 * Where those words, `width` wide, stand on a page of w by h turned by `rot` degrees: where they begin and the middle of
 * their height, in the page's own coordinates, and the angle that sets them upright. About 15 mm from the sides and 10 mm
 * from the top and bottom of an A4 page, less on a smaller one.
 */
export function numberAt(how, { w, h }, rot, width) {
  const r = ((rot % 360) + 360) % 360,
    [W, H] = r % 180 ? [h, w] : [w, h],
    side = Math.min(42, Math.max(14, Math.min(W, H) * 0.07)),
    edge = Math.min(30, Math.max(12, H * 0.035)),
    x = how.place[1] === 'l' ? side : how.place[1] === 'r' ? W - side - width : (W - width) / 2,
    y = how.place[0] === 't' ? edge : H - edge;
  const at = { 0: [x, y], 90: [y, h - x], 180: [w - x, h - y], 270: [w - y, x] }[r] || [x, y];
  return { x: at[0], y: at[1], angle: r ? -r : 0 };
}
