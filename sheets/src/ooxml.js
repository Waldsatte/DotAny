// The parts of an XLSX package around its cells: XML read as text, colours (theme, indexed, tint), pictures, shapes
// and charts in a sheet's drawing, and notes (comments, their VML shapes, threaded comments). Read into the sheet's
// layers (see xlsx.js) and written back from them when they changed.
import { strFromU8 } from 'fflate';
import { colName, colNo, moveRefs } from './sheet.js';

// ---------- XML as text ----------
export const unesc = (s) =>
  s.indexOf('&') < 0 && s.indexOf('_x') < 0
    ? s
    : s
        .replace(/&(lt|gt|amp|quot|apos|#\d+|#x[0-9a-fA-F]+);/g, (m, e) =>
          e === 'lt'
            ? '<'
            : e === 'gt'
              ? '>'
              : e === 'amp'
                ? '&'
                : e === 'quot'
                  ? '"'
                  : e === 'apos'
                    ? "'"
                    : String.fromCodePoint(e[1] === 'x' ? parseInt(e.slice(2), 16) : +e.slice(1))
        )
        .replace(/_x([0-9A-Fa-f]{4})_/g, (m, h) => String.fromCharCode(parseInt(h, 16)));
export const esc = (s) =>
  String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/_(x[0-9A-Fa-f]{4}_)/g, '_x005F_$1')
    .replace(
      /[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g,
      (c) => '_x' + c.charCodeAt(0).toString(16).padStart(4, '0').toUpperCase() + '_'
    );
export const escAttr = (s) => esc(s).replace(/"/g, '&quot;').replace(/\n/g, '&#10;');
// plain XML escaping, for parts that don't read Excel's _xHHHH_ (relationships, VML)
export const escXml = (s) =>
  String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
// an attribute's value, in double quotes or single: XML allows both and not every program writes Excel's
const attrRes = new Map();
export const attrRe = (name) => {
  let re = attrRes.get(name);
  if (!re) attrRes.set(name, (re = new RegExp('\\s' + name + '\\s*=\\s*(?:"([^"]*)"|\'([^\']*)\')')));
  return re;
};
export const attr = (tag, name) => {
  const m = attrRe(name).exec(tag);
  return m ? unesc(m[1] ?? m[2]) : null;
};
/** One attribute of a tag set to a new value (written as it is: escape it first), added when the tag has none. */
export const setAttr = (tag, name, value) => {
  if (attrRe(name).test(tag))
    return tag.replace(attrRe(name), (all) => {
      const q = all.trimEnd().slice(-1);
      return all.slice(0, all.indexOf('=') + 1) + q + value + q;
    });
  const m = /\s*(\/?>)$/.exec(tag);
  return tag.slice(0, m.index) + ` ${name}="${value}"` + tag.slice(m.index);
};
export const dropAttr = (tag, name) => tag.replace(attrRe(name), '');
export const texts = (xml) => {
  let out = '';
  const re = /<(?:\w+:)?t(?:\s[^>]*)?(?:\/>|>([\s\S]*?)<\/(?:\w+:)?t>)/g;
  let m;
  while ((m = re.exec(xml))) out += unesc(m[1] || '');
  return out;
};
export const join = (base, target) => {
  if (target.startsWith('/')) return target.slice(1);
  const parts = base.split('/');
  parts.pop();
  for (const p of target.split('/')) {
    if (p === '..') parts.pop();
    else if (p !== '.') parts.push(p);
  }
  return parts.join('/');
};
// the path of `target` as written in a relationship of part `base`
export const relTarget = (base, target) => {
  const a = base.split('/').slice(0, -1),
    b = target.split('/');
  let i = 0;
  while (i < a.length && i < b.length - 1 && a[i] === b[i]) i++;
  return '../'.repeat(a.length - i) + b.slice(i).join('/');
};
export const relsPath = (part) => {
  const at = part.lastIndexOf('/');
  return part.slice(0, at) + '/_rels/' + part.slice(at + 1) + '.rels';
};
export const relsOf = (files, part) => {
  const p = relsPath(part);
  return files[p] ? strFromU8(files[p]) : '';
};
export const relList = (xml) => {
  const out = [];
  const re = /<Relationship\b[^>]*>/g;
  let m;
  while ((m = re.exec(xml || '')))
    out.push({
      id: attr(m[0], 'Id'),
      type: attr(m[0], 'Type') || '',
      target: attr(m[0], 'Target') || '',
      mode: attr(m[0], 'TargetMode'),
    });
  return out;
};

/**
 * The child elements of an element's content, from `from` up to the end tag that closes it: [{ local, start, end }]
 * (local = the name without its prefix). Comments, processing instructions and CDATA are skipped.
 */
export function children(xml, from = 0, to = xml.length) {
  const out = [];
  const re = /<(\/?)([\w.-]+:)?([\w.-]+)[^>]*?(\/?)>|<!--[\s\S]*?-->|<\?[\s\S]*?\?>|<!\[CDATA\[[\s\S]*?\]\]>/g;
  re.lastIndex = from;
  let depth = 0,
    cur = null,
    m;
  while ((m = re.exec(xml)) && m.index < to) {
    if (m[3] == null) continue;
    if (m[1]) {
      if (depth === 0) break;
      depth--;
      if (depth === 0 && cur) {
        cur.end = m.index + m[0].length;
        out.push(cur);
        cur = null;
      }
    } else if (m[4]) {
      if (depth === 0) out.push({ local: m[3], start: m.index, end: m.index + m[0].length });
    } else {
      if (depth === 0) cur = { local: m[3], start: m.index, end: -1 };
      depth++;
    }
  }
  return out;
}
/** The first element named `local` (any prefix) in `xml` at or after `from`: { start, end, open, inner } or null. */
export function findEl(xml, local, from = 0) {
  const re = new RegExp('<([\\w.-]+:)?' + local + '(?=[\\s/>])[^>]*?(/?)>', 'g');
  re.lastIndex = from;
  const m = re.exec(xml);
  if (!m) return null;
  const open = m[0],
    start = m.index;
  if (m[2]) return { start, end: start + open.length, open, inner: '' };
  const tag = (m[1] || '') + local;
  const any = new RegExp('<(/?)' + tag.replace(/[.]/g, '\\.') + '(?=[\\s/>])[^>]*?(/?)>', 'g');
  any.lastIndex = start + open.length;
  let depth = 1,
    n;
  while ((n = any.exec(xml))) {
    if (n[1]) depth--;
    else if (!n[2]) depth++;
    if (!depth) return { start, end: n.index + n[0].length, open, inner: xml.slice(start + open.length, n.index) };
  }
  return { start, end: xml.length, open, inner: xml.slice(start + open.length) };
}
/** Every element named `local` in `xml`, not counting ones nested in another of the same name. */
export function allEl(xml, local) {
  const out = [];
  let at = 0,
    e;
  while ((e = findEl(xml, local, at))) {
    out.push(e);
    at = e.end;
  }
  return out;
}
const elText = (xml, local) => {
  const e = findEl(xml, local);
  return e ? e.inner : null;
};
const valOf = (xml, local) => {
  const e = findEl(xml, local);
  return e ? attr(e.open, 'val') : null;
};

// ---------- colours ----------
const BASE8 = ['000000', 'FFFFFF', 'FF0000', '00FF00', '0000FF', 'FFFF00', 'FF00FF', '00FFFF'];
const PAL56 = [
  '000000',
  'FFFFFF',
  'FF0000',
  '00FF00',
  '0000FF',
  'FFFF00',
  'FF00FF',
  '00FFFF',
  '800000',
  '008000',
  '000080',
  '808000',
  '800080',
  '008080',
  'C0C0C0',
  '808080',
  '9999FF',
  '993366',
  'FFFFCC',
  'CCFFFF',
  '660066',
  'FF8080',
  '0066CC',
  'CCCCFF',
  '000080',
  'FF00FF',
  'FFFF00',
  '00FFFF',
  '800080',
  '800000',
  '008080',
  '0000FF',
  '00CCFF',
  'CCFFFF',
  'CCFFCC',
  'FFFF99',
  '99CCFF',
  'FF99CC',
  'CC99FF',
  'FFCC99',
  '3366FF',
  '33CCCC',
  '99CC00',
  'FFCC00',
  'FF9900',
  'FF6600',
  '666699',
  '969696',
  '003366',
  '339966',
  '003300',
  '333300',
  '993300',
  '993366',
  '333399',
  '333333',
];
/** The 66 indexed colours of a workbook with no palette of its own (64: text, 65: background). */
export const INDEXED = [...BASE8, ...PAL56, '000000', 'FFFFFF'].map((h) => '#' + h.toLowerCase());

const hex2rgb = (h) => {
  const n = parseInt(h.replace('#', ''), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
};
const rgb2hex = (r, g, b) =>
  '#'
  + [r, g, b]
    .map((v) =>
      Math.max(0, Math.min(255, Math.round(v)))
        .toString(16)
        .padStart(2, '0')
    )
    .join('');
function rgb2hsl([r, g, b]) {
  r /= 255;
  g /= 255;
  b /= 255;
  const max = Math.max(r, g, b),
    min = Math.min(r, g, b),
    l = (max + min) / 2;
  if (max === min) return [0, 0, l];
  const d = max - min,
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  const h = max === r ? (g - b) / d + (g < b ? 6 : 0) : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [h / 6, s, l];
}
function hsl2rgb([h, s, l]) {
  if (!s) return [l * 255, l * 255, l * 255];
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s,
    p = 2 * l - q;
  const f = (t) => {
    if (t < 0) t += 1;
    if (t > 1) t -= 1;
    if (t < 1 / 6) return p + (q - p) * 6 * t;
    if (t < 1 / 2) return q;
    if (t < 2 / 3) return p + (q - p) * (2 / 3 - t) * 6;
    return p;
  };
  return [f(h + 1 / 3) * 255, f(h) * 255, f(h - 1 / 3) * 255];
}
/** A colour lightened (tint > 0) or darkened (tint < 0) as SpreadsheetML's tint does it, in HSL lightness. */
export function tintHex(hex, tint) {
  if (!tint) return hex;
  const [h, s, l] = rgb2hsl(hex2rgb(hex));
  const nl = tint < 0 ? l * (1 + tint) : l * (1 - tint) + tint;
  return rgb2hex(...hsl2rgb([h, s, nl]));
}
// DrawingML's modifiers: lumMod/lumOff (lightness), tint (toward white), shade (toward black), in 1/1000 %
function drawMods(hex, xml) {
  let out = hex;
  const re = /<(?:\w+:)?(lumMod|lumOff|tint|shade|satMod)\b[^>]*\bval="(\d+)"/g;
  let m,
    lumMod = 1,
    lumOff = 0,
    any = false;
  while ((m = re.exec(xml))) {
    const v = +m[2] / 100000;
    if (m[1] === 'lumMod') ((lumMod = v), (any = true));
    else if (m[1] === 'lumOff') ((lumOff = v), (any = true));
    else if (m[1] === 'tint') {
      const [r, g, b] = hex2rgb(out);
      out = rgb2hex(255 - (255 - r) * v, 255 - (255 - g) * v, 255 - (255 - b) * v);
    } else if (m[1] === 'shade') {
      const [r, g, b] = hex2rgb(out);
      out = rgb2hex(r * v, g * v, b * v);
    }
  }
  if (any) {
    const [h, s, l] = rgb2hsl(hex2rgb(out));
    out = rgb2hex(...hsl2rgb([h, s, Math.max(0, Math.min(1, l * lumMod + lumOff))]));
  }
  return out;
}

/**
 * A workbook's theme (xl/theme/theme1.xml): `idx` the colours in SpreadsheetML's theme order (0 lt1, 1 dk1, 2 lt2,
 * 3 dk2, 4-9 accent1-6, 10 hlink, 11 folHlink), `named` the same by name (with tx1/bg1/tx2/bg2), and the fonts.
 */
export function readTheme(xml) {
  const named = {};
  const scheme = xml && findEl(xml, 'clrScheme');
  for (const k of [
    'dk1',
    'lt1',
    'dk2',
    'lt2',
    'accent1',
    'accent2',
    'accent3',
    'accent4',
    'accent5',
    'accent6',
    'hlink',
    'folHlink',
  ]) {
    const e = scheme && findEl(scheme.inner, k);
    let hex = null;
    if (e) {
      const srgb = /<(?:\w+:)?srgbClr\b[^>]*\bval="([0-9A-Fa-f]{6})"/.exec(e.inner),
        sys = /<(?:\w+:)?sysClr\b[^>]*\blastClr="([0-9A-Fa-f]{6})"/.exec(e.inner);
      hex = '#' + ((srgb && srgb[1]) || (sys && sys[1]) || '000000').toLowerCase();
    }
    named[k] = hex || DEFAULT_THEME[k];
  }
  named.tx1 = named.dk1;
  named.bg1 = named.lt1;
  named.tx2 = named.dk2;
  named.bg2 = named.lt2;
  const idx = [
    'lt1',
    'dk1',
    'lt2',
    'dk2',
    'accent1',
    'accent2',
    'accent3',
    'accent4',
    'accent5',
    'accent6',
    'hlink',
    'folHlink',
  ].map((k) => named[k]);
  const font = (which) => {
    const f = xml && findEl(xml, which);
    if (!f) return null;
    const latin = /<(?:\w+:)?latin\b[^>]*\btypeface="([^"]*)"/.exec(f.inner),
      hans = /<(?:\w+:)?font\b[^>]*\bscript="Hans"[^>]*\btypeface="([^"]*)"/.exec(f.inner),
      ea = /<(?:\w+:)?ea\b[^>]*\btypeface="([^"]+)"/.exec(f.inner);
    return { latin: latin && latin[1], ea: (ea && ea[1]) || (hans && hans[1]) || null };
  };
  return { idx, named, minor: font('minorFont'), major: font('majorFont') };
}
const DEFAULT_THEME = {
  dk1: '#000000',
  lt1: '#ffffff',
  dk2: '#44546a',
  lt2: '#e7e6e6',
  accent1: '#4472c4',
  accent2: '#ed7d31',
  accent3: '#a5a5a5',
  accent4: '#ffc000',
  accent5: '#5b9bd5',
  accent6: '#70ad47',
  hlink: '#0563c1',
  folHlink: '#954f72',
};
export const defaultTheme = () => readTheme(null);

