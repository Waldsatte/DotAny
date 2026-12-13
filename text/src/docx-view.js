// A Word file on one side, the article view on the other. Rust reads and writes the file; here its blocks become
// the editor's document and back. Blocks that come back unchanged are written as their original bytes, so this must
// give back exactly what it was given for anything not edited. Pure, so it can be tested under Node.
import { Fragment } from 'prosemirror-model';
import { schema, COLOR_HEX, ALERT_TITLE, DEFAULT_SIZE } from './schema.js';
import { toOMML, lookOf, paraPrOf, placed } from './equation.js';

const N = schema.nodes,
  M = schema.marks;
const HEX_NAME = Object.fromEntries(Object.entries(COLOR_HEX).map(([k, v]) => [v, k]));

// the file counts places in characters (code points); a JavaScript string's length counts UTF-16 units
const count = (s) => {
  let n = 0;
  for (const _ of s) n++;
  return n;
};
const slice = (s, from, to) => [...s].slice(from, to).join('');

// Sizes are shown in proportion to the file's body text, which the editor draws at its usual size: in a file whose body
// is 10.5 pt, text set to 10.5 pt and text that sets no size look the same, as they do in Word. `base` is that body
// size in half-points, as Word counts sizes. A document made here starts from a blank one whose body is 12 pt.
export const BLANK_BASE_SZ = 24;
// the file being read or written; each conversion sets it before it starts and runs to the end without a pause
let base = BLANK_BASE_SZ;
const pxOf = (sz) => (sz * DEFAULT_SIZE) / base;
const szOf = (px) => Math.round((px * base) / DEFAULT_SIZE);

function inline(runs, spans = []) {
  const out = [];
  const cuts = new Set();
  for (const s of spans) cuts.add(s.from).add(s.to);
  const over = (a, b) => spans.filter((s) => s.from <= a && s.to >= b).map((s) => M.comment.create({ id: s.id }));
  let at = 0;
  for (const run of runs || []) {
    if (run.math) {
      const m = run.math;
      const attrs = {
        src: m.src,
        orig: m.src,
        omml: m.omml,
        mathml: m.mathml || '',
        display: !!m.display,
        fixed: !!m.fixed,
      };
      out.push(N.math.create(attrs, null, spans.length ? over(at, at + 1) : []));
      at += 1;
      continue;
    }
    if (run.field) {
      const attrs = { tag: run.field.tag, text: run.field.text || '' };
      out.push(N.field.create(attrs, null, spans.length ? over(at, at + 1) : []));
      at += 1;
      continue;
    }
    if (run.note) {
      const n = run.note;
      const attrs = { id: n.id, text: n.text || '', fixed: !!n.fixed };
      out.push(N.footnote.create(attrs, null, spans.length ? over(at, at + 1) : []));
      at += 1;
      continue;
    }
    const marks = [];
    if (run.b) marks.push(M.strong.create());
    if (run.i) marks.push(M.em.create());
    if (run.u) marks.push(M.underline.create());
    if (run.s) marks.push(M.strike.create());
    if (run.va) marks.push(M.vert.create({ v: run.va }));
    if (run.hl) marks.push(M.hl.create({ c: run.hl }));
    if (run.sz != null) marks.push(M.size.create({ px: pxOf(run.sz) }));
    if (run.color != null) marks.push(M.color.create({ c: HEX_NAME[run.color] || '#' + run.color }));
    if (run.extra != null) marks.push(M.rx.create({ id: run.extra }));
    if (run.font) marks.push(M.font.create({ latin: run.font.latin ?? null, east: run.font.east ?? null }));
    if (run.link) marks.push(M.link.create({ href: run.link.href, tag: run.link.tag ?? null }));
    // the run in pieces wherever a comment starts or ends, each piece with the comments over it
    const len = count(run.t);
    const inside = [...cuts].filter((c) => c > at && c < at + len).map((c) => c - at);
    const edges = [0, ...inside.sort((a, b) => a - b), len];
    for (let k = 0; k + 1 < edges.length; k++) {
      const [a, b] = [edges[k], edges[k + 1]];
      if (a === b) continue;
      const withComments = spans.length ? [...marks, ...over(at + a, at + b)] : marks;
      const pieces = (spans.length ? slice(run.t, a, b) : run.t).split('\n');
      pieces.forEach((piece, i) => {
        if (piece) out.push(schema.text(piece, withComments));
        if (i < pieces.length - 1) out.push(N.hard_break.create(null, null, withComments));
      });
    }
    at += len;
  }
  return out;
}

