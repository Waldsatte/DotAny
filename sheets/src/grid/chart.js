// A chart drawn as SVG from its model and the sheet's cells: column, bar, line, area, pie and combo (columns with
// lines, a series of ratios on its own axis on the right), with a legend above, below or beside, data labels and
// gridlines. The model:
//   { type: 'column'|'bar'|'line'|'area'|'pie'|'combo', title, legend: 'top'|'bottom'|'right'|'none', labels, grid,
//     series: [{ name, ref, cat, color, type, axis: 1|2 }], swap }
// `ref` and `cat` are ranges such as "Sheet1!$B$2:$B$13"; their values come from `read(ref)`.
import { T, lang } from '@dotany/web/i18n.js';
import { colNo, colName } from '../sheet.js';

export const CHART_COLORS = ['#2F6FDE', '#1F9A6B', '#C77A12', '#8E4FC8', '#D2493C', '#5B6573'];
const OTHERS = ['#E08A2E', ...CHART_COLORS.slice(1)];

const esc = (s) =>
  String(s ?? '').replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[ch]);

/** A range as a file writes it ("'Sheet 2'!$B$2:$B$13", "B2:C9", "Sheet1!A1") as { sheet, r, c, r2, c2 }, or null. */
export function parseRef(ref) {
  if (!ref) return null;
  const m = /^(?:(?:'((?:[^']|'')+)'|([^!'"]+))!)?\$?([A-Za-z]{1,3})\$?(\d+)(?::\$?([A-Za-z]{1,3})\$?(\d+))?$/.exec(
    String(ref).trim().replace(/^=/, '')
  );
  if (!m) return null;
  const sheet = m[1] != null ? m[1].replace(/''/g, "'") : m[2] || null;
  const c = colNo(m[3].toUpperCase()),
    r = +m[4] - 1;
  const c2 = m[5] ? colNo(m[5].toUpperCase()) : c,
    r2 = m[6] ? +m[6] - 1 : r;
  return { sheet, r: Math.min(r, r2), c: Math.min(c, c2), r2: Math.max(r, r2), c2: Math.max(c, c2) };
}

const group = (n, d) => n.toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d });
// large numbers shortened the way the reader's language counts them: 万 (萬 in Traditional Chinese) in Chinese and Japanese, K and M otherwise
const shortNum = (v) => {
  const a = Math.abs(v);
  if (/^(zh|ja)/.test(lang)) return a >= 10000 ? +(v / 10000).toFixed(1) + (lang === 'zh-Hant' ? '萬' : '万') : null;
  if (a >= 1e6) return +(v / 1e6).toFixed(1) + 'M';
  if (a >= 1e4) return +(v / 1e3).toFixed(1) + 'K';
  return null;
};
const fmtV = (v, ratio) =>
  ratio ? (v * 100).toFixed(v && Math.abs(v) < 0.1 ? 1 : 0) + '%' : (shortNum(v) ?? String(+v.toFixed(2)));
const fmtL = (v, ratio) => (ratio ? (v * 100).toFixed(1) + '%' : (shortNum(v) ?? group(v, v % 1 ? 1 : 0)));

// an axis with round steps: 3 to 6 of them, from below the lowest value to above the highest
function axis(lo, hi, n) {
  lo = Math.min(0, lo);
  hi = Math.max(0, hi);
  if (hi === lo) hi = lo + 1;
  const up = (x) => {
    const p = 10 ** Math.floor(Math.log10(x));
    for (const m of [1, 2, 2.5, 5, 10]) if (m * p >= x - 1e-12) return m * p;
    return 10 * p;
  };
  let best = null;
  for (const d of n ? [n] : [3, 4, 5, 6]) {
    let st = up((hi - lo) / d),
      a = Math.floor(lo / st) * st;
    while (a + st * d < hi - 1e-12) st = up(st * 1.0001);
    a = Math.floor(lo / st) * st;
    const k = Math.max(d, Math.ceil((hi - a) / st - 1e-9));
    if (!best || st * k < best.st * best.k) best = { lo: a, st, k };
  }
  return best;
}

