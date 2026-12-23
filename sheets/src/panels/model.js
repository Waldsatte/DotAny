// What the panels do to a sheet, without the page: links and lists of choices, the cells a chart reads, a pivot table
// worked out as cells. Kept apart so it can be tested on its own.
import { colName } from '../sheet.js';
import { withStyle, styleIdAt } from '../style.js';
import { isDateFormat } from '../numfmt.js';
import { touch } from '../layers.js';

// ---------- a totals row ----------
const AGGREGATE =
  /\b(SUM|AVERAGE|COUNTA?|MAX|MIN|SUBTOTAL|AGGREGATE|PRODUCT)\s*\(\s*\$?[A-Z]{1,3}\$?(\d+)\s*:\s*\$?[A-Z]{1,3}\$?(\d+)/i;
/** Whether row r (its cells) totals the rows right above it: a sum, an average… of more than one cell ending there. */
export function totalsRow(row, r) {
  return (row || []).some((x) => {
    const m = x && typeof x === 'object' && x.f != null && AGGREGATE.exec(x.f);
    if (!m) return false;
    const top = Math.min(+m[2], +m[3]) - 1,
      end = Math.max(+m[2], +m[3]) - 1;
    return end < r && end >= r - 2 && top < end;
  });
}

// ---------- links and lists of choices ----------
// an address as typed, as a link: an e-mail address gets mailto:, anything else without a scheme https://
export const tidyUrl = (u) => {
  u = String(u || '').trim();
  if (!u) return '';
  if (/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(u)) return 'mailto:' + u;
  if (!/^[a-z][a-z0-9+.-]*:/i.test(u)) return 'https://' + u;
  return u;
};
export const isWeb = (u) => /^(https?:\/\/[^\s.]+\.[^\s]+|mailto:\S+@\S+)$/i.test(u);
/** The choices typed in one line: split at 、 , ， ; ； or a new line, each once. */
export const splitChoices = (raw) => [
  ...new Set(
    String(raw || '')
      .split(/[、,，;；\n]+/)
      .map((t) => t.trim())
      .filter(Boolean)
  ),
];
/** Range `a` without box `b` (both { r, c, r2, c2 }): up to four ranges. */
export function minus(a, b) {
  if (b.r > a.r2 || b.r2 < a.r || b.c > a.c2 || b.c2 < a.c) return [a];
  const out = [];
  if (a.r < b.r) out.push({ r: a.r, c: a.c, r2: b.r - 1, c2: a.c2 });
  if (a.r2 > b.r2) out.push({ r: b.r2 + 1, c: a.c, r2: a.r2, c2: a.c2 });
  const r = Math.max(a.r, b.r),
    r2 = Math.min(a.r2, b.r2);
  if (a.c < b.c) out.push({ r, c: a.c, r2, c2: b.c - 1 });
  if (a.c2 > b.c2) out.push({ r, c: b.c2 + 1, r2, c2: a.c2 });
  return out;
}
const within = (g, r, c) => r >= g.r && r <= g.r2 && c >= g.c && c <= g.c2;
/** The list rule (s.dv) that covers cell r, c, or null. */
export const dvAt = (s, r, c) => (s.dv || []).find((d) => d.list && d.ranges.some((g) => within(g, r, c))) || null;
/**
 * Sets the list of choices of the cells in box (file rows) of sheet s: the box leaves every rule it was in, and `list`
 * (when it has any) becomes a rule of its own. Touches the layer.
 */
export function setChoices(s, box, list) {
  const g = { r: box.r1, c: box.c1, r2: box.r2, c2: box.c2 };
  s.dv = (s.dv || [])
    .map((d) => {
      if (!d.ranges.some((x) => !(g.r > x.r2 || g.r2 < x.r || g.c > x.c2 || g.c2 < x.c))) return d;
      return { ...d, ranges: d.ranges.flatMap((x) => minus(x, g)) };
    })
    .filter((d) => d.ranges.length);
  if (list.length) s.dv.push({ ranges: [g], type: 'list', list: list.slice(), src: null });
  touch(s, 'dv');
}

// ---------- charts ----------
// a range as a file writes it ("'Sheet 2'!$B$2:$B$13", "B2:C9") as { sheet, r, c, r2, c2 }, or null
function parseRef(ref) {
  const m = /^(?:(?:'((?:[^']|'')+)'|([^!'"]+))!)?\$?([A-Za-z]{1,3})\$?(\d+)(?::\$?([A-Za-z]{1,3})\$?(\d+))?$/.exec(
    String(ref || '')
      .trim()
      .replace(/^=/, '')
  );
  if (!m) return null;
  const col = (t) =>
    t
      .toUpperCase()
      .split('')
      .reduce((v, ch) => v * 26 + ch.charCodeAt(0) - 64, 0) - 1;
  const sheet = m[1] != null ? m[1].replace(/''/g, "'") : m[2] || null;
  const c = col(m[3]),
    r = +m[4] - 1,
    c2 = m[5] ? col(m[5]) : c,
    r2 = m[6] ? +m[6] - 1 : r;
  return { sheet, r: Math.min(r, r2), c: Math.min(c, c2), r2: Math.max(r, r2), c2: Math.max(c, c2) };
}

