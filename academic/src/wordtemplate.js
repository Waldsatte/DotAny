// A Word template (.docx or .dotx), such as the one a school gives for its theses, for the Word copy. The copy takes
// the template's styles (fonts, sizes, spacing, how headings look), its theme and font list, and its page: the paper,
// the margins, the line grid and the running heads and feet of the template's last section, which in a thesis
// template is the body's. The template's own pages (a sample cover, placeholder text) are not taken: the paper's
// words go in their place.

const decode = (b) => (b ? new TextDecoder().decode(b) : '');
const attrOf = (tag, name) => (tag.match(new RegExp(`\\s${name}="([^"]*)"`)) || [])[1];

// ---------- the package: a zip, its parts stored or deflated ----------
async function inflate(bytes) {
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}
/** A zip's files by name, from its central directory (the local headers' sizes may be left at zero). */
export async function unzip(bytes) {
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  // the end record is the last 22 bytes, or further back when the zip carries a comment
  let end = bytes.length - 22;
  while (end >= 0 && v.getUint32(end, true) !== 0x06054b50) end--;
  if (end < 0) throw new Error('not a zip');
  const count = v.getUint16(end + 10, true),
    files = new Map();
  let at = v.getUint32(end + 16, true);
  for (let i = 0; i < count; i++) {
    if (v.getUint32(at, true) !== 0x02014b50) throw new Error('not a zip');
    const method = v.getUint16(at + 10, true),
      size = v.getUint32(at + 20, true);
    const nameLength = v.getUint16(at + 28, true),
      extra = v.getUint16(at + 30, true),
      comment = v.getUint16(at + 32, true);
    const local = v.getUint32(at + 42, true);
    const name = decode(bytes.subarray(at + 46, at + 46 + nameLength));
    const start = local + 30 + v.getUint16(local + 26, true) + v.getUint16(local + 28, true);
    const data = bytes.subarray(start, start + size);
    if (method === 0) files.set(name, data.slice());
    else if (method === 8) files.set(name, await inflate(data));
    at += 46 + nameLength + extra + comment;
  }
  return files;
}

