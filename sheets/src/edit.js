// A dotany job's edit (@dotany/web/job.js): the cells to set and the sort to make, read from the job's args and checked
// before anything changes. The edits are made by the window's own code (main.js): a cell is set as typing into it sets
// it, rows are ordered by the window's sort, and the file is written by its save. What is here is what has no window to
// come from: reading the args, and moving whole rows of a sheet, which the window's sort never does (it only changes
// what is shown).
import { colNo, shiftFormula } from './sheet.js';
import { permuteRows } from './layers.js';

// the largest sheet a workbook can hold: 1,048,576 rows, 16,384 columns (XFD)
const ROWS = 1048576,
  COLS = 16384;

/** "B3" (or "$B$3", "b3") as { r: 2, c: 1 }, counted from 0; null for anything that isn't one cell's address. */
export function cellAt(ref) {
  const m = /^\s*\$?([A-Za-z]{1,3})\$?(\d+)\s*$/.exec(String(ref ?? ''));
  if (!m) return null;
  const c = colNo(m[1].toUpperCase()),
    r = +m[2] - 1;
  return r >= 0 && r < ROWS && c >= 0 && c < COLS ? { r, c } : null;
}

/** "C" (or "$C", "c") as 2; null for anything that isn't a column's letters. */
export function columnAt(name) {
  const m = /^\s*\$?([A-Za-z]{1,3})\s*$/.exec(String(name ?? ''));
  if (!m) return null;
  const c = colNo(m[1].toUpperCase());
  return c >= 0 && c < COLS ? c : null;
}

/** A value from the job as the text a person would type for it: numbers as written, TRUE and FALSE, nothing as ''. */
function typedText(v, ref) {
  if (v == null) return '';
  if (typeof v === 'string') return v;
  if (typeof v === 'number' && Number.isFinite(v)) return String(v);
  if (typeof v === 'boolean') return v ? 'TRUE' : 'FALSE';
  throw new Error(`the value for ${ref} must be text, a number, true or false`);
}

/**
 * The job's edit, as operations in the order its args list them:
 *   set: [{ cell: 'B3', value }]           → { op: 'set', cells: [{ ref, r, c, text }] }
 *   sort: { column: 'C', descending?, header? } → { op: 'sort', column, c, descending, header }
 * `header` is true or false when the job says, null to go by the sheet's own first row (as the window does). A filter
 * is refused: the window's filter only changes what is shown, and nothing of it is written into a file. Throws an
 * Error whose message is one English sentence for anything else that can't be done.
 */
export function editPlan(args) {
  const out = [];
  for (const [key, v] of Object.entries(args || {})) {
    if (key === 'set') {
      if (!Array.isArray(v)) throw new Error('set must be a list of { cell, value }');
      const cells = v.map((x) => {
        if (!x || typeof x !== 'object') throw new Error('set must be a list of { cell, value }');
        const at = cellAt(x.cell);
        if (!at) throw new Error(`${JSON.stringify(x.cell ?? '')} is not a cell address like B3`);
        const ref = String(x.cell).replace(/\$/g, '').trim().toUpperCase();
        return { ref, ...at, text: typedText(x.value, ref) };
      });
      if (cells.length) out.push({ op: 'set', cells });
    } else if (key === 'sort') {
      if (!v || typeof v !== 'object') throw new Error('sort must be { column, descending, header }');
      const c = columnAt(v.column);
      if (c == null) throw new Error(`${JSON.stringify(v.column ?? '')} is not a column's letter like C`);
      out.push({
        op: 'sort',
        column: String(v.column).replace(/\$/g, '').trim().toUpperCase(),
        c,
        descending: !!v.descending,
        header: v.header == null ? null : !!v.header,
      });
    } else if (key === 'filter')
      throw new Error(
        "DotAny Sheets can't write a filter into a file: its filter only changes what the window shows, so filter the rows when you read them instead"
      );
  }
  return out;
}

/** The rows a cell range covers, counted from 0: "A2:C5" → [1, 4]; null when it names no row. */
export function rowsOf(ref) {
  const rows = [...String(ref || '').matchAll(/\$?[A-Za-z]{1,3}\$?(\d+)/g)].map((m) => +m[1] - 1);
  return rows.length ? [Math.min(...rows), Math.max(...rows)] : null;
}

const hasValue = (x) => x != null && x !== '';

// a range on the formula's own sheet ("D2:D13", "$F$2:$F$13"), outside quoted text
const RANGE =
  /("(?:[^"]|"")*")|(?<![A-Za-z0-9_.!$'])\$?[A-Za-z]{1,3}\$?(\d+):\$?[A-Za-z]{1,3}\$?(\d+)(?![A-Za-z0-9_(])/g;