const quote = (name) => `'${String(name).replace(/'/g, "''")}'`;
const abs = (r, c) => `$${colName(c)}$${r + 1}`;
const refOf = (name, r, c, r2 = r, c2 = c) =>
  quote(name) + '!' + abs(r, c) + (r === r2 && c === c2 ? '' : ':' + abs(r2, c2));

/**
 * The series of a chart that reads `areas` ({ r, c, r2, c2 }, file rows) of sheet `s`: a first row of words names the
 * series, a first column of words gives the categories; one series per column (`byRows`: per row). Areas side by side
 * over the same rows read as one table.
 */
export function seriesFrom(s, areas, byRows, text, value) {
  if (!areas.length) return [];
  const a0 = areas[0],
    same = areas.every((a) => a.r === a0.r && a.r2 === a0.r2);
  const cols = (same ? areas : [a0]).flatMap((a) => Array.from({ length: a.c2 - a.c + 1 }, (_, i) => a.c + i));
  const r1 = a0.r,
    r2 = a0.r2;
  const isNum = (r, c) => {
    try {
      return typeof value(s, r, c) === 'number';
    } catch {
      return false;
    }
  };
  // a first row of words over the numbers names the series; a first column of words gives the categories
  const head = r2 > r1 && cols.slice(cols.length > 1 ? 1 : 0).some((c) => !isNum(r1, c) && text(s, r1, c) !== '');
  const d1 = head ? r1 + 1 : r1;
  const catCol =
    cols.length > 1
    && (Array.from({ length: r2 - d1 + 1 }, (_, i) => d1 + i).some(
      (r) => !isNum(r, cols[0]) && text(s, r, cols[0]) !== ''
    )
      || (head && text(s, r1, cols[0]) === ''))
      ? cols[0]
      : null;
  const vals = catCol == null ? cols : cols.slice(1);
  const out = [];
  if (!byRows) {
    for (const c of vals)
      out.push({
        name: head ? refOf(s.name, r1, c) : '',
        ref: refOf(s.name, d1, c, r2, c),
        ...(catCol != null ? { cat: refOf(s.name, d1, catCol, r2, catCol) } : head ? {} : {}),
      });
  } else {
    // one series per row: its values must sit side by side
    const c1 = vals[0],
      c2 = vals[vals.length - 1];
    if (c2 - c1 + 1 !== vals.length) return [];
    for (let r = d1; r <= r2; r++)
      out.push({
        name: catCol != null ? refOf(s.name, r, catCol) : '',
        ref: refOf(s.name, r, c1, r, c2),
        ...(head ? { cat: refOf(s.name, r1, c1, r1, c2) } : {}),
      });
  }
  return out;
}
/** The cells a chart reads, as blocks of its sheet: { sheet, areas }. */
export function areasOf(chart) {
  const gs = [];
  for (const x of chart.series || [])
    for (const k of ['ref', 'cat', 'name']) if (x[k] && /!/.test(x[k])) gs.push(parseRef(x[k]));
  const list = gs.filter(Boolean);
  if (!list.length) return { sheet: null, areas: [] };
  const sheet = list[0].sheet,
    on = list.filter((g) => g.sheet === sheet);
  const r = Math.min(...on.map((g) => g.r)),
    c = Math.min(...on.map((g) => g.c)),
    r2 = Math.max(...on.map((g) => g.r2)),
    c2 = Math.max(...on.map((g) => g.c2));
  // blocks picked apart (Ctrl) stay apart: the columns (or rows) the series read, split where a gap is
  const runs = (lo, hi, used) => {
    const out = [];
    for (let i = lo; i <= hi; i++) {
      if (!used(i)) continue;
      if (out.length && out[out.length - 1][1] === i - 1) out[out.length - 1][1] = i;
      else out.push([i, i]);
    }
    return out;
  };
  const cols = runs(c, c2, (i) => on.some((g) => g.c <= i && i <= g.c2));
  if (cols.length > 1) return { sheet, areas: cols.map(([a, b]) => ({ r, c: a, r2, c2: b })) };
  const rows = runs(r, r2, (i) => on.some((g) => g.r <= i && i <= g.r2));
  return { sheet, areas: rows.map(([a, b]) => ({ r: a, c, r2: b, c2 })) };
}

