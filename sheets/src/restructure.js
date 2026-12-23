// Rows and columns put in and taken out of one sheet: its cells, their XML, a text table's raw lines, column widths, and
// (when asked) the look of the row or column beside them for the new ones, as Excel's "format same as above".
// Everything else that moves (the layers, formulas of every sheet, the record that saving uses for names and charts) is
// done by `moveAll(name, isRow, at, by)` and `note(s, isRow, at, by)`, which the caller lends.
import { touch } from './layers.js';
import { renameRefs } from './clip.js';

/** Rows at…: `by` > 0 puts in that many empty rows, `by` < 0 takes |by| rows out. `look`: the row whose look new rows
 *  take (counted before the change), or null. */
export function changeRows(s, at, by, { moveAll, note, look = null } = {}) {
  if (at < s.rows.length || by < 0) {
    if (by > 0) {
      s.rows.splice(at, 0, ...Array.from({ length: by }, () => []));
      if (s.raw) s.raw.splice(at, 0, ...new Array(by));
      if (s.x) {
        s.x.src.splice(at, 0, ...Array.from({ length: by }, () => []));
        s.x.rowAttr.splice(at, 0, ...new Array(by));
      }
    } else {
      s.rows.splice(at, -by);
      if (s.raw) s.raw.splice(at, -by);
      if (s.x) {
        s.x.src.splice(at, -by);
        s.x.rowAttr.splice(at, -by);
      }
    }
  }
  if (note) note(s, true, at, by);
  if (moveAll) moveAll(s.name, true, at, by);
  if (by > 0 && look != null && look >= 0) {
    const from = look < at ? look : look + by;
    const st = s.sty && s.sty[from];
    if (st && st.some((x) => x != null)) {
      for (let i = 0; i < by; i++) s.sty[at + i] = st.slice();
      touch(s, 'sty');
    }
    const rs = s.rowSty && s.rowSty[from],
      rh = s.rowH && s.rowH[from];
    if (rs != null || rh != null) {
      for (let i = 0; i < by; i++) {
        if (rs != null) s.rowSty[at + i] = rs;
        if (rh != null) s.rowH[at + i] = rh;
      }
      touch(s, 'rows');
    }
  }
}

/** Columns at…, as changeRows. `look`: the column whose look (cell styles, column style, width) new columns take. */
export function changeCols(s, at, by, { moveAll, note, look = null } = {}) {
  const cut = (arr, v) => {
    if (!arr || arr.length <= at) return;
    if (by > 0) arr.splice(at, 0, ...new Array(by).fill(v));
    else arr.splice(at, -by);
  };
  s.rows.forEach((row, i) => {
    cut(row, '');
    if (s.raw && s.raw[i]) {
      cut(s.raw[i].orig, '');
      cut(s.raw[i].q, undefined);
    }
  });
  if (s.x) s.x.src.forEach((row) => cut(row, undefined));
  const shift = (m) => {
    const w = {};
    for (const k in m || {}) {
      const i = +k;
      if (by > 0) w[i >= at ? i + by : i] = m[k];
      else if (i < at) w[i] = m[k];
      else if (i >= at - by) w[i + by] = m[k];
    }
    return w;
  };
  s.widths = shift(s.widths);
  // guessed widths (s.autoW) move with their columns so the writer keeps telling them apart
  if (s.autoW) s.autoW = shift(s.autoW);
  if (note) note(s, false, at, by);
  if (moveAll) moveAll(s.name, false, at, by);
  if (by > 0 && look != null && look >= 0) {
    const from = look < at ? look : look + by;
    let any = false;
    (s.sty || []).forEach((row) => {
      if (row && row[from] != null) {
        for (let i = 0; i < by; i++) row[at + i] = row[from];
        any = true;
      }
    });
    if (any) touch(s, 'sty');
    if (s.widths[from] != null) for (let i = 0; i < by; i++) s.widths[at + i] = s.widths[from];
    if (s.autoW && s.autoW[from] != null) for (let i = 0; i < by; i++) s.autoW[at + i] = s.autoW[from];
    if (s.colSty && s.colSty[from] != null) for (let i = 0; i < by; i++) s.colSty[at + i] = s.colSty[from];
  }
  touch(s, 'cols');
}

/** Sheet `s` renamed to `to`: formulas of every sheet (through `setCell(t, r, c, cell)` so they are written again), chart
 *  series, lists taken from a range and rule formulas point at the new name. `s.x.name0` keeps the name the file has,
 *  for saving (xlsx.js rewrites the workbook, names, kept charts, pivot sources and every sheet's formulas from it). */
export function renameSheet(book, s, to, setCell) {
  const from = s.name;
  const re = (f) => renameRefs('=' + String(f).replace(/^=/, ''), from, to).slice(1);
  for (const t of book) {
    t.rows.forEach((row, r) =>
      (row || []).forEach((x, c) => {
        if (x && typeof x === 'object' && x.f != null) {
          const f = renameRefs(x.f, from, to);
          if (f !== x.f) setCell(t, r, c, { ...x, f });
        }
      })
    );
    let charts = false;
    for (const o of t.objs || []) {
      const ch = o.chart;
      if (!ch || !ch.series) continue;
      for (const se of ch.series)
        for (const k of ['ref', 'cat', 'nameRef'])
          if (typeof se[k] === 'string') {
            const v = renameRefs(se[k], from, to);
            if (v !== se[k]) {
              se[k] = v;
              charts = true;
            }
          }
    }
    if (charts) touch(t, 'objs');
    for (const o of t.dv || []) if (typeof o.src === 'string') o.src = re(o.src);
    for (const o of t.cf || []) {
      // text rules hold words, top/bottom a count: only cell-value and expression rules hold formulas
      if (
        o.type !== 'hi'
        || ['text', 'notText', 'begins', 'ends', 'top', 'bottom', 'dup', 'unique', 'above', 'below'].includes(o.op)
      )
        continue;
      for (const k of ['value', 'value2']) if (typeof o[k] === 'string') o[k] = re(o[k]);
    }
  }
  if (s.x && s.x.name0 == null) s.x.name0 = from;
  s.name = to;
}
