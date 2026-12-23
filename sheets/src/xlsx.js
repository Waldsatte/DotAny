// XLSX and XLSM, read and written by the page. Reading keeps every cell's own XML beside its value, and reads what a
// sheet holds besides its cells into layers (styles, sizes, merged cells, frozen panes, links, validation, conditional
// formats, notes, pictures and charts, print settings: see readXlsx). Writing puts the XML back for every cell nobody
// changed, rewrites only the sheets and layers that changed (layers.js `touch`), and leaves every other part of the
// package to be copied as it was (shared/table/src/package.rs). When rows or columns come and go, the references in
// what is still written as it was (pivot caches, charts, defined names, tables, untouched layers) are moved.
import { unzipSync, strFromU8, strToU8 } from 'fflate';
import { colNo, colName, moveRefs, shiftFormula, epoch, NEWER, FormulaError, NotSupported } from './sheet.js';
import { builtinFormat } from './numfmt.js';
import { DEFAULT, styleKey, styleId } from './style.js';
import { touchedLayer, LAYERS, bandRefs } from './layers.js';
import { renameRefs, quotedSheet } from './clip.js';
import {
  unesc,
  esc,
  escAttr,
  escXml,
  attr,
  attrRe,
  setAttr,
  dropAttr,
  texts,
  join,
  relTarget,
  relsPath,
  relsOf,
  relList,
  children,
  findEl,
  allEl,
  readTheme,
  colorOf,
  INDEXED,
  readDrawing,
  geometry,
  readNotes,
  noteUnchanged,
  noteShape,
  vmlShapes,
  isNoteShape,
  vmlRootNs,
  VML_HEAD,
  readChart,
  chartXml,
  anchorXml,
  reanchor,
  spXml,
  editShape,
  picXml,
  frameXml,
  objContent,
  objUnchanged,
  dataUrlParts,
  mediaType,
  same,
  deepCopy,
  cellRef,
  boxRef,
  refBox,
  sqrefBoxes,
  boxesSqref,
  movedFormula,
} from './ooxml.js';

const NS_R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const REL = (t) => 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/' + t;
const CT = {
  sheet: 'application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml',
  drawing: 'application/vnd.openxmlformats-officedocument.drawing+xml',
  chart: 'application/vnd.openxmlformats-officedocument.drawingml.chart+xml',
  comments: 'application/vnd.openxmlformats-officedocument.spreadsheetml.comments+xml',
  vml: 'application/vnd.openxmlformats-officedocument.vmlDrawing',
  threaded: 'application/vnd.ms-excel.threadedcomments+xml',
  persons: 'application/vnd.ms-excel.person+xml',
  styles: 'application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml',
};
const XML_HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';

