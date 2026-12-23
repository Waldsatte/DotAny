// The copy of unsaved work kept while a table is edited, as text (recover.js writes it through the Rust side and reads
// it back when the same file is opened again). Pure: no page, so it runs in Node too.
//
// A sheet whose cells alone were edited is kept as those cells; a sheet whose rows, columns or layers changed is kept
// whole. Sets and Maps (hidden rows, links, notes…) are written as arrays and come back as Sets and Maps.

const SETS = ['rowHidden', 'colHidden', 'rowCollapsed', 'colCollapsed'];
const MAPS = ['links', 'notes'];
const PLAIN = [
  'sty',
  'rowSty',
  'colSty',
  'rowH',
  'defH',
  'defW',
  'rowLevel',
  'colLevel',
  'merges',
  'freeze',
  'grid',
  'tab',
  'hidden',
  'dv',
  'cf',
  'objs',
  'print',
];
export const LAYER_KEYS = [...PLAIN, ...SETS, ...MAPS];
export const VERSION = 1;

/** A sheet's layers as JSON-safe values. */
export function layersOut(s) {
  const o = {};
  for (const k of PLAIN) if (s[k] !== undefined && s[k] !== null) o[k] = s[k];
  for (const k of SETS) if (s[k]) o[k] = [...s[k]];
  for (const k of MAPS) if (s[k]) o[k] = [...s[k]];
  return o;
}
/** The layers back in the page's shapes (Sets, Maps). */
export function layersIn(o) {
  const s = {};
  for (const k of PLAIN) if (o[k] !== undefined) s[k] = o[k];
  for (const k of SETS) if (o[k]) s[k] = new Set(o[k]);
  for (const k of MAPS) if (o[k]) s[k] = new Map(o[k]);
  return s;
}

/**
 * The text of the copy.
 *   book: { name (the file's name), kind, styles (the workbook's styles, or null), sheets: [{ i, name, cells: [[r, c,
 *   raw, sty]] } | { i, name, whole: { rows, widths, headerOn, layers } }], count (how many sheets the workbook has),
 *   names (every sheet's name, in order) }
 */
export function pack(book) {
  return JSON.stringify({ v: VERSION, ...book });
}
/** The copy read back: the object `pack` was given, or null when the text isn't a copy this page can use. */
export function unpack(text) {
  let o;
  try {
    o = JSON.parse(text);
  } catch {
    return null;
  }
  if (!o || o.v !== VERSION || !Array.isArray(o.sheets)) return null;
  for (const s of o.sheets) {
    if (typeof s.name !== 'string') return null;
    if (s.whole) {
      if (!Array.isArray(s.whole.rows)) return null;
      s.whole.layers = layersIn(s.whole.layers || {});
    } else if (!Array.isArray(s.cells)) return null;
  }
  return o;
}

/** A sheet kept whole: its rows, column widths and layers, the way `pack` wants it. */
export const wholeSheet = (s) => ({
  rows: s.rows,
  widths: s.widths || {},
  autoW: s.autoW || {},
  headerOn: !!s.headerOn,
  layers: layersOut(s),
});

/** The cells `keys` ('r,c') of a sheet, the way `pack` wants them: [r, c, raw cell, own style id or null]. */
export function someCells(s, keys) {
  const out = [];
  for (const k of keys) {
    const [r, c] = k.split(',').map(Number);
    const row = s.rows[r];
    const x = row ? row[c] : undefined;
    const st = s.sty && s.sty[r] ? s.sty[r][c] : undefined;
    out.push([r, c, x === undefined ? '' : x, st == null ? null : st]);
  }
  return out;
}

/** Which sheet of the book a kept sheet is: the same place and name, or else the same name, or -1. */
export function sheetFor(book, kept) {
  const at = book[kept.i];
  if (at && at.name === kept.name) return kept.i;
  return book.findIndex((s) => s.name === kept.name);
}
