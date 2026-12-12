// A Word file (.docx) from a document's blocks. The blocks have the shape DotAny Text gives a Word document's: a
// paragraph is { type: 'para', style, align, runs }, a run { t, b, i, va, sz (half-points), math: { omml } }, then
// tables, pictures and a table of contents. A run may also be a field ({ t: its value now, field: its code }), a
// bookmark's start or end ({ bm, at }) or a footnote ({ note: runs }). Between blocks, { type: 'section' } starts a
// new run of page numbers, { type: 'pagebreak' } a new page and { type: 'titlepage' } marks a title page, which
// shows no page number. The page itself (paper, margins, line spacing, running heads) is the document's `layout`.
// The package is written uncompressed: Word reads it as it is, and pictures don't shrink anyway. A document may come
// with a Word template (wordtemplate.js): its styles, page and running heads then stand in for the layout's.

import { mergeStyles, restyle, dropFields, MEDIA_TYPES, CHAPTER_MARK } from './wordtemplate.js';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const attr = (s) => esc(s).replace(/"/g, '&quot;');
// A4, 2.5 cm on every side, in twentieths of a point: the page when the document says nothing of its own
const PAGE = { w: 11906, h: 16838, top: 1418, bottom: 1418, left: 1418, right: 1418, header: 851, footer: 992 };
export const TEXT_WIDTH = PAGE.w - PAGE.left - PAGE.right;
const EMU_PER_TWIP = 635;
/** The headings' sizes in half-points, by level; a book's chapter is larger than an article's section. */
export const HEAD_SIZES = { 1: (book) => (book ? 32 : 30), 2: () => 28, 3: () => 26, 4: () => 24 };

// ---------- a run of words, an equation, a break ----------
function runXml(r, ctx) {
  // a bookmark inside a formula (its number's) is written with its name at both ends; Word wants an id instead
  if (r.math)
    return r.math.omml.replace(/<w:bookmark(Start|End) w:name="([^"]*)"\/>/g, (all, end, name) =>
      end === 'Start'
        ? `<w:bookmarkStart w:id="${ctx.bookmark(name)}" w:name="${name}"/>`
        : `<w:bookmarkEnd w:id="${ctx.bookmark(name)}"/>`
    );
  if (r.tab) return '<w:r><w:tab/></w:r>';
  if (r.br) return '<w:r><w:br/></w:r>';
  if (r.bm)
    return r.at === 'start'
      ? `<w:bookmarkStart w:id="${ctx.bookmark(r.bm)}" w:name="${attr(r.bm)}"/>`
      : `<w:bookmarkEnd w:id="${ctx.bookmark(r.bm)}"/>`;
  if (r.note)
    return `<w:r><w:rPr><w:rStyle w:val="FootnoteReference"/></w:rPr><w:footnoteReference w:id="${ctx.note(r.note)}"/></w:r>`;
  // properties in the order Word's schema lists them
  const pr =
    (r.mark ? '<w:rStyle w:val="ChapterMark"/>' : '')
    + (r.mono ? '<w:rFonts w:ascii="Consolas" w:hAnsi="Consolas"/>' : '')
    + (r.b ? '<w:b/><w:bCs/>' : '')
    + (r.i ? '<w:i/><w:iCs/>' : '')
    + (r.sz ? `<w:sz w:val="${r.sz}"/><w:szCs w:val="${r.sz}"/>` : '')
    + (r.u ? '<w:u w:val="single"/>' : '')
    + (r.va ? `<w:vertAlign w:val="${r.va}"/>` : '');
  const rpr = pr ? `<w:rPr>${pr}</w:rPr>` : '';
  const text = `<w:r>${rpr}<w:t xml:space="preserve">${esc(r.t)}</w:t></w:r>`;
  // a field: its code, then the value it has now, which Word recomputes when the fields are brought up to date
  if (r.field)
    return `<w:r>${rpr}<w:fldChar w:fldCharType="begin"/></w:r><w:r>${rpr}<w:instrText xml:space="preserve"> ${esc(r.field)} </w:instrText></w:r><w:r>${rpr}<w:fldChar w:fldCharType="separate"/></w:r>${text}<w:r>${rpr}<w:fldChar w:fldCharType="end"/></w:r>`;
  return text;
}
function paraXml(p, ctx) {
  let pr = '';
  if (p.style) pr += `<w:pStyle w:val="${p.style}"/>`;
  if (p.keepNext) pr += '<w:keepNext/>';
  if (p.pageBreakBefore || (ctx.takeBreak && ctx.takeBreak())) pr += '<w:pageBreakBefore/>';
  if (p.list) pr += `<w:numPr><w:ilvl w:val="${p.list.level}"/><w:numId w:val="${ctx.numId(p.list)}"/></w:numPr>`;
  if (p.tabs)
    pr += `<w:tabs>${p.tabs.map(([kind, pos]) => `<w:tab w:val="${kind}" w:pos="${pos}"/>`).join('')}</w:tabs>`;
  if (p.noIndent) pr += '<w:ind w:firstLineChars="0" w:firstLine="0"/>';
  if (p.align) pr += `<w:jc w:val="${p.align}"/>`;
  return `<w:p>${pr ? `<w:pPr>${pr}</w:pPr>` : ''}${(p.runs || []).map((r) => runXml(r, ctx)).join('')}</w:p>`;
}

