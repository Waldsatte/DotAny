// Quiet notes about what a cell may have wrong (note.js addCheck): an invisible space at either end of a text, a
// value that is not among its cell's choices, a total that stops short of the numbers right above it, one number
// typed into a column of formulas. A note shows when its cell is chosen, never while typing; its cell carries the
// corner mark. "忽略" / "保留" leave the cell alone for as long as it holds the same thing.
import { T, num } from '@dotany/web/i18n.js';
import { addCheck, drawMarks } from './note.js';
import { looksNumber, colName } from './sheet.js';
import { edgeSpace, trimEdges, sumGap, lonelyNumber, offList } from './checks.js';

const esc = (s) =>
  String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const isF = (x) => !!x && typeof x === 'object' && x.f != null;
const sig = (x) => (x == null ? '' : typeof x === 'object' ? JSON.stringify(x) : String(x));
// the corner marks are looked for in the rows in sight and this many on either side
const AROUND = 60;
const MAX_MARKS = 400;

/**
 * h: the window (main.js filesHost): book(), sheet(), raw(s, r, c), text(s, r, c), value(s, r, c) (throws),
 * apply(si, [{ r, c, now }]), grid(), stage(), readOnly(), frozenRows(s), visibleRows() → [first, last] file rows.
 */
export function setupHealth(h) {
  // what the person has said is fine: per sheet, cell 'r,c' → what it held then
  const fine = new WeakMap();
  const isFine = (s, r, c) => {
    const m = fine.get(s);
    return !!m && m.get(r + ',' + c) === sig(h.raw(s, r, c));
  };
  const keep = (s, r, c) => {
    let m = fine.get(s);
    if (!m) fine.set(s, (m = new Map()));
    m.set(r + ',' + c, sig(h.raw(s, r, c)));
  };
  const si = (s) => h.book().indexOf(s);
  const kindAt = (s) => (r, c) => {
    const x = h.raw(s, r, c);
    if (x == null || x === '') return 'empty';
    if (typeof x === 'string') return looksNumber(x) ? 'num' : 'other';
    if (x.f == null) return x.n != null ? 'num' : 'other';
    // a row's own formula (its total across) counts as its number; a subtotal of the same column does not
    if (new RegExp('SUBTOTAL\\(|SUM\\(\\$?' + colName(c) + '\\$?\\d', 'i').test(x.f)) return 'other';
    try {
      return typeof h.value(s, r, c) === 'number' ? 'num' : 'other';
    } catch {
      return 'other';
    }
  };
  // a row's own words, for saying which row: the first two texts left of column c
  const rowLabel = (s, r, c) => {
    const out = [];
    for (let k = 0; k < c && out.length < 2; k++) {
      const x = h.raw(s, r, k);
      if (typeof x === 'string' && x.trim() && !looksNumber(x)) out.push(x.trim());
    }
    return out.join(' · ');
  };
  // a formula elsewhere on the sheet that looks for the text without its spaces
  const lookupOf = (s, bare) => {
    const want = '"' + bare.replace(/"/g, '""') + '"';
    for (let r = 0; r < s.rows.length && r < 20000; r++) {
      const row = s.rows[r];
      if (!row) continue;
      for (let c = 0; c < row.length; c++) if (isF(row[c]) && row[c].f.includes(want)) return colName(c) + (r + 1);
    }
    return '';
  };

  function find(s, r, c) {
    if (!s || s.cmp || h.readOnly() || isFine(s, r, c)) return null;
    const x = h.raw(s, r, c);
    const i = si(s);
    if (i < 0 || x == null || x === '') return null;
    // an invisible space at either end
    const sp = typeof x === 'string' ? edgeSpace(x) : null;
    if (sp) {
      const col = [];
      for (let k = 0; k < s.rows.length; k++) {
        const y = h.raw(s, k, c);
        if (typeof y === 'string' && edgeSpace(y) && !isFine(s, k, c)) col.push(k);
      }
      const look = lookupOf(s, sp.bare);
      const marked = esc(x).replace(/^[ \u3000\t\u00a0]+|[ \u3000\t\u00a0]+$/g, '<i class="sp"></i>');
      return {
        title: T(
          sp.lead
            ? sp.wide
              ? '开头包含不可见的全角空格'
              : '开头包含多余空格'
            : sp.wide
              ? '末尾包含不可见的全角空格'
              : '末尾包含多余空格'
        ),
        html: look
          ? T('「{marked}」外观与「{bare}」相同，但查找与比对时不会匹配，导致 {look} 中的查找公式无法命中。', {
              marked,
              bare: esc(sp.bare),
              look: `<b>${look}</b>`,
            })
          : T('「{marked}」外观与「{bare}」相同，但查找与比对时不会匹配。', { marked, bare: esc(sp.bare) }),
        actions: [
          [
            col.length > 1 ? T('清除本列全部 {n} 处', { n: num(col.length) }) : T('清除首尾空格'),
            () =>
              h.apply(
                i,
                (col.length ? col : [r]).map((k) => ({ r: k, c, now: trimEdges(h.raw(s, k, c)) }))
              ),
          ],
          [T('忽略'), () => keep(s, r, c)],
        ],
      };
    }
    // a value that is not among the cell's choices
    if (!isF(x) && s.dv && s.dv.length) {
      const list = h.grid().listAt(r, c, s);
      const t = h.text(s, r, c);
      if (offList(list, t))
        return {
          title: T('超出下拉选项范围'),
          html: T('此单元格限定为 {list}；当前值为「{v}」。', {
            list: `<b>${list.map(esc).join(T('、'))}</b>`,
            v: esc(t),
          }),
          actions: [
            [T('改为「{v}」', { v: list[0] }), () => h.apply(i, [{ r, c, now: list[0] }])],
            [T('保留'), () => keep(s, r, c)],
          ],
        };
    }
    // a total that stops short of the numbers right above it
    if (isF(x)) {
      const g = sumGap(x.f, r, c, kindAt(s));
      if (!g || !g.vertical) return null;
      const [k] = g.missed[0];
      const label = rowLabel(s, k, c);
      return {
        title: T('求和范围可能遗漏相邻行'),
        html: T('{range} 未包含紧邻的第 {row} 行（{what}）。', {
          range: g.range,
          row: k + 1,
          what: `<b>${esc(label ? T('{a}　{b}', { a: label, b: h.text(s, k, c) }) : h.text(s, k, c))}</b>`,
        }),
        actions: [
          [T('改为 {range}', { range: g.fixRange }), () => h.apply(i, [{ r, c, now: { f: g.fix, fmt: x.fmt } }])],
          [T('忽略'), () => keep(s, r, c)],
        ],
      };
    }
    // one number typed into a column of formulas
    const n = typeof x === 'object' ? x.n : looksNumber(x) ? +x : null;
    if (typeof n === 'number' && r > h.frozenRows(s)) {
      const up = h.raw(s, r - 1, c),
        dn = h.raw(s, r + 1, c);
      const f = isF(up) && isF(dn) ? lonelyNumber(up.f, dn.f) : null;
      if (!f) return null;
      return {
        title: T('公式列中存在固定数值'),
        html: T('同列相邻单元格均为公式，此单元格为固定数值 {v}，相关数据变更时不会自动重算。', {
          v: `<b>${esc(h.text(s, r, c))}</b>`,
        }),
        actions: [
          [
            T('恢复为公式 {f}', { f }),
            () => h.apply(i, [{ r, c, now: { f, fmt: typeof x === 'object' ? x.fmt : undefined } }]),
          ],
          [T('忽略'), () => keep(s, r, c)],
        ],
      };
    }
    return null;
  }

  // the cells with a note near the rows in sight, found again after each change (the grid's version) or scroll
  let memo = null;
  function cells(s) {
    if (!s || s.cmp || h.readOnly()) return [];
    const [a, b] = h.visibleRows();
    const from = Math.max(0, a - AROUND),
      to = Math.min(s.rows.length - 1, b + AROUND);
    const key = [h.grid().version, from, to].join('|');
    if (memo && memo.s === s && memo.key === key) return memo.list;
    const list = [];
    for (let r = from; r <= to && list.length < MAX_MARKS; r++) {
      const row = s.rows[r];
      if (!row) continue;
      for (let c = 0; c < row.length; c++) {
        const x = row[c];
        if (x == null || x === '') continue;
        // only what a check could be about is looked at closely
        if (typeof x === 'string' ? edgeSpace(x) || (s.dv && s.dv.length) || looksNumber(x) : true)
          if (find(s, r, c)) list.push([r, c]);
      }
    }
    memo = { s, key, list };
    return list;
  }
  addCheck({ find, cells });

  // the marks follow the rows coming into sight
  let t = 0;
  h.stage().addEventListener(
    'scroll',
    () => {
      clearTimeout(t);
      t = setTimeout(drawMarks, 140);
    },
    { passive: true }
  );
}
