// What a sheet holds besides its cells' values, kept in step when rows and columns come and go or are reordered:
// styles, row heights and column widths, hidden and grouped rows and columns, merged cells, frozen panes, hyperlinks,
// data validation, conditional formats, notes, pictures, charts and shapes, and print settings. Each layer is an
// optional field of the sheet (see xlsx.js readXlsx). A layer that changed is marked with `touch`, and saving an XLSX
// writes the marked layers from here; the rest of the file stays as it was.
import { moveRefs } from './sheet.js';

/** Every layer name `touch` takes. */
export const LAYERS = [
  'sty', // cell styles (s.sty)
  'rows', // rowSty, rowH, rowHidden, rowLevel, rowCollapsed, defH
  'cols', // colSty, widths, colHidden, colLevel, colCollapsed
  'merges',
  'freeze',
  'grid',
  'tab',
  'hidden',
  'links',
  'dv',
  'cf',
  'notes',
  'objs',
  'print',
];

/**
 * Marks layer `layer` of sheet `s` as changed, so saving writes it (and the sheet) again. Call it after every change
 * to a layer; a change made without it is shown but not saved into an XLSX file.
 */
export function touch(s, layer) {
  if (!s.x) return;
  if (!s.x.layers) s.x.layers = new Set();
  s.x.layers.add(layer);
  s.x.touched = true;
}
/** Whether layer `layer` of sheet `s` was marked changed. */
export const touchedLayer = (s, layer) => !!(s.x && s.x.layers && s.x.layers.has(layer));

// ---------- copies (for undo) ----------
const copy = (x) => {
  if (x == null || typeof x !== 'object') return x;
  if (x instanceof Map) return new Map([...x].map(([k, v]) => [k, copy(v)]));
  if (x instanceof Set) return new Set(x);
  if (Array.isArray(x)) {
    const a = new Array(x.length);
    for (const k in x) a[k] = copy(x[k]);
    return a;
  }
  const o = {};
  for (const k of Object.keys(x)) o[k] = copy(x[k]);
  return o;
};
const FIELDS = [
  'sty',
  'rowSty',
  'colSty',
  'rowH',
  'defH',
  'rowHidden',
  'colHidden',
  'rowLevel',
  'colLevel',
  'rowCollapsed',
  'colCollapsed',
  'merges',
  'freeze',
  'grid',
  'tab',
  'hidden',
  'links',
  'dv',
  'cf',
  'notes',
  'objs',
  'print',
];
/** A deep copy of every layer of a sheet (widths aside, which the caller already keeps), for an undo step. */
export function snapLayers(s) {
  const o = {};
  for (const k of FIELDS) if (s[k] !== undefined) o[k] = copy(s[k]);
  if (s.x && s.x.colRaw) o.colRaw = copy(s.x.colRaw);
  return o;
}
/** Puts back the layers `snapLayers` took (a copy of them, so the same step can be undone and redone). */
export function restoreLayers(s, o) {
  for (const k of FIELDS) {
    if (o[k] !== undefined) s[k] = copy(o[k]);
    else delete s[k];
  }
  if (s.x && o.colRaw) s.x.colRaw = copy(o.colRaw);
}