// ---------- a table: lines at the top, under the header and at the bottom, as a paper's tables have ----------
// The rules are drawn where the source draws them (a rule before a row is above it; the table's own `bottom` after
// the last), each column aligned as its spec says, and the table as wide as its contents, centred.
function tableXml(t, ctx) {
  const n = Math.max(1, ...t.rows.map((r) => r.cells.reduce((s, c) => s + (c.span || 1), 0)));
  const w = Math.floor(ctx.textWidth / n);
  const line = (sz) => `w:val="single" w:sz="${sz}" w:space="0" w:color="auto"`;
  const ALIGN = { l: 'left', c: 'center', r: 'right' };
  // a header row repeats on each page when a rule sets it off from the rows under it
  const header = t.rows.length > 1 && t.rows[1].above;
  const vertical = t.lines ? `<w:left ${line(4)}/>` : '';
  const borders = `<w:tblBorders>${t.rows.length && t.rows[0].above ? `<w:top ${line(t.rows[0].above)}/>` : ''}${vertical}${t.bottom ? `<w:bottom ${line(t.bottom)}/>` : ''}${t.lines ? `<w:right ${line(4)}/><w:insideV ${line(4)}/>` : ''}</w:tblBorders>`;
  const rows = t.rows
    .map((r, ri) => {
      let col = 0;
      const cells = r.cells
        .map((c) => {
          const span = c.span || 1,
            align = ALIGN[c.align || (t.cols && t.cols[col])] || 'center';
          col += span;
          const above = ri > 0 && r.above ? `<w:tcBorders><w:top ${line(r.above)}/></w:tcBorders>` : '';
          return `<w:tc><w:tcPr><w:tcW w:w="0" w:type="auto"/>${span > 1 ? `<w:gridSpan w:val="${span}"/>` : ''}${above}</w:tcPr>${(c.paras.length ? c.paras : [{ runs: [] }]).map((p) => paraXml({ ...p, style: 'TableText', align }, ctx)).join('')}</w:tc>`;
        })
        .join('');
      return `<w:tr>${ri === 0 && header ? '<w:trPr><w:tblHeader/></w:trPr>' : ''}${cells}</w:tr>`;
    })
    .join('');
  return `<w:tbl><w:tblPr><w:tblW w:w="0" w:type="auto"/><w:jc w:val="center"/>${borders}<w:tblLayout w:type="autofit"/><w:tblCellMar><w:top w:w="40" w:type="dxa"/><w:left w:w="113" w:type="dxa"/><w:bottom w:w="40" w:type="dxa"/><w:right w:w="113" w:type="dxa"/></w:tblCellMar></w:tblPr><w:tblGrid>${Array(n).fill(`<w:gridCol w:w="${w}"/>`).join('')}</w:tblGrid>${rows}</w:tbl>`;
}

// ---------- a picture, set in a paragraph of its own ----------
function imageXml(img, ctx) {
  // no wider than the text, which a template's page may make narrower than the paper's
  const fit = Math.min(1, ctx.textWidth / img.width);
  const id = ctx.media(img),
    cx = Math.round(img.width * fit * EMU_PER_TWIP),
    cy = Math.round(img.height * fit * EMU_PER_TWIP),
    n = ctx.nextShape();
  return `<w:p><w:pPr><w:pStyle w:val="Figure"/><w:keepNext/>${ctx.takeBreak() ? '<w:pageBreakBefore/>' : ''}</w:pPr><w:r><w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0"><wp:extent cx="${cx}" cy="${cy}"/><wp:docPr id="${n}" name="${attr(img.alt || 'Picture ' + n)}"/><a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:nvPicPr><pic:cNvPr id="${n}" name="${attr(img.alt || 'Picture ' + n)}"/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip r:embed="${id}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>`;
}

// ---------- a table of contents: Word's own field, its entries as they are now; Word brings it up to date ----------
function tocXml(toc, ctx) {
  // under a template the contents' title looks like a chapter's (its own TOC Heading is often Word's untouched one)
  const title = toc.title
    ? paraXml(
        {
          style: ctx.template ? 'HeadingPlain1' : 'TOCHeading',
          pageBreakBefore: toc.newPage,
          runs: [{ t: toc.title }],
        },
        ctx
      )
    : '';
  const entries = toc.entries.length ? toc.entries : [{ level: 1, text: '' }];
  const begin =
    '<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText xml:space="preserve"> TOC \\o "1-3" \\h \\z \\u </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r>';
  const end = '<w:r><w:fldChar w:fldCharType="end"/></w:r>';
  return (
    title
    + entries
      .map(
        (e, i) =>
          `<w:p><w:pPr><w:pStyle w:val="TOC${Math.min(3, e.level)}"/><w:tabs><w:tab w:val="right" w:leader="dot" w:pos="${ctx.textWidth}"/></w:tabs></w:pPr>${i === 0 ? begin : ''}<w:r><w:t xml:space="preserve">${esc(e.text)}</w:t></w:r>${i === entries.length - 1 ? end : ''}</w:p>`
      )
      .join('')
  );
}

