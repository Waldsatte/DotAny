// What a cell may have wrong, found by looking at it and its neighbours. Pure (no page, so it runs in Node
// too); health.js turns what is found here into the quiet notes beside cells.
import { colName, colNo, shiftFormula } from './sheet.js';

// a space nobody sees: an ordinary one, a full-width one (U+3000), a tab or a no-break space
const EDGE = /^[ \u3000\t\u00a0]+|[ \u3000\t\u00a0]+$/g;
const LEAD = /^[ \u3000\t\u00a0]/,
  TRAIL = /[ \u3000\t\u00a0]$/;

/**
 * A text with an invisible space at either end: { lead, trail, wide (a full-width one is among them), bare (the text
 * without them) }, or null. Text that is nothing but spaces is left alone.
 */
export function edgeSpace(text) {
  if (typeof text !== 'string' || !text || !(LEAD.test(text) || TRAIL.test(text))) return null;
  const bare = text.replace(EDGE, '');
  if (!bare) return null;
  const ends = (text.match(/^[ \u3000\t\u00a0]+/) || [''])[0] + (text.match(/[ \u3000\t\u00a0]+$/) || [''])[0];
  return { lead: LEAD.test(text), trail: TRAIL.test(text), wide: ends.includes(String.fromCharCode(0x3000)), bare };
}
/** The text without its invisible spaces at either end. */
export const trimEdges = (text) => String(text).replace(EDGE, '');

const SUM = /^=?\s*SUM\(\s*(\$?)([A-Z]{1,3})(\$?)(\d+)\s*:\s*(\$?)([A-Z]{1,3})(\$?)(\d+)\s*\)\s*$/i;

/**
 * A total that stops short of the numbers right next to it: the cell at (r, c) holds `f`, a SUM of one row or one
 * column that ends before the cell, and every cell between the end of the range and the total is a number typed in or
 * empty, at least one a number. kind(r, c) → 'num' (a number typed in) | 'empty' | 'other'.
 * Answers { range: 'G4:G11', fix: '=SUM(G4:G12)', fixRange: 'G4:G12', missed: [[r, c], …] } or null. r, c are 0-based.
 */
export function sumGap(f, r, c, kind) {
  const m = SUM.exec(String(f || ''));
  if (!m) return null;
  const [, d1, c1, e1, r1, d2, c2, e2, r2] = m;
  const a = { c: colNo(c1.toUpperCase()), r: +r1 - 1 },
    b = { c: colNo(c2.toUpperCase()), r: +r2 - 1 };
  const missed = [];
  let vertical;
  if (a.c === b.c && a.c === c && b.r >= a.r && b.r < r - 1) vertical = true;
  else if (a.r === b.r && a.r === r && b.c >= a.c && b.c < c - 1) vertical = false;
  else return null;
  const from = vertical ? b.r + 1 : b.c + 1,
    to = vertical ? r - 1 : c - 1;
  if (to - from > 200) return null;
  for (let i = from; i <= to; i++) {
    const k = vertical ? kind(i, c) : kind(r, i);
    if (k === 'other') return null;
    if (k === 'num') missed.push(vertical ? [i, c] : [r, i]);
  }
  if (!missed.length) return null;
  const range = `${c1.toUpperCase()}${r1}:${c2.toUpperCase()}${r2}`.replace(/\$/g, '');
  const end = vertical ? { c: c2.toUpperCase(), r: r } : { c: colName(c - 1), r: +r2 };
  const fixRange = `${c1.toUpperCase()}${r1}:${end.c}${end.r}`;
  const fix = `=SUM(${d1}${c1.toUpperCase()}${e1}${r1}:${d2}${end.c}${e2}${end.r})`;
  return { range, fix, fixRange, missed, vertical };
}

/**
 * One number typed into a column of formulas: the formulas right above and right below are the same formula moved by
 * a row. Answers the formula that would be there (`up` moved down a row), or null. up / down: the formulas (with '=')
 * of the cells above and below, or null.
 */
export function lonelyNumber(up, down) {
  if (!up || !down) return null;
  const f = shiftFormula(up, 1, 0);
  if (f !== shiftFormula(down, -1, 0)) return null;
  // a formula that reads no cell (=1+1) says nothing about its neighbours
  if (!/(^|[^A-Z0-9_.])\$?[A-Z]{1,3}\$?\d+/i.test(String(up).replace(/"(?:[^"]|"")*"/g, ''))) return null;
  if (f.includes('#REF!')) return null;
  return f;
}

/** A value that is not among a cell's list of choices (the list's text compared as shown). */
export const offList = (list, text) =>
  Array.isArray(list) && list.length > 0 && text !== '' && text != null && !list.map(String).includes(String(text));