/**
 * A SpreadsheetML colour element (<color rgb|theme|indexed|auto tint/>, also fgColor, bgColor, tabColor) as
 * '#rrggbb', or null for automatic / none.
 */
export function colorOf(tag, theme, indexed = INDEXED) {
  if (!tag) return null;
  if (attr(tag, 'auto') === '1' || attr(tag, 'auto') === 'true') return null;
  let hex = null;
  const rgb = attr(tag, 'rgb'),
    th = attr(tag, 'theme'),
    ix = attr(tag, 'indexed');
  if (rgb && /^[0-9A-Fa-f]{6,8}$/.test(rgb)) hex = '#' + rgb.slice(-6).toLowerCase();
  else if (th != null) hex = (theme || defaultTheme()).idx[+th] || null;
  else if (ix != null) {
    if (+ix === 64 || +ix === 65 || +ix === 81) return null;
    hex = indexed[+ix] || null;
  }
  if (!hex) return null;
  const tint = +(attr(tag, 'tint') || 0);
  return tint ? tintHex(hex, tint) : hex;
}
/** A DrawingML colour (the content of solidFill and friends: srgbClr, schemeClr, sysClr, prstClr) as '#rrggbb'. */
export function drawColor(xml, theme) {
  if (!xml) return null;
  let m = /<(?:\w+:)?(srgbClr|schemeClr|sysClr|prstClr|scrgbClr)\b([^>]*?)(?:\/>|>([\s\S]*?)<\/(?:\w+:)?\1>)/.exec(xml);
  if (!m) return null;
  const a = ' ' + m[2],
    inner = m[3] || '';
  let hex = null;
  if (m[1] === 'srgbClr') hex = '#' + (attr(a, 'val') || '000000').toLowerCase();
  else if (m[1] === 'sysClr') hex = '#' + (attr(a, 'lastClr') || '000000').toLowerCase();
  else if (m[1] === 'schemeClr') hex = (theme || defaultTheme()).named[attr(a, 'val')] || null;
  else if (m[1] === 'prstClr') hex = PRESET[attr(a, 'val')] || '#000000';
  else if (m[1] === 'scrgbClr')
    hex = rgb2hex(...['r', 'g', 'b'].map((k) => (Math.min(100000, +(attr(a, k) || 0)) / 100000) * 255));
  return hex ? drawMods(hex, inner) : null;
}
const PRESET = {
  black: '#000000',
  white: '#ffffff',
  red: '#ff0000',
  green: '#008000',
  blue: '#0000ff',
  yellow: '#ffff00',
  gray: '#808080',
  orange: '#ffa500',
};

// ---------- measures ----------
/** EMU per pixel at 96 dpi. */
export const EMU = 9525;
const px = (emu) => Math.round(+emu / EMU);

// ---------- drawings: pictures, shapes, text boxes, charts ----------
const MEDIA = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  bmp: 'image/bmp',
  svg: 'image/svg+xml',
  webp: 'image/webp',
  tif: 'image/tiff',
  tiff: 'image/tiff',
  emf: 'image/x-emf',
  wmf: 'image/x-wmf',
};
/** The media type of a picture by its file extension. */
export const mediaType = (ext) => MEDIA[String(ext).toLowerCase()] || 'application/octet-stream';
const b64 = (u8) => {
  if (typeof Buffer !== 'undefined') return Buffer.from(u8).toString('base64');
  let s = '';
  for (let i = 0; i < u8.length; i += 0x8000) s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000));
  return btoa(s);
};
/** A data: URL's bytes as base64 and its file extension: { ext, base64 } (null for anything that isn't one). */
export function dataUrlParts(url) {
  const m = /^data:([^;,]+)(;base64)?,(.*)$/s.exec(String(url || ''));
  if (!m) return null;
  const type = m[1].toLowerCase();
  const ext = Object.keys(MEDIA).find((k) => MEDIA[k] === type) || type.split('/')[1] || 'bin';
  const base64 = m[2] ? m[3] : b64(new TextEncoder().encode(decodeURIComponent(m[3])));
  return { ext: ext === 'jpeg' ? 'jpeg' : ext, base64 };
}

