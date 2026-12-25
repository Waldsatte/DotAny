// The table on screen: rows of different heights, hidden rows and columns, frozen panes, and each cell drawn with its
// file's look (font, colours, borders, alignment, number format, merged cells, conditional formats, comments, links).
// Only what is on screen is built, so a million rows scroll like ten: row offsets are prefix sums (geometry.js), found
// by binary search.
//
// Layout (inside the scrolling stage): the head (sticky at the top) holds the column letters and the frozen rows; the
// body holds every other row. A row is `.sh-row` at its offset, with its number (`.sh-no`, sticky at the left), the
// frozen columns' cells in `.sh-lock` (sticky right of the numbers) and the other cells. "Display rows" (d) are rows as
// shown, after filtering and sorting; `fileRow(d)` is the row in the file. Merged cells, objects and borders are drawn
// only when no filter or sort changes the order (then a display row is its file row).
import { el, icon, reduce } from '@dotany/web/shared.js';
import { T, lang, date as dateText } from '@dotany/web/i18n.js';
import { os } from '@dotany/web/keys.js';
import { colName, formatNumber, FormulaError } from '../sheet.js';
import { formatValue, general } from '../numfmt.js';
import { styleIdAt } from '../style.js';
import { axis } from './geometry.js';
import {
  lum,
  fontOf,
  needsHeavier,
  baseFont,
  fontString,
  textWidth,
  lineCount,
  edge,
  borderValue,
  BASE_PX,
} from './look.js';
import { cfStats, cfLook } from './cf.js';
import { chartSvg } from './chart.js';
import { hooks } from '../hooks.js';

/** What an error code means, for the tip beside a cell that shows it. */
export const ERR = {
  '#DIV/0!': '除数为零。',
  '#NAME?': '公式包含无法识别的函数名或定义名称。',
  '#VALUE!': '参数类型不匹配（例如将文本直接用于算术运算）。',
  '#REF!': '引用的单元格已被删除。',
  '#N/A': '查找函数未找到匹配值。',
  '#NUM!': '数值无效，或结果超出可表示的范围。',
  '#NULL!': '指定的两个区域无交集单元格。',
};

const hasKeys = (x) => {
  if (!x) return false;
  if (x instanceof Map || x instanceof Set) return x.size > 0;
  for (const _ in x) return true;
  return false;
};
const each = (x, fn) => {
  if (!x) return;
  if (Array.isArray(x)) x.forEach((v, i) => fn(v, i));
  else if (x instanceof Map) x.forEach((v, k) => fn(v, +k));
  else for (const k in x) fn(x[k], +k);
};
const keyOf = (r, c) => r + ',' + c;

/**
 * The grid. `ctx` gives it the page's parts and the workbook:
 *   stage, gridEl, headEl, lettersEl, frozenEl, bodyEl, rowsEl: the elements (main.js builds them)
 *   NO, LH, RH: the row numbers' width, the letters' height, a row's height (px)
 *   sheet(), book(), opened(), fileRow(d), displayCount(), frozenRows(s), hasView(s), view(s), shownCols(s),
 *   widthOf(c), cellRaw(s, r, c), valueOf(s, r, c) (throws for an error), headerRow(s)
 *   unhide(isRow, from, to), follow(link, r, c), pick(r, c, value), selection() -> { r1, r2, c1, c2, one, r, c }
 *   openPop(btn, items, pick)
 *   boldFonts(): bold words in a font of their own are being drawn, so which fonts have a bold is wanted (heavier.js)
 */
