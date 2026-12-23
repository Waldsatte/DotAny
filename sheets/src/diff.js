// Two versions of a table, row against row: which rows are the same row (changed or not), which were added, which
// were taken away, and inside a row that is in both, which cells differ. Pure: it reads cells through the functions
// it is given, so it runs in Node as well as in the page.
//
// Rows are matched by a key column when the table has one (a column whose values are filled and unique in both
// versions, such as an order number or a name), otherwise by the longest run of identical rows (Myers' diff), with
// the rows left between two matches paired up by how many of their cells agree. So a row inserted near the top marks
// one added row, not every row under it as changed.
import { looksNumber, shiftFormula } from './sheet.js';

/** What a cell holds, as text that is equal for equal contents: a number typed as text equals the same number. */
export function cellKey(x) {
  if (x == null || x === '') return '';
  if (typeof x === 'string') return looksNumber(x) ? 'n:' + +x : 's:' + x;
  if (typeof x !== 'object') return 's:' + String(x);
  if (x.f != null) return 'f:' + String(x.f).replace(/^=/, '').trim();
  return x.n == null ? '' : 'n:' + x.n;
}
const isFormula = (x) => !!x && typeof x === 'object' && x.f != null;

// a row's cells as keys, without the empty cells at its end
function rowKeys(row) {
  if (!row) return [];
  const out = row.map(cellKey);
  while (out.length && out[out.length - 1] === '') out.pop();
  return out;
}
const sig = (keys) => keys.join('\u0001');

/** How alike two rows are: the share of their filled cells that hold the same thing in the same column (0..1). */
export function likeness(a, b) {
  const n = Math.max(a.length, b.length);
  let same = 0,
    filled = 0;
  for (let i = 0; i < n; i++) {
    const x = a[i] || '',
      y = b[i] || '';
    if (!x && !y) continue;
    filled++;
    if (x === y) same++;
  }
  return filled ? same / filled : 1;
}

/**
 * The column whose values identify a row in both versions, or -1. Rows `first..` are data (the rows above them are
 * headings). A key column is filled in nearly every data row, unique in each version, and shares most of its values
 * with the other version.
 */
export function keyColumn(oldKeys, newKeys, first = 0) {
  const a = oldKeys.slice(first),
    b = newKeys.slice(first);
  if (a.length < 3 || b.length < 3) return -1;
  const cols = Math.min(24, Math.max(...a.map((k) => k.length), ...b.map((k) => k.length), 0));
  const unique = (list, c) => {
    const seen = new Set();
    let filled = 0;
    for (const k of list) {
      const v = k[c] || '';
      if (!v) continue;
      if (seen.has(v)) return null;
      seen.add(v);
      filled++;
    }
    return filled >= list.length * 0.9 ? seen : null;
  };
  for (let c = 0; c < cols; c++) {
    const sa = unique(a, c);
    if (!sa) continue;
    const sb = unique(b, c);
    if (!sb) continue;
    let shared = 0;
    for (const v of sa) if (sb.has(v)) shared++;
    if (shared >= Math.min(sa.size, sb.size) * 0.5) return c;
  }
  return -1;
}

/**
 * Myers' difference of two lists of strings: [['=', i, j] | ['-', i] | ['+', j]] in order, or null when they differ
 * in more than `limit` places (the caller then pairs what is left by likeness).
 */
export function myers(a, b, limit = 2000) {
  const n = a.length,
    m = b.length,
    max = Math.min(n + m, limit),
    off = max + 1,
    v = new Int32Array(2 * max + 3),
    trace = [];
  v[off + 1] = 0;
  let found = -1;
  for (let d = 0; d <= max; d++) {
    // only the frontier this step can read: diagonals -d-1..d+1
    trace.push(v.slice(off - d - 1, off + d + 2));
    for (let k = -d; k <= d; k += 2) {
      let x = k === -d || (k !== d && v[off + k - 1] < v[off + k + 1]) ? v[off + k + 1] : v[off + k - 1] + 1;
      let y = x - k;
      while (x < n && y < m && a[x] === b[y]) {
        x++;
        y++;
      }
      v[off + k] = x;
      if (x >= n && y >= m) {
        found = d;
        break;
      }
    }
    if (found >= 0) break;
  }
  if (found < 0) return null;
  // walk back through the saved frontiers
  const ops = [];
  let x = n,
    y = m;
  for (let d = found; d > 0; d--) {
    const w = trace[d],
      at = (kk) => w[kk + d + 1],
      k = x - y;
    const prev = k === -d || (k !== d && at(k - 1) < at(k + 1)) ? k + 1 : k - 1;
    const px = at(prev),
      py = px - prev;
    while (x > px && y > py) ops.push(['=', --x, --y]);
    if (x === px) ops.push(['+', --y]);
    else ops.push(['-', --x]);
  }
  while (x > 0 && y > 0) ops.push(['=', --x, --y]);
  return ops.reverse();
}