// a part's relationships: id → { type, target }, the target as a path in the package
function relsOf(xml, from) {
  const dir = from.replace(/[^/]*$/, ''),
    out = new Map();
  for (const m of xml.matchAll(/<Relationship\b[^>]*>/g)) {
    const id = attrOf(m[0], 'Id'),
      target = attrOf(m[0], 'Target') || '',
      external = attrOf(m[0], 'TargetMode') === 'External';
    out.set(id, {
      type: (attrOf(m[0], 'Type') || '').replace(/^.*\//, ''),
      target: external ? target : resolve(dir, target),
      external,
      tag: m[0],
    });
  }
  return out;
}
function resolve(dir, target) {
  const parts = (target.startsWith('/') ? target.slice(1) : dir + target).split('/'),
    out = [];
  for (const p of parts) p === '..' ? out.pop() : p !== '.' && out.push(p);
  return out.join('/');
}

const MEDIA_TYPES = {
  png: 'image/png',
  jpeg: 'image/jpeg',
  jpg: 'image/jpeg',
  gif: 'image/gif',
  bmp: 'image/bmp',
  tif: 'image/tiff',
  tiff: 'image/tiff',
  emf: 'image/x-emf',
  wmf: 'image/x-wmf',
  svg: 'image/svg+xml',
};

/**
 * What the copy takes from a template: { styles, theme, fontTable, page, sectXml: { pgSz, pgMar, cols, docGrid },
 * numbers: { body, front }, headings: { level: style id }, text (the body text's style, where it is the school's own),
 * sides: { 'header:default': { xml, rels, media, title } … }, settings: { evenAndOdd, mirror, gutterAtTop, tabStop } }.
 * Throws when the bytes are not a Word document.
 */
export async function templateOf(bytes) {
  const files = await unzip(bytes);
  const types = decode(files.get('[Content_Types].xml'));
  const main =
    (types.match(/PartName="\/([^"]+)"[^>]*ContentType="[^"]*wordprocessingml\.(?:document|template)\.main\+xml"/)
      || [])[1] || 'word/document.xml';
  const document = decode(files.get(main));
  const rels = relsOf(decode(files.get(main.replace(/[^/]*$/, '_rels/') + main.replace(/^.*\//, '') + '.rels')), main);
  const part = (type) => [...rels.values()].find((r) => r.type === type && !r.external);
  const stylesAt = part('styles'),
    styles = stylesAt && decode(files.get(stylesAt.target));
  if (!document || !styles) throw new Error('not a Word document');
  // The template's sections, each with the paragraphs before its properties. A section that names no head or foot of
  // a kind has the one before it's, as in Word; a thesis template has a section for its cover, its front matter, each
  // chapter and its back matter, and the body's is the one with the most headings
  const kinds = styleKinds(styles);
  const sections = [],
    carried = {};
  let from = 0;
  for (const m of document.matchAll(/<w:sectPr\b[^>]*>[\s\S]*?<\/w:sectPr>/g)) {
    const xml = m[0],
      refs = { ...carried };
    for (const r of xml.matchAll(/<w:(header|footer)Reference\b[^>]*\/>/g))
      refs[`${r[1]}:${attrOf(r[0], 'w:type') || 'default'}`] = attrOf(r[0], 'r:id');
    Object.assign(carried, refs);
    // the paragraphs that say something, outside tables (whose cells are a style's business of their own)
    const paras = document.slice(from, m.index).replace(/<w:tbl>[\s\S]*?<\/w:tbl>/g, ''),
      used = new Map();
    for (const p of paras.matchAll(/<w:p\b[^>]*>(?:<w:pPr>(?:<w:pStyle w:val="([^"]*)"\/>)?)?([\s\S]*?)<\/w:p>/g)) {
      if (!/<w:t\b[^>]*>[^<]*\S/.test(p[2])) continue;
      used.set(p[1] || kinds.normal, (used.get(p[1] || kinds.normal) || 0) + 1);
    }
    sections.push({ xml, refs, used, fmt: attrOf(xml.match(/<w:pgNumType\b[^>]*\/>/)?.[0] || '', 'w:fmt') });
    from = m.index + xml.length;
  }
  if (!sections.length) sections.push({ xml: '', refs: {}, used: new Map() });
  const headings = (sec) => [...sec.used].reduce((n, [id, k]) => n + (kinds.level(id) ? k : 0), 0);
  const body = sections.reduce(
    (best, sec) => (headings(sec) > headings(best) ? sec : best),
    sections[sections.length - 1]
  );
  const sect = body.xml;
  const tag = (name) => (sect.match(new RegExp(`<w:${name}\\b[^>]*/>`)) || [''])[0];
  const pgSz = tag('pgSz'),
    pgMar = tag('pgMar');
  const n = (xml, name, or) => {
    const v = attrOf(xml, `w:${name}`);
    return v == null ? or : Math.abs(parseInt(v, 10));
  };
  const page = {
    w: n(pgSz, 'w', 11906),
    h: n(pgSz, 'h', 16838),
    top: n(pgMar, 'top', 1440),
    bottom: n(pgMar, 'bottom', 1440),
    left: n(pgMar, 'left', 1800),
    right: n(pgMar, 'right', 1800),
    header: n(pgMar, 'header', 851),
    footer: n(pgMar, 'footer', 992),
    gutter: n(pgMar, 'gutter', 0),
  };
  // the styles its pages use: for each heading level the one used most (a school's own "Major Heading" built on Word's
  // heading 1, say), and the body text's where it is one of the school's own
  const all = new Map();
  for (const sec of sections) for (const [id, k] of sec.used) all.set(id, (all.get(id) || 0) + k);
  const heading = {};
  for (const [id, k] of [...all].sort((a, b) => b[1] - a[1])) {
    const lv = kinds.level(id);
    if (lv && lv <= 4 && !heading[lv]) heading[lv] = id;
  }
  const text = [...all].filter(([id]) => kinds.isText(id)).sort((a, b) => b[1] - a[1])[0];
  // page numbers: the body's (1, or - 1 -), and the front matter's where the template sets roman numbers before it
  const front = sections
    .slice(0, sections.indexOf(body))
    .map((s) => s.fmt)
    .filter((f) => /roman/i.test(f || ''))
    .pop();
  const settings = decode(files.get((part('settings') || {}).target));
  const on = (name) => new RegExp(`<w:${name}(?:\\s+w:val="(?:true|1|on)")?\\s*/>`).test(settings);
  // the running heads and feet, each part with the pictures it shows (a school's emblem) under names of their own
  const sides = {};
  let pictures = 0,
    drawings = 0;
  for (const [key, id] of Object.entries(body.refs)) {
    const r = rels.get(id);
    // a template's first page is its own cover; the copy's first page is the paper's title page
    if (key.endsWith(':first') || !r) continue;
    const xml = decode(files.get(r.target));
    if (!xml) continue;
    const own = decode(files.get(r.target.replace(/[^/]*$/, '_rels/') + r.target.replace(/^.*\//, '') + '.rels'));
    const media = [];
    const partRels =
      own
      && own.replace(/<Relationship\b[^>]*>/g, (rel) => {
        if (attrOf(rel, 'TargetMode') === 'External') return rel;
        const target = resolve(r.target.replace(/[^/]*$/, ''), attrOf(rel, 'Target') || ''),
          data = files.get(target);
        const ext = target.replace(/^.*\./, '').toLowerCase();
        if (!data || !MEDIA_TYPES[ext]) return rel;
        const name = `media/template${++pictures}.${ext}`;
        media.push([name, data, ext]);
        return rel.replace(/Target="[^"]*"/, `Target="${name}"`);
      });
    // words to fill in ("填写论文题目", "[Title]") where a template sets the thesis's title: the copy writes the
    // paper's title there
    const said = xml
      .replace(/<w:instrText\b[^>]*>[\s\S]*?<\/w:instrText>/g, '')
      .replace(/<[^>]+>/g, '')
      .trim();
    const title =
      !/<w:(?:fldSimple|instrText)\b/.test(xml) && said.length < 40 && /填写|题目|\[[^\]]*\]|\btitle\b/i.test(said);
    // a drawing's id is the document's to give out once: the template's (a text box holding the page number) are
    // moved out of the way of the copy's pictures
    const moved = chapterRefs(unnumbered(xml), (name) => kinds.level(kinds.idOf(name)) === 1).replace(
      /(<wp:docPr\b[^>]*\sid=")(\d+)(")/g,
      (all, a, id, b) => a + (10000 + ++drawings) + b
    );
    sides[key] = { xml: moved, rels: partRels || null, media, title };
  }
  return {
    styles,
    theme: part('theme') && files.get(part('theme').target),
    // the font list without the fonts a template carries inside it, whose parts are not taken
    fontTable:
      part('fontTable')
      && new TextEncoder().encode(
        decode(files.get(part('fontTable').target)).replace(/<w:embed(?:Regular|Bold|Italic|BoldItalic)\b[^>]*\/>/g, '')
      ),
    page,
    sectXml: { pgSz, pgMar, cols: tag('cols'), docGrid: tag('docGrid') },
    numbers: { body: body.fmt || null, front: front || null },
    headings: heading,
    text: text && text[0] !== kinds.normal && text[1] >= 3 ? text[0] : null,
    sides,
    settings: {
      evenAndOdd: on('evenAndOddHeaders') && !!(sides['header:even'] || sides['footer:even']),
      mirror: on('mirrorMargins'),
      gutterAtTop: on('gutterAtTop'),
      tabStop: n(settings.match(/<w:defaultTabStop\b[^>]*\/>/)?.[0] || '', 'val', 420),
    },
  };
}

// A head's chapter number (STYLEREF with \n, \r or \w) comes from the list a template numbers its headings with, which
// the copy takes off (mergeStyles): the number is in the heading's words, which the plain STYLEREF beside it shows
const numberedRef = (code) => /STYLEREF\b[^\\]*(?:\\[a-z*]\s*\S*\s*)*\\[nrw]\b/i.test(code);
const unnumbered = (xml) => dropFields(xml, numberedRef);

// A head's chapter title (STYLEREF to the top-level heading style, by number, by Word's name in any language or by the
// template's own name for it) shows the words the copy marks in every top-level heading instead: the template's
// heading 1 is not the style of a list of references or an appendix without a number
export const CHAPTER_MARK = 'Chapter Mark';
const LEVEL_ONE = /^(?:heading|标题|標題|überschrift|titre|título|titolo|kop|見出し|제목)\s*1$/i;
function chapterRefs(xml, isTop) {
  return editFields(xml, (code) => {
    const m = /^(\s*STYLEREF\s+)(?:"([^"]*)"|(\S+))([\s\S]*)$/i.exec(code);
    if (!m) return code;
    const name = (m[2] ?? m[3]).trim();
    return name === '1' || LEVEL_ONE.test(name) || isTop(name.toLowerCase()) ? `${m[1]}"${CHAPTER_MARK}"${m[4]}` : code;
  });
}

/** A head or foot without the fields whose code `drop` picks, simple or in runs from begin to end. */
export const dropFields = (xml, drop) => editFields(xml, (code) => (drop(code) ? null : code));
const unxml = (s) =>
  s
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
const toxml = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
// Each field, simple or in runs from begin to end, as `change(code)` has it: the same code keeps it, null drops it,
// another code is written in its place (in the field's first piece of code, which a template may have split in several)
function editFields(xml, change) {
  return xml
    .replace(/<w:fldSimple\b[^>]*w:instr="([^"]*)"[^>]*>[\s\S]*?<\/w:fldSimple>/g, (all, at) => {
      const code = unxml(at),
        now = change(code);
      return now == null
        ? ''
        : now === code
          ? all
          : all.replace(/w:instr="[^"]*"/, `w:instr="${toxml(now).replace(/"/g, '&quot;')}"`);
    })
    .replace(
      /<w:r\b(?:(?!<\/w:r>)[\s\S])*?<w:fldChar w:fldCharType="begin"[^>]*\/>[\s\S]*?<w:fldChar w:fldCharType="end"[^>]*\/>(?:(?!<w:r\b)[\s\S])*?<\/w:r>/g,
      (all) => {
        const code = unxml([...all.matchAll(/<w:instrText\b[^>]*>([^<]*)<\/w:instrText>/g)].map((m) => m[1]).join('')),
          now = change(code);
        if (now == null) return '';
        if (now === code) return all;
        let first = true;
        return all.replace(/(<w:instrText\b[^>]*>)[^<]*(<\/w:instrText>)/g, (piece, open, close) =>
          first ? ((first = false), open + toxml(now) + close) : open + close
        );
      }
    );
}

// What the template's styles are: its Normal, each style's heading level (Word's heading N, a style built on one, or
// one with an outline level of its own) and whether it is a body text style
function styleKinds(xml) {
  const by = new Map();
  for (const s of stylesIn(xml))
    if (s.type === 'paragraph') {
      const outline = s.xml.match(/<w:outlineLvl w:val="(\d)"\/>/);
      by.set(s.id, {
        name: s.name,
        base: (s.xml.match(/<w:basedOn w:val="([^"]*)"\/>/) || [])[1],
        outline: outline ? +outline[1] : null,
        normal: /w:default="1"/.test(s.xml.slice(0, s.xml.indexOf('>'))),
      });
    }
  const level = (id, seen = 0) => {
    const s = by.get(id);
    if (!s || seen > 10) return 0;
    const named = /^heading (\d)$/.exec(s.name);
    if (named) return +named[1];
    if (s.outline != null) return s.outline < 9 ? s.outline + 1 : 0;
    return level(s.base, seen + 1);
  };
  const normal = [...by].find(([, s]) => s.normal)?.[0] || 'Normal';
  // a style by its name, as a field names it (lower case), or by its id
  const idOf = (name) => [...by].find(([id, s]) => s.name === name || id.toLowerCase() === name)?.[0];
  const isText = (id) =>
    by.has(id)
    && !level(id)
    && !/^(toc|caption|table of figures|list|header|footer|footnote|title|subtitle|toc heading|bibliography)\b/.test(
      by.get(id).name
    );
  return { normal, level, isText, idOf };
}

export { MEDIA_TYPES };

// ---------- the styles: the template's, and the copy's own only where the template has none of that name ----------
const stylesIn = (xml) =>
  [...xml.matchAll(/<w:style\b[^>]*>[\s\S]*?<\/w:style>/g)].map((m) => {
    const s = m[0],
      open = s.slice(0, s.indexOf('>') + 1);
    return {
      xml: s,
      type: attrOf(open, 'w:type'),
      id: attrOf(open, 'w:styleId'),
      name: ((s.match(/<w:name w:val="([^"]*)"/) || [])[1] || '').toLowerCase(),
    };
  });

/**
 * The styles part for a copy set in `tpl`: the template's styles, then the copy's own that the template lacks.
 * Styles are matched by their name, which a style keeps in every language of Word (heading 1, caption, toc 1); the
 * template's ids differ (a Chinese Word names heading 1 "1"). Answers { xml, ids }: ids maps the copy's style ids to
 * the ones to write. `book`: chapters start on a page of their own, whatever the template's heading 1 says.
 */
export function mergeStyles(tpl, ours, { book = false } = {}) {
  const theirs = stylesIn(tpl.styles),
    byName = new Map(),
    taken = new Set(theirs.map((s) => s.id));
  for (const s of theirs) if (!byName.has(s.type + ':' + s.name)) byName.set(s.type + ':' + s.name, s.id);
  // a heading level's style is the one the template's pages use for it, which may be a school's own built on Word's
  const headingOf = (lv) => (tpl.headings && tpl.headings[lv]) || byName.get('paragraph:heading ' + lv);
  const mine = stylesIn(ours),
    ids = new Map(),
    kept = [];
  for (const s of mine) {
    // a template's Title is Word's own large display face, left as it came: the title page keeps the copy's, in the
    // template's body font
    const level = s.type === 'paragraph' && /^heading (\d)$/.exec(s.name);
    const same = level ? headingOf(+level[1]) : !/^(title|subtitle)$/.test(s.name) && byName.get(s.type + ':' + s.name);
    if (same) {
      ids.set(s.id, same);
      continue;
    }
    let id = s.id;
    while (taken.has(id)) id = 'DotAny' + id;
    taken.add(id);
    ids.set(s.id, id);
    kept.push(s);
  }
  // body text set in a style of the school's own (the copy's plain paragraphs are written as Normal)
  if (tpl.text) ids.set('Normal', tpl.text);
  const map = (v) => ids.get(v) || v;
  const own = kept.map((s) => {
    // an unnumbered heading is the template's heading, kept out of the table of contents
    const level = /^heading (\d) unnumbered$/.exec(s.name),
      heading = level && headingOf(+level[1]);
    if (heading)
      return `<w:style w:type="paragraph" w:customStyle="1" w:styleId="${ids.get(s.id)}"><w:name w:val="Heading ${level[1]} Unnumbered"/><w:basedOn w:val="${heading}"/><w:next w:val="${map('Normal')}"/><w:qFormat/><w:pPr><w:outlineLvl w:val="9"/></w:pPr></w:style>`;
    return s.xml
      .replace(/(w:styleId=")([^"]*)(")/, (all, a, v, b) => a + ids.get(s.id) + b)
      .replace(/(<w:(?:basedOn|next|link) w:val=")([^"]*)(")/g, (all, a, v, b) => a + map(v) + b);
  });
  // the copy writes each heading's number in its words, as the paper has it: a list numbering the template ties to a
  // style would number it twice, so it goes, with the indent it hung the number in
  const book1 = headingOf(1);
  let xml = tpl.styles.replace(/<w:style\b[^>]*>[\s\S]*?<\/w:style>/g, (s) => {
    let out = s;
    if (/<w:numPr>/.test(out)) {
      // the list's own indent stood in for the body's first-line indent, which the style would otherwise take on
      const flush = '<w:ind w:left="0" w:firstLine="0" w:firstLineChars="0"/>';
      out = out.replace(/<w:numPr>[\s\S]*?<\/w:numPr>/, '');
      out = /<w:ind\b[^>]*\/>/.test(out)
        ? out.replace(/<w:ind\b[^>]*\/>/, flush)
        : out.replace(
            /(<w:(?:contextualSpacing|mirrorIndents|suppressOverlap|jc|textDirection|textAlignment|textboxTightWrap|outlineLvl|divId|cnfStyle)\b[^>]*\/>|<w:rPr>|<\/w:pPr>)/,
            flush + '$1'
          );
    }
    if (
      book
      && attrOf(s.slice(0, s.indexOf('>') + 1), 'w:styleId') === book1
      && !/<w:pageBreakBefore(?:\s+w:val="(?:true|1|on)")?\s*\/>/.test(out)
    ) {
      if (/<w:pPr>/.test(out))
        out = out.replace(
          /<w:pPr>((?:<w:pStyle\b[^>]*\/>)?(?:<w:keepNext\b[^>]*\/>)?(?:<w:keepLines\b[^>]*\/>)?)(?:<w:pageBreakBefore\b[^>]*\/>)?/,
          '<w:pPr>$1<w:pageBreakBefore/>'
        );
      else out = out.replace(/(<w:rPr>|<\/w:style>)/, '<w:pPr><w:pageBreakBefore/></w:pPr>$1');
    }
    return out;
  });
  xml = xml.replace(/<\/w:styles>\s*$/, own.join('') + '</w:styles>');
  return { xml, ids };
}

/** A part's paragraph and character styles renamed to the ids mergeStyles gave. */
export const restyle = (xml, ids) =>
  xml.replace(/(<w:(?:pStyle|rStyle) w:val=")([^"]*)(")/g, (all, a, v, b) => a + (ids.get(v) || v) + b);