// ---------- pivot tables ----------
export const AGG = [
  ['sum', '求和'],
  ['avg', '平均值'],
  ['count', '计数'],
  ['max', '最大值'],
  ['min', '最小值'],
];
const HEAD = { fill: '#DDEBF7', font: { b: true } };
const LINE = { style: 'thin', color: '#9BC2E6' };
/**
 * What a pivot table is built with. o: { book() → the sheets, text(s, r, c), value(s, r, c), T, num } (the window's
 * words and numbers). A pivot table pv: { src (sheet name), area { r, c, r2, c2 } (header row first), rows, cols
 * (field names), vals [{ f, agg }], filter [{ f, keep: [values] | null }], subtotal, open { group id: false } }.
 */
export function pivotKit({ book: getBook, text, value, T, num }) {
  const sourceOf = (pv) => getBook().find((x) => x.name === pv.src) || null;
  const aggName = (a) => T((AGG.find((x) => x[0] === a) || AGG[0])[1]);
  // the block's header row names its fields: words, or numbers when every value of the column is one
  function fields(pv) {
    const s = sourceOf(pv),
      a = pv.area,
      out = [];
    if (!s) return out;
    for (let c = a.c; c <= a.c2; c++) {
      const name = String(text(s, a.r, c) || '').trim();
      if (!name) continue;
      let n = 0,
        any = 0;
      for (let r = a.r + 1; r <= a.r2; r++) {
        let v;
        try {
          v = value(s, r, c);
        } catch {
          v = '';
        }
        if (v !== '' && v != null) {
          any++;
          if (typeof v === 'number') n++;
        }
      }
      // a column of dates is numbers too, but adding them up means nothing
      const st = styleIdAt(getBook(), s, a.r + 1, c),
        o = getBook().styles && getBook().styles[st],
        date = !!(o && o.numFmt && isDateFormat(o.numFmt));
      out.push({ c, name, num: any > 0 && n === any, date });
    }
    return out;
  }
  // a row's word in a column; a merged cell's word counts for every row it covers
  const keyAt = (s, r, c) => {
    const m = (s.merges || []).find((x) => r >= x.r && r <= x.r2 && c >= x.c && c <= x.c2);
    return text(s, m ? m.r : r, m ? m.c : c);
  };
  const numAt = (s, r, c) => {
    try {
      const v = value(s, r, c);
      return typeof v === 'number' ? v : null;
    } catch {
      return null;
    }
  };

  /** The pivot table pv as cells: { rows, sty, marks (cell classes), ids (row → group), widths }. */
  function build(pv) {
    const ids = {},
      s = sourceOf(pv),
      book = getBook();
    const F = s ? fields(pv) : [],
      fd = (n) => F.find((x) => x.name === n);
    const rowsF = pv.rows.filter(fd),
      colF = pv.cols.filter(fd)[0],
      vals = pv.vals.filter((v) => fd(v.f)),
      flt = pv.filter.filter((x) => fd(x.f));
    const out = [],
      sty = [],
      marks = {};
    const style = (o) => withStyle(book, 0, o);
    const put = (r, c, v, st) => {
      (out[r] || (out[r] = []))[c] = v;
      if (st != null) (sty[r] || (sty[r] = []))[c] = st;
    };
    let row = 0;
    const data = [];
    if (s)
      for (let r = pv.area.r + 1; r <= pv.area.r2; r++)
        if (flt.every((x) => !x.keep || x.keep.includes(keyAt(s, r, fd(x.f).c)))) data.push(r);
    // the filters on top: each field, and what it keeps
    flt.forEach((x) => {
      put(row, 0, x.f, style({ font: { color: '#7F7F7F' } }));
      put(row, 1, x.keep ? (x.keep.length === 1 ? x.keep[0] : T('{n} 项', { n: num(x.keep.length) })) : T('（全部）'));
      marks[row + ',1'] = 'pv-fl';
      row++;
    });
    if (flt.length) row++;
    if (!rowsF.length && !vals.length) {
      put(row, 0, T('请在右侧面板选择「分组依据」与「汇总项」以生成汇总表。'), style({ font: { color: '#7F7F7F' } }));
    } else {
      const keysOf = (rs, f) => [...new Set(rs.map((r) => keyAt(s, r, fd(f).c)))];
      const colKeys = colF ? keysOf(data, colF) : [null];
      const vcols = [];
      for (const ck of colKeys) for (const v of vals) vcols.push({ ck, v });
      if (colF && colKeys.length > 1) for (const v of vals) vcols.push({ ck: undefined, v });
      // a value's number format: the source column's
      const fmtOf = (v) => {
        if (v.agg === 'count') return null;
        const st = styleIdAt(book, s, pv.area.r + 1, fd(v.f).c),
          o = book.styles && book.styles[st];
        return o && o.numFmt ? o.numFmt : null;
      };
      const agg = (rs, v) => {
        const c = fd(v.f).c;
        if (v.agg === 'count') return rs.filter((r) => keyAt(s, r, c) !== '').length;
        const xs = rs.map((r) => numAt(s, r, c)).filter((x) => x !== null);
        if (!xs.length) return null;
        if (v.agg === 'sum') return xs.reduce((a, b) => a + b, 0);
        if (v.agg === 'avg') return xs.reduce((a, b) => a + b, 0) / xs.length;
        return v.agg === 'max' ? Math.max(...xs) : Math.min(...xs);
      };
      const head = style({ ...HEAD, border: { b: LINE } }),
        foot = style({ ...HEAD, border: { t: LINE } });
      const numStyle = (base, v) => {
        const f = fmtOf(v);
        return f ? withStyle(book, base, { numFmt: f }) : base;
      };
      const cellsOf = (r, rs, base) =>
        vcols.forEach(({ ck, v }, i) => {
          const x = agg(ck == null ? rs : rs.filter((rr) => keyAt(s, rr, fd(colF).c) === ck), v);
          put(r, 1 + i, x == null ? '' : { n: x, fmt: '' }, numStyle(base, v));
        });
      if (colF) {
        put(row, 0, colF, head);
        colKeys.forEach((ck, k) =>
          vals.forEach((_, j) => put(row, 1 + k * vals.length + j, j ? '' : ck || T('（空白）'), head))
        );
        if (colKeys.length > 1)
          vals.forEach((_, j) => put(row, 1 + colKeys.length * vals.length + j, j ? '' : T('总计'), head));
        row++;
      }
      put(row, 0, rowsF.join(' / '), head);
      vcols.forEach(({ v }, i) => put(row, 1 + i, T('{agg}：{field}', { agg: aggName(v.agg), field: v.f }), head));
      row++;
      const bold = style({ font: { b: true } });
      // one group after another, each one's own groups under it, opened and closed with its box
      const walk = (rs, d, path) => {
        if (d >= rowsF.length) return;
        for (const key of keysOf(rs, rowsF[d])) {
          const sub = rs.filter((r) => keyAt(s, r, fd(rowsF[d]).c) === key),
            id = path + '\u0001' + key,
            more = d < rowsF.length - 1,
            open = more && pv.open[id] !== false;
          const base = more ? bold : 0;
          put(row, 0, key || T('（空白）'), withStyle(book, base, { indent: d * 2 + (rowsF.length > 1 ? 1 : 0) }));
          if (more) {
            marks[row + ',0'] = (open ? 'pv-o' : 'pv-c') + Math.min(d, 5);
            ids[row] = id;
          }
          if (!more || pv.subtotal || !open) cellsOf(row, sub, base);
          row++;
          if (open) walk(sub, d + 1, id);
        }
      };
      walk(data, 0, '');
      put(row, 0, T('总计'), foot);
      cellsOf(row, data, foot);
      for (let i = 0; i < vcols.length; i++) if (!out[row][1 + i]) put(row, 1 + i, '', foot);
    }
    for (let r = 0; r < out.length; r++) {
      out[r] = out[r] || [];
      for (let c = 0; c < out[r].length; c++) if (out[r][c] == null) out[r][c] = '';
    }
    const widths = { 0: 200 };
    for (let c = 1; c < 12; c++) widths[c] = 130;
    return { rows: out, sty, marks, ids, widths };
  }
  return { fields, keyAt, build, sourceOf };
}
