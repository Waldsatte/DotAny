// A brush stroke as handwriting looks on paper: steadied while it is drawn, its width following the hand, and thinning
// to a point where the pen lifts.
//
// - Steadying: each point the pointer reports is taken only part of the way from the last kept point (`follow`), so a
//   mouse's or a trackpad's shake is smoothed out as the line is drawn; nothing jumps when the pen lifts.
// - Width: a pen's pressure where the device reports one; otherwise the hand's speed, thinner when it moves fast, as ink
//   from a real nib. The width eases from point to point, so it swells and thins without steps.
// - The ends: a stroke starts a little thin and, when the pen lifts, its last part narrows to a point (`finish`).
//
// A stroke is then an outline (`outline`) filled in one colour: drawn on screen as one SVG path and on a canvas, and saved
// in the PDF annotation's appearance the same way, its centre line kept in the annotation's InkList.
//
// Everything here works in the page's own units except speed, which is the screen's (pixels per millisecond), so a
// stroke written at any zoom thins the same.

/** How much of the way from the last kept point to the pointer each new point goes: lower is steadier but lags more. */
const FOLLOW = 0.5;
/** Points closer than this on screen (px) add nothing but noise. */
const MIN_STEP = 1.2;
/** Widths, as a share of the brush size: slow or pressed hard, fast or light, and where a stroke starts. */
const SLOW = 1.2,
  FAST = 0.6,
  START = 0.75;
/** The speed (screen px per ms) at which a line is as thin as it gets. */
const FAST_SPEED = 1.6;
/** How quickly the width follows the hand: the share of the way to the new width each point goes. */
const EASE = 0.3;
/** The narrowing where the pen lifts: over at most this many brush sizes, and at most this share of the stroke. */
const TAIL_SIZES = 6,
  TAIL_SHARE = 0.35,
  TIP = 0.2;

/** A new stroke at the point the pen went down: its centre line `pts` (x, y, x, y…) and a width `w` for each point, as
 *  a share of the brush size. */
export function begin(x, y, time) {
  return { pts: [x, y], w: [START], last: { time, raw: [x, y] } };
}

/** A pressure reading worth using: a pen's, as a mouse reports a fixed 0.5 while a button is down. */
export function pressureOf(e) {
  return e.pointerType === 'pen' && e.pressure > 0 && e.pressure !== 0.5 ? e.pressure : null;
}

/** The pointer has moved to (x, y): adds a steadied point to the stroke `s` (`zoom` turns page units into screen
 *  pixels). Returns whether a point was added. */
export function follow(s, x, y, time, pressure, zoom) {
  const n = s.pts.length;
  const px = s.pts[n - 2],
    py = s.pts[n - 1];
  const nx = px + (x - px) * FOLLOW,
    ny = py + (y - py) * FOLLOW;
  const step = Math.hypot(nx - px, ny - py) * zoom;
  if (step < MIN_STEP / 2) return false;
  const dt = Math.max(1, time - s.last.time);
  const speed = (Math.hypot(x - s.last.raw[0], y - s.last.raw[1]) * zoom) / dt;
  const target = pressure != null ? 0.35 + pressure : SLOW - (SLOW - FAST) * Math.min(speed / FAST_SPEED, 1);
  const was = s.w[s.w.length - 1];
  s.pts.push(nx, ny);
  s.w.push(was + (target - was) * EASE);
  s.last = { time, raw: [x, y] };
  return true;
}

/** The pen has lifted: the last part of the stroke narrows to a point (`size` is the brush's). A dot stays a round dot
 *  the brush's width. */
export function finish(s, size) {
  const n = s.pts.length / 2;
  if (n < 2) {
    s.w[0] = 1;
    return s;
  }
  const along = [0];
  for (let i = 1; i < n; i++)
    along.push(along[i - 1] + Math.hypot(s.pts[2 * i] - s.pts[2 * i - 2], s.pts[2 * i + 1] - s.pts[2 * i - 1]));
  const length = along[n - 1];
  const tail = Math.min(TAIL_SIZES * size, length * TAIL_SHARE);
  if (tail <= 0) return s;
  for (let i = 0; i < n; i++) {
    const left = length - along[i];
    if (left < tail) s.w[i] *= TIP + (1 - TIP) * Math.pow(left / tail, 0.7);
  }
  return s;
}

