// What is being typed into a cell, read as it is typed: a formula's pieces and their colours, the bracket pair at the
// caret, the function and the argument the caret is in, where a reference can be pointed at, and what plain text is
// kept as typed. No DOM: the editor (editor.js) draws what these work out.
import { colName, colNo, typedFormula } from './sheet.js';

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

// A formula typed with an input method still on has full-width marks until it is written (typedFormula); they are read
// as the plain marks here. typedFormula maps one character to one character, so positions stay the same.
export const plainOf = (text) => (/^[=＝]/.test(text) ? typedFormula(text) : text);
export const isFormula = (text) => /^[=＝]/.test(text);

// one piece of a formula. Every character of the text is in exactly one piece, so the coloured copy lines up with the
// text letter for letter
const PIECE = new RegExp(
  [
    '("(?:[^"]|"")*"?)', // 1 text in quotes (an unfinished one too)
    // 2 sheet, 3 first cell, 4 second cell of a reference
    "((?:'(?:[^']|'')*'|[A-Za-z_\\u00C0-\\uFFFF][A-Za-z0-9_.\\u00C0-\\uFFFF]*)!)?(\\$?[A-Za-z]{1,3}\\$?\\d+)(?::(\\$?[A-Za-z]{1,3}\\$?\\d+))?(?![A-Za-z0-9_(.])",
    '(#(?:NULL!|DIV\\/0!|VALUE!|REF!|NAME\\?|NUM!|N\\/A))', // 5 an error
    '([A-Za-z_][A-Za-z0-9_.]*)(?=\\s*\\()', // 6 a function's name
    '(\\d+(?:\\.\\d+)?(?:[eE][-+]?\\d+)?%?|\\.\\d+%?)', // 7 a number
    '([()])', // 8 a bracket
    '(<=|>=|<>|[=,+\\-*/^&<>:;%])', // 9 a sign
    '([A-Za-z_\\u00C0-\\uFFFF][A-Za-z0-9_.\\u00C0-\\uFFFF]*)', // 10 a name (TRUE, a defined name)
    '(\\s+)', // 11 space
    '([\\s\\S])', // 12 anything else
  ].join('|'),
  'gy'
);
const KINDS = [null, 'str', null, 'ref', null, 'err', 'fn', 'num', 'br', 'op', 'name', 'ws', 'txt'];
const unquote = (sh) => sh.slice(0, -1).replace(/^'|'$/g, '').replace(/''/g, "'");
const cellOf = (a) => {
  const m = /^\$?([A-Za-z]{1,3})\$?(\d+)$/.exec(a);
  return m ? { r: +m[2] - 1, c: colNo(m[1].toUpperCase()) } : null;
};

/**
 * A formula's pieces: { t, from, to, s, p } (s as typed, p with full-width marks read as plain ones) with t one of str ref err fn num br op name ws txt. A reference also has
 * `sheet` (null for this sheet), `r1 c1 r2 c2` (0-based, ordered) and `k`, its colour (0..5): the same cells keep the same
 * colour wherever they are written, in the order they first appear. Text that isn't a formula is one 'txt' piece.
 */
export function pieces(text) {
  if (!isFormula(text)) return text ? [{ t: 'txt', from: 0, to: text.length, s: text, p: text }] : [];
  const src = plainOf(text),
    out = [{ t: 'op', from: 0, to: 1, s: text[0], p: '=' }],
    keys = new Map();
  PIECE.lastIndex = 1;
  let m;
  while (PIECE.lastIndex < src.length && (m = PIECE.exec(src))) {
    const from = m.index,
      to = PIECE.lastIndex,
      k = KINDS.findIndex((_, i) => i && KINDS[i] && m[i] != null);
    const p = { t: KINDS[k], from, to, s: text.slice(from, to), p: src.slice(from, to) };
    if (p.t === 'ref') {
      const a = cellOf(m[3]),
        b = m[4] ? cellOf(m[4]) : a;
      p.sheet = m[2] ? unquote(m[2]) : null;
      p.r1 = Math.min(a.r, b.r);
      p.r2 = Math.max(a.r, b.r);
      p.c1 = Math.min(a.c, b.c);
      p.c2 = Math.max(a.c, b.c);
      const key = (p.sheet || '').toLowerCase() + '!' + p.r1 + ':' + p.c1 + ':' + p.r2 + ':' + p.c2;
      if (!keys.has(key)) keys.set(key, keys.size % 6);
      p.k = keys.get(key);
    }
    out.push(p);
  }
  return out;
}