function fmtOfNumFmt(id, code) {
  if (id === 9 || id === 10) return '%';
  if ((id >= 14 && id <= 17) || id === 22) return 'date';
  if (id === 3 || id === 4) return ',';
  if (code) {
    const c = code.replace(/"[^"]*"|\[[^\]]*\]|\\./g, '');
    if (/%/.test(c)) return '%';
    if (/y/i.test(c) || (/d/i.test(c) && /m/i.test(c))) return 'date';
    if (/#,##/.test(c)) return ',';
  }
  return '';
}

// ---------- styles.xml read ----------
const bool = (open) => {
  const v = attr(open, 'val');
  return v == null || v === '1' || v === 'true';
};
function readFont(xml, theme, indexed) {
  const f = {};
  for (const c of children(xml)) {
    const el = xml.slice(c.start, c.end);
    const open = /^<[^>]*>/.exec(el)[0];
    switch (c.local) {
      case 'b':
        if (bool(open)) f.b = true;
        break;
      case 'i':
        if (bool(open)) f.i = true;
        break;
      case 'strike':
        if (bool(open)) f.s = true;
        break;
      case 'u': {
        const v = attr(open, 'val') || 'single';
        if (v !== 'none') f.u = v;
        break;
      }
      case 'sz':
        f.sz = +attr(open, 'val');
        break;
      case 'name':
      case 'rFont':
        f.name = attr(open, 'val');
        break;
      case 'color': {
        const col = colorOf(open, theme, indexed);
        if (col) f.color = col;
        break;
      }
      case 'vertAlign':
        if (attr(open, 'val') !== 'baseline') f.va = attr(open, 'val');
        break;
    }
  }
  return f;
}
function readFill(xml, theme, indexed, dxf) {
  const pf = findEl(xml, 'patternFill');
  if (pf) {
    const type = attr(pf.open, 'patternType');
    const fg = findEl(pf.inner, 'fgColor'),
      bg = findEl(pf.inner, 'bgColor');
    // a differential format's solid fill is its background colour
    if (dxf) {
      if (type && type !== 'solid' && type !== 'none')
        return colorOf(fg?.open, theme, indexed) || colorOf(bg?.open, theme, indexed);
      if (type === 'none') return null;
      return colorOf(bg?.open, theme, indexed) || colorOf(fg?.open, theme, indexed);
    }
    if (!type || type === 'none') return null;
    return colorOf(fg?.open, theme, indexed) || (type === 'solid' ? null : colorOf(bg?.open, theme, indexed));
  }
  const gf = findEl(xml, 'gradientFill');
  if (gf) {
    const stop = findEl(gf.inner, 'stop');
    return stop ? colorOf(findEl(stop.inner, 'color')?.open, theme, indexed) : null;
  }
  return null;
}
function readBorder(xml, theme, indexed) {
  const b = {};
  for (const [k, local] of [
    ['l', 'left'],
    ['r', 'right'],
    ['t', 'top'],
    ['b', 'bottom'],
    ['l', 'start'],
    ['r', 'end'],
  ]) {
    if (b[k]) continue;
    const e = findEl(xml, local);
    const style = e && attr(e.open, 'style');
    if (style && style !== 'none') {
      const side = { style };
      const col = colorOf(findEl(e.inner, 'color')?.open, theme, indexed);
      if (col) side.color = col;
      b[k] = side;
    }
  }
  return b;
}
const fontKey = (f) => styleKey({ font: f || {} });
const borderKey = (b) => styleKey({ border: b || {} });

/** styles.xml as style objects (index = cellXfs index) and what writing more of them needs. */
function readStyles(xml, theme) {
  const meta = {
    xml,
    xfCount: 0,
    fontCount: 0,
    fillCount: 0,
    borderCount: 0,
    dxfCount: 0,
    fontIds: new Map(),
    fillIds: new Map(),
    borderIds: new Map(),
    fmtIds: new Map(),
    dxfIds: new Map(),
    maxFmt: 163,
  };
  const styles = [],
    dxfs = [],
    fmts = [];
  if (!xml) {
    styles.push({ ...DEFAULT, font: { ...DEFAULT.font } });
    return { styles, dxfs, fmts, meta };
  }
  let indexed = INDEXED;
  const ic = findEl(xml, 'indexedColors');
  if (ic) {
    const list = allEl(ic.inner, 'rgbColor').map(
      (e) => '#' + (attr(e.open, 'rgb') || 'FF000000').slice(-6).toLowerCase()
    );
    indexed = list.concat(INDEXED.slice(list.length));
  }
  const custom = {};
  for (const e of allEl(findEl(xml, 'numFmts')?.inner || '', 'numFmt')) {
    const id = +attr(e.open, 'numFmtId'),
      code = attr(e.open, 'formatCode');
    custom[id] = code;
    if (!meta.fmtIds.has(code)) meta.fmtIds.set(code, id);
    if (id > meta.maxFmt) meta.maxFmt = id;
  }
  const list = (container, item) => {
    const c = findEl(xml, container);
    return c ? allEl(c.inner, item) : [];
  };
  const fonts = list('fonts', 'font').map((e) => readFont(e.inner, theme, indexed));
  const fills = list('fills', 'fill').map((e) => readFill(e.inner, theme, indexed, false));
  const borders = list('borders', 'border').map((e) => readBorder(e.inner, theme, indexed));
  meta.fontCount = fonts.length;
  meta.fillCount = fills.length;
  meta.borderCount = borders.length;
  fonts.forEach((f, i) => !meta.fontIds.has(fontKey(f)) && meta.fontIds.set(fontKey(f), i));
  fills.forEach((f, i) => f && !meta.fillIds.has(f) && meta.fillIds.set(f, i));
  borders.forEach((b, i) => !meta.borderIds.has(borderKey(b)) && meta.borderIds.set(borderKey(b), i));
  const xfs = list('cellXfs', 'xf');
  for (const e of xfs) {
    const o = e.open;
    const id = +(attr(o, 'numFmtId') || 0);
    const code = custom[id] ?? builtinFormat(id);
    fmts.push(fmtOfNumFmt(id, code));
    const st = {};
    const font = fonts[+(attr(o, 'fontId') || 0)];
    if (font && Object.keys(font).length) st.font = { ...font };
    const fill = fills[+(attr(o, 'fillId') || 0)];
    if (fill) st.fill = fill;
    const border = borders[+(attr(o, 'borderId') || 0)];
    if (border && Object.keys(border).length) st.border = border;
    if (id && code && !/^general$/i.test(code)) st.numFmt = code;
    const al = findEl(e.inner, 'alignment');
    if (al) {
      const a = al.open;
      const h = attr(a, 'horizontal'),
        v = attr(a, 'vertical');
      if (h && h !== 'general') st.h = h;
      if (v && v !== 'bottom') st.v = v;
      if (attr(a, 'wrapText') === '1' || attr(a, 'wrapText') === 'true') st.wrap = true;
      if (attr(a, 'shrinkToFit') === '1' || attr(a, 'shrinkToFit') === 'true') st.shrink = true;
      if (+(attr(a, 'indent') || 0)) st.indent = +attr(a, 'indent');
      if (+(attr(a, 'textRotation') || 0)) st.rot = +attr(a, 'textRotation');
    }
    // what this model has no field for: such a style is kept for the cells that have it and never shared
    if (/\b(quotePrefix|pivotButton)\s*=\s*["'](1|true)/.test(o) || findEl(e.inner, 'protection')) st._extra = true;
    styles.push(st);
  }
  if (!styles.length) styles.push({ ...DEFAULT, font: { ...DEFAULT.font } });
  meta.xfCount = xfs.length;
  for (const e of list('dxfs', 'dxf')) {
    const d = {};
    const f = findEl(e.inner, 'font');
    if (f) {
      const font = readFont(f.inner, theme, indexed);
      if (Object.keys(font).length) d.font = font;
    }
    const fill = findEl(e.inner, 'fill');
    if (fill) {
      const col = readFill(fill.inner, theme, indexed, true);
      if (col) d.fill = col;
    }
    const b = findEl(e.inner, 'border');
    if (b) {
      const border = readBorder(b.inner, theme, indexed);
      if (Object.keys(border).length) d.border = border;
    }
    const nf = findEl(e.inner, 'numFmt');
    if (nf) d.numFmt = attr(nf.open, 'formatCode');
    if (!meta.dxfIds.has(styleKey(d))) meta.dxfIds.set(styleKey(d), dxfs.length);
    dxfs.push(d);
  }
  meta.dxfCount = dxfs.length;
  return { styles, dxfs, fmts, meta };
}

// ---------- reading ----------
// Some programs (reports made with the Open XML SDK) name a prefix for the format's own elements: <x:worksheet
// xmlns:x="…main"><x:sheetData>. What is written back into a part has none, and the two together are a file no program
// opens, so such a part is read, and kept, as the same XML without the prefix.
const NS_MAIN =
  'http://(?:schemas\\.openxmlformats\\.org/spreadsheetml/2006|purl\\.oclc\\.org/ooxml/spreadsheetml)/main';
const PREFIXED = new RegExp(
  `^[^<]*(?:<[?!][^>]*>\\s*)*<(\\w+):\\w+\\b[^>]*?\\sxmlns:\\1\\s*=\\s*["']${NS_MAIN}["'][^>]*>`
);
function withoutPrefix(files) {
  for (const p of Object.keys(files)) {
    if (!/^xl\/.*\.xml$/i.test(p)) continue;
    // the root is at the start of the part: no need to read a large sheet to see that it has no prefix
    const m = PREFIXED.exec(strFromU8(files[p].subarray(0, 8192), true));
    // (a root that gives the plain names to another vocabulary keeps its prefix)
    if (!m || /\sxmlns\s*=/.test(m[0])) continue;
    files[p] = strToU8(
      strFromU8(files[p])
        .replace(new RegExp(`(<\\/?)${m[1]}:`, 'g'), '$1')
        .replace(new RegExp(`\\sxmlns:${m[1]}(?=\\s*=\\s*["']${NS_MAIN}["'])`), ' xmlns')
    );
  }
  return files;
}

/**
 * An XLSX/XLSM file's sheets. Returns { sheets, styles, dxfs, extras, names, pkg }:
 *   styles: the workbook's styles (index = style id = cellXfs index; see style.js), dxfs: conditional formats' styles.
 *   Each sheet: { name, rows, widths, x, sty, rowSty, colSty, rowH, defH, defW, rowHidden, colHidden, rowLevel,
 *   colLevel, rowCollapsed, colCollapsed, merges, freeze, grid, tab, hidden, links, dv, cf, notes, objs, print } (the
 *   layers of the sheet model; only those the file has are present). `x` is what writing back needs.
 *   The page may add `autoW` {col: px}, widths it guessed for display; patchXlsx does not write those.
 */
export function readXlsx(bytes) {
  const files = withoutPrefix(unzipSync(bytes)),
    text = (p) => (files[p] ? strFromU8(files[p]) : null);
  const wbPart = Object.keys(files).find((p) => p.toLowerCase() === 'xl/workbook.xml');
  const wbXml = text(wbPart);
  if (!wbXml) throw new Error('no workbook');
  const rels = relList(relsOf(files, wbPart));
  if (/<(?:\w+:)?workbookPr\b[^>]*\bdate1904="(1|true)"/.test(wbXml)) epoch.base = 24107;
  else epoch.base = 25569;
  // shared strings: the words of a cell, without the small reading guides some languages add above them
  const shared = [];
  const sstRel = rels.find((r) => /\/sharedStrings$/.test(r.type));
  const sst = sstRel ? text(join(wbPart, sstRel.target)) : null;
  if (sst) {
    const re = /<(?:\w+:)?si>([\s\S]*?)<\/(?:\w+:)?si>|<(?:\w+:)?si\/>/g;
    let m;
    while ((m = re.exec(sst)))
      shared.push(m[1] ? texts(m[1].replace(/<(?:\w+:)?rPh\b[\s\S]*?<\/(?:\w+:)?rPh>/g, '')) : '');
  }
  const themeRel = rels.find((r) => /\/theme$/.test(r.type));
  const theme = readTheme(themeRel ? text(join(wbPart, themeRel.target)) : null);
  const styRel = rels.find((r) => /\/styles$/.test(r.type));
  const stylesPart = styRel ? join(wbPart, styRel.target) : null;
  // a list of styles with nothing in it (one empty element) is read as the one a new workbook starts from: styles added
  // to it need the fonts, fills and base style that every other style names
  if (stylesPart && files[stylesPart]?.length < 4096 && /<styleSheet\b[^>]*\/>\s*$/.test(text(stylesPart)))
    files[stylesPart] = strToU8(EMPTY_STYLES);
  const st = readStyles(stylesPart ? text(stylesPart) : null, theme);
  st.meta.part = stylesPart;
  // people who wrote threaded comments
  const persons = new Map();
  const pRel = rels.find((r) => /\/person$/.test(r.type));
  const personsPart = pRel ? join(wbPart, pRel.target) : null;
  if (personsPart && files[personsPart])
    for (const e of allEl(text(personsPart), 'person'))
      persons.set(attr(e.open, 'id'), attr(e.open, 'displayName') || '');
  // names a formula may use: Revenue for Sales!$F$2:$F$13; a sheet's print titles
  const names = {};
  const printTitles = {};
  {
    const re = /<(?:\w+:)?definedName\b([^>]*)>([\s\S]*?)<\/(?:\w+:)?definedName>/g;
    let m;
    while ((m = re.exec(wbXml))) {
      const local = attr(m[0], 'localSheetId');
      if (local == null) names[attr(m[0], 'name').toUpperCase()] = unesc(m[2]);
      else if (attr(m[0], 'name') === '_xlnm.Print_Titles') printTitles[local] = unesc(m[2]);
    }
  }
  const sheets = [];
  const re = /<(?:\w+:)?sheet\b[^>]*>/g;
  let m,
    index = -1;
  while ((m = re.exec(wbXml))) {
    index++;
    const rid =
        attr(m[0], 'r:id')
        || (/\s\w+:id\s*=\s*(?:"([^"]*)"|'([^']*)')/.exec(m[0]) || []).slice(1).find((v) => v != null),
      rel = rels.find((r) => r.id === rid);
    if (!rel || !/\/worksheet$/.test(rel.type)) continue;
    const part = join(wbPart, rel.target),
      xml = text(part);
    const s = readSheet(attr(m[0], 'name'), part, xml || '<worksheet><sheetData/></worksheet>', shared, st.fmts);
    s.x.wbIndex = index;
    s.x.rid = rid;
    const state = attr(m[0], 'state');
    if (state === 'hidden' || state === 'veryHidden') s.hidden = state;
    readLayers(s, files, { theme, dxfs: st.dxfs, persons, printTitle: printTitles[index] });
    sheets.push(s);
  }
  if (!sheets.length) throw new Error('no sheets');
  const paths = Object.keys(files);
  const extras = {
    charts: paths.filter((p) => /^xl\/charts\/chart\d+\.xml$/i.test(p)).length,
    pivots: paths.filter((p) => /^xl\/pivotTables\/[^/]*\.xml$/i.test(p)).length,
    macros: paths.some((p) => /vbaProject\.bin$/i.test(p)),
  };
  const pkg = {
    files,
    wbPart,
    wbXml,
    styles: st.styles,
    dxfs: st.dxfs,
    styleMeta: st.meta,
    theme,
    persons,
    personsPart,
  };
  return { sheets, styles: st.styles, dxfs: st.dxfs, extras, names, pkg };
}

/**
 * What in a sheet belongs to particular cells and not to its rows as a whole: merged cells, hyperlinks and comments,
 * each { what, ref }. Their addresses are kept outside the cells, so moving rows past one another (a sort) would leave
 * them on the wrong rows. `s` is a sheet as readXlsx gives it, `pkg` the package it came from.
 */
export function cellAnchors(s, pkg) {
  const out = [];
  if (!s.x || !pkg) return out;
  const outside = s.x.xml.slice(0, s.x.dataAt[0]) + s.x.xml.slice(s.x.dataAt[1]);
  let m;
  const own = /<(?:\w+:)?(mergeCell|hyperlink)\b[^>]*>/g;
  while ((m = own.exec(outside))) {
    const ref = attr(m[0], 'ref');
    if (ref) out.push({ what: m[1], ref });
  }
  for (const r of relList(relsOf(pkg.files, s.x.part))) {
    if (!/\/(comments|threadedComment)$/.test(r.type)) continue;
    const p = join(s.x.part, r.target),
      xml = pkg.files[p] ? strFromU8(pkg.files[p]) : '';
    const re = /<(?:\w+:)?(?:comment|threadedComment)\b[^>]*>/g;
    while ((m = re.exec(xml))) {
      const ref = attr(m[0], 'ref');
      if (ref) out.push({ what: 'comment', ref });
    }
  }
  return out;
}

// a column width in characters as the page's px, and back
const W_PX = 7.2;
const ROW_PX = 4 / 3;

function readSheet(name, part, xml, shared, fmts) {
  const rows = [],
    src = [],
    sty = [],
    rowAttr = [],
    widths = {};
  const s = { name, rows, widths, sty };
  const colRaw = [];
  const cm = /<(?:\w+:)?cols>([\s\S]*?)<\/(?:\w+:)?cols>/.exec(xml);
  if (cm) {
    const re = /<(?:\w+:)?col\b[^>]*>/g;
    let m;
    while ((m = re.exec(cm[1]))) {
      const t = m[0];
      const a = +attr(t, 'min') - 1,
        b = Math.min(+attr(t, 'max') - 1, 16383),
        w = attr(t, 'width');
      const hidden = /\shidden\s*=\s*["'](1|true)/.test(t),
        level = +(attr(t, 'outlineLevel') || 0),
        style = attr(t, 'style'),
        collapsed = /\scollapsed\s*=\s*["'](1|true)/.test(t);
      if (!(a >= 0) || !(b >= a)) continue;
      for (let i = a; i <= b; i++) {
        if (w != null) colRaw[i] = +w;
        // a hidden column's width without customWidth is only the default written out
        if (w != null && +w && b - a < 200 && !(hidden && !/\scustomWidth\s*=\s*["'](1|true)/.test(t)))
          widths[i] = Math.round(+w * W_PX);
        if (hidden) (s.colHidden || (s.colHidden = new Set())).add(i);
        if (level) (s.colLevel || (s.colLevel = []))[i] = level;
        if (style != null && +style) (s.colSty || (s.colSty = []))[i] = +style;
        if (collapsed) (s.colCollapsed || (s.colCollapsed = new Set())).add(i);
      }
    }
  }
  const open = /<(?:\w+:)?sheetData\b[^>]*?(\/?)>/.exec(xml);
  let dataAt = [xml.length, xml.length];
  if (open) {
    const start = open.index,
      after = start + open[0].length;
    const shut = open[1] ? null : /<\/(?:\w+:)?sheetData>/g;
    if (shut) shut.lastIndex = after;
    const m = shut && shut.exec(xml);
    dataAt = [start, m ? m.index + m[0].length : after];
    const body = m ? xml.slice(after, m.index) : '';
    const masters = {};
    const rowRe = /<(?:\w+:)?row\b([^>]*?)(?:\/>|>([\s\S]*?)<\/(?:\w+:)?row>)/g;
    let rm,
      nextRow = 0;
    while ((rm = rowRe.exec(body))) {
      const ra = rm[1],
        rAt = attr(' ' + ra, 'r'),
        ri = rAt ? +rAt - 1 : nextRow;
      nextRow = ri + 1;
      const out = (rows[ri] = []),
        so = (src[ri] = []),
        st = (sty[ri] = []);
      const rest = ra.replace(/\s(r|spans)\s*=\s*(?:"[^"]*"|'[^']*')/g, '').trim();
      if (rest) {
        rowAttr[ri] = rest;
        readRowAttr(s, ri, ' ' + rest);
      }
      if (!rm[2]) continue;
      const cRe = /<(?:\w+:)?c\b([^>]*?)(?:\/>|>([\s\S]*?)<\/(?:\w+:)?c>)/g;
      let c,
        nextCol = 0;
      while ((c = cRe.exec(rm[2]))) {
        const ca = ' ' + c[1],
          ref = attr(ca, 'r'),
          ci = ref ? colNo(ref) : nextCol;
        nextCol = ci + 1;
        const type = attr(ca, 't'),
          sa = attr(ca, 's'),
          fmt = fmts[+(sa || 0)] || '',
          inner = c[2] || '';
        so[ci] = c[0];
        if (sa != null) st[ci] = +sa;
        const v = /<(?:\w+:)?v>([\s\S]*?)<\/(?:\w+:)?v>/.exec(inner),
          raw = v ? unesc(v[1]) : '';
        let val;
        if (type === 's') val = (raw !== '' && shared[+raw]) || '';
        else if (type === 'inlineStr') {
          const is = /<(?:\w+:)?is>([\s\S]*?)<\/(?:\w+:)?is>/.exec(inner);
          val = is ? texts(is[1]) : '';
        } else if (type === 'str' || type === 'e') val = raw;
        else if (type === 'b') val = raw === '1' ? 'TRUE' : 'FALSE';
        else val = raw === '' ? '' : { n: +raw, fmt };
        const f = /<(?:\w+:)?f\b([^>]*?)(?:\/>|>([\s\S]*?)<\/(?:\w+:)?f>)/.exec(inner);
        let formula = f && f[2] ? unesc(f[2]) : null;
        if (f && attr(' ' + f[1], 't') === 'shared') {
          const si = attr(' ' + f[1], 'si');
          if (formula) masters[si] = { f: formula, r: ri, c: ci };
          else if (masters[si])
            formula = shiftFormula('=' + masters[si].f, ri - masters[si].r, ci - masters[si].c).slice(1);
        }
        out[ci] = formula ? { f: '=' + formula.replace(/_xlfn\.|_xlws\./g, ''), c: val, fmt } : val;
      }
    }
  }
  for (let i = 0; i < rows.length; i++)
    if (!rows[i]) {
      rows[i] = [];
      src[i] = [];
      sty[i] = [];
    }
  // `sty` is the sheet's own (s.sty); x.sty stays empty: it was where cell styles lived before
  s.x = { part, xml, dataAt, src, sty: [], rowAttr, moves: [], touched: false, layers: new Set(), colRaw };
  return s;
}
// a row's height, hidden state, outline level and style from its attributes
function readRowAttr(s, r, a) {
  const ht = attr(a, 'ht');
  if (ht != null) (s.rowH || (s.rowH = []))[r] = +ht * ROW_PX;
  if (/\shidden\s*=\s*["'](1|true)/.test(a)) (s.rowHidden || (s.rowHidden = new Set())).add(r);
  const lv = attr(a, 'outlineLevel');
  if (lv && +lv) (s.rowLevel || (s.rowLevel = []))[r] = +lv;
  if (/\scollapsed\s*=\s*["'](1|true)/.test(a)) (s.rowCollapsed || (s.rowCollapsed = new Set())).add(r);
  if (/\scustomFormat\s*=\s*["'](1|true)/.test(a)) {
    const st = attr(a, 's');
    if (st != null) (s.rowSty || (s.rowSty = []))[r] = +st;
  }
}

const CF_OPS = {
  greaterThan: 'gt',
  lessThan: 'lt',
  greaterThanOrEqual: 'ge',
  lessThanOrEqual: 'le',
  equal: 'eq',
  notEqual: 'ne',
  between: 'between',
  notBetween: 'notBetween',
};
const CF_TEXT = { containsText: 'text', notContainsText: 'notText', beginsWith: 'begins', endsWith: 'ends' };
// what a cf item holds besides where it is, for telling whether it changed
const cfContent = (o) => {
  const out = {};
  for (const k of Object.keys(o)) if (k !== 'ranges' && k !== 'priority' && k[0] !== '_') out[k] = deepCopy(o[k]);
  return out;
};

// a worksheet fragment's own elements, without extLst (whose Excel 2010 parts use the same names: x14:dataValidations,
// x14:conditionalFormatting) and, before the cells, without the root tag
function topLevel(frag, isHead) {
  const root = isHead ? /<([\w.-]+:)?worksheet\b[^>]*>/.exec(frag) : null;
  const from = root ? root.index + root[0].length : 0;
  return children(frag, from)
    .filter((k) => k.local !== 'extLst')
    .map((k) => frag.slice(k.start, k.end))
    .join('');
}
// everything outside the cells: sheet properties, views, merges, links, validation, conditional formats, notes,
// drawings, print settings
function readLayers(s, files, ctx) {
  const x = s.x,
    head = topLevel(x.xml.slice(0, x.dataAt[0]), true),
    tail = topLevel(x.xml.slice(x.dataAt[1]), false);
  const rels = relList(relsOf(files, x.part));
  x.rels = rels;
  const relOf = (tag) => {
    const id = /\s[\w]+:id\s*=\s*(?:"([^"]*)"|'([^']*)')/.exec(tag);
    const v = id && (id[1] ?? id[2]);
    return v ? rels.find((r) => r.id === v) || null : null;
  };
  // sheet properties: tab colour, outline summary, fit to page
  const pr = findEl(head, 'sheetPr');
  let fitToPage = false;
  if (pr) {
    const tc = findEl(pr.inner, 'tabColor');
    if (tc) {
      const col = colorOf(tc.open, ctx.theme);
      if (col) s.tab = col;
    }
    const ps = findEl(pr.inner, 'pageSetUpPr');
    if (ps && /\sfitToPage\s*=\s*["'](1|true)/.test(ps.open)) fitToPage = true;
  }
  // the first view: gridlines and frozen panes
  const sv = findEl(head, 'sheetView');
  if (sv) {
    if (/\sshowGridLines\s*=\s*["'](0|false)/.test(sv.open)) s.grid = false;
    const pane = findEl(sv.inner, 'pane');
    if (pane && /\sstate\s*=\s*["'](frozen|frozenSplit)/.test(pane.open)) {
      const r = +(attr(pane.open, 'ySplit') || 0),
        c = +(attr(pane.open, 'xSplit') || 0);
      if (r || c) {
        s.freeze = { r: Math.round(r), c: Math.round(c) };
        const tl = refBox(attr(pane.open, 'topLeftCell'));
        if (tl && (tl.r !== s.freeze.r || tl.c !== s.freeze.c)) s.freeze.top = { r: tl.r, c: tl.c };
      }
    }
  }
  const fp = findEl(head, 'sheetFormatPr');
  if (fp) {
    const dh = attr(fp.open, 'defaultRowHeight'),
      dw = attr(fp.open, 'defaultColWidth');
    if (dh != null) s.defH = +dh * ROW_PX;
    if (dw != null) s.defW = Math.round(+dw * W_PX);
    x.defH0 = s.defH;
  }
  // merged cells
  const mc = findEl(tail, 'mergeCells');
  if (mc) {
    s.merges = allEl(mc.inner, 'mergeCell')
      .map((e) => refBox(attr(e.open, 'ref')))
      .filter(Boolean);
  }
  // hyperlinks: to a web address (in the sheet's relationships) or to a place in the workbook
  const hl = findEl(tail, 'hyperlinks');
  if (hl) {
    s.links = new Map();
    for (const e of allEl(hl.inner, 'hyperlink')) {
      const box = refBox(attr(e.open, 'ref'));
      if (!box) continue;
      const rel = relOf(e.open);
      const link = {};
      // a target "#Sheet!A1" (some programs write a place in the workbook so) is a place, not an address
      if (rel && rel.mode === 'External' && rel.target.startsWith('#')) link.loc = rel.target.slice(1);
      else if (rel && rel.mode === 'External') link.url = rel.target;
      const loc = attr(e.open, 'location'),
        tip = attr(e.open, 'tooltip');
      if (loc != null) link.loc = loc;
      if (tip != null) link.tip = tip;
      link._xml = hl.inner.slice(e.start, e.end);
      link._rid = rel ? rel.id : null;
      link._span = { h: box.r2 - box.r, w: box.c2 - box.c };
      link._orig = { url: link.url, loc: link.loc, tip: link.tip };
      s.links.set(box.r + ',' + box.c, link);
    }
  }
  // data validation: lists given in the rule or by a range
  const dvs = findEl(tail, 'dataValidations');
  if (dvs) {
    s.dv = [];
    for (const e of allEl(dvs.inner, 'dataValidation')) {
      const type = attr(e.open, 'type') || 'none';
      const f1 = findEl(e.inner, 'formula1');
      const item = {
        ranges: sqrefBoxes(attr(e.open, 'sqref') || findEl(e.inner, 'sqref')?.inner),
        type,
        list: null,
        src: null,
      };
      if (type === 'list' && f1) {
        const f = unesc(f1.inner).trim();
        const q = /^"([\s\S]*)"$/.exec(f);
        if (q) item.list = q[1].replace(/""/g, '"').split(',');
        else item.src = f.replace(/^=/, '');
      }
      item._xml = dvs.inner.slice(e.start, e.end);
      item._orig = cfContent(item);
      s.dv.push(item);
    }
  }
  // conditional formats: one item per rule
  const cfs = allEl(tail, 'conditionalFormatting');
  if (cfs.length) {
    s.cf = [];
    for (const e of cfs) {
      const ranges = sqrefBoxes(attr(e.open, 'sqref') || findEl(e.inner, 'sqref')?.inner);
      const pivot = /\spivot\s*=\s*["'](1|true)/.test(e.open);
      for (const r of allEl(e.inner, 'cfRule')) {
        const t = attr(r.open, 'type');
        const formulas = allEl(r.inner, 'formula').map((f) => unesc(f.inner));
        const dxf = attr(r.open, 'dxfId');
        const style = dxf != null && ctx.dxfs[+dxf] ? deepCopy(ctx.dxfs[+dxf]) : null;
        const item = { ranges, type: 'other', rule: t };
        if (t === 'dataBar') {
          item.type = 'bar';
          item.color = colorOf(findEl(findEl(r.inner, 'dataBar')?.inner || '', 'color')?.open, ctx.theme);
        } else if (t === 'colorScale') {
          item.type = 'scale';
          item.colors = allEl(findEl(r.inner, 'colorScale')?.inner || '', 'color').map((c) =>
            colorOf(c.open, ctx.theme)
          );
        } else if (t === 'iconSet') {
          item.type = 'icon';
          item.icons = attr(findEl(r.inner, 'iconSet')?.open || '', 'iconSet') || '3TrafficLights1';
        } else if (t === 'cellIs') {
          item.type = 'hi';
          item.op = CF_OPS[attr(r.open, 'operator')] || 'eq';
          item.value = formulas[0] ?? null;
          if (formulas[1] != null) item.value2 = formulas[1];
          item.style = style;
        } else if (t === 'top10') {
          item.type = 'hi';
          item.op = /\sbottom\s*=\s*["'](1|true)/.test(r.open) ? 'bottom' : 'top';
          item.value = +(attr(r.open, 'rank') || 10);
          if (/\spercent\s*=\s*["'](1|true)/.test(r.open)) item.percent = true;
          item.style = style;
        } else if (CF_TEXT[t]) {
          item.type = 'hi';
          item.op = CF_TEXT[t];
          item.value = attr(r.open, 'text') ?? '';
          item.style = style;
        } else if (t === 'duplicateValues' || t === 'uniqueValues') {
          item.type = 'hi';
          item.op = t === 'duplicateValues' ? 'dup' : 'unique';
          item.style = style;
        } else if (t === 'aboveAverage') {
          item.type = 'hi';
          item.op = /\saboveAverage\s*=\s*["'](0|false)/.test(r.open) ? 'below' : 'above';
          item.style = style;
        } else if (t === 'expression') {
          item.type = 'hi';
          item.op = 'expr';
          item.value = formulas[0] ?? null;
          item.style = style;
        } else {
          if (formulas[0] != null) item.value = formulas[0];
          if (style) item.style = style;
        }
        if (pivot) item.pivot = true;
        item.priority = +(attr(r.open, 'priority') || 0);
        item._xml = e.inner.slice(r.start, r.end);
        item._orig = cfContent(item);
        s.cf.push(item);
      }
    }
    // the order Excel applies them in
    s.cf.sort((a, b) => a.priority - b.priority);
  }
  // print settings
  const pm = findEl(tail, 'pageMargins'),
    psu = findEl(tail, 'pageSetup');
  if (pm || psu || fitToPage || ctx.printTitle) {
    const p = {};
    if (pm) {
      const n = (k, d) => +(attr(pm.open, k) ?? d);
      p.margins = {
        l: n('left', 0.7),
        r: n('right', 0.7),
        t: n('top', 0.75),
        b: n('bottom', 0.75),
        header: n('header', 0.3),
        footer: n('footer', 0.3),
      };
    }
    if (psu) {
      if (attr(psu.open, 'orientation') === 'landscape') p.landscape = true;
      const fw = attr(psu.open, 'fitToWidth'),
        fh = attr(psu.open, 'fitToHeight');
      if (fitToPage) {
        p.fit = true;
        if (fw != null && +fw !== 1) p.fitW = +fw;
        if (fh != null && +fh !== 1) p.fitH = +fh;
      }
    } else if (fitToPage) p.fit = true;
    if (ctx.printTitle) {
      const m = /\$(\d+):\$(\d+)/.exec(ctx.printTitle);
      if (m) p.titleRows = [+m[1] - 1, +m[2] - 1];
    }
    s.print = p;
  }
  // notes, threaded comments and their shapes
  const { notes, info } = readNotes(files, x.part, rels, ctx.persons);
  if (notes.size) s.notes = notes;
  x.noteInfo = info;
  // the drawing: pictures, shapes, charts
  const dRel = rels.find((r) => /\/drawing$/.test(r.type));
  if (dRel) {
    const part = join(x.part, dRel.target);
    if (files[part]) {
      const d = readDrawing(files, part, ctx.theme, geometry(s));
      s.objs = d.objs;
      x.drawing = { part, root: d.root, rid: dRel.id };
    }
  }
}

// ---------- writing: the package ----------
// a package being written: parts as text, pictures as base64, parts that go
// the workbook's list of sheets with those of the elements `names` that follow it, empty ones (<definedNames />) too:
// Excel calls a workbook damaged that has its elements in another order than the format's
const afterSheets = (names) =>
  new RegExp(`(<\\/(?:\\w+:)?sheets>(?:\\s*<((?:\\w+:)?(?:${names}))\\b(?:[^>]*\\/>|[^>]*>[\\s\\S]*?<\\/\\2>))*)`);

function packageWriter(files) {
  const parts = {},
    media = {},
    removed = new Set();
  const text = (p) => (parts[p] != null ? parts[p] : removed.has(p) ? null : files[p] ? strFromU8(files[p]) : null);
  const set = (p, t) => {
    removed.delete(p);
    if (t !== text(p) || (!files[p] && parts[p] == null)) parts[p] = t;
  };
  const exists = (p) => parts[p] != null || media[p] != null || (!!files[p] && !removed.has(p));
  const drop = (p) => {
    delete parts[p];
    delete media[p];
    if (files[p]) removed.add(p);
  };
  // the first free name dir/base{n}.ext
  const fresh = (dir, base, ext) => {
    const taken = (n) => {
      const p = `${dir}${base}${n}.${ext}`;
      return exists(p) || Object.keys(files).some((f) => f.toLowerCase() === p.toLowerCase());
    };
    let n = 1;
    while (taken(n)) n++;
    return `${dir}${base}${n}.${ext}`;
  };
  const relsCache = new Map();
  // a part's relationships, changed in memory and written back with save()
  const rels = (part) => {
    let r = relsCache.get(part);
    if (r) return r;
    const p = relsPath(part);
    const xml = text(p);
    const list = relList(xml || '');
    r = {
      list,
      changed: false,
      add(type, target, external) {
        let n = 1;
        while (list.some((x) => x.id === 'rId' + n)) n++;
        const id = 'rId' + n;
        list.push({ id, type: REL(type), target, mode: external ? 'External' : null });
        r.changed = true;
        return id;
      },
      remove(id) {
        const i = list.findIndex((x) => x.id === id);
        if (i >= 0) {
          list.splice(i, 1);
          r.changed = true;
        }
      },
      retarget(id, target) {
        const x = list.find((y) => y.id === id);
        if (x && x.target !== target) {
          x.target = target;
          r.changed = true;
        }
      },
      save() {
        if (!r.changed) return;
        if (!list.length) {
          drop(p);
          return;
        }
        // relationships Excel wrote keep their own text where they did not change
        const old = new Map(relList(xml || '').map((x) => [x.id, x]));
        const raw = new Map();
        if (xml) for (const m of xml.matchAll(/<Relationship\b[^>]*>/g)) raw.set(attr(m[0], 'Id'), m[0]);
        const body = list
          .map((x) => {
            const o = old.get(x.id);
            if (o && o.target === x.target && o.type === x.type && raw.has(x.id)) return raw.get(x.id);
            return `<Relationship Id="${escXml(x.id)}" Type="${escXml(x.type)}" Target="${escXml(x.target)}"${x.mode ? ` TargetMode="${x.mode}"` : ''}/>`;
          })
          .join('');
        set(
          p,
          XML_HEAD
            + `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${body}</Relationships>`
        );
      },
    };
    relsCache.set(part, r);
    return r;
  };
  const types = {
    override(part, ct) {
      const t = text('[Content_Types].xml');
      const name = '/' + part;
      if (new RegExp(`PartName\\s*=\\s*["']${name.replace(/[.[\]]/g, '\\$&')}["']`, 'i').test(t)) return;
      set(
        '[Content_Types].xml',
        t.replace(/<\/Types>\s*$/, () => `<Override PartName="${escXml(name)}" ContentType="${ct}"/></Types>`)
      );
    },
    remove(part) {
      const t = text('[Content_Types].xml');
      set(
        '[Content_Types].xml',
        t.replace(
          new RegExp(`<Override\\b[^>]*PartName\\s*=\\s*["']/${part.replace(/[.[\]]/g, '\\$&')}["'][^>]*/>`, 'gi'),
          ''
        )
      );
    },
    ext(ext, ct) {
      const t = text('[Content_Types].xml');
      if (new RegExp(`Extension\\s*=\\s*["']${ext}["']`, 'i').test(t)) return;
      set('[Content_Types].xml', t.replace(/(<Types\b[^>]*>)/, `$1<Default Extension="${ext}" ContentType="${ct}"/>`));
    },
  };
  // parts something stopped using (a deleted chart, a picture swapped for another). Another drawing may still use the
  // same part, so whether each one goes is settled at the end, by the relationships left in the package.
  const loose = new Set();
  const release = (p) => loose.add(p);
  const sweep = () => {
    while (loose.size) {
      const used = new Set();
      for (const p of new Set([...Object.keys(files), ...Object.keys(parts)])) {
        if (!/(^|\/)_rels\/[^/]*\.rels$/i.test(p)) continue;
        const owner = p.replace(/_rels\/([^/]*)\.rels$/i, '$1');
        if (owner && !exists(owner)) continue;
        for (const r of relList(text(p) || ''))
          if (r.mode !== 'External') used.add(join(owner, r.target).toLowerCase());
      }
      const gone = [...loose].filter((p) => exists(p) && !used.has(p.toLowerCase()));
      loose.clear();
      for (const p of gone) {
        // what only this part used (a chart's own style and colours) is looked at next
        for (const r of relList(text(relsPath(p)) || '')) if (r.mode !== 'External') loose.add(join(p, r.target));
        drop(p);
        drop(relsPath(p));
        types.remove(p);
      }
    }
  };
  const done = () => {
    for (const r of relsCache.values()) r.save();
    sweep();
    return { parts, remove: [...removed], media };
  };
  return { files, parts, media, text, set, exists, drop, release, fresh, rels, types, done };
}

// ---------- writing: styles ----------
const hexArgb = (h) => 'FF' + String(h).replace('#', '').toUpperCase().padStart(6, '0');
const LOCALE_FREE = {
  0: 'General',
  1: '0',
  2: '0.00',
  3: '#,##0',
  4: '#,##0.00',
  9: '0%',
  10: '0.00%',
  11: '0.00E+00',
  12: '# ?/?',
  13: '# ??/??',
  45: 'mm:ss',
  46: '[h]:mm:ss',
  47: 'mm:ss.0',
  48: '##0.0E+0',
  49: '@',
};
const LOCALE_FREE_IDS = new Map(Object.entries(LOCALE_FREE).map(([id, code]) => [code, +id]));
const cjk = (s) => /[\u3000-\u9fff\uff00-\uffef]/.test(s || '');
function fontXml(f, P) {
  const name = f.name || DEFAULT.font.name;
  return (
    `<${P}font>${f.b ? `<${P}b/>` : ''}${f.i ? `<${P}i/>` : ''}${f.s ? `<${P}strike/>` : ''}`
    + (f.u ? (f.u === 'single' ? `<${P}u/>` : `<${P}u val="${escAttr(f.u)}"/>`) : '')
    + (f.va ? `<${P}vertAlign val="${escAttr(f.va)}"/>` : '')
    + `<${P}sz val="${f.sz || 11}"/>${f.color ? `<${P}color rgb="${hexArgb(f.color)}"/>` : ''}<${P}name val="${escAttr(name)}"/>`
    + `<${P}family val="${cjk(name) ? 3 : 2}"/>${cjk(name) ? `<${P}charset val="134"/>` : ''}</${P}font>`
  );
}
const sideXml = (P, tag, sd) =>
  sd && sd.style
    ? `<${P}${tag} style="${escAttr(sd.style)}"><${P}color rgb="${hexArgb(sd.color || '#000000')}"/></${P}${tag}>`
    : `<${P}${tag}/>`;
const borderXml = (b, P) =>
  `<${P}border>${sideXml(P, 'left', b.l)}${sideXml(P, 'right', b.r)}${sideXml(P, 'top', b.t)}${sideXml(P, 'bottom', b.b)}<${P}diagonal/></${P}border>`;
const fillXml = (hex, P) =>
  `<${P}fill><${P}patternFill patternType="solid"><${P}fgColor rgb="${hexArgb(hex)}"/><${P}bgColor indexed="64"/></${P}patternFill></${P}fill>`;
// adds whatever styles and differential formats were made since the file was read to its styles.xml; never reorders
function appendStyles(xml, meta, styles, newDxfs) {
  const P = (/<([\w.-]+:)?styleSheet\b/.exec(xml) || [])[1] || '';
  const add = { numFmts: [], fonts: [], fills: [], borders: [], cellXfs: [], dxfs: [] };
  const counts = { fonts: meta.fontCount, fills: meta.fillCount, borders: meta.borderCount };
  const fmtId = (code) => {
    if (code == null || /^general$/i.test(code)) return 0;
    if (meta.fmtIds.has(code)) return meta.fmtIds.get(code);
    if (LOCALE_FREE_IDS.has(code)) return LOCALE_FREE_IDS.get(code);
    const id = ++meta.maxFmt;
    meta.fmtIds.set(code, id);
    add.numFmts.push(`<${P}numFmt numFmtId="${id}" formatCode="${escAttr(code)}"/>`);
    return id;
  };
  const fontId = (f) => {
    const k = fontKey(f);
    if (meta.fontIds.has(k)) return meta.fontIds.get(k);
    const id = counts.fonts++;
    meta.fontIds.set(k, id);
    add.fonts.push(fontXml(f, P));
    return id;
  };
  const fillId = (hex) => {
    if (!hex) return 0;
    if (meta.fillIds.has(hex)) return meta.fillIds.get(hex);
    const id = counts.fills++;
    meta.fillIds.set(hex, id);
    add.fills.push(fillXml(hex, P));
    return id;
  };
  const borderId = (b) => {
    if (!b || !Object.keys(b).length) {
      const k0 = borderKey({});
      if (meta.borderIds.has(k0)) return meta.borderIds.get(k0);
    }
    const k = borderKey(b || {});
    if (meta.borderIds.has(k)) return meta.borderIds.get(k);
    const id = counts.borders++;
    meta.borderIds.set(k, id);
    add.borders.push(borderXml(b || {}, P));
    return id;
  };
  const baseFont = (styles[0] && styles[0].font) || DEFAULT.font;
  for (let i = meta.xfCount; i < styles.length; i++) {
    const st = styles[i] || {};
    const f = { ...baseFont, ...(st.font || {}) };
    const nf = fmtId(st.numFmt),
      fo = fontId(f),
      fi = fillId(st.fill),
      bo = borderId(st.border);
    const al = [];
    if (st.h) al.push(`horizontal="${escAttr(st.h)}"`);
    if (st.v) al.push(`vertical="${escAttr(st.v)}"`);
    if (st.rot) al.push(`textRotation="${+st.rot}"`);
    if (st.wrap) al.push('wrapText="1"');
    if (st.indent) al.push(`indent="${+st.indent}"`);
    if (st.shrink) al.push('shrinkToFit="1"');
    add.cellXfs.push(
      `<${P}xf numFmtId="${nf}" fontId="${fo}" fillId="${fi}" borderId="${bo}" xfId="0"${nf ? ' applyNumberFormat="1"' : ''}${fo ? ' applyFont="1"' : ''}${fi ? ' applyFill="1"' : ''}${bo ? ' applyBorder="1"' : ''}${al.length ? ` applyAlignment="1"><${P}alignment ${al.join(' ')}/></${P}xf>` : '/>'}`
    );
  }
  for (const d of newDxfs) {
    const f = d.font || {};
    const font =
      d.font && Object.keys(d.font).length
        ? `<${P}font>${f.b ? `<${P}b/>` : ''}${f.i ? `<${P}i/>` : ''}${f.s ? `<${P}strike/>` : ''}${f.u ? `<${P}u/>` : ''}${f.color ? `<${P}color rgb="${hexArgb(f.color)}"/>` : ''}</${P}font>`
        : '';
    const nf = d.numFmt ? `<${P}numFmt numFmtId="${fmtId(d.numFmt)}" formatCode="${escAttr(d.numFmt)}"/>` : '';
    const fill = d.fill
      ? `<${P}fill><${P}patternFill patternType="solid"><${P}fgColor rgb="${hexArgb(d.fill)}"/><${P}bgColor rgb="${hexArgb(d.fill)}"/></${P}patternFill></${P}fill>`
      : '';
    const border = d.border && Object.keys(d.border).length ? borderXml(d.border, P) : '';
    add.dxfs.push(`<${P}dxf>${font}${nf}${fill}${border}</${P}dxf>`);
  }
  // each list grows in place, its count with it; a list the file doesn't have is added where the schema wants it
  const ORDER = [
    'numFmts',
    'fonts',
    'fills',
    'borders',
    'cellStyleXfs',
    'cellXfs',
    'cellStyles',
    'dxfs',
    'tableStyles',
    'colors',
    'extLst',
  ];
  let out = xml;
  for (const k of ['numFmts', 'fonts', 'fills', 'borders', 'cellXfs', 'dxfs']) {
    if (!add[k].length) continue;
    const e = findEl(out, k);
    if (e) {
      const n =
        allEl(e.inner, k === 'numFmts' ? 'numFmt' : k === 'cellXfs' ? 'xf' : k.slice(0, -1)).length + add[k].length;
      const open = setAttr(e.open.replace(/\/>$/, '>'), 'count', n);
      const close = `</${P}${k}>`;
      out = out.slice(0, e.start) + open + e.inner + add[k].join('') + close + out.slice(e.end);
    } else {
      const el = `<${P}${k} count="${add[k].length}">${add[k].join('')}</${P}${k}>`;
      const root = /<([\w.-]+:)?styleSheet\b[^>]*>/.exec(out);
      const kids = children(out, root.index + root[0].length);
      const after = kids.find((c) => ORDER.indexOf(c.local) > ORDER.indexOf(k));
      const at = after ? after.start : out.lastIndexOf('</');
      out = out.slice(0, at) + el + out.slice(at);
    }
  }
  meta.fontCount = counts.fonts;
  meta.fillCount = counts.fills;
  meta.borderCount = counts.borders;
  meta.xfCount = styles.length;
  return out;
}

// ---------- writing: a sheet's XML around its cells ----------
const addPrefix = (f) =>
  f.replace(/("(?:[^"]|"")*")|([^"]+)/g, (all, s, rest) =>
    rest == null
      ? all
      : rest.replace(/(?<![A-Za-z0-9_.])([A-Z][A-Z0-9.]*)(?=\()/g, (n) => (NEWER.has(n) ? '_xlfn.' + n : n))
  );
// Excel refuses to open a workbook with a text cell (or a formula's text result) over 32,767 characters, so longer text
// is cut there (never in the middle of a character written as two UTF-16 units)
const MAX_TEXT = 32767;
const cellText = (t) =>
  t.length <= MAX_TEXT ? t : t.slice(0, /[\uD800-\uDBFF]/.test(t[MAX_TEXT - 1]) ? MAX_TEXT - 1 : MAX_TEXT);
/**
 * One cell's XML. `value` gives a formula's result (or throws); `s` is its style id; `words`: text stays text even where
 * it looks like a number ("1.20" in a cell of the text format, or in a file that keeps its numbers as numbers).
 */
function cellXml(ref, x, s, value, words) {
  const sa = s ? ` s="${s}"` : '';
  if (x == null || x === '') return s ? `<c r="${ref}"${sa}/>` : '';
  if (typeof x === 'string') {
    // a number someone typed is a number; "007" and a long ID stay words
    if (!words && /^-?(0|[1-9]\d{0,14})(\.\d+)?$/.test(x)) return `<c r="${ref}"${sa}><v>${x}</v></c>`;
    if (x === 'TRUE' || x === 'FALSE') return `<c r="${ref}"${sa} t="b"><v>${x === 'TRUE' ? 1 : 0}</v></c>`;
    const sp = /^\s|\s$|\n/.test(x) ? ' xml:space="preserve"' : '';
    return `<c r="${ref}"${sa} t="inlineStr"><is><t${sp}>${esc(cellText(x))}</t></is></c>`;
  }
  if (x.f == null)
    return Number.isFinite(x.n) ? `<c r="${ref}"${sa}><v>${x.n}</v></c>` : `<c r="${ref}"${sa} t="e"><v>#NUM!</v></c>`;
  const f = `<f>${esc(addPrefix(x.f.replace(/^=/, '')))}</f>`;
  let v;
  try {
    v = value();
  } catch (e) {
    if (e instanceof FormulaError) return `<c r="${ref}"${sa} t="e">${f}<v>${e.code}</v></c>`;
    // a formula this code can't work out keeps the result it came with, and the spreadsheet that opens it works it out again
    v = x.c == null || x.c === '' ? null : typeof x.c === 'object' ? x.c.n : x.c;
    if (v == null) return `<c r="${ref}"${sa}>${f}</c>`;
    if (typeof v === 'string' && /^#[A-Z/0!?]+[!?A]$/.test(v))
      return `<c r="${ref}"${sa} t="e">${f}<v>${esc(v)}</v></c>`;
  }
  if (typeof v === 'number')
    return Number.isFinite(v)
      ? `<c r="${ref}"${sa}>${f}<v>${v}</v></c>`
      : `<c r="${ref}"${sa} t="e">${f}<v>#NUM!</v></c>`;
  if (typeof v === 'boolean') return `<c r="${ref}"${sa} t="b">${f}<v>${v ? 1 : 0}</v></c>`;
  return `<c r="${ref}"${sa} t="str">${f}<v>${esc(cellText(String(v)))}</v></c>`;
}

// a row's attributes with its height, hidden state, outline level and style as the sheet has them now
const fmtPt = (n) => String(Math.round(n * 100) / 100);
function rowAttrs(s, r, ra) {
  const h = s.rowH && s.rowH[r];
  if (
    !ra
    && h == null
    && !(s.rowHidden && s.rowHidden.has(r))
    && !(s.rowLevel && s.rowLevel[r])
    && !(s.rowCollapsed && s.rowCollapsed.has(r))
    && !(s.rowSty && s.rowSty[r])
  )
    return '';
  let a = ra ? ' ' + ra : '';
  const has = (k) => attrRe(k).test(a);
  const put = (k, v) => {
    a = has(k) ? setAttr(a + ' ', k, v).trimEnd() : a + ` ${k}="${v}"`;
  };
  const del = (k) => {
    a = dropAttr(a, k);
  };
  if (h != null) {
    const old = attr(a, 'ht');
    if (old == null || Math.abs(+old * ROW_PX - h) > 0.01) {
      // (409.5 points is the tallest row Excel has)
      put('ht', fmtPt(Math.min(409.5, h / ROW_PX)));
      put('customHeight', '1');
    }
  } else if (has('ht')) {
    del('ht');
    del('customHeight');
  }
  if (s.rowHidden && s.rowHidden.has(r)) put('hidden', '1');
  else del('hidden');
  const lv = s.rowLevel && s.rowLevel[r];
  if (lv) put('outlineLevel', lv);
  else del('outlineLevel');
  if (s.rowCollapsed && s.rowCollapsed.has(r)) put('collapsed', '1');
  else del('collapsed');
  const st = s.rowSty && s.rowSty[r];
  if (st != null && st !== 0) {
    put('s', st);
    put('customFormat', '1');
  } else if (/\scustomFormat\s*=\s*["'](1|true)/.test(a)) {
    del('s');
    del('customFormat');
  }
  return a.trim();
}
const cellStyleOf = (xml) => {
  // the common case without a regular expression: a cell's tag is short, its style written s="n"
  const end = xml.indexOf('>'),
    at = xml.indexOf(' s="');
  if (at >= 0 && at < end) return +xml.slice(at + 4, xml.indexOf('"', at + 4));
  if (xml.indexOf("s='") < 0 || xml.indexOf("s='") > end) return 0;
  const m = /^<(?:\w+:)?c\b([^>]*?)\/?>/.exec(xml);
  return m ? +(attr(' ' + m[1], 's') || 0) : 0;
};
const setCellStyle = (xml, sid) =>
  xml.replace(/^<((?:\w+:)?c)\b([^>]*?)(\/?)>/, (all, tag, a, sl) => {
    const b = sid ? (attrRe('s').test(a) ? setAttr(a + ' ', 's', sid).trimEnd() : a + ` s="${sid}"`) : dropAttr(a, 's');
    return `<${tag}${b}${sl}>`;
  });

function sheetData(s, value, fresh, fmtStyle, isWords = () => false) {
  const out = ['<sheetData>'],
    x = s.x || {};
  const stys = s.sty || [];
  const rowsOn = fresh || touchedLayer(s, 'rows'),
    styOn = fresh || touchedLayer(s, 'sty');
  let maxR = 0,
    maxC = 0;
  let last = Math.max(s.rows.length, stys.length) - 1;
  if (rowsOn) for (const k of ['rowH', 'rowLevel', 'rowSty']) if (s[k]) for (const r in s[k]) last = Math.max(last, +r);
  if (rowsOn) for (const k of ['rowHidden', 'rowCollapsed']) if (s[k]) for (const r of s[k]) last = Math.max(last, r);
  for (let r = 0; r <= last; r++) {
    const row = s.rows[r] || [],
      so = (x.src && x.src[r]) || [],
      st = stys[r] || [];
    let ra = x.rowAttr && x.rowAttr[r];
    if (rowsOn) ra = rowAttrs(s, r, ra);
    const n = Math.max(row.length, so.length, st.length),
      cellsOut = [];
    for (let c = 0; c < n; c++) {
      const ref = colName(c) + (r + 1);
      let xml;
      // a cell nobody changed is its own XML again, at its new address; a shared formula is written out in full
      if (so[c] && !/\st\s*=\s*["']shared["']/.test(so[c])) {
        xml = so[c].replace(/^(<(?:\w+:)?c\b[^>]*?\sr\s*=\s*)(["'])[^"']*\2/, (all, a, q) => a + q + ref + q);
        if (styOn) {
          const want = st[c] || 0;
          if (cellStyleOf(xml) !== want) xml = setCellStyle(xml, want);
          // a cell that holds nothing and no style is no cell
          if (!want && xml.indexOf('>') === xml.length - 1 && xml.endsWith('/>')) xml = '';
        }
      } else {
        const sid = st[c] != null ? st[c] : fresh && fmtStyle ? fmtStyle(row[c]) : undefined;
        xml = cellXml(ref, row[c], sid, () => value(s, r, c), isWords(sid));
      }
      if (xml) {
        cellsOut.push(xml);
        maxC = Math.max(maxC, c);
      }
    }
    if (!cellsOut.length && !ra) continue;
    maxR = r;
    out.push(`<row r="${r + 1}"${ra ? ' ' + ra : ''}${cellsOut.length ? '>' + cellsOut.join('') + '</row>' : '/>'}`);
  }
  out.push('</sheetData>');
  return { xml: out.join(''), dim: 'A1' + (maxR || maxC ? ':' + colName(maxC) + (maxR + 1) : '') };
}

const OWN_REFS = new Set(['mergeCell', 'hyperlink', 'conditionalFormatting', 'dataValidation']);
// the references in a sheet's own XML outside its cells: merged cells, conditional formats, validation, links, filters, views
function moveSheetOutside(text, name, mv) {
  const one = (ref) => moveRefs(ref, name, name, mv.isRow, mv.at, mv.by);
  const list = (v) =>
    v
      .split(/\s+/)
      .filter(Boolean)
      .map(one)
      .filter((r) => !/#REF!/.test(r))
      .join(' ');
  let t = text;
  // whole elements whose one range is gone go with it
  t = t.replace(
    /<((?:\w+:)?(mergeCell|hyperlink))\b[^>]*\sref\s*=\s*(["'])([^"']*)\3[^>]*?(?:\/>|>[\s\S]*?<\/\1>)/g,
    (all, full, tag, q, ref) => {
      const n = one(ref);
      if (/#REF!/.test(n)) return '';
      // a merged range shrunk to one cell is no merge (Excel repairs a file that has one)
      const b = tag === 'mergeCell' && refBox(n);
      if (b && b.r === b.r2 && b.c === b.c2) return '';
      return setAttr(all, 'ref', n);
    }
  );
  t = t.replace(
    /<((?:\w+:)?(conditionalFormatting|dataValidation))\b([^>]*)\ssqref\s*=\s*(["'])([^"']*)\4[^>]*?(?:\/>|>[\s\S]*?<\/\1>)/g,
    (all, full, tag, a, q, ref) => {
      const n = list(ref);
      return n ? setAttr(all, 'sqref', n) : '';
    }
  );
  // lists that lost items: their count follows, and a list left empty goes (the schema wants at least one item)
  t = t.replace(
    /<((?:\w+:)?)(mergeCells|dataValidations|hyperlinks)\b([^>]*?)(?:\/>|>([\s\S]*?)<\/\1\2>)/g,
    (all, p, tag, a, inner = '') => {
      const n = (inner.match(new RegExp(`<${p}${tag.slice(0, -1)}\\b`, 'g')) || []).length;
      if (!n) return '';
      return attrRe('count').test(a)
        ? `<${p}${tag}${setAttr(a + ' ', 'count', n).trimEnd()}>${inner}</${p}${tag}>`
        : all;
    }
  );
  // every other tag's references; the elements above have theirs moved already, and moving them again would move them
  // twice
  t = t.replace(/<((?:\w+:)?(\w+))\b[^>]*>/g, (tag, full, local) =>
    OWN_REFS.has(local)
      ? tag
      : tag.replace(/(\s(ref|sqref|activeCell|topLeftCell)\s*=\s*)(["'])([^"']*)\3/g, (all, a, k, q, v) => {
          const n = k === 'sqref' ? list(v) : one(v);
          return /#REF!/.test(n) || !n ? all : a + q + n + q;
        })
  );
  t = t.replace(
    /<((?:\w+:)?(?:formula[12]?|f))>([^<]*)<\/\1>/g,
    (all, tag, v) => `<${tag}>${esc(moveRefs(unesc(v), name, name, mv.isRow, mv.at, mv.by))}</${tag}>`
  );
  t = t.replace(/(<(?:\w+:)?sqref>)([^<]*)(<\/(?:\w+:)?sqref>)/g, (all, a, v, b) => a + list(v) + b);
  if (!mv.isRow)
    t = t.replace(/<((?:\w+:)?col)\b([^>]*)\/>/g, (all, tag, a) => {
      const lo = +attr(a, 'min') - 1,
        hi = +attr(a, 'max') - 1,
        gone = -mv.by;
      let nlo, nhi;
      if (mv.by > 0) {
        nlo = lo >= mv.at ? lo + mv.by : lo;
        nhi = hi >= mv.at ? hi + mv.by : hi;
      } else {
        const end = mv.at + gone - 1;
        nlo = lo < mv.at ? lo : lo > end ? lo - gone : mv.at;
        nhi = hi < mv.at ? hi : hi > end ? hi - gone : mv.at - 1;
        if (nhi < nlo) return '';
      }
      return setAttr(setAttr(all, 'min', nlo + 1), 'max', nhi + 1);
    });
  return t;
}
// formulas inside one element kept from the file (a rule, a validation), moved for the sheet's moves
const moveInside = (xml, name, moves) =>
  moves.length
    ? xml.replace(
        /<((?:\w+:)?(?:formula[12]?|f))>([^<]*)<\/\1>/g,
        (all, tag, v) => `<${tag}>${esc(movedFormula(unesc(v), name, moves))}</${tag}>`
      )
    : xml;

// the worksheet's top-level elements in the order the schema requires
const SHEET_ORDER = [
  'sheetPr',
  'dimension',
  'sheetViews',
  'sheetFormatPr',
  'cols',
  'sheetData',
  'sheetCalcPr',
  'sheetProtection',
  'protectedRanges',
  'scenarios',
  'autoFilter',
  'sortState',
  'dataConsolidate',
  'customSheetViews',
  'mergeCells',
  'phoneticPr',
  'conditionalFormatting',
  'dataValidations',
  'hyperlinks',
  'printOptions',
  'pageMargins',
  'pageSetup',
  'headerFooter',
  'rowBreaks',
  'colBreaks',
  'customProperties',
  'cellWatches',
  'ignoredErrors',
  'smartTags',
  'drawing',
  'legacyDrawing',
  'legacyDrawingHF',
  'drawingHF',
  'picture',
  'oleObjects',
  'controls',
  'webPublishItems',
  'tableParts',
  'extLst',
];
// puts element `local` (all of them, for conditionalFormatting) in a fragment of the worksheet: replaced, taken away
// (xml ''), or added where the schema wants it. `from`: where the fragment's children start.
function putChild(frag, from, local, xml, endAt) {
  const kids = children(frag, from);
  const same = kids.filter((k) => k.local === local);
  if (same.length) {
    let out = frag.slice(0, same[0].start) + xml + frag.slice(same[0].end);
    let shift = xml.length - (same[0].end - same[0].start);
    for (const k of same.slice(1)) {
      out = out.slice(0, k.start + shift) + out.slice(k.end + shift);
      shift -= k.end - k.start;
    }
    return out;
  }
  if (!xml) return frag;
  const rank = SHEET_ORDER.indexOf(local);
  const next = kids.find((k) => SHEET_ORDER.indexOf(k.local) > rank);
  const at = next ? next.start : endAt != null ? endAt : frag.length;
  return frag.slice(0, at) + xml + frag.slice(at);
}

// a column's width to write: its width unless that is still the width guessed for display when the file was
// opened (s.autoW), which the file never had
const ownWidth = (s, c) => {
  const px = s.widths && s.widths[c];
  return px != null && !(s.autoW && s.autoW[c] === px) ? px : null;
};

function colsXml(s, P) {
  const raw = (s.x && s.x.colRaw) || [];
  let last = -1;
  if (s.widths) for (const c in s.widths) if (ownWidth(s, +c) != null) last = Math.max(last, +c);
  for (const k of ['colLevel', 'colSty']) if (s[k]) for (const c in s[k]) last = Math.max(last, +c);
  for (const k of ['colHidden', 'colCollapsed']) if (s[k]) for (const c of s[k]) last = Math.max(last, c);
  for (const c in raw) last = Math.max(last, +c);
  const attrsOf = (c) => {
    const px = ownWidth(s, c);
    let w = null;
    // (255 characters is the widest column Excel has)
    if (px != null)
      w =
        raw[c] != null && Math.round(raw[c] * W_PX) === px
          ? raw[c]
          : Math.min(255, Math.round((px / W_PX) * 100) / 100);
    else if (raw[c] != null) w = raw[c];
    const hidden = !!(s.colHidden && s.colHidden.has(c)),
      level = (s.colLevel && s.colLevel[c]) || 0,
      style = (s.colSty && s.colSty[c]) || 0,
      collapsed = !!(s.colCollapsed && s.colCollapsed.has(c));
    if (w == null && !hidden && !level && !style && !collapsed) return null;
    return `${w != null ? ` width="${w}"` : ` width="${s.defW ? Math.round((s.defW / W_PX) * 100) / 100 : 8.43}"`}${style ? ` style="${style}"` : ''}${hidden ? ' hidden="1"' : ''}${w != null || px != null ? ' customWidth="1"' : ''}${level ? ` outlineLevel="${level}"` : ''}${collapsed ? ' collapsed="1"' : ''}`;
  };
  const out = [];
  let runStart = -1,
    runAttrs = null;
  for (let c = 0; c <= last + 1; c++) {
    const a = c <= last ? attrsOf(c) : null;
    if (a === runAttrs) continue;
    if (runAttrs != null) out.push(`<${P}col min="${runStart + 1}" max="${c}"${runAttrs}/>`);
    runStart = c;
    runAttrs = a;
  }
  return out.length ? `<${P}cols>${out.join('')}</${P}cols>` : '';
}

function viewsPatch(head, from, s, P, freezeOn, gridOn) {
  let sv = findEl(head, 'sheetViews');
  if (!sv) {
    head = putChild(head, from, 'sheetViews', `<${P}sheetViews><${P}sheetView workbookViewId="0"/></${P}sheetViews>`);
    sv = findEl(head, 'sheetViews');
  }
  const svStart = sv.start + sv.open.length;
  const v = findEl(head, 'sheetView', svStart);
  let open = v.open,
    inner = v.inner;
  const selfClosed = /\/>$/.test(open);
  const tagName = /^<([\w.:-]+)/.exec(open)[1];
  if (gridOn) open = s.grid === false ? setAttr(open, 'showGridLines', '0') : dropAttr(open, 'showGridLines');
  if (freezeOn) {
    // the pane and the selections that belong to panes go; a frozen pane and its selection come in their place
    inner = inner.replace(/<(?:\w+:)?pane\b[^>]*\/>/g, '').replace(/<(?:\w+:)?selection\b[^>]*\spane\s*=[^>]*\/>/g, '');
    const f = s.freeze;
    if (f && (f.r || f.c)) {
      const tl = cellRef(f.top ? f.top.r : f.r, f.top ? f.top.c : f.c);
      const pane = f.r && f.c ? 'bottomRight' : f.r ? 'bottomLeft' : 'topRight';
      const paneXml = `<${P}pane${f.c ? ` xSplit="${f.c}"` : ''}${f.r ? ` ySplit="${f.r}"` : ''} topLeftCell="${tl}" activePane="${pane}" state="frozen"/>`;
      const sel = `<${P}selection pane="${pane}" activeCell="${tl}" sqref="${tl}"/>`;
      // the schema's order: pane, selections, then a pivot table's selections and extLst
      const rest = inner.replace(/<(?:\w+:)?selection\b[^>]*\/>/g, ''),
        at = rest.search(/<(?:\w+:)?(?:pivotSelection|extLst)\b/);
      inner = paneXml + (at < 0 ? rest + sel : rest.slice(0, at) + sel + rest.slice(at));
    }
  }
  const body = inner
    ? open.replace(/\s*\/>$/, '>') + inner + `</${tagName}>`
    : selfClosed
      ? open
      : open.replace(/>$/, '/>');
  return head.slice(0, v.start) + body + head.slice(v.end);
}

function sheetPrPatch(head, from, s, P, tabOn, printOn) {
  let pr = findEl(head, 'sheetPr');
  if (!pr) {
    const need = (tabOn && s.tab) || (printOn && s.print && s.print.fit);
    if (!need) return head;
    head = putChild(head, from, 'sheetPr', `<${P}sheetPr/>`);
    pr = findEl(head, 'sheetPr');
  }
  let inner = pr.inner;
  const tagName = /^<([\w.:-]+)/.exec(pr.open)[1];
  if (tabOn) {
    inner = inner.replace(/<(?:\w+:)?tabColor\b[^>]*\/>/g, '');
    if (s.tab) inner = `<${P}tabColor rgb="${hexArgb(s.tab)}"/>` + inner;
  }
  if (printOn) {
    const fit = !!(s.print && s.print.fit);
    const ps = findEl(inner, 'pageSetUpPr');
    if (ps) {
      const o = fit ? setAttr(ps.open, 'fitToPage', '1') : dropAttr(ps.open, 'fitToPage');
      inner = inner.slice(0, ps.start) + (/^<[\w:]+\s*\/>$/.test(o) ? '' : o) + inner.slice(ps.end);
    } else if (fit) inner += `<${P}pageSetUpPr fitToPage="1"/>`;
  }
  const body = inner
    ? pr.open.replace(/\s*\/>$/, '>') + inner + `</${tagName}>`
    : pr.open.replace(/>$/, '/>').replace(/\/\/>$/, '/>');
  return head.slice(0, pr.start) + body + head.slice(pr.end);
}

const CF_TYPE_OF = Object.fromEntries(Object.entries(CF_OPS).map(([k, v]) => [v, k]));
const CF_TEXT_OF = Object.fromEntries(Object.entries(CF_TEXT).map(([k, v]) => [v, k]));
const listText = (list) => list.map((v) => String(v).replace(/"/g, '""')).join(',');
const formulaText = (v) => (v == null ? '' : typeof v === 'number' ? String(v) : String(v).replace(/^=/, ''));
// the longest list of choices (the text between its quotes, commas included) a data validation may hold: Excel refuses
// a longer one, so a page that lets people type choices can stop there too
export const MAX_LIST = 255;
/** Whether a list of choices is short enough to be kept in the file. */
export const listFits = (list) => listText(list).length <= MAX_LIST;
// one conditional format rule written from its model (null when the model is not one this code writes)
function cfRuleXml(o, priority, P, dxfIdOf, topLeft) {
  const pr = ` priority="${priority}"`;
  if (o.type === 'bar')
    return `<${P}cfRule type="dataBar"${pr}><${P}dataBar><${P}cfvo type="min"/><${P}cfvo type="max"/><${P}color rgb="${hexArgb(o.color || '#638ec6')}"/></${P}dataBar></${P}cfRule>`;
  if (o.type === 'scale') {
    const cols = (o.colors && o.colors.length ? o.colors : ['#f8696b', '#ffeb84', '#63be7b']).slice(0, 3);
    const cfvo =
      cols.length === 3
        ? `<${P}cfvo type="min"/><${P}cfvo type="percentile" val="50"/><${P}cfvo type="max"/>`
        : `<${P}cfvo type="min"/><${P}cfvo type="max"/>`;
    return `<${P}cfRule type="colorScale"${pr}><${P}colorScale>${cfvo}${cols.map((c) => `<${P}color rgb="${hexArgb(c || '#ffffff')}"/>`).join('')}</${P}colorScale></${P}cfRule>`;
  }
  if (o.type === 'icon') {
    const set = o.icons || '3TrafficLights1';
    const n = +(/^(\d)/.exec(set) || [0, 3])[1];
    const steps = Array.from(
      { length: n },
      (_, i) => `<${P}cfvo type="percent" val="${Math.round((i * 100) / n)}"/>`
    ).join('');
    return `<${P}cfRule type="iconSet"${pr}><${P}iconSet iconSet="${escAttr(set)}">${steps}</${P}iconSet></${P}cfRule>`;
  }
  if (o.type === 'hi' || (o.type === 'other' && o.value != null && !o._xml)) {
    const dxf = o.style ? ` dxfId="${dxfIdOf(o.style)}"` : '';
    const op = o.type === 'other' ? 'expr' : o.op;
    const fx = (v) => `<${P}formula>${esc(formulaText(v))}</${P}formula>`;
    if (CF_TYPE_OF[op])
      return `<${P}cfRule type="cellIs"${dxf}${pr} operator="${CF_TYPE_OF[op]}">${fx(o.value)}${op === 'between' || op === 'notBetween' ? fx(o.value2) : ''}</${P}cfRule>`;
    if (op === 'top' || op === 'bottom')
      return `<${P}cfRule type="top10"${dxf}${pr}${o.percent ? ' percent="1"' : ''}${op === 'bottom' ? ' bottom="1"' : ''} rank="${+o.value || 10}"/>`;
    if (CF_TEXT_OF[op]) {
      const t = String(o.value ?? '').replace(/"/g, '""');
      const f =
        op === 'text'
          ? `NOT(ISERROR(SEARCH("${t}",${topLeft})))`
          : op === 'notText'
            ? `ISERROR(SEARCH("${t}",${topLeft}))`
            : op === 'begins'
              ? `LEFT(${topLeft},LEN("${t}"))="${t}"`
              : `RIGHT(${topLeft},LEN("${t}"))="${t}"`;
      const operator = { text: 'containsText', notText: 'notContains', begins: 'beginsWith', ends: 'endsWith' }[op];
      return `<${P}cfRule type="${CF_TEXT_OF[op]}"${dxf}${pr} operator="${operator}" text="${escAttr(String(o.value ?? ''))}">${fx(f)}</${P}cfRule>`;
    }
    if (op === 'dup' || op === 'unique')
      return `<${P}cfRule type="${op === 'dup' ? 'duplicateValues' : 'uniqueValues'}"${dxf}${pr}/>`;
    if (op === 'above' || op === 'below')
      return `<${P}cfRule type="aboveAverage"${dxf}${pr}${op === 'below' ? ' aboveAverage="0"' : ''}/>`;
    if (op === 'expr') return `<${P}cfRule type="expression"${dxf}${pr}>${fx(o.value)}</${P}cfRule>`;
  }
  return null;
}

/**
 * What saving as XLSX writes over the file the book was opened from. `book` is the sheets (each with its `x` from
 * readXlsx; `book.styles`, else `pkg.styles`, the workbook's styles), `pkg` the package as read, `value(sheet, r, c)`
 * a formula's result. Returns { parts, remove, media }: parts as text, parts that go, new pictures as base64.
 */
export function patchXlsx(book, pkg, value) {
  const w = packageWriter(pkg.files);
  return writeBook(book, pkg, value, w, false);
}

/**
 * A sheet of `book` that has no part in the package yet: its part, its relationship and its entry in the workbook are
 * made, and a copy of the sheet carrying the `x` of an empty worksheet is returned for writeSheet. The page's own sheet
 * keeps no `x`, so every save adds it to the package it was read from again.
 */
function addedSheet(s, pkg, w) {
  const part = w.fresh('xl/worksheets/', 'sheet', 'xml');
  const xml =
    XML_HEAD
    + `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="${NS_R}"><dimension ref="A1"/><sheetViews><sheetView workbookViewId="0"/></sheetViews><sheetFormatPr defaultRowHeight="15"/><sheetData/></worksheet>`;
  const at = xml.indexOf('<sheetData/>');
  // the part's name is taken now, so the next new sheet gets another
  w.set(part, xml);
  const rid = w.rels(pkg.wbPart).add('worksheet', relTarget(pkg.wbPart, part));
  w.types.override(part, CT.sheet);
  const wb = w.text(pkg.wbPart),
    tags = [...wb.matchAll(/<(?:\w+:)?sheet\b[^>]*>/g)].map((m) => m[0]),
    id = Math.max(0, ...tags.map((t) => +attr(t, 'sheetId') || 0)) + 1,
    pre = (wb.match(/<(\w+:)?sheets\b/) || [])[1] || '';
  // the relationships' prefix the workbook's root declares (r almost always). Some writers declare it on each <sheet>
  // instead, where it doesn't reach a new one: the new <sheet> then declares it itself
  const root = (/<(?:\w+:)?workbook\b[^>]*>/.exec(wb) || [''])[0];
  const rp = (root.match(new RegExp(`xmlns:(\\w+)\\s*=\\s*["']${NS_R.replace(/[.]/g, '\\.')}["']`)) || [])[1] || 'r';
  const ns = root.includes(`xmlns:${rp}=`) ? '' : ` xmlns:${rp}="${NS_R}"`;
  const name = escAttr(String(s.name).slice(0, 31));
  w.set(
    pkg.wbPart,
    wb.replace(
      /<\/((?:\w+:)?sheets)>/,
      (all, t) =>
        `<${pre}sheet name="${name}" sheetId="${id}"${s.hidden ? ` state="${s.hidden}"` : ''} ${rp}:id="${rid}"${ns}/></${t}>`
    )
  );
  return Object.assign(Object.create(Object.getPrototypeOf(s)), s, {
    x: {
      part,
      xml,
      dataAt: [at, at + '<sheetData/>'.length],
      src: [],
      sty: [],
      rowAttr: [],
      moves: [],
      touched: true,
      layers: new Set(LAYERS),
      wbIndex: tags.length,
      colRaw: [],
    },
  });
}
// a reference moved for one recorded move: rows or columns of sheet `name` coming and going, or cells pushed along a band
const moveOne = (f, mv, name, here) =>
  mv.band ? bandRefs(f, name, here, mv.band) : moveRefs(f, name, here, mv.isRow, mv.at, mv.by);
const copyMeta = (m) => ({
  ...m,
  fontIds: new Map(m.fontIds),
  fillIds: new Map(m.fillIds),
  borderIds: new Map(m.borderIds),
  fmtIds: new Map(m.fmtIds),
  dxfIds: new Map(m.dxfIds),
});
function writeBook(book, pkg, value, w, fresh) {
  const { text, set } = w;
  const files = pkg.files;
  const styles = book.styles || pkg.styles || [];
  // every save starts again from the package as it was read, so what one save adds to the style lists must not count
  // as already in the file the next time: the lists' bookkeeping is a copy for this save only
  const meta = copyMeta(pkg.styleMeta);
  const newDxfs = [];
  const dxfIdOf = (style) => {
    const k = styleKey(style);
    if (meta.dxfIds.has(k)) return meta.dxfIds.get(k);
    const id = meta.dxfCount + newDxfs.length;
    newDxfs.push(style);
    meta.dxfIds.set(k, id);
    return id;
  };
  const touched = book.filter((s) => s.x && s.x.touched);
  // the moves, every sheet's, in the order they were made
  const moves = book
    .flatMap((s) => (s.x ? s.x.moves.map((m) => ({ ...m, name: s.name })) : []))
    .sort((a, b) => a.seq - b.seq);
  const wbChanges = [];
  // sheets made since the file was read (a pivot table's values, a chart moved to a sheet of its own) are new parts,
  // listed after the workbook's own sheets, so the index of every sheet read stays as it was
  const added = book.filter((s) => !s.x).map((s) => addedSheet(s, pkg, w));
  for (const s of [...touched, ...added]) writeSheet(s, { w, book, value, fresh, dxfIdOf, styles, wbChanges, pkg });
  // styles made since the file was read
  if (meta.part && (styles.length > meta.xfCount || newDxfs.length)) {
    const xml = appendStyles(text(meta.part), meta, styles, newDxfs);
    meta.dxfCount += newDxfs.length;
    set(meta.part, xml);
  }
  // sheets renamed since the file was read (x.name0: the name the file has): the workbook's list, its names, and the
  // charts and pivot sources kept from the file that point there. Done before the moves, which name sheets as they are now
  const renamed = book.filter((s) => s.x && s.x.name0 != null && s.x.name0 !== s.name && s.x.wbIndex != null);
  if (renamed.length) {
    const rename = (f) => renamed.reduce((t, s) => renameRefs(t, s.x.name0, s.name), f);
    let i = -1;
    set(
      pkg.wbPart,
      text(pkg.wbPart)
        .replace(/<(?:\w+:)?sheet\b[^>]*>/g, (tag) => {
          i++;
          const s = renamed.find((x) => x.x.wbIndex === i);
          return s ? setAttr(tag, 'name', escAttr(String(s.name).slice(0, 31))) : tag;
        })
        .replace(
          /(<(?:\w+:)?definedName\b[^>]*>)([\s\S]*?)(<\/(?:\w+:)?definedName>)/g,
          (all, a, v, b) => a + esc(rename(unesc(v))) + b
        )
    );
    const rewritten = new Set(Object.keys(w.parts).filter((p) => /^xl\/charts\//i.test(p)));
    // every sheet's formulas, written or kept: cells (an array formula kept as XML too), lists, conditional formats
    // (Excel 2010's xm:f as well). Those written from memory already have the new name; renaming is idempotent
    for (const t of book) {
      if (!t.x || !t.x.part || !w.exists(t.x.part)) continue;
      const xml = text(t.x.part);
      if (xml)
        set(
          t.x.part,
          xml.replace(
            /(<(?:\w+:)?(?:formula[12]?|f)\b[^>/]*>)([^<]*)(<\/(?:\w+:)?(?:formula[12]?|f)>)/g,
            (all, a, v, b) => a + esc(rename(unesc(v))) + b
          )
        );
    }
    for (const p of Object.keys(files)) {
      if (rewritten.has(p) || !w.exists(p)) continue;
      if (/^xl\/charts\/chart[^/]*\.xml$/i.test(p) || /^xl\/chartsheets\//i.test(p))
        set(
          p,
          text(p).replace(/(<(?:\w+:)?f>)([\s\S]*?)(<\/(?:\w+:)?f>)/g, (all, a, v, b) => a + esc(rename(unesc(v))) + b)
        );
      else if (/^xl\/pivotCache\/pivotCacheDefinition[^/]*\.xml$/i.test(p))
        set(
          p,
          text(p).replace(/<(?:\w+:)?worksheetSource\b[^>]*>/g, (tag) => {
            const sh = attr(tag, 'sheet'),
              s = sh != null && renamed.find((x) => x.x.name0.toLowerCase() === sh.toLowerCase());
            return s ? setAttr(tag, 'sheet', escAttr(s.name)) : tag;
          })
        );
    }
  }
  if (moves.length) {
    const moveAll = (f, here) => moves.reduce((t, mv) => moveOne(t, mv, mv.name, here), f);
    // names in the workbook, ranges in charts, the source of each pivot table, the extent of each table
    set(
      pkg.wbPart,
      text(pkg.wbPart).replace(
        /(<(?:\w+:)?definedName\b[^>]*>)([\s\S]*?)(<\/(?:\w+:)?definedName>)/g,
        (all, a, v, b) => a + esc(moveAll(unesc(v), null)) + b
      )
    );
    // a chart written from its model already has its references where they are now
    const rewritten = new Set(Object.keys(w.parts).filter((p) => /^xl\/charts\//i.test(p)));
    for (const p of Object.keys(files)) {
      if (rewritten.has(p) || !w.exists(p)) continue;
      if (/^xl\/charts\/chart[^/]*\.xml$/i.test(p) || /^xl\/chartsheets\//i.test(p))
        set(
          p,
          text(p).replace(
            /(<(?:\w+:)?f>)([\s\S]*?)(<\/(?:\w+:)?f>)/g,
            (all, a, v, b) => a + esc(moveAll(unesc(v), null)) + b
          )
        );
      else if (/^xl\/pivotCache\/pivotCacheDefinition[^/]*\.xml$/i.test(p))
        set(
          p,
          text(p).replace(/<(?:\w+:)?worksheetSource\b[^>]*>/g, (tag) => {
            const ref = attr(tag, 'ref'),
              sh = attr(tag, 'sheet');
            if (!ref || !sh) return tag;
            const n = moveAll(ref, sh);
            return /#REF!/.test(n) ? tag : setAttr(tag, 'ref', n);
          })
        );
    }
    for (const s of book) {
      if (!s.x) continue;
      for (const r of relList(relsOf(files, s.x.part))) {
        if (!/\/table$/.test(r.type)) continue;
        const p = join(s.x.part, r.target),
          t = text(p);
        if (!t) continue;
        set(
          p,
          t.replace(/<(?:\w+:)?(?:table|autoFilter)\b[^>]*>/g, (tag) => {
            const ref = attr(tag, 'ref');
            if (ref == null) return tag;
            const n = moves.reduce((v, mv) => moveOne(v, mv, mv.name, s.name), ref);
            return /#REF!/.test(n) ? tag : setAttr(tag, 'ref', n);
          })
        );
      }
    }
  }
  // the workbook: hidden sheets and print titles
  if (wbChanges.length) {
    let wb = text(pkg.wbPart);
    for (const ch of wbChanges) wb = ch(wb);
    set(pkg.wbPart, wb);
  }
  // the cached order of calculation describes cells that may have moved or changed: Excel rebuilds it, and works out
  // every formula again when the file opens
  if (touched.length && !fresh) {
    const chain = Object.keys(files).find((p) => /^xl\/calcChain\.xml$/i.test(p));
    if (chain) {
      w.drop(chain);
      // through the writer's own list of the workbook's relationships, which is written last (a sheet added in this
      // save is in it)
      const wbRels = w.rels(pkg.wbPart);
      for (const r of [...wbRels.list]) if (/\/calcChain$/.test(r.type)) wbRels.remove(r.id);
      set(
        '[Content_Types].xml',
        text('[Content_Types].xml').replace(/<Override\b[^>]*PartName\s*=\s*["']\/xl\/calcChain\.xml["'][^>]*\/>/gi, '')
      );
    }
    const wb = text(pkg.wbPart),
      calcAgain = (a) => a.replace(/\sfullCalcOnLoad\s*=\s*(?:"[^"]*"|'[^']*')/, '') + ' fullCalcOnLoad="1"';
    set(
      pkg.wbPart,
      /<(?:\w+:)?calcPr\b/.test(wb)
        ? wb.replace(/<((?:\w+:)?calcPr)\b([^>]*?)(\/?)>/, (all, tag, a, sl) => `<${tag}${calcAgain(a)}${sl}>`)
        : wb.replace(afterSheets('functionGroups|externalReferences|definedNames'), '$1<calcPr fullCalcOnLoad="1"/>')
    );
  }
  // XLSM saved as XLSX: the macros stay behind
  if (
    !fresh
    && (Object.keys(files).some((p) => /vbaProject\.bin$/i.test(p))
      || /macroEnabled/i.test(text('[Content_Types].xml')))
  ) {
    for (const p of Object.keys(files))
      if (/^xl\/vba[^/]*\.(bin|xml)$/i.test(p) || /^xl\/_rels\/vba[^/]*\.rels$/i.test(p)) w.drop(p);
    const wbRels = w.rels(pkg.wbPart);
    for (const r of [...wbRels.list])
      if (/\/(vbaProject|vbaProjectSignature|vbaProjectSignatureAgile|vbaProjectSignatureV3)$/.test(r.type))
        wbRels.remove(r.id);
    set(
      '[Content_Types].xml',
      text('[Content_Types].xml')
        .replace(/<Override\b[^>]*PartName\s*=\s*["']\/xl\/vba[^"']*["'][^>]*\/>/gi, '')
        .replace(/<Default\b[^>]*Extension="bin"[^>]*vbaProject[^>]*\/>/gi, '')
        .replace(/application\/vnd\.ms-excel\.sheet\.macroEnabled\.main\+xml/g, CT_XLSX)
    );
  }
  return w.done();
}

// one sheet written: its cells, and the layers that changed
function writeSheet(s, ctx) {
  const { w, fresh, dxfIdOf } = ctx;
  const x = s.x,
    on = (layer) => fresh || touchedLayer(s, layer);
  const { xml: data, dim } = sheetData(
    s,
    ctx.value,
    fresh,
    ctx.fmtStyle,
    (sid) => ctx.words || ctx.styles?.[sid]?.numFmt === '@'
  );
  let head = x.xml.slice(0, x.dataAt[0]),
    tail = x.xml.slice(x.dataAt[1]);
  // (cells moved within a band are moved in the layers themselves, which are written from memory)
  for (const mv of x.moves) {
    if (mv.band) continue;
    head = moveSheetOutside(head, s.name, mv);
    tail = moveSheetOutside(tail, s.name, mv);
  }
  head = head.replace(/<(?:\w+:)?dimension\b[^>]*>/, (tag) => setAttr(tag, 'ref', dim));
  const rootM = /<([\w.-]+:)?worksheet\b[^>]*>/.exec(head);
  const P = (rootM && rootM[1]) || '';
  const from = () =>
    /<([\w.-]+:)?worksheet\b[^>]*>/.exec(head).index + /<([\w.-]+:)?worksheet\b[^>]*>/.exec(head)[0].length;
  const tailEnd = () => tail.lastIndexOf('</');
  const putTail = (local, xml) => {
    tail = putChild(tail, 0, local, xml, tailEnd());
  };
  // the relationships namespace, which links, drawings and notes need on the root
  const needR = () => {
    const m = /<([\w.-]+:)?worksheet\b[^>]*>/.exec(head);
    if (!/\sxmlns:r\s*=/.test(m[0]))
      head = head.slice(0, m.index) + m[0].replace(/>$/, ` xmlns:r="${NS_R}">`) + head.slice(m.index + m[0].length);
  };
  const moves = x.moves.filter((mv) => !mv.band);
  // ---- before the cells ----
  if (on('cols')) head = putChild(head, from(), 'cols', colsXml(s, P));
  if (on('freeze') || on('grid')) {
    if (fresh || s.freeze || s.grid === false || findEl(head, 'sheetViews'))
      head = viewsPatch(head, from(), s, P, on('freeze'), on('grid'));
  }
  if (on('tab') || on('print')) head = sheetPrPatch(head, from(), s, P, on('tab'), on('print'));
  if (on('rows') || on('cols')) {
    const fp = findEl(head, 'sheetFormatPr');
    if (fp) {
      let o = fp.open;
      if (on('rows') && s.defH != null && s.defH !== x.defH0)
        o = setAttr(o, 'defaultRowHeight', fmtPt(s.defH / ROW_PX));
      const maxOf = (list) =>
        Math.max(
          0,
          ...Object.values(list || {})
            .map(Number)
            .filter((v) => v > 0)
        );
      if (on('rows')) {
        const lv = maxOf(s.rowLevel);
        o = lv ? setAttr(o, 'outlineLevelRow', lv) : dropAttr(o, 'outlineLevelRow');
      }
      if (on('cols')) {
        const lv = maxOf(s.colLevel);
        o = lv ? setAttr(o, 'outlineLevelCol', lv) : dropAttr(o, 'outlineLevelCol');
      }
      head = head.slice(0, fp.start) + o + head.slice(fp.end);
    }
  }
  // ---- after the cells ----
  if (on('merges')) {
    const list = (s.merges || []).filter((m) => m.r2 > m.r || m.c2 > m.c);
    putTail(
      'mergeCells',
      list.length
        ? `<${P}mergeCells count="${list.length}">${list.map((m) => `<${P}mergeCell ref="${boxRef(m)}"/>`).join('')}</${P}mergeCells>`
        : ''
    );
  }
  if (on('cf')) {
    const items = (s.cf || []).filter((o) => o.ranges && o.ranges.length);
    const groups = [];
    const keptIds = new Map();
    items.forEach((o, i) => {
      const sq = boxesSqref(o.ranges);
      const tl = cellRef(o.ranges[0].r, o.ranges[0].c);
      // the priority goes on the rule's own tag (a rule kept from the file has one already)
      const kept = (xml) => moveInside(xml, s.name, moves).replace(/^<[^>]*>/, (t) => setAttr(t, 'priority', i + 1));
      let rule = o._xml && same(cfContent(o), o._orig) ? kept(o._xml) : cfRuleXml(o, i + 1, P, dxfIdOf, tl);
      if (!rule && o._xml) rule = kept(o._xml);
      if (!rule) return;
      // a data bar or icon set rewritten from its model keeps its link to Excel 2010's half of it (gradient, axis,
      // negative colours), which lives in the sheet's extLst
      const ext = o._xml && /<(?:\w+:)?extLst>[\s\S]*?<\/(?:\w+:)?extLst>/.exec(o._xml);
      if (ext && (o.type === 'bar' || o.type === 'icon') && !/<(?:\w+:)?extLst>/.test(rule))
        rule = rule.replace(/(\/>|<\/(?:\w+:)?cfRule>)$/, (end) =>
          end === '/>' ? '>' + ext[0] + `</${P}cfRule>` : ext[0] + end
        );
      const id = /<(?:\w+:)?id>([^<]*)<\/(?:\w+:)?id>/.exec(rule);
      if (id) keptIds.set(id[1], sq);
      const key = sq + (o.pivot ? '|p' : '');
      let g = groups.find((y) => y.key === key);
      if (!g) groups.push((g = { key, sq, pivot: o.pivot, rules: [] }));
      g.rules.push(rule);
    });
    const xml = groups
      .map(
        (g) =>
          `<${P}conditionalFormatting${g.pivot ? ' pivot="1"' : ''} sqref="${g.sq}">${g.rules.join('')}</${P}conditionalFormatting>`
      )
      .join('');
    putTail('conditionalFormatting', xml);
    // Excel 2010's half of a data bar that is gone goes with it
    tail = tail.replace(/<x14:conditionalFormatting\b[\s\S]*?<\/x14:conditionalFormatting>/g, (el) => {
      const id = /<x14:cfRule\b[^>]*\bid="([^"]*)"/.exec(el);
      if (!id || !/dataBar|iconSet/.test(el)) return el;
      if (!keptIds.has(id[1])) return fresh ? el : '';
      // where the rule applies now
      return el.replace(/(<(?:\w+:)?sqref>)[^<]*(<\/(?:\w+:)?sqref>)/, (all, a, b) => a + keptIds.get(id[1]) + b);
    });
    tail = tail.replace(/<x14:conditionalFormattings>\s*<\/x14:conditionalFormattings>/g, '');
    // an extension left with nothing in it goes, and an extLst left with no extension (the schema wants one in each)
    tail = tail.replace(/<((?:\w+:)?)ext\b[^>]*>\s*<\/\1ext>/g, '').replace(/<((?:\w+:)?)extLst>\s*<\/\1extLst>/g, '');
  }
  if (on('dv')) {
    const items = (s.dv || []).filter((o) => o.ranges && o.ranges.length);
    const xml = items
      .map((o) => {
        const sq = boxesSqref(o.ranges);
        const source = o.list ? '"' + listText(o.list) + '"' : formulaText(o.src);
        // Excel refuses to open a workbook whose list of choices, written out, is longer than 255 characters: such a
        // list can't be kept in the file as typed choices, and is left out rather than make the whole file unreadable
        const changed = !o._xml || !same(cfContent(o), o._orig);
        if (o.list && changed && !listFits(o.list)) return '';
        if (o._xml) {
          let el = moveInside(o._xml, s.name, moves);
          el = el.replace(/^<[^>]*>/, (t) => setAttr(t, 'sqref', sq));
          if (!same(cfContent(o), o._orig) && (o.list || o.src != null)) {
            el = el.replace(/^<[^>]*>/, (t) => setAttr(t, 'type', 'list'));
            if (findEl(el, 'formula1'))
              el = el.replace(/(<(?:\w+:)?formula1>)[\s\S]*?(<\/(?:\w+:)?formula1>)/, (a, b, c) => b + esc(source) + c);
            else {
              const f1 = `<${P}formula1>${esc(source)}</${P}formula1>`;
              el = /\/>$/.test(el)
                ? el.replace(/\s*\/>$/, () => `>${f1}</${P}dataValidation>`)
                : el.replace(/<\/((?:\w+:)?dataValidation)>$/, (all) => f1 + all);
            }
          }
          return el;
        }
        if (!o.list && o.src == null) return '';
        return `<${P}dataValidation type="list" allowBlank="1" showInputMessage="1" showErrorMessage="1" sqref="${sq}"><${P}formula1>${esc(source)}</${P}formula1></${P}dataValidation>`;
      })
      .filter(Boolean);
    putTail(
      'dataValidations',
      xml.length ? `<${P}dataValidations count="${xml.length}">${xml.join('')}</${P}dataValidations>` : ''
    );
  }
  if (on('links')) {
    const rels = w.rels(x.part);
    const used = new Set();
    const out = [];
    for (const [key, l] of s.links || []) {
      const [r, c] = key.split(',').map(Number);
      const span = l._span || { h: 0, w: 0 };
      const ref = boxRef({ r, c, r2: r + span.h, c2: c + span.w });
      let el = l._xml ? /^<[^>]*>/.exec(l._xml)[0].replace(/>$/, '').replace(/\/$/, '') + '/>' : `<${P}hyperlink/>`;
      el = setAttr(el, 'ref', ref);
      el = el.replace(/\s[\w]+:id\s*=\s*(?:"[^"]*"|'[^']*')/, '');
      if (l.url) {
        let rid = l._rid && rels.list.some((y) => y.id === l._rid) ? l._rid : null;
        if (rid) rels.retarget(rid, l.url);
        else rid = rels.add('hyperlink', l.url, true);
        used.add(rid);
        needR();
        el = el.replace(/\/>$/, ` r:id="${rid}"/>`);
      }
      el = l.loc != null && l.loc !== '' ? setAttr(el, 'location', escAttr(l.loc)) : dropAttr(el, 'location');
      el = l.tip ? setAttr(el, 'tooltip', escAttr(l.tip)) : dropAttr(el, 'tooltip');
      if (!l._xml && (l.url || l.loc)) el = setAttr(el, 'display', escAttr(l.text || l.url || l.loc));
      out.push(el);
    }
    // a web address no link uses any more goes from the relationships
    putTail('hyperlinks', out.length ? `<${P}hyperlinks>${out.join('')}</${P}hyperlinks>` : '');
    const refs = head + tail;
    for (const r of [...rels.list])
      if (/\/hyperlink$/.test(r.type) && !used.has(r.id) && !new RegExp(`:id\\s*=\\s*["']${r.id}["']`).test(refs))
        rels.remove(r.id);
  }
  if (on('print')) {
    const p = s.print || {};
    if (p.margins || fresh) {
      const m = { l: 0.7, r: 0.7, t: 0.75, b: 0.75, header: 0.3, footer: 0.3, ...(p.margins || {}) };
      putTail(
        'pageMargins',
        `<${P}pageMargins left="${m.l}" right="${m.r}" top="${m.t}" bottom="${m.b}" header="${m.header}" footer="${m.footer}"/>`
      );
    }
    const ps = findEl(tail, 'pageSetup');
    if (ps || p.landscape || p.fit) {
      let o = ps ? ps.open : `<${P}pageSetup/>`;
      o = p.landscape
        ? setAttr(o, 'orientation', 'landscape')
        : ps && attr(o, 'orientation') === 'landscape'
          ? setAttr(o, 'orientation', 'portrait')
          : o;
      if (p.fit) {
        o = setAttr(o, 'fitToWidth', p.fitW != null ? p.fitW : 1);
        o = setAttr(o, 'fitToHeight', p.fitH != null ? p.fitH : 1);
      }
      if (ps) tail = tail.slice(0, ps.start) + o + tail.slice(ps.end);
      else putTail('pageSetup', o);
    }
    // print titles live in the workbook, as a name of this sheet
    if (x.wbIndex != null)
      ctx.wbChanges.push((wb) => {
        const re = new RegExp(
          `<(?:\\w+:)?definedName\\b(?=[^>]*\\bname="_xlnm\\.Print_Titles")(?=[^>]*\\blocalSheetId="${x.wbIndex}")[^>]*>([\\s\\S]*?)<\\/(?:\\w+:)?definedName>`
        );
        const old = re.exec(wb);
        // (a name that reads as a cell, Q1, must be quoted: Excel refuses the name otherwise)
        const quoted = quotedSheet(s.name);
        let value = null;
        if (p.titleRows) {
          const rows = `${quoted}!$${p.titleRows[0] + 1}:$${p.titleRows[1] + 1}`;
          const cols = old
            ? unesc(old[1])
                .split(',')
                .find((v) => /![$]?[A-Z]+:[$]?[A-Z]+$/.test(v))
            : null;
          value = cols ? cols + ',' + rows : rows;
        } else if (old) {
          const cols = unesc(old[1])
            .split(',')
            .find((v) => /![$]?[A-Z]+:[$]?[A-Z]+$/.test(v));
          value = cols || null;
        }
        const el =
          value != null
            ? `<definedName name="_xlnm.Print_Titles" localSheetId="${x.wbIndex}">${esc(value)}</definedName>`
            : '';
        if (old) return wb.slice(0, old.index) + el + wb.slice(old.index + old[0].length);
        if (!el) return wb;
        // (functions, not replacement strings: the name's text holds $1)
        if (/<(?:\w+:)?definedNames\b[^>]*\/>/.test(wb))
          return wb.replace(/<((?:\w+:)?definedNames)\b([^>]*)\/>/, (all, t, a) => `<${t}${a}>${el}</${t}>`);
        if (/<\/(?:\w+:)?definedNames>/.test(wb)) return wb.replace(/(<\/(?:\w+:)?definedNames>)/, (all) => el + all);
        return wb.replace(
          afterSheets('functionGroups|externalReferences'),
          (all) => `${all}<definedNames>${el}</definedNames>`
        );
      });
  }
  if (on('hidden') && x.wbIndex != null) {
    ctx.wbChanges.push((wb) => {
      let i = -1;
      return wb.replace(/<(?:\w+:)?sheet\b[^>]*>/g, (tag) => {
        if (++i !== x.wbIndex) return tag;
        return s.hidden === 'hidden' || s.hidden === 'veryHidden'
          ? setAttr(tag, 'state', s.hidden)
          : dropAttr(tag, 'state');
      });
    });
  }
  // ---- notes and drawings: parts of their own ----
  if (on('notes') || (moves.length && s.notes && s.notes.size)) {
    const r = writeNotes(s, ctx, P, needR);
    if (r.legacy !== undefined) putTail('legacyDrawing', r.legacy);
  }
  if (on('objs') || (moves.length && s.objs && s.objs.length)) {
    const r = writeDrawing(s, ctx, needR);
    if (r !== undefined) putTail('drawing', r);
  }
  w.set(x.part, head + data + tail);
}

// ---------- notes written ----------
const guid = () =>
  '{'
  + 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    return (c === 'x' ? r : (r & 3) | 8).toString(16).toUpperCase();
  })
  + '}';
function writeNotes(s, ctx, P, needR) {
  const { w, pkg } = ctx;
  const x = s.x,
    info = x.noteInfo || { authors: [], shapes: new Map() };
  const rels = w.rels(x.part);
  const notes = [...(s.notes || new Map())].map(([k, n]) => {
    const [r, c] = k.split(',').map(Number);
    return { r, c, n };
  });
  notes.sort((a, b) => a.r - b.r || a.c - b.c);
  const relOf = (re) => rels.list.find((y) => re.test(y.type));
  // no notes left: the comments, their shapes (when nothing else is drawn there) and the threads go
  if (!notes.length) {
    for (const re of [/\/comments$/, /\/threadedComment$/]) {
      const rel = relOf(re);
      if (rel) {
        const p = join(x.part, rel.target);
        w.drop(p);
        w.types.remove(p);
        rels.remove(rel.id);
      }
    }
    const v = relOf(/\/vmlDrawing$/);
    if (v) {
      const p = join(x.part, v.target);
      const old = w.text(p) || '';
      const rest = vmlShapes(old).reduce((t, sh) => (isNoteShape(sh) ? t.replace(sh, () => '') : t), old);
      if (vmlShapes(rest).length) w.set(p, rest);
      else {
        w.drop(p);
        rels.remove(v.id);
        return { legacy: '' };
      }
    }
    return {};
  }
  // the legacy comments part, which every program reads
  let cRel = relOf(/\/comments$/);
  let cPart = cRel ? join(x.part, cRel.target) : w.fresh('xl/', 'comments', 'xml');
  if (!cRel) {
    rels.add('comments', relTarget(x.part, cPart));
    w.types.override(cPart, CT.comments);
  }
  const authors = [...(info.authors || [])];
  const authorId = (who) => {
    const name = who || 'DotAny';
    let i = authors.indexOf(name);
    if (i < 0) i = authors.push(name) - 1;
    return i;
  };
  const threadedChanged = [];
  const list = notes.map(({ r, c, n }) => {
    const ref = cellRef(r, c);
    if (n._xml && noteUnchanged(n)) return n._xml.replace(/^<[^>]*>/, (t) => setAttr(t, 'ref', ref));
    if (n._tid) threadedChanged.push({ r, c, n });
    const body = n._tid ? `[Threaded comment]\n\nComment:\n    ${n.text || ''}` : String(n.text || '');
    const aid = n._xml && n._tid ? attr(/^<[^>]*>/.exec(n._xml)[0], 'authorId') : authorId(n.who);
    return `<comment ref="${ref}" authorId="${aid}" shapeId="0"><text><t xml:space="preserve">${esc(body)}</t></text></comment>`;
  });
  const old = w.text(cPart);
  const head = old
    ? /^[\s\S]*?<(?:\w+:)?comments\b[^>]*>/.exec(old)[0]
    : XML_HEAD + '<comments xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">';
  const close = old ? (/<\/(?:\w+:)?comments>\s*$/.exec(old) || ['</comments>'])[0] : '</comments>';
  w.set(
    cPart,
    `${head}<authors>${authors.map((a) => `<author>${esc(a)}</author>`).join('')}</authors><commentList>${list.join('')}</commentList>${close}`
  );
  // threaded comments whose text or replies changed, and ones whose notes moved
  const tRel = relOf(/\/threadedComment$/);
  if (tRel) {
    const tPart = join(x.part, tRel.target);
    let txml = w.text(tPart) || '';
    const at = new Map(notes.filter(({ n }) => n._tid).map(({ r, c, n }) => [n._tid, { r, c, n }]));
    const personId = personFinder(ctx);
    const items = allEl(txml, 'threadedComment');
    const keep = [];
    const byId = new Map(items.map((e) => [attr(e.open, 'id'), e]));
    for (const e of items) {
      const id = attr(e.open, 'id'),
        parent = attr(e.open, 'parentId');
      const top = at.get(parent || id);
      if (!top) continue;
      const changed = threadedChanged.some((t) => t.n._tid === top.n._tid);
      let el = txml.slice(e.start, e.end).replace(/^<[^>]*>/, (t) => setAttr(t, 'ref', cellRef(top.r, top.c)));
      if (changed) {
        if (!parent)
          el = el.replace(/(<(?:\w+:)?text>)[\s\S]*?(<\/(?:\w+:)?text>)/, (a, b, c) => b + esc(top.n.text || '') + c);
        else {
          const rep = (top.n.replies || []).find((y) => y._id === id);
          if (!rep) continue;
          el = el.replace(/(<(?:\w+:)?text>)[\s\S]*?(<\/(?:\w+:)?text>)/, (a, b, c) => b + esc(rep.text || '') + c);
        }
      }
      keep.push(el);
    }
    // replies made here
    for (const { r, c, n } of threadedChanged)
      for (const rep of n.replies || [])
        if (!rep._id || !byId.has(rep._id)) {
          const id = guid();
          keep.push(
            `<threadedComment ref="${cellRef(r, c)}" dT="${escAttr(rep.time || new Date().toISOString().slice(0, 19))}" personId="${personId(rep.who)}" id="${id}" parentId="${n._tid}"><text>${esc(rep.text || '')}</text></threadedComment>`
          );
        }
    const thead = /^[\s\S]*?<(?:\w+:)?ThreadedComments\b[^>]*>/.exec(txml);
    if (thead) {
      txml = thead[0] + keep.join('') + '</ThreadedComments>';
      w.set(tPart, txml);
    }
  }
  // the VML shapes Excel shows notes with
  let vRel = relOf(/\/vmlDrawing$/);
  let vPart = vRel ? join(x.part, vRel.target) : null;
  let legacy;
  let idmap;
  let vml = vPart ? w.text(vPart) : null;
  if (vml) idmap = +((/<(?:[\w.-]+:)?idmap\b[^>]*\bdata=["'](\d+)/.exec(vml) || [])[1] || 1);
  else {
    // a block of shape ids no other drawing of the workbook uses (those of the file, and those made in this save)
    let max = 0;
    for (const p of new Set([...Object.keys(pkg.files), ...Object.keys(w.parts)])) {
      if (!/\.vml$/i.test(p)) continue;
      const t = w.text(p) || '';
      for (const m of t.matchAll(/<(?:[\w.-]+:)?idmap\b[^>]*\bdata=["']([\d,]+)["']/g))
        for (const n of m[1].split(',')) max = Math.max(max, +n);
    }
    idmap = max + 1;
    vPart = w.fresh('xl/drawings/', 'vmlDrawing', 'vml');
    const rid = rels.add('vmlDrawing', relTarget(x.part, vPart));
    w.types.ext('vml', CT.vml);
    vml = VML_HEAD(idmap) + '</xml>';
    needR();
    legacy = `<${P}legacyDrawing r:id="${rid}"/>`;
  }
  const others = [];
  for (const sh of vmlShapes(vml)) {
    if (isNoteShape(sh)) vml = vml.replace(sh, () => '');
    else others.push(sh);
  }
  let n = 1;
  const usedIds = new Set(others.map((o) => +((/_x0000_s(\d+)/.exec(o) || [])[1] || 0)));
  const nextId = () => {
    let id;
    do id = idmap * 1024 + n++;
    while (usedIds.has(id));
    return id;
  };
  const shapes = notes.map(({ r, c, n: note }) => {
    const oldKey = note._vmlKey;
    const old = oldKey && info.shapes.get(oldKey);
    return noteShape(old, nextId(), r, c);
  });
  vml = vmlRootNs(vml).replace(/<\/xml>\s*$/, () => shapes.join('') + '</xml>');
  w.set(vPart, vml);
  return legacy !== undefined ? { legacy } : {};
}
// the id of a person who writes threaded comments, added to the workbook's persons when new
function personFinder(ctx) {
  const { w, pkg } = ctx;
  // the people as the package has them, and those added in this save (kept with the writer: every save starts again
  // from the package as read, so the read package itself is never changed)
  const ps = w.persons || (w.persons = { list: new Map(pkg.persons || []), part: pkg.personsPart || null });
  return (who) => {
    const name = who || 'DotAny';
    for (const [id, n] of ps.list) if (n === name) return id;
    if (!ps.part) {
      ps.part = 'xl/persons/person.xml';
      w.rels(pkg.wbPart).add('person', relTarget(pkg.wbPart, ps.part));
      w.types.override(ps.part, CT.persons);
      w.set(
        ps.part,
        XML_HEAD
          + '<personList xmlns="http://schemas.microsoft.com/office/spreadsheetml/2018/threadedcomments" xmlns:x="http://schemas.openxmlformats.org/spreadsheetml/2006/main"></personList>'
      );
    }
    const id = guid();
    ps.list.set(id, name);
    w.set(
      ps.part,
      w
        .text(ps.part)
        .replace(
          /<\/personList>\s*$/,
          () =>
            `<person displayName="${escAttr(name)}" id="${id}" userId="${escAttr(name)}" providerId="None"/></personList>`
        )
    );
    return id;
  };
}

// ---------- drawings written ----------
const DRAW_NS =
  '<xdr:wsDr xmlns:xdr="http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">';
function writeDrawing(s, ctx, needR) {
  const { w, book, pkg } = ctx;
  const x = s.x;
  const objs = s.objs || [];
  const sheetRels = w.rels(x.part);
  const geo = geometry(s);
  let part = x.drawing && x.drawing.part;
  let result;
  if (!objs.length) {
    if (!part) return undefined;
    // the drawing goes, with its charts and pictures
    sheetRels.remove(x.drawing.rid);
    w.release(part);
    return '';
  }
  if (!part) {
    part = w.fresh('xl/drawings/', 'drawing', 'xml');
    const rid = sheetRels.add('drawing', relTarget(x.part, part));
    w.types.override(part, CT.drawing);
    // (the sheet's own x is left as read: every save starts again from the package as it was read)
    needR();
    result = `<drawing r:id="${rid}"/>`.replace(
      '<drawing',
      '<' + ((/<([\w.-]+:)?worksheet\b/.exec(x.xml) || [])[1] || '') + 'drawing'
    );
  }
  const drels = w.rels(part);
  const usedRels = new Set();
  let maxId = Math.max(1, ...objs.map((o) => +o.id || 0).filter(Number.isFinite));
  // an object keeps its own id when no other object has it
  const counts = new Map();
  for (const o of objs) counts.set(+o.id, (counts.get(+o.id) || 0) + 1);
  const newId = (o) => (o && +o.id > 0 && counts.get(+o.id) === 1 ? +o.id : ++maxId);
  // a chart's cached values, from the cells as they are now
  const cache = (ref) => cacheOf(book, ctx.value, ref);
  // a picture's bytes as a new media part, related from the drawing
  const picRid = (o) => {
    const d = dataUrlParts(o.src);
    if (!d) return null;
    const media = w.fresh('xl/media/', 'image', d.ext);
    w.media[media] = d.base64;
    w.types.ext(d.ext, mediaType(d.ext));
    return drels.add('image', relTarget(part, media));
  };
  const out = [];
  const groupsDone = new Set();
  for (const o of objs) {
    if (o.group) {
      if (groupsDone.has(o.group)) continue;
      groupsDone.add(o.group);
      // a group is written where it was, as the group it was: members taken away go from it, and a member whose
      // text, look, picture or chart changed is changed inside it
      const members = objs.filter((y) => y.group === o.group && y._gxml);
      if (!members.length) continue;
      let gx = members[0]._gxml;
      for (const m of members[0]._gall || []) if (!members.some((y) => y._mxml === m)) gx = gx.replace(m, () => '');
      for (const m of members) {
        if (!m._mxml || objUnchanged(m)) continue;
        let mx = m._mxml;
        if (m.kind === 'shape' || m.kind === 'text') mx = editShape(m, mx);
        else if (m.kind === 'pic' && m._orig && m.src !== m._orig.src) {
          const rid = picRid(m);
          if (rid) mx = mx.replace(/(\sr:(?:embed|link)\s*=\s*")[^"]*(")/, (all, a, b) => a + rid + b);
        } else if (m.kind === 'chart' && m._part && w.exists(m._part))
          w.set(m._part, chartXml(m.chart, cache, epoch.base === 24107));
        gx = gx.replace(m._mxml, () => mx);
      }
      if (!/<(?:\w+:)?(?:sp|pic|cxnSp|graphicFrame)\b/.test(gx)) continue;
      out.push(reanchor(members[0], gx, geo));
      for (const r of drels.list) if (gx.includes(`"${r.id}"`)) usedRels.add(r.id);
      continue;
    }
    if (o._keep && o._xml) {
      out.push(o._anchor ? reanchor(o, o._xml, geo) : o._xml);
      for (const r of drels.list) if (o._xml.includes(`"${r.id}"`)) usedRels.add(r.id);
      continue;
    }
    const unchanged = o._xml && objUnchanged(o);
    if (o.kind === 'chart') {
      let cpart = o._part,
        rid = o._rid;
      const newChart = !cpart || !w.exists(cpart);
      if (newChart) {
        cpart = w.fresh('xl/charts/', 'chart', 'xml');
        rid = drels.add('chart', relTarget(part, cpart));
        w.types.override(cpart, CT.chart);
      }
      if (newChart || !o._orig || !same(o.chart, o._orig.chart))
        w.set(cpart, chartXml(o.chart, cache, epoch.base === 24107));
      usedRels.add(rid);
      if (o._xml) out.push(reanchor(o, o._xml, geo));
      else out.push(anchorXml(o, frameXml(o, newId(o), rid), geo));
      continue;
    }
    if (o.kind === 'pic') {
      const swapped = !o._xml || !o._orig || o.src !== o._orig.src;
      const rid = swapped ? picRid(o) : o._rid;
      if (!rid) continue;
      usedRels.add(rid);
      if (!swapped) out.push(reanchor(o, o._xml, geo));
      else if (o._xml) {
        // a picture swapped for another keeps its frame: only its blip points at the new image
        out.push(
          reanchor(
            o,
            o._xml.replace(/(\sr:(?:embed|link)\s*=\s*")[^"]*(")/, (all, a, b) => a + rid + b),
            geo
          )
        );
      } else out.push(anchorXml(o, picXml(o, newId(o), rid), geo));
      continue;
    }
    if (o.kind === 'shape' || o.kind === 'text') {
      if (o._xml) {
        // a shape from the file keeps its own look: only what changed (text, fill, line, outline) is put in
        const xml = unchanged ? o._xml : editShape(o, o._xml);
        out.push(reanchor(o, xml, geo));
        for (const r of drels.list) if (xml.includes(`"${r.id}"`)) usedRels.add(r.id);
      } else {
        const id = newId(o);
        out.push(anchorXml(o, spXml(o, id), geo));
      }
      continue;
    }
    if (o._xml) {
      out.push(reanchor(o, o._xml, geo));
      for (const r of drels.list) if (o._xml.includes(`"${r.id}"`)) usedRels.add(r.id);
    }
  }
  // charts and pictures no object uses any more
  for (const r of [...drels.list]) {
    if (usedRels.has(r.id)) continue;
    if (r.mode !== 'External') w.release(join(part, r.target));
    drels.remove(r.id);
  }
  const old = w.text(part);
  const root = old ? (/<([\w.-]+:)?wsDr\b[^>]*>/.exec(old) || [DRAW_NS])[0] : DRAW_NS;
  const pre = (/^<([\w.-]+:)?wsDr/.exec(root) || [])[1] || '';
  let rootTag = root;
  if (!/xmlns:xdr=/.test(rootTag))
    rootTag = rootTag.replace(
      />$/,
      ' xmlns:xdr="http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing">'
    );
  if (!/xmlns:a=/.test(rootTag))
    rootTag = rootTag.replace(/>$/, ' xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">');
  w.set(part, XML_HEAD + rootTag + out.join('') + `</${pre}wsDr>`);
  void pkg;
  return result;
}
// the values a chart reference covers, from the book's cells
function cacheOf(book, value, ref) {
  const m = /^(?:'((?:[^']|'')+)'|([^!]+))!\$?([A-Z]+)\$?(\d+)(?::\$?([A-Z]+)\$?(\d+))?$/.exec(
    String(ref || '').trim()
  );
  if (!m) return null;
  const name = (m[1] || m[2]).replace(/''/g, "'");
  const s = book.find((y) => y.name.toLowerCase() === name.toLowerCase());
  if (!s) return null;
  const c1 = colNo(m[3]),
    r1 = +m[4] - 1,
    c2 = m[5] ? colNo(m[5]) : c1,
    r2 = m[6] ? +m[6] - 1 : r1;
  const values = [];
  let num = true;
  for (let r = r1; r <= r2; r++)
    for (let c = c1; c <= c2; c++) {
      const x = s.rows[r] && s.rows[r][c];
      let v = x;
      if (x && typeof x === 'object') {
        if (x.f != null) {
          try {
            v = value(s, r, c);
          } catch {
            v = x.c && typeof x.c === 'object' ? x.c.n : x.c;
          }
        } else v = x.n;
      } else if (typeof x === 'string' && /^-?\d+(\.\d+)?$/.test(x)) v = +x;
      if (v != null && v !== '' && typeof v !== 'number') num = false;
      values.push(v == null ? '' : v);
    }
  return { num, values };
}

const CT_XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml';
const EMPTY_STYLES =
  XML_HEAD
  + '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts count="0"></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills>'
  + '<borders count="0"></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="0"></cellXfs>'
  + '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles><dxfs count="0"/></styleSheet>';

/**
 * A whole new workbook: from CSV, XLS, ODS, or nothing at all. `book`'s sheets may carry every layer readXlsx gives
 * (styles from `book.styles`); `names`: [[name, 'Sheet!$A$1:$B$2'], …], the defined names the formulas use. `words`: the
 * book comes from a file that keeps numbers as numbers (XLS, ODS, a database), so its strings are text, whatever is in them.
 * Returns { parts, remove, media }.
 */
export function freshXlsx(book, value, names = [], { words = false } = {}) {
  const used = new Set();
  const sheetName = (n) => {
    let s =
        String(n || 'Sheet')
          .replace(/[[\]:*?/\\]/g, ' ')
          .replace(/^'+|'+$/g, '')
          .slice(0, 31)
          .trim() || 'Sheet',
      k = 1,
      base = s;
    while (used.has(s.toLowerCase())) s = base.slice(0, 27) + ' (' + ++k + ')';
    used.add(s.toLowerCase());
    return s;
  };
  // the styles: the book's own, and one for each simple format a cell may have from a text file
  const styles = (book.styles || [{ font: { ...DEFAULT.font } }]).map((st) => ({ ...st }));
  const holder = { styles };
  const base0 = styles[0] || {};
  const fmtIds = {
    date: styleId(holder, { ...base0, numFmt: 'yyyy\\-mm\\-dd' }),
    '%': styleId(holder, { ...base0, numFmt: '0.00%' }),
    ',': styleId(holder, { ...base0, numFmt: '#,##0.00' }),
  };
  const fmtStyle = (x) => {
    const f = x && typeof x === 'object' ? x.fmt : '';
    return f ? fmtIds[f] : undefined;
  };
  const files = {};
  const w = packageWriter(files);
  const meta = {
    part: 'xl/styles.xml',
    xfCount: 0,
    fontCount: 0,
    fillCount: 2,
    borderCount: 0,
    dxfCount: 0,
    fontIds: new Map(),
    fillIds: new Map(),
    borderIds: new Map(),
    fmtIds: new Map(),
    dxfIds: new Map(),
    maxFmt: 163,
  };
  w.set('xl/styles.xml', EMPTY_STYLES);
  const n = book.length;
  const sheetsXml = [];
  // a name Excel doesn't allow (too long, [ ] : * ? / \, or the same as another) is changed, and every reference to it
  // follows: cells' formulas, lists, rules, links, chart series and the book's names (a name two sheets share stays
  // ambiguous and is left alone)
  const named = book.map((s) => sheetName(s.name));
  const renames = book
    .map((s, i) => [String(s.name), named[i]])
    .filter(([a, b]) => a !== b && book.filter((t) => String(t.name).toLowerCase() === a.toLowerCase()).length === 1);
  const rename = (f) =>
    f == null || !renames.length ? f : renames.reduce((t, [a, b]) => renameRefs(t, a, b), String(f));
  const formulaRename = (f) => (f == null || !renames.length ? f : rename('=' + String(f).replace(/^=/, '')).slice(1));
  const sheets = book.map((s, i) => {
    const name = named[i];
    const part = `xl/worksheets/sheet${i + 1}.xml`;
    const xml =
      XML_HEAD
      + `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="${NS_R}"><dimension ref="A1"/><sheetViews><sheetView workbookViewId="0"${i ? '' : ' tabSelected="1"'}/></sheetViews><sheetFormatPr defaultRowHeight="15"/><sheetData/></worksheet>`;
    const at = xml.indexOf('<sheetData/>');
    // the sheet as if it had been read from such a file, with every layer to write. What another file kept beside
    // its items (their XML, ids of its parts) means nothing in this one: the items are written from their models,
    // and what has no model (kept as kind 'other', a picture this code can't show) stays behind
    const clean = (o) => {
      const c = {};
      for (const k of Object.keys(o)) if (k[0] !== '_' && k !== 'group') c[k] = o[k];
      return c;
    };
    const cleanMap = (m) =>
      m && new Map([...m].map(([k, v]) => [k, { ...clean(v), replies: (v.replies || []).map(clean) }]));
    const renamed = (list, fn) => (renames.length && list ? list.map(fn) : list);
    const t = Object.assign(Object.create(Object.getPrototypeOf(s)), s, {
      name,
      rows: renamed(
        s.rows,
        (row) => row && row.map((x) => (x && typeof x === 'object' && x.f != null ? { ...x, f: rename(x.f) } : x))
      ),
      cf: renamed(s.cf && s.cf.map(clean), (o) =>
        // (only a comparison's values are formulas: a text rule's value is the text looked for)
        (o.type === 'hi' && CF_TYPE_OF[o.op]) || o.type === 'other'
          ? {
              ...o,
              value: typeof o.value === 'string' ? formulaRename(o.value) : o.value,
              value2: typeof o.value2 === 'string' ? formulaRename(o.value2) : o.value2,
            }
          : o
      ),
      dv: renamed(s.dv && s.dv.map(clean), (o) => (o.src != null ? { ...o, src: formulaRename(o.src) } : o)),
      links:
        s.links
        && new Map([...s.links].map(([k, v]) => [k, clean(v.loc != null ? { ...v, loc: formulaRename(v.loc) } : v)])),
      notes: cleanMap(s.notes),
      objs: renamed(
        s.objs && s.objs.filter((o) => o.kind !== 'other' && !(o.kind === 'pic' && !o.src)).map(clean),
        (o) =>
          o.chart && o.chart.series
            ? {
                ...o,
                chart: {
                  ...o.chart,
                  series: o.chart.series.map((x) => ({
                    ...x,
                    ref: formulaRename(x.ref),
                    cat: formulaRename(x.cat),
                    nameRef: formulaRename(x.nameRef),
                  })),
                },
              }
            : o
      ),
      x: {
        part,
        xml,
        dataAt: [at, at + '<sheetData/>'.length],
        src: [],
        sty: [],
        rowAttr: [],
        moves: [],
        touched: true,
        layers: new Set(LAYERS),
        wbIndex: i,
        colRaw: [],
      },
    });
    sheetsXml.push(
      `<sheet name="${escAttr(name)}" sheetId="${i + 1}"${s.hidden ? ` state="${s.hidden}"` : ''} r:id="rId${i + 1}"/>`
    );
    return t;
  });
  w.set(
    '[Content_Types].xml',
    XML_HEAD
      + '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>'
      + `<Override PartName="/xl/workbook.xml" ContentType="${CT_XLSX}"/>`
      + book.map((_, i) => `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="${CT.sheet}"/>`).join('')
      + `<Override PartName="/xl/styles.xml" ContentType="${CT.styles}"/></Types>`
  );
  w.set(
    '_rels/.rels',
    XML_HEAD
      + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>'
  );
  w.set(
    'xl/workbook.xml',
    XML_HEAD
      + `<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="${NS_R}">`
      + `<workbookPr${epoch.base === 24107 ? ' date1904="1"' : ''}/><bookViews><workbookView/></bookViews><sheets>${sheetsXml.join('')}</sheets>${names.length ? '<definedNames>' + names.map(([nm, r]) => `<definedName name="${escAttr(nm)}">${esc(formulaRename(r))}</definedName>`).join('') + '</definedNames>' : ''}<calcPr calcId="191029" fullCalcOnLoad="1"/></workbook>`
  );
  w.set(
    'xl/_rels/workbook.xml.rels',
    XML_HEAD
      + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
      + book
        .map(
          (_, i) => `<Relationship Id="rId${i + 1}" Type="${REL('worksheet')}" Target="worksheets/sheet${i + 1}.xml"/>`
        )
        .join('')
      + `<Relationship Id="rId${n + 1}" Type="${REL('styles')}" Target="styles.xml"/></Relationships>`
  );
  sheets.styles = styles;
  const pkg = { files, wbPart: 'xl/workbook.xml', styles, styleMeta: meta, persons: new Map() };
  // sheet layers, then every style (from the first: the package has none yet)
  const wbChanges = [];
  const newDxfs = [];
  const dxfIdOf = (style) => {
    const k = styleKey(style);
    if (meta.dxfIds.has(k)) return meta.dxfIds.get(k);
    meta.dxfIds.set(k, newDxfs.length);
    newDxfs.push(style);
    return newDxfs.length - 1;
  };
  for (const s of sheets)
    writeSheet(s, { w, book: sheets, value, fresh: true, dxfIdOf, styles, wbChanges, pkg, fmtStyle, words });
  w.set('xl/styles.xml', appendStyles(w.text('xl/styles.xml'), meta, styles, newDxfs));
  if (wbChanges.length) {
    let wb = w.text('xl/workbook.xml');
    for (const ch of wbChanges) wb = ch(wb);
    w.set('xl/workbook.xml', wb);
  }
  return w.done();
}
export { NotSupported, readChart, chartXml, objContent };
