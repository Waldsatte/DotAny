// The document's shape: only what the toolbar groups can make. No DOM at import time, so tests can use it under Node.
import { Schema } from 'prosemirror-model';
import { tableNodes } from 'prosemirror-tables';

export const DEFAULT_SIZE = 17,
  DEFAULT_LH = 1.7;
// A size mark holds the size as drawn, in px. The editor draws 12 pt text at its usual 17px, and every size in that
// proportion, so a Word file's sizes keep their sizes to one another and to the page.
export const pxOfPt = (pt) => (pt * DEFAULT_SIZE) / 12;
export const ptOfPx = (px) => (px * 12) / DEFAULT_SIZE;
// GitHub's alerts, in the order its documentation gives them
export const ALERTS = ['note', 'tip', 'important', 'warning', 'caution'];
// an alert's title, which Text draws (and writes into Word) rather than keeping in the words; the keys are i18n keys
export const ALERT_TITLE = {
  note: '说明::提示框',
  tip: '提示::提示框',
  important: '重要::提示框',
  warning: '警告::提示框',
  caution: '注意::提示框',
};
// `pid` and `ppr`: which paragraph of a Word file this is, and its properties the toolbar doesn't know about, carried unread
// `inset`: how much further in than its list a Word list paragraph is set, for the list to be drawn there
// `mark`: a Word paragraph's end put in or taken out as a tracked change ({ kind: 'ins' | 'del', author, date, id })
const blockAttrs = {
  align: { default: null },
  lh: { default: null },
  pid: { default: null },
  ppr: { default: '' },
  mark: { default: null },
  inset: { default: null },
};
const readBlock = (dom) => ({ align: dom.style.textAlign || null, lh: parseFloat(dom.style.lineHeight) || null });
/** Who made a tracked change and on what day, for its tip. */
export const changeTip = (a) => [a.author, a.date && a.date.slice(0, 10)].filter(Boolean).join(' · ') || null;
// how far in a paragraph may be drawn, in twentieths of a point: a file's own mistake must not push its words off the page
const MAX_INDENT = 4320;
/** What a Word paragraph's own properties, carried unread, say about its look: its indent, the colour behind it, a
 * border round it or a line under it. Only what the page can draw is read; the properties themselves stay as they are. */
export function paraLook(ppr) {
  if (!ppr) return null;
  const at = (xml, name) => new RegExp(` w:${name}="([^"]*)"`).exec(xml)?.[1];
  const ind = /<w:ind\b[^>]*>/.exec(ppr)?.[0] || '';
  const left = Math.min(Math.max(+(at(ind, 'left') ?? at(ind, 'start') ?? 0) || 0, 0), MAX_INDENT);
  const hang = Math.min(+at(ind, 'hanging') || 0, left);
  const shd = /<w:shd\b[^>]*>/.exec(ppr)?.[0] || '';
  const fill = at(shd, 'val') === 'clear' && /^[0-9A-Fa-f]{6}$/.test(at(shd, 'fill') || '') ? at(shd, 'fill') : null;
  const borders = /<w:pBdr>(.*?)<\/w:pBdr>/s.exec(ppr)?.[1] || '';
  const drawn = (side) => {
    const b = new RegExp(`<w:${side}\\b[^>]*>`).exec(borders)?.[0];
    return !!b && !['nil', 'none'].includes(at(b, 'val'));
  };
  const box = ['top', 'left', 'bottom', 'right'].every(drawn);
  return { left, hang, fill: fill?.toUpperCase() ?? null, box, under: !box && drawn('bottom') };
}
// a list set in from where lists stand (one in a quote): what its first item says goes for all of it. A list inside
// another is carried in by that one (styles.css)
const listInset = (list) => {
  const by = list.firstChild?.firstChild?.attrs.inset;
  return by ? { style: `--inset:${Math.min(by, MAX_INDENT) / 15}px` } : {};
};
const blockStyle = (a) => {
  const look = paraLook(a.ppr);
  let s = (a.align ? `text-align:${a.align};` : '') + (a.lh ? `line-height:${a.lh};` : '');
  // twenty of these to a point, a point 4/3 of a pixel
  if (look?.left) s += `--ind:${look.left / 15}px;`;
  if (look?.hang) s += `--hang:${look.hang / 15}px;`;
  const shade = shadeCss(look?.fill);
  if (shade) s += `--shd:${shade};`;
  const out = s ? { style: s } : {};
  const drawn = [look?.left && 'ind', shade && (look.box ? 'shade box' : 'shade'), look?.under && 'under'].filter(
    Boolean
  );
  if (drawn.length) out['data-look'] = drawn.join(' ');
  // the paragraph's end as a change: a mark after its words, underlined or struck as the words are
  // (no tip of its own: the family's tip is drawn as ::after, which this sign is)
  if (a.mark) out.class = 'mk-' + a.mark.kind;
  return out;
};

