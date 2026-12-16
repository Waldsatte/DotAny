// The sketch drawn as SVG, the way a structure is drawn on paper: carbons are corners, other atoms are their symbols with
// the hydrogens they carry, a ring's double bonds lie inside it, wedges widen towards their far atom. Everything is in
// the page's text colour; what the pointer is over, and what is selected, are drawn under it in the accent colour.
import { atom, bondsOf, neighbours, implicitH, ringMiddle } from './model.js';

/** Pixels per bond at a zoom of 1. */
export const BOND = 30;
const FONT = 0.56 * BOND,
  LINE = 1.5,
  GAP = 0.18 * BOND,
  // how far a bond stops short of a labelled atom's symbol
  CLEAR = 0.34 * BOND,
  WEDGE = 0.13 * BOND;
const n = (v) => Math.round(v * 100) / 100;
const esc = (t) => String(t).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** Whether an atom is written out: anything but a plain carbon with bonds. */
export const labelled = (s, a) => a.el !== 'C' || !!a.charge || !bondsOf(s, a.id).length;

// the width of a symbol in the drawing's font, near enough to centre it
const widthOf = (t) => [...t].reduce((w, c) => w + (c === c.toUpperCase() ? 0.66 : 0.5) * FONT, 0);
const chargeText = (q) => (!q ? '' : (Math.abs(q) > 1 ? Math.abs(q) : '') + (q > 0 ? '+' : '−'));
// written with its hydrogens on the left (HO–, H₂O, HCl) when its bonds go to the right, or for a lone atom whose
// formula is written that way
const LEFT_ALONE = new Set(['O', 'S', 'Se', 'F', 'Cl', 'Br', 'I']);

function label(s, a) {
  const h = implicitH(s, a),
    ns = neighbours(s, a.id),
    dx = ns.reduce((t, m) => t + (m.x - a.x), 0),
    left = ns.length ? dx > 0.1 : LEFT_ALONE.has(a.el),
    x = a.x * BOND,
    base = n(a.y * BOND + FONT * 0.35),
    small = n(FONT * 0.72),
    down = FONT * 0.25,
    up = FONT * 0.45,
    half = widthOf(a.el) / 2,
    q = chargeText(a.charge);
  // each piece is a tspan placed from the one before: a count of hydrogens drops below the line, a charge rises above
  let at = 0;
  const piece = (text, y, size) => {
    const d = n(y - at);
    at = y;
    return `<tspan${size ? ` font-size="${size}"` : ''}${d ? ` dy="${d}"` : ''}>${esc(text)}</tspan>`;
  };
  const hs = h ? piece('H', 0) + (h > 1 ? piece(String(h), down, small) : '') : '';
  if (!h)
    return `<text x="${n(x)}" y="${base}" text-anchor="middle">${piece(a.el, 0)}${q ? piece(q, -up, small) : ''}</text>`;
  if (left) {
    const lead = hs;
    return `<text x="${n(x + half)}" y="${base}" text-anchor="end">${lead}${piece(a.el, 0)}${q ? piece(q, -up, small) : ''}</text>`;
  }
  const el = piece(a.el, 0);
  return `<text x="${n(x - half)}" y="${base}" text-anchor="start">${el}${hs}${q ? piece(q, -up, small) : ''}</text>`;
}

// a line from p to q, each end pulled back by its own amount
function line(p, q, cutP, cutQ, cls = '') {
  const dx = q.x - p.x,
    dy = q.y - p.y,
    len = Math.hypot(dx, dy) || 1,
    ux = dx / len,
    uy = dy / len;
  if (cutP + cutQ >= len) return '';
  return `<line${cls} x1="${n(p.x + ux * cutP)}" y1="${n(p.y + uy * cutP)}" x2="${n(q.x - ux * cutQ)}" y2="${n(q.y - uy * cutQ)}"/>`;
}
const px = (a) => ({ x: a.x * BOND, y: a.y * BOND });
const shift = (p, ox, oy) => ({ x: p.x + ox, y: p.y + oy });

