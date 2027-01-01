// The rectangle tool's arithmetic, apart from the page so it can be tested on its own. A rectangle is
// { x, y, w, h, size, stroke, fill } in the page's units: `stroke` and `fill` are colours or null, never both null, and
// `size` is how wide its line is.

const near = (v, at, tol) => Math.abs(v - at) <= tol;

/** Whether a point is on a rectangle: anywhere on a filled one, and on the line of one that only frames what is in it,
 *  so that the words inside can still be chosen. */
export function onBox(m, p, tol) {
  const out = p.x < m.x - tol || p.x > m.x + m.w + tol || p.y < m.y - tol || p.y > m.y + m.h + tol;
  if (out) return false;
  return !!m.fill || Object.keys(gripOf(m, p, tol)).length > 0;
}

/** The sides of a rectangle a point can take hold of: { l, r, t, b }, two at a corner, none away from them. */
export function gripOf(m, p, tol) {
  const g = {},
    along = (v, from, len) => v >= from - tol && v <= from + len + tol;
  if (along(p.y, m.y, m.h)) {
    if (near(p.x, m.x + m.w, tol)) g.r = true;
    else if (near(p.x, m.x, tol)) g.l = true;
  }
  if (along(p.x, m.x, m.w)) {
    if (near(p.y, m.y + m.h, tol)) g.b = true;
    else if (near(p.y, m.y, tol)) g.t = true;
  }
  return g;
}

/** The rectangle `was`, held by the sides `g`, after the pointer has moved by dx, dy. Pulled past the side across from
 *  it, it turns over. */
export function pulled(was, g, dx, dy) {
  const x0 = was.x + (g.l ? dx : 0),
    x1 = was.x + was.w + (g.r ? dx : 0),
    y0 = was.y + (g.t ? dy : 0),
    y1 = was.y + was.h + (g.b ? dy : 0);
  return { x: Math.min(x0, x1), y: Math.min(y0, y1), w: Math.abs(x1 - x0), h: Math.abs(y1 - y0) };
}

/** The rectangle between where a press began and where the pointer is; `even`: a square, towards the pointer. */
export function drawn(a, p, even) {
  let dx = p.x - a.x,
    dy = p.y - a.y;
  if (even) {
    const d = Math.max(Math.abs(dx), Math.abs(dy));
    dx = dx < 0 ? -d : d;
    dy = dy < 0 ? -d : d;
  }
  return { x: Math.min(a.x, a.x + dx), y: Math.min(a.y, a.y + dy), w: Math.abs(dx), h: Math.abs(dy) };
}

/** The pointer over those sides, on a page turned by `rot` degrees; '' over none. */
export function gripCursor(g, rot) {
  const across = g.l || g.r,
    down = g.t || g.b;
  if (!across && !down) return '';
  const side = (((rot % 360) + 360) % 180) / 90;
  if (across && down)
    return (g.l && g.t) || (g.r && g.b) ? ['nwse-resize', 'nesw-resize'][side] : ['nesw-resize', 'nwse-resize'][side];
  return across ? ['ew-resize', 'ns-resize'][side] : ['ns-resize', 'ew-resize'][side];
}