export function createGrid(ctx) {
  const { stage, gridEl, headEl, lettersEl, frozenEl, bodyEl, rowsEl, NO, LH, RH } = ctx;
  const rows = axis(RH);
  let colXs = [NO],
    fc = 0,
    fw = 0,
    fr = 0,
    frozenH = 0,
    version = 0,
    built = -1,
    cfFor = null,
    cfData = null,
    mergeFor = null,
    mergeIdx = null,
    mergeVer = -1,
    mergeN = 0,
    cfVer = -1,
    autoFor = null,
    autoH = new Map(),
    styleCache = null;

  const styles = () => {
    const b = ctx.book();
    return (b && b.styles) || [];
  };
  const base = () => {
    const list = styles();
    if (!styleCache || styleCache.list !== list || styleCache.n !== list.length)
      styleCache = { list, n: list.length, base: baseFont(list), fonts: new Map() };
    return styleCache;
  };
  /** The style object of a cell (null when the workbook has no styles). */
  const styleOf = (s, r, c) => {
    const list = styles();
    if (!list.length) return null;
    return list[styleIdAt(ctx.book(), s, r, c)] || list[0] || null;
  };

  // ---------- merges: which merged range a cell is in (only while rows are in file order) ----------
  function merges(s) {
    if (!s.merges || !s.merges.length || ctx.hasView(s)) return null;
    if (mergeFor !== s || mergeVer !== version || mergeN !== s.merges.length) {
      mergeFor = s;
      mergeVer = version;
      mergeN = s.merges.length;
      mergeIdx = new Map();
      for (const m of s.merges)
        for (let r = m.r; r <= m.r2; r++) {
          let list = mergeIdx.get(r);
          if (!list) mergeIdx.set(r, (list = []));
          list.push(m);
        }
    }
    return mergeIdx;
  }
  /** The merged range cell (r, c) is part of, or null. */
  function mergeAt(s, r, c) {
    const idx = merges(s);
    if (!idx) return null;
    const list = idx.get(r);
    if (list) for (const m of list) if (c >= m.c && c <= m.c2) return m;
    return null;
  }
  /** A selection box { r1, r2, c1, c2 } grown until it holds every merged range it touches. */
  function snap(s, b) {
    const idx = merges(s);
    if (!idx) return b;
    // whole columns or whole rows stay as they are, as in Excel (a title merged across columns doesn't widen them)
    if (
      s === ctx.sheet()
      && ((b.r1 <= 0 && b.r2 >= ctx.displayCount() - 1) || (b.c1 <= 0 && b.c2 >= ctx.shownCols(s) - 1))
    )
      return b;
    let { r1, r2, c1, c2 } = b,
      grown = true;
    while (grown) {
      grown = false;
      for (let r = r1; r <= r2; r++) {
        const list = idx.get(r);
        if (list)
          for (const m of list) {
            if (m.c2 < c1 || m.c > c2) continue;
            if (m.r < r1 || m.r2 > r2 || m.c < c1 || m.c2 > c2) {
              r1 = Math.min(r1, m.r);
              r2 = Math.max(r2, m.r2);
              c1 = Math.min(c1, m.c);
              c2 = Math.max(c2, m.c2);
              grown = true;
            }
          }
      }
    }
    return { r1, r2, c1, c2 };
  }

  // ---------- what a cell shows ----------
  const locale = () => (/^zh/.test(lang) ? 'zh' : 'en');
  /**
   * A cell's shown value: { text, kind: 'text'|'num'|'bool'|'err'|'', color, v } — `text` as its number format shows
   * it, `color` from a format's [Red], `v` the value (or the error code).
   */
  function shown(s, r, c, st = styleOf(s, r, c)) {
    const x = ctx.cellRaw(s, r, c);
    if (x == null || x === '') return { text: '', kind: '', color: null, v: '' };
    let v;
    try {
      v = ctx.valueOf(s, r, c);
    } catch (e) {
      const code = e.code || '#NAME?';
      return { text: code, kind: 'err', color: null, v: code };
    }
    const code = st && st.numFmt && !/^general$/i.test(st.numFmt) ? st.numFmt : null;
    if (typeof v === 'boolean') return { text: v ? 'TRUE' : 'FALSE', kind: 'bool', color: null, v };
    if (typeof v === 'number') {
      // a number written as text (a text table, or what someone typed) shows as it was written
      if (typeof x === 'string') return { text: x, kind: 'num', color: null, v };
      if (code) {
        const f = formatValue(v, code, { locale: locale() });
        return { text: f.text, kind: 'num', color: f.color, v };
      }
      if (x.fmt) return { text: formatNumber(v, x.fmt), kind: 'num', color: null, v };
      return { text: styles().length ? general(v) : formatNumber(v, ''), kind: 'num', color: null, v };
    }
    if (v === '') return { text: '', kind: '', color: null, v };
    if (code) {
      const f = formatValue(String(v), code, { locale: locale() });
      return { text: f.text, kind: 'text', color: f.color, v };
    }
    return { text: String(v), kind: 'text', color: null, v };
  }
  /** The text a cell shows, as its number format shows it (errors as their codes). */
  const displayText = (s, r, c) => shown(s, r, c).text;

  // ---------- conditional formats ----------
  function cfAt(s, r, c, v) {
    if (!s.cf || !s.cf.length) return null;
    if (cfFor !== s || cfVer !== version || !cfData) {
      cfFor = s;
      cfVer = version;
      cfData = cfStats(s, (rr, cc) => ctx.valueOf(s, rr, cc));
    }
    return cfLook(s, cfData, r, c, v);
  }

  // ---------- geometry ----------
  const colW = (c) => colXs[c + 1] - colXs[c];
  function measureCols() {
    const s = ctx.sheet(),
      n = ctx.shownCols(s),
      hid = s.colHidden;
    colXs = [NO];
    for (let i = 0; i < n; i++) colXs.push(colXs[i] + (hid && hid.has(i) ? 0 : ctx.widthOf(i)));
    fc = s.freeze && s.freeze.c ? Math.min(s.freeze.c, n) : 0;
    fw = colXs[fc] - NO;
    return colXs;
  }
  // rows that grow to fit wrapped or large text (rows with a height of their own keep it)
  function measureAuto(s) {
    const out = new Map();
    const list = styles();
    if (!list.length) return out;
    const b = base().base;
    const needs = [];
    const need = (id) => {
      if (needs[id] === undefined) {
        const st = list[id];
        needs[id] = !!(st && (st.wrap || st.rot || (st.font && st.font.sz && st.font.sz > b.sz * 1.15)));
      }
      return needs[id];
    };
    const fixed = (r) => s.rowH && s.rowH[r] != null;
    const visit = (r, c, id) => {
      const x = ctx.cellRaw(s, r, c);
      if (x == null || x === '' || mergeAt(s, r, c)) return;
      const st = list[id],
        f = fontOf(st, b);
      const text = shown(s, r, c, st).text;
      if (!text) return;
      let h;
      if (st.rot === 255) h = [...text].length * f.px * 1.15 + 12;
      else if (st.rot) {
        const a = ((st.rot <= 90 ? st.rot : st.rot - 90) * Math.PI) / 180;
        h = Math.abs(Math.sin(a)) * textWidth(text, fontString(f)) + Math.abs(Math.cos(a)) * f.px + 14;
      } else {
        const inner = colW(c) - 20 - (st.indent || 0) * 12;
        const lines = st.wrap ? lineCount(text, inner, fontString(f)) : String(text).split('\n').length;
        h = lines * f.px * (st.wrap ? 1.45 : 1.35) + (st.wrap ? 10 : 14);
      }
      h = Math.ceil(h);
      if (h > RH && h > (out.get(r) || 0)) out.set(r, Math.min(h, 1200));
    };
    each(s.sty, (row, r) => {
      if (!row || fixed(r) || (s.rowHidden && s.rowHidden.has(r))) return;
      each(row, (id, c) => {
        if (id != null && need(id)) visit(r, c, id);
      });
    });
    each(s.rowSty, (id, r) => {
      if (id == null || !need(id) || fixed(r)) return;
      const row = s.rows[r] || [];
      for (let c = 0; c < row.length; c++) if (!(s.sty && s.sty[r] && s.sty[r][c] != null)) visit(r, c, id);
    });
    each(s.colSty, (id, c) => {
      if (id == null || !need(id)) return;
      for (let r = 0; r < s.rows.length; r++) {
        if (fixed(r) || (s.sty && s.sty[r] && s.sty[r][c] != null) || (s.rowSty && s.rowSty[r] != null)) continue;
        visit(r, c, id);
      }
    });
    return out;
  }
  // a file's row heights keep their proportion to its default row, which is drawn as the family's 30 px row
  const scaleH = (s, h) => Math.max(0, Math.round((h * RH) / (s.defH || 20)));
  /** Work out where every row and column sits again (after a change, a resize, another sheet). */
  function measure() {
    const s = ctx.sheet();
    measureCols();
    if (autoFor !== s || built !== version) {
      autoFor = s;
      autoH = measureAuto(s);
    }
    built = version;
    fr = ctx.frozenRows(s);
    const n = ctx.displayCount();
    const even = !hasKeys(s.rowH) && !hasKeys(s.rowHidden) && !autoH.size;
    rows.set(
      n,
      (d) => {
        const r = ctx.fileRow(d);
        if (s.rowHidden && s.rowHidden.has(r)) return 0;
        const h = s.rowH && s.rowH[r];
        if (h != null) return scaleH(s, h);
        return autoH.get(r) || RH;
      },
      even ? RH : 0
    );
    frozenH = rows.start(fr);
    gridEl.classList.toggle('nogrid', s.grid === false);
    return colXs;
  }
  /** Something about the cells, styles or layers changed: every cache is worked out again on the next measure. */
  const invalidate = () => {
    version++;
  };
  const rowTop = (d) => rows.start(d);
  const rowHeight = (d) => rows.size(d);
  const colLeft = (c) => (c < colXs.length ? colXs[c] : colXs[colXs.length - 1] + (c - colXs.length + 1) * 104);
  const colWidth = (c) => (c + 1 < colXs.length ? colW(c) : 104);
  /** Body y of display row d (0 = the first row under the frozen ones). */
  const yOf = (d) => rows.start(d) - frozenH;
  /** The column at grid x (hidden columns skipped). */
  function colAt(x) {
    let lo = 0,
      hi = colXs.length - 2;
    if (hi < 0) return 0;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (colXs[mid] <= x) lo = mid;
      else hi = mid - 1;
    }
    while (lo < colXs.length - 2 && colW(lo) === 0) lo++;
    return lo;
  }
  /** The scrolling columns on screen [a, b], with a little to spare on each side. */
  function visibleCols(spare = 0) {
    const left = stage.scrollLeft + NO + fw,
      right = stage.scrollLeft + stage.clientWidth;
    let a = Math.max(fc, colAt(left)),
      b = colAt(right);
    a = Math.max(fc, a - spare);
    b = Math.min(colXs.length - 2, b + spare);
    return [a, Math.max(a, b)];
  }
  /** The display rows and columns on screen: { r1, r2, c1, c2 } (frozen ones not counted). */
  function visibleRange() {
    const top = stage.scrollTop,
      H = stage.clientHeight;
    const [c1, c2] = visibleCols();
    return {
      r1: Math.max(fr, rows.at(top + frozenH)),
      r2: Math.max(fr, rows.at(top + frozenH + H)),
      c1,
      c2,
    };
  }

  // ---------- one cell ----------
  // everything a cell needs to be drawn: its value shown, its style resolved, its conditional look
  function info(s, r, c) {
    const st = styleOf(s, r, c);
    let sh = shown(s, r, c, st);
    const k = s.cf && s.cf.length ? cfAt(s, r, c, sh.kind === 'err' ? '' : sh.v) : null;
    // a rule may give its cells a number format too
    if (k && k.numFmt) sh = shown(s, r, c, { ...st, numFmt: k.numFmt });
    return { st, sh, k };
  }
  // an empty neighbour that a long text may run over: nothing in it, no fill, no border
  function plain(s, r, c) {
    if (c < 0 || c >= colXs.length - 1) return false;
    const x = ctx.cellRaw(s, r, c);
    if (x != null && x !== '') return false;
    const st = styleOf(s, r, c);
    if (st && (st.fill || (st.border && (st.border.l || st.border.r)))) return false;
    return !mergeAt(s, r, c);
  }
  const H_ALIGN = {
    left: 'l',
    right: 'r',
    center: 'c',
    centerContinuous: 'c',
    fill: 'l',
    justify: 'j',
    distributed: 'j',
  };
  /**
   * The element of cell (r, c) at x (its left, in its row or lock) and width w; `span` = { h, top } for a merged cell
   * that covers more than its row. d is its display row.
   */
  function cellEl(s, d, r, c, x, w, span, paneEnd) {
    const { st, sh, k } = info(s, r, c);
    const e = el('span', 'sh-c');
    e.style.left = x + 'px';
    e.style.width = w + 'px';
    if (span) {
      e.style.top = span.top + 'px';
      e.style.height = span.h + 'px';
      e.style.bottom = 'auto';
    }
    const b = base(),
      look = k && k.font ? { ...st, font: { ...((st && st.font) || {}), ...k.font } } : st,
      f = st ? fontOf(look, b.base) : null;
    let text = sh.text;
    let h = st && st.h && H_ALIGN[st.h];
    if (!h)
      h =
        sh.kind === 'num'
          ? 'r'
          : sh.kind === 'bool' || sh.kind === 'err'
            ? 'c'
            : !st && ctx.headerRow(s, r) && shown(s, r + 1, c, null).kind === 'num'
              ? 'r'
              : 'l';
    const wrap = !!(st && (st.wrap || st.h === 'justify' || st.h === 'distributed'));
    const rot = st && st.rot ? st.rot : 0;
    if (h === 'r') e.classList.add('num');
    else if (h === 'c') e.classList.add('mid');
    else if (h === 'j') e.classList.add('just');
    if (sh.kind === 'num') e.classList.add('tab');
    if (sh.kind === 'err') e.classList.add('err');
    if (st && st.v === 'top') e.classList.add('vt');
    else if (st && st.v === 'bottom' && rowHeight(d) > RH) e.classList.add('vb');
    if (wrap) e.classList.add('wrap');
    if (st && st.indent) e.style[h === 'r' ? 'paddingRight' : 'paddingLeft'] = 10 + st.indent * 12 + 'px';
    // the font
    if (f) {
      if (f.px !== BASE_PX) e.style.fontSize = f.px + 'px';
      if (f.family) e.style.fontFamily = f.family;
      if (f.b) e.style.fontWeight = '700';
      if (f.b && f.family) ctx.boldFonts();
      if (needsHeavier(f, look.font?.name, sh.text)) e.classList.add('heavier');
      if (f.i) e.style.fontStyle = 'italic';
      const deco = [f.u && 'underline', f.s && 'line-through'].filter(Boolean).join(' ');
      if (deco) {
        e.style.textDecorationLine = deco;
        if (f.u === 'double' || f.u === 'doubleAccounting') e.style.textDecorationStyle = 'double';
      }
    }
    // colours: the file's, adapted to a dark page by styles.css
    // a plain white fill is the page itself in a light theme: left out, so it turns dark with the page
    let fill = (k && k.fill) || (st && st.fill) || null;
    if (typeof fill === 'string' && /^#?f{6}$/i.test(fill)) fill = null;
    const fc_ = sh.color || (f && f.color) || null;
    if (fill) {
      e.dataset.bg = '';
      e.style.setProperty('--bgc', fill);
      if (lum(fill) > 0.6) e.dataset.lt = '';
      else e.style.setProperty('--bgk', '78%');
    }
    if (fc_ && sh.kind !== 'err') {
      e.dataset.fc = '';
      e.style.setProperty('--fc', fc_);
      if (lum(fc_) < 0.45) e.style.setProperty('--fck', fill && lum(fill) > 0.6 ? '40%' : '30%');
      if (fill && lum(fc_) > 0.85 && lum(fill) < 0.5) e.classList.add('inv');
    }
    // borders: each edge drawn once, by the cell on its left or above it, the heavier of the two lines winning
    if (st || span) borders(s, e, r, c, st, span);
    // comments, conditional bars and icons
    if (s.notes && s.notes.has(keyOf(r, c))) e.classList.add('cm');
    // marks other modules put on cells: repeated values (panels), differences from another version (compare.js)
    const mk = (hooks.cellMark && hooks.cellMark(s, r, c)) || '',
      df = (hooks.diffMark && hooks.diffMark(s, r, c)) || '';
    if (mk) e.classList.add(mk);
    if (df) e.classList.add(df);
    // a number too wide for its cell shows as ###
    const inner = w - 20 - (st && st.indent ? st.indent * 12 : 0);
    const font = fontString(f || { px: BASE_PX });
    // an accounting format (a fill with * in it) puts its currency sign at the cell's left edge, the number at the right
    let acc = null;
    if (text && sh.kind === 'num' && st && st.numFmt && /(^|[^\\])\*/.test(st.numFmt)) {
      const m = /^\s*([^\d\s.,()-]+)\s*(.*?)\s*$/.exec(text);
      if (m && m[2]) acc = [m[1], m[2]];
    }
    if (text && sh.kind === 'num' && !wrap && !rot && text.length * (f ? f.px : BASE_PX) * 0.45 > inner) {
      const need = acc ? textWidth(acc[0] + ' ' + acc[1], font) : textWidth(text.trim(), font);
      // a number may use most of the cell's padding before it gives way to ###, as in a spreadsheet's narrow cells
      if (need > inner) {
        if (need <= inner + 14) e.classList.add('tight');
        else {
          text = '#'.repeat(Math.max(1, Math.floor((inner + 14) / textWidth('#', font))));
          acc = null;
          e.classList.add('tight');
        }
      }
    }
    // a text longer than its cell runs over the empty cells beside it
    let over = null;
    if (
      text
      && sh.kind === 'text'
      && !wrap
      && !rot
      && !span
      && text.indexOf('\n') < 0
      && text.length * (f ? f.px : BASE_PX) > inner
    ) {
      const need = textWidth(text, font) + 20;
      if (need > w) {
        let left = 0,
          right = 0;
        const end = paneEnd;
        if (h === 'l' || h === 'c') {
          let k2 = c + 1;
          const goal = h === 'c' ? (need - w) / 2 : need - w;
          while (right < goal && k2 < end && plain(s, r, k2)) right += colW(k2++);
        }
        if (h === 'r' || h === 'c') {
          let k2 = c - 1;
          const goal = h === 'c' ? (need - w) / 2 : need - w;
          const start = c < fc ? 0 : fc;
          while (left < goal && k2 >= start && plain(s, r, k2)) left += colW(k2--);
        }
        if (left || right) over = { left, right };
      }
    }
    const link = s.links && text ? s.links.get(keyOf(r, c)) : null;
    let body = null;
    if (text) {
      if (link) {
        body = el('span', 'x-link', text);
        body.dataset.r = r;
        body.dataset.c = c;
      } else if (over || (k && (k.bar || k.icon)) || rot) body = el('span', 'dtx', text);
    }
    if (over && body) {
      e.classList.add('ov');
      const wrapIn = el('span', 'sh-ov');
      wrapIn.style.left = -over.left + 'px';
      wrapIn.style.width = w + over.left + over.right + 'px';
      wrapIn.appendChild(body);
      e.appendChild(wrapIn);
    } else if (body) e.appendChild(body);
    else if (acc) {
      e.classList.add('acc');
      e.append(el('span', null, acc[0]), el('span', null, acc[1]));
    } else if (text) e.textContent = text;
    if (rot && body) {
      e.classList.add('rot');
      if (rot === 255) body.classList.add('vert');
      else body.style.transform = `rotate(${rot <= 90 ? -rot : rot - 90}deg)`;
    }
    if (k && k.bar) {
      const bar = el('i', 'dbar');
      bar.style.setProperty('--db', k.bar.color);
      bar.style.width = `calc(${k.bar.pct.toFixed(1)}% - 6px)`;
      e.insertBefore(bar, e.firstChild);
    }
    if (k && k.icon) e.insertBefore(el('i', 'ico ' + k.icon), e.firstChild);
    return e;
  }
  function borders(s, e, r, c, st, span) {
    const r2 = span ? span.r2 : r,
      c2 = span ? span.c2 : c;
    const own = (rr, cc) => {
      const x = rr === r && cc === c ? st : styleOf(s, rr, cc);
      return (x && x.border) || null;
    };
    const mine = own(r, c) || {},
      right = c2 === c && r2 === r ? mine : own(r, c2) || {},
      below = c2 === c && r2 === r ? mine : own(r2, c) || {};
    const sideOf = (rr, cc, k) => {
      if (rr < 0 || cc < 0) return null;
      const m = mergeAt(s, rr, cc);
      const b = own(m ? m.r : rr, m ? m.c : cc);
      return b && b[k];
    };
    const bot = edge(below.b, sideOf(r2 + 1, c, 't')),
      rgt = edge(right.r, sideOf(r, c2 + 1, 'l'));
    if (bot) {
      e.style.borderBottom = borderValue(bot);
      e.classList.add('nb');
    }
    if (rgt) e.style.borderRight = borderValue(rgt);
    // the first row and column have nobody above or left of them to draw their edge
    const top = r === 0 ? mine.t : null,
      lft = c === 0 ? mine.l : null;
    if (top && top.style && top.style !== 'none') e.style.borderTop = borderValue(top);
    if (lft && lft.style && lft.style !== 'none') e.style.borderLeft = borderValue(lft);
  }

  // ---------- one row ----------
  /** The row element of display row d (null for a hidden row); `head`: drawn among the frozen rows. */
  function makeRow(d, cols, host) {
    const s = ctx.sheet(),
      r = ctx.fileRow(d),
      h = rows.size(d);
    if (h <= 0) return null;
    const row = el('div', 'sh-row');
    row.dataset.d = d;
    // placed with top, not a transform: a transform would make each row a layer of its own, and its frozen columns and
    // row number could then not stay above the pictures and charts that float over the cells
    row.style.top = `${d < fr ? rows.start(d) : rows.start(d) - frozenH}px`;
    if (h !== RH) row.style.height = h + 'px';
    const rm = hooks.rowMark && hooks.rowMark(s, r);
    const no = el('span', 'sh-no', rm && rm.text != null ? rm.text : String(r + 1));
    if (rm && rm.cls) no.classList.add(rm.cls);
    // a run of hidden rows just above: a mark to show them again
    if (s.rowHidden && r > 0 && s.rowHidden.has(r - 1) && !ctx.hasView(s)) {
      let a = r - 1;
      while (a > 0 && s.rowHidden.has(a - 1)) a--;
      no.appendChild(hiddenMark(true, a, r - 1));
    }
    row.appendChild(no);
    let lock = null;
    if (fc) {
      lock = el('div', 'sh-lock fz-r');
      lock.style.width = fw + 'px';
      row.appendChild(lock);
    }
    const idx = merges(s);
    const frag = document.createDocumentFragment();
    const put = (c, into, offset, paneEnd) => {
      const w = colW(c);
      if (w <= 0) return;
      const m = idx && mergeAt(s, r, c);
      if (m) {
        // drawn once, by the first row of the range on screen (host), at its first column
        // drawn once: at its first column, or at the first column on screen when it starts further left
        if (!(c === m.c || (into === frag && c === cols.a && m.c >= fc && m.c < cols.a))) return;
        // and by the first of its rows on screen (host)
        if (r !== Math.max(m.r, host)) return;
        const x0 = colXs[m.c];
        const wAll = colXs[m.c2 + 1] - x0;
        const top = rows.start(m.r) - rows.start(r);
        const hAll = rows.start(m.r2 + 1) - rows.start(m.r);
        const e = cellEl(
          s,
          d,
          m.r,
          m.c,
          x0 - offset,
          wAll,
          { top, h: hAll, r: m.r, c: m.c, r2: m.r2, c2: m.c2 },
          paneEnd
        );
        e.classList.add('mg');
        into.appendChild(e);
        return;
      }
      into.appendChild(cellEl(s, d, r, c, colXs[c] - offset, w, null, paneEnd));
    };
    for (let c = 0; c < fc; c++) put(c, lock, NO, fc);
    // a long text whose cell is not among the drawn columns still runs into them: a copy of its text alone (.ghost),
    // at its own place in the scrolling columns. For a frozen cell the copy shows past the freeze line and slides
    // under the frozen columns as they scroll; for one scrolled off to the left it shows in the first columns.
    const ghost = (c) => {
      if (colW(c) <= 0 || (idx && mergeAt(s, r, c))) return;
      const x = ctx.cellRaw(s, r, c);
      if (x == null || x === '') return;
      const g = cellEl(s, d, r, c, colXs[c], colW(c), null, colXs.length - 1);
      if (!g.classList.contains('ov')) return;
      g.classList.add('ghost', 'nb');
      frag.appendChild(g);
    };
    // only the nearest cell with something in it can run over the empty ones beside it
    const nearest = (from, to) => {
      for (let c = from; c >= to; c--) if (!plain(s, r, c)) return ghost(c);
    };
    if (fc && fc < colXs.length - 1 && plain(s, r, fc)) nearest(fc - 1, 0);
    if (cols.a > fc && plain(s, r, cols.a)) nearest(cols.a - 1, Math.max(fc, cols.a - 64));
    for (let c = cols.a; c <= cols.b; c++) put(c, frag, 0, colXs.length - 1);
    row.appendChild(frag);
    return row;
  }
  function hiddenMark(isRow, from, to) {
    const i = el('i', isRow ? 'x-hid rw' : 'x-hid');
    i.dataset.unhide = (isRow ? 'r' : 'c') + from + ':' + to;
    const what = isRow
      ? from === to
        ? String(from + 1)
        : from + 1 + '–' + (to + 1)
      : from === to
        ? colName(from)
        : colName(from) + '–' + colName(to);
    i.title = isRow ? T('已隐藏第 {n} 行 · 点按显示', { n: what }) : T('已隐藏 {c} 列 · 点按显示', { c: what });
    return i;
  }

  // ---------- painting: only the rows on screen ----------
  let drawn = new Map(),
    drawnCols = '',
    drawnHost = -1;
  function paint(full) {
    if (!ctx.opened()) return;
    const s = ctx.sheet(),
      total = ctx.displayCount(),
      H = stage.clientHeight,
      top = stage.scrollTop;
    const first = Math.max(fr, Math.min(Math.max(fr, total - 1), rows.at(Math.max(0, top - 60) + frozenH))),
      last = Math.max(first, Math.min(total - 1, rows.at(top + H + 60 + frozenH)));
    const [a, b] = visibleCols(2);
    const key = a + ':' + b + ':' + fc;
    if (full || key !== drawnCols) {
      rowsEl.textContent = '';
      drawn = new Map();
      drawnCols = key;
      drawFrozen({ a, b });
    }
    // a merged range that starts above the screen is drawn by the first row on screen: that row changed
    if (merges(s) && first !== drawnHost) {
      for (const d of [first, drawnHost]) {
        const e = drawn.get(d);
        if (e) e.remove();
        drawn.delete(d);
      }
    }
    drawnHost = first;
    for (const [d, e] of drawn)
      if (d < first || d > last) {
        if (e) e.remove();
        drawn.delete(d);
      }
    const frag = document.createDocumentFragment();
    for (let d = first; d <= last; d++)
      if (!drawn.has(d)) {
        const e = makeRow(d, { a, b }, first);
        if (e) frag.appendChild(e);
        drawn.set(d, e);
      }
    rowsEl.appendChild(frag);
    // rows keep their order in the page, so a merged cell is covered by nothing below it
    if (merges(s)) {
      const list = [...rowsEl.children].sort((x, y) => x.dataset.d - y.dataset.d);
      if (list.some((e, i) => e !== rowsEl.children[i])) rowsEl.append(...list);
    }
    if (framed) markPicked(framed.b);
    placeObjects(false);
  }
  function drawFrozen(cols) {
    frozenEl.textContent = '';
    frozenEl.style.height = frozenH + 'px';
    frozenEl.classList.toggle('fz-b', fr > 0 && !!ctx.sheet().freeze);
    for (let d = 0; d < fr; d++) {
      const e = makeRow(d, cols, 0);
      if (e) frozenEl.appendChild(e);
    }
    frozenEl.classList.toggle('head-row', fr > 0 && !ctx.sheet().freeze);
  }
  /** Draw the column letters (with the marks of hidden columns). */
  function drawLetters() {
    const s = ctx.sheet(),
      n = colXs.length - 1;
    lettersEl.textContent = '';
    lettersEl.appendChild(el('span', 'sh-corner'));
    let lock = null;
    if (fc) {
      lock = el('div', 'sh-lock fz-r');
      lock.style.width = fw + 'px';
      lettersEl.appendChild(lock);
    }
    const hid = s.colHidden;
    for (let c = 0; c < n; c++) {
      if (colW(c) <= 0) continue;
      const e = el('span', 'sh-letter');
      e.dataset.c = c;
      e.style.left = colXs[c] - (c < fc ? NO : 0) + 'px';
      e.style.width = colW(c) + 'px';
      e.appendChild(el('span', '', colName(c)));
      if (s.filters[c] || (s.sort && s.sort.c === c)) e.classList.add('active');
      const more = el('button', 'sh-more');
      more.type = 'button';
      more.innerHTML = icon('chevron');
      more.setAttribute('aria-label', colName(c));
      more.dataset.more = c;
      e.appendChild(more);
      const grip = el('i', 'sh-grip');
      grip.dataset.grip = c;
      e.appendChild(grip);
      if (hid && c > 0 && hid.has(c - 1)) {
        let a2 = c - 1;
        while (a2 > 0 && hid.has(a2 - 1)) a2--;
        e.appendChild(hiddenMark(false, a2, c - 1));
      }
      (c < fc ? lock : lettersEl).appendChild(e);
    }
  }

  // ---------- where a point is ----------
  /** The cell under a point of the page: { d, c, head } (head: among the frozen rows), or null outside the cells. */
  function hitAt(cx, cy) {
    const g = gridEl.getBoundingClientRect();
    const sl = stage.scrollLeft;
    let x = cx - g.left;
    if (fc && x - sl < NO + fw) x -= sl;
    const c = colAt(Math.max(NO, x));
    if (fr) {
      const f = frozenEl.getBoundingClientRect();
      if (cy < f.bottom) return { d: Math.min(fr - 1, rows.at(Math.max(0, cy - f.top))), c, head: true };
    }
    const b = bodyEl.getBoundingClientRect();
    const d = rows.at(Math.max(0, cy - b.top) + frozenH);
    return { d: Math.max(fr, Math.min(ctx.displayCount() - 1, d)), c, head: false };
  }
  /** Where cell (d, c) is on screen, in the grid's coordinates (frozen rows and columns where they are stuck). */
  function cellRect(d, c, c2 = c, d2 = d) {
    const sl = stage.scrollLeft;
    const stuck = d < fr ? headEl.getBoundingClientRect().top - gridEl.getBoundingClientRect().top : 0;
    const x = colLeft(c) + (c < fc ? sl : 0),
      y = d < fr ? stuck + LH + rows.start(d) : LH + rows.start(d);
    return { x, y, w: colLeft(c2 + 1) - colLeft(c), h: rows.start(d2 + 1) - rows.start(d) };
  }

  // ---------- the selection's frame ----------
  /**
   * Put the frame, the range's tint and the fill handle on box b { r1, r2, c1, c2 } (display rows). They sit among the
   * frozen rows when the box starts there, over the frozen columns when it starts in them.
   */
  /**
   * Where box b { r1, r2, c1, c2 } is drawn: { home, x, y, w, h, over } — `home` the layer it goes in (the frozen rows'
   * when it lies among them, else the body), x and y in that layer, `over` when it starts in the frozen columns (then it
   * stays with them as the sheet scrolls sideways and is drawn above them).
   */
  function boxRect(b) {
    const inHead = b.r1 < fr && b.r2 < fr;
    const over = b.c1 < fc;
    const sl = over ? stage.scrollLeft : 0;
    const x = colLeft(b.c1) + sl,
      xr = Math.max(colLeft(b.c2 + 1) + (b.c2 < fc ? sl : 0), b.c2 >= fc && over ? sl + NO + fw : 0);
    return {
      home: inHead ? frozenEl : bodyEl,
      over,
      x,
      y: inHead ? rows.start(b.r1) : rows.start(b.r1) - frozenH,
      w: Math.max(0, xr - x),
      h: rows.start(b.r2 + 1) - rows.start(b.r1),
    };
  }
  let framed = null;
  function placeFrame(b, parts, glide, one) {
    framed = { b, parts, one };
    const { frameEl, rangeEl, handle } = parts;
    const { home, over, x, y, w, h } = boxRect(b);
    for (const e of [rangeEl, frameEl, handle]) {
      if (e.parentElement !== home) home.appendChild(e);
      e.classList.toggle('over', over);
    }
    [frameEl, rangeEl, handle].forEach((e) => e.classList.toggle('still', !glide || reduce));
    frameEl.style.transform = `translate(${x}px, ${y}px)`;
    frameEl.style.width = w + 'px';
    frameEl.style.height = h + 'px';
    rangeEl.style.transform = `translate(${x}px, ${y}px)`;
    rangeEl.style.width = w + 'px';
    rangeEl.style.height = h + 'px';
    rangeEl.hidden = one;
    handle.style.transform = `translate(${x + w}px, ${y + h}px)`;
    markPicked(b);
    placeDropdown(b, one, home);
  }
  // cells of the selection that the frame can't reach (frozen rows under a frame in the body, frozen columns of a frame
  // that starts right of them) are tinted instead, as the header row always was
  function markPicked(b) {
    for (const e of gridEl.querySelectorAll('.sh-c.picked, .sh-letter.on, .sh-no.on'))
      e.classList.remove('picked', 'on');
    const all = b.r1 === 0 && b.r2 >= ctx.displayCount() - 1;
    const rowsTint = b.r1 < fr && b.r2 >= fr,
      colsTint = b.c1 < fc && b.c2 >= fc;
    for (const row of [...frozenEl.children, ...rowsEl.children]) {
      const d = +row.dataset.d;
      if (Number.isNaN(d) || d < b.r1 || d > b.r2) continue;
      const no = row.firstChild;
      if (no) no.classList.add('on');
      if (!(rowsTint && d < fr) && !colsTint) continue;
      for (const e of row.querySelectorAll('.sh-c')) {
        const lockCell = e.parentElement !== row;
        const left = parseFloat(e.style.left) + (lockCell ? NO : 0);
        if (left < colXs[b.c1] || left >= colLeft(b.c2 + 1)) continue;
        if ((rowsTint && d < fr) || (colsTint && lockCell)) e.classList.add('picked');
      }
    }
    if (!all)
      for (const e of lettersEl.querySelectorAll('.sh-letter')) {
        const c = +e.dataset.c;
        if (c >= b.c1 && c <= b.c2) e.classList.add('on');
      }
  }

  // ---------- the list of a cell with a drop-down list (data validation) ----------
  const dd = el('button', 'x-dd');
  dd.type = 'button';
  dd.id = 'ddBtn';
  dd.hidden = true;
  dd.innerHTML = icon('down');
  dd.setAttribute('aria-label', T('下拉选项'));
  dd.addEventListener('pointerdown', (e) => e.stopPropagation());
  dd.addEventListener('mousedown', (e) => e.preventDefault());
  /** The values of the drop-down list of cell (r, c), or null when it has none. */
  function listAt(s, r, c) {
    for (const v of s.dv || []) {
      if (!(v.ranges || []).some((g) => r >= g.r && r <= g.r2 && c >= g.c && c <= g.c2)) continue;
      if (v.list && v.list.length) return v.list;
      if (v.src) return listFrom(v.src);
    }
    return null;
  }
  // a list written in the rule ("a,b,c") or taken from a range or a defined name
  function listFrom(src) {
    const q = /^"(.*)"$/s.exec(String(src).trim());
    if (q)
      return q[1]
        .split(',')
        .map((x) => x.trim())
        .filter(Boolean);
    const vals = ctx.readRef(String(src).replace(/^=/, ''));
    if (!vals) return null;
    const out = [];
    for (const v of vals) if (v !== '' && v != null && !out.includes(String(v))) out.push(String(v));
    return out.length ? out : null;
  }
  function placeDropdown(b, one, home) {
    const s = ctx.sheet();
    const r = ctx.fileRow(b.r1);
    const list = one && !ctx.editing() ? listAt(s, r, b.c1) : null;
    const was = dd.hidden;
    dd.hidden = !list;
    if (!list) return;
    if (dd.parentElement !== home) home.appendChild(dd);
    const x = colXs[b.c2 + 1] + (b.c1 < fc ? stage.scrollLeft : 0) + 4,
      y = (b.r1 < fr ? rows.start(b.r1) : rows.start(b.r1) - frozenH) + (rows.size(b.r1) - 22) / 2;
    dd.style.left = x + 'px';
    dd.style.top = y + 'px';
    dd.classList.toggle('over', b.c1 < fc);
    if (was && !reduce) dd.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 140 });
  }
  dd.addEventListener('click', () => {
    const b = ctx.selection(),
      s = ctx.sheet(),
      r = ctx.fileRow(b.r1);
    const list = listAt(s, r, b.c1);
    if (!list) return;
    const now = displayText(s, r, b.c1);
    ctx.openPop(
      dd,
      list.map((v) => ({ value: v, label: String(v), raw: true, on: String(v) === now })),
      (v) => ctx.pick(r, b.c1, String(v))
    );
  });

  // ---------- pictures, shapes, text boxes and charts over the cells ----------
  // four layers, one per pane as frozen panes cut the sheet: in the frozen rows (head) or below them (body), in the
  // frozen columns (fixed: kept in place as the columns scroll) or right of them. Each clips what it holds to its pane,
  // so an object across a freeze line is drawn once in each pane it reaches, like the panes of a frozen sheet.
  const objLayers = new Map();
  const layerIn = (home, fixed) => {
    const k = (home === frozenEl ? 'h' : 'b') + (fixed ? 'f' : 's');
    let l = objLayers.get(k);
    if (!l || l.parentElement !== home) {
      l = el('div', 'sh-objs' + (fixed ? ' fzc' : ''));
      home.appendChild(l);
      objLayers.set(k, l);
    }
    return l;
  };
  // the fixed layers follow the horizontal scroll (frozen columns are sticky in the rows)
  function keepFixed() {
    for (const [k, l] of objLayers) if (k[1] === 'f') l.style.left = stage.scrollLeft + NO + 'px';
  }
  let objsKey = '';
  const svgCache = new Map();
  // where an object's corner is: a cell and px from that cell's top-left
  function anchorXY(s, a) {
    if (!a) return null;
    let d = a.r;
    if (ctx.hasView(s)) {
      if (a.r < fr) d = a.r;
      else {
        const i = ctx.view(s).indexOf(a.r);
        if (i < 0) return null;
        d = fr + i;
      }
    }
    return { x: colLeft(a.c) + (a.dx || 0), y: rows.start(d) + (a.dy || 0), d };
  }
  /** Draw the sheet's objects again (after a change to them, or to the cells a chart reads). */
  function placeObjects(force = true) {
    const s = ctx.sheet();
    const list = (ctx.opened() && s.objs) || [];
    // built again only when something they depend on changed; a scroll only moves the fixed layers
    const key = [version, s.name, list.length, lang, colXs.length, colXs[colXs.length - 1], frozenH, fr, fc].join('|');
    const lost = [...objLayers.entries()].some(([k, l]) => l.parentElement !== (k[0] === 'h' ? frozenEl : bodyEl));
    if (!force && key === objsKey && !lost) {
      keepFixed();
      return;
    }
    objsKey = key;
    for (const l of objLayers.values()) l.textContent = '';
    if (!list.length) return;
    const edgeX = NO + fw;
    for (const o of list) {
      const p = anchorXY(s, o.from);
      if (!p) continue;
      const q = o.to ? anchorXY(s, o.to) : null;
      const w = Math.max(4, q ? q.x - p.x : o.w || 120),
        h = Math.max(4, q ? q.y - p.y : o.h || 80);
      const box = el('div', 'x-obj ' + (o.kind === 'chart' ? 'chart' : o.kind === 'pic' ? 'pic' : 'shape'));
      box.dataset.obj = o.id;
      box.style.width = w + 'px';
      box.style.height = h + 'px';
      if (o.kind === 'pic') {
        const img = el('img');
        img.alt = '';
        img.draggable = false;
        if (o.src) img.src = o.src;
        box.appendChild(img);
      } else if (o.kind === 'chart' && o.chart) {
        const key = JSON.stringify(o.chart) + '|' + Math.round(w) + 'x' + Math.round(h) + '|' + version + '|' + lang;
        let svg = svgCache.get(o.id);
        if (!svg || svg.key !== key) {
          svg = { key, html: chartSvg(o.chart, Math.round(w), Math.round(h), (ref) => ctx.readRef(ref)) };
          svgCache.set(o.id, svg);
        }
        box.innerHTML = svg.html;
      } else {
        // a shape or a text box: its fill, its line, its text
        const shape = o.shape || 'rect';
        box.classList.add('sp');
        if (shape === 'ellipse') box.style.borderRadius = '50%';
        else if (shape === 'roundRect') box.style.borderRadius = Math.min(w, h) * 0.16 + 'px';
        if (o.fill) {
          box.dataset.bg = '';
          box.style.setProperty('--bgc', o.fill);
          if (lum(o.fill) > 0.6) box.dataset.lt = '';
        }
        if (o.line) box.style.border = `${o.lineW || 1}px solid ${o.line}`;
        if (o.text) {
          const t = el('span', 'sp-t', o.text);
          if (o.color) {
            t.dataset.fc = '';
            t.style.setProperty('--fc', o.color);
          }
          box.appendChild(t);
        }
      }
      // a copy in each pane the object reaches, placed in that pane's layer
      const panes = [];
      for (const head of [true, false])
        for (const fixed of [true, false]) {
          if (head ? !(fr && p.y < frozenH) : p.y + h <= frozenH) continue;
          if (fixed ? !(fc && p.x < edgeX) : fc && p.x + w <= edgeX) continue;
          panes.push([head, fixed]);
        }
      panes.forEach(([head, fixed], i) => {
        const part = i ? box.cloneNode(true) : box;
        if (panes.length > 1) part.classList.add('part');
        part.style.left = (fixed ? p.x - NO : p.x) + 'px';
        part.style.top = (head ? p.y : p.y - frozenH) + 'px';
        layerIn(head ? frozenEl : bodyEl, fixed).appendChild(part);
        // the picked object gets its frame and handles from the module that picks it (panels)
        if (hooks.objDrawn) hooks.objDrawn(part, o);
      });
    }
    for (const [k, l] of objLayers)
      if (k[1] === 'f') {
        l.style.width = fw + 'px';
        l.hidden = !fc;
      }
    keepFixed();
  }
  /** The object under a point of the page: { obj, el } (the topmost), or null. */
  function objAt(cx, cy) {
    const s = ctx.sheet();
    const els = [...gridEl.querySelectorAll('.x-obj')].reverse();
    for (const e of els) {
      const r = e.getBoundingClientRect();
      if (cx >= r.left && cx <= r.right && cy >= r.top && cy <= r.bottom) {
        const obj = (s.objs || []).find((o) => String(o.id) === e.dataset.obj);
        if (obj) return { obj, el: e };
      }
    }
    return null;
  }

  // ---------- the tip beside a cell: comments and errors ----------
  const tip = el('div', 'x-tip');
  tip.id = 'cellTip';
  gridEl.appendChild(tip);
  let tipFor = null,
    tipRaf = 0,
    tipAt = null;
  const esc = (s) =>
    String(s ?? '').replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[ch]);
  function hideTip() {
    tip.classList.remove('on');
    tipFor = null;
  }
  function showTip(cx, cy) {
    if (!ctx.opened() || ctx.busy()) return hideTip();
    const t = document.elementFromPoint(cx, cy);
    const cell = t && t.closest && t.closest('.sh-c');
    if (!cell || !gridEl.contains(cell)) return hideTip();
    const at = hitAt(cx, cy);
    const s = ctx.sheet();
    let r = ctx.fileRow(at.d),
      c = at.c;
    const m = mergeAt(s, r, c);
    if (m) {
      r = m.r;
      c = m.c;
    }
    const key = s.name + '|' + r + ',' + c;
    if (key === tipFor) return;
    let html = (hooks.cellTip && hooks.cellTip(s, r, c)) || '';
    const note = !html && s.notes && s.notes.get(keyOf(r, c));
    if (note) {
      let when = '';
      if (note.time) {
        const dt = new Date(note.time);
        when = Number.isNaN(+dt) ? note.time : dateText(dt);
      }
      const n = (note.replies || []).length;
      html = `<div class="who">${esc(note.who || '')}<span>${esc(when)}</span></div>${esc(note.text || '')}${n ? `<div class="sub">${esc(T(os({ windows: '{n} 条回复 · 右键「查看批注」', mac: '{n} 条回复 · 按住 Control 键点按「查看批注」' }), { n }))}</div>` : ''}`;
    } else if (!html) {
      const sh = shown(s, r, c);
      if (sh.kind === 'err') html = `<span class="code">${esc(sh.text)}</span>&#12288;${esc(T(ERR[sh.text] || ''))}`;
    }
    if (!html) return hideTip();
    tipFor = key;
    tip.innerHTML = html;
    const rect = cellRect(at.d, c, m ? m.c2 : c);
    const roomRight = stage.scrollLeft + stage.clientWidth - 16;
    let x = rect.x + rect.w + 8;
    if (x + 240 > roomRight) x = Math.max(stage.scrollLeft + 8, rect.x - 248);
    tip.style.left = x + 'px';
    tip.style.top = rect.y + 'px';
    tip.classList.add('on');
  }
  stage.addEventListener(
    'pointermove',
    (e) => {
      tipAt = [e.clientX, e.clientY];
      if (tipRaf) return;
      tipRaf = requestAnimationFrame(() => {
        tipRaf = 0;
        if (tipAt) showTip(tipAt[0], tipAt[1]);
      });
    },
    { passive: true }
  );
  stage.addEventListener('pointerleave', () => {
    tipAt = null;
    hideTip();
  });
  stage.addEventListener(
    'scroll',
    () => {
      hideTip();
      // a frame over the frozen columns stays with them
      if (framed && framed.b.c1 < fc) placeFrame(framed.b, framed.parts, false, framed.one);
    },
    { passive: true }
  );

  // ---------- the marks of hidden rows and columns, and links: before the grid's own pointer handling ----------
  gridEl.addEventListener(
    'pointerdown',
    (e) => {
      if (e.button) return;
      const mark = e.target.closest && e.target.closest('[data-unhide]');
      if (mark) {
        e.stopPropagation();
        e.preventDefault();
        const m = /^([rc])(\d+):(\d+)$/.exec(mark.dataset.unhide);
        if (m) ctx.unhide(m[1] === 'r', +m[2], +m[3]);
        return;
      }
      const link = e.target.closest && e.target.closest('.x-link');
      if (link && !e.ctrlKey && !e.metaKey && !e.shiftKey && !ctx.editing()) {
        const s = ctx.sheet(),
          r = +link.dataset.r,
          c = +link.dataset.c;
        const target = s.links && s.links.get(keyOf(r, c));
        if (target) {
          e.stopPropagation();
          e.preventDefault();
          ctx.follow(target, r, c);
        }
      }
    },
    true
  );

  // ---------- on paper: the sheet as a table, with its look, merged cells, and without its hidden rows and columns ----------
  /** A <table> of file rows `list` (in that order) and columns 0..lastCol of the sheet in view, for printing. */
  function printTable(list, lastCol, headRows = 0) {
    const s = ctx.sheet();
    const hidR = s.rowHidden,
      hidC = s.colHidden;
    const cols = [];
    for (let c = 0; c <= lastCol; c++) if (!(hidC && hidC.has(c))) cols.push(c);
    const table = el('table'),
      group = el('colgroup');
    for (const c of cols) {
      const col = el('col');
      col.style.width = ctx.widthOf(c) + 'px';
      group.appendChild(col);
    }
    table.appendChild(group);
    const tbody = el('tbody');
    const rowsShown = list.filter((r) => !(hidR && hidR.has(r)));
    const at = new Map(rowsShown.map((r, i) => [r, i]));
    const m0 = merges(s);
    const b = base().base;
    rowsShown.forEach((r, i) => {
      const tr = el('tr', i < headRows && !s.freeze ? 'head' : '');
      const h = s.rowH && s.rowH[r];
      if (h != null) tr.style.height = Math.round(h * 0.75) + 'pt';
      for (const c of cols) {
        const m = m0 && mergeAt(s, r, c);
        if (m && (m.r !== r || m.c !== c)) continue;
        const st = styleOf(s, r, c),
          sh = shown(s, r, c, st);
        const td = el('td', '', sh.text);
        if (m) {
          td.colSpan = cols.filter((k) => k >= m.c && k <= m.c2).length;
          td.rowSpan = Math.max(1, rowsShown.filter((k) => k >= m.r && k <= m.r2 && at.has(k)).length);
        }
        const hz = st && st.h && H_ALIGN[st.h];
        if (hz === 'r' || (!hz && sh.kind === 'num')) td.classList.add('num');
        else if (hz === 'c' || (!hz && (sh.kind === 'err' || sh.kind === 'bool'))) td.style.textAlign = 'center';
        if (st) {
          const f = fontOf(st, b);
          if (f.px !== BASE_PX) td.style.fontSize = Math.round(f.px * 0.92 * 10) / 10 + 'px';
          if (f.family) td.style.fontFamily = f.family;
          if (f.b) td.style.fontWeight = '700';
          if (f.b && f.family) ctx.boldFonts();
          if (needsHeavier(f, st.font?.name, sh.text)) td.classList.add('heavier');
          if (f.i) td.style.fontStyle = 'italic';
          const deco = [f.u && 'underline', f.s && 'line-through'].filter(Boolean).join(' ');
          if (deco) td.style.textDecorationLine = deco;
          if (sh.color || f.color) td.style.color = sh.color || f.color;
          if (st.fill) td.style.background = st.fill;
          if (st.wrap) td.style.whiteSpace = 'pre-wrap';
          if (st.v === 'center') td.style.verticalAlign = 'middle';
          else if (st.v === 'bottom') td.style.verticalAlign = 'bottom';
          const bd = st.border || {};
          for (const [k, prop] of [
            ['t', 'borderTop'],
            ['b', 'borderBottom'],
            ['l', 'borderLeft'],
            ['r', 'borderRight'],
          ])
            if (bd[k] && bd[k].style && bd[k].style !== 'none')
              td.style[prop] = borderValue(bd[k]).replace('var(--bd-auto)', 'CanvasText');
        }
        tr.appendChild(td);
      }
      tbody.appendChild(tr);
    });
    table.appendChild(tbody);
    return table;
  }

  return {
    measure,
    printTable,
    boxRect,
    invalidate,
    paint,
    drawLetters,
    placeFrame,
    placeObjects,
    hideTip,
    // the tip of the cell under a point of the screen, as the pointer resting there shows it
    showTip: (cx, cy) => {
      tipFor = null;
      showTip(cx, cy);
    },
    hitAt,
    cellRect,
    visibleRange,
    visibleCols,
    colAt,
    rowAt: (y) => rows.at(y),
    rowTop,
    rowHeight,
    colLeft,
    colWidth,
    yOf,
    mergeAt: (r, c, s = ctx.sheet()) => mergeAt(s, r, c),
    snap: (b, s = ctx.sheet()) => snap(s, b),
    shown: (r, c, s = ctx.sheet()) => shown(s, r, c),
    displayText: (r, c, s = ctx.sheet()) => displayText(s, r, c),
    styleOf: (r, c, s = ctx.sheet()) => styleOf(s, r, c),
    listAt: (r, c, s = ctx.sheet()) => listAt(s, r, c),
    objAt,
    get frozen() {
      return { rows: fr, cols: fc, height: frozenH, width: fw };
    },
    get colXs() {
      return colXs;
    },
    get version() {
      return version;
    },
    ERR,
    dd,
  };
}