// the cell a pixel position falls in, with the offset into it, by the sheet's column widths and row heights
function cellAtPx(xPx, yPx, geo) {
  let c = 0,
    x = 0;
  while (c < 16383 && x + geo.w(c) <= xPx) x += geo.w(c++);
  let r = 0,
    y = 0;
  while (r < 1048575 && y + geo.h(r) <= yPx) y += geo.h(r++);
  return { r, c, dx: Math.round(xPx - x), dy: Math.round(yPx - y) };
}
const spanPx = (from, to, geo, isRow) => {
  let n = 0;
  if (isRow) for (let r = from.r; r < to.r; r++) n += geo.h(r);
  else for (let c = from.c; c < to.c; c++) n += geo.w(c);
  return n + (isRow ? to.dy - from.dy : to.dx - from.dx);
};
/** A sheet's geometry for placing drawings: w(c), h(r) in px, from its widths and heights (defaults where none). */
export function geometry(s) {
  const dw = s.defW || 64,
    dh = s.defH || 20;
  return {
    w: (c) => (s.colHidden && s.colHidden.has(c) ? 0 : s.widths && s.widths[c] != null ? s.widths[c] : dw),
    h: (r) => (s.rowHidden && s.rowHidden.has(r) ? 0 : s.rowH && s.rowH[r] != null ? s.rowH[r] : dh),
  };
}
const corner = (xml) => {
  if (!xml) return null;
  const n = (k) => +(elText(xml, k) || 0);
  return { r: n('row'), c: n('col'), dx: px(n('colOff')), dy: px(n('rowOff')) };
};
const textOfBody = (xml) => {
  const body = findEl(xml, 'txBody') || findEl(xml, 'rich');
  if (!body) return '';
  return allEl(body.inner, 'p')
    .map((p) =>
      children(p.inner)
        .map((c) => {
          const el = p.inner.slice(c.start, c.end);
          return c.local === 'br' ? '\n' : c.local === 'r' || c.local === 'fld' ? texts(el) : '';
        })
        .join('')
    )
    .join('\n');
};
// a shape's fill and line from its spPr, or from its style's references to the theme
function fillLine(xml, theme) {
  const sp = findEl(xml, 'spPr');
  const spx = sp ? sp.inner : '';
  const style = findEl(xml, 'style');
  let fill = null,
    line = null;
  // the shape's own fill is a direct child of spPr: the line's fill sits inside a:ln
  const lnEl = findEl(spx, 'ln');
  const own = lnEl ? spx.slice(0, lnEl.start) + spx.slice(lnEl.end) : spx;
  if (/<(?:\w+:)?noFill\b/.test(own)) fill = 'none';
  else {
    const f = findEl(own, 'solidFill') || findEl(own, 'gradFill');
    if (f) fill = drawColor(f.inner, theme);
    else if (style) {
      const ref = findEl(style.inner, 'fillRef');
      if (ref && +(attr(ref.open, 'idx') || 0) > 0) fill = drawColor(ref.inner, theme);
    }
  }
  if (lnEl && /<(?:\w+:)?noFill\b/.test(lnEl.inner)) line = 'none';
  else {
    const f = lnEl && findEl(lnEl.inner, 'solidFill');
    if (f) line = drawColor(f.inner, theme);
    else if (style) {
      const ref = findEl(style.inner, 'lnRef');
      if (ref && +(attr(ref.open, 'idx') || 0) > 0) line = drawColor(ref.inner, theme);
    }
  }
  return { fill, line };
}
const CONTENT = ['kind', 'name', 'src', 'text', 'fill', 'line', 'shape', 'chart'];
/** What of a drawing object is its content (as opposed to where it is), copied, for telling later whether it changed. */
export const objContent = (o) => {
  const out = {};
  for (const k of CONTENT) if (o[k] !== undefined) out[k] = deepCopy(o[k]);
  return out;
};
export const deepCopy = (x) => {
  if (x == null || typeof x !== 'object') return x;
  if (Array.isArray(x)) return x.map(deepCopy);
  const o = {};
  for (const k of Object.keys(x)) if (k[0] !== '_') o[k] = deepCopy(x[k]);
  return o;
};
/** Whether two values are equal, keys starting with _ (what the file kept) aside. */
export function same(a, b) {
  if (a === b) return true;
  if (a == null || b == null || typeof a !== 'object' || typeof b !== 'object') {
    if (a == null && b == null) return true;
    return false;
  }
  if (a instanceof Map || b instanceof Map) {
    if (!(a instanceof Map && b instanceof Map) || a.size !== b.size) return false;
    for (const [k, v] of a) if (!same(v, b.get(k))) return false;
    return true;
  }
  if (a instanceof Set || b instanceof Set) {
    if (!(a instanceof Set && b instanceof Set) || a.size !== b.size) return false;
    for (const v of a) if (!b.has(v)) return false;
    return true;
  }
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  const ka = Object.keys(a).filter((k) => k[0] !== '_' && a[k] !== undefined),
    kb = Object.keys(b).filter((k) => k[0] !== '_' && b[k] !== undefined);
  if (ka.length !== kb.length) return false;
  for (const k of ka) if (!same(a[k], b[k])) return false;
  return true;
}
/** Whether a drawing object's content is still what was read from the file. */
export const objUnchanged = (o) => !!o._orig && same(objContent(o), o._orig);

/**
 * The objects of a sheet's drawing part: pictures (`src` a data: URL; null for EMF/WMF, kept as they are), shapes,
 * text boxes and charts (with a chart model), each anchored to cells: `from`/`to` { r, c, dx, dy } in px from the
 * cell's top-left, `w`/`h` in px. A group's members come out one by one with `group` set. What can't be shown is
 * kept as kind 'other'.
 */