const blockAttrs = (p) => ({
  align: p.align || null,
  lh: p.line != null ? p.line / 240 : null,
  pid: p.id ?? null,
  ppr: p.ppr || '',
});
function textblock(p) {
  const attrs = blockAttrs(p);
  return p.style
    ? N.heading.create({ ...attrs, level: +p.style[1] }, inline(p.runs, p.comments))
    : N.paragraph.create(attrs, inline(p.runs, p.comments));
}

// list paragraphs nest by level; a change of kind or number starts another list at that level
function nest(paras, from, level) {
  const lists = [];
  let i = from;
  while (i < paras.length && paras[i].list && paras[i].list.level >= level) {
    const head = paras[i].list;
    const type = head.kind === 'bullet' ? N.bullet_list : N.ordered_list;
    const items = [];
    while (
      i < paras.length
      && paras[i].list
      && paras[i].list.level >= level
      && (paras[i].list.level > level || (paras[i].list.kind === head.kind && paras[i].list.num === head.num))
    ) {
      const kids = [textblock(paras[i])];
      i++;
      if (i < paras.length && paras[i].list && paras[i].list.level > level) {
        const inner = nest(paras, i, level + 1);
        kids.push(...inner.lists);
        i = inner.next;
      }
      items.push(N.list_item.create(null, kids));
    }
    lists.push(type.create({ num: head.num ?? null }, items));
  }
  return { lists, next: i };
}

// the words a locked block stands for in text (find, the word count, Markdown, plain text)
const lockedLabel = (b, T) =>
  b.revisions && b.revisions.length
    ? withoutTakenOut(b)
    : b.text || (b.kind === 'picture' ? T('图像') : b.rows && b.rows.length ? '' : T('暂不支持渲染的元素'));
// a paragraph's words as they read now, what its tracked changes took out left out
const withoutTakenOut = (b) => {
  const chars = [...b.text];
  for (const r of b.revisions) if (r.kind === 'del') for (let i = r.at; i < r.at + r.len; i++) chars[i] = '';
  return chars.join('');
};
// the words it shows: one that shows its pictures needs no word for them
const lockedShown = (b, T) => (b.pictures && b.pictures.length && !b.text ? '' : lockedLabel(b, T));

// a table, each cell holding its paragraphs and, in their places among them, the tables inside it
function tableNode(b, tid) {
  const rows = b.rows.map((r) =>
    N.table_row.create(
      { trpr: r.trpr || '', prex: r.prex || '' },
      r.cells.map((c) => {
        const kids = [];
        const tables = c.tables || [];
        let t = 0;
        c.paras.forEach((p, i) => {
          while (t < tables.length && tables[t].at <= i) kids.push(tableNode(tables[t++], null));
          kids.push(textblock(p));
        });
        while (t < tables.length) kids.push(tableNode(tables[t++], null));
        return (c.head ? N.table_header : N.table_cell).create(
          {
            tcpr: c.tcpr || '',
            colspan: c.colspan || 1,
            rowspan: c.rowspan || 1,
            below: c.below && c.below.length ? c.below : null,
          },
          kids.length ? kids : [N.paragraph.create()]
        );
      })
    )
  );
  const head = rows[0] && rows[0].firstChild;
  const hh = head && head.attrs.tcpr ? headRule(head.attrs.tcpr) : null;
  return N.table.create({ tid, tblpr: b.tblpr || '', grid: b.grid || '', bd: bdOf(b.tblpr), hh }, rows);
}