function bondSvg(s, b) {
  const A = atom(s, b.a),
    B = atom(s, b.b),
    p = px(A),
    q = px(B),
    cutP = labelled(s, A) ? CLEAR : 0,
    cutQ = labelled(s, B) ? CLEAR : 0,
    len = Math.hypot(q.x - p.x, q.y - p.y) || 1,
    nx = -(q.y - p.y) / len,
    ny = (q.x - p.x) / len;
  if (b.stereo === 'wedge' || b.stereo === 'hash') {
    const ux = (q.x - p.x) / len,
      uy = (q.y - p.y) / len,
      from = shift(p, ux * cutP, uy * cutP),
      to = shift(q, -ux * cutQ, -uy * cutQ),
      span = Math.hypot(to.x - from.x, to.y - from.y);
    if (b.stereo === 'wedge')
      return `<polygon class="sk-fill" points="${n(from.x)},${n(from.y)} ${n(to.x + nx * WEDGE)},${n(to.y + ny * WEDGE)} ${n(to.x - nx * WEDGE)},${n(to.y - ny * WEDGE)}"/>`;
    const k = Math.max(4, Math.round(span / 4.5));
    let out = '';
    for (let i = 1; i <= k; i++) {
      const t = i / k,
        w = WEDGE * t,
        c = shift(from, (to.x - from.x) * t, (to.y - from.y) * t);
      out += `<line x1="${n(c.x + nx * w)}" y1="${n(c.y + ny * w)}" x2="${n(c.x - nx * w)}" y2="${n(c.y - ny * w)}"/>`;
    }
    return out;
  }
  if (b.order === 1) return line(p, q, cutP, cutQ);
  if (b.order === 3)
    return (
      line(p, q, cutP, cutQ)
      + line(shift(p, nx * GAP, ny * GAP), shift(q, nx * GAP, ny * GAP), cutP, cutQ)
      + line(shift(p, -nx * GAP, -ny * GAP), shift(q, -nx * GAP, -ny * GAP), cutP, cutQ)
    );
  // a double bond: in a ring, its second line inside the ring; otherwise on the side its neighbours are, or centred
  const mid = ringMiddle(s, b);
  let side = 0;
  if (mid) side = Math.sign((mid.x * BOND - p.x) * nx + (mid.y * BOND - p.y) * ny);
  else {
    const others = [...neighbours(s, b.a), ...neighbours(s, b.b)].filter((m) => m.id !== b.a && m.id !== b.b);
    const ends = neighbours(s, b.a).length > 1 && neighbours(s, b.b).length > 1;
    if (ends)
      side = Math.sign(others.reduce((t, m) => t + Math.sign((m.x * BOND - p.x) * nx + (m.y * BOND - p.y) * ny), 0));
  }
  if (!side) {
    const h = GAP / 2;
    return (
      line(shift(p, nx * h, ny * h), shift(q, nx * h, ny * h), cutP, cutQ)
      + line(shift(p, -nx * h, -ny * h), shift(q, -nx * h, -ny * h), cutP, cutQ)
    );
  }
  const inner = 0.14 * len;
  return (
    line(p, q, cutP, cutQ)
    + line(
      shift(p, nx * GAP * side, ny * GAP * side),
      shift(q, nx * GAP * side, ny * GAP * side),
      Math.max(cutP, inner),
      Math.max(cutQ, inner)
    )
  );
}

function arrowSvg(r) {
  const p = { x: r.x1 * BOND, y: r.y1 * BOND },
    q = { x: r.x2 * BOND, y: r.y2 * BOND },
    g = Math.atan2(q.y - p.y, q.x - p.x),
    head = 0.32 * BOND,
    wing = (d) => ({ x: q.x - Math.cos(g + d) * head, y: q.y - Math.sin(g + d) * head });
  const [l, w] = [wing(0.42), wing(-0.42)];
  if (/filled/.test(r.mode || ''))
    return (
      line(p, q, 0, head * 0.8)
      + `<polygon class="sk-fill" points="${n(q.x)},${n(q.y)} ${n(l.x)},${n(l.y)} ${n(w.x)},${n(w.y)}"/>`
    );
  return line(p, q, 0, 0) + line(q, l, 0, 0) + line(q, w, 0, 0);
}