// ---------- rows and columns coming and going ----------
// where index v goes when `by` rows (columns) are added at `at` (taken away when by < 0); null when it is taken away
const shiftIndex = (v, at, by) => {
  if (by > 0) return v >= at ? v + by : v;
  if (v >= at && v < at - by) return null;
  return v >= at - by ? v + by : v;
};
// a span lo..hi after the same: what is left of it, or null
const shiftSpan = (lo, hi, at, by) => {
  if (by > 0) return [lo >= at ? lo + by : lo, hi >= at ? hi + by : hi];
  const gone = -by,
    end = at + gone - 1;
  const nlo = lo < at ? lo : lo > end ? lo - gone : at,
    nhi = hi < at ? hi : hi > end ? hi - gone : at - 1;
  return nhi < nlo ? null : [nlo, nhi];
};
// a sparse array or object keyed by index, moved
function shiftKeyed(obj, at, by) {
  if (!obj) return obj;
  const arr = Array.isArray(obj);
  const out = arr ? [] : {};
  for (const k in obj) {
    const i = shiftIndex(+k, at, by);
    if (i != null) out[i] = obj[k];
  }
  return out;
}
const shiftSet = (set, at, by) => {
  if (!set) return set;
  const out = new Set();
  for (const v of set) {
    const i = shiftIndex(v, at, by);
    if (i != null) out.add(i);
  }
  return out;
};
const shiftCellMap = (map, isRow, at, by) => {
  if (!map) return map;
  const out = new Map();
  for (const [k, v] of map) {
    const [r, c] = k.split(',').map(Number);
    const nr = isRow ? shiftIndex(r, at, by) : r,
      nc = isRow ? c : shiftIndex(c, at, by);
    if (nr != null && nc != null) out.set(nr + ',' + nc, v);
  }
  return out;
};
// a box { r, c, r2, c2 } after rows or columns moved; null when it is gone
const shiftBox = (b, isRow, at, by) => {
  const sp = isRow ? shiftSpan(b.r, b.r2, at, by) : shiftSpan(b.c, b.c2, at, by);
  if (!sp) return null;
  return isRow ? { ...b, r: sp[0], r2: sp[1] } : { ...b, c: sp[0], c2: sp[1] };
};
const shiftRanges = (list, isRow, at, by) => (list || []).map((b) => shiftBox(b, isRow, at, by)).filter(Boolean);
// an anchor's corner { r, c, dx, dy }: a corner in rows taken away comes to rest where they were
const shiftCorner = (p, isRow, at, by) => {
  if (!p) return p;
  const k = isRow ? 'r' : 'c',
    d = isRow ? 'dy' : 'dx';
  const i = shiftIndex(p[k], at, by);
  if (i != null) return { ...p, [k]: i };
  return { ...p, [k]: at, [d]: 0 };
};
const refsIn = (f, name, here, isRow, at, by) => (f == null ? f : moveRefs(String(f), name, here, isRow, at, by));
function moveChart(chart, name, isRow, at, by) {
  if (!chart || !chart.series) return chart;
  return {
    ...chart,
    series: chart.series.map((sr) => ({
      ...sr,
      ref: refsIn(sr.ref, name, null, isRow, at, by),
      cat: refsIn(sr.cat, name, null, isRow, at, by),
      nameRef: refsIn(sr.nameRef, name, null, isRow, at, by),
    })),
  };
}

