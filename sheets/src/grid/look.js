// A cell's look as the grid draws it: the file's font, colours, borders and alignment turned into a few CSS variables
// and classes (styles.css adapts the colours to the dark page), text measured for overflow, "###" and wrapped heights.
import { madeUpRuns } from '@dotany/web/heavier.js';
import { borderWidth } from '../style.js';

/** How light a '#rrggbb' colour is, 0 to 1 (0.5 for anything else). */
export function lum(hex) {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex || '');
  if (!m) return 0.5;
  const n = parseInt(m[1], 16);
  return (0.2126 * (n >> 16) + 0.7152 * ((n >> 8) & 255) + 0.0722 * (n & 255)) / 255;
}

// ---------- text measuring (canvas), cached per font ----------
const meter = document.createElement('canvas').getContext('2d');
let meterFont = '';
const widths = new Map();
let familyStack = '';
/** The page's own text font, as the canvas needs it written out. */
export function pageFamily() {
  if (!familyStack) familyStack = getComputedStyle(document.documentElement).getPropertyValue('--font-text').trim();
  return familyStack || 'sans-serif';
}
/** A canvas font string: weight, style, size in px and family. */
export const fontString = (f) => `${f.i ? 'italic ' : ''}${f.b ? 700 : 400} ${f.px}px ${f.family || pageFamily()}`;
/** The width of a text in px, in a canvas font string. */
export function textWidth(text, font) {
  const key = font + '\u0001' + text;
  let w = widths.get(key);
  if (w === undefined) {
    if (meterFont !== font) {
      meter.font = font;
      meterFont = font;
    }
    w = meter.measureText(text).width;
    if (widths.size > 60000) widths.clear();
    widths.set(key, w);
  }
  return w;
}
// pieces a line may break between: one CJK character, a run of other non-space characters, a run of spaces
const PIECE =
  /[\u2e80-\u9fff\uac00-\ud7af\uf900-\ufaff\uff00-\uffef]|[^\s\u2e80-\u9fff\uac00-\ud7af\uf900-\ufaff\uff00-\uffef]+|\s+/g;
/** How many lines a text takes when wrapped into `width` px (words longer than a line break between characters). */
export function lineCount(text, width, font) {
  if (width <= 4) return String(text).split('\n').length;
  let lines = 0;
  for (const para of String(text).split('\n')) {
    lines++;
    let x = 0;
    for (const p of para.match(PIECE) || []) {
      const w = textWidth(p, font);
      if (/^\s+$/.test(p)) {
        x += w;
        continue;
      }
      if (x + w <= width) {
        x += w;
        continue;
      }
      if (x > 0) {
        lines++;
        x = 0;
      }
      if (w <= width) {
        x = w;
        continue;
      }
      for (const ch of p) {
        const cw = textWidth(ch, font);
        if (x + cw > width && x > 0) {
          lines++;
          x = 0;
        }
        x += cw;
      }
    }
  }
  return lines;
}

// ---------- fonts: the workbook's default font is the page's 13 px text; other sizes keep their proportion ----------
export const BASE_PX = 13;
/** The font of a style as the grid draws it: { px, family (null = the page's), b, i, u, s, color }. */
export function fontOf(style, base) {
  const f = (style && style.font) || {};
  const sz = f.sz || base.sz;
  return {
    px: Math.round(((BASE_PX * sz) / base.sz) * 10) / 10,
    family: f.name && f.name !== base.name ? `"${String(f.name).replace(/["\\]/g, '')}", ${pageFamily()}` : null,
    b: !!f.b,
    i: !!f.i,
    u: f.u && f.u !== 'none' ? f.u : null,
    s: !!f.s,
    // plain black is the default text colour in most files: drawn in the page's, so it turns light at night
    color: f.color && !/^#?0{6}$/i.test(f.color) ? f.color : null,
  };
}
/** Whether a cell's words are bold in a font without a bold face, which the page draws heavier itself (`.heavier`). */
export const needsHeavier = (f, name, text) => !!(f.b && f.family && madeUpRuns(String(text), [name]).length);
/** The workbook's default font (style 0's), the yardstick for every other size. */
export function baseFont(styles) {
  const f = (styles && styles[0] && styles[0].font) || {};
  return { sz: f.sz || 11, name: f.name || 'Calibri' };
}

// ---------- borders ----------
// which of two lines on a shared edge shows: the heavier, as spreadsheets draw it
const RANK = {
  hair: 1,
  dotted: 2,
  dashDotDot: 3,
  dashDot: 3,
  dashed: 3,
  thin: 4,
  mediumDashDotDot: 5,
  mediumDashDot: 5,
  slantDashDot: 5,
  mediumDashed: 5,
  medium: 6,
  double: 7,
  thick: 8,
};
const has = (side) => !!(side && side.style && side.style !== 'none');
/** Of a cell's own side and its neighbour's facing side, the line that is drawn (null for none). */
export function edge(own, other) {
  const a = has(own) ? own : null,
    b = has(other) ? other : null;
  if (!a) return b;
  if (!b) return a;
  return (RANK[b.style] || 4) > (RANK[a.style] || 4) ? b : a;
}
const KIND = {
  dashed: 'dashed',
  dotted: 'dotted',
  hair: 'dotted',
  double: 'double',
  mediumDashed: 'dashed',
  dashDot: 'dashed',
  mediumDashDot: 'dashed',
  dashDotDot: 'dotted',
  mediumDashDotDot: 'dotted',
  slantDashDot: 'dashed',
};
/** A side as a CSS border value. Black or no colour is the page's line colour, so it shows on a dark page too. */
export function borderValue(side) {
  const w = borderWidth(side),
    kind = KIND[side.style] || 'solid',
    c = side.color && !/^#0{6}$/i.test(side.color) ? side.color : 'var(--bd-auto)';
  return `${w}px ${kind} ${c}`;
}
