// Cell styles: a workbook's styles are one array (`book.styles`), a style's id is its index there, and index 0 is the
// workbook's default. For an XLSX file the index is the cellXfs index, so a cell nobody restyled keeps its `s=`; a
// style made here is appended (the writer adds it to styles.xml). A style object:
//   { font: { name, sz, b, i, u, s, color }, fill, border: { t, b, l, r: { style, color } }, h, v, indent, wrap,
//     shrink, rot, numFmt }
// with colours as '#rrggbb' and every field optional (absent = the default).

/** The default style of a workbook that has none of its own. */
export const DEFAULT = Object.freeze({ font: Object.freeze({ name: 'Calibri', sz: 11 }) });

const sheetStyles = (book) => (book && (book.styles || (book.pkg && book.pkg.styles))) || [];

/** The style id of cell (r, c) of sheet `s`: the cell's own, else its row's, else its column's, else 0. */
export function styleIdAt(book, s, r, c) {
  const own = s.sty && s.sty[r] && s.sty[r][c];
  if (own != null) return own;
  const row = s.rowSty && s.rowSty[r];
  if (row != null) return row;
  const col = s.colSty && s.colSty[c];
  return col != null ? col : 0;
}

/** The style object of cell (r, c) of sheet `s` (never null: the default style when there is nothing else). */
export function styleAt(book, s, r, c) {
  const list = sheetStyles(book);
  return list[styleIdAt(book, s, r, c)] || list[0] || DEFAULT;
}

const isObj = (x) => x != null && typeof x === 'object' && !Array.isArray(x);
// a style with what means "default" taken out, so two ways of writing the same look compare equal
function canon(x) {
  if (!isObj(x)) return x;
  const out = {};
  for (const k of Object.keys(x).sort()) {
    if (k[0] === '_') continue;
    let v = x[k];
    if (v == null || v === false || v === '') continue;
    if (k === 'numFmt' && /^general$/i.test(v)) continue;
    if ((k === 'indent' || k === 'rot') && !v) continue;
    if (k === 'h' && v === 'general') continue;
    if (k === 'u' && v === 'none') continue;
    if (isObj(v)) {
      v = canon(v);
      if (!Object.keys(v).length) continue;
    }
    out[k] = v;
  }
  return out;
}
/** A text that two styles share exactly when they look the same. */
export const styleKey = (style) => JSON.stringify(canon(style || {}));
/** Whether two style objects look the same. */
export const sameStyle = (a, b) => styleKey(a) === styleKey(b);

const clone = (x) => {
  if (!isObj(x)) return x;
  const out = {};
  for (const k of Object.keys(x)) if (k[0] !== '_') out[k] = clone(x[k]);
  return out;
};
// patch over base: objects merge, null takes a key away
function merge(base, patch) {
  const out = clone(base) || {};
  for (const [k, v] of Object.entries(patch || {})) {
    if (v === null || v === undefined) delete out[k];
    else if (isObj(v) && isObj(out[k])) out[k] = merge(out[k], v);
    else out[k] = clone(v);
  }
  return out;
}

// styles that can be shared: a style read from a file with something this model doesn't hold (protection, a quote
// prefix, a pivot button) is never handed to a cell that didn't have it
const shareable = (st) => st && !st._extra;
function keysOf(list) {
  let k = keyCache.get(list);
  if (!k || k.n > list.length) {
    k = { n: 0, map: new Map() };
    keyCache.set(list, k);
  }
  for (; k.n < list.length; k.n++) {
    const st = list[k.n];
    if (!shareable(st)) continue;
    const key = styleKey(st);
    if (!k.map.has(key)) k.map.set(key, k.n);
  }
  return k.map;
}
const keyCache = new WeakMap();

/**
 * The id of style `baseId` with `patch` over it (objects merge; a key set to null is taken away): an equal style already
 * in `book.styles`, or a new one appended to it. `book` is anything with a `styles` array (the sheets array of a book).
 */
export function withStyle(book, baseId, patch) {
  const list = book.styles || (book.styles = [clone(DEFAULT)]);
  const base = list[baseId || 0] || list[0] || DEFAULT;
  return styleId(book, merge(base, patch));
}

/** The id of a style object in `book.styles`: an equal one if there is one, else it is appended. */
export function styleId(book, style) {
  const list = book.styles || (book.styles = [clone(DEFAULT)]);
  const key = styleKey(style);
  const map = keysOf(list);
  if (map.has(key)) return map.get(key);
  const st = canon(style);
  list.push(st);
  map.set(key, list.length - 1);
  keyCache.get(list).n = list.length;
  return list.length - 1;
}