// the bracket pair around the caret, outside quotes: [open, close], close -1 while it is still open
export function bracketsAt(text, caret) {
  const ps = pieces(text).filter((p) => p.t === 'br');
  const stack = [];
  let pair = null;
  for (const p of ps) {
    if (p.p === '(') stack.push(p.from);
    else if (stack.length) {
      const open = stack.pop();
      if (open < caret && p.from >= caret) {
        if (!pair || open > pair[0]) pair = [open, p.from];
      }
    }
  }
  // the innermost bracket still open before the caret, when no closed pair holds the caret more tightly
  for (const open of stack) if (open < caret && (!pair || open > pair[0])) pair = [open, -1];
  return pair;
}

/** The text as HTML in its colours: references in theirs, numbers and words in quotes in theirs, signs quiet, and the
 *  bracket pair the caret is in lit up. Not a formula: the text as it is. */
export function colourise(text, caret) {
  if (!isFormula(text)) return esc(text);
  const pair = caret != null ? bracketsAt(text, caret) : null;
  return pieces(text)
    .map((p) => {
      const s = esc(p.s);
      switch (p.t) {
        case 'str':
          return `<span class="tk str">${s}</span>`;
        case 'ref':
          return `<span class="tk r${p.k}">${s}</span>`;
        case 'fn':
          return `<span class="tk fn">${s}</span>`;
        case 'num':
          return `<span class="tk num">${s}</span>`;
        case 'err':
          return `<span class="tk err">${s}</span>`;
        case 'br':
          return `<span class="tk ${pair && (p.from === pair[0] || p.from === pair[1]) ? 'pm' : 'op'}">${s}</span>`;
        case 'op':
          return `<span class="tk op">${s}</span>`;
        default:
          return s;
      }
    })
    .join('');
}

/** Every reference of a formula, once per set of cells: { sheet, r1, c1, r2, c2, k }. */
export function refsOf(text) {
  const seen = new Set(),
    out = [];
  for (const p of pieces(text))
    if (p.t === 'ref') {
      const key = (p.sheet || '').toLowerCase() + '!' + p.r1 + ':' + p.c1 + ':' + p.r2 + ':' + p.c2;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({ sheet: p.sheet, r1: p.r1, c1: p.c1, r2: p.r2, c2: p.c2, k: p.k });
    }
  return out;
}