// one object's layers moved (used for a sheet and for the copies its items keep of how they were read)
function shiftItems(s, isRow, at, by, sameSheet, name) {
  const here = s.name;
  if (sameSheet) {
    if (s.merges)
      s.merges = s.merges.map((m) => shiftBox(m, isRow, at, by)).filter((m) => m && (m.r2 > m.r || m.c2 > m.c));
    if (s.links) s.links = shiftCellMap(s.links, isRow, at, by);
    if (s.notes) s.notes = shiftCellMap(s.notes, isRow, at, by);
  }
  if (s.links)
    for (const [k, l] of s.links)
      if (l && l.loc) {
        const loc = refsIn(l.loc, name, here, isRow, at, by);
        if (loc !== l.loc)
          s.links.set(k, {
            ...l,
            loc,
            _orig: l._orig && { ...l._orig, loc: refsIn(l._orig.loc, name, here, isRow, at, by) },
          });
      }
  const item = (o, isCf) => {
    const out = { ...o };
    if (sameSheet) out.ranges = shiftRanges(o.ranges, isRow, at, by);
    if (o.src != null) out.src = refsIn(o.src, name, here, isRow, at, by);
    if (isCf) {
      if (typeof o.value === 'string') out.value = refsIn(o.value, name, here, isRow, at, by);
      if (typeof o.value2 === 'string') out.value2 = refsIn(o.value2, name, here, isRow, at, by);
    }
    if (o._orig) out._orig = item(o._orig, isCf);
    return out;
  };
  if (s.dv) s.dv = s.dv.map((o) => item(o, false)).filter((o) => !o.ranges || o.ranges.length);
  if (s.cf) s.cf = s.cf.map((o) => item(o, true)).filter((o) => !o.ranges || o.ranges.length);
  if (s.objs)
    s.objs = s.objs.map((o) => {
      const one = (x) => {
        const out = { ...x };
        if (sameSheet && x.from) {
          out.from = shiftCorner(x.from, isRow, at, by);
          if (x.to) out.to = shiftCorner(x.to, isRow, at, by);
          // a group's own anchor, which the group is written back at
          if (x._gfrom) out._gfrom = shiftCorner(x._gfrom, isRow, at, by);
          if (x._gto) out._gto = shiftCorner(x._gto, isRow, at, by);
          // where it was read, moved alike: a `to` still matching it stretches over inserted rows as Excel's does
          if (x._place)
            out._place = {
              ...x._place,
              from: shiftCorner(x._place.from, isRow, at, by),
              to: x._place.to && shiftCorner(x._place.to, isRow, at, by),
            };
        }
        if (x.chart) out.chart = moveChart(x.chart, name, isRow, at, by);
        return out;
      };
      const out = one(o);
      if (o._orig) out._orig = one(o._orig);
      return out;
    });
}

/**
 * Moves every layer of sheet `s` for `by` rows (isRow) or columns added at index `at` (taken away when by < 0), as
 * inserting or deleting rows or columns does. `name` is the sheet whose rows moved (default `s` itself): for another
 * sheet only the references to `name` inside this sheet's validation lists, conditional formats, hyperlinks and chart
 * series move. What the saved file needs is looked after too (the moves the caller records in `s.x.moves` move the
 * file's own XML), so nothing has to be touched for a move alone.
 */
export function shiftLayers(s, isRow, at, by, name = s.name) {
  if (!by) return;
  const same = name === s.name;
  if (same) {
    if (isRow) {
      if (s.sty) {
        if (by > 0) s.sty.splice(at, 0, ...Array.from({ length: by }, () => []));
        else s.sty.splice(at, -by);
      }
      s.rowSty = shiftKeyed(s.rowSty, at, by);
      s.rowH = shiftKeyed(s.rowH, at, by);
      s.rowLevel = shiftKeyed(s.rowLevel, at, by);
      s.rowHidden = shiftSet(s.rowHidden, at, by);
      s.rowCollapsed = shiftSet(s.rowCollapsed, at, by);
    } else {
      if (s.sty)
        for (const row of s.sty) {
          if (!row || row.length <= at) continue;
          if (by > 0) row.splice(at, 0, ...new Array(by));
          else row.splice(at, -by);
        }
      s.colSty = shiftKeyed(s.colSty, at, by);
      s.colLevel = shiftKeyed(s.colLevel, at, by);
      s.colHidden = shiftSet(s.colHidden, at, by);
      s.colCollapsed = shiftSet(s.colCollapsed, at, by);
      if (s.x && s.x.colRaw) s.x.colRaw = shiftKeyed(s.x.colRaw, at, by);
    }
    if (s.freeze) {
      const k = isRow ? 'r' : 'c';
      const n = s.freeze[k];
      if (n && at < n) {
        const now = by > 0 ? n + by : n - Math.min(-by, n - at);
        if (now !== n) {
          s.freeze = { ...s.freeze, [k]: now };
          touch(s, 'freeze');
        }
      }
    }
    if (s.print && s.print.titleRows && isRow) {
      const sp = shiftSpan(s.print.titleRows[0], s.print.titleRows[1], at, by);
      s.print = { ...s.print, titleRows: sp };
    }
  }
  shiftItems(s, isRow, at, by, same, name);
}