export function readDrawing(files, part, theme, geo) {
  const xml = files[part] ? strFromU8(files[part]) : '';
  const rels = relList(relsOf(files, part));
  const relTo = (id) => {
    const r = rels.find((x) => x.id === id);
    return r && r.mode !== 'External' ? join(part, r.target) : null;
  };
  const root = /<([\w.-]+:)?wsDr\b[^>]*>/.exec(xml);
  const objs = [];
  if (!root) return { objs, root: null, rels };
  const kids = children(xml, root.index + root[0].length);
  let gid = 0;
  for (const k of kids) {
    const ax = xml.slice(k.start, k.end);
    const base = { _xml: ax };
    let from, to, w, h;
    if (k.local === 'twoCellAnchor') {
      from = corner(findEl(ax, 'from')?.inner);
      to = corner(findEl(ax, 'to')?.inner);
      base._anchor = 'two';
      base._editAs = attr(findEl(ax, 'twoCellAnchor').open, 'editAs');
    } else if (k.local === 'oneCellAnchor') {
      from = corner(findEl(ax, 'from')?.inner);
      const ext = findEl(ax, 'ext');
      w = ext ? px(attr(ext.open, 'cx')) : 0;
      h = ext ? px(attr(ext.open, 'cy')) : 0;
      base._anchor = 'one';
    } else if (k.local === 'absoluteAnchor') {
      const pos = findEl(ax, 'pos'),
        ext = findEl(ax, 'ext');
      from = cellAtPx(px(attr(pos.open, 'x')), px(attr(pos.open, 'y')), geo);
      w = ext ? px(attr(ext.open, 'cx')) : 0;
      h = ext ? px(attr(ext.open, 'cy')) : 0;
      base._anchor = 'abs';
    } else {
      // mc:AlternateContent (form controls, slicers, new kinds of shapes) and anything else: kept, not shown
      objs.push({
        id: 'x' + objs.length,
        kind: 'other',
        from: { r: 0, c: 0, dx: 0, dy: 0 },
        w: 0,
        h: 0,
        _xml: ax,
        _keep: true,
        _orig: { kind: 'other' },
      });
      continue;
    }
    if (from && to) {
      w = spanPx(from, to, geo, false);
      h = spanPx(from, to, geo, true);
    }
    // the anchor's one object: pic, sp, cxnSp, graphicFrame, grpSp, contentPart
    const inner = children(ax, findEl(ax, k.local).start + findEl(ax, k.local).open.length).find((c) =>
      ['pic', 'sp', 'cxnSp', 'graphicFrame', 'grpSp', 'contentPart'].includes(c.local)
    );
    const body = inner ? ax.slice(inner.start, inner.end) : '';
    const one = (local, xml, extra) => {
      const nv = findEl(xml, 'cNvPr');
      const o = {
        id: nv ? +attr(nv.open, 'id') || objs.length + 1 : objs.length + 1,
        name: nv ? attr(nv.open, 'name') || '' : '',
        from,
        to,
        w,
        h,
        ...base,
        ...extra,
      };
      if (local === 'pic') {
        const blip = findEl(xml, 'blip');
        const rid = blip && (attr(blip.open, 'r:embed') || attr(blip.open, 'r:link'));
        const media = rid && relTo(rid);
        o.kind = 'pic';
        o._rid = rid;
        o._media = media;
        const ext = media ? media.split('.').pop().toLowerCase() : '';
        o.src =
          media && files[media] && !/^(emf|wmf)$/.test(ext)
            ? `data:${mediaType(ext)};base64,${b64(files[media])}`
            : null;
        if (o.src == null && ext) o.fmt = ext;
      } else if (local === 'sp' || local === 'cxnSp') {
        const geom = findEl(xml, 'prstGeom');
        o.kind =
          local === 'sp' && /\btxBox\s*=\s*["'](1|true)["']/.test(findEl(xml, 'cNvSpPr')?.open || '')
            ? 'text'
            : 'shape';
        o.shape = geom ? attr(geom.open, 'prst') : local === 'cxnSp' ? 'line' : 'rect';
        const fl = fillLine(xml, theme);
        o.fill = fl.fill;
        o.line = fl.line;
        o.text = textOfBody(xml);
      } else if (local === 'graphicFrame') {
        const ch = /<(?:\w+:)?chart\b[^>]*\br:id\s*=\s*"([^"]*)"/.exec(xml);
        const p = ch && relTo(ch[1]);
        if (p && files[p]) {
          o.kind = 'chart';
          o._rid = ch[1];
          o._part = p;
          try {
            o.chart = readChart(strFromU8(files[p]), theme);
          } catch {
            o.kind = 'other';
          }
        } else o.kind = 'other';
      } else o.kind = 'other';
      if (o.kind === 'other') o._keep = true;
      o._orig = objContent(o);
      o._place = { from: o.from && { ...o.from }, to: o.to && { ...o.to }, w: o.w, h: o.h };
      return o;
    };
    if (inner && inner.local === 'grpSp') {
      // a group: its members, placed by the group's transform; written back as the group it was
      const g = ++gid;
      const gx = findEl(body, 'grpSpPr');
      const xf = gx && findEl(gx.inner, 'xfrm');
      const num = (el, k, a) => (el ? +(attr(findEl(xf.inner, k)?.open || '', a) || 0) : 0);
      const ext = { x: num(xf, 'ext', 'cx'), y: num(xf, 'ext', 'cy') },
        choff = { x: num(xf, 'chOff', 'x'), y: num(xf, 'chOff', 'y') },
        chext = { x: num(xf, 'chExt', 'cx') || 1, y: num(xf, 'chExt', 'cy') || 1 };
      const flat = (xmlIn) => {
        const list = [];
        const kids2 = children(xmlIn, findEl(xmlIn, 'grpSp').open.length);
        for (const c of kids2) {
          const cx = xmlIn.slice(c.start, c.end);
          if (c.local === 'grpSp') list.push(...flat(cx));
          else if (['pic', 'sp', 'cxnSp', 'graphicFrame'].includes(c.local)) list.push([c.local, cx]);
        }
        return list;
      };
      const members = flat(body);
      const all = members.map((m) => m[1]);
      members.forEach(([local, cx], i) => {
        const cxf = findEl(cx, 'xfrm');
        const co = cxf ? findEl(cxf.inner, 'off') : null,
          ce = cxf ? findEl(cxf.inner, 'ext') : null;
        const sx = ext.x / chext.x || 1,
          sy = ext.y / chext.y || 1;
        const dx = co ? px((+attr(co.open, 'x') - choff.x) * sx) : 0,
          dy = co ? px((+attr(co.open, 'y') - choff.y) * sy) : 0;
        const o = one(local, cx, {
          group: g,
          from: from && { ...from, dx: from.dx + dx, dy: from.dy + dy },
          to: undefined,
          w: ce ? px(+attr(ce.open, 'cx') * sx) : w,
          h: ce ? px(+attr(ce.open, 'cy') * sy) : h,
          // the group's anchor as read, this member's own element in it, and every member's
          _xml: null,
          _gxml: ax,
          _mxml: cx,
          _gall: all,
          _gfrom: from,
          _gto: to,
        });
        objs.push(o);
      });
      continue;
    }
    objs.push(one(inner ? inner.local : '', body));
  }
  return { objs, root: root[0], rels };
}

// ---------- charts ----------
const GROUPS = {
  barChart: 'bar',
  bar3DChart: 'bar',
  lineChart: 'line',
  line3DChart: 'line',
  areaChart: 'area',
  area3DChart: 'area',
  pieChart: 'pie',
  pie3DChart: 'pie',
  doughnutChart: 'pie',
  ofPieChart: 'pie',
  scatterChart: 'scatter',
  radarChart: 'radar',
  bubbleChart: 'scatter',
  stockChart: 'line',
  surfaceChart: 'area',
  surface3DChart: 'area',
};
const LEGEND = { b: 'bottom', t: 'top', r: 'right', l: 'left', tr: 'right' };
const showsValues = (xml) => {
  const d = findEl(xml, 'dLbls');
  return !!d && /<(?:\w+:)?showVal\s+val="(1|true)"/.test(d.inner);
};
/**
 * A chart part (xl/charts/chartN.xml) as a chart model: { type: 'column'|'bar'|'line'|'area'|'pie'|'scatter'|'radar'
 * |'combo', title, legend, labels, grid, stacked, hole, series: [{ name, nameRef, ref, cat, color, type, axis }] }.
 */
export function readChart(xml, theme) {
  const chart = findEl(xml, 'chart');
  const cx = chart ? chart.inner : xml;
  const plot = findEl(cx, 'plotArea');
  const px_ = plot ? plot.inner : '';
  const groups = children(px_).filter((c) => GROUPS[c.local]);
  const axes = children(px_).filter((c) => /^(valAx|catAx|dateAx|serAx)$/.test(c.local));
  const valAxes = axes.filter((a) => a.local === 'valAx').map((a) => px_.slice(a.start, a.end));
  // a group on the secondary axis has none of the first group's value axes (a scatter chart's two value axes are its own
  // x and y, not a second axis; the category axis may be shared)
  const valIds = new Set(valAxes.map((a) => valOf(a, 'axId')));
  const valsOf = (g) =>
    allEl(px_.slice(g.start, g.end), 'axId')
      .map((e) => attr(e.open, 'val'))
      .filter((id) => valIds.has(id));
  const firstVals = groups.length ? valsOf(groups[0]) : [];
  const series = [];
  const kinds = [];
  let labels = false,
    stacked = null,
    hole = false;
  for (const g of groups) {
    const gx = px_.slice(g.start, g.end);
    let kind = GROUPS[g.local];
    if (kind === 'bar') kind = valOf(gx, 'barDir') === 'bar' ? 'bar' : 'column';
    if (g.local === 'doughnutChart') hole = true;
    const grouping = valOf(gx, 'grouping');
    if (grouping === 'stacked' || grouping === 'percentStacked')
      stacked = grouping === 'stacked' ? 'stacked' : 'percent';
    const mine = valsOf(g);
    const axis = firstVals.length && mine.length && !mine.some((id) => firstVals.includes(id)) ? 2 : 1;
    kinds.push(kind);
    if (showsValues(gx.replace(/<(?:\w+:)?ser>[\s\S]*?<\/(?:\w+:)?ser>/g, ''))) labels = true;
    for (const s of allEl(gx, 'ser')) {
      const sx = s.inner;
      const tx = findEl(sx, 'tx');
      const nameRef = tx ? elText(tx.inner, 'f') : null;
      const name = tx ? (findEl(tx.inner, 'v') ? unesc(findEl(tx.inner, 'v').inner) : '') : '';
      const catEl = findEl(sx, 'cat') || findEl(sx, 'xVal');
      const valEl = findEl(sx, 'val') || findEl(sx, 'yVal');
      // the series' own spPr comes before its data points, markers and labels
      const firstSp = findEl(sx, 'spPr');
      const later = ['dPt', 'dLbls', 'marker', 'trendline', 'errBars', 'cat', 'val']
        .map((k) => findEl(sx, k))
        .filter(Boolean)
        .map((e) => e.start);
      const own = firstSp && !later.some((at) => at < firstSp.start) ? firstSp.inner : '';
      let color = null;
      if (own) {
        const ln = findEl(own, 'ln');
        const fill = findEl(ln ? own.slice(0, ln.start) + own.slice(ln.end) : own, 'solidFill');
        const lfill = ln && findEl(ln.inner, 'solidFill');
        color =
          kind === 'line' || kind === 'scatter' || kind === 'radar'
            ? drawColor((lfill || fill || {}).inner, theme)
            : drawColor((fill || lfill || {}).inner, theme);
      }
      if (showsValues(sx)) labels = true;
      // a scatter series: joined by lines when it has a line of its own that isn't turned off, or (with none) when the
      // chart's style draws lines; dots unless its marker is none (or, with no marker, the style draws none)
      let look = null;
      if (kind === 'scatter') {
        const style = valOf(gx, 'scatterStyle') || 'marker';
        const ln = own && findEl(own, 'ln');
        const noLine = !!ln && /<(?:\w+:)?noFill\b/.test(ln.inner);
        const mk = findEl(sx, 'marker');
        const noDot = mk ? /<(?:\w+:)?symbol\s+val="none"/.test(mk.inner) : style === 'line' || style === 'smooth';
        look = { lines: ln ? !noLine : style !== 'marker' && style !== 'none', dots: !noDot };
      }
      series.push({
        ...(look || {}),
        name: unesc(name),
        nameRef: nameRef ? unesc(nameRef) : null,
        ref: valEl ? unesc(elText(valEl.inner, 'f') || '') || null : null,
        cat: catEl ? unesc(elText(catEl.inner, 'f') || '') || null : null,
        color,
        type: kind,
        axis,
      });
    }
  }
  const uniq = [...new Set(kinds)];
  const type = uniq.length > 1 || series.some((s) => s.axis === 2) ? 'combo' : uniq[0] || 'column';
  // the title: rich text, a reference's cached text, or the series name when the chart shows it by itself
  let title = null;
  const t = findEl(cx, 'title');
  const plotStart = plot ? plot.start : cx.length;
  if (t && t.start < plotStart) {
    const rich = findEl(t.inner, 'rich');
    if (rich) title = textOfBody(t.inner);
    else {
      const v = findEl(t.inner, 'v');
      title = v ? unesc(v.inner) : series.length === 1 ? series[0].name : '';
    }
  } else if (valOf(cx, 'autoTitleDeleted') !== '1' && series.length === 1 && type !== 'combo')
    title = series[0].name || null;
  const lg = findEl(cx, 'legend');
  const legend = lg ? LEGEND[valOf(lg.inner, 'legendPos') || 'r'] || 'right' : 'none';
  const grid = valAxes.some((a) => /<(?:\w+:)?majorGridlines\b/.test(a));
  const out = { type, title, legend, labels, grid, series };
  if (stacked) out.stacked = stacked;
  if (hole) out.hole = true;
  return out;
}