/** The document from the file's blocks, with the comments the file shows (`Opened.comments`). */
export function blocksToDoc(blocks, T = (s) => s, comments = [], baseSz = BLANK_BASE_SZ, margins = {}) {
  base = baseSz;
  const out = [];
  for (let i = 0; i < blocks.length;) {
    const b = blocks[i];
    if (b.type === 'para' && b.list) {
      const run = [];
      let j = i;
      while (j < blocks.length && blocks[j].type === 'para' && blocks[j].list) run.push(blocks[j++]);
      out.push(...nest(run, 0, 0).lists);
      i = j;
      continue;
    }
    i++;
    if (b.type === 'para') out.push(textblock(b));
    else if (b.type === 'image')
      out.push(
        N.image.create({ src: b.src || 'docx:' + b.rel, alt: b.alt || '', iid: b.id ?? null, rel: b.rel ?? null })
      );
    else if (b.type === 'locked')
      out.push(
        N.doc_locked.create({
          lid: b.id,
          kind: b.kind,
          text: b.revisions && b.revisions.length ? b.text : lockedShown(b, T),
          plain: lockedLabel(b, T),
          style: b.style || null,
          rows: b.rows && b.rows.length ? b.rows : null,
          pictures: b.pictures && b.pictures.length ? b.pictures : null,
          maths: b.maths && b.maths.length ? b.maths : null,
          revisions: b.revisions && b.revisions.length ? b.revisions : null,
          accepted: b.accepted || null,
          rejected: b.rejected || null,
        })
      );
    else if (b.type === 'table') out.push(tableNode(b, b.id ?? null));
    else if (b.type === 'toc')
      out.push(N.toc.create({ tid: b.id ?? null, title: b.title ?? null, entries: b.entries || [] }));
  }
  if (!out.length) out.push(N.paragraph.create());
  const doc = N.doc.create({ comments, head: margins.header || null, foot: margins.footer || null }, out);
  if (!out.some((n) => n.type === N.toc)) return doc;
  const seen = seenOf(doc);
  return doc.copy(Fragment.from(out.map((n) => (n.type === N.toc ? N.toc.create({ ...n.attrs, seen }) : n))));
}

/** The words each comment is on in this paragraph, in characters, in the order the file keeps them. */
function spansOf(block) {
  const spans = [];
  let at = 0;
  block.forEach((child) => {
    const len = child.isText ? count(child.text) : 1;
    for (const m of child.marks) {
      if (m.type !== M.comment) continue;
      const last = spans.findLast((s) => s.id === m.attrs.id);
      if (last && last.to === at) last.to = at + len;
      else spans.push({ id: m.attrs.id, from: at, to: at + len });
    }
    at += len;
  });
  return spans.sort((a, b) => a.from - b.from || a.to - b.to || a.id - b.id);
}