// ---------- rows reordered (a sort written into the file) ----------
/**
 * Puts the layers of rows `first`… of sheet `s` in a new order, as a sort that is kept does: `order[i]` is the row
 * (counted in the whole sheet) that goes to place `first + i`. Cell styles, row styles, heights, hidden rows, outline
 * levels, hyperlinks and notes go with their rows; validation and conditional formats that cover single rows inside
 * the block go along when they can. Answers false, and changes nothing, when a merged cell spans more than one row of
 * the block and those rows don't stay together (the caller refuses the sort).
 */
export function permuteRows(s, order, first = 0) {
  const last = first + order.length - 1;
  const to = new Map();
  order.forEach((from, i) => to.set(from, first + i));
  const moves = (r) => r >= first && r <= last && to.get(r) !== r;
  for (const m of s.merges || []) {
    if (m.r2 < first || m.r > last || m.r === m.r2) continue;
    for (let r = Math.max(m.r, first); r <= Math.min(m.r2, last); r++) if (moves(r)) return false;
  }
  if (order.every((from, i) => from === first + i)) return true;
  const take = (list) => order.map((from) => (list ? list[from] : undefined));
  const put = (list, vals) => {
    vals.forEach((v, i) => {
      if (v === undefined) delete list[first + i];
      else list[first + i] = v;
    });
  };
  if (s.sty) {
    const v = take(s.sty).map((x) => x || []);
    v.forEach((row, i) => (s.sty[first + i] = row));
    touch(s, 'sty');
  }
  for (const k of ['rowSty', 'rowH', 'rowLevel'])
    if (s[k]) {
      const v = take(s[k]);
      put(s[k], v);
    }
  let rowsChanged = false;
  for (const k of ['rowHidden', 'rowCollapsed'])
    if (s[k] && s[k].size) {
      const out = new Set();
      for (const r of s[k]) out.add(to.has(r) ? to.get(r) : r);
      s[k] = out;
      rowsChanged = true;
    }
  if (
    ['rowSty', 'rowH', 'rowLevel'].some((k) => s[k] && Object.keys(s[k]).some((r) => to.has(+r) && to.get(+r) !== +r))
  )
    rowsChanged = true;
  if (rowsChanged) touch(s, 'rows');
  const moveMap = (key) => {
    const map = s[key];
    if (!map || !map.size) return;
    const out = new Map();
    let changed = false;
    for (const [k, v] of map) {
      const [r, c] = k.split(',').map(Number);
      const nr = to.has(r) ? to.get(r) : r;
      if (nr !== r) changed = true;
      out.set(nr + ',' + c, v);
    }
    s[key] = out;
    if (changed) touch(s, key);
  };
  moveMap('links');
  moveMap('notes');
  for (const key of ['dv', 'cf']) {
    if (!s[key]) continue;
    let changed = false;
    s[key] = s[key].map((o) => {
      if (!o.ranges || !o.ranges.some((b) => b.r === b.r2 && moves(b.r))) return o;
      changed = true;
      return {
        ...o,
        ranges: o.ranges.map((b) => (b.r === b.r2 && to.has(b.r) ? { ...b, r: to.get(b.r), r2: to.get(b.r) } : b)),
      };
    });
    if (changed) touch(s, key);
  }
  if (s.merges && s.merges.some((m) => m.r === m.r2 && moves(m.r))) {
    s.merges = s.merges.map((m) => (m.r === m.r2 && to.has(m.r) ? { ...m, r: to.get(m.r), r2: to.get(m.r) } : m));
    touch(s, 'merges');
  }
  return true;
}

// ---------- cells pushed aside within a box's rows or columns ----------
// a reference to a cell of the band moves with it: rows r.. of columns c..c2 move down by `by` (or up), or columns c..
// of rows r..r2 move right (or left). A reference into the cells taken away becomes #REF!
const REF =
  /((?:'(?:[^']|'')+'|[^\s!'"(),+\-*/&=<>:;]+)!)?(\$?)([A-Z]{1,3})(\$?)(\d+)(?::(\$?)([A-Z]{1,3})(\$?)(\d+))?(?![A-Za-z0-9_(])/g;