const asText = (v) => (v == null ? '' : typeof v === 'number' ? group(v, v % 1 ? 2 : 0) : String(v));
/**
 * The chart's categories and series: { cats: [text], series: [{ name, vals: [number], ratio, type, axis, color }] },
 * or null when nothing in it is a number. `read(ref)` gives a range's values in reading order (an error as null).
 */
export function chartData(chart, read) {
  const list = chart.series || [];
  let series = [];
  let cats = null;
  for (const [i, x] of list.entries()) {
    const vals = x.ref ? read(x.ref) || [] : x.vals || [];
    let name = x.name;
    if (name && parseRef(name) && /[!$]/.test(name)) {
      const got = read(name);
      name = got && got.length ? asText(got[0]) : '';
    }
    if (!name && x.nameRef) {
      const got = read(x.nameRef);
      name = got && got.length ? asText(got[0]) : '';
    }
    if (!name) {
      const g = parseRef(x.ref);
      name = g ? T('{c} 列', { c: colName(g.c) }) : T('第 {n} 项', { n: i + 1 });
    }
    if (!cats && x.cat) cats = (read(x.cat) || []).map(asText);
    series.push({
      name,
      vals: vals.map((v) => (typeof v === 'number' ? v : 0)),
      some: vals.some((v) => typeof v === 'number'),
      type: x.type,
      axis: x.axis,
      color: x.color,
      // a scatter series: its x values (the category range read as numbers), joined by lines or not, with dots or not
      xs: x.cat ? (read(x.cat) || []).map((v) => (typeof v === 'number' ? v : null)) : null,
      lines: x.lines,
      dots: x.dots,
    });
  }
  series = series.filter((x) => x.some);
  if (!series.length) return null;
  const n = Math.max(...series.map((x) => x.vals.length));
  cats = (cats || []).slice(0, n);
  while (cats.length < n) cats.push(T('第 {n} 项', { n: cats.length + 1 }));
  // a merged category column shows its name once: carry it down
  cats = cats.map((v, i, all) => v || (i ? all[i - 1] : ''));
  if (chart.swap) {
    const names = series.map((x) => x.name);
    series = cats.map((name, i) => ({ name, vals: series.map((x) => x.vals[i] || 0) }));
    cats = names;
  }
  series.forEach((x) => (x.ratio = x.vals.every((v) => Math.abs(v) <= 2) && x.vals.some((v) => v % 1)));
  return { cats, series };
}