// a run of rows taken out and rows put in between two matches: pairs of alike rows are one row changed
function pairRun(dels, adds, oldKeys, newKeys, out) {
  let i = 0,
    j = 0;
  const alike = (o, n) => likeness(oldKeys[o], newKeys[n]) >= 0.5;
  while (i < dels.length || j < adds.length) {
    if (i < dels.length && j < adds.length && alike(dels[i], adds[j])) {
      out.push({ k: 'pair', o: dels[i++], n: adds[j++] });
      continue;
    }
    // the row taken out matches a row put in further on: the rows before that one were added
    const later = i < dels.length && adds.slice(j + 1, j + 40).some((n) => alike(dels[i], n));
    if (j < adds.length && (later || i >= dels.length)) out.push({ k: 'add', n: adds[j++] });
    else out.push({ k: 'del', o: dels[i++] });
  }
}

/**
 * Which rows of the old version are which rows of the new one. oldRows/newRows: arrays of rows of raw cells. `first`:
 * the heading rows at the top, matched to each other in place. Answers [{ k: 'pair', o, n } | { k: 'add', n } |
 * { k: 'del', o }] in the order the rows are shown: the new version's order, each removed row after the row that was
 * above it.
 */
export function matchRows(oldRows, newRows, first = 0) {
  const oldKeys = oldRows.map(rowKeys),
    newKeys = newRows.map(rowKeys),
    out = [];
  const head = Math.min(first, oldKeys.length, newKeys.length);
  for (let r = 0; r < head; r++) out.push({ k: 'pair', o: r, n: r });
  for (let r = head; r < first && r < newKeys.length; r++) out.push({ k: 'add', n: r });
  for (let r = head; r < first && r < oldKeys.length; r++) out.push({ k: 'del', o: r });
  const from = Math.max(head, Math.min(first, Math.max(oldKeys.length, newKeys.length)));
  const kc = keyColumn(oldKeys, newKeys, from);
  if (kc >= 0) {
    // by the key: the same key is the same row, wherever it moved
    const at = new Map();
    for (let o = from; o < oldKeys.length; o++) if (oldKeys[o][kc]) at.set(oldKeys[o][kc], o);
    const taken = new Set(),
      pairs = new Map();
    for (let n = from; n < newKeys.length; n++) {
      const o = at.get(newKeys[n][kc]);
      if (o != null && !taken.has(o)) {
        taken.add(o);
        pairs.set(n, o);
      }
    }
    let p = from;
    const flush = (to) => {
      for (; p < to; p++) if (!taken.has(p)) out.push({ k: 'del', o: p });
    };
    // rows without a key (blank or new) in between are matched by likeness among themselves
    let dels = [],
      adds = [];
    for (let n = from; n < newKeys.length; n++) {
      const o = pairs.get(n);
      if (o == null) {
        adds.push(n);
        continue;
      }
      if (adds.length) {
        for (; p < o; p++) if (!taken.has(p)) dels.push(p);
        pairRun(dels, adds, oldKeys, newKeys, out);
        dels = [];
        adds = [];
      } else flush(o);
      out.push({ k: 'pair', o, n });
      p = Math.max(p, o + 1);
    }
    for (; p < oldKeys.length; p++) if (!taken.has(p)) dels.push(p);
    pairRun(dels, adds, oldKeys, newKeys, out);
    return out;
  }
  // without a key: identical rows anchor the match; what is between them is paired by likeness
  const a = oldKeys.slice(from).map(sig),
    b = newKeys.slice(from).map(sig);
  // the same rows at the start and the end need no search
  let s0 = 0;
  while (s0 < a.length && s0 < b.length && a[s0] === b[s0]) s0++;
  let e0 = 0;
  while (e0 < a.length - s0 && e0 < b.length - s0 && a[a.length - 1 - e0] === b[b.length - 1 - e0]) e0++;
  for (let i = 0; i < s0; i++) out.push({ k: 'pair', o: from + i, n: from + i });
  const ops = myers(a.slice(s0, a.length - e0), b.slice(s0, b.length - e0)) || [
    ...a.slice(s0, a.length - e0).map((_, i) => ['-', i]),
    ...b.slice(s0, b.length - e0).map((_, j) => ['+', j]),
  ];
  let dels = [],
    adds = [];
  const base = from + s0;
  for (const op of ops) {
    if (op[0] === '=') {
      pairRun(dels, adds, oldKeys, newKeys, out);
      dels = [];
      adds = [];
      out.push({ k: 'pair', o: base + op[1], n: base + op[2] });
    } else if (op[0] === '-') dels.push(base + op[1]);
    else adds.push(base + op[1]);
  }
  pairRun(dels, adds, oldKeys, newKeys, out);
  for (let i = 0; i < e0; i++) out.push({ k: 'pair', o: a.length - e0 + i + from, n: b.length - e0 + i + from });
  return out;
}