// a picture's address stays as the file wrote it; only what the page loads goes through this
let showImage = (src) => src;
export const setImageResolver = (fn) => {
  showImage = fn;
};

const MATHML = 'http://www.w3.org/1998/Math/MathML';

/** Word numbers an equation after a # in its row, and sets the number at the right margin. The reader and the
 * equation line give that number as the row's label (mlabeledtr, label first), which browsers don't draw: the labels
 * are taken out of `math`, their rows left as plain rows, and the numbers returned in a span to set beside it (a line
 * of its own puts it at the right); none when it has no number. */
export function numberOf(math) {
  const doc = math.ownerDocument,
    nums = [];
  for (const tr of [...math.getElementsByTagNameNS(MATHML, 'mlabeledtr')]) {
    const [label, ...cells] = tr.children;
    const row = doc.createElementNS(MATHML, 'mtr');
    row.append(...cells);
    tr.replaceWith(row);
    if (!label || !label.textContent.trim()) continue;
    const n = doc.createElementNS(MATHML, 'math');
    n.append(...label.childNodes);
    nums.push(n);
  }
  if (!nums.length) return null;
  const span = doc.createElement('span');
  span.className = 'eq-num';
  span.append(...nums);
  return span;
}

// an equation of the file, as the MathML Rust read it into; the browser draws MathML itself. None where it can't be
// read, and the words that spell the equation out stay instead.
const mathNode = (m) => {
  if (typeof DOMParser === 'undefined') return null;
  const d = new DOMParser().parseFromString(m.mathml, 'application/xml').documentElement;
  if (!d || d.localName !== 'math' || d.getElementsByTagName('parsererror').length) return null;
  const math = document.importNode(d, true),
    num = numberOf(math);
  if (!num) return math;
  const out = document.createElement('span');
  out.className = 'eq-numbered' + (m.display ? ' block' : '');
  out.append(math, num);
  return out;
};

// words with pictures among them, each after the characters (code points) the file puts before it, and equations
// drawn over the characters that spell them out
const withPictures = (text, pics, maths = []) => {
  if (!pics.length && !maths.length) return [text];
  const chars = [...text];
  const out = [];
  let from = 0;
  const marks = [...pics.map((p) => ({ at: p.at, p })), ...maths.map((m) => ({ at: m.at, m }))];
  for (const k of marks.sort((a, b) => a.at - b.at)) {
    const at = Math.min(Math.max(k.at, from), chars.length);
    const math = k.m && mathNode(k.m);
    if (k.m && !math) continue;
    if (at > from) out.push(chars.slice(from, at).join(''));
    if (math) {
      out.push(math);
      from = Math.min(at + k.m.len, chars.length);
      continue;
    }
    const src = 'docx:' + k.p.rel;
    out.push(['img', { src: showImage(src), alt: '', 'data-src': src }]);
    from = at;
  }
  if (from < chars.length) out.push(chars.slice(from).join(''));
  return out;
};

// the toolbar's colours, and any other a Word file brings; black follows the theme so it stays readable at night
// A Word document's fonts are drawn as named, except its body font: body text is drawn in the family's own face, so
// words that name the body font look like the words that don't.
// A document made in a font chosen for new documents is the exception (`drawnFont`): its body is drawn in that font.
let bodyFont = null,
  drawnFont = null;