/** The chart as an SVG string w × h. */
export function chartSvg(chart, w, h, read) {
  const d = chartData(chart, read);
  const title = chart.title
    ? `<text class="ttl" x="${w / 2}" y="26" text-anchor="middle">${esc(chart.title)}</text>`
    : '';
  let g = `<svg class="ch" viewBox="0 0 ${w} ${h}" xmlns="http://www.w3.org/2000/svg">${title}`;
  if (!d)
    return g + `<text x="${w / 2}" y="${h / 2}" text-anchor="middle">${esc(T('所选数据区域不含数值'))}</text></svg>`;
  const top0 = chart.title ? 0 : -22;
  const t = chart.type === 'doughnut' ? 'pie' : chart.type || 'column',
    hole = chart.type === 'doughnut' || !!chart.hole,
    S = d.series,
    N = d.cats.length;
  const main = S[0].color || CHART_COLORS[0];
  const colOf = (i) => S[i].color || (i ? OTHERS[(i - 1) % OTHERS.length] : main);
  // combo: columns, with lines for the series that ask for them (or every series after the first)
  const kind = (i) =>
    t === 'combo'
      ? S[i].type
        ? /line/.test(S[i].type)
          ? 'line'
          : /area/.test(S[i].type)
            ? 'area'
            : 'col'
        : i
          ? 'line'
          : 'col'
      : t === 'bar'
        ? 'bar'
        : t === 'line' || t === 'area'
          ? t
          : t === 'radar'
            ? 'line'
            : t === 'scatter'
              ? S[i].lines
                ? 'line'
                : 'dot'
              : 'col';
  const legend = chart.legend || 'top';
  const leg =
    t === 'pie'
      ? []
      : S.map((x, i) => ({
          name: x.name,
          col: colOf(i),
          line: kind(i) === 'line' || t === 'area',
          dot: kind(i) === 'dot',
        }));
  const mark = (it, x, y) =>
    it.dot
      ? `<circle cx="${x + 6}" cy="${y - 3}" r="3.5" fill="${it.col}"/>`
      : it.line
        ? `<line x1="${x}" y1="${y - 3}" x2="${x + 12}" y2="${y - 3}" stroke="${it.col}" stroke-width="2"/><circle cx="${x + 6}" cy="${y - 3}" r="2.6" fill="${it.col}"/>`
        : `<rect x="${x + 1}" y="${y - 8}" width="10" height="10" rx="2" fill="${it.col}"/>`;
  const nameW = (s) => [...s].reduce((a, ch) => a + (ch.charCodeAt(0) > 255 ? 11 : 6.2), 0);
  let R0 = 0;
  if (legend !== 'none' && leg.length) {
    if (legend === 'right') {
      R0 = Math.min(w * 0.35, Math.max(...leg.map((x) => nameW(x.name))) + 34);
      const y0 = (h - leg.length * 18) / 2 + 6;
      leg.forEach((it, i) => {
        const x = w - R0 + 10,
          y = y0 + i * 18;
        g += mark(it, x, y) + `<text x="${x + 16}" y="${y + 1}">${esc(it.name)}</text>`;
      });
    } else {
      const legY = legend === 'top' ? 44 + top0 : h - 10;
      const ws = leg.map((x) => 18 + nameW(x.name));
      let x = w / 2 - (ws.reduce((a, b) => a + b, 0) + 14 * (ws.length - 1)) / 2;
      leg.forEach((it, i) => {
        g += mark(it, x, legY) + `<text x="${x + 16}" y="${legY + 1}">${esc(it.name)}</text>`;
        x += ws[i] + 14;
      });
    }
  }
  const T0 = (legend === 'top' && leg.length ? 58 : 44) + top0,
    B = legend === 'bottom' && leg.length ? 50 : 30;
  if (t === 'pie') {
    // a doughnut is a ring per series (the first outside); a pie is the first series alone
    const rings = hole ? S.slice(0, 4) : [S[0]];
    const side = legend !== 'none',
      cx = side ? w / 2 - 80 : w / 2,
      cy = T0 + (h - T0 - B) / 2,
      rr = Math.max(4, Math.min(h - T0 - B, w) / 2 - 2),
      in0 = hole ? rr * 0.5 : 0,
      ringW = (rr - in0) / rings.length;
    const at = (r, a) => `${cx + r * Math.cos(a)},${cy + r * Math.sin(a)}`;
    // a slice drawn as two half arcs, so a slice of the whole circle is drawn too
    const slice = (r1, r0, a0, a1) => {
      const m = (a0 + a1) / 2;
      return r0 > 0
        ? `M${at(r1, a0)} A${r1},${r1} 0 0 1 ${at(r1, m)} A${r1},${r1} 0 0 1 ${at(r1, a1)} L${at(r0, a1)} A${r0},${r0} 0 0 0 ${at(r0, m)} A${r0},${r0} 0 0 0 ${at(r0, a0)} Z`
        : `M${cx},${cy} L${at(r1, a0)} A${r1},${r1} 0 0 1 ${at(r1, m)} A${r1},${r1} 0 0 1 ${at(r1, a1)} Z`;
    };
    const colAt = (i) => `color-mix(in srgb, ${main} ${100 - (i % 9) * 9}%, var(--bg))`;
    rings.forEach((x, k) => {
      const vals = x.vals.map((v) => Math.max(0, v)),
        tot = vals.reduce((p, q) => p + q, 0) || 1,
        r1 = rr - ringW * k,
        r0 = Math.max(in0, r1 - ringW);
      let a0 = -Math.PI / 2;
      vals.forEach((v, i) => {
        const a1 = a0 + (v / tot) * Math.PI * 2;
        if (v > 0)
          g += `<path class="pie-s" d="${slice(r1, r0, a0, a1)}" fill="${colAt(i)}" stroke="var(--bg)" stroke-width="1.5"/>`;
        const m = (a0 + a1) / 2,
          lr = hole ? (r1 + r0) / 2 : rr * 0.64;
        if (chart.labels && v / tot > 0.04)
          g += `<text class="lab${i < 4 ? ' in' : ''}" x="${cx + lr * Math.cos(m)}" y="${cy + lr * Math.sin(m) + 4}" text-anchor="middle">${((v / tot) * 100).toFixed(1)}%</text>`;
        a0 = a1;
      });
    });
    if (side) {
      const vals = S[0].vals.map((v) => Math.max(0, v)),
        tot = vals.reduce((p, q) => p + q, 0) || 1;
      vals.forEach((v, i) => {
        g += `<rect x="${w / 2 + 40}" y="${T0 - 6 + i * 18}" width="10" height="10" rx="2" fill="${colAt(i)}"/><text x="${w / 2 + 56}" y="${T0 + 3 + i * 18}">${esc(d.cats[i])}${chart.labels || hole ? '' : ' · ' + ((v / tot) * 100).toFixed(1) + '%'}</text>`;
      });
    }
    return g + '</svg>';
  }
  if (t === 'scatter') {
    // x from each series' own x values (1, 2, 3… where it has none), y from its values
    const XS = S.map((x) => x.vals.map((_, i) => (x.xs && typeof x.xs[i] === 'number' ? x.xs[i] : i + 1)));
    const allX = XS.flat(),
      allY = S.flatMap((x) => x.vals);
    const ay = axis(Math.min(...allY), Math.max(...allY)),
      axx = axis(Math.min(...allX), Math.max(...allX));
    const ty = Array.from({ length: ay.k + 1 }, (_, k) => fmtV(ay.lo + ay.st * k, S[0].ratio)),
      tx = Array.from({ length: axx.k + 1 }, (_, k) => fmtV(axx.lo + axx.st * k, false));
    const L = Math.max(...ty.map((x) => x.length)) * 6.4 + 16,
      W = Math.max(10, w - L - 20 - R0),
      H = Math.max(10, h - T0 - B);
    const PX = (v) => L + ((v - axx.lo) / (axx.st * axx.k)) * W,
      PY = (v) => T0 + H - ((v - ay.lo) / (ay.st * ay.k)) * H;
    ty.forEach((lab, k) => {
      const y = T0 + H - (H * k) / ay.k;
      if (chart.grid !== false) g += `<line class="grid" x1="${L}" y1="${y}" x2="${L + W}" y2="${y}"/>`;
      g += `<text x="${L - 8}" y="${y + 4}" text-anchor="end">${lab}</text>`;
    });
    tx.forEach(
      (lab, k) => (g += `<text x="${L + (W * k) / axx.k}" y="${T0 + H + 18}" text-anchor="middle">${lab}</text>`)
    );
    g += `<line class="grid" x1="${L}" y1="${T0 + H}" x2="${L + W}" y2="${T0 + H}" style="stroke:var(--muted)"/>`;
    S.forEach((x, j) => {
      const col = colOf(j),
        pts = x.vals.map((v, i) => [PX(XS[j][i]), PY(v)]);
      if (x.lines)
        g += `<polyline class="ln" points="${pts.map((q) => q.join(',')).join(' ')}" fill="none" stroke="${col}" stroke-width="2.2" stroke-linejoin="round"/>`;
      if (x.dots !== false || !x.lines)
        g += pts
          .map(
            ([px, py]) =>
              `<circle class="dt" cx="${px}" cy="${py}" r="3.5" fill="${col}" stroke="var(--bg)" stroke-width="1.5"/>`
          )
          .join('');
      if (chart.labels)
        pts.forEach(
          ([px, py], i) =>
            (g += `<text class="lab" x="${px}" y="${py - 8}" text-anchor="middle">${fmtL(x.vals[i], x.ratio)}</text>`)
        );
    });
    return g + '</svg>';
  }
  if (t === 'radar') {
    // a spoke per category from the middle, a ring per step of the scale, a closed line per series
    const all = S.flatMap((x) => x.vals),
      a = axis(Math.min(...all), Math.max(...all));
    const cx = (w - R0) / 2,
      cy = T0 + (h - T0 - B) / 2 + 6,
      rr = Math.max(10, Math.min(w - R0 - 90, h - T0 - B - 24) / 2);
    const ang = (i) => -Math.PI / 2 + (Math.PI * 2 * i) / N,
      rad = (v) => (rr * (v - a.lo)) / (a.st * a.k),
      pt = (r, i) => [cx + r * Math.cos(ang(i)), cy + r * Math.sin(ang(i))];
    for (let k = 1; k <= a.k; k++) {
      if (chart.grid !== false || k === a.k)
        g += `<polygon class="grid" points="${d.cats.map((_, i) => pt((rr * k) / a.k, i).join(',')).join(' ')}" fill="none"/>`;
      if (k < a.k)
        g += `<text x="${cx + 4}" y="${cy - (rr * k) / a.k + 12}">${fmtV(a.lo + a.st * k, S[0].ratio)}</text>`;
    }
    d.cats.forEach((name, i) => {
      const [x1, y1] = pt(rr, i),
        [lx, ly] = pt(rr + 14, i),
        cs = Math.cos(ang(i));
      g += `<line class="grid" x1="${cx}" y1="${cy}" x2="${x1}" y2="${y1}"/>`;
      g += `<text x="${lx}" y="${ly + 4}" text-anchor="${Math.abs(cs) < 0.2 ? 'middle' : cs > 0 ? 'start' : 'end'}">${esc(name)}</text>`;
    });
    S.forEach((x, j) => {
      const col = colOf(j),
        pts = x.vals.map((v, i) => pt(Math.max(0, rad(v)), i));
      g +=
        `<polygon class="ln" points="${pts.map((q) => q.join(',')).join(' ')}" fill="color-mix(in srgb, ${col} 10%, transparent)" stroke="${col}" stroke-width="2" stroke-linejoin="round"/>`
        + pts
          .map(
            ([px, py]) =>
              `<circle class="dt" cx="${px}" cy="${py}" r="3" fill="${col}" stroke="var(--bg)" stroke-width="1.5"/>`
          )
          .join('');
    });
    return g + '</svg>';
  }
  // stacked: each series sits on the ones before it (columns and bars: positives up, negatives down); percent:
  // each category's values as parts of its whole
  const stack =
    chart.stacked && (t === 'column' || t === 'bar' || t === 'area' || t === 'line')
      ? chart.stacked === 'percent'
        ? 'percent'
        : 'stacked'
      : null;
  const base = S.map(() => new Array(N).fill(0)),
    tip = S.map(() => new Array(N).fill(0));
  if (stack) {
    if (stack === 'percent') {
      for (let i = 0; i < N; i++) {
        const tot = S.reduce((p, x) => p + Math.abs(x.vals[i] || 0), 0);
        S.forEach((x) => (x.vals[i] = tot ? (x.vals[i] || 0) / tot : 0));
      }
      S.forEach((x) => (x.ratio = true));
    }
    const split = t === 'column' || t === 'bar';
    for (let i = 0; i < N; i++) {
      let up = 0,
        down = 0;
      S.forEach((x, j) => {
        const v = x.vals[i] || 0;
        if (split && v < 0) {
          base[j][i] = down;
          down += v;
          tip[j][i] = down;
        } else {
          base[j][i] = up;
          up += v;
          tip[j][i] = up;
        }
      });
    }
  }
  // which series sit on the left axis, which on the right
  const right = (i) => t === 'combo' && i > 0 && (S[i].axis != null ? S[i].axis === 2 : S[i].ratio && !S[0].ratio);
  const span = (pick) => {
    const v = S.filter((_, i) => pick(i)).flatMap((x) => x.vals);
    return v.length ? [Math.min(...v), Math.max(...v)] : null;
  };
  const flat = stack ? [...base.flat(), ...tip.flat()] : null;
  const L1 = stack ? [Math.min(...flat), Math.max(...flat)] : span((i) => !right(i)) || [0, 1],
    R1 = stack ? null : span(right);
  const ax = axis(L1[0], L1[1]),
    ax2 = R1 && axis(R1[0], R1[1], ax.k);
  const r0 = Math.max(
      0,
      S.findIndex((_, i) => !right(i))
    ),
    lr = S[r0].ratio;
  const ticks = (a, ratio) => Array.from({ length: a.k + 1 }, (_, k) => fmtV(a.lo + a.st * k, ratio));
  const tl = ticks(ax, lr),
    tr = ax2
      ? ticks(
          ax2,
          S.some((x, i) => right(i) && x.ratio)
        )
      : [];
  const L =
      t === 'bar'
        ? Math.min(w * 0.4, Math.max(...d.cats.map((x) => [...x].length)) * 11 + 18)
        : Math.max(...tl.map((x) => x.length)) * 6.4 + 16,
    R = (ax2 ? Math.max(...tr.map((x) => x.length)) * 6.4 + 16 : 20) + R0;
  const W = Math.max(10, w - L - R),
    H = Math.max(10, h - T0 - B);
  if (t === 'bar') {
    // horizontal: categories down the side, values across
    const X = (v) => L + ((v - ax.lo) / (ax.st * ax.k)) * W;
    tl.forEach((lab, k) => {
      const x = L + (W * k) / ax.k;
      if (chart.grid !== false) g += `<line class="grid" x1="${x}" y1="${T0}" x2="${x}" y2="${T0 + H}"/>`;
      g += `<text x="${x}" y="${T0 + H + 16}" text-anchor="middle">${lab}</text>`;
    });
    const band = H / N,
      gw = band * 0.68,
      bw = stack ? gw : gw / S.length;
    d.cats.forEach((name, i) => {
      const y0 = T0 + band * i + (band - gw) / 2;
      g += `<text x="${L - 8}" y="${T0 + band * i + band / 2 + 4}" text-anchor="end">${esc(name)}</text>`;
      S.forEach((x, j) => {
        const v = x.vals[i] || 0,
          a = stack ? X(Math.min(base[j][i], tip[j][i])) : X(Math.min(0, v)),
          b = stack ? X(Math.max(base[j][i], tip[j][i])) : X(Math.max(0, v)),
          y = stack ? y0 : y0 + bw * j;
        g += `<rect class="bar-r" x="${a}" y="${y}" width="${Math.max(0.5, b - a)}" height="${Math.max(0.5, bw - 1)}" rx="${stack ? 0 : 2}" fill="${colOf(j)}"${stack ? ' stroke="var(--bg)" stroke-width="1"' : ''}/>`;
        if (chart.labels && stack && b - a > 26)
          g += `<text class="lab in" x="${(a + b) / 2}" y="${y + bw / 2 + 3.5}" text-anchor="middle">${fmtL(v, x.ratio)}</text>`;
        else if (chart.labels && !stack)
          g += `<text class="lab" x="${b + 4}" y="${y + bw / 2 + 3.5}">${fmtL(v, x.ratio)}</text>`;
      });
    });
    return g + '</svg>';
  }
  const Y = (v, a = ax) => T0 + H - ((v - a.lo) / (a.st * a.k)) * H;
  tl.forEach((lab, k) => {
    const y = T0 + H - (H * k) / ax.k;
    if (chart.grid !== false) g += `<line class="grid" x1="${L}" y1="${y}" x2="${L + W}" y2="${y}"/>`;
    g += `<text x="${L - 8}" y="${y + 4}" text-anchor="end">${lab}</text>`;
    if (ax2) g += `<text x="${L + W + 8}" y="${y + 4}">${tr[k]}</text>`;
  });
  if (ax.lo < 0)
    g += `<line class="grid" x1="${L}" y1="${Y(0)}" x2="${L + W}" y2="${Y(0)}" style="stroke:var(--muted)"/>`;
  const step = W / N,
    fit = Math.max(2, Math.floor(step / 11));
  d.cats.forEach(
    (n, i) =>
      (g += `<text x="${L + step * i + step / 2}" y="${T0 + H + 18}" text-anchor="middle">${esc([...n].length > fit ? [...n].slice(0, fit - 1).join('') + '…' : n)}</text>`)
  );
  const cols = S.map((_, i) => i).filter((i) => kind(i) === 'col');
  const gw = step * 0.62,
    bw = stack ? gw : gw / Math.max(1, cols.length);
  cols.forEach((j, k) =>
    S[j].vals.forEach((v, i) => {
      const a0 = right(j) ? ax2 : ax;
      const x = L + step * i + (step - gw) / 2 + (stack ? 0 : bw * k),
        a = stack ? Y(Math.max(base[j][i], tip[j][i]), a0) : Y(Math.max(0, v), a0),
        b = stack ? Y(Math.min(base[j][i], tip[j][i]), a0) : Y(Math.min(0, v), a0);
      g += `<rect class="bar-r" x="${x}" y="${a}" width="${Math.max(0.5, bw - (cols.length > 1 && !stack ? 1 : 0))}" height="${Math.max(0.5, b - a)}" rx="${stack ? 0 : 2}" fill="${colOf(j)}"${stack ? ' stroke="var(--bg)" stroke-width="1"' : ''}/>`;
      if (chart.labels && stack && b - a > 14)
        g += `<text class="lab in" x="${x + bw / 2}" y="${(a + b) / 2 + 4}" text-anchor="middle">${fmtL(v, S[j].ratio)}</text>`;
      else if (chart.labels && !stack)
        g += `<text class="lab" x="${x + bw / 2}" y="${v < 0 ? b + 12 : a - 5}" text-anchor="middle">${fmtL(v, S[j].ratio)}</text>`;
    })
  );
  S.forEach((x, j) => {
    const k = kind(j);
    if (k !== 'line' && k !== 'area') return;
    const a = right(j) ? ax2 : ax,
      col = colOf(j);
    const pts = x.vals.map((v, i) => [L + step * i + step / 2, Y(stack ? tip[j][i] : v, a)]);
    if (k === 'area' && stack) {
      const under = base[j].map((v, i) => [L + step * i + step / 2, Y(v, a)]).reverse();
      g += `<polygon points="${[...pts, ...under].map((q) => q.join(',')).join(' ')}" fill="color-mix(in srgb, ${col} 70%, var(--bg))"/>`;
    } else if (k === 'area')
      g += `<polygon points="${L + step / 2},${Y(Math.max(0, a.lo), a)} ${pts.map((q) => q.join(',')).join(' ')} ${L + step * (N - 0.5)},${Y(Math.max(0, a.lo), a)}" fill="color-mix(in srgb, ${col} ${S.length > 1 ? 14 : 22}%, transparent)"/>`;
    g +=
      `<polyline class="ln" points="${pts.map((q) => q.join(',')).join(' ')}" fill="none" stroke="${col}" stroke-width="2.2" stroke-linejoin="round"/>`
      + pts
        .map(
          ([px, py]) =>
            `<circle class="dt" cx="${px}" cy="${py}" r="3.5" fill="${col}" stroke="var(--bg)" stroke-width="1.5"/>`
        )
        .join('');
    if (chart.labels)
      pts.forEach(
        ([px, py], i) =>
          (g += `<text class="lab" x="${px}" y="${py - 8}" text-anchor="middle">${fmtL(x.vals[i], x.ratio)}</text>`)
      );
  });
  return g + '</svg>';
}
