// What the format bar does to a sheet, as plain changes to the model (no page): number format codes and their decimal
// places, cell styles over a set of cells, borders, merged cells, hidden and grouped rows and columns, row heights and
// print settings. Each change returns what undo needs; the window (fmtbar.js) puts it in its history and redraws.
// Every function marks the layer it changed (layers.js touch), so saving an XLSX writes it.
import { withStyle, styleIdAt, DEFAULT } from './style.js';
import { touch } from './layers.js';
import { formatKind, general } from './numfmt.js';

// ---------- number formats ----------
/** The bar's number formats: key and the name shown, in the menu's order. */
export const FORMATS = [
  ['gen', '常规'],
  ['num', '数值'],
  ['cny', '货币'],
  ['acct', '会计专用'],
  ['pct', '百分比'],
  ['ymd', '短日期'],
  ['md', '月日'],
  ['time', '时间'],
  ['sci', '科学记数'],
  ['text', '文本'],
];
// the currency sign a language writes, and whether it follows the number
const MONEY = {
  zh: ['¥', 0],
  'zh-Hant': ['NT$', 0],
  ja: ['¥', 0],
  ko: ['₩', 0],
  en: ['$', 0],
  'es-419': ['$', 0],
  'pt-BR': ['R$', 0],
  fr: ['€', 1],
  de: ['€', 1],
  it: ['€', 1],
  pl: ['zł', 1],
  ru: ['₽', 1],
  uk: ['₴', 1],
  tr: ['₺', 0],
  vi: ['₫', 1],
  id: ['Rp', 0],
};
const q = (t) => '"' + t + '"';
/**
 * The format code for key `k` of FORMATS (null for 常规, General), in the currency of language `lang`. `d` overrides the
 * decimal places of a number, currency, accounting or percent format.
 */
