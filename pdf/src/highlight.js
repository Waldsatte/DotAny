// The marks on words: how strongly a highlight's colour lies on the paper, and where a line under or through words runs.
//
// The four colours of the panel are dark ones and are laid thin. A colour of the person's own is laid as it was chosen,
// and only as much thinner as black words on it need to stay easy to read.
export const THIN = 0.28;
const READABLE = 9;

const linear = (v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
/** The contrast of black words on this colour ('#RRGGBB') laid on white paper at this strength (0 to 1). */
export function contrast(hex, strength) {
  const [r, g, b] = [1, 3, 5].map((i) => linear(1 - strength * (1 - parseInt(hex.slice(i, i + 2), 16) / 255)));
  return (0.2126 * r + 0.7152 * g + 0.0722 * b + 0.05) / 0.05;
}
/** The strength, from THIN to 1, a colour of the person's own ('#RRGGBB') is laid at. */
export function strengthOf(hex) {
  let s = 100;
  while (s > THIN * 100 && contrast(hex, s / 100) < READABLE) s--;
  return s / 100;
}

// A mark on words is a highlight, or a line under them or through them. Its rectangles are [x, y, width, height] in the
// page's coordinates, one to a line of words, with a fifth number where the words don't run across the page: the
// clockwise turn, 90, 180 or 270.
export const isLine = (m) => m.kind === 'under' || m.kind === 'strike';
/** The line drawn for a line of words, as a rectangle: just below them, or through the middle of the small letters. */
export function lineOn(kind, [x, y, w, h, turn = 0]) {
  const tall = turn % 180 ? w : h,
    thick = Math.max(0.8, tall * 0.075),
    top = tall * (kind === 'under' ? 1.06 : 0.53) - thick / 2;
  if (turn === 90) return [x + w - top - thick, y, thick, h];
  if (turn === 270) return [x + top, y, thick, h];
  if (turn === 180) return [x, y + h - top - thick, w, thick];
  return [x, y + top, w, thick];
}
/** A line of words' corners, x and y in turn: top left, top right, bottom left and bottom right, the way it reads. */
export function cornersOf([x, y, w, h, turn = 0]) {
  const [nw, ne, se, sw] = [
    [x, y],
    [x + w, y],
    [x + w, y + h],
    [x, y + h],
  ];
  if (turn === 90) return [ne, se, nw, sw].flat();
  if (turn === 180) return [se, sw, ne, nw].flat();
  if (turn === 270) return [sw, nw, se, ne].flat();
  return [nw, ne, sw, se].flat();
}
/** The line of words with these corners (cornersOf): [x, y, width, height], and the turn if there is one; null where the
 *  corners aren't a rectangle's, level with the page. */
export function rectOf([ax, ay, bx, by, cx, cy, dx, dy]) {
  const near = (a, b) => Math.abs(a - b) < 0.05,
    x = Math.min(ax, dx),
    y = Math.min(ay, dy),
    box = [x, y, Math.abs(dx - ax), Math.abs(dy - ay)];
  if (box[2] < 0.05 || box[3] < 0.05) return null;
  if (near(ay, by) && near(cy, dy) && near(ax, cx) && near(bx, dx)) {
    // from left to right with the top above the foot, or both the other way: anything else is a mirror's
    if (bx > ax && cy > ay) return box;
    return bx < ax && cy < ay ? [...box, 180] : null;
  }
  if (near(ax, bx) && near(cx, dx) && near(ay, cy) && near(by, dy)) {
    if (by > ay && cx < ax) return [...box, 90];
    return by < ay && cx > ax ? [...box, 270] : null;
  }
  return null;
}
/** How far a point is across a line of words, from 0 at their top to 1 at their foot, and on past it; -1 when it is
 *  before their start or after their end. */
export function acrossOf([x, y, w, h, turn = 0], px, py) {
  const [along, long] = turn % 180 ? [py - y, h] : [px - x, w];
  if (along < 0 || along > long) return -1;
  if (turn === 90) return (x + w - px) / w;
  if (turn === 270) return (px - x) / w;
  return turn === 180 ? (y + h - py) / h : (py - y) / h;
}
/** Whether every line of words in `rects` is part of one in `others`. */
export const within = (rects, others) =>
  rects.every((r) =>
    others.some((o) => {
      const a = (r[4] || 0) % 180 ? 1 : 0,
        b = 1 - a;
      return (
        (r[4] || 0) === (o[4] || 0)
        && r[a] >= o[a] - 1
        && r[a] + r[a + 2] <= o[a] + o[a + 2] + 1
        && Math.abs(r[b] - o[b]) < o[b + 2] / 2
      );
    })
  );