function runsOf(block) {
  const runs = [];
  const add = (t, marks) => {
    const run = { t };
    for (const m of marks) {
      if (m.type === M.strong) run.b = true;
      else if (m.type === M.em) run.i = true;
      else if (m.type === M.underline) run.u = true;
      else if (m.type === M.strike) run.s = true;
      else if (m.type === M.vert) run.va = m.attrs.v;
      else if (m.type === M.hl) run.hl = m.attrs.c;
      else if (m.type === M.size) run.sz = szOf(m.attrs.px);
      else if (m.type === M.color) run.color = COLOR_HEX[m.attrs.c] || m.attrs.c.replace(/^#/, '');
      else if (m.type === M.rx) run.extra = m.attrs.id;
      else if (m.type === M.font) run.font = fontOf(m.attrs);
      else if (m.type === M.link) run.link = m.attrs.tag == null ? { href: m.attrs.href } : { ...m.attrs };
    }
    const last = runs[runs.length - 1];
    const sameLink = (a, b) => (!a && !b) || (a && b && a.href === b.href && a.tag === b.tag);
    const sameFont = (a, b) => (!a && !b) || (a && b && a.latin === b.latin && a.east === b.east);
    if (
      last
      && !last.math
      && !last.note
      && !last.field
      && ['b', 'i', 'u', 's', 'va', 'hl', 'sz', 'color', 'extra'].every((k) => last[k] === run[k])
      && sameLink(last.link, run.link)
      && sameFont(last.font, run.font)
    )
      last.t += t;
    else runs.push(run);
  };
  // an equation alone in its paragraph is set on a line of its own, as Word sets it
  const alone = block.childCount === 1;
  block.forEach((child) => {
    if (child.isText) add(child.text, child.marks);
    else if (child.type === N.hard_break) add('\n', child.marks);
    else if (child.type === N.math) runs.push({ t: MATH_CHAR, math: mathOf(child.attrs, alone) });
    else if (child.type === N.footnote) runs.push({ t: MATH_CHAR, note: noteOf(child.attrs) });
    else if (child.type === N.field)
      runs.push({ t: MATH_CHAR, field: { tag: child.attrs.tag, text: child.attrs.text } });
  });
  return runs;
}

// as the reader writes one: a font left to the paragraph's own is left out
const fontOf = (a) => {
  const f = {};
  if (a.latin) f.latin = a.latin;
  if (a.east) f.east = a.east;
  return f;
};
// as the reader writes one: what is off is left out
const noteOf = (a) => (a.fixed ? { id: a.id, text: a.text, fixed: true } : { id: a.id, text: a.text });

// the one character an equation, a footnote or a field takes among a paragraph's words, as the file counts them
const MATH_CHAR = '￼';

/** An equation as the file is to have it: the file's own as it was, unless it was edited or is new. */
function mathOf(a, display) {
  // as the reader writes one: what is empty or off is left out
  const m = (omml, mathml) => {
    const out = { omml, src: a.src };
    if (mathml) out.mathml = mathml;
    if (display) out.display = true;
    if (a.fixed && a.src === a.orig) out.fixed = true;
    return out;
  };
  if (a.omml && a.src === a.orig) {
    if (a.display === display) return m(a.omml, a.mathml);
    // only moved to or from a line of its own
    return m(placed(a.omml, display));
  }
  return m(toOMML(a.src, { display, look: lookOf(a.omml), paraPr: paraPrOf(a.omml) }));
}

function paraOf(node, list) {
  const a = node.attrs,
    p = { type: 'para', runs: runsOf(node) };
  if (a.pid != null) p.id = a.pid;
  if (node.type === N.heading) p.style = 'h' + a.level;
  if (a.align) p.align = a.align;
  if (a.lh != null) p.line = Math.round(a.lh * 240);
  if (list) p.list = list;
  if (a.ppr) p.ppr = a.ppr;
  const spans = spansOf(node);
  if (spans.length) p.comments = spans;
  return p;
}

// a table cell's paragraphs carry no comments: a comment's words are in the document's own paragraphs
function plainPara(node) {
  const { type, comments, ...p } = paraOf(node, null);
  return p;
}

function cellOf(node) {
  // a cell holds paragraphs and tables; anything else nested in one reads as its paragraphs
  const paras = [],
    tables = [];
  node.descendants((n) => {
    if (n.type === N.table) {
      tables.push({ at: paras.length, ...tableOf(n) });
      return false;
    }
    if (n.isTextblock) {
      paras.push(plainPara(n));
      return false;
    }
    return true;
  });
  if (!paras.length && !tables.length) paras.push({ runs: [] });
  return tables.length ? { paras, tables } : { paras };
}

/** The borders a table already has, as the panel keeps them: an edge the file turns off is null. */
function bdOf(xml) {
  if (!xml) return null;
  const zone = /<w:tblBorders>([\s\S]*?)<\/w:tblBorders>/.exec(xml);
  if (!zone) return null;
  const one = (w) => {
    const m = new RegExp('<w:' + w + '\\b[^>]*/>').exec(zone[1]);
    if (!m) return null;
    const v = /w:val="([a-zA-Z]+)"/.exec(m[0]);
    const sz = /w:sz="(\d+)"/.exec(m[0]);
    const c = /w:color="([^"]+)"/.exec(m[0]);
    const val = v ? v[1].toLowerCase() : 'single';
    if (val === 'none' || val === 'nil') return null;
    const style = val === 'double' ? 'double' : val === 'dashed' ? 'dashed' : val === 'dotted' ? 'dotted' : 'single';
    return { v: style, sz: sz ? +sz[1] : 4, c: c && c[1] !== 'auto' ? c[1].toUpperCase() : 'auto' };
  };
  return { t: one('top'), b: one('bottom'), l: one('left'), r: one('right'), ih: one('insideH'), iv: one('insideV') };
}