// the layers a reader may give a sheet, and the shape each has on a sheet in this page
const SETS = ['rowHidden', 'colHidden', 'rowCollapsed', 'colCollapsed'];
const MAPS = ['links', 'notes'];
const PLAIN = [
  'sty',
  'rowSty',
  'colSty',
  'rowH',
  'defH',
  'defW',
  'rowLevel',
  'colLevel',
  'merges',
  'freeze',
  'grid',
  'tab',
  'hidden',
  'dv',
  'cf',
  'objs',
  'print',
];
/**
 * Copies the layers of a sheet as a reader gives them (`src`: readXlsx's sheet, or the Rust side's model) onto sheet
 * `s`: hidden rows and columns become Sets, links and notes Maps keyed "r,c", whatever form they came in.
 */
export function adoptLayers(s, src) {
  if (!src) return s;
  for (const k of PLAIN) if (src[k] != null) s[k] = src[k];
  for (const k of SETS)
    if (src[k] != null)
      s[k] = src[k] instanceof Set ? src[k] : new Set(Array.isArray(src[k]) ? src[k] : Object.keys(src[k]).map(Number));
  for (const k of MAPS) {
    const v = src[k];
    if (v == null) continue;
    if (v instanceof Map) s[k] = v;
    else if (Array.isArray(v)) s[k] = new Map(v.map((x) => (Array.isArray(x) ? [x[0], x[1]] : [keyOf(x.r, x.c), x])));
    else s[k] = new Map(Object.entries(v));
  }
  return s;
}
