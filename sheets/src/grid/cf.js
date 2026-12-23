// Conditional formats as the grid draws them: data bars, colour scales, icon sets and highlight rules, worked out on
// the cells' values. A rule of a kind this code doesn't draw ('other') is kept in the file and draws nothing.
// Rules come first-to-last in priority order; the first rule that gives a cell a fill (or a font) is the one shown.

const within = (g, r, c) => r >= g.r && r <= g.r2 && c >= g.c && c <= g.c2;
const num = (x) => {
  if (typeof x === 'number') return x;
  if (typeof x === 'string' && /^\s*-?\d+(\.\d+)?([eE][-+]?\d+)?\s*$/.test(x)) return +x;
  return null;
};
// a rule's value as written in the file: a number, a quoted text, or (for anything else) nothing to compare with
const operand = (x) => {
  if (x == null || x === '') return null;
  const n = num(x);
  if (n != null) return n;
  const s = String(x);
  const q = /^"(.*)"$/s.exec(s);
  if (q) return q[1].replace(/""/g, '"');
  return /^[=$A-Za-z]/.test(s) && /[$!(]|\d$/.test(s) ? null : s;
};

const hexRgb = (h) => {
  const m = /^#?([0-9a-f]{6})$/i.exec(h || '');
  if (!m) return null;
  const n = parseInt(m[1], 16);
  return [n >> 16, (n >> 8) & 255, n & 255];
};
const rgbHex = (a) => '#' + a.map((v) => Math.round(v).toString(16).padStart(2, '0')).join('');
const mix = (a, b, t) => {
  const x = hexRgb(a),
    y = hexRgb(b);
  if (!x || !y) return a || b;
  return rgbHex(x.map((v, i) => v + (y[i] - v) * t));
};

/**
 * What every rule of a sheet needs from all of its cells (lowest, highest, sorted values, how often each occurs),
 * worked out once per change. `valueAt(r, c)` gives a cell's value or throws for an error.
 */
export function cfStats(s, valueAt) {
  const out = [];
  const lastRow = s.rows.length - 1;
  for (const rule of s.cf || []) {
    const nums = [],
      counts = new Map();
    if (rule.type !== 'other')
      for (const g of rule.ranges || []) {
        const r2 = Math.min(g.r2, lastRow);
        for (let r = g.r; r <= r2; r++) {
          const row = s.rows[r];
          if (!row) continue;
          const c2 = Math.min(g.c2, row.length - 1);
          for (let c = g.c; c <= c2; c++) {
            let v;
            try {
              v = valueAt(r, c);
            } catch {
              continue;
            }
            if (v === '' || v == null) continue;
            if (typeof v === 'number') nums.push(v);
            const k = typeof v === 'string' ? v.toLowerCase() : v;
            counts.set(k, (counts.get(k) || 0) + 1);
          }
        }
      }
    nums.sort((a, b) => a - b);
    const sum = nums.reduce((a, b) => a + b, 0);
    out.push({
      lo: nums.length ? nums[0] : 0,
      hi: nums.length ? nums[nums.length - 1] : 0,
      avg: nums.length ? sum / nums.length : 0,
      nums,
      counts,
    });
  }
  return out;
}

const OPS = {
  gt: 'gt',
  greaterThan: 'gt',
  lt: 'lt',
  lessThan: 'lt',
  ge: 'ge',
  gte: 'ge',
  greaterThanOrEqual: 'ge',
  le: 'le',
  lte: 'le',
  lessThanOrEqual: 'le',
  eq: 'eq',
  equal: 'eq',
  ne: 'ne',
  notEqual: 'ne',
  between: 'between',
  notBetween: 'notBetween',
  top: 'top',
  top10: 'top',
  bottom: 'bottom',
  contains: 'contains',
  containsText: 'contains',
  notContains: 'notContains',
  notContainsText: 'notContains',
  begins: 'begins',
  beginsWith: 'begins',
  ends: 'ends',
  endsWith: 'ends',
  dup: 'dup',
  duplicateValues: 'dup',
  uniq: 'uniq',
  uniqueValues: 'uniq',
  above: 'above',
  aboveAverage: 'above',
  below: 'below',
  belowAverage: 'below',
  blank: 'blank',
  containsBlanks: 'blank',
  notBlank: 'notBlank',
  notContainsBlanks: 'notBlank',
};
const cmp = (a, b) =>
  typeof a === 'number' && typeof b === 'number'
    ? a - b
    : String(a).localeCompare(String(b), undefined, { sensitivity: 'accent' });
// whether a highlight rule holds for value v (v may be '' for an empty cell)
function holds(rule, v, st) {
  const op = OPS[rule.op] || rule.op;
  const a = operand(rule.value),
    b = operand(rule.value2);
  const text = typeof v === 'string' ? v : String(v);
  switch (op) {
    case 'blank':
      return v === '' || (typeof v === 'string' && !v.trim());
    case 'notBlank':
      return !(v === '' || (typeof v === 'string' && !v.trim()));
  }
  if (v === '') return false;
  switch (op) {
    case 'gt':
      return a != null && typeof v === typeof a && cmp(v, a) > 0;
    case 'lt':
      return a != null && typeof v === typeof a && cmp(v, a) < 0;
    case 'ge':
      return a != null && typeof v === typeof a && cmp(v, a) >= 0;
    case 'le':
      return a != null && typeof v === typeof a && cmp(v, a) <= 0;
    case 'eq':
      return a != null && (typeof v === typeof a ? cmp(v, a) === 0 : false);
    case 'ne':
      return a == null || typeof v !== typeof a || cmp(v, a) !== 0;
    case 'between':
    case 'notBetween': {
      if (typeof v !== 'number' || typeof a !== 'number' || typeof b !== 'number') return false;
      const inside = v >= Math.min(a, b) && v <= Math.max(a, b);
      return op === 'between' ? inside : !inside;
    }
    case 'contains':
      return a != null && text.toLowerCase().includes(String(a).toLowerCase());
    case 'notContains':
      return a != null && !text.toLowerCase().includes(String(a).toLowerCase());
    case 'begins':
      return a != null && text.toLowerCase().startsWith(String(a).toLowerCase());
    case 'ends':
      return a != null && text.toLowerCase().endsWith(String(a).toLowerCase());
    case 'dup':
    case 'uniq': {
      const k = typeof v === 'string' ? v.toLowerCase() : v;
      const n = st.counts.get(k) || 0;
      return op === 'dup' ? n > 1 : n === 1;
    }
    case 'above':
      return typeof v === 'number' && v > st.avg;
    case 'below':
      return typeof v === 'number' && v < st.avg;
    case 'top':
    case 'bottom': {
      if (typeof v !== 'number' || !st.nums.length) return false;
      let k = typeof a === 'number' ? a : 10;
      if (rule.percent) k = Math.max(1, Math.floor((st.nums.length * k) / 100));
      k = Math.max(1, Math.min(st.nums.length, Math.floor(k)));
      return op === 'top' ? v >= st.nums[st.nums.length - k] : v <= st.nums[k - 1];
    }
  }
  return false;
}

const SCALE = ['#F8696B', '#FFEB84', '#63BE7B'];
/**
 * The conditional look of cell (r, c) with value v (a number, a text, '' for empty), from the sheet's rules and their
 * stats: { fill, font: { color, b, i, s, u }, bar: { pct, color }, icon: 'up'|'fl'|'dn' }, each only when a rule gives
 * it; null when no rule applies.
 */
export function cfLook(s, stats, r, c, v) {
  const rules = s.cf;
  if (!rules || !rules.length) return null;
  let out = null;
  for (let i = 0; i < rules.length; i++) {
    const rule = rules[i];
    if (rule.type === 'other' || !(rule.ranges || []).some((g) => within(g, r, c))) continue;
    const st = stats[i];
    if (!st) continue;
    if (rule.type === 'hi') {
      if ((out && (out.fill || out.font)) || !holds(rule, v, st)) continue;
      out = out || {};
      const sty = rule.style || {};
      if (sty.fill) out.fill = sty.fill;
      else if (!sty.font && rule.color) out.fill = mix(rule.color, '#FFFFFF', 0.7);
      if (sty.font) out.font = sty.font;
      if (sty.numFmt) out.numFmt = sty.numFmt;
      continue;
    }
    if (typeof v !== 'number') continue;
    const span = st.hi - st.lo,
      t = span ? (v - st.lo) / span : 0.5;
    if (rule.type === 'bar') {
      if (out && out.bar) continue;
      const lo = Math.min(0, st.lo),
        hi = Math.max(0, st.hi),
        pct = hi === lo ? 0 : ((v - lo) / (hi - lo)) * 100;
      out = out || {};
      out.bar = { pct: Math.max(4, Math.min(100, pct)), color: rule.color || '#638EC6' };
    } else if (rule.type === 'scale') {
      if (out && out.fill) continue;
      const cols = rule.colors && rule.colors.length >= 2 ? rule.colors : SCALE;
      out = out || {};
      out.fill =
        cols.length >= 3
          ? t < 0.5
            ? mix(cols[0], cols[1], t * 2)
            : mix(cols[1], cols[2], (t - 0.5) * 2)
          : mix(cols[0], cols[1], t);
    } else if (rule.type === 'icon') {
      if (out && out.icon) continue;
      const n = /^[45]/.test(String(rule.icons || '3')) ? +String(rule.icons)[0] : 3;
      const step = Math.min(n - 1, Math.floor(t * n - 1e-9));
      out = out || {};
      out.icon = step >= n - 1 ? 'up' : step <= 0 ? 'dn' : 'fl';
    }
  }
  return out;
}