/** The stroke's outline: a closed run of points around its centre line, each side half the width away, with a round
 *  start and a round (or pointed, once narrowed) end. `size` is the brush's width at 1. */
export function outline(pts, w, size) {
  const n = pts.length / 2;
  const r = (i) => (Math.max(w[i] ?? 1, 0.05) * size) / 2;
  if (n < 2) return circle(pts[0], pts[1], r(0));
  const left = [],
    right = [];
  for (let i = 0; i < n; i++) {
    // the direction here: from the point before to the point after, so a side turns smoothly at a bend
    const a = Math.max(i - 1, 0),
      b = Math.min(i + 1, n - 1);
    let dx = pts[2 * b] - pts[2 * a],
      dy = pts[2 * b + 1] - pts[2 * a + 1];
    const len = Math.hypot(dx, dy) || 1;
    dx /= len;
    dy /= len;
    const x = pts[2 * i],
      y = pts[2 * i + 1],
      ri = r(i);
    left.push(x - dy * ri, y + dx * ri);
    right.push(x + dy * ri, y - dx * ri);
  }
  const out = [...left];
  out.push(...cap(pts[2 * n - 2], pts[2 * n - 1], left[2 * n - 2], left[2 * n - 1], r(n - 1)));
  for (let i = n - 1; i >= 0; i--) out.push(right[2 * i], right[2 * i + 1]);
  out.push(...cap(pts[0], pts[1], right[0], right[1], r(0)));
  return out;
}

/** Half a circle around (cx, cy), from the side point (sx, sy) round to the opposite side, without its two ends. */
function cap(cx, cy, sx, sy, r) {
  const from = Math.atan2(sy - cy, sx - cx),
    out = [];
  for (let k = 1; k < 6; k++) {
    const a = from - (Math.PI * k) / 6;
    out.push(cx + Math.cos(a) * r, cy + Math.sin(a) * r);
  }
  return out;
}

function circle(cx, cy, r) {
  const out = [];
  for (let k = 0; k < 12; k++) out.push(cx + Math.cos((Math.PI * k) / 6) * r, cy + Math.sin((Math.PI * k) / 6) * r);
  return out;
}

/** A closed run of points as a smooth SVG path: through the midpoints, each point a control point. */
export function closedPath(a) {
  const n = a.length / 2;
  if (n < 3) return '';
  const mid = (i) => {
    const j = (i + 1) % n;
    return [(a[2 * i] + a[2 * j]) / 2, (a[2 * i + 1] + a[2 * j + 1]) / 2];
  };
  const f = (v) => Math.round(v * 100) / 100;
  let [x, y] = mid(n - 1);
  let d = `M${f(x)} ${f(y)}`;
  for (let i = 0; i < n; i++) {
    [x, y] = mid(i);
    d += `Q${f(a[2 * i])} ${f(a[2 * i + 1])} ${f(x)} ${f(y)}`;
  }
  return d + 'Z';
}

/** Whether a stroke's centre line `pts` (x, y, x, y…) passes within `r` of (x, y): the eraser's test, in page units.
 *  The caller adds the stroke's own half width to `r`. */
export function touches(pts, x, y, r) {
  const r2 = r * r;
  if (pts.length < 4) return (pts[0] - x) ** 2 + (pts[1] - y) ** 2 <= r2;
  for (let i = 0; i + 3 < pts.length; i += 2) {
    const ax = pts[i],
      ay = pts[i + 1],
      dx = pts[i + 2] - ax,
      dy = pts[i + 3] - ay,
      len = dx * dx + dy * dy;
    // the nearest point of this piece of the line: its start, its end or somewhere between
    const t = len ? Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / len)) : 0;
    if ((ax + t * dx - x) ** 2 + (ay + t * dy - y) ** 2 <= r2) return true;
  }
  return false;
}