const C_NS =
  'xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';
const PALETTE = [
  '#4472c4',
  '#ed7d31',
  '#a5a5a5',
  '#ffc000',
  '#5b9bd5',
  '#70ad47',
  '#264478',
  '#9e480e',
  '#636363',
  '#997300',
];
const hexVal = (h) =>
  String(h || '')
    .replace('#', '')
    .toUpperCase();
/**
 * A chart part written from a chart model. `cache(ref)` gives the cells a reference covers ({ num: bool, values }),
 * so programs that draw charts from the saved values (and don't calculate) show the data; null leaves caches out.
 */
export function chartXml(model, cache = () => null, date1904 = false) {
  const m = model || {};
  const series = m.series || [];
  const kindOf = (s) => {
    const k = m.type === 'combo' ? s.type || 'column' : m.type || 'column';
    return k === 'scatter' || k === 'radar' ? 'line' : k;
  };
  const strRef = (f, tag) => {
    const c = cache(f);
    const pts = c ? c.values.map((v, i) => `<c:pt idx="${i}"><c:v>${esc(String(v ?? ''))}</c:v></c:pt>`).join('') : '';
    return `<c:${tag}><c:strRef><c:f>${esc(f)}</c:f>${c ? `<c:strCache><c:ptCount val="${c.values.length}"/>${pts}</c:strCache>` : ''}</c:strRef></c:${tag}>`;
  };
  const numRef = (f, tag) => {
    const c = cache(f);
    const pts = c
      ? c.values
          .map((v, i) => (typeof v === 'number' && Number.isFinite(v) ? `<c:pt idx="${i}"><c:v>${v}</c:v></c:pt>` : ''))
          .join('')
      : '';
    return `<c:${tag}><c:numRef><c:f>${esc(f)}</c:f>${c ? `<c:numCache><c:formatCode>General</c:formatCode><c:ptCount val="${c.values.length}"/>${pts}</c:numCache>` : ''}</c:numRef></c:${tag}>`;
  };
  const catRef = (f) => {
    const c = cache(f);
    return c && c.num ? numRef(f, 'cat') : strRef(f, 'cat');
  };
  const dl = m.labels
    ? '<c:dLbls><c:showLegendKey val="0"/><c:showVal val="1"/><c:showCatName val="0"/><c:showSerName val="0"/><c:showPercent val="0"/><c:showBubbleSize val="0"/></c:dLbls>'
    : '';
  const ser = (s, i, kind) => {
    const color = hexVal(s.color || PALETTE[i % PALETTE.length]);
    const sp =
      kind === 'line'
        ? `<c:spPr><a:ln w="28575" cap="rnd"><a:solidFill><a:srgbClr val="${color}"/></a:solidFill><a:round/></a:ln></c:spPr><c:marker><c:symbol val="none"/></c:marker>`
        : kind === 'pie'
          ? ''
          : `<c:spPr><a:solidFill><a:srgbClr val="${color}"/></a:solidFill></c:spPr>`;
    const tx = s.nameRef
      ? `<c:tx><c:strRef><c:f>${esc(s.nameRef)}</c:f><c:strCache><c:ptCount val="1"/><c:pt idx="0"><c:v>${esc(s.name || '')}</c:v></c:pt></c:strCache></c:strRef></c:tx>`
      : s.name
        ? `<c:tx><c:v>${esc(s.name)}</c:v></c:tx>`
        : '';
    const inv = kind === 'column' || kind === 'bar' ? '<c:invertIfNegative val="0"/>' : '';
    return `<c:ser><c:idx val="${i}"/><c:order val="${i}"/>${tx}${sp}${inv}${s.cat ? catRef(s.cat) : ''}${s.ref ? numRef(s.ref, 'val') : ''}${kind === 'line' ? '<c:smooth val="0"/>' : ''}</c:ser>`;
  };
  // series grouped by kind and axis, in the order they first appear
  const groups = [];
  series.forEach((s, i) => {
    const kind = kindOf(s),
      axis = s.axis === 2 ? 2 : 1;
    let g = groups.find((x) => x.kind === kind && x.axis === axis);
    if (!g) groups.push((g = { kind, axis, list: [] }));
    g.list.push([s, i]);
  });
  if (!groups.length) groups.push({ kind: kindOf({}), axis: 1, list: [] });
  const AX = { 1: ['500000001', '500000002'], 2: ['500000003', '500000004'] };
  const grouping = m.stacked === 'percent' ? 'percentStacked' : m.stacked ? 'stacked' : null;
  const groupXml = groups
    .map((g) => {
      const sers = g.list.map(([s, i]) => ser(s, i, g.kind)).join('');
      const ax = g.kind === 'pie' ? '' : `<c:axId val="${AX[g.axis][0]}"/><c:axId val="${AX[g.axis][1]}"/>`;
      if (g.kind === 'column' || g.kind === 'bar')
        return `<c:barChart><c:barDir val="${g.kind === 'bar' ? 'bar' : 'col'}"/><c:grouping val="${grouping || 'clustered'}"/><c:varyColors val="0"/>${sers}${dl}<c:gapWidth val="150"/>${grouping ? '<c:overlap val="100"/>' : ''}${ax}</c:barChart>`;
      if (g.kind === 'line')
        return `<c:lineChart><c:grouping val="${grouping || 'standard'}"/><c:varyColors val="0"/>${sers}${dl}<c:marker val="1"/>${ax}</c:lineChart>`;
      if (g.kind === 'area')
        return `<c:areaChart><c:grouping val="${grouping || 'standard'}"/><c:varyColors val="0"/>${sers}${dl}${ax}</c:areaChart>`;
      if (m.hole)
        return `<c:doughnutChart><c:varyColors val="1"/>${sers}${dl}<c:firstSliceAng val="0"/><c:holeSize val="50"/></c:doughnutChart>`;
      return `<c:pieChart><c:varyColors val="1"/>${sers}${dl}<c:firstSliceAng val="0"/></c:pieChart>`;
    })
    .join('');
  const gridXml = m.grid !== false ? '<c:majorGridlines/>' : '';
  const axesXml = [1, 2]
    .filter((a) => groups.some((g) => g.axis === a && g.kind !== 'pie'))
    .map((a) => {
      const horiz = groups.some((g) => g.axis === a && g.kind === 'bar');
      const [cat, val] = AX[a];
      const catPos = horiz ? 'l' : 'b',
        valPos = a === 2 ? (horiz ? 't' : 'r') : horiz ? 'b' : 'l';
      return (
        `<c:catAx><c:axId val="${cat}"/><c:scaling><c:orientation val="minMax"/></c:scaling><c:delete val="${a === 2 ? 1 : 0}"/><c:axPos val="${catPos}"/><c:numFmt formatCode="General" sourceLinked="1"/><c:majorTickMark val="none"/><c:minorTickMark val="none"/><c:tickLblPos val="nextTo"/><c:crossAx val="${val}"/><c:crosses val="autoZero"/><c:auto val="1"/><c:lblAlgn val="ctr"/><c:lblOffset val="100"/><c:noMultiLvlLbl val="0"/></c:catAx>`
        + `<c:valAx><c:axId val="${val}"/><c:scaling><c:orientation val="minMax"/></c:scaling><c:delete val="0"/><c:axPos val="${valPos}"/>${a === 1 ? gridXml : ''}<c:numFmt formatCode="General" sourceLinked="1"/><c:majorTickMark val="none"/><c:minorTickMark val="none"/><c:tickLblPos val="nextTo"/><c:crossAx val="${cat}"/><c:crosses val="${a === 2 ? 'max' : 'autoZero'}"/><c:crossBetween val="between"/></c:valAx>`
      );
    })
    .join('');
  const titleXml =
    m.title != null && m.title !== ''
      ? `<c:title><c:tx><c:rich><a:bodyPr/><a:lstStyle/>${String(m.title)
          .split('\n')
          .map((line) => `<a:p><a:pPr><a:defRPr/></a:pPr><a:r><a:rPr lang="zh-CN"/><a:t>${esc(line)}</a:t></a:r></a:p>`)
          .join('')}</c:rich></c:tx><c:overlay val="0"/></c:title><c:autoTitleDeleted val="0"/>`
      : '<c:autoTitleDeleted val="1"/>';
  const pos = { bottom: 'b', top: 't', right: 'r', left: 'l' }[m.legend];
  const legendXml = pos ? `<c:legend><c:legendPos val="${pos}"/><c:overlay val="0"/></c:legend>` : '';
  return (
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n'
    + `<c:chartSpace ${C_NS}><c:date1904 val="${date1904 ? 1 : 0}"/><c:lang val="zh-CN"/><c:roundedCorners val="0"/>`
    + `<c:chart>${titleXml}<c:plotArea><c:layout/>${groupXml}${axesXml}</c:plotArea>${legendXml}<c:plotVisOnly val="1"/><c:dispBlanksAs val="gap"/></c:chart>`
    + '<c:txPr><a:bodyPr/><a:lstStyle/><a:p><a:pPr><a:defRPr/></a:pPr><a:endParaRPr lang="zh-CN"/></a:p></c:txPr>'
    + '</c:chartSpace>'
  );
}