const colNo = (ref) => {
  let n = 0;
  for (const ch of ref) n = n * 26 + ch.charCodeAt(0) - 64;
  return n - 1;
};
const colName = (i) => {
  let s = '';
  i++;
  while (i > 0) {
    const m = (i - 1) % 26;
    s = String.fromCharCode(65 + m) + s;
    i = (i - m - 1) / 26;
  }
  return s;
};
/**
 * Formula `f` with its references to a band of cells on sheet `name` moved: `band` = { down: true|false, at, lo, hi, by }
 * moves rows at.. of columns lo..hi by `by` rows (down) or columns at.. of rows lo..hi by `by` columns. `here` is the
 * sheet a bare reference means. A range that is only partly in the band is left as it is (as Excel leaves it).
 */
export function bandRefs(f, name, here, band) {
  const { down, at, lo, hi, by } = band;
  const inBand = (r, c) => (down ? c >= lo && c <= hi && r >= at : r >= lo && r <= hi && c >= at);
  const gone = (r, c) => by < 0 && (down ? r < at - by : c < at - by);
  const one = (seg) =>
    seg.replace(REF, (all, sh, d1, c1, d2, r1, d3, c2, d4, r2) => {
      const target = sh ? sh.slice(0, -1).replace(/^'|'$/g, '').replace(/''/g, "'") : here;
      if (target == null || target.toLowerCase() !== String(name).toLowerCase()) return all;
      const a = { r: +r1 - 1, c: colNo(c1) },
        b = c2 ? { r: +r2 - 1, c: colNo(c2) } : null;
      const move = (p) => (down ? { r: p.r + by, c: p.c } : { r: p.r, c: p.c + by });
      const w = (p, dc, dr) => dc + colName(p.c) + dr + (p.r + 1);
      if (!b) {
        if (!inBand(a.r, a.c)) return all;
        if (gone(a.r, a.c)) return '#REF!';
        return (sh || '') + w(move(a), d1, d2);
      }
      const ia = inBand(a.r, a.c),
        ib = inBand(b.r, b.c);
      // the whole range inside the band (both corners, and its other span inside lo..hi) moves
      const across = down ? a.c >= lo && b.c <= hi : a.r >= lo && b.r <= hi;
      if (ia && ib && across) {
        if (gone(a.r, a.c) || gone(b.r, b.c)) return '#REF!';
        return (sh || '') + w(move(a), d1, d2) + ':' + w(move(b), d3, d4);
      }
      // a range that starts above the band and ends in it grows or shrinks with it
      if (!ia && ib && across && by > 0) return (sh || '') + w(a, d1, d2) + ':' + w(move(b), d3, d4);
      return all;
    });
  return String(f).replace(/("(?:[^"]|"")*")|([^"]+)/g, (all, q, rest) => (rest == null ? all : one(rest)));
}

