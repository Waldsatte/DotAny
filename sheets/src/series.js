// Dragging the fill handle: what the cells after a run of seed cells hold. A run that is a series carries on (numbers,
// dates, weekday and month names, quarters, text ending in a number); anything else repeats. As in Excel, a single number
// is copied and a single date or name steps on; holding Ctrl while dragging turns that around.
// Cell values are the sheet model's: a string, or { n, fmt } (fmt 'date' for a date), or { f, … } for a formula, which
// this module leaves to the caller (it repeats, its references moved).
import { looksNumber, serial, epoch } from './sheet.js';

const LISTS = [
  ['星期一', '星期二', '星期三', '星期四', '星期五', '星期六', '星期日'],
  ['周一', '周二', '周三', '周四', '周五', '周六', '周日'],
  ['一月', '二月', '三月', '四月', '五月', '六月', '七月', '八月', '九月', '十月', '十一月', '十二月'],
  ['1月', '2月', '3月', '4月', '5月', '6月', '7月', '8月', '9月', '10月', '11月', '12月'],
  ['第一季度', '第二季度', '第三季度', '第四季度'],
  ['第1季度', '第2季度', '第3季度', '第4季度'],
  ['一季度', '二季度', '三季度', '四季度'],
  ['Q1', 'Q2', 'Q3', 'Q4'],
  [
    'January',
    'February',
    'March',
    'April',
    'May',
    'June',
    'July',
    'August',
    'September',
    'October',
    'November',
    'December',
  ],
  ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'],
  ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'],
  ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'],
  ['甲', '乙', '丙', '丁', '戊', '己', '庚', '辛', '壬', '癸'],
  ['子', '丑', '寅', '卯', '辰', '巳', '午', '未', '申', '酉', '戌', '亥'],
];
const LOWER = LISTS.map((l) => l.map((w) => w.toLowerCase()));
// a word written all in capitals or all in small letters keeps that way of writing
const caseLike = (seed) =>
  seed === seed.toUpperCase() && seed !== seed.toLowerCase()
    ? (w) => w.toUpperCase()
    : seed === seed.toLowerCase() && seed !== seed.toUpperCase()
      ? (w) => w.toLowerCase()
      : (w) => w;

const pad2 = (n) => String(n).padStart(2, '0');
const dayOf = (n) => {
  const d = new Date(Math.round((n - epoch.base) * 86400000));
  return { y: d.getUTCFullYear(), m: d.getUTCMonth() + 1, d: d.getUTCDate() };
};
// the same day of the month `k` months on (the 31st turns into the month's last day)
function addMonths(n, k) {
  const p = dayOf(n),
    whole = Math.floor(n);
  const m0 = p.m - 1 + k,
    y = p.y + Math.floor(m0 / 12),
    m = (((m0 % 12) + 12) % 12) + 1;
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return serial(y, m, Math.min(p.d, last)) + (n - whole);
}

function kindOf(x) {
  if (x == null || x === '') return { k: 'blank' };
  if (typeof x === 'object') {
    if (x.f != null) return { k: 'formula' };
    if (typeof x.n === 'number') return { k: x.fmt === 'date' ? 'date' : 'num', v: x.n, fmt: x.fmt };
    return { k: 'other' };
  }
  const s = String(x);
  if (looksNumber(s)) return { k: 'snum', v: +s, dec: (s.split('.')[1] || '').length };
  const iso = /^(\d{4})([-/])(\d{1,2})\2(\d{1,2})$/.exec(s);
  if (iso) return { k: 'sdate', v: serial(+iso[1], +iso[3], +iso[4]), sep: iso[2], wide: iso[3].length === 2 };
  const low = s.toLowerCase();
  for (let i = 0; i < LISTS.length; i++) {
    const at = LOWER[i].indexOf(low);
    if (at >= 0) return { k: 'list', list: i, v: at, write: caseLike(s) };
  }
  const m = /^(.*?)(\d+)(\D*)$/.exec(s);
  if (m && m[2].length <= 15)
    return { k: 'tnum', pre: m[1], v: +m[2], post: m[3], width: m[2][0] === '0' ? m[2].length : 0 };
  return { k: 'text' };
}