// ---------- drawing XML written ----------
const cornerXml = (tag, p) =>
  `<xdr:${tag}><xdr:col>${p.c}</xdr:col><xdr:colOff>${Math.round((p.dx || 0) * EMU)}</xdr:colOff><xdr:row>${p.r}</xdr:row><xdr:rowOff>${Math.round((p.dy || 0) * EMU)}</xdr:rowOff></xdr:${tag}>`;
// the corner a box of w×h px reaches from `from`, by the sheet's geometry
export function toCorner(from, w, h, geo) {
  let c = from.c,
    x = from.dx + w;
  // hidden rows and columns (no size) are passed over
  while (c < 16383 && x >= geo.w(c)) x -= geo.w(c++);
  let r = from.r,
    y = from.dy + h;
  while (r < 1048575 && y >= geo.h(r)) y -= geo.h(r++);
  return { r, c, dx: Math.round(x), dy: Math.round(y) };
}
const PRST = new Set([
  'rect',
  'roundRect',
  'ellipse',
  'triangle',
  'rtTriangle',
  'diamond',
  'pentagon',
  'hexagon',
  'octagon',
  'star5',
  'rightArrow',
  'leftArrow',
  'upArrow',
  'downArrow',
  'line',
  'straightConnector1',
  'wedgeRectCallout',
  'wedgeRoundRectCallout',
  'cloud',
  'heart',
  'parallelogram',
  'trapezoid',
  'chevron',
  'homePlate',
  'flowChartProcess',
  'flowChartDecision',
]);
function spXml(o, id) {
  const geom = PRST.has(o.shape) ? o.shape : 'rect';
  const isLine = geom === 'line' || geom === 'straightConnector1';
  const fill =
    o.fill === 'none' || isLine
      ? '<a:noFill/>'
      : o.fill
        ? `<a:solidFill><a:srgbClr val="${hexVal(o.fill)}"/></a:solidFill>`
        : o.kind === 'text'
          ? '<a:solidFill><a:srgbClr val="FFFFFF"/></a:solidFill>'
          : '<a:solidFill><a:srgbClr val="4472C4"/></a:solidFill>';
  const line =
    o.line === 'none'
      ? '<a:ln><a:noFill/></a:ln>'
      : o.line
        ? `<a:ln w="12700"><a:solidFill><a:srgbClr val="${hexVal(o.line)}"/></a:solidFill></a:ln>`
        : o.kind === 'text'
          ? '<a:ln w="9525"><a:solidFill><a:srgbClr val="BFBFBF"/></a:solidFill></a:ln>'
          : '<a:ln w="12700"><a:solidFill><a:srgbClr val="2F528F"/></a:solidFill></a:ln>';
  const textColor =
    o.kind === 'text' || o.fill === 'none' ? '' : '<a:solidFill><a:srgbClr val="FFFFFF"/></a:solidFill>';
  const paras = String(o.text || '')
    .split('\n')
    .map((t) =>
      t
        ? `<a:p><a:r><a:rPr lang="zh-CN" altLang="en-US" sz="1100">${textColor}</a:rPr><a:t>${esc(t)}</a:t></a:r></a:p>`
        : '<a:p><a:endParaRPr lang="zh-CN" altLang="en-US" sz="1100"/></a:p>'
    )
    .join('');
  const xfrm = `<a:xfrm><a:off x="0" y="0"/><a:ext cx="${Math.round((o.w || 0) * EMU)}" cy="${Math.round((o.h || 0) * EMU)}"/></a:xfrm>`;
  return (
    `<xdr:sp macro="" textlink=""><xdr:nvSpPr><xdr:cNvPr id="${id}" name="${escAttr(o.name || (o.kind === 'text' ? 'TextBox ' : 'Shape ') + id)}"/><xdr:cNvSpPr${o.kind === 'text' ? ' txBox="1"' : ''}/></xdr:nvSpPr>`
    + `<xdr:spPr>${xfrm}<a:prstGeom prst="${geom}"><a:avLst/></a:prstGeom>${fill}${line}</xdr:spPr>`
    + `<xdr:txBody><a:bodyPr vertOverflow="clip" horzOverflow="clip" wrap="square" rtlCol="0" anchor="${o.kind === 'text' ? 't' : 'ctr'}"/><a:lstStyle/>${paras}</xdr:txBody></xdr:sp>`
  );
}
const picXml = (o, id, rid) =>
  `<xdr:pic><xdr:nvPicPr><xdr:cNvPr id="${id}" name="${escAttr(o.name || 'Picture ' + id)}"/><xdr:cNvPicPr><a:picLocks noChangeAspect="1"/></xdr:cNvPicPr></xdr:nvPicPr>`
  + `<xdr:blipFill><a:blip xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" r:embed="${rid}"/><a:stretch><a:fillRect/></a:stretch></xdr:blipFill>`
  + `<xdr:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${Math.round((o.w || 0) * EMU)}" cy="${Math.round((o.h || 0) * EMU)}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></xdr:spPr></xdr:pic>`;
const frameXml = (o, id, rid) =>
  `<xdr:graphicFrame macro=""><xdr:nvGraphicFramePr><xdr:cNvPr id="${id}" name="${escAttr(o.name || 'Chart ' + id)}"/><xdr:cNvGraphicFramePr/></xdr:nvGraphicFramePr>`
  + '<xdr:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/></xdr:xfrm><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/chart">'
  + `<c:chart xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" r:id="${rid}"/></a:graphicData></a:graphic></xdr:graphicFrame>`;

/**
 * The far corner of an object: its `to` while that is where it was read (moved with rows and columns) or was set
 * since; worked out from `from`, `w` and `h` once those changed and `to` did not.
 */
