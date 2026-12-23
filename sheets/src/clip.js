// Cells on the clipboard as an HTML table, the way Excel, WPS and the browsers exchange them: written with each cell's
// look inline (mso-number-format for the number format, colspan/rowspan for merged cells, <col> widths, row heights),
// and read back from Excel's tables (class rules in a <style> block, x:num values) as well as from any web page.
// No DOM here, so it runs in tests as it does in the page.

// ---------- writing ----------
const escHtml = (s) =>
  String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
// a CSS string: " and \ escaped the way Excel writes them in mso-number-format
const cssString = (s) => '"' + String(s).replace(/\\/g, '\\\\').replace(/"/g, '\\0022') + '"';
const pt = (px) => +(px * 0.75).toFixed(2) + 'pt';
// a border side as Excel writes it: .5pt is thin, 1pt medium, 1.5pt thick
const SIDE_OUT = {
  thin: '.5pt solid',
  hair: '.5pt hairline',
  medium: '1.0pt solid',
  thick: '1.5pt solid',
  double: '2.0pt double',
  dashed: '.5pt dashed',
  dotted: '.5pt dotted',
  mediumDashed: '1.0pt dashed',
  dashDot: '.5pt dot-dash',
  mediumDashDot: '1.0pt dot-dash',
  dashDotDot: '.5pt dot-dot-dash',
  mediumDashDotDot: '1.0pt dot-dot-dash',
  slantDashDot: '1.0pt dot-dash-slanted',
};
const H_OUT = {
  left: 'left',
  center: 'center',
  right: 'right',
  justify: 'justify',
  distributed: 'justify',
  fill: 'left',
  centerContinuous: 'center',
};

/** A style object (style.js) as the inline CSS of a <td>. */
export function styleCss(st) {
  const out = [];
  if (!st) return 'white-space:nowrap';
  const f = st.font || {};
  if (f.name) out.push(`font-family:"${String(f.name).replace(/["\\]/g, '')}"`);
  if (f.sz) out.push(`font-size:${f.sz}pt`);
  if (f.b) out.push('font-weight:700');
  if (f.i) out.push('font-style:italic');
  const deco = [f.u ? 'underline' : '', f.s ? 'line-through' : ''].filter(Boolean);
  if (deco.length) out.push('text-decoration:' + deco.join(' '));
  if (f.u === 'double' || f.u === 'doubleAccounting') out.push('text-underline-style:double');
  if (f.color) out.push('color:' + f.color);
  if (st.fill) out.push('background:' + st.fill);
  if (st.h && H_OUT[st.h]) out.push('text-align:' + H_OUT[st.h]);
  if (st.v) out.push('vertical-align:' + (st.v === 'center' ? 'middle' : st.v === 'top' ? 'top' : 'bottom'));
  out.push(st.wrap ? 'white-space:normal' : 'white-space:nowrap');
  if (st.indent) out.push('mso-char-indent-count:' + st.indent);
  const b = st.border || {};
  for (const [k, side] of [
    ['t', 'top'],
    ['r', 'right'],
    ['b', 'bottom'],
    ['l', 'left'],
  ]) {
    const sd = b[k];
    if (sd && sd.style && sd.style !== 'none')
      out.push(`border-${side}:${SIDE_OUT[sd.style] || '.5pt solid'} ${sd.color || '#000000'}`);
  }
  if (st.numFmt && !/^general$/i.test(st.numFmt)) out.push('mso-number-format:' + cssString(st.numFmt));
  return out.join(';');
}

/**
 * The HTML for a block of cells. `rows`: arrays of cells { text, n (a number, written as x:num), f (a formula,
 * '=…', kept in data-formula for a program that can move it), style (style.js object), cs, rs (a merged cell's
 * columns and rows) } or null for a cell a merged cell covers. `widths`, `heights`: px for each column and row
 * (null: the default). `origin`: { r, c } of the block's first cell in its sheet, so formulas can be moved on paste.
 */
export function writeHtml(rows, { widths = [], heights = [], origin = null } = {}) {
  const cols = Math.max(0, ...rows.map((r) => r.length));
  let h =
    '<html xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:x="urn:schemas-microsoft-com:office:excel" '
    + 'xmlns="http://www.w3.org/TR/REC-html40"><head><meta charset="utf-8"><meta name="ProgId" content="Excel.Sheet">'
    + '</head><body><!--StartFragment--><table border="0" cellpadding="0" cellspacing="0" '
    + 'style="border-collapse:collapse;table-layout:fixed"'
    + (origin ? ` data-origin="${origin.r},${origin.c}"` : '')
    + '>';
  for (let c = 0; c < cols; c++) {
    const w = widths[c];
    h += w ? `<col width="${Math.round(w)}" style="width:${pt(w)}">` : '<col>';
  }
  rows.forEach((row, i) => {
    const ht = heights[i];
    h += ht ? `<tr height="${Math.round(ht)}" style="height:${pt(ht)}">` : '<tr>';
    for (const x of row) {
      if (!x) continue;
      let a = '';
      if (x.cs > 1) a += ` colspan="${x.cs}"`;
      if (x.rs > 1) a += ` rowspan="${x.rs}"`;
      a += ` style="${escHtml(styleCss(x.style))}"`;
      if (typeof x.n === 'number' && Number.isFinite(x.n)) a += ` x:num="${x.n}"`;
      if (x.f) a += ` data-formula="${escHtml(x.f)}"`;
      const text = escHtml(x.text == null ? '' : x.text).replace(
        /\r?\n/g,
        '<br style="mso-data-placement:same-cell;">'
      );
      h += `<td${a}>${text}</td>`;
    }
    h += '</tr>';
  });
  return h + '</table><!--EndFragment--></body></html>';
}

// ---------- reading ----------
const NAMED = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ensp: ' ', emsp: ' ', thinsp: ' ' };
const entities = (s) =>
  s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (all, e) => {
    if (e[0] === '#') {
      const n = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : +e.slice(1);
      return Number.isFinite(n) && n > 0 && n < 0x110000 ? String.fromCodePoint(n) : all;
    }
    const v = NAMED[e.toLowerCase()];
    return v != null ? v : all;
  });