const TEXT = 0.5 * BOND;
/** A box round words: [x0, y0, x1, y1] in bonds, near enough to point at them. */
export function textBox(t) {
  const lines = t.text.split('\n'),
    w = Math.max(...lines.map((l) => [...l].length)) * TEXT * 0.58;
  return [t.x, t.y - (TEXT * 0.6) / BOND, t.x + w / BOND, t.y + ((lines.length - 0.4) * TEXT * 1.25) / BOND];
}

/**
 * The whole sketch as SVG markup, in pixels at a zoom of 1. `hot` is the thing under the pointer and `chosen` the set
 * of selected things' keys (kind + id), both drawn under the structure.
 */
export function sketchSvg(s, { hot = null, chosen = new Set() } = {}) {
  const key = (kind, i) => kind + i;
  let under = '',
    lines = '',
    labels = '';
  const mark = (kind, i) =>
    hot && hot.kind === kind && hot.id === i ? 'sk-hot' : chosen.has(key(kind, i)) ? 'sk-sel' : '';
  for (const b of s.bonds) {
    const m = mark('bond', b.id);
    if (m) under += line(px(atom(s, b.a)), px(atom(s, b.b)), 0, 0, ` class="${m} sk-wide"`);
    lines += bondSvg(s, b);
  }
  for (const a of s.atoms) {
    const m = mark('atom', a.id);
    if (m) under += `<circle class="${m}" cx="${n(a.x * BOND)}" cy="${n(a.y * BOND)}" r="${n(0.36 * BOND)}"/>`;
    if (labelled(s, a)) labels += label(s, a);
  }
  for (const r of s.arrows) {
    const m = mark('arrow', r.id);
    if (m)
      under += line(
        { x: r.x1 * BOND, y: r.y1 * BOND },
        { x: r.x2 * BOND, y: r.y2 * BOND },
        0,
        0,
        ` class="${m} sk-wide"`
      );
    lines += arrowSvg(r);
  }
  for (const p of s.pluses) {
    const m = mark('plus', p.id);
    if (m) under += `<circle class="${m}" cx="${n(p.x * BOND)}" cy="${n(p.y * BOND)}" r="${n(0.4 * BOND)}"/>`;
    labels += `<text x="${n(p.x * BOND)}" y="${n(p.y * BOND + FONT * 0.42)}" text-anchor="middle" font-size="${n(FONT * 1.3)}">+</text>`;
  }
  for (const t of s.texts) {
    const m = mark('text', t.id);
    if (m) {
      const [x0, y0, x1, y1] = textBox(t);
      under += `<rect class="${m}" rx="4" x="${n(x0 * BOND - 3)}" y="${n(y0 * BOND - 3)}" width="${n((x1 - x0) * BOND + 6)}" height="${n((y1 - y0) * BOND + 6)}"/>`;
    }
    labels += `<text class="sk-words" x="${n(t.x * BOND)}" y="${n(t.y * BOND + TEXT * 0.35)}" font-size="${n(TEXT)}">${t.text
      .split('\n')
      .map((l, k) => `<tspan x="${n(t.x * BOND)}" dy="${k ? n(TEXT * 1.25) : 0}">${esc(l) || ' '}</tspan>`)
      .join('')}</text>`;
  }
  return (
    `<g class="sk-under">${under}</g>`
    + `<g class="sk-lines" stroke-width="${LINE}">${lines}</g>`
    + `<g class="sk-labels" font-size="${n(FONT)}">${labels}</g>`
  );
}