/**
 * The comparison of two versions of a sheet.
 *   old / now: { rows, value(r, c) → what the cell shows as a value (number, text, boolean), or undefined when it isn't
 *   known (a formula with no saved result), text(r, c) → the text the cell shows }
 *   first: heading rows (matched in place)
 * Answers { rows: [{ k: 'same' | 'chg' | 'add' | 'del', o, n }], cells: Map('i,c' → { k: 'chg' | 'calc', was }),
 * counts: { chg, calc, add, del }, cols } where i is the place in `rows` and `was` the old cell's text. A changed cell
 * holds something else; a 'calc' cell holds the same formula, whose result changed because what it reads changed.
 */
export function compareSheets(old, now, first = 0) {
  const order = matchRows(old.rows, now.rows, first);
  const rows = [],
    cells = new Map(),
    counts = { chg: 0, calc: 0, add: 0, del: 0 };
  let cols = 0;
  for (const r of now.rows) cols = Math.max(cols, rowKeys(r).length);
  for (const r of old.rows) cols = Math.max(cols, rowKeys(r).length);
  const same = (a, b) =>
    typeof a === 'number' && typeof b === 'number' ? Math.abs(a - b) <= 1e-9 * Math.max(1, Math.abs(a)) : a === b;
  for (const m of order) {
    const i = rows.length;
    if (m.k === 'add') {
      rows.push({ k: 'add', n: m.n });
      counts.add++;
      continue;
    }
    if (m.k === 'del') {
      rows.push({ k: 'del', o: m.o });
      counts.del++;
      continue;
    }
    const a = old.rows[m.o] || [],
      b = now.rows[m.n] || [];
    let changed = false;
    const n = Math.max(a.length, b.length);
    for (let c = 0; c < n; c++) {
      const x = a[c],
        y = b[c],
        kx = cellKey(x),
        ky = cellKey(y);
      // a formula that moved with its row (rows added or taken away above it) reads the same cells as before
      const moved =
        kx !== ky
        && isFormula(x)
        && isFormula(y)
        && m.n !== m.o
        && cellKey({ f: shiftFormula(x.f, m.n - m.o, 0) }) === ky;
      if (kx !== ky && !moved) {
        cells.set(i + ',' + c, { k: 'chg', was: old.text(m.o, c) });
        counts.chg++;
        changed = true;
      } else if (isFormula(y)) {
        const vx = old.value(m.o, c),
          vy = now.value(m.n, c);
        if (vx !== undefined && vy !== undefined && !same(vx, vy)) {
          cells.set(i + ',' + c, { k: 'calc', was: old.text(m.o, c) });
          counts.calc++;
        }
      }
    }
    rows.push({ k: changed ? 'chg' : 'same', o: m.o, n: m.n });
  }
  return { rows, cells, counts, cols };
}