// ---------- drawing a cell ----------
const lum = (hex) => {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex || '');
  if (!m) return 0;
  const n = parseInt(m[1], 16);
  return (0.299 * ((n >> 16) & 255) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255)) / 255;
};
const fontStack = (name) => {
  const n = String(name).replace(/["\\]/g, '');
  return `"${n}", "等线", "DengXian", "Microsoft YaHei", sans-serif`;
};
const ALIGN = {
  left: 'left',
  center: 'center',
  right: 'right',
  fill: 'left',
  justify: 'justify',
  centerContinuous: 'center',
  distributed: 'justify',
};

/**
 * A cell's look as CSS properties { 'font-family': …, … }: font, colour, fill, horizontal and vertical alignment,
 * wrapping, indent and rotation. `dark`: the page is dark, so a near-black text colour on no fill is left to the page
 * (it would not show) and the default text colour is not written.
 */
export function cssObj(style, dark = false) {
  const out = {};
  if (!style) return out;
  const f = style.font || {};
  if (f.name) out['font-family'] = fontStack(f.name);
  if (f.sz) out['font-size'] = f.sz + 'pt';
  // superscript and subscript: smaller, raised or lowered from the line
  if (f.va === 'superscript' || f.va === 'subscript') {
    out['font-size'] = Math.round((f.sz || DEFAULT.font.sz) * 0.75 * 10) / 10 + 'pt';
    out.position = 'relative';
    out.top = f.va === 'superscript' ? '-0.4em' : '0.25em';
  }
  if (f.b) out['font-weight'] = '700';
  if (f.i) out['font-style'] = 'italic';
  const deco = [];
  if (f.u) deco.push('underline');
  if (f.s) deco.push('line-through');
  if (deco.length) {
    out['text-decoration-line'] = deco.join(' ');
    if (f.u === 'double' || f.u === 'doubleAccounting') out['text-decoration-style'] = 'double';
  }
  if (f.color && !(dark && !style.fill && lum(f.color) < 0.25)) out.color = f.color;
  if (style.fill) out['background-color'] = style.fill;
  if (style.h && ALIGN[style.h]) out['text-align'] = ALIGN[style.h];
  if (style.h === 'distributed') out['text-align-last'] = 'justify';
  if (style.v) out['vertical-align'] = style.v === 'center' ? 'middle' : style.v === 'top' ? 'top' : 'bottom';
  if (style.wrap) {
    out['white-space'] = 'pre-wrap';
    out['overflow-wrap'] = 'anywhere';
  } else if (style.shrink) {
    // shrink to fit: one line, made smaller by the drawing code (shrinkScale) until it fits the cell
    out['white-space'] = 'pre';
    out.overflow = 'hidden';
  }
  // an indent step is about three characters of the default font
  if (style.indent) out[style.h === 'right' ? 'padding-right' : 'padding-left'] = style.indent * 9 + 'px';
  if (style.rot === 255) {
    out['writing-mode'] = 'vertical-rl';
    out['text-orientation'] = 'upright';
  } else if (style.rot) {
    // 1-90: counter-clockwise; 91-180: clockwise by (rot - 90)
    out.transform = `rotate(${style.rot <= 90 ? -style.rot : style.rot - 90}deg)`;
  }
  return out;
}
/** The same as cssObj, as inline style text ("font-weight:700;color:#ff0000"). */
/**
 * How much a shrink-to-fit cell's text is scaled to fit: 1 when its text (`textPx` wide at full size) fits the cell's
 * `boxPx`, else the fraction that makes it fit. Excel shrinks the font; scaling the font size by this does the same.
 */
export const shrinkScale = (textPx, boxPx) => (textPx > boxPx && boxPx > 0 ? boxPx / textPx : 1);
export const cssOf = (style, dark = false) =>
  Object.entries(cssObj(style, dark))
    .map(([k, v]) => k + ':' + v)
    .join(';');

const BORDER = {
  thin: [1, 'solid'],
  medium: [2, 'solid'],
  thick: [3, 'solid'],
  dashed: [1, 'dashed'],
  dotted: [1, 'dotted'],
  double: [3, 'double'],
  hair: [1, 'dotted'],
  mediumDashed: [2, 'dashed'],
  dashDot: [1, 'dashed'],
  mediumDashDot: [2, 'dashed'],
  dashDotDot: [1, 'dotted'],
  mediumDashDotDot: [2, 'dotted'],
  slantDashDot: [2, 'dashed'],
};
/**
 * One side of a cell's border ({ style, color }) as a CSS border value ("1px solid #000000"); '' for none. `dark`: a
 * near-black border is drawn light enough to show on the dark page.
 */
export function borderCss(side, dark = false) {
  if (!side || !side.style || side.style === 'none') return '';
  const [w, kind] = BORDER[side.style] || [1, 'solid'];
  let color = side.color || '#000000';
  if (dark && lum(color) < 0.25) color = '#a0a0a0';
  return `${w}px ${kind} ${color}`;
}
/** A border side's width in px (0 for none), for drawing code that lays borders out itself. */
export const borderWidth = (side) =>
  !side || !side.style || side.style === 'none' ? 0 : (BORDER[side.style] || [1])[0];