export function formatCode(k, lang = 'zh', d) {
  const [sym, after] = MONEY[lang] || MONEY.en;
  const dec = (n) => (n > 0 ? '.' + '0'.repeat(n) : '');
  const money = (body) => (after ? body + ' ' + q(sym) : q(sym) + body);
  switch (k) {
    case 'num':
      return '#,##0' + dec(d ?? 2);
    case 'cny':
      return money('#,##0' + dec(d ?? 2));
    case 'acct': {
      const n = '#,##0' + dec(d ?? 2),
        z = '"-"' + '?'.repeat(d ?? 2);
      return after
        ? `_-* ${n} ${q(sym)}_-;-* ${n} ${q(sym)}_-;_-* ${z} ${q(sym)}_-;_-@_-`
        : `_ ${q(sym)}* ${n}_ ;_ ${q(sym)}* -${n}_ ;_ ${q(sym)}* ${z}_ ;_ @_ `;
    }
    case 'pct':
      return '0' + dec(d ?? 1) + '%';
    case 'ymd':
      return /^zh|^ja/.test(lang) ? 'yyyy/m/d' : lang === 'en' ? 'm/d/yyyy' : 'd/m/yyyy';
    case 'md':
      return /^zh|^ja/.test(lang) ? 'm"月"d"日"' : lang === 'en' ? 'mmm d' : 'd mmm';
    case 'time':
      return 'h:mm';
    case 'sci':
      return '0.00E+00';
    case 'text':
      return '@';
    default:
      return null;
  }
}
/** Which of FORMATS a format code is ('custom' for any other, 'gen' for none). */
export function kindOf(code) {
  if (!code) return 'gen';
  const k = formatKind(code);
  if (k === 'date') return /y/i.test(code.replace(/"[^"]*"|\[[^\]]*\]/g, '')) ? 'ymd' : 'md';
  return (
    {
      general: 'gen',
      number: 'num',
      currency: 'cny',
      accounting: 'acct',
      percent: 'pct',
      time: 'time',
      scientific: 'sci',
      text: 'text',
    }[k] || 'custom'
  );
}

// the first run of digit places in one section of a code ({ at, end, dec }), quoted text, [colours], escapes and the
// space and fill marks (_x, *x) skipped
function digitRun(sec) {
  for (let i = 0; i < sec.length; i++) {
    const ch = sec[i];
    if (ch === '"') {
      const e = sec.indexOf('"', i + 1);
      i = e < 0 ? sec.length : e;
    } else if (ch === '[') {
      const e = sec.indexOf(']', i + 1);
      i = e < 0 ? sec.length : e;
    } else if (ch === '\\' || ch === '_' || ch === '*') i++;
    else if ('0#?'.includes(ch)) {
      let j = i;
      while (j < sec.length && '0#?,'.includes(sec[j])) j++;
      let dec = -1;
      if (sec[j] === '.') {
        dec = 0;
        j++;
        while (j < sec.length && '0#?'.includes(sec[j])) {
          j++;
          dec++;
        }
      }
      return { at: i, end: j, dec };
    }
  }
  return null;
}
// a code's sections (split at ; outside quotes and brackets)
function sections(code) {
  const out = [];
  let cur = '',
    inQ = false,
    inB = false;
  for (let i = 0; i < code.length; i++) {
    const ch = code[i];
    if (ch === '\\' && !inQ && i + 1 < code.length) {
      cur += ch + code[++i];
      continue;
    }
    if (ch === '"' && !inB) inQ = !inQ;
    else if (ch === '[' && !inQ) inB = true;
    else if (ch === ']' && !inQ) inB = false;
    if (ch === ';' && !inQ && !inB) {
      out.push(cur);
      cur = '';
    } else cur += ch;
  }
  out.push(cur);
  return out;
}
/**
 * The code with one decimal place more (by = 1) or fewer (by = -1) in every section that shows a number. General
 * becomes a fixed number of places from what `value` shows now. Dates, times and text are left as they are (null is
 * returned when nothing changes).
 */
export function stepDecimals(code, by, value) {
  const kind = kindOf(code);
  if (kind === 'gen') {
    const t = typeof value === 'number' ? general(value) : '0';
    const m = /\.(\d+)/.exec(t.replace(/E.*$/i, ''));
    const n = Math.max(0, (m ? m[1].length : 0) + by);
    return '0' + (n ? '.' + '0'.repeat(n) : '');
  }
  if (kind === 'ymd' || kind === 'md' || kind === 'time' || kind === 'text') return null;
  let changed = false;
  const out = sections(code).map((sec) => {
    const run = digitRun(sec);
    if (!run) return sec;
    let body = sec.slice(run.at, run.end);
    if (by > 0) {
      if (run.dec >= 30) return sec;
      body += run.dec < 0 ? '.0' : '0';
    } else {
      if (run.dec <= 0) return sec;
      body = body.slice(0, -1);
      if (body.endsWith('.')) body = body.slice(0, -1);
    }
    changed = true;
    return sec.slice(0, run.at) + body + sec.slice(run.end);
  });
  return changed ? out.join(';') : null;
}
/** The decimal places a code shows (its first section's), or null for General, dates, times and text. */
export function decimalsOf(code) {
  const kind = kindOf(code);
  if (kind === 'gen' || kind === 'ymd' || kind === 'md' || kind === 'time' || kind === 'text') return null;
  const run = digitRun(sections(code)[0]);
  return run ? Math.max(0, run.dec) : null;
}

// ---------- styles ----------
/** The style object at cell (r, c): its own, else its row's or column's, else the workbook's default. */
export const styleHere = (book, s, r, c) => {
  const list = (book && book.styles) || [];
  return list[styleIdAt(book, s, r, c)] || list[0] || DEFAULT;
};
const ownSty = (s, r, c) => (s.sty && s.sty[r] ? s.sty[r][c] : undefined);
function putSty(s, r, c, id) {
  if (!s.sty) s.sty = [];
  const row = s.sty[r] || (s.sty[r] = []);
  if (id === undefined) delete row[c];
  else row[c] = id;
}
/**
 * Restyles cells: `cells` is a list of [r, c] (file rows), `make(style, r, c)` gives the patch for a cell's present
 * style (objects merge, null takes a key away; return null to leave the cell). `lines` may add whole rows or columns
 * ({ rows: [r…], cols: [c…] }): their own style (rowSty, colSty) takes the patch too, so cells made there later have it.
 * Returns the change ({ s, cells: [[r, c, old, now]], rows, cols }) for `undoStyles`, or null when nothing changed.
 */
export function restyle(book, s, cells, make, lines = {}) {
  const out = { s, cells: [], rows: [], cols: [] };
  for (const [r, c] of cells) {
    const old = ownSty(s, r, c),
      base = styleIdAt(book, s, r, c);
    const p = make(styleHere(book, s, r, c), r, c);
    if (!p) continue;
    const now = withStyle(book, base, p);
    if (now === base) continue;
    putSty(s, r, c, now);
    out.cells.push([r, c, old, now]);
  }
  for (const [key, list, isRow] of [
    ['rowSty', lines.rows || [], true],
    ['colSty', lines.cols || [], false],
  ])
    for (const i of list) {
      const old = s[key] && s[key][i],
        st = (book.styles || [])[old || 0] || DEFAULT;
      const p = make(st, isRow ? i : -1, isRow ? -1 : i);
      if (!p) continue;
      const now = withStyle(book, old || 0, p);
      if (now === (old || 0)) continue;
      if (!s[key]) s[key] = {};
      if (now) s[key][i] = now;
      else delete s[key][i];
      (isRow ? out.rows : out.cols).push([i, old, now]);
    }
  if (!out.cells.length && !out.rows.length && !out.cols.length) return null;
  markStyles(out);
  return out;
}
function markStyles(ch) {
  if (ch.cells.length) touch(ch.s, 'sty');
  if (ch.rows.length) touch(ch.s, 'rows');
  if (ch.cols.length) touch(ch.s, 'cols');
}
/** Puts a restyle back (dir -1) or again (dir 1). */
export function undoStyles(ch, dir) {
  const { s } = ch;
  for (const [r, c, old, now] of ch.cells) putSty(s, r, c, dir < 0 ? old : now);
  for (const [key, list] of [
    ['rowSty', ch.rows],
    ['colSty', ch.cols],
  ])
    for (const [i, old, now] of list) {
      const v = dir < 0 ? old : now;
      if (!s[key]) s[key] = {};
      if (v) s[key][i] = v;
      else delete s[key][i];
    }
  markStyles(ch);
}
/** Sets cells' own style ids (the format painter): `ids(r, c)` gives the id for each, undefined for none of its own. */
export function setStyles(s, cells, ids) {
  const out = { s, cells: [], rows: [], cols: [] };
  for (const [r, c] of cells) {
    const old = ownSty(s, r, c),
      now = ids(r, c);
    if (old === now || (old == null && now == null)) continue;
    putSty(s, r, c, now);
    out.cells.push([r, c, old, now]);
  }
  if (!out.cells.length) return null;
  markStyles(out);
  return out;
}

// ---------- borders ----------
/** The pen's lines: key, the name shown, the line written into the file. */
export const PEN_LINES = [
  ['m', '细实线', 'thin'],
  ['t', '粗实线', 'medium'],
  ['s', '虚线', 'dashed'],
  ['d', '双线', 'double'],
];
/**
 * The border patch for cell (r, c) of box b ({ r1, r2, c1, c2 }, file rows) for a border button: all, out, none, dbl,
 * t, b, l, r. `pen` is { t: PEN_LINES key, c: '#rrggbb' or '' }.
 */
export function borderPatch(kind, pen, b, r, c) {
  const style = (PEN_LINES.find((x) => x[0] === pen.t) || PEN_LINES[0])[2];
  const line = (st = style) => (pen.c ? { style: st, color: pen.c } : { style: st, color: null });
  const p = {};
  if (kind === 'none') return { border: null };
  if (kind === 'all') Object.assign(p, { t: line(), b: line(), l: line(), r: line() });
  if (kind === 'out') {
    if (r === b.r1) p.t = line();
    if (r === b.r2) p.b = line();
    if (c === b.c1) p.l = line();
    if (c === b.c2) p.r = line();
  }
  if (kind === 'dbl' && r === b.r2) p.b = line('double');
  if (kind === 't' && r === b.r1) p.t = line();
  if (kind === 'b' && r === b.r2) p.b = line();
  if (kind === 'l' && c === b.c1) p.l = line();
  if (kind === 'r' && c === b.c2) p.r = line();
  return Object.keys(p).length ? { border: p } : null;
}

// ---------- merged cells ----------
const meets = (m, b) => m.r <= b.r2 && m.r2 >= b.r1 && m.c <= b.c2 && m.c2 >= b.c1;
/** The merged range whose top-left cell is (r, c), or the one (r, c) is in; null when none. */
export const mergeOf = (s, r, c) =>
  (s.merges || []).find((m) => r >= m.r && r <= m.r2 && c >= m.c && c <= m.c2) || null;
/**
 * Merges box b (file rows): merged ranges it meets go into it. Returns { before, after } (the merges lists) for undo.
 */
export function mergeBox(s, b) {
  const before = s.merges || null;
  const kept = (before || []).filter((m) => !meets(m, b));
  s.merges = [...kept, { r: b.r1, c: b.c1, r2: b.r2, c2: b.c2 }];
  touch(s, 'merges');
  return { before, after: s.merges };
}
/** Takes away every merged range box b meets; null when there is none. */
export function unmergeBox(s, b) {
  const before = s.merges || null;
  if (!before || !before.some((m) => meets(m, b))) return null;
  s.merges = before.filter((m) => !meets(m, b));
  touch(s, 'merges');
  return { before, after: s.merges };
}
/** Puts a sheet's merges back to a list (undo and redo of mergeBox / unmergeBox). */
export function setMerges(s, list) {
  s.merges = list;
  touch(s, 'merges');
}

// ---------- hidden rows and columns ----------
/** Hides rows (isRow) or columns: `list` of indices. Returns the ones newly hidden (empty: nothing changed). */
export function hideLines(s, isRow, list) {
  const key = isRow ? 'rowHidden' : 'colHidden';
  const set = s[key] || (s[key] = new Set());
  const now = list.filter((i) => !set.has(i));
  now.forEach((i) => set.add(i));
  if (now.length) touch(s, isRow ? 'rows' : 'cols');
  return now;
}
/** Shows hidden rows or columns again: those in `list`, or all of them. Returns the ones shown. */
export function showLines(s, isRow, list = null) {
  const key = isRow ? 'rowHidden' : 'colHidden';
  const set = s[key];
  if (!set || !set.size) return [];
  const out = (list || [...set]).filter((i) => set.has(i));
  out.forEach((i) => set.delete(i));
  if (out.length) touch(s, isRow ? 'rows' : 'cols');
  return out;
}

// ---------- groups (outline) ----------
/** The deepest group level Excel allows. */
export const MAX_LEVEL = 7;
const levelKey = (isRow) => (isRow ? 'rowLevel' : 'colLevel');
/**
 * Raises (by 1) or lowers (by -1) the group level of rows or columns from..to. Returns the change
 * ({ s, isRow, list: [[i, old, now]], hid }) for `undoLevels`, or null.
 */
export function regroup(s, isRow, from, to, by) {
  const key = levelKey(isRow);
  const lv = s[key] || (s[key] = {});
  const list = [];
  for (let i = from; i <= to; i++) {
    const old = lv[i] || 0,
      now = Math.max(0, Math.min(MAX_LEVEL, old + by));
    if (now === old) continue;
    if (now) lv[i] = now;
    else delete lv[i];
    list.push([i, old, now]);
  }
  if (!list.length) return null;
  touch(s, isRow ? 'rows' : 'cols');
  return { s, isRow, list };
}
/** Puts a regroup back (dir -1) or again (dir 1). */
export function undoLevels(ch, dir) {
  const key = levelKey(ch.isRow);
  const lv = ch.s[key] || (ch.s[key] = {});
  for (const [i, old, now] of ch.list) {
    const v = dir < 0 ? old : now;
    if (v) lv[i] = v;
    else delete lv[i];
  }
  touch(ch.s, ch.isRow ? 'rows' : 'cols');
}
/**
 * The groups of rows or columns: every run of lines at level ≥ L, for each level L, as { level, from, to } (the summary
 * line, where the +/− sits, is to + 1, as Excel puts it below and to the right). `n` bounds the search.
 */
export function groupsOf(s, isRow, n) {
  const lv = s[levelKey(isRow)];
  if (!lv) return [];
  const idx = Object.keys(lv)
    .map(Number)
    .filter((i) => lv[i] > 0 && i < n)
    .sort((a, b) => a - b);
  const out = [];
  for (let L = 1; L <= MAX_LEVEL; L++) {
    let from = -1,
      prev = -2;
    for (const i of idx) {
      if (lv[i] < L) continue;
      if (i !== prev + 1) {
        if (from >= 0) out.push({ level: L, from, to: prev });
        from = i;
      }
      prev = i;
    }
    if (from >= 0) out.push({ level: L, from, to: prev });
  }
  return out;
}
/**
 * Folds a group (fold true: its lines hidden, its summary line marked collapsed) or opens it (its lines shown again,
 * except those of an inner group that stays folded). Returns the change ({ s, isRow, hidden, collapsed }: the two sets
 * before and after) for `undoFold`, or null.
 */
export function foldGroup(s, isRow, g, fold) {
  const hk = isRow ? 'rowHidden' : 'colHidden',
    ck = isRow ? 'rowCollapsed' : 'colCollapsed',
    lv = s[levelKey(isRow)] || {};
  const before = { h: new Set(s[hk] || []), c: new Set(s[ck] || []) };
  const hid = s[hk] || (s[hk] = new Set()),
    col = s[ck] || (s[ck] = new Set());
  if (fold) {
    for (let i = g.from; i <= g.to; i++) hid.add(i);
    col.add(g.to + 1);
  } else {
    col.delete(g.to + 1);
    // an inner group that is folded stays folded
    const keep = new Set();
    for (const inner of groupsOf(s, isRow, g.to + 1))
      if (inner.level > g.level && inner.from >= g.from && inner.to <= g.to && col.has(inner.to + 1))
        for (let i = inner.from; i <= inner.to; i++) keep.add(i);
    for (let i = g.from; i <= g.to; i++) if (!keep.has(i) && (lv[i] || 0) >= g.level) hid.delete(i);
  }
  const after = { h: new Set(hid), c: new Set(col) };
  const same = (a, b) => a.size === b.size && [...a].every((x) => b.has(x));
  if (same(before.h, after.h) && same(before.c, after.c)) return null;
  touch(s, isRow ? 'rows' : 'cols');
  return { s, isRow, before, after };
}
/** Puts a fold back (dir -1) or again (dir 1). */
export function undoFold(ch, dir) {
  const o = dir < 0 ? ch.before : ch.after;
  ch.s[ch.isRow ? 'rowHidden' : 'colHidden'] = new Set(o.h);
  ch.s[ch.isRow ? 'rowCollapsed' : 'colCollapsed'] = new Set(o.c);
  touch(ch.s, ch.isRow ? 'rows' : 'cols');
}
/** Whether a group is folded: every one of its lines hidden. */
export function folded(s, isRow, g) {
  const set = s[isRow ? 'rowHidden' : 'colHidden'];
  if (!set) return false;
  for (let i = g.from; i <= g.to; i++) if (!set.has(i)) return false;
  return true;
}

// ---------- row heights ----------
/** Sets (px) or clears (null: the row fits what it holds) the height of rows. Returns [[r, old, now]] for undo. */
export function setRowHeights(s, rows, px) {
  const out = [];
  for (const r of rows) {
    const old = s.rowH ? s.rowH[r] : undefined,
      now = px == null ? undefined : Math.round(px * 100) / 100;
    if (old === now) continue;
    if (!s.rowH) s.rowH = {};
    if (now == null) delete s.rowH[r];
    else s.rowH[r] = now;
    out.push([r, old, now]);
  }
  if (out.length) touch(s, 'rows');
  return out;
}
/** Puts row heights back (dir -1) or again (dir 1). */
export function undoRowHeights(s, list, dir) {
  if (!s.rowH) s.rowH = {};
  for (const [r, old, now] of list) {
    const v = dir < 0 ? old : now;
    if (v == null) delete s.rowH[r];
    else s.rowH[r] = v;
  }
  touch(s, 'rows');
}

// ---------- print settings ----------
/** The margins chips: key, name, margins in inches (Excel's Narrow, Normal and Wide). */
export const MARGINS = [
  ['narrow', '窄', { l: 0.25, r: 0.25, t: 0.75, b: 0.75, header: 0.3, footer: 0.3 }],
  ['normal', '常规::页边距', { l: 0.7, r: 0.7, t: 0.75, b: 0.75, header: 0.3, footer: 0.3 }],
  ['wide', '宽', { l: 1, r: 1, t: 1, b: 1, header: 0.5, footer: 0.5 }],
];
/** Which MARGINS chip a sheet's print margins are (the nearest, 'normal' when it has none). */
export function marginsKey(p) {
  const m = p && p.margins;
  if (!m) return 'normal';
  let best = 'normal',
    gap = Infinity;
  for (const [k, , v] of MARGINS) {
    const d = Math.abs((m.l ?? 0.7) - v.l) + Math.abs((m.r ?? 0.7) - v.r) + Math.abs((m.t ?? 0.75) - v.t);
    if (d < gap) {
      gap = d;
      best = k;
    }
  }
  return best;
}
/** Sets a sheet's print settings to `next` (a whole object, or null). Returns the one before, for undo. */
export function setPrint(s, next) {
  const before = s.print || null;
  s.print = next;
  touch(s, 'print');
  return before;
}