// moves the cells of a band within one sheet: values, their XML, their styles, hyperlinks and notes
function moveBand(s, band, book) {
  const { down, at, lo, hi, by } = band;
  const H = s.rows.length;
  const get = (list, r, c) => (list && list[r] ? list[r][c] : undefined);
  const set = (list, r, c, v) => {
    if (!list) return;
    if (!list[r]) list[r] = [];
    if (v === undefined) {
      if (list[r].length > c) list[r][c] = undefined;
    } else list[r][c] = v;
  };
  const lists = [s.rows, s.x && s.x.src, s.sty].filter(Boolean);
  const cellAt = (r, c) => lists.map((l) => get(l, r, c));
  const putAt = (r, c, vals) => lists.forEach((l, i) => set(l, r, c, vals[i]));
  if (down) {
    const W = hi;
    for (let c = lo; c <= W; c++) {
      if (by > 0) {
        for (let r = H - 1; r >= at; r--) putAt(r + by, c, cellAt(r, c));
        for (let r = at; r < at + by; r++)
          putAt(
            r,
            c,
            lists.map((l) => (l === s.rows ? '' : undefined))
          );
      } else {
        const n = -by;
        for (let r = at; r < H; r++)
          putAt(r, c, r + n < H ? cellAt(r + n, c) : lists.map((l) => (l === s.rows ? '' : undefined)));
      }
    }
  } else {
    for (let r = lo; r <= Math.min(hi, H - 1); r++) {
      const width = Math.max(...lists.map((l) => (l[r] ? l[r].length : 0)));
      if (by > 0) {
        for (let c = width - 1; c >= at; c--) putAt(r, c + by, cellAt(r, c));
        for (let c = at; c < at + by; c++)
          putAt(
            r,
            c,
            lists.map((l) => (l === s.rows ? '' : undefined))
          );
      } else {
        const n = -by;
        for (let c = at; c < width; c++)
          putAt(r, c, c + n < width ? cellAt(r, c + n) : lists.map((l) => (l === s.rows ? '' : undefined)));
      }
    }
  }
  // a moved formula is written again from its (moved) text
  const fix = (sheet) => {
    for (let r = 0; r < sheet.rows.length; r++) {
      const row = sheet.rows[r];
      if (!row) continue;
      for (let c = 0; c < row.length; c++) {
        const x = row[c];
        if (x && typeof x === 'object' && x.f != null) {
          const f = bandRefs(x.f, s.name, sheet.name, band);
          if (f !== x.f || (sheet === s && (down ? c >= lo && c <= hi && r >= at : r >= lo && r <= hi && c >= at))) {
            row[c] = { ...x, f };
            if (sheet.x && sheet.x.src && sheet.x.src[r]) sheet.x.src[r][c] = undefined;
            if (sheet.x) sheet.x.touched = true;
          }
        }
      }
    }
  };
  for (const sheet of book || [s]) fix(sheet);
  const inBand = (r, c) => (down ? c >= lo && c <= hi && r >= at : r >= lo && r <= hi && c >= at);
  for (const key of ['links', 'notes']) {
    if (!s[key] || !s[key].size) continue;
    const out = new Map();
    let changed = false;
    for (const [k, v] of s[key]) {
      const [r, c] = k.split(',').map(Number);
      if (!inBand(r, c)) {
        out.set(k, v);
        continue;
      }
      changed = true;
      const nr = down ? r + by : r,
        nc = down ? c : c + by;
      if (by < 0 && (down ? r < at - by : c < at - by)) continue;
      out.set(nr + ',' + nc, v);
    }
    s[key] = out;
    if (changed) touch(s, key);
  }
  for (const key of ['dv', 'cf']) {
    if (!s[key]) continue;
    let changed = false;
    s[key] = s[key]
      .map((o) => {
        if (!o.ranges) return o;
        const ranges = o.ranges
          .map((b) => {
            const all =
              inBand(b.r, b.c) && inBand(b.r2, b.c2) && (down ? b.c >= lo && b.c2 <= hi : b.r >= lo && b.r2 <= hi);
            if (!all) return b;
            changed = true;
            if (by < 0 && (down ? b.r < at - by : b.c < at - by)) return null;
            return down ? { ...b, r: b.r + by, r2: b.r2 + by } : { ...b, c: b.c + by, c2: b.c2 + by };
          })
          .filter(Boolean);
        return { ...o, ranges };
      })
      .filter((o) => !o.ranges || o.ranges.length);
    if (changed) touch(s, key);
  }
  if (s.x) s.x.touched = true;
  touch(s, 'sty');
}
// a merged cell that sits across the edge of the band would be cut in two
function bandSplitsMerge(s, band) {
  const { down, at, lo, hi } = band;
  for (const m of s.merges || []) {
    if (down) {
      if (m.c2 < lo || m.c > hi || m.r2 < at) continue;
      if (m.c < lo || m.c2 > hi || m.r < at) return true;
    } else {
      if (m.r2 < lo || m.r > hi || m.c2 < at) continue;
      if (m.r < lo || m.r2 > hi || m.c < at) return true;
    }
  }
  return false;
}
function shiftMergesInBand(s, band) {
  const { down, at, lo, hi, by } = band;
  if (!s.merges || !s.merges.length) return;
  let changed = false;
  s.merges = s.merges
    .map((m) => {
      const inside = down ? m.c >= lo && m.c2 <= hi && m.r >= at : m.r >= lo && m.r2 <= hi && m.c >= at;
      if (!inside) return m;
      changed = true;
      if (by < 0 && (down ? m.r < at - by : m.c < at - by)) return null;
      return down ? { ...m, r: m.r + by, r2: m.r2 + by } : { ...m, c: m.c + by, c2: m.c2 + by };
    })
    .filter(Boolean);
  if (changed) touch(s, 'merges');
}
function bandMove(s, box, down, insert, book) {
  const by = insert
    ? down
      ? box.r2 - box.r + 1
      : box.c2 - box.c + 1
    : -(down ? box.r2 - box.r + 1 : box.c2 - box.c + 1);
  const band = down ? { down, at: box.r, lo: box.c, hi: box.c2, by } : { down, at: box.c, lo: box.r, hi: box.r2, by };
  if (bandSplitsMerge(s, band)) return false;
  moveBand(s, band, book);
  shiftMergesInBand(s, band);
  // charts of every sheet that show these cells follow them; the move is recorded with the sheet's row and column
  // moves, so saving moves what is kept as it was too (defined names, charts, pivot sources). Row and column moves
  // are numbered with whole numbers; this one goes after the last of them and before the next
  const sheets = book || [s];
  for (const t of sheets)
    if (t.objs)
      t.objs = t.objs.map((o) => {
        if (!o.chart) return o;
        const out = { ...o, chart: bandChart(o.chart, s.name, t.name, band) };
        if (o._orig && o._orig.chart) out._orig = { ...o._orig, chart: bandChart(o._orig.chart, s.name, t.name, band) };
        return out;
      });
  if (s.x) {
    let last = 0;
    for (const t of sheets) for (const m of (t.x && t.x.moves) || []) last = Math.max(last, m.seq || 0);
    s.x.moves = [...(s.x.moves || []), { band: { ...band }, seq: last + (Math.floor(last) + 1 - last) / 2 }];
    s.x.touched = true;
  }
  return true;
}
const bandChart = (chart, name, here, band) => ({
  ...chart,
  series: (chart.series || []).map((x) => {
    const y = { ...x };
    for (const k of ['ref', 'cat', 'nameRef']) if (y[k]) y[k] = bandRefs(y[k], name, here, band);
    return y;
  }),
});
/**
 * Insert cells, shift down: blank cells in box `{ r, c, r2, c2 }`, the cells under it in those columns pushed down. Values,
 * their XML and styles, hyperlinks, notes, merged cells, validation and conditional formats in those columns move;
 * formulas of every sheet in `book` (default: this one) that point at moved cells move with them. Answers false, and
 * changes nothing, when a merged cell lies across the edge of the cells that move.
 */
export const shiftCellsDown = (s, box, book) => bandMove(s, box, true, true, book);
/** Insert cells, shift right: as shiftCellsDown, the cells right of the box in its rows pushed right. */
export const shiftCellsRight = (s, box, book) => bandMove(s, box, false, true, book);
/** Delete cells, shift up: the box's cells taken away, the cells under them in those columns moved up. */
export const shiftCellsUp = (s, box, book) => bandMove(s, box, true, false, book);
/** Delete cells, shift left: the box's cells taken away, the cells right of them in its rows moved left. */
export const shiftCellsLeft = (s, box, book) => bandMove(s, box, false, false, book);
