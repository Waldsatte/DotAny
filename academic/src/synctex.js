// ---------- SyncTeX: where each line of the source landed on the pages, and back ----------
// The engine writes one record per box, glue, kern and formula it sets, each with the input it came from, the line,
// and its place on the page in scaled points from the page's top-left corner (the baseline for y). Read here into
// PDF points, the unit pdf.js measures pages in.
//   [ vbox, ( hbox: x,y:W,H,D     h v x g $ k r: x,y (k and r with sizes)     {n }n: a page begins and ends
const REC = /^([[(hvxkg$r])(\d+),(\d+):(-?\d+),(-?\d+)(?::(-?\d+)(?:,(-?\d+),(-?\d+))?)?/;

export function readSync(text) {
  const inputs = new Map(),
    pages = [];
  let unit = 1,
    mag = 1000,
    page = null;
  for (const l of text.split('\n')) {
    if (l.startsWith('Input:')) {
      const m = /^Input:(\d+):(.*)$/.exec(l);
      if (m && m[2]) inputs.set(+m[1], m[2]);
      continue;
    }
    if (l.startsWith('Unit:')) {
      unit = +l.slice(5) || 1;
      continue;
    }
    if (l.startsWith('Magnification:')) {
      mag = +l.slice(14) || 1000;
      continue;
    }
    if (l[0] === '{') {
      page = { n: +l.slice(1), recs: [] };
      pages.push(page);
      continue;
    }
    if (l[0] === '}') {
      page = null;
      continue;
    }
    if (!page) continue;
    const m = REC.exec(l);
    if (!m) continue;
    const k = ((unit * mag) / 1000 / 65536) * (72 / 72.27);
    const box = m[1] === '[' || m[1] === '(';
    page.recs.push({
      kind: m[1],
      tag: +m[2],
      line: +m[3],
      x: +m[4] * k,
      y: +m[5] * k,
      w: m[6] != null ? +m[6] * k : 0,
      h: box && m[7] != null ? +m[7] * k : 0,
      d: box && m[8] != null ? +m[8] * k : 0,
    });
  }
  return { inputs, pages };
}

const on = (b, x, y, slack = 0) =>
  x >= b.x - slack && x <= b.x + b.w + slack && y >= b.y - b.h - slack && y <= b.y + b.d + slack;
const sameLine = (a, b) => Math.abs(a.y - b.y) < 0.5;

// the line of `file` a point on page `n` (0-based, in PDF points) was set from; null where nothing of the project is
export function lineAt(sync, n, x, y, isOwn) {
  const page = sync.pages[n];
  if (!page) return null;
  const own = (r) => isOwn(sync.inputs.get(r.tag));
  const rows = page.recs.filter((r) => r.kind === '(' && r.w > 0);
  // the smallest line of type under the pointer, or the nearest one above or below it
  let row = rows.filter((r) => on(r, x, y)).sort((a, b) => a.w * (a.h + a.d) - b.w * (b.h + b.d))[0];
  if (!row) {
    const gap = (r) =>
      (y < r.y - r.h ? r.y - r.h - y : y > r.y + r.d ? y - r.y - r.d : 0)
      + (x < r.x ? r.x - x : x > r.x + r.w ? x - r.x - r.w : 0) * 0.2;
    row = rows.filter(own).sort((a, b) => gap(a) - gap(b))[0] || rows.sort((a, b) => gap(a) - gap(b))[0];
  }
  if (!row) return null;
  // on that line, the last mark of the project's own source at or before the pointer
  const marks = page.recs.filter((r) => own(r) && sameLine(r, row) && r.x >= row.x - 0.5 && r.x <= row.x + row.w + 0.5);
  const before = marks.filter((r) => r.x <= x).sort((a, b) => b.x - a.x)[0];
  const hit = before || marks.sort((a, b) => Math.abs(a.x - x) - Math.abs(b.x - x))[0] || (own(row) ? row : null);
  return hit ? { file: sync.inputs.get(hit.tag), line: hit.line } : null;
}

// where line `line` of `file` is on the pages: the page (0-based), the rectangle around what it set there, and
// whether that is the line itself or the nearest one that set anything
export function placeOf(sync, file, line) {
  const tags = [...sync.inputs].filter(([, f]) => f === file).map(([t]) => t);
  if (!tags.length) return null;
  const find = (l) => {
    for (let n = 0; n < sync.pages.length; n++) {
      const recs = sync.pages[n].recs.filter((r) => tags.includes(r.tag) && r.line === l);
      if (recs.length) return { n, recs };
    }
    return null;
  };
  // a line that set nothing (a blank line, a \label) shows the next one that did
  let got = null,
    at = line;
  for (let l = line; l < line + 12 && !got; l++) if ((got = find(l))) at = l;
  if (!got) return null;
  const page = sync.pages[got.n],
    rows = page.recs.filter((r) => r.kind === '(' && r.w > 0);
  // a mark stands for the line of type it is on; a box for itself
  const boxes = new Set();
  for (const r of got.recs) {
    if (r.kind === '(' && r.w > 0) {
      boxes.add(r);
      continue;
    }
    const row = rows
      .filter((b) => sameLine(b, r) && r.x >= b.x - 0.5 && r.x <= b.x + b.w + 0.5)
      .sort((a, b) => a.w - b.w)[0];
    if (row) boxes.add(row);
  }
  if (!boxes.size) for (const r of got.recs) if (r.kind === '[' && r.w > 0) boxes.add(r);
  if (!boxes.size) return null;
  let l = Infinity,
    t = Infinity,
    rr = -Infinity,
    b = -Infinity;
  for (const r of boxes) {
    l = Math.min(l, r.x);
    t = Math.min(t, r.y - r.h);
    rr = Math.max(rr, r.x + r.w);
    b = Math.max(b, r.y + r.d);
  }
  return { n: got.n, x: l, y: t, w: rr - l, h: b - t, exact: at === line };
}

// the formulas set from a line, left to right, by where each begins on the page
export const mathOn = (sync, n, file, line) =>
  (sync.pages[n] ? sync.pages[n].recs : []).filter(
    (r) => r.kind === '$' && sync.inputs.get(r.tag) === file && r.line === line
  );