/** The body font of the Word document shown, `{ latin, east }`, or null; `drawn`, those of its fonts it is drawn in. */
export const setBodyFont = (f, drawn) => {
  bodyFont = f || null;
  drawnFont = drawn || null;
};
export const getBodyFont = () => bodyFont;
/** The fonts body text is drawn in when they aren't the family's own, `{ latin, east }`, or null. */
export const getDrawnFont = () => drawnFont;
/** Whether a font mark's fonts are the body font: such words are drawn as the words with no font of their own. */
export const isBodyFont = ({ latin, east }) =>
  !!bodyFont && (bodyFont.latin || null) === latin && (bodyFont.east || null) === east;
// The body text size of the Word document shown, in half-points as Word counts sizes: text that names no size is
// drawn at it. A document made here starts from a blank one whose body is 12 pt.
export const BLANK_BASE_SZ = 24;
let bodySz = BLANK_BASE_SZ;
export const setBodySize = (sz) => {
  bodySz = sz > 0 ? sz : BLANK_BASE_SZ;
};
export const getBodySize = () => bodySz;
/** A family name as CSS writes one. */
export const cssFamily = (name) => '"' + name.replace(/["\\]/g, '\\$&') + '"';
// letters in the Latin font, Chinese, Japanese and Korean in the East Asian one, as Word sets them: the family's Latin
// face has no Chinese characters, so a run naming only an East Asian font keeps the family's letters
// (a font it leaves out is the body's, where the body is drawn in its own)
export const fontStack = (f) => {
  const latin = f.latin || (drawnFont && drawnFont.latin),
    east = f.east || (drawnFont && drawnFont.east);
  return [latin ? cssFamily(latin) : '"Stack Sans Text"', east && cssFamily(east), 'var(--font-text)']
    .filter(Boolean)
    .join(', ');
};

// Word's highlighter colours as the file names them; drawn behind the words, see-through so they read in both themes
export const HIGHLIGHT_CSS = {
  yellow: '#ffff00',
  green: '#00ff00',
  cyan: '#00ffff',
  magenta: '#ff00ff',
  blue: '#0000ff',
  red: '#ff0000',
  darkBlue: '#000080',
  darkCyan: '#008080',
  darkGreen: '#008000',
  darkMagenta: '#800080',
  darkRed: '#800000',
  darkYellow: '#808000',
  darkGray: '#808080',
  lightGray: '#c0c0c0',
  black: '#000000',
  white: '#ffffff',
};
export const COLOR_HEX = { gray: '75716B', red: 'B3261E', blue: '1F4FA8', green: '2C6E49' };
const colorCss = (c) => {
  if (!c.startsWith('#')) return `var(--c-${c})`;
  const v = parseInt(c.slice(1), 16);
  return ((v >> 16) & 255) < 48 && ((v >> 8) & 255) < 48 && (v & 255) < 48 ? 'var(--text)' : c;
};

// ---------- a Word table's borders and its cells' fill, as the page draws them ----------
// An edge is { v: Word's line style, sz: eighths of a point, c: 'auto' or RRGGBB }; null is none (docx-view.js reads
// and writes them). Each of the table's edges goes to the page as a CSS variable: the outside ones are the table's own
// border, which `hidden` turns off over the cells' too; the inside ones are every cell's. An edge the file leaves to
// the table style, and a table whose borders are a plain grid (the one a table made here gets), keep Text's own line.
const TEXT_LINE = '1px solid var(--tool)';
const HEX_VAR = Object.fromEntries(Object.entries(COLOR_HEX).map(([k, v]) => [v, `var(--c-${k})`]));
const lineCss = (v) =>
  /double|triple|thinThick|thickThin/.test(v)
    ? 'double'
    : /dash/i.test(v)
      ? 'dashed'
      : /dot/i.test(v)
        ? 'dotted'
        : 'solid';
/** The colour a border is drawn in: Word's automatic colour and anything near black in the text's own, Text's light grey
 * (a table made from a note) as Text's own line. */
const borderColor = (c) =>
  c === 'auto' ? 'var(--text)' : c === 'E2E0DA' ? 'var(--tool)' : HEX_VAR[c] || colorCss('#' + c);
const edgeCss = (e, off) => {
  if (e === undefined) return TEXT_LINE;
  if (!e) return off;
  const style = lineCss(e.v),
    // a double line is two lines of the width with a gap between: CSS needs three pixels to draw one
    px = style === 'double' ? Math.max(3, e.sz / 2) : e.sz / 6;
  return +px.toFixed(2) + 'px ' + style + ' ' + borderColor(e.c);
};
const OUTSIDE = { t: 'top', r: 'right', b: 'bottom', l: 'left' };
const PLAIN = (e) => !!e && e.v === 'single' && e.sz === 4 && e.c === 'auto';
/** The attributes a Word table is drawn with, for its borders; null where Text draws its own lines. */
export function bordersDom(bd, hh) {
  const edges = bd || {};
  if (!hh && ['t', 'b', 'l', 'r', 'ih', 'iv'].every((k) => edges[k] === undefined || PLAIN(edges[k]))) return null;
  const vars = Object.keys(OUTSIDE).map((k) => `--bd-${k}:${edgeCss(edges[k], 'hidden')}`);
  vars.push(`--bd-ih:${edgeCss(edges.ih, 'none')}`, `--bd-iv:${edgeCss(edges.iv, 'none')}`);
  if (hh) vars.push(`--bd-hh:${edgeCss(hh, 'none')}`);
  return { 'data-bd': '', ...(hh ? { 'data-hh': '' } : {}), style: vars.join(';') };
}
/** How a cell's fill is drawn: Text's light grey as itself, white as the page, any other as the highlighter is. */
export const shadeCss = (fill) =>
  !fill || fill === 'FFFFFF'
    ? null
    : fill === 'E2E0DA'
      ? 'var(--tool)'
      : fill === 'CCCBC7'
        ? 'var(--sel)'
        : `color-mix(in srgb, #${fill} 45%, transparent)`;

// a Word cell's properties travel unread; a cell merged down also keeps, as the file has them, the cells that continue
// it in the rows below (Word writes one in each), so an edit elsewhere doesn't change them. Its fill is read from them
// (docx-view.js) so the page can draw it
const baseTables = tableNodes({
  tableGroup: 'block',
  cellContent: 'block+',
  cellAttributes: {
    tcpr: { default: '' },
    below: { default: null },
    shd: {
      default: null,
      setDOMAttr(fill, attrs) {
        const css = shadeCss(fill);
        if (!css) return;
        attrs['data-shd'] = fill;
        attrs.style = (attrs.style ? attrs.style + ';' : '') + '--shd:' + css;
      },
    },
  },
});
const wordTables = {
  ...baseTables,
  table: {
    ...baseTables.table,
    attrs: {
      tid: { default: null },
      tblpr: { default: '' },
      grid: { default: '' },
      bd: { default: null },
      hh: { default: null },
    },
    toDOM: (node) => {
      const b = bordersDom(node.attrs.bd, node.attrs.hh);
      return b ? ['table', b, ['tbody', 0]] : ['table', ['tbody', 0]];
    },
  },
  table_row: { ...baseTables.table_row, attrs: { trpr: { default: '' }, prex: { default: '' } } },
};

/** Each column's share of the table's width, from a Word table's grid, when it has one for every column; else null. */
export function columnShares(grid, columns) {
  const widths = [...(grid || '').matchAll(/<w:gridCol\b[^>]*\bw:w="(\d+)"/g)].map((m) => +m[1]);
  const total = widths.reduce((a, b) => a + b, 0);
  if (!columns || widths.length !== columns || !(total > 0)) return null;
  return widths.map((w) => w / total);
}

function changeMark(tag) {
  return {
    attrs: { author: { default: null }, date: { default: null }, rid: { default: null } },
    excludes: 'ins del',
    inclusive: false,
    parseDOM: [
      {
        tag: tag + '.rv',
        getAttrs: (d) => ({
          author: d.dataset.author || null,
          date: d.dataset.date || null,
          rid: d.dataset.rid || null,
        }),
      },
    ],
    toDOM: (m) => {
      const a = { class: 'rv', 'data-tip': changeTip(m.attrs) };
      if (m.attrs.author) a['data-author'] = m.attrs.author;
      if (m.attrs.date) a['data-date'] = m.attrs.date;
      if (m.attrs.rid) a['data-rid'] = m.attrs.rid;
      return [tag, a, 0];
    },
  };
}

// a paragraph's words with its tracked changes marked where they are: what was put in, what was taken out
const withChanges = (text, revs) => {
  const chars = [...text],
    out = [];
  let at = 0;
  for (const r of [...revs].sort((a, b) => a.at - b.at)) {
    if (r.at > at) out.push(chars.slice(at, r.at).join(''));
    out.push([
      r.kind === 'del' ? 'del' : 'ins',
      { class: 'rv', 'data-tip': changeTip(r) },
      chars.slice(r.at, r.at + r.len).join(''),
    ]);
    at = r.at + r.len;
  }
  if (at < chars.length) out.push(chars.slice(at).join(''));
  return out;
};

export const schema = new Schema({
  nodes: {
    // a Word file's comments, as the page has them: `docx-view.js` keeps them, the comment marks place them
    // a Word document's header and footer ({ text, fixed, align, first }, the page number as U+FFFC), shown in page view
    doc: { content: 'block+', attrs: { comments: { default: [] }, head: { default: null }, foot: { default: null } } },
    paragraph: {
      group: 'block',
      content: 'inline*',
      attrs: blockAttrs,
      parseDOM: [{ tag: 'p', getAttrs: readBlock }],
      toDOM: (n) => ['p', blockStyle(n.attrs), 0],
    },
    heading: {
      group: 'block',
      content: 'inline*',
      defining: true,
      attrs: { ...blockAttrs, level: { default: 1 } },
      // 1-3 are what the toolbar makes; a Markdown file may also have 4-6
      parseDOM: [1, 2, 3, 4, 5, 6].map((level) => ({
        tag: 'h' + level,
        getAttrs: (d) => ({ ...readBlock(d), level }),
      })),
      toDOM: (n) => ['h' + n.attrs.level, blockStyle(n.attrs), 0],
    },
    // how a Markdown file wrote its list (marker, first number, blank lines between items) travels with the list
    bullet_list: {
      group: 'block',
      content: 'list_item+',
      attrs: { marker: { default: '-' }, loose: { default: false }, num: { default: null }, key: { default: null } },
      parseDOM: [{ tag: 'ul' }],
      toDOM: (n) => ['ul', listInset(n), 0],
    },
    ordered_list: {
      group: 'block',
      content: 'list_item+',
      attrs: { start: { default: 1 }, loose: { default: false }, num: { default: null }, key: { default: null } },
      parseDOM: [{ tag: 'ol', getAttrs: (d) => ({ start: +d.getAttribute('start') || 1 }) }],
      toDOM: (n) => ['ol', { ...listInset(n), ...(n.attrs.start === 1 ? {} : { start: n.attrs.start }) }, 0],
    },
    // `task`: a Markdown task item's box as the file writes it, ' ' empty, 'x' or 'X' ticked; null for a plain item
    list_item: {
      content: 'paragraph block*',
      defining: true,
      attrs: { task: { default: null } },
      parseDOM: [{ tag: 'li' }],
      toDOM: (n) => ['li', n.attrs.task == null ? {} : { class: n.attrs.task === ' ' ? 'task' : 'task done' }, 0],
    },
    // a Markdown divider (---)
    horizontal_rule: { group: 'block', parseDOM: [{ tag: 'hr' }], toDOM: () => ['hr'] },
    // a Markdown quote (>). `alert` is one of GitHub's five ([!NOTE] and the rest, see ALERTS), `tag` that first line as
    // the file spells it. The editor draws an alert's title; it is not part of the content.
    blockquote: {
      group: 'block',
      content: 'paragraph+',
      defining: true,
      attrs: { alert: { default: null }, tag: { default: null } },
      parseDOM: [
        { tag: 'blockquote', getAttrs: (d) => ({ alert: ALERTS.includes(d.dataset.alert) ? d.dataset.alert : null }) },
      ],
      toDOM: (n) => ['blockquote', n.attrs.alert ? { class: 'alert', 'data-alert': n.attrs.alert } : {}, 0],
    },
    // a fenced Markdown code block: `info` is what follows the opening fence (the language first), `fence` the fence
    code_block: {
      group: 'block',
      content: 'text*',
      marks: '',
      code: true,
      defining: true,
      attrs: { info: { default: '' }, fence: { default: '```' } },
      parseDOM: [{ tag: 'pre', preserveWhitespace: 'full' }],
      toDOM: () => ['pre', ['code', 0]],
    },
    image: {
      group: 'block',
      atom: true,
      draggable: true,
      attrs: {
        src: {},
        alt: { default: '' },
        iid: { default: null },
        rel: { default: null },
        w: { default: null },
        h: { default: null },
      },
      parseDOM: [
        {
          tag: 'img[src]',
          getAttrs: (d) => ({ src: d.dataset.src || d.getAttribute('src'), alt: d.getAttribute('alt') || '' }),
        },
      ],
      toDOM: (n) => ['img', { src: showImage(n.attrs.src), alt: n.attrs.alt, 'data-src': n.attrs.src }],
    },
    ...wordTables,
    // what a Word file holds that can't be edited here: shown, kept exactly, and never removed
    // a Word table of contents: its entries are the headings, drawn as they are now (toc.js); `entries` are the file's
    // own and `seen` the headings it opened with, so a file whose headings are as they were keeps its own
    toc: {
      group: 'block',
      atom: true,
      selectable: true,
      attrs: { tid: { default: null }, title: { default: null }, entries: { default: [] }, seen: { default: null } },
      leafText: () => '',
      toDOM: () => ['div', { class: 'toc' }],
      parseDOM: [{ tag: 'div.toc', ignore: true }],
    },
    doc_locked: {
      group: 'block',
      atom: true,
      selectable: true,
      attrs: {
        lid: {},
        kind: { default: 'paragraph' },
        text: { default: '' },
        // the words it stands for in text, where it shows none of its own (a picture's word); none: its text
        plain: { default: null },
        style: { default: null },
        rows: { default: null },
        // pictures among the words, for showing: { cell: [row, cell] or none, at: characters before it, rel }
        pictures: { default: null },
        // equations among the words, for showing: { cell, at, len: the characters that spell it out, mathml, display }
        maths: { default: null },
        // a paragraph's tracked changes: { kind: 'ins' | 'del', at, len, author, date } over its text, and the
        // paragraphs it becomes with them all accepted or all rejected (blocks), where it can
        revisions: { default: null },
        accepted: { default: null },
        rejected: { default: null },
        // an embedded object's program, by the name it registers (`ChemDraw.Document.6.0`), where it can be drawn anew
        prog: { default: null },
        // the object drawn anew (structures.js): { data: its drawing, base64; src: its picture; width, height: points }.
        // The save writes it in the file's object's place; a new one (no lid) is a new object
        obj: { default: null },
        // an embedded object's size on the page, in points ([width, height]), as the file gives it
        size: { default: null },
      },
      leafText: (n) => n.attrs.plain ?? (n.attrs.text || ''),
      toDOM: (n) => {
        const cls =
          'doc-locked'
          + (n.attrs.style ? ' ' + n.attrs.style : '')
          + (n.attrs.revisions ? ' has-rev' : '')
          + (n.attrs.kind === 'object' ? ' object' : '');
        if (n.attrs.revisions) return ['div', { class: cls }, ...withChanges(n.attrs.text, n.attrs.revisions)];
        // an object shows at its size on the page, as Word shows it (a narrower page narrows it)
        const wide = n.attrs.obj ? n.attrs.obj.width : n.attrs.size && n.attrs.size[0];
        const sized = n.attrs.kind === 'object' && wide > 0 ? { style: `--obj-w: ${+wide.toFixed(2)}pt` } : {};
        if (n.attrs.obj)
          return ['div', { class: cls, ...sized }, ['img', { src: showImage(n.attrs.obj.src), alt: '' }]];
        const pics = n.attrs.pictures || [],
          maths = n.attrs.maths || [];
        const inCell = (ri, ci) => (x) => x.cell && x.cell[0] === ri && x.cell[1] === ci;
        if (n.attrs.rows)
          return [
            'div',
            { class: cls },
            [
              'table',
              [
                'tbody',
                ...n.attrs.rows.map((r, ri) => [
                  'tr',
                  ...r.map((c, ci) => [
                    'td',
                    ...withPictures(c, pics.filter(inCell(ri, ci)), maths.filter(inCell(ri, ci))),
                  ]),
                ]),
              ],
            ],
          ];
        return [
          'div',
          { class: cls, ...sized },
          ...withPictures(
            n.attrs.text,
            pics.filter((p) => !p.cell),
            maths.filter((m) => !m.cell)
          ),
        ];
      },
    },
    text: { group: 'inline' },
    // an equation among the words, in Word's one-line writing of it (`src`), drawn as MathML. One read from a Word file
    // keeps the file's own Office Math (`omml`), the line it was read as (`orig`) and how the file draws it (`mathml`):
    // left unchanged it is written back as it was. `fixed`: the line can't hold all of it (an accent, a box …), so it is
    // shown and kept but not edited. `display`: the file sets it on a line of its own.
    math: {
      group: 'inline',
      inline: true,
      atom: true,
      selectable: true,
      attrs: {
        src: { default: '' },
        orig: { default: null },
        omml: { default: null },
        mathml: { default: '' },
        display: { default: false },
        fixed: { default: false },
      },
      // copied within Text, an equation keeps what it came with
      parseDOM: [
        {
          tag: 'span[data-eq]',
          getAttrs: (d) => ({
            src: d.dataset.eq,
            orig: d.dataset.omml ? (d.dataset.orig ?? null) : null,
            omml: d.dataset.omml || null,
            mathml: d.dataset.mathml || '',
            display: d.dataset.display === '1',
            fixed: d.dataset.fixed === '1',
          }),
        },
      ],
      toDOM: (n) => [
        'span',
        {
          class: 'eq',
          'data-eq': n.attrs.src,
          'data-orig': n.attrs.orig,
          'data-omml': n.attrs.omml,
          'data-mathml': n.attrs.mathml || null,
          'data-display': n.attrs.display ? '1' : null,
          'data-fixed': n.attrs.fixed ? '1' : null,
        },
      ],
      leafText: (n) => n.attrs.src,
    },
    // a Word footnote, at the place of its number in the words: drawn as that number (counted in the document's order),
    // its words listed at the end. `id` is its id in the file (a new one takes the next free one); `fixed`: its words
    // are more than one line in one look, shown and kept but not edited here. It has no words of its own in the text.
    footnote: {
      group: 'inline',
      inline: true,
      atom: true,
      selectable: true,
      marks: 'comment',
      attrs: { id: {}, text: { default: '' }, fixed: { default: false } },
      // copied within Text, a footnote keeps its words; it is given an id of its own where it lands
      parseDOM: [
        {
          tag: 'sup[data-fn]',
          getAttrs: (d) => ({ id: +d.dataset.fn || 0, text: d.dataset.text || '', fixed: d.dataset.fixed === '1' }),
        },
      ],
      toDOM: (n) => [
        'sup',
        { class: 'fn', 'data-fn': n.attrs.id, 'data-text': n.attrs.text, 'data-fixed': n.attrs.fixed ? '1' : null },
      ],
      leafText: () => '',
    },
    // a Word field (a cross-reference, a caption's number, a page number), at its place in the words: drawn as the
    // result the file shows, kept whole as the file has it. `tag` is its place in the document's table of fields, `text`
    // its result. It has no rule to be read back from the page: copied and pasted, it comes as its words, since the
    // field belongs to the file it came from.
    field: {
      group: 'inline',
      inline: true,
      atom: true,
      selectable: true,
      marks: 'comment',
      attrs: { tag: {}, text: { default: '' } },
      toDOM: (n) => ['span', { class: 'fld', 'data-fld': n.attrs.tag }, n.attrs.text],
      leafText: (n) => n.attrs.text,
    },
    hard_break: {
      group: 'inline',
      inline: true,
      selectable: false,
      parseDOM: [{ tag: 'br' }],
      toDOM: () => ['br'],
      leafText: () => '\n',
    },
  },
  marks: {
    strong: { parseDOM: [{ tag: 'strong' }, { tag: 'b' }], toDOM: () => ['strong', 0] },
    em: { parseDOM: [{ tag: 'em' }, { tag: 'i' }], toDOM: () => ['em', 0] },
    // Markdown's inline code; words typed right after it are not code
    code: { code: true, inclusive: false, parseDOM: [{ tag: 'code' }], toDOM: () => ['code', 0] },
    underline: { parseDOM: [{ tag: 'u' }], toDOM: () => ['u', 0] },
    // Word's strikethrough, superscript and subscript (`v`: superscript or subscript), and highlighter (`c`: Word's
    // name for the colour)
    strike: { parseDOM: [{ tag: 's' }, { tag: 'strike' }], toDOM: () => ['s', 0] },
    vert: {
      attrs: { v: {} },
      parseDOM: [
        { tag: 'sup', getAttrs: () => ({ v: 'superscript' }) },
        { tag: 'sub', getAttrs: () => ({ v: 'subscript' }) },
      ],
      toDOM: (m) => [m.attrs.v === 'subscript' ? 'sub' : 'sup', 0],
    },
    hl: {
      attrs: { c: {} },
      parseDOM: [{ tag: 'mark[data-hl]', getAttrs: (d) => ({ c: d.dataset.hl }) }],
      toDOM: (m) => ['mark', { 'data-hl': m.attrs.c, style: `--hl:${HIGHLIGHT_CSS[m.attrs.c] || 'yellow'}` }, 0],
    },
    // a plain colour behind a Word run's words, as RRGGBB: inline code and the marked words of a note saved as Word
    // have theirs from here
    shd: {
      attrs: { c: {} },
      parseDOM: [{ tag: 'mark[data-shd]', getAttrs: (d) => ({ c: d.dataset.shd }) }],
      toDOM: (m) => ['mark', { 'data-shd': m.attrs.c, style: `--shd:${shadeCss(m.attrs.c) || 'transparent'}` }, 0],
    },
    // a Word document's tracked changes: words put in, words taken out (kept until the change is accepted), each with
    // who made it, when, and its id in the file. Words typed next to someone's change are not part of it; while Track
    // Changes is on, track.js marks what is typed and taken out as the user's own
    ins: changeMark('ins'),
    del: changeMark('del'),
    // run properties the toolbar doesn't know about, by their place in the document's table
    rx: {
      attrs: { id: {} },
      excludes: '',
      parseDOM: [{ tag: 'span[data-rx]', getAttrs: (d) => ({ id: +d.dataset.rx }) }],
      toDOM: (m) => ['span', { 'data-rx': m.attrs.id }, 0],
    },
    // the fonts a Word run names, as the file has them (`latin`, `east`)
    font: {
      attrs: { latin: { default: null }, east: { default: null } },
      parseDOM: [
        {
          tag: 'span[data-font]',
          getAttrs: (d) => ({ latin: d.dataset.latin || null, east: d.dataset.east || null }),
        },
      ],
      toDOM: (m) => {
        const { latin, east } = m.attrs;
        const a = { 'data-font': '' };
        if (latin) a['data-latin'] = latin;
        if (east) a['data-east'] = east;
        if (!isBodyFont(m.attrs)) a.style = 'font-family:' + fontStack(m.attrs);
        return ['span', a, 0];
      },
    },
    size: {
      attrs: { px: {} },
      parseDOM: [{ tag: 'span[data-size]', getAttrs: (d) => ({ px: +d.dataset.size }) }],
      toDOM: (m) => ['span', { 'data-size': m.attrs.px, style: `font-size:${m.attrs.px}px` }, 0],
    },
    color: {
      attrs: { c: {} },
      parseDOM: [{ tag: 'span[data-color]', getAttrs: (d) => ({ c: d.dataset.color }) }],
      toDOM: (m) => ['span', { 'data-color': m.attrs.c, style: `color:${colorCss(m.attrs.c)}` }, 0],
    },
    // the words a Word comment is on, by the comment's number; comments may overlap, and words typed at either edge
    // stay outside. Nothing parses one from HTML, so a paste never brings a comment's mark along.
    comment: {
      attrs: { id: {} },
      excludes: '',
      inclusive: false,
      toDOM: (m) => ['span', { class: 'cmt', 'data-cmt': m.attrs.id }, 0],
    },
    // a link, in a Word document: a web or mail address, or `#name` for a bookmark in it. `tag` is the link as the file
    // has it, written back as it was while it still goes where it went. Words typed at its edges stay outside.
    link: {
      attrs: { href: {}, tag: { default: null } },
      inclusive: false,
      parseDOM: [
        {
          tag: 'a[href]',
          getAttrs: (d) => {
            const href = d.getAttribute('href') || '';
            return /^(https?:|mailto:)/i.test(href) ? { href } : false;
          },
        },
      ],
      toDOM: (m) => ['a', { href: m.attrs.href, class: 'lk' }, 0],
    },
  },
});