// the straight line through the seeds (least squares), as Excel's linear trend: value at place i (0 = the first seed)
function line(vals) {
  const n = vals.length,
    mx = (n - 1) / 2,
    my = vals.reduce((a, b) => a + b, 0) / n;
  let sxy = 0,
    sxx = 0;
  vals.forEach((v, i) => {
    sxy += (i - mx) * (v - my);
    sxx += (i - mx) * (i - mx);
  });
  const b = sxx ? sxy / sxx : 0;
  return (i) => +(my + b * (i - mx)).toFixed(10);
}
// the step between neighbours when every step is the same, else null
function evenStep(vals) {
  const st = vals[1] - vals[0];
  for (let i = 2; i < vals.length; i++) if (Math.abs(vals[i] - vals[i - 1] - st) > 1e-9) return null;
  return st;
}

/**
 * What goes after the seed values `seeds` (in fill order): a function of i (0 for the first cell after the seeds)
 * answering the value, or null when the seeds simply repeat (the caller repeats them, a formula with its references
 * moved). `ctrl`: Ctrl was held while dragging.
 */
export function seriesOf(seeds, ctrl = false) {
  if (!seeds.length) return null;
  const kinds = seeds.map(kindOf),
    k = kinds[0].k;
  if (!kinds.every((x) => x.k === k)) return null;
  const n = seeds.length,
    vals = kinds.map((x) => x.v);
  if (k === 'num' || k === 'snum') {
    if (n === 1 && !ctrl) return null;
    const at =
      n === 1
        ? (i) => vals[0] + i + 1
        : (
            (f) => (i) =>
              f(n + i)
          )(line(vals));
    if (k === 'num') return (i) => ({ n: at(i), fmt: kinds[0].fmt || '' });
    const dec = Math.max(...kinds.map((x) => x.dec));
    return (i) => {
      const v = at(i);
      return dec ? v.toFixed(dec) : String(+v.toFixed(10));
    };
  }
  if (k === 'date' || k === 'sdate') {
    if (n === 1 && ctrl) return null;
    let at;
    if (n === 1) at = (i) => vals[0] + i + 1;
    else {
      const parts = vals.map(dayOf),
        sameDay = parts.every((p) => p.d === parts[0].d),
        months = parts.map((p) => p.y * 12 + p.m),
        mStep = evenStep(months);
      if (sameDay && mStep) at = (i) => addMonths(vals[n - 1], mStep * (i + 1));
      else {
        const st = evenStep(vals);
        at =
          st != null
            ? (i) => vals[n - 1] + st * (i + 1)
            : (
                (f) => (i) =>
                  f(n + i)
              )(line(vals));
      }
    }
    if (k === 'date') return (i) => ({ n: at(i), fmt: 'date' });
    const { sep, wide } = kinds[0];
    return (i) => {
      const p = dayOf(at(i));
      return [p.y, wide ? pad2(p.m) : p.m, wide ? pad2(p.d) : p.d].join(sep);
    };
  }
  if (k === 'list') {
    if (n === 1 && ctrl) return null;
    const list = kinds[0].list;
    if (!kinds.every((x) => x.list === list)) return null;
    const len = LISTS[list].length,
      st = n === 1 ? 1 : (evenStep(vals) ?? 1) || 1,
      write = kinds[n - 1].write;
    return (i) => write(LISTS[list][(((vals[n - 1] + st * (i + 1)) % len) + len) % len]);
  }
  if (k === 'tnum') {
    if (n === 1 && ctrl) return null;
    const { pre, post, width } = kinds[0];
    if (!kinds.every((x) => x.pre === pre && x.post === post)) return null;
    const st = n === 1 ? 1 : (evenStep(vals) ?? 1);
    return (i) => {
      const v = Math.max(0, vals[n - 1] + st * (i + 1));
      return pre + (width ? String(v).padStart(width, '0') : String(v)) + post;
    };
  }
  return null;
}