export function farCorner(o, geo) {
  const p = o._place;
  const keep = o.to && (!p || !same(o.to, p.to) || (same(o.from, p.from) && o.w === p.w && o.h === p.h));
  if (keep || !geo || o.w == null || o.h == null) return o.to || null;
  return toCorner(o.from || { r: 0, c: 0, dx: 0, dy: 0 }, o.w, o.h, geo);
}
/** An anchor around an object's XML, by where the object is now (two cells when it has `to`, else one and a size). */
export function anchorXml(o, inner, geo) {
  const from = o.from || { r: 0, c: 0, dx: 0, dy: 0 };
  const to = farCorner(o, geo);
  if (to)
    return `<xdr:twoCellAnchor editAs="${o.kind === 'chart' ? 'twoCell' : 'oneCell'}">${cornerXml('from', from)}${cornerXml('to', to)}${inner}<xdr:clientData/></xdr:twoCellAnchor>`;
  return `<xdr:oneCellAnchor>${cornerXml('from', from)}<xdr:ext cx="${Math.round((o.w || 0) * EMU)}" cy="${Math.round((o.h || 0) * EMU)}"/>${inner}<xdr:clientData/></xdr:oneCellAnchor>`;
}
// an anchor kept from the file, moved and sized to where the object is now
export function reanchor(o, xml, geo) {
  // a group is written where the group was (moved with its rows and columns); its members are not placed one by one
  const fromNow = o.group ? o._gfrom : o.from;
  const toNow = o.group ? o._gto : o.to;
  let out = xml;
  const swap = (local, p) => {
    const e = findEl(out, local);
    if (!e || !p) return;
    const pre = /^<([\w.-]+:)?/.exec(e.open)[1] || '';
    const n = (k, v) => `<${pre}${k}>${v}</${pre}${k}>`;
    out =
      out.slice(0, e.start)
      + `<${pre}${local}>${n('col', p.c)}${n('colOff', Math.round((p.dx || 0) * EMU))}${n('row', p.r)}${n('rowOff', Math.round((p.dy || 0) * EMU))}</${pre}${local}>`
      + out.slice(e.end);
  };
  if (o._anchor === 'abs') {
    // a picture placed by position alone is placed by its cell instead once it moved
    const pos = findEl(out, 'pos');
    if (pos && geo) {
      let x = 0,
        y = 0;
      for (let c = 0; c < fromNow.c; c++) x += geo.w(c);
      for (let r = 0; r < fromNow.r; r++) y += geo.h(r);
      out =
        out.slice(0, pos.start)
        + setAttr(setAttr(pos.open, 'x', Math.round((x + fromNow.dx) * EMU)), 'y', Math.round((y + fromNow.dy) * EMU))
        + out.slice(pos.end);
    }
  } else swap('from', fromNow);
  if (o._anchor === 'two') {
    const to = o.group ? toNow : farCorner(o, geo);
    swap('to', to);
  } else if (!o.group) {
    // the anchor's own size: the first ext after the from (an oneCellAnchor's or absoluteAnchor's)
    const head = findEl(out, 'from') || findEl(out, 'pos');
    const ext = findEl(out, 'ext', head ? head.end : 0);
    if (ext && /<(?:\w+:)?ext\s+cx=/.test(ext.open))
      out =
        out.slice(0, ext.start)
        + setAttr(setAttr(ext.open, 'cx', Math.round((o.w || 0) * EMU)), 'cy', Math.round((o.h || 0) * EMU))
        + out.slice(ext.end);
  }
  return out;
}
/**
 * A shape read from the file with what changed in its model put in: its text (each line a paragraph, in the look of
 * its first run), fill, line and outline. Everything else of it (fonts, effects, its place in a group) stays.
 */