/** Put a bottom border on a cell, replacing whatever border it already had. */
function tcWithBottom(tc, e) {
  let x = (tc || '').replace(/<w:tcBorders>[\s\S]*?<\/w:tcBorders>/, '');
  if (!e) return x;
  const tag =
    '<w:tcBorders><w:bottom w:val="' + e.v + '" w:sz="' + e.sz + '" w:space="0" w:color="' + e.c + '"/></w:tcBorders>';
  const marks = [/<w:tcW\b[^>]*\/>/, /<w:gridSpan\b[^>]*\/>/, /<w:vMerge\b[^>]*\/>/];
  let end = 0;
  for (const re of marks) {
    const m = re.exec(x);
    if (m && m.index + m[0].length > end) end = m.index + m[0].length;
  }
  return end ? x.slice(0, end) + tag + x.slice(end) : tag + x;
}

/** A cell's own bottom border, when it is the thin rule under a header. */
function headRule(tc) {
  const zone = /<w:tcBorders>([\s\S]*?)<\/w:tcBorders>/.exec(tc || '');
  if (!zone) return null;
  const m = /<w:bottom\b[^>]*\/>/.exec(zone[1]);
  if (!m) return null;
  const v = /w:val="([a-zA-Z]+)"/.exec(m[0]);
  const sz = /w:sz="(\d+)"/.exec(m[0]);
  const c = /w:color="([^"]+)"/.exec(m[0]);
  if (v && (v[1] === 'none' || v[1] === 'nil')) return null;
  return { v: v ? v[1] : 'single', sz: sz ? +sz[1] : 6, c: c && c[1] !== 'auto' ? c[1].toUpperCase() : 'auto' };
}

function tblprOf(attrs) {
  const bd = attrs.bd;
  if (!bd || !attrs.bdSet) return attrs.tblpr || '';
  const e = (k, w) => {
    const x = bd[k];
    if (!x || x.v === 'none') return '<w:' + w + ' w:val="none" w:sz="0" w:space="0" w:color="auto"/>';
    const c = x.c === 'auto' ? 'auto' : x.c;
    return '<w:' + w + ' w:val="' + x.v + '" w:sz="' + x.sz + '" w:space="0" w:color="' + c + '"/>';
  };
  return (
    '<w:tblPr><w:tblW w:w="5000" w:type="pct"/><w:tblBorders>'
    + e('t', 'top')
    + e('l', 'left')
    + e('b', 'bottom')
    + e('r', 'right')
    + e('ih', 'insideH')
    + e('iv', 'insideV')
    + '</w:tblBorders><w:tblLook w:firstRow="1"/></w:tblPr>'
  );
}

/** A cell's fill, put where Word wants it: after its width, span and border. */
function tcprOf(attrs) {
  let x = attrs.tcpr || '';
  if (!attrs.shd) return x;
  x = x.replace(/<w:shd\b[^>]*\/>/, '');
  const tag = '<w:shd w:val="clear" w:color="auto" w:fill="' + attrs.shd + '"/>';
  const marks = [
    /<w:tcW\b[^>]*\/>/,
    /<w:gridSpan\b[^>]*\/>/,
    /<w:vMerge\b[^>]*\/>/,
    /<w:tcBorders>[\s\S]*?<\/w:tcBorders>/,
  ];
  let end = 0;
  for (const re of marks) {
    const m = re.exec(x);
    if (m && m.index + m[0].length > end) end = m.index + m[0].length;
  }
  return end ? x.slice(0, end) + tag + x.slice(end) : tag + x;
}