// an attribute list: { name: value } with names in small letters
function attrsOf(s) {
  const out = {};
  const re = /([^\s=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g;
  let m;
  while ((m = re.exec(s))) out[m[1].toLowerCase()] = entities(m[2] ?? m[3] ?? m[4] ?? '');
  return out;
}
// CSS declarations "a:b;c:d" as { a: 'b', c: 'd' } (a ; inside quotes stays)
function declsOf(s) {
  const out = {};
  const re = /([\w-]+)\s*:\s*((?:"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|[^;"'])*)/g;
  let m;
  while ((m = re.exec(s || ''))) out[m[1].toLowerCase()] = m[2].trim();
  return out;
}
// a CSS string's text: quotes off, hex and \c escapes undone. Excel writes a hex escape as exactly four digits with
// nothing after it (\0022d is a quote and a d), so four digits are taken as one character whatever follows
function cssText(v) {
  let s = v.trim();
  if ((s[0] === '"' || s[0] === "'") && s[s.length - 1] === s[0]) s = s.slice(1, -1);
  return s.replace(/\\([0-9a-f]{4})|\\([0-9a-f]{1,3})\s?|\\(.)/gi, (all, h4, hex, ch) =>
    h4 || hex ? String.fromCodePoint(parseInt(h4 || hex, 16)) : ch
  );
}
const NAMED_COLOURS = {
  black: '#000000',
  white: '#ffffff',
  red: '#ff0000',
  green: '#008000',
  blue: '#0000ff',
  yellow: '#ffff00',
  gray: '#808080',
  grey: '#808080',
  silver: '#c0c0c0',
  maroon: '#800000',
  navy: '#000080',
  purple: '#800080',
  teal: '#008080',
  olive: '#808000',
  lime: '#00ff00',
  aqua: '#00ffff',
  fuchsia: '#ff00ff',
  orange: '#ffa500',
  windowtext: '#000000',
  auto: '#000000',
};
/** A CSS colour as '#rrggbb', or null (transparent, unknown). */
export function colourOf(v) {
  if (!v) return null;
  const s = v.trim().toLowerCase();
  let m = /^#([0-9a-f]{6})$/.exec(s);
  if (m) return '#' + m[1];
  m = /^#([0-9a-f])([0-9a-f])([0-9a-f])$/.exec(s);
  if (m) return '#' + m[1] + m[1] + m[2] + m[2] + m[3] + m[3];
  m = /^rgba?\(\s*(\d+)[\s,]+(\d+)[\s,]+(\d+)(?:[\s,/]+([\d.]+%?))?\s*\)$/.exec(s);
  if (m) {
    if (m[4] != null && parseFloat(m[4]) === 0) return null;
    return '#' + [m[1], m[2], m[3]].map((x) => Math.min(255, +x).toString(16).padStart(2, '0')).join('');
  }
  return NAMED_COLOURS[s] || null;
}
const sizePx = (v) => {
  const m = /^([\d.]+)\s*(pt|px)?$/.exec(String(v || '').trim());
  if (!m) return null;
  return m[2] === 'pt' ? +m[1] / 0.75 : +m[1];
};
// a border side: "W style colour" in any order
function sideOf(v) {
  if (!v) return null;
  const parts = v
    .trim()
    .toLowerCase()
    .split(/\s+(?![^(]*\))/);
  if (parts.includes('none') || parts.includes('hidden')) return null;
  let w = 1,
    kind = 'solid',
    color = '#000000';
  for (const p of parts) {
    const px = /^[\d.]+(pt|px)$/.test(p) ? sizePx(p) : null;
    if (px != null) w = px;
    else if (
      /^(solid|double|dashed|dotted|hairline|dot-dash|dot-dot-dash|dot-dash-slanted|groove|ridge|inset|outset)$/.test(p)
    )
      kind = p;
    else if (colourOf(p)) color = colourOf(p);
  }
  if (w <= 0) return null;
  const heavy = w >= 1.9 ? 'thick' : w >= 1.2 ? 'medium' : 'thin';
  const style =
    kind === 'double'
      ? 'double'
      : kind === 'hairline'
        ? 'hair'
        : kind === 'dashed'
          ? heavy === 'thin'
            ? 'dashed'
            : 'mediumDashed'
          : kind === 'dotted'
            ? 'dotted'
            : kind === 'dot-dash'
              ? heavy === 'thin'
                ? 'dashDot'
                : 'mediumDashDot'
              : kind === 'dot-dot-dash'
                ? heavy === 'thin'
                  ? 'dashDotDot'
                  : 'mediumDashDotDot'
                : kind === 'dot-dash-slanted'
                  ? 'slantDashDot'
                  : heavy;
  return { style, color };
}
const MSO_NAMED = {
  general: null,
  standard: '#,##0.00',
  fixed: '0.00',
  percent: '0.00%',
  scientific: '0.00E+00',
  'short date': 'yyyy/m/d',
  'medium date': 'd-mmm-yy',
  'long date': 'yyyy"年"m"月"d"日"',
  'short time': 'h:mm',
  'medium time': 'h:mm AM/PM',
  'long time': 'h:mm:ss',
};
/** CSS declarations of a cell as a style object (style.js), or null when they say nothing a cell keeps. */
export function cssStyle(d) {
  const st = {},
    font = {};
  const fam = d['font-family'];
  if (fam) {
    const first = fam
      .split(',')[0]
      .trim()
      .replace(/^["']|["']$/g, '');
    if (first && !/^(serif|sans-serif|monospace|cursive|fantasy|system-ui|inherit|initial)$/i.test(first))
      font.name = first;
  }
  const sz = sizePx(d['font-size']);
  if (sz) font.sz = +(sz * 0.75).toFixed(1);
  if (/^(bold|bolder|[6-9]00)$/.test(d['font-weight'] || '')) font.b = true;
  if (/italic|oblique/.test(d['font-style'] || '')) font.i = true;
  const deco = (d['text-decoration'] || '') + ' ' + (d['text-decoration-line'] || '');
  if (/underline/.test(deco))
    font.u = /double/.test(d['text-underline-style'] || d['text-decoration-style'] || '') ? 'double' : 'single';
  if (/line-through/.test(deco)) font.s = true;
  const col = colourOf(d.color);
  if (col && col !== '#000000') font.color = col;
  if (Object.keys(font).length) st.font = font;
  const bg = d['background-color'] || (d.background && d.background.split(/\s+(?![^(]*\))/).find((p) => colourOf(p)));
  const fill = colourOf(bg);
  if (fill) st.fill = fill;
  const ta = (d['text-align'] || '').toLowerCase();
  if (/^(left|center|right|justify)$/.test(ta)) st.h = ta;
  else if (ta === 'start') st.h = 'left';
  else if (ta === 'end') st.h = 'right';
  const va = (d['vertical-align'] || '').toLowerCase();
  if (va === 'top') st.v = 'top';
  else if (va === 'middle') st.v = 'center';
  if (/^(normal|pre-wrap|break-spaces)$/.test((d['white-space'] || '').toLowerCase())) st.wrap = true;
  const ind = parseInt(d['mso-char-indent-count'], 10);
  if (ind > 0) st.indent = ind;
  const border = {};
  const all = d.border ? sideOf(d.border) : null;
  for (const [k, side] of [
    ['t', 'top'],
    ['r', 'right'],
    ['b', 'bottom'],
    ['l', 'left'],
  ]) {
    const v = d['border-' + side];
    const sd = v != null ? sideOf(v) : all;
    if (sd) border[k] = sd;
  }
  if (Object.keys(border).length) st.border = border;
  const nf = d['mso-number-format'];
  if (nf) {
    const code = cssText(nf),
      named = MSO_NAMED[code.toLowerCase()];
    if (named !== undefined) {
      if (named) st.numFmt = named;
    } else if (code && !/^general$/i.test(code)) st.numFmt = code;
  }
  return Object.keys(st).length ? st : null;
}

// class rules (.xl65 { … }) and element rules (td { … }) of the <style> blocks
function rulesOf(html) {
  const rules = { cls: {}, td: {} };
  const re = /<style[^>]*>([\s\S]*?)<\/style>/gi;
  let m;
  while ((m = re.exec(html))) {
    const css = m[1].replace(/<!--|-->/g, '').replace(/\/\*[\s\S]*?\*\//g, '');
    const rr = /([^{}]+)\{([^}]*)\}/g;
    let r;
    while ((r = rr.exec(css))) {
      const d = declsOf(r[2]);
      for (const sel of r[1].split(',')) {
        const t = sel.trim().toLowerCase();
        const cls = /^(?:td)?\.([\w-]+)$/.exec(t);
        if (cls) rules.cls[cls[1]] = { ...rules.cls[cls[1]], ...d };
        else if (t === 'td' || t === 'th' || t === 'table') rules.td = { ...rules.td, ...d };
      }
    }
  }
  return rules;
}

/**
 * The first table of an HTML clipboard fragment, or null when it has none: { rows, widths, heights, origin }, rows of
 * cells { text, n (from x:num or data-sheets-value), f (data-formula), style, cs, rs } with null where a merged cell
 * covers the place, widths and heights in px (undefined where the table says nothing).
 */
export function readHtml(html) {
  if (!html) return null;
  const start = html.search(/<table\b/i);
  if (start < 0) return null;
  const end = html.indexOf('</table', start);
  const body = html.slice(start, end < 0 ? html.length : end);
  const rules = rulesOf(html);
  const out = [],
    widths = [],
    heights = [];
  let origin = null;
  // the places rowspans of earlier rows still take: taken[r] = Set of columns
  const taken = [];
  let row = null,
    cell = null,
    r = -1,
    col = 0;
  const open = (a, tag) => {
    const base = { ...rules.td };
    for (const k of String(a.class || '').split(/\s+/))
      if (rules.cls[k.toLowerCase()]) Object.assign(base, rules.cls[k.toLowerCase()]);
    const d = { ...base, ...declsOf(a.style) };
    if (tag === 'th' && !d['font-weight']) d['font-weight'] = 'bold';
    if (a.bgcolor && !d['background-color']) d['background-color'] = a.bgcolor;
    // (Excel's text-align:general is no CSS a browser knows: its align attribute is what shows)
    if (a.align && (!d['text-align'] || d['text-align'] === 'general')) d['text-align'] = a.align;
    if (a.valign && !d['vertical-align']) d['vertical-align'] = a.valign;
    let n;
    if (a['x:num'] != null && a['x:num'] !== '' && Number.isFinite(+a['x:num'])) n = +a['x:num'];
    else if (a['data-sheets-value']) {
      try {
        const v = JSON.parse(a['data-sheets-value']);
        if (v && v['1'] === 3 && Number.isFinite(+v['3'])) n = +v['3'];
      } catch {
        // not JSON: the cell's text is all there is
      }
    }
    return {
      text: '',
      n,
      f: a['data-formula'] || undefined,
      style: cssStyle(d),
      cs: Math.max(1, Math.min(16384, parseInt(a.colspan, 10) || 1)),
      rs: Math.max(1, Math.min(100000, parseInt(a.rowspan, 10) || 1)),
    };
  };
  const re = /<(\/?)([a-z][\w:-]*)([^>]*)>|([^<]+)/gi;
  let m;
  while ((m = re.exec(body))) {
    if (m[4] != null) {
      if (cell) cell.text += m[4];
      continue;
    }
    const close = !!m[1],
      tag = m[2].toLowerCase();
    if (!close && tag === 'table') {
      const a = attrsOf(m[3]);
      const o = /^(\d+),(\d+)$/.exec(a['data-origin'] || '');
      if (o) origin = { r: +o[1], c: +o[2] };
      continue;
    }
    if (!close && tag === 'col') {
      const a = attrsOf(m[3]),
        d = declsOf(a.style),
        w = sizePx(d.width) ?? sizePx(a.width),
        span = Math.max(1, parseInt(a.span, 10) || 1);
      for (let i = 0; i < span; i++) widths.push(w || undefined);
      continue;
    }
    if (tag === 'tr') {
      if (close) {
        row = null;
        continue;
      }
      r++;
      row = out[r] = out[r] || [];
      col = 0;
      const a = attrsOf(m[3]),
        h = sizePx(declsOf(a.style).height) ?? sizePx(a.height);
      heights[r] = h || undefined;
      continue;
    }
    if (tag === 'td' || tag === 'th') {
      if (close) {
        cell = null;
        continue;
      }
      if (!row) {
        r++;
        row = out[r] = out[r] || [];
        col = 0;
      }
      while (taken[r] && taken[r].has(col)) col++;
      cell = open(attrsOf(m[3]), tag);
      row[col] = cell;
      for (let i = 0; i < cell.rs; i++)
        for (let j = 0; j < cell.cs; j++) {
          if (!i && !j) continue;
          (taken[r + i] || (taken[r + i] = new Set())).add(col + j);
          const rr = out[r + i] || (out[r + i] = []);
          rr[col + j] = null;
        }
      col += cell.cs;
      continue;
    }
    if (!cell) continue;
    if (tag === 'br' && !close) cell.text += '\n';
    else if (close && (tag === 'p' || tag === 'div') && cell.text && !cell.text.endsWith('\n')) cell.text += '\n';
  }
  if (r < 0) return null;
  // text as a browser shows it: runs of white space are one space, a <br> a line break
  for (const rw of out)
    for (let i = 0; i < (rw ? rw.length : 0); i++) {
      const x = rw[i];
      if (!x) {
        if (x === undefined) rw[i] = { text: '', style: null, cs: 1, rs: 1 };
        continue;
      }
      x.text = entities(x.text)
        .split('\n')
        .map((line) => line.replace(/[ \t\r\n\f]+/g, ' ').trim())
        .join('\n')
        .replace(/\n+$/, '');
    }
  for (let i = 0; i < out.length; i++) if (!out[i]) out[i] = [];
  return { rows: out, widths, heights, origin };
}

/**
 * A formula moved with a block of cells (a cut and paste, or the block's border dragged): its references to cells inside
 * the block `blk` ({ r, c, r2, c2 }, 0-based) on sheet `name` move by dr rows and dc columns; references elsewhere stay.
 * `here`: the sheet a bare reference means.
 */
export function blockRefs(f, name, here, blk, dr, dc) {
  const REF =
    /((?:'(?:[^']|'')+'|[^\s!'"(),+\-*/&=<>:;]+)!)?(\$?)([A-Z]{1,3})(\$?)(\d+)(?::(\$?)([A-Z]{1,3})(\$?)(\d+))?(?![A-Za-z0-9_(])/g;
  const colNo = (s) => [...s].reduce((v, ch) => v * 26 + ch.charCodeAt(0) - 64, 0) - 1;
  const colName = (i) => {
    let s = '';
    for (let k = i + 1; k > 0; k = Math.floor((k - 1) / 26)) s = String.fromCharCode(65 + ((k - 1) % 26)) + s;
    return s;
  };
  const inBlk = (r, c) => r >= blk.r && r <= blk.r2 && c >= blk.c && c <= blk.c2;
  const one = (seg) =>
    seg.replace(REF, (all, sh, d1, c1, d2, r1, d3, c2, d4, r2) => {
      const target = sh ? sh.slice(0, -1).replace(/^'|'$/g, '').replace(/''/g, "'") : here;
      if (target == null || target.toLowerCase() !== String(name).toLowerCase()) return all;
      const a = { r: +r1 - 1, c: colNo(c1) },
        b = c2 ? { r: +r2 - 1, c: colNo(c2) } : null;
      const w = (p, x, y) => x + colName(p.c + dc) + y + (p.r + dr + 1);
      if (!b) return inBlk(a.r, a.c) ? (sh || '') + w(a, d1, d2) : all;
      return inBlk(a.r, a.c) && inBlk(b.r, b.c) ? (sh || '') + w(a, d1, d2) + ':' + w(b, d3, d4) : all;
    });
  return String(f).replace(/("(?:[^"]|"")*")|([^"]+)/g, (all, q, rest) => (rest == null ? all : one(rest)));
}

/** A sheet name as a formula writes it: in quotes when it holds anything but letters, digits, _ and ., starts with a
 *  digit, or could be read as a cell reference. */
export const quotedSheet = (name) =>
  /^[\p{L}_][\p{L}\p{N}_.]*$/u.test(name) && !/^[A-Za-z]{1,3}\d+$/.test(name) && !/^R\d*C\d*$/i.test(name)
    ? name
    : `'${String(name).replace(/'/g, "''")}'`;
/** Formula `f` with its references to sheet `from` pointing at sheet `to` (renamed). Text in quotes is never touched. */
export function renameRefs(f, from, to) {
  const re = /('(?:[^']|'')+'|[^\s!'"(),+\-*/&=<>:;{}[\]]+)!/g;
  const low = String(from).toLowerCase();
  return String(f).replace(/("(?:[^"]|"")*")|([^"]+)/g, (all, q, rest) =>
    rest == null
      ? all
      : rest.replace(re, (m, sh) => {
          const name = sh[0] === "'" ? sh.slice(1, -1).replace(/''/g, "'") : sh;
          return name.toLowerCase() === low ? quotedSheet(to) + '!' : m;
        })
  );
}