const inQuotes = (text, caret) =>
  pieces(text).some((p) => p.t === 'str' && p.from < caret && (p.to > caret || !/"$/.test(p.s.slice(1))));
// the signs after which a reference can come
const OPENS = /[=(,+\-*/^&<>:;]\s*$/;

/**
 * Whether clicking a cell now writes its reference at the caret: right after = ( , or a sign, or over the reference
 * pointed at last (`pointed` is { from, to } of it, while the caret is at its end).
 */
export function canPoint(text, caret, pointed = null) {
  if (!isFormula(text)) return false;
  const before = plainOf(text).slice(0, caret);
  if (inQuotes(text, caret)) return false;
  if (pointed && pointed.to === caret && pointed.from <= caret) return true;
  return OPENS.test(before);
}

// a sheet's name as a formula writes it: in quotes when it has anything but letters, digits, _ and . in it, starts with
// a digit or could be read as a cell or a boolean
export function sheetPrefix(name) {
  const bare =
    /^[A-Za-z_\u00C0-\uFFFF][A-Za-z0-9_.\u00C0-\uFFFF]*$/.test(name)
    && !/^[A-Za-z]{1,3}\d+$/.test(name)
    && !/^(true|false)$/i.test(name);
  return (bare ? name : "'" + name.replace(/'/g, "''") + "'") + '!';
}
/** A cell or a range as a formula writes it, with the sheet's name when it is another sheet's. */
export function refText(r1, c1, r2 = r1, c2 = c1, sheet = null) {
  const a = colName(Math.min(c1, c2)) + (Math.min(r1, r2) + 1),
    b = colName(Math.max(c1, c2)) + (Math.max(r1, r2) + 1);
  return (sheet != null ? sheetPrefix(sheet) : '') + (a === b ? a : a + ':' + b);
}

/**
 * Pointing: the reference `ref` written at the caret, or over the one pointed at last when the caret is still at its
 * end; a selection is replaced. `add` (Ctrl) puts it after a comma, beside the last one. Returns the new text, the
 * caret, and what is now pointed at.
 */
export function pointInsert(text, selStart, selEnd, ref, pointed = null, add = false) {
  let from = selStart,
    to = selEnd;
  if (pointed && pointed.to === selStart && selStart === selEnd) {
    if (add) {
      text = text.slice(0, selStart) + ',' + text.slice(selStart);
      from = to = selStart + 1;
    } else {
      from = pointed.from;
      to = pointed.to;
    }
  }
  const out = text.slice(0, from) + ref + text.slice(to);
  return { text: out, caret: from + ref.length, pointed: { from, to: from + ref.length } };
}

/** F4: the reference at the caret (or just before it) goes round $A$1, A$1, $A1, A1. Null when there's none. */
export function cycleRefAt(text, caret) {
  if (!isFormula(text)) return null;
  const re = /\$?[A-Za-z]{1,3}\$?\d+/g;
  let m,
    hit = null;
  const src = plainOf(text);
  while ((m = re.exec(src))) {
    if (m.index > caret) break;
    hit = m;
  }
  if (!hit) return null;
  const p = /(\$?)([A-Za-z]{1,3})(\$?)(\d+)/.exec(hit[0]),
    L = p[2].toUpperCase(),
    next =
      p[1] && p[3] ? `${L}$${p[4]}` : !p[1] && p[3] ? `$${L}${p[4]}` : p[1] && !p[3] ? `${L}${p[4]}` : `$${L}$${p[4]}`;
  return {
    text: text.slice(0, hit.index) + next + text.slice(hit.index + hit[0].length),
    caret: hit.index + next.length,
  };
}

/**
 * What the caret is in: `word`, a function's name being typed ({ from, to, s }), and `call`, the innermost function
 * whose bracket is open before the caret ({ name, arg }: arg counts from 0), each null when there's none.
 */
export function contextAt(text, caret) {
  if (!isFormula(text)) return { word: null, call: null };
  const ps = pieces(text),
    src = plainOf(text);
  let word = null;
  const before = src.slice(0, caret),
    w = /(?:^=|[(,+\-*/^&<>=:;\s])([A-Za-z_][A-Za-z0-9_.]*)$/.exec(before);
  if (w && !/^[A-Za-z]{1,3}\d+$/.test(w[1]) && !inQuotes(text, caret)) {
    const from = caret - w[1].length;
    let to = caret;
    while (to < src.length && /[A-Za-z0-9_.]/.test(src[to])) to++;
    word = { from, to, s: w[1] };
  }
  const stack = [];
  let last = null;
  for (const p of ps) {
    if (p.from >= caret) break;
    if (p.t === 'br' && p.p === '(')
      stack.push({ name: last && last.t === 'fn' ? last.p.toUpperCase() : null, arg: 0 });
    else if (p.t === 'br' && p.p === ')') stack.pop();
    else if (p.t === 'op' && p.p === ',' && stack.length) stack[stack.length - 1].arg++;
    if (p.t !== 'ws') last = p;
  }
  let call = null;
  for (let i = stack.length - 1; i >= 0; i--)
    if (stack[i].name) {
      call = stack[i];
      break;
    }
  return { word, call };
}

/** Enter on a formula with brackets still open closes them, after taking off a trailing comma or space. */
export function closeBrackets(text) {
  if (!isFormula(text)) return text;
  let open = 0;
  for (const p of pieces(text)) if (p.t === 'br') open += p.p === '(' ? 1 : open > 0 ? -1 : 0;
  if (!open) return text;
  return text.replace(/[\s,，]+$/, '') + ')'.repeat(open);
}

// ---------- plain text is kept as typed ----------
// Spreadsheets turn "1-2" and "3/4" into dates, cut an ID number to 15 digits and drop the 0 of "0012". Here what's
// typed stays as typed. Where a spreadsheet would have read a date, the date is offered beside the cell instead.

/** The date `text` could be read as: { y, m, d } for 1-2, 3/4, 1.2 (this year), 2026-1-2, 2026/1/2; null otherwise. */
export function dateLike(text, year = new Date().getFullYear()) {
  const t = String(text).trim();
  let m = /^(\d{1,2})([-/.])(\d{1,2})$/.exec(t),
    y,
    mo,
    d;
  if (m) {
    // 1.2 is a number, not a date
    if (m[2] === '.') return null;
    [y, mo, d] = [year, +m[1], +m[3]];
  } else if ((m = /^(\d{4})([-/.])(\d{1,2})\2(\d{1,2})$/.exec(t))) [y, mo, d] = [+m[1], +m[3], +m[4]];
  else if ((m = /^(\d{1,2})([/])(\d{1,2})\2(\d{4})$/.exec(t))) [y, mo, d] = [+m[4], +m[1], +m[3]];
  else return null;
  if (mo < 1 || mo > 12 || d < 1) return null;
  const days = new Date(Date.UTC(y, mo, 0)).getUTCDate();
  return d > days ? null : { y, m: mo, d };
}
/** Typed words a spreadsheet would have changed and are kept: a leading zero, more than 15 digits, a date-like text. */
export const keptAsTyped = (text) => /^0\d+$/.test(text) || /^\d{16,}$/.test(text) || !!dateLike(text);

// ---------- Ctrl+; and Ctrl+Shift+; ----------
const pad = (n) => String(n).padStart(2, '0');
/** Today as a cell shows a date (formatNumber 'date'), and the time as hours and minutes. */
export const todayText = (now = new Date()) => `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
export const timeText = (now = new Date()) => `${now.getHours()}:${pad(now.getMinutes())}`;