// ---------- the styles: the paper's fonts, sizes and spacing ----------
function stylesXml(f, layout) {
  const fonts = (latin, east) =>
    `<w:rFonts w:ascii="${latin}" w:hAnsi="${latin}" w:eastAsia="${east}" w:cs="${latin}"/>`;
  const body = fonts(f.latin, f.east),
    head = fonts(f.latin, f.head);
  const style = (id, name, ppr, rpr, extra = '') =>
    `<w:style w:type="paragraph" w:styleId="${id}"><w:name w:val="${name}"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/>${extra}<w:qFormat/><w:pPr>${ppr}</w:pPr><w:rPr>${rpr}</w:rPr></w:style>`;
  // ctex centres a chapter and a section (in a book) or a section (in an article), and so do the headings here
  // a heading's look as the typeset pages showed it, where they did
  const look = (layout && layout.headLook) || {};
  const centred = (lv) => (look[lv] ? look[lv].center : f.zh && (lv === 1 || (lv === 2 && f.book)));
  const headingPr = (lv, before, after, outline) =>
    `<w:keepNext/><w:keepLines/>${lv === 1 && f.book ? '<w:pageBreakBefore/>' : ''}<w:spacing w:before="${before}" w:after="${after}" w:line="240" w:lineRule="auto"/><w:ind w:firstLineChars="0" w:firstLine="0"/>${centred(lv) ? '<w:jc w:val="center"/>' : ''}<w:outlineLvl w:val="${outline}"/>`;
  const heading = (lv, before, after) => {
    const sz = look[lv]?.sz ?? HEAD_SIZES[lv](f.book),
      rpr = `${head}<w:b/><w:bCs/><w:sz w:val="${sz}"/><w:szCs w:val="${sz}"/>`;
    // an unnumbered heading (\section*) looks the same but is body text to the table of contents
    return (
      style(`Heading${lv}`, `heading ${lv}`, headingPr(lv, before, after, lv - 1), rpr)
      + style(`HeadingPlain${lv}`, `Heading ${lv} Unnumbered`, headingPr(lv, before, after, 9), rpr)
    );
  };
  // the paragraph indent: Chinese text in characters, Western text in a length
  const ind =
    layout.indent.chars != null
      ? `<w:ind w:firstLineChars="${layout.indent.chars}" w:firstLine="${Math.round((layout.indent.chars / 100) * f.size * 10)}"/>`
      : layout.indent.twips
        ? `<w:ind w:firstLine="${layout.indent.twips}"/>`
        : '';
  const line = Math.round(240 * layout.lines);
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles xmlns:w="${W}"><w:docDefaults><w:rPrDefault><w:rPr>${body}<w:sz w:val="${f.size}"/><w:szCs w:val="${f.size}"/><w:lang w:val="${f.zh ? 'zh-CN' : 'en-US'}" w:eastAsia="zh-CN"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:after="0" w:line="${line}" w:lineRule="auto"/><w:jc w:val="both"/></w:pPr></w:pPrDefault></w:docDefaults>
<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:qFormat/><w:pPr>${ind}</w:pPr></w:style>
<w:style w:type="character" w:default="1" w:styleId="DefaultParagraphFont"><w:name w:val="Default Paragraph Font"/><w:uiPriority w:val="1"/><w:semiHidden/></w:style>
<w:style w:type="character" w:styleId="ChapterMark"><w:name w:val="${CHAPTER_MARK}"/><w:basedOn w:val="DefaultParagraphFont"/><w:uiPriority w:val="99"/><w:semiHidden/></w:style>
${style('Title', 'Title', '<w:spacing w:before="240" w:after="240"/><w:ind w:firstLineChars="0" w:firstLine="0"/><w:jc w:val="center"/>', '<w:sz w:val="36"/><w:szCs w:val="36"/>')}
${style('Subtitle', 'Subtitle', '<w:spacing w:after="120"/><w:ind w:firstLineChars="0" w:firstLine="0"/><w:jc w:val="center"/>', '')}
${heading(1, 360, 240)}
${heading(2, 240, 120)}
${heading(3, 180, 60)}
${heading(4, 120, 60)}
${style('Caption', 'caption', '<w:spacing w:before="60" w:after="240"/><w:ind w:firstLineChars="0" w:firstLine="0"/><w:jc w:val="center"/>', '<w:sz w:val="21"/><w:szCs w:val="21"/>')}
${style('Figure', 'Figure', '<w:spacing w:before="240"/><w:ind w:firstLineChars="0" w:firstLine="0"/><w:jc w:val="center"/>', '')}
${style('TableText', 'Table Text', '<w:ind w:firstLineChars="0" w:firstLine="0"/><w:spacing w:line="240" w:lineRule="auto"/>', '<w:sz w:val="21"/><w:szCs w:val="21"/>')}
${style('Equation', 'Equation', '<w:spacing w:before="120" w:after="120"/><w:ind w:firstLineChars="0" w:firstLine="0"/>', '')}
${style('Bibliography', 'Bibliography', `<w:spacing w:after="60" w:line="276" w:lineRule="auto"/><w:ind w:left="${f.zh ? 420 : 360}" w:hanging="${f.zh ? 420 : 360}" w:firstLineChars="0"/>`, '<w:sz w:val="21"/><w:szCs w:val="21"/>')}
${style('Abstract', 'Abstract', '<w:spacing w:before="120" w:after="120"/>', '')}
${style('AbstractHeading', 'Abstract Heading', '<w:keepNext/><w:spacing w:before="240" w:after="120"/><w:ind w:firstLineChars="0" w:firstLine="0"/><w:jc w:val="center"/>', '<w:b/><w:bCs/>')}
${style('TOCHeading', 'TOC Heading', '<w:spacing w:before="240" w:after="240"/><w:ind w:firstLineChars="0" w:firstLine="0"/><w:jc w:val="center"/>', `${head}<w:b/><w:sz w:val="32"/>`)}
${[1, 2, 3].map((lv) => style(`TOC${lv}`, `toc ${lv}`, `<w:ind w:left="${(lv - 1) * 420}" w:firstLineChars="0" w:firstLine="0"/><w:spacing w:after="60"/>`, '')).join('\n')}
${style('ListParagraph', 'List Paragraph', '<w:ind w:left="420" w:firstLineChars="0" w:firstLine="0"/>', '')}
${style('Header', 'header', `<w:tabs><w:tab w:val="center" w:pos="${Math.round(layout.textWidth / 2)}"/><w:tab w:val="right" w:pos="${layout.textWidth}"/></w:tabs><w:spacing w:line="240" w:lineRule="auto"/><w:ind w:firstLineChars="0" w:firstLine="0"/><w:jc w:val="left"/>`, '<w:sz w:val="18"/><w:szCs w:val="18"/>')}
${style('Footer', 'footer', `<w:tabs><w:tab w:val="center" w:pos="${Math.round(layout.textWidth / 2)}"/><w:tab w:val="right" w:pos="${layout.textWidth}"/></w:tabs><w:spacing w:line="240" w:lineRule="auto"/><w:ind w:firstLineChars="0" w:firstLine="0"/><w:jc w:val="left"/>`, '<w:sz w:val="18"/><w:szCs w:val="18"/>')}
${style('FootnoteText', 'footnote text', '<w:spacing w:line="240" w:lineRule="auto"/><w:ind w:left="240" w:hanging="240" w:firstLineChars="0"/><w:jc w:val="left"/>', '<w:sz w:val="18"/><w:szCs w:val="18"/>')}
<w:style w:type="character" w:styleId="FootnoteReference"><w:name w:val="footnote reference"/><w:basedOn w:val="DefaultParagraphFont"/><w:rPr><w:vertAlign w:val="superscript"/></w:rPr></w:style>
</w:styles>`;
}

// ---------- lists: one bulleted and one numbered kind; each numbered list starts from 1 ----------
function numberingXml(lists) {
  const level = (i, bullet) =>
    `<w:lvl w:ilvl="${i}"><w:start w:val="1"/><w:numFmt w:val="${bullet ? 'bullet' : 'decimal'}"/><w:lvlText w:val="${bullet ? ['•', '◦', '▪'][i % 3] : `%${i + 1}.`}"/><w:lvlJc w:val="left"/><w:pPr><w:ind w:left="${420 * (i + 1)}" w:hanging="420"/></w:pPr></w:lvl>`;
  const abs = (id, bullet) =>
    `<w:abstractNum w:abstractNumId="${id}"><w:multiLevelType w:val="hybridMultilevel"/>${[0, 1, 2, 3].map((i) => level(i, bullet)).join('')}</w:abstractNum>`;
  const nums = lists
    .map(
      (l, i) =>
        `<w:num w:numId="${i + 1}"><w:abstractNumId w:val="${l.kind === 'bullet' ? 0 : 1}"/>${l.kind === 'bullet' ? '' : '<w:lvlOverride w:ilvl="0"><w:startOverride w:val="1"/></w:lvlOverride>'}</w:num>`
    )
    .join('');
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:numbering xmlns:w="${W}">${abs(0, true)}${abs(1, false)}${nums}</w:numbering>`;
}