function tableOf(n) {
  const b = { rows: [] };
  const tp = tblprOf(n.attrs);
  if (tp) b.tblpr = tp;
  if (n.attrs.grid) b.grid = n.attrs.grid;
  n.forEach((row, ri) => {
    const r = { cells: [] };
    if (row.attrs.trpr) r.trpr = row.attrs.trpr;
    if (row.attrs.prex) r.prex = row.attrs.prex;
    row.forEach((cell) => {
      const { paras, tables } = cellOf(cell);
      const c = { paras };
      let tc = tcprOf(cell.attrs);
      if (ri === 0 && n.attrs.hh) tc = tcWithBottom(tc, n.attrs.hh);
      if (tc) c.tcpr = tc;
      if (cell.type === N.table_header) c.head = true;
      if (cell.attrs.colspan > 1) c.colspan = cell.attrs.colspan;
      if (cell.attrs.rowspan > 1) c.rowspan = cell.attrs.rowspan;
      if (cell.attrs.below) c.below = cell.attrs.below;
      if (tables) c.tables = tables;
      r.cells.push(c);
    });
    b.rows.push(r);
  });
  return b;
}

// Markdown's quotes and code blocks have no Word style of their own here: a quote is indented by the list's half inch, a
// code block is one paragraph, its lines broken, on the light grey the article draws it on
const QUOTE_PPR = '<w:ind w:left="720"/>',
  CODE_PPR = '<w:shd w:val="clear" w:color="auto" w:fill="E2E0DA"/>';

/** The document as blocks. `T` gives the words Text draws itself (an alert's title) in the language on screen. */
export function docToBlocks(doc, T = (s) => s, baseSz = BLANK_BASE_SZ) {
  base = baseSz;
  const out = [];
  let nextKey = 1;
  const walkList = (node, level) => {
    const kind = node.type === N.bullet_list ? 'bullet' : 'ordered';
    const ref = { kind, level };
    if (node.attrs.num != null) ref.num = node.attrs.num;
    else ref.new = nextKey++;
    node.forEach((item) => {
      let first = true;
      item.forEach((kid) => {
        if (first && kid.isTextblock) {
          const p = paraOf(kid, { ...ref });
          // a task's box, as the character Word's own checkboxes show
          if (item.attrs.task != null) p.runs.unshift({ t: item.attrs.task === ' ' ? '☐ ' : '☑ ' });
          out.push(p);
          first = false;
        } else if (kid.type === N.bullet_list || kid.type === N.ordered_list) walkList(kid, level + 1);
        else block(kid);
      });
    });
  };
  const block = (n) => {
    if (n.type === N.code_block) out.push({ ...paraOf(n, null), ppr: CODE_PPR });
    else if (n.isTextblock) out.push(paraOf(n, null));
    else if (n.type === N.blockquote) {
      if (n.attrs.alert)
        out.push({ type: 'para', runs: [{ t: T(ALERT_TITLE[n.attrs.alert]), b: true }], ppr: QUOTE_PPR });
      n.forEach((kid) => out.push({ ...paraOf(kid, null), ppr: QUOTE_PPR }));
    } else if (n.type === N.bullet_list || n.type === N.ordered_list) walkList(n, 0);
    else if (n.type === N.image) {
      const b = { type: 'image', alt: n.attrs.alt };
      if (n.attrs.iid != null) b.id = n.attrs.iid;
      if (n.attrs.rel != null) b.rel = n.attrs.rel;
      else b.src = n.attrs.src;
      if (n.attrs.w) {
        b.width = n.attrs.w;
        b.height = n.attrs.h;
      }
      out.push(b);
    } else if (n.type === N.doc_locked) out.push({ type: 'locked', id: n.attrs.lid, kind: n.attrs.kind });
    else if (n.type === N.toc) {
      const b = { type: 'toc', entries: n.attrs.entries };
      if (n.attrs.tid != null) b.id = n.attrs.tid;
      if (n.attrs.title != null) b.title = n.attrs.title;
      // headings changed since it opened: the entries as they are now, with the pages page view found
      if (n.attrs.seen !== seenOf(doc))
        b.entries = tocHeadings(doc).map(({ level, text, pos }) => {
          const e = { level, text },
            page = tocPage && tocPage(pos);
          if (page) e.page = page;
          return e;
        });
      out.push(b);
    }
    // a Markdown divider: in Word, an empty paragraph with a line under it
    else if (n.type === N.horizontal_rule)
      out.push({
        type: 'para',
        runs: [],
        ppr: '<w:pBdr><w:bottom w:val="single" w:sz="6" w:space="1" w:color="auto"/></w:pBdr>',
      });
    else if (n.type === N.table) {
      const b = { type: 'table' };
      if (n.attrs.tid != null) b.id = n.attrs.tid;
      out.push(Object.assign(b, tableOf(n)));
      // a cell keeps words and tables only; a picture that got into one, by a paste say, comes out after the table and isn't lost
      n.descendants((kid) => {
        if (kid.type === N.image) block(kid);
        return true;
      });
    }
  };
  doc.forEach(block);
  return out;
}