/** Whether row `r` sums up rows above it: one of its formulas takes a range of two or more rows that ends above it. */
function sumsUp(row, r) {
  return (row || []).some((x) => {
    if (!x || typeof x !== 'object' || x.f == null) return false;
    for (const m of x.f.matchAll(RANGE)) {
      if (m[1]) continue;
      const lo = Math.min(+m[2], +m[3]) - 1,
        hi = Math.max(+m[2], +m[3]) - 1;
      if (hi < r && hi > lo) return true;
    }
    return false;
  });
}

/**
 * The rows a sort moves: from `first` (the row under the header, or the top) down to the last row before an empty one,
 * as a spreadsheet takes the block of data around a cell, less the rows at its foot that sum up the rows above them (a
 * total). A total, and anything under a blank row, stays where it is. Answers [first, last]; last < first when there
 * are no rows to sort.
 */
export function blockOf(rows, first) {
  let last = first - 1;
  for (let r = first; r < rows.length; r++) {
    if (!(rows[r] || []).some(hasValue)) break;
    last = r;
  }
  while (last > first && sumsUp(rows[last], last)) last--;
  return [first, last];
}

/**
 * Whether a cell's own XML is a formula that is more than its text and can't be written again from it: an array
 * formula, a data table, a dynamic array's spill (`cm`, `vm`). A shared formula is written out in full anyway.
 */
export const boundFormula = (xml) =>
  !!xml
  && (/<(?:\w+:)?f\b[^>]*\st\s*=\s*["'](array|dataTable)["']/.test(xml)
    || /^<(?:\w+:)?c\b[^>]*\s(cm|vm)\s*=/.test(xml));
/** Whether a cell's own XML is part of a shared formula, which a changed sheet always writes out again. */
export const sharedFormula = (xml) => !!xml && /<(?:\w+:)?f\b[^>]*\st\s*=\s*["']shared["']/.test(xml);

/**
 * Puts the rows of a sheet in a new order: `order[i]` is the row that goes to place `first + i`. A row takes with it
 * its cells, their styles and own XML, its height and other attributes (a workbook's `x`) and its line as written (a
 * text table's `raw`), whose line ending stays with the place. A formula moves as a copied one does: its relative
 * references move with it, and its own XML is dropped so it is written again from the moved formula. Answers how many
 * rows changed place, or -1 (and nothing moved) when a merged area spans rows that would change place.
 */
export function moveRows(s, first, order) {
  // what belongs to the rows besides their cells (styles, heights, links, notes…) moves with them; a merged area the
  // move would tear apart stops it before anything moved
  if (permuteRows(s, order, first) === false) return -1;
  const take = (list) => order.map((from) => (list ? list[from] : undefined));
  const rows = take(s.rows),
    raw = s.raw ? take(s.raw) : null,
    // a text table's line endings stay where they were: the last line keeps having an ending or not
    eols = s.raw ? order.map((_, i) => s.raw[first + i] && s.raw[first + i].eol) : null,
    src = s.x ? take(s.x.src) : null,
    sty = s.x ? take(s.x.sty) : null,
    rowAttr = s.x ? take(s.x.rowAttr) : null;
  let moved = 0;
  order.forEach((from, i) => {
    const to = first + i,
      dr = to - from;
    if (dr) moved++;
    const row = (rows[i] || []).slice(),
      so = src ? (src[i] || []).slice() : null;
    if (dr)
      row.forEach((x, c) => {
        if (x && typeof x === 'object' && x.f != null) {
          row[c] = { ...x, f: shiftFormula(x.f, dr, 0) };
          if (so) so[c] = undefined;
        }
      });
    s.rows[to] = row;
    if (raw) s.raw[to] = raw[i] && eols[i] != null ? { ...raw[i], eol: eols[i] } : raw[i];
    if (s.x) {
      s.x.src[to] = so;
      s.x.sty[to] = sty[i] || [];
      s.x.rowAttr[to] = rowAttr[i];
    }
  });
  if (moved && s.x) s.x.touched = true;
  return moved;
}

/**
 * Whether two results of a formula are the same: numbers (to within rounding), text, true or false, or errors (each
 * with its `code`, as `#DIV/0!`). `undefined` is a result that couldn't be worked out.
 */
export function sameValue(a, b) {
  if (a && typeof a === 'object') return !!b && typeof b === 'object' && a.code === b.code;
  if (typeof a === 'number' && typeof b === 'number') return Math.abs(a - b) <= 1e-9 * Math.max(1, Math.abs(a));
  return a === b;
}