/**
 * The .docx's bytes. `doc` is { title, blocks, fonts: { latin, east, head, size, zh, book } }; a picture block carries
 * its bytes, its type (png or jpeg) and its size in twentieths of a point.
 */
export function writeDocx(doc) {
  const media = [],
    lists = [],
    listIds = new Map(),
    notes = [],
    marks = new Map();
  const layout = doc.layout || {
    page: PAGE,
    textWidth: TEXT_WIDTH,
    lines: doc.fonts.zh ? 1.5 : 1.15,
    indent: doc.fonts.zh ? { chars: 200 } : {},
    head: null,
    foot: null,
    numbering: 'decimal',
  };
  // circled footnote marks (①) count again on each page, as the classes that use them do: there are only twenty
  const noteMarks =
    layout.noteMarks === 'circle' ? '<w:numFmt w:val="decimalEnclosedCircle"/><w:numRestart w:val="eachPage"/>' : '';
  // Word numbers footnotes by each section's own settings
  const sectNotes = noteMarks && `<w:footnotePr>${noteMarks}</w:footnotePr>`;
  // a template's page: its paper, margins and gutter; the text is as wide as they leave
  const tpl = doc.template || null;
  const page = tpl ? { ...layout.page, ...tpl.page } : layout.page;
  let shapes = 0,
    pendingBreak = false;
  const ctx = {
    textWidth: tpl ? page.w - page.left - page.right - page.gutter : layout.textWidth,
    template: !!tpl,
    media: (img) => {
      media.push(img);
      return 'rIdImg' + media.length;
    },
    nextShape: () => ++shapes,
    numId: (l) => {
      const key = l.kind + ':' + l.new;
      if (!listIds.has(key)) {
        lists.push(l);
        listIds.set(key, lists.length);
      }
      return listIds.get(key);
    },
    // footnotes are numbered from 1; 0 and -1 are Word's separator lines
    note: (runs) => {
      notes.push(runs);
      return notes.length;
    },
    bookmark: (name) => {
      if (!marks.has(name)) marks.set(name, marks.size + 1);
      return marks.get(name);
    },
    takeBreak: () => {
      const b = pendingBreak;
      pendingBreak = false;
      return b;
    },
  };
  // the running head and foot: left, centre and right, set at the page's tab stops
  const side = (o) =>
    o && (o.l.length || o.c.length || o.r.length) ? [...o.l, { tab: true }, ...o.c, { tab: true }, ...o.r] : null;
  const headRuns = tpl ? null : side(layout.head),
    footRuns = tpl ? null : side(layout.foot);
  // before the first chapter there is no chapter title to run at the top: pages numbered other than in arabic (a
  // book's front matter) get the head without it
  const chapterless = (runs) =>
    runs && runs.some((r) => /^STYLEREF/.test(r.field || ''))
      ? runs.filter((r) => !/^STYLEREF/.test(r.field || ''))
      : null;
  const frontHead = chapterless(headRuns),
    frontFoot = chapterless(footRuns);
  // even pages' own head and foot, where a two-sided document sets them apart
  const evenHead = side(layout.headEven),
    evenFoot = side(layout.footEven);
  const twoSided = tpl ? tpl.settings.evenAndOdd : !!(layout.headEven || layout.footEven);
  // a template's heads and feet, each part named for where it goes
  const bodySides = tpl
    ? Object.entries(tpl.sides).map(([key, part], i) => ({
        ...part,
        kind: key.split(':')[0],
        type: key.split(':')[1],
        id: 'rIdTemplate' + (i + 1),
        file: `template${key.split(':')[0]}${i + 1}.xml`,
      }))
    : [];
  // the front matter's: the same without the chapter's title, which has no chapter to show before the first one; its
  // drawings numbered apart from the body's
  const frontSides = bodySides.map((p) => ({
    ...p,
    front: true,
    id: p.id + 'Front',
    file: p.file.replace('.xml', 'front.xml'),
    xml: dropFields(p.xml, (code) => /STYLEREF/i.test(code)).replace(
      /(<wp:docPr\b[^>]*\sid=")(\d+)(")/g,
      (all, a, n, b) => a + (+n + 5000) + b
    ),
  }));
  const tplSides = [...bodySides, ...frontSides];
  const ref = (kind, id, type = 'default') => `<w:${kind}Reference w:type="${type}" r:id="${id}"/>`;
  // one section's properties: its page and its page numbers. A title page shows no number: Word's "different first
  // page" with nothing in that first page's head and foot
  const front = (sec) => sec.numbering !== 'decimal';
  // the template's own page numbers: its body's (- 1 -), and roman ones of its own case before it
  const numbersOf = (fmt) =>
    (fmt === 'decimal' ? tpl.numbers.body || fmt : /roman/i.test(fmt) && tpl.numbers.front) || fmt;
  // The template's heads and feet are named by the first section only; the later ones take them from it, as in Word. A
  // part named by more than one section would hold a drawing (a text box with the page number) twice, which Word
  // takes for a damaged file
  const refsWritten = new Set();
  const tplRefs = (front) =>
    refsWritten.has(front)
      ? ''
      : (refsWritten.add(front),
        ['header', 'footer']
          .map((kind) =>
            tplSides
              .filter((p) => !!p.front === front && p.kind === kind && (p.type === 'default' || twoSided))
              .map((p) => ref(kind, p.id, p.type))
              .join('')
          )
          .join(''));
  // a title page's head and foot are blank parts of their own: left unnamed, Word gives them the template's header
  // style, whose rule would show across the cover
  const tplSect = (sec) =>
    `<w:sectPr>${tplRefs(front(sec))}${sec.titlePg ? ref('header', 'rIdBlankHeader', 'first') + ref('footer', 'rIdBlankFooter', 'first') : ''}${sectNotes}${tpl.sectXml.pgSz}${tpl.sectXml.pgMar}<w:pgNumType w:fmt="${numbersOf(sec.numbering)}"${sec.restart ? ' w:start="1"' : ''}/>${tpl.sectXml.cols}${sec.titlePg ? '<w:titlePg/>' : ''}${tpl.sectXml.docGrid}</w:sectPr>`;
  const sectXml = (sec) =>
    tpl
      ? tplSect(sec)
      : `<w:sectPr>${headRuns ? ref('header', front(sec) && frontHead ? 'rIdHeader2' : 'rIdHeader') : ''}${twoSided ? ref('header', 'rIdHeader3', 'even') : ''}${footRuns ? ref('footer', front(sec) && frontFoot ? 'rIdFooter2' : 'rIdFooter') : ''}${twoSided ? ref('footer', 'rIdFooter3', 'even') : ''}${sectNotes}<w:pgSz w:w="${page.w}" w:h="${page.h}"${page.w > page.h ? ' w:orient="landscape"' : ''}/><w:pgMar w:top="${page.top}" w:right="${page.right}" w:bottom="${page.bottom}" w:left="${page.left}" w:header="${page.header}" w:footer="${page.footer}" w:gutter="0"/><w:pgNumType w:fmt="${sec.numbering}"${sec.restart ? ' w:start="1"' : ''}/>${sec.titlePg ? '<w:titlePg/>' : ''}</w:sectPr>`;
  // a section ends in its last paragraph's properties; after a table it needs a paragraph of its own
  const endSection = (xml, sec) => {
    if (xml.startsWith('<w:tbl>')) return xml + `<w:p><w:pPr>${sectXml(sec)}</w:pPr></w:p>`;
    const at = Math.max(xml.lastIndexOf('<w:p>'), xml.lastIndexOf('<w:p '));
    const ppr = xml.indexOf('<w:pPr>', at),
      open = xml.indexOf('>', at) + 1;
    if (ppr === open) {
      const close = xml.indexOf('</w:pPr>', ppr);
      return xml.slice(0, close) + sectXml(sec) + xml.slice(close);
    }
    return xml.slice(0, open) + `<w:pPr>${sectXml(sec)}</w:pPr>` + xml.slice(open);
  };
  const parts = [];
  let sec = { numbering: layout.numbering || 'decimal', restart: false, titlePg: false };
  // under a template its heading styles say how headings look: a heading's own alignment, size and weight (the
  // typeset pages') give way to them
  const plainRun = ({ sz, b, ...r }) => r;
  // a top-level heading's words, numbered or not (a list of references, an appendix), carry the chapter mark, which a
  // running head with the chapter's title shows: a field for the heading 1 style alone would keep the last numbered
  // chapter's title over the list of references
  const marked = (b) =>
    /^Heading(?:Plain)?1$/.test(b.style || '')
      ? { ...b, runs: (b.runs || []).map((r) => (r.t != null && !r.field && !r.math ? { ...r, mark: true } : r)) }
      : b;
  const blocks = (
    tpl
      ? doc.blocks.map((b) => {
          if (b.type !== 'para') return b;
          if (/^Heading(?:Plain)?\d$/.test(b.style || ''))
            return { ...b, align: undefined, runs: (b.runs || []).map(plainRun) };
          // plain paragraphs in the body text style the template's pages use
          return b.style || !tpl.text ? b : { ...b, style: 'Normal' };
        })
      : doc.blocks
  ).map((b) => (b.type === 'para' ? marked(b) : b));
  for (const b of blocks) {
    if (b.type === 'section') {
      // nothing written yet: the first section takes these numbers; otherwise the one before ends here
      if (!parts.length) {
        sec = { ...sec, numbering: b.numbering, restart: true };
        continue;
      }
      parts[parts.length - 1] = endSection(parts[parts.length - 1], sec);
      sec = { numbering: b.numbering, restart: true, titlePg: false };
      pendingBreak = false;
      continue;
    }
    if (b.type === 'titlepage') {
      if (!parts.length) sec.titlePg = true;
      continue;
    }
    if (b.type === 'pagebreak') {
      if (parts.length) pendingBreak = true;
      continue;
    }
    if (b.type === 'table' && pendingBreak) {
      parts.push('<w:p><w:r><w:br w:type="page"/></w:r></w:p>');
      pendingBreak = false;
    }
    parts.push(
      b.type === 'table'
        ? tableXml(b, ctx)
        : b.type === 'image'
          ? imageXml(b, ctx)
          : b.type === 'toc'
            ? tocXml(b, ctx)
            : paraXml(b, ctx)
    );
  }
  const body = parts.join('');
  const sect = sectXml(sec);
  const NS = `xmlns:w="${W}" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:m="http://schemas.openxmlformats.org/officeDocument/2006/math" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"`;
  const own = stylesXml(doc.fonts, layout),
    merged = tpl ? mergeStyles(tpl, own, { book: doc.fonts.book }) : null;
  const named = (xml) => (merged ? restyle(xml, merged.ids) : xml);
  const document = named(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document ${NS}><w:body>${body}${sect}</w:body></w:document>`);
  const rule = (on, where) =>
    on ? `<w:pBdr><w:${where} w:val="single" w:sz="6" w:space="1" w:color="auto"/></w:pBdr>` : '';
  const sidePart = (kind, runs, ruled) =>
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:${kind === 'header' ? 'hdr' : 'ftr'} ${NS}><w:p><w:pPr><w:pStyle w:val="${kind === 'header' ? 'Header' : 'Footer'}"/>${rule(ruled, kind === 'header' ? 'bottom' : 'top')}</w:pPr>${runs.map((r) => runXml(r, ctx)).join('')}</w:p></w:${kind === 'header' ? 'hdr' : 'ftr'}>`;
  const header = headRuns && sidePart('header', headRuns, layout.headRule),
    footer = footRuns && sidePart('footer', footRuns, layout.footRule);
  const header2 = frontHead && sidePart('header', frontHead, layout.headRule),
    footer2 = frontFoot && sidePart('footer', frontFoot, layout.footRule);
  // an even page with nothing at its top or foot still needs a part of its own, or Word repeats the odd page's
  const header3 = !tpl && twoSided && sidePart('header', evenHead || [], layout.headRule && !!evenHead),
    footer3 = !tpl && twoSided && sidePart('footer', evenFoot || [], layout.footRule && !!evenFoot);
  const noteXml = (id, runs) =>
    `<w:footnote w:id="${id}"><w:p><w:pPr><w:pStyle w:val="FootnoteText"/></w:pPr><w:r><w:rPr><w:rStyle w:val="FootnoteReference"/></w:rPr><w:footnoteRef/></w:r><w:r><w:t xml:space="preserve"> </w:t></w:r>${runs.map((r) => runXml(r, ctx)).join('')}</w:p></w:footnote>`;
  const footnotes =
    notes.length
    && named(
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:footnotes ${NS}><w:footnote w:type="separator" w:id="-1"><w:p><w:pPr><w:spacing w:line="240" w:lineRule="auto"/><w:ind w:firstLineChars="0" w:firstLine="0"/></w:pPr><w:r><w:separator/></w:r></w:p></w:footnote><w:footnote w:type="continuationSeparator" w:id="0"><w:p><w:pPr><w:spacing w:line="240" w:lineRule="auto"/><w:ind w:firstLineChars="0" w:firstLine="0"/></w:pPr><w:r><w:continuationSeparator/></w:r></w:p></w:footnote>${notes.map((n, i) => noteXml(i + 1, n)).join('')}</w:footnotes>`
    );
  const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
  const rels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rIdStyles" Type="${R}/styles" Target="styles.xml"/><Relationship Id="rIdNumbering" Type="${R}/numbering" Target="numbering.xml"/><Relationship Id="rIdSettings" Type="${R}/settings" Target="settings.xml"/>${header ? `<Relationship Id="rIdHeader" Type="${R}/header" Target="header1.xml"/>` : ''}${footer ? `<Relationship Id="rIdFooter" Type="${R}/footer" Target="footer1.xml"/>` : ''}${header2 ? `<Relationship Id="rIdHeader2" Type="${R}/header" Target="header2.xml"/>` : ''}${footer2 ? `<Relationship Id="rIdFooter2" Type="${R}/footer" Target="footer2.xml"/>` : ''}${header3 ? `<Relationship Id="rIdHeader3" Type="${R}/header" Target="header3.xml"/><Relationship Id="rIdFooter3" Type="${R}/footer" Target="footer3.xml"/>` : ''}${footnotes ? `<Relationship Id="rIdFootnotes" Type="${R}/footnotes" Target="footnotes.xml"/>` : ''}${media.map((m, i) => `<Relationship Id="rIdImg${i + 1}" Type="${R}/image" Target="media/image${i + 1}.${m.ext}"/>`).join('')}${tplSides.map((p) => `<Relationship Id="${p.id}" Type="${R}/${p.kind}" Target="${p.file}"/>`).join('')}${tpl ? `<Relationship Id="rIdBlankHeader" Type="${R}/header" Target="blankheader.xml"/><Relationship Id="rIdBlankFooter" Type="${R}/footer" Target="blankfooter.xml"/>` : ''}${tpl && tpl.theme ? `<Relationship Id="rIdTheme" Type="${R}/theme" Target="theme/theme1.xml"/>` : ''}${tpl && tpl.fontTable ? `<Relationship Id="rIdFontTable" Type="${R}/fontTable" Target="fontTable.xml"/>` : ''}</Relationships>`;
  const WML = 'application/vnd.openxmlformats-officedocument.wordprocessingml';
  const types = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="png" ContentType="image/png"/><Default Extension="jpeg" ContentType="image/jpeg"/>${[
    ...new Set(tplSides.flatMap((p) => p.media.map((m) => m[2]))),
  ]
    .filter((e) => e !== 'png' && e !== 'jpeg')
    .map((e) => `<Default Extension="${e}" ContentType="${MEDIA_TYPES[e]}"/>`)
    .join(
      ''
    )}<Override PartName="/word/document.xml" ContentType="${WML}.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="${WML}.styles+xml"/><Override PartName="/word/numbering.xml" ContentType="${WML}.numbering+xml"/><Override PartName="/word/settings.xml" ContentType="${WML}.settings+xml"/>${header ? `<Override PartName="/word/header1.xml" ContentType="${WML}.header+xml"/>` : ''}${footer ? `<Override PartName="/word/footer1.xml" ContentType="${WML}.footer+xml"/>` : ''}${header2 ? `<Override PartName="/word/header2.xml" ContentType="${WML}.header+xml"/>` : ''}${footer2 ? `<Override PartName="/word/footer2.xml" ContentType="${WML}.footer+xml"/>` : ''}${header3 ? `<Override PartName="/word/header3.xml" ContentType="${WML}.header+xml"/><Override PartName="/word/footer3.xml" ContentType="${WML}.footer+xml"/>` : ''}${footnotes ? `<Override PartName="/word/footnotes.xml" ContentType="${WML}.footnotes+xml"/>` : ''}${tplSides.map((p) => `<Override PartName="/word/${p.file}" ContentType="${WML}.${p.kind}+xml"/>`).join('')}${tpl ? `<Override PartName="/word/blankheader.xml" ContentType="${WML}.header+xml"/><Override PartName="/word/blankfooter.xml" ContentType="${WML}.footer+xml"/>` : ''}${tpl && tpl.theme ? '<Override PartName="/word/theme/theme1.xml" ContentType="application/vnd.openxmlformats-officedocument.theme+xml"/>' : ''}${tpl && tpl.fontTable ? `<Override PartName="/word/fontTable.xml" ContentType="${WML}.fontTable+xml"/>` : ''}<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/></Types>`;
  const root = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/></Relationships>`;
  const core = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>${esc(doc.title || '')}</dc:title></cp:coreProperties>`;
  const enc = new TextEncoder();
  return zip([
    ['[Content_Types].xml', enc.encode(types)],
    ['_rels/.rels', enc.encode(root)],
    ['docProps/core.xml', enc.encode(core)],
    ['word/document.xml', enc.encode(document)],
    ['word/styles.xml', enc.encode(merged ? merged.xml : own)],
    ...tplSides.flatMap((p) => [
      [`word/${p.file}`, enc.encode(p.title && doc.title ? titled(p.xml, doc.title) : p.xml)],
      ...(p.rels ? [[`word/_rels/${p.file}.rels`, enc.encode(p.rels)]] : []),
      ...p.media.map(([name, bytes]) => [`word/${name}`, bytes]),
    ]),
    ...(tpl
      ? [
          [
            'word/blankheader.xml',
            enc.encode(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:hdr ${NS}><w:p/></w:hdr>`),
          ],
          [
            'word/blankfooter.xml',
            enc.encode(`<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:ftr ${NS}><w:p/></w:ftr>`),
          ],
        ]
      : []),
    ...(tpl && tpl.theme ? [['word/theme/theme1.xml', tpl.theme]] : []),
    ...(tpl && tpl.fontTable ? [['word/fontTable.xml', tpl.fontTable]] : []),
    ['word/numbering.xml', enc.encode(numberingXml(lists))],
    ...(header ? [['word/header1.xml', enc.encode(header)]] : []),
    ...(footer ? [['word/footer1.xml', enc.encode(footer)]] : []),
    ...(header2 ? [['word/header2.xml', enc.encode(header2)]] : []),
    ...(footer2 ? [['word/footer2.xml', enc.encode(footer2)]] : []),
    ...(header3
      ? [
          ['word/header3.xml', enc.encode(header3)],
          ['word/footer3.xml', enc.encode(footer3)],
        ]
      : []),
    ...(footnotes ? [['word/footnotes.xml', enc.encode(footnotes)]] : []),
    // the table of contents has its entries but not their pages, which only Word's own layout knows: Word fills them
    // in when it opens the file (it asks first). Settings in the order Word's schema lists them
    [
      'word/settings.xml',
      enc.encode(
        `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:settings xmlns:w="${W}">${tpl && tpl.settings.mirror ? '<w:mirrorMargins/>' : ''}${tpl && tpl.settings.gutterAtTop ? '<w:gutterAtTop/>' : ''}<w:defaultTabStop w:val="${tpl ? tpl.settings.tabStop : 420}"/>${twoSided ? '<w:evenAndOddHeaders/>' : ''}${doc.blocks.some((b) => b.type === 'toc') ? '<w:updateFields w:val="true"/>' : ''}${footnotes ? `<w:footnotePr>${noteMarks}<w:footnote w:id="-1"/><w:footnote w:id="0"/></w:footnotePr>` : ''}<w:compat><w:compatSetting w:name="compatibilityMode" w:uri="http://schemas.microsoft.com/office/word" w:val="15"/></w:compat></w:settings>`
      ),
    ],
    ['word/_rels/document.xml.rels', enc.encode(rels)],
    ...media.map((m, i) => [`word/media/image${i + 1}.${m.ext}`, m.bytes]),
  ]);
}

// a template's head whose words are there to be filled in with the thesis's title: the first run says it, the rest go
const titled = (xml, title) => {
  let first = true;
  return xml.replace(/(<w:t\b[^>]*>)[^<]*(<\/w:t>)/g, (all, open, close) =>
    first
      ? ((first = false), open.replace(/^<w:t\b(?![^>]*xml:space)/, '<w:t xml:space="preserve"') + esc(title) + close)
      : open + close
  );
};

// ---------- the package: a zip, every part stored as it is ----------
const CRC = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
const crc32 = (b) => {
  let c = 0xffffffff;
  for (let i = 0; i < b.length; i++) c = CRC[(c ^ b[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
};
function zip(files) {
  const enc = new TextEncoder(),
    parts = [],
    dir = [];
  let at = 0;
  for (const [name, data] of files) {
    const n = enc.encode(name),
      crc = crc32(data);
    const h = new DataView(new ArrayBuffer(30));
    h.setUint32(0, 0x04034b50, true);
    h.setUint16(4, 20, true);
    h.setUint16(6, 0x0800, true);
    h.setUint16(8, 0, true);
    h.setUint32(14, crc, true);
    h.setUint32(18, data.length, true);
    h.setUint32(22, data.length, true);
    h.setUint16(26, n.length, true);
    parts.push(new Uint8Array(h.buffer), n, data);
    const d = new DataView(new ArrayBuffer(46));
    d.setUint32(0, 0x02014b50, true);
    d.setUint16(4, 20, true);
    d.setUint16(6, 20, true);
    d.setUint16(8, 0x0800, true);
    d.setUint32(16, crc, true);
    d.setUint32(20, data.length, true);
    d.setUint32(24, data.length, true);
    d.setUint16(28, n.length, true);
    d.setUint32(42, at, true);
    dir.push(new Uint8Array(d.buffer), n);
    at += 30 + n.length + data.length;
  }
  const size = dir.reduce((s, p) => s + p.length, 0),
    e = new DataView(new ArrayBuffer(22));
  e.setUint32(0, 0x06054b50, true);
  e.setUint16(8, files.length, true);
  e.setUint16(10, files.length, true);
  e.setUint32(12, size, true);
  e.setUint32(16, at, true);
  const all = [...parts, ...dir, new Uint8Array(e.buffer)],
    out = new Uint8Array(all.reduce((s, p) => s + p.length, 0));
  let o = 0;
  for (const p of all) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}