export function editShape(o, xml) {
  const was = o._orig || {};
  let out = xml;
  const swapIn = (el, inner) => out.slice(0, el.start) + inner + out.slice(el.end);
  if (o.text !== was.text) {
    const body = findEl(out, 'txBody');
    if (body) {
      const pre = /^<([\w.-]+:)?/.exec(body.open)[1] || '';
      const a = (/<([\w.-]+:)?p\b/.exec(body.inner) || [])[1] || 'a:';
      const keep = (local) => {
        const e = findEl(body.inner, local);
        return e ? body.inner.slice(e.start, e.end) : '';
      };
      const firstP = findEl(body.inner, 'p');
      const pPr = firstP ? findEl(firstP.inner, 'pPr') : null;
      const rPr = firstP ? findEl(firstP.inner, 'rPr') : null;
      const pPrXml = pPr ? firstP.inner.slice(pPr.start, pPr.end) : '';
      const rPrXml = rPr ? firstP.inner.slice(rPr.start, rPr.end) : '';
      const paras = String(o.text || '')
        .split('\n')
        .map((t) =>
          t ? `<${a}p>${pPrXml}<${a}r>${rPrXml}<${a}t>${esc(t)}</${a}t></${a}r></${a}p>` : `<${a}p>${pPrXml}</${a}p>`
        )
        .join('');
      out = swapIn(
        body,
        `${body.open.replace(/\/>$/, '>')}${keep('bodyPr')}${keep('lstStyle')}${paras}</${pre}txBody>`
      );
    }
  }
  const sp = findEl(out, 'spPr');
  if (sp && (o.fill !== was.fill || o.line !== was.line || o.shape !== was.shape)) {
    const pre = /^<([\w.-]+:)?/.exec(sp.open)[1] || '';
    const a = (/<([\w.-]+:)?(?:xfrm|prstGeom|custGeom)\b/.exec(sp.inner) || [])[1] || 'a:';
    let inner = sp.inner;
    if (o.shape !== was.shape && o.shape)
      inner = inner.replace(/(<(?:\w+:)?prstGeom\b[^>]*\bprst=")[^"]*(")/, (all, x, y) => x + o.shape + y);
    const ln = findEl(inner, 'ln');
    const lnXml = ln ? inner.slice(ln.start, ln.end) : '';
    let own = ln ? inner.slice(0, ln.start) + '\u0000' + inner.slice(ln.end) : inner + '\u0000';
    if (o.fill !== was.fill) {
      own = own.replace(
        /<((?:\w+:)?)(noFill|solidFill|gradFill|pattFill|blipFill|grpFill)\b[^>]*?(\/>|>[\s\S]*?<\/\1\2>)/,
        ''
      );
      const fill =
        o.fill === 'none'
          ? `<${a}noFill/>`
          : o.fill
            ? `<${a}solidFill><${a}srgbClr val="${String(o.fill).replace('#', '').toUpperCase()}"/></${a}solidFill>`
            : '';
      // a fill comes after the geometry
      const geom = /<\/(?:\w+:)?(?:prstGeom|custGeom)>|<(?:\w+:)?prstGeom\b[^>]*\/>/.exec(own);
      own = geom
        ? own.slice(0, geom.index + geom[0].length) + fill + own.slice(geom.index + geom[0].length)
        : fill + own;
    }
    let lnNew = lnXml;
    if (o.line !== was.line) {
      if (o.line === 'none') lnNew = `<${a}ln><${a}noFill/></${a}ln>`;
      else if (o.line) {
        const w = ln ? attr(ln.open, 'w') : null;
        lnNew = `<${a}ln${w ? ` w="${w}"` : ' w="12700"'}><${a}solidFill><${a}srgbClr val="${String(o.line).replace('#', '').toUpperCase()}"/></${a}solidFill></${a}ln>`;
      } else lnNew = '';
    }
    inner = own.replace('\u0000', lnNew);
    out = out.slice(0, sp.start) + `${sp.open.replace(/\/>$/, '>')}${inner}</${pre}spPr>` + out.slice(sp.end);
  }
  return out;
}
export { spXml, picXml, frameXml };

// ---------- notes ----------
const NOTE_SHAPE = (id, r, c, hidden = true) =>
  `<v:shape id="_x0000_s${id}" type="#_x0000_t202" style='position:absolute;margin-left:59.25pt;margin-top:1.5pt;width:108pt;height:59.25pt;z-index:${id % 1024};visibility:${hidden ? 'hidden' : 'visible'}' fillcolor="infoBackground [80]" strokecolor="none [81]" o:insetmode="auto">`
  + '<v:fill color2="infoBackground [80]"/><v:shadow color="none [81]" obscured="t"/><v:path o:connecttype="none"/>'
  + "<v:textbox style='mso-direction-alt:auto'><div style='text-align:left'></div></v:textbox>"
  + `<x:ClientData ObjectType="Note"><x:MoveWithCells/><x:SizeWithCells/><x:Anchor>${c + 1}, 15, ${Math.max(0, r - 1)}, 10, ${c + 3}, 15, ${r + 3}, 16</x:Anchor><x:AutoFill>False</x:AutoFill><x:Row>${r}</x:Row><x:Column>${c}</x:Column></x:ClientData></v:shape>`;
export const VML_HEAD = (idmap) =>
  '<xml xmlns:v="urn:schemas-microsoft-com:vml" xmlns:o="urn:schemas-microsoft-com:office:office" xmlns:x="urn:schemas-microsoft-com:office:excel">'
  + `<o:shapelayout v:ext="edit"><o:idmap v:ext="edit" data="${idmap}"/></o:shapelayout>`
  + '<v:shapetype id="_x0000_t202" coordsize="21600,21600" o:spt="202" path="m,l,21600r21600,l21600,xe"><v:stroke joinstyle="miter"/><v:path gradientshapeok="t" o:connecttype="rect"/></v:shapetype>';
/**
 * Every shape of a VML drawing (a whole `<v:shape>` element, as text). Excel writes the prefixes v, o and x declared on
 * the root; other writers use prefixes of their own (ns0, ns1…) declared on each element, which the pattern allows.
 */
export const vmlShapes = (xml) =>
  [...String(xml || '').matchAll(/<((?:[\w.-]+:)?)shape\b[\s\S]*?<\/\1shape>/g)].map((m) => m[0]);
/** Whether a VML shape is a note's (its client data says ObjectType="Note"). */
export const isNoteShape = (xml) => /ObjectType\s*=\s*["']Note["']/.test(xml);
/** The cell a note's VML shape belongs to, 'r,c', or null. */
export const noteShapeKey = (xml) => {
  const r = /<(?:[\w.-]+:)?Row>\s*(\d+)/.exec(xml),
    c = /<(?:[\w.-]+:)?Column>\s*(\d+)/.exec(xml);
  return r && c ? +r[1] + ',' + +c[1] : null;
};
/** A VML drawing's root with the v, o and x prefixes the shapes written here use declared on it. */
export const vmlRootNs = (xml) =>
  xml.replace(/<xml\b[^>]*>/, (tag) => {
    for (const [p, uri] of [
      ['v', 'urn:schemas-microsoft-com:vml'],
      ['o', 'urn:schemas-microsoft-com:office:office'],
      ['x', 'urn:schemas-microsoft-com:office:excel'],
    ])
      if (!new RegExp(`\\sxmlns:${p}\\s*=`).test(tag)) tag = tag.replace(/\s*(\/?)>$/, ` xmlns:${p}="${uri}"$1>`);
    return tag;
  });
/** A note's VML shape, moved to (r, c): the one read from the file when there is one, else a new one. */
export function noteShape(old, id, r, c) {
  if (!old) return NOTE_SHAPE(id, r, c);
  return old
    .replace(/(<((?:[\w.-]+:)?)Row>)\s*\d+\s*(<\/\2Row>)/, (all, a, p, b) => a + r + b)
    .replace(/(<((?:[\w.-]+:)?)Column>)\s*\d+\s*(<\/\2Column>)/, (all, a, p, b) => a + c + b)
    .replace(
      /(<((?:[\w.-]+:)?)Anchor>)[^<]*(<\/\2Anchor>)/,
      (all, a, p, b) => `${a}${c + 1}, 15, ${Math.max(0, r - 1)}, 10, ${c + 3}, 15, ${r + 3}, 16${b}`
    )
    .replace(/^(<(?:[\w.-]+:)?shape\b[^>]*\sid=["'])[^"']*(["'])/, `$1_x0000_s${id}$2`);
}

/**
 * A sheet's notes from its comments part (and the threaded comments Excel 365 writes, with who wrote each and when):
 * Map 'r,c' -> { who, time, text, replies: [{ who, time, text }] }, plus what writing them back needs.
 */
export function readNotes(files, sheetPart, rels, persons) {
  const notes = new Map();
  const info = { authors: [], comments: null, threaded: null, vml: null, shapes: new Map(), vmlXml: null };
  const rel = (re) => rels.find((r) => re.test(r.type));
  const cRel = rel(/\/comments$/);
  if (cRel) {
    const p = join(sheetPart, cRel.target);
    info.comments = p;
    const xml = files[p] ? strFromU8(files[p]) : '';
    info.authors = allEl(xml, 'author').map((e) => unesc(e.inner));
    info.commentsXml = xml;
    for (const e of allEl(xml, 'comment')) {
      const ref = attr(e.open, 'ref');
      if (!ref) continue;
      const m = /^\$?([A-Z]+)\$?(\d+)/.exec(ref);
      if (!m) continue;
      const key = +m[2] - 1 + ',' + colNo(m[1]);
      const who = info.authors[+(attr(e.open, 'authorId') || 0)] || '';
      let text = texts(e.inner.replace(/<(?:\w+:)?rPh\b[\s\S]*?<\/(?:\w+:)?rPh>/g, ''));
      // Excel starts a note with its author's name in bold
      if (who && text.startsWith(who + ':')) text = text.slice(who.length + 1).replace(/^\r?\n/, '');
      const note = {
        who: /^tc=/.test(who) ? '' : who,
        time: '',
        text,
        replies: [],
        _xml: xml.slice(e.start, e.end),
        _vmlKey: key,
      };
      note._orig = { who: note.who, time: '', text, replies: [] };
      notes.set(key, note);
    }
  }
  const tRel = rel(/\/threadedComment$/);
  if (tRel) {
    const p = join(sheetPart, tRel.target);
    info.threaded = p;
    const xml = files[p] ? strFromU8(files[p]) : '';
    info.threadedXml = xml;
    const all = allEl(xml, 'threadedComment').map((e) => ({
      ref: attr(e.open, 'ref'),
      id: attr(e.open, 'id'),
      parent: attr(e.open, 'parentId'),
      who: (persons && persons.get(attr(e.open, 'personId'))) || '',
      time: attr(e.open, 'dT') || '',
      text: unesc(findEl(e.inner, 'text')?.inner || ''),
    }));
    for (const t of all) {
      if (t.parent) continue;
      const m = /^\$?([A-Z]+)\$?(\d+)/.exec(t.ref || '');
      if (!m) continue;
      const key = +m[2] - 1 + ',' + colNo(m[1]);
      const replies = all
        .filter((x) => x.parent === t.id)
        .map((x) => ({ who: x.who, time: x.time, text: x.text, _id: x.id }));
      const old = notes.get(key);
      const note = {
        who: t.who,
        time: t.time,
        text: t.text,
        replies,
        _tid: t.id,
        _xml: old ? old._xml : null,
        _vmlKey: key,
      };
      note._orig = {
        who: t.who,
        time: t.time,
        text: t.text,
        replies: replies.map((x) => ({ who: x.who, time: x.time, text: x.text })),
      };
      notes.set(key, note);
    }
  }
  const vRel = rels.find((r) => /\/vmlDrawing$/.test(r.type));
  if (vRel) {
    const p = join(sheetPart, vRel.target);
    info.vml = p;
    const xml = files[p] ? strFromU8(files[p]) : '';
    info.vmlXml = xml;
    for (const sh of vmlShapes(xml)) {
      const key = isNoteShape(sh) && noteShapeKey(sh);
      if (key) info.shapes.set(key, sh);
    }
  }
  return { notes, info };
}
/** Whether a note is still what was read from the file. */
export const noteUnchanged = (n) =>
  !!n._orig
  && same(
    {
      who: n.who,
      time: n.time || '',
      text: n.text,
      replies: (n.replies || []).map((x) => ({ who: x.who, time: x.time || '', text: x.text })),
    },
    n._orig
  );

/** A cell reference "B3" for (r, c). */
export const cellRef = (r, c) => colName(c) + (r + 1);
/** A box { r, c, r2, c2 } as "A1:C3" ("A1" for one cell). */
export const boxRef = (b) =>
  b.r === b.r2 && b.c === b.c2 ? cellRef(b.r, b.c) : cellRef(b.r, b.c) + ':' + cellRef(b.r2, b.c2);
/** "A1:C3" (or "A1", "$A$1", "A:C", "2:4") as a box; null when it is none. */
export function refBox(ref) {
  const m = /^\$?([A-Z]{1,3})?\$?(\d+)?(?::\$?([A-Z]{1,3})?\$?(\d+)?)?$/.exec(String(ref || '').trim());
  if (!m || (!m[1] && !m[2])) return null;
  const [, c1, r1, c2, r2] = m;
  if (c1 && r1) {
    const c = colNo(c1),
      r = +r1 - 1;
    const cc = c2 ? colNo(c2) : c,
      rr = r2 ? +r2 - 1 : r;
    return { r: Math.min(r, rr), c: Math.min(c, cc), r2: Math.max(r, rr), c2: Math.max(c, cc) };
  }
  if (c1) {
    const c = colNo(c1),
      cc = c2 ? colNo(c2) : c;
    return { r: 0, c: Math.min(c, cc), r2: 1048575, c2: Math.max(c, cc) };
  }
  const r = +r1 - 1,
    rr = r2 ? +r2 - 1 : r;
  return { r: Math.min(r, rr), c: 0, r2: Math.max(r, rr), c2: 16383 };
}
/** A list of ranges "A1:B2 D4" as boxes. */
export const sqrefBoxes = (sq) =>
  String(sq || '')
    .split(/\s+/)
    .filter(Boolean)
    .map(refBox)
    .filter(Boolean);
/** Boxes as a list of ranges "A1:B2 D4". */
export const boxesSqref = (list) => (list || []).map(boxRef).join(' ');

/** A formula's references moved for every move recorded in `moves` ({ isRow, at, by }) on sheet `name`. */
export const movedFormula = (f, name, moves) =>
  moves.reduce((t, mv) => moveRefs(t, name, name, mv.isRow, mv.at, mv.by), f);