/** The comments to save with the document: every one still here, the ones new to the file in full. */
/** The editor's nodes for blocks from the file (a settled paragraph), in the open file's sizes. */
export const nodesOf = (blocks, T = (s) => s) => blocksToDoc(blocks, T, [], base).content;
/** A paragraph with its tracked changes settled, as the file's reader gives it (a paragraph, not a block), as nodes. */
export const settledNodes = (para, T) => nodesOf([{ ...para, type: 'para' }], T);

/** A table of contents' entries: the headings of levels 1 to 3 that have words, where they are. */
export function tocHeadings(doc) {
  const out = [];
  doc.descendants((n, pos) => {
    if (n.type === N.heading) {
      if (n.attrs.level <= 3) {
        let text = '';
        n.descendants((t) => {
          if (t.isText) text += t.text;
        });
        text = text.replace(/\s+/g, ' ').trim();
        if (text) out.push({ level: n.attrs.level, text, pos });
      }
      return false;
    }
    return !n.isTextblock;
  });
  return out;
}
const seenOf = (doc) => JSON.stringify(tocHeadings(doc).map(({ level, text }) => [level, text]));
// the page a place in the document is on, while page view is on
let tocPage = null;
export const setTocPages = (fn) => (tocPage = fn);

/** The header's and footer's words, as the save sends them: only for a document that has them to send. */
export function marginsOf(doc) {
  const out = {};
  if (doc.attrs.head) out.header = { text: doc.attrs.head.text };
  if (doc.attrs.foot) out.footer = { text: doc.attrs.foot.text };
  return out;
}

export function commentsOf(doc) {
  return doc.attrs.comments.map((c) => {
    const out = { id: c.id };
    for (const k of ['author', 'initials', 'date', 'utc', 'text']) if (c[k]) out[k] = c[k];
    if (c.parent != null) out.parent = c.parent;
    return out;
  });
}

/** After a save: lists that got numbers keep them, so the next save doesn't make new ones. */
export function assignListNumbers(state, assigned) {
  if (!assigned || !assigned.length) return null;
  const numbers = new Map(assigned);
  const tr = state.tr;
  let nextKey = 1;
  state.doc.descendants((node, pos) => {
    if (node.type === N.table) return false;
    if ((node.type === N.bullet_list || node.type === N.ordered_list) && node.attrs.num == null) {
      const key = nextKey++;
      if (numbers.has(key)) tr.setNodeMarkup(pos, null, { ...node.attrs, num: numbers.get(key) });
    }
    return true;
  });
  return tr.docChanged ? tr.setMeta('addToHistory', false) : null;
}

/** Plain words, for saving as text: one line per paragraph, table cells separated by tabs. */
export function docToPlain(doc) {
  const lines = [];
  const walk = (n) => {
    if (n.isTextblock) {
      lines.push(
        n.textBetween(0, n.content.size, '', (leaf) =>
          leaf.type === N.hard_break
            ? '\n'
            : leaf.type === N.math
              ? leaf.attrs.src
              : // a field (a cross-reference, a caption's number) is the result the file shows
                leaf.type === N.field
                ? leaf.attrs.text
                : ''
        )
      );
      return;
    }
    if (n.type === N.table) {
      n.forEach((row) => {
        const cells = [];
        row.forEach((c) => cells.push(c.textContent));
        lines.push(cells.join('\t'));
      });
      return;
    }
    if (n.type === N.doc_locked) {
      if (n.attrs.rows) n.attrs.rows.forEach((r) => lines.push(r.join('\t')));
      else lines.push(n.attrs.plain ?? n.attrs.text);
      return;
    }
    if (n.type === N.image) return;
    n.forEach(walk);
  };
  doc.forEach(walk);
  return lines.join('\n') + '\n';
}
