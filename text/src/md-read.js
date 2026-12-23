// Markdown as a document to read: CommonMark with GitHub's additions (tables, task lists, strikethrough, bare links,
// alerts, footnotes) and $…$ / $$…$$ maths, turned into HTML for the reading view (reading.js). Pure, so it runs
// under Node for the tests.
//
// Unlike markdown.js, which only takes what the article view can edit without changing a byte, this takes any file
// and never changes it: it only draws it. What it gives back is safe to put in the page as it is:
// - every piece of text is escaped;
// - HTML written in the file is cut down to a short list of harmless elements and attributes (no scripts, styles,
//   event handlers, frames or forms), and every element it opens is closed again where it was opened;
// - links and pictures carry their address in data-href / data-src only: the view decides what may be followed or
//   loaded (a picture on another computer never is, a web picture is not fetched).
// Each block carries the line of the file it starts on (data-line) and, at the top level, the line after it ends
// (data-end), so the view can keep the reader's place when switching to and from editing.
//
// As in the article view, a paragraph's lines stay lines: a line break in the file is a line break on screen.

import { toMathML } from './equation.js';

// ---------- small helpers ----------
const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const escAttr = (s) => esc(s).replace(/"/g, '&quot;');
const PUNCT = /[!-/:-@[-`{-~\p{P}\p{S}]/u;
const ASCII_PUNCT = /[!-/:-@[-`{-~]/;
const isSpace = (c) => c === undefined || c === '' || /\s/u.test(c);
const isPunct = (c) => c !== undefined && c !== '' && PUNCT.test(c);
// A tab in a line's indent counts to the next stop of four, as CommonMark reads it
function expandIndent(line) {
  if (!line.includes('\t')) return line;
  let col = 0,
    i = 0,
    out = '';
  for (; i < line.length; i++) {
    const c = line[i];
    if (c === ' ') {
      out += ' ';
      col++;
    } else if (c === '\t') {
      const n = 4 - (col % 4);
      out += ' '.repeat(n);
      col += n;
    } else break;
  }
  return out + line.slice(i);
}
const indentOf = (l) => l.length - l.trimStart().length;
const isBlank = (l) => /^[ \t]*$/.test(l);
// a link label as references match it: case and runs of white space don't count
const normLabel = (s) => s.trim().replace(/\s+/g, ' ').toLowerCase();

// an address written in the file, made safe to keep: only these kinds are ever followed, and only by the view
const SAFE_SCHEME = /^(https?|mailto):/i;
function cleanHref(raw) {
  const s = raw.trim();
  if (!s) return '';
  const scheme = /^([a-z][a-z0-9+.-]{1,31}):/i.exec(s);
  // a drive letter (C:\…) is a path, not a scheme
  if (scheme && !/^[a-z]:[\\/]/i.test(s) && !SAFE_SCHEME.test(s)) return null;
  return s;
}
function cleanSrc(raw) {
  const s = raw.trim();
  if (/^data:image\/(png|jpe?g|gif|webp|bmp|avif|svg\+xml)[;,]/i.test(s)) return s;
  const scheme = /^([a-z][a-z0-9+.-]{1,31}):/i.exec(s);
  if (scheme && !/^[a-z]:[\\/]/i.test(s) && !/^https?:/i.test(s)) return null;
  return s;
}

// &name; and &#…; stay as the browser will read them; any other & is a plain ampersand
const ENTITY = /^&(?:[a-zA-Z][a-zA-Z0-9]{1,31}|#[0-9]{1,7}|#[xX][0-9a-fA-F]{1,6});/;
const NAMED = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: '\u00a0',
  copy: '©',
  reg: '®',
  trade: '™',
  hellip: '…',
  mdash: '—',
  ndash: '–',
  laquo: '«',
  raquo: '»',
  ldquo: '“',
  rdquo: '”',
  lsquo: '‘',
  rsquo: '’',
  middot: '·',
  times: '×',
  divide: '÷',
  deg: '°',
};
/** Entities read into the characters they stand for (for addresses and plain text). */
function decodeEntities(s) {
  return s.replace(/&(?:#(\d{1,7})|#[xX]([0-9a-fA-F]{1,6})|([a-zA-Z][a-zA-Z0-9]{1,31}));/g, (m, d, h, n) => {
    if (d || h) {
      const cp = parseInt(d || h, d ? 10 : 16);
      return cp > 0 && cp <= 0x10ffff && !(cp >= 0xd800 && cp <= 0xdfff) ? String.fromCodePoint(cp) : '\ufffd';
    }
    return NAMED[n] ?? m;
  });
}
const unescapeMd = (s) => decodeEntities(s.replace(/\\([!-/:-@[-`{-~])/g, '$1'));
const stripTags = (h) =>
  decodeEntities(h.replace(/<[^>]*>/g, ''))
    .replace(/\s+/g, ' ')
    .trim();

/** A heading's id as GitHub makes it: lower case, punctuation dropped, spaces as hyphens. */
export function slugOf(text) {
  return text
    .toLowerCase()
    .trim()
    .replace(/[^\p{L}\p{N}\p{M}\s_-]/gu, '')
    .replace(/\s/g, '-');
}

// ---------- HTML written in the file ----------
// Kept with their own meaning: elements that only shape text and blocks. Anything else written in the file is left
// out, its words kept; these are left out with everything inside them.
const INLINE_TAGS = new Set(
  'a abbr b bdi bdo br cite code del dfn em i img ins kbd mark q s samp small span strike strong sub sup time tt u var wbr'.split(
    ' '
  )
);
const BLOCK_TAGS_KEPT = new Set(
  'address article aside blockquote caption center col colgroup dd details div dl dt figcaption figure footer h1 h2 h3 h4 h5 h6 header hr li main nav ol p picture pre section summary table tbody td tfoot th thead tr ul'.split(
    ' '
  )
);
const DROP_WITH_CONTENT = new Set(
  'script style iframe frame frameset object embed applet template textarea title noscript noembed noframes xmp plaintext select option button form svg math head meta link base'.split(
    ' '
  )
);
const VOID = new Set(['br', 'hr', 'img', 'wbr', 'col']);
const ATTRS = {
  a: ['href', 'title', 'name', 'id'],
  img: ['src', 'alt', 'title', 'width', 'height', 'align'],
  td: ['colspan', 'rowspan', 'align'],
  th: ['colspan', 'rowspan', 'align'],
  ol: ['start', 'type'],
  li: ['value'],
  details: ['open'],
  abbr: ['title'],
  time: ['datetime'],
  col: ['span'],
  colgroup: ['span'],
};
const ALIGNED = new Set(['p', 'div', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'td', 'th', 'img', 'figure', 'table']);
const TAG =
  /^<(\/?)([a-zA-Z][a-zA-Z0-9-]*)((?:\s+[a-zA-Z_:][a-zA-Z0-9_.:-]*(?:\s*=\s*(?:[^\s"'=<>`]+|'[^']*'|"[^"]*"))?)*)\s*(\/?)>/;
const ATTR = /([a-zA-Z_:][a-zA-Z0-9_.:-]*)(?:\s*=\s*([^\s"'=<>`]+|'[^']*'|"[^"]*"))?/g;

function attrsOf(name, raw) {
  const allowed = ATTRS[name] || [];
  const out = [];
  let m;
  ATTR.lastIndex = 0;
  while ((m = ATTR.exec(raw))) {
    const a = m[1].toLowerCase();
    let v = m[2] === undefined ? '' : m[2].replace(/^["']|["']$/g, '');
    v = decodeEntities(v);
    if (a === 'align' && ALIGNED.has(name) && /^(left|right|center|justify)$/i.test(v)) {
      out.push(name === 'img' ? ` data-align="${v.toLowerCase()}"` : ` style="text-align:${v.toLowerCase()}"`);
      continue;
    }
    if (!allowed.includes(a)) continue;
    if (name === 'a' && a === 'href') {
      const h = cleanHref(v);
      if (h) out.push(` data-href="${escAttr(h)}" href="#"`);
      continue;
    }
    if (name === 'img' && a === 'src') {
      const s = cleanSrc(v);
      if (s) out.push(` data-src="${escAttr(s)}"`);
      continue;
    }
    if ((a === 'width' || a === 'height') && !/^\d{1,5}(%|px)?$/.test(v)) continue;
    if (a === 'id' || a === 'name') {
      out.push(` id="${escAttr('user-' + v)}"`);
      continue;
    }
    out.push(v === '' && a === 'open' ? ' open' : ` ${a}="${escAttr(v)}"`);
  }
  return out.join('');
}

/** Keeps open elements closed where they belong: one HTML run in the file (an HTML block, a paragraph's inline tags)
 *  can't reach into the rest of the page. */
class Balance {
  constructor() {
    this.open = [];
    // elements opened outside the container being drawn (a list item, a quote) are not closed from inside it
    this.floor = 0;
  }
  tag(close, name, raw) {
    if (VOID.has(name)) return close ? '' : `<${name}${attrsOf(name, raw)}>`;
    if (!close) {
      this.open.push(name);
      return `<${name}${attrsOf(name, raw)}>`;
    }
    const at = this.open.lastIndexOf(name);
    if (at < this.floor) return '';
    return this.closeTo(at);
  }
  closeTo(n) {
    return this.open
      .splice(n)
      .reverse()
      .map((t) => `</${t}>`)
      .join('');
  }
  end() {
    return this.closeTo(0);
  }
}

/** One element of HTML written in the file: the length it takes and what it becomes, or null for none here. */
function htmlTagAt(s, i, bal, allowBlocks) {
  if (s.startsWith('<!--', i)) {
    const end = s.indexOf('-->', i + 4);
    return { len: end < 0 ? s.length - i : end + 3 - i, html: '' };
  }
  const m = TAG.exec(s.slice(i));
  if (!m) return null;
  const name = m[2].toLowerCase(),
    close = m[1] === '/';
  if (DROP_WITH_CONTENT.has(name)) {
    if (close) return { len: m[0].length, html: '' };
    const end = s.toLowerCase().indexOf('</' + name, i + m[0].length);
    if (end < 0) return { len: s.length - i, html: '' };
    const gt = s.indexOf('>', end);
    return { len: (gt < 0 ? s.length : gt + 1) - i, html: '' };
  }
  if (INLINE_TAGS.has(name) || (allowBlocks && BLOCK_TAGS_KEPT.has(name)))
    return { len: m[0].length, html: bal.tag(close, name, m[3]) };
  // in running text, something that only looks like a tag (Vec<String>, List<T>) is words; a known element that has no
  // place here is left out
  if (!allowBlocks && !HTML_BLOCK_NAMES.has(name) && !BLOCK_TAGS_KEPT.has(name)) return null;
  return { len: m[0].length, html: '' };
}

/** An HTML block as written in the file, kept to what is harmless. An element it leaves open (<details> before a
 *  blank line and some Markdown) stays open until a later HTML block closes it, or the container it is in ends. */
function sanitizeHtmlBlock(src, bal) {
  let out = '';
  for (let i = 0; i < src.length;) {
    const c = src[i];
    if (c === '<') {
      const t = htmlTagAt(src, i, bal, true);
      if (t) {
        out += t.html;
        i += t.len;
        continue;
      }
      out += '&lt;';
    } else if (c === '&') {
      const m = ENTITY.exec(src.slice(i));
      out += m ? m[0] : '&amp;';
      if (m) {
        i += m[0].length;
        continue;
      }
    } else if (c === '>') out += '&gt;';
    else out += c;
    i++;
  }
  return out;
}

// ---------- blocks ----------
const FENCE = /^( {0,3})(`{3,}|~{3,})(.*)$/;
const ATX = /^ {0,3}(#{1,6})(?=[ \t]|$)(.*)$/;
const HR = /^ {0,3}(?:(?:\*[ \t]*){3,}|(?:-[ \t]*){3,}|(?:_[ \t]*){3,})$/;
const LIST = /^( {0,3})([-+*]|\d{1,9}[.)])([ \t]+|$)(.*)$/;
const QUOTE = /^ {0,3}>/;
const SETEXT = /^ {0,3}(=+|-+)[ \t]*$/;
const TABLE_DELIM = /^ {0,3}\|?[ \t]*:?-+:?[ \t]*(\|[ \t]*:?-+:?[ \t]*)*\|?[ \t]*$/;
const FOOTNOTE = /^ {0,3}\[\^([^\]\s]+)\]:[ \t]?(.*)$/;
const MATH_OPEN = /^ {0,3}\$\$(.*)$/;
const ALERT = /^\[!(note|tip|important|warning|caution)\][ \t]*$/i;
const HTML_RAW = /^ {0,3}<(script|pre|style|textarea)(?=[\s>]|$)/i;
const HTML_COMMENT = /^ {0,3}<!--/;
const HTML_BLOCK_NAMES = new Set(
  'address article aside base basefont blockquote body caption center col colgroup dd details dialog dir div dl dt fieldset figcaption figure footer form frame frameset h1 h2 h3 h4 h5 h6 head header hr html iframe legend li link main menu menuitem nav noframes ol optgroup option p param picture search section summary table tbody td tfoot th thead title tr track ul'.split(
    ' '
  )
);
const HTML_6 = /^ {0,3}<\/?([a-zA-Z][a-zA-Z0-9-]*)(?=[\s/>]|$)/;
const HTML_7 =
  /^ {0,3}(?:<[a-zA-Z][a-zA-Z0-9-]*(?:\s+[a-zA-Z_:][a-zA-Z0-9_.:-]*(?:\s*=\s*(?:[^\s"'=<>`]+|'[^']*'|"[^"]*"))?)*\s*\/?>|<\/[a-zA-Z][a-zA-Z0-9-]*\s*>)[ \t]*$/;

function htmlStart(l, inPara) {
  if (HTML_RAW.test(l)) return 1;
  if (HTML_COMMENT.test(l)) return 2;
  const m = HTML_6.exec(l);
  if (m && HTML_BLOCK_NAMES.has(m[1].toLowerCase())) return 6;
  if (!inPara && HTML_7.test(l)) return 7;
  return 0;
}
function listMarker(l) {
  const m = LIST.exec(l);
  if (!m) return null;
  const ordered = /\d/.test(m[2][0]);
  let pad = m[3].length;
  const empty = m[4] === '' && isBlank(m[3] + m[4]);
  if (empty || pad > 4) pad = 1;
  return {
    ordered,
    char: ordered ? m[2].slice(-1) : m[2],
    start: ordered ? parseInt(m[2], 10) : 1,
    indent: m[1].length + m[2].length + pad,
    rest: empty ? '' : pad === 1 && m[3].length > 4 ? ' '.repeat(m[3].length - 1) + m[4] : m[4],
    empty,
  };
}
// a line that ends a paragraph by starting something else
function interrupts(l) {
  if (isBlank(l) || ATX.test(l) || FENCE.test(l) || HR.test(l) || QUOTE.test(l) || MATH_OPEN.test(l)) return true;
  if (htmlStart(l, true)) return true;
  const lm = listMarker(l);
  return !!lm && !lm.empty && (!lm.ordered || lm.start === 1);
}
// a line that would start something of its own, for lazy lines in quotes, list items and footnotes
const startsBlock = (l) => interrupts(l) || !!listMarker(l);

// what a document holds besides its blocks: references, footnotes, the order footnotes are first used in
class Doc {
  constructor() {
    this.refs = new Map();
    this.notes = new Map();
    this.noteOrder = [];
    this.slugs = new Map();
    this.html = new Balance();
  }
}

const LINK_REF =
  /^ {0,3}\[((?:[^[\]\\]|\\.){1,999})\]:[ \t]*\n?[ \t]*(<[^<>\n]*>|[^\s<>]\S*)(?:(?:[ \t]+|[ \t]*\n[ \t]*)("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|\((?:[^()\\]|\\.)*\)))?[ \t]*(?:\n|$)/;
/** Link references at a paragraph's start are taken out of it into the document's table. */
function takeRefs(text, doc) {
  let m;
  while ((m = LINK_REF.exec(text))) {
    const label = normLabel(m[1]);
    if (!label) break;
    const dest = m[2].startsWith('<') ? m[2].slice(1, -1) : m[2];
    if (!doc.refs.has(label))
      doc.refs.set(label, { href: unescapeMd(dest), title: m[3] ? unescapeMd(m[3].slice(1, -1)) : '' });
    text = text.slice(m[0].length);
  }
  return text;
}

/** The blocks of `lines` (already outside any container), with lines[i] being line nums[i] of the file. */
// quotes and lists inside each other this deep are read as text: a file can't make the reader run out of stack
const MAX_DEPTH = 32;
function parseBlocks(lines, nums, doc, top = false, depth = 0) {
  const out = [];
  let i = 0;
  // front matter: --- on the first line of the file, closed by --- or ...
  if (top && lines[0] === '---') {
    let j = 1;
    while (j < lines.length && lines[j] !== '---' && lines[j] !== '...') j++;
    if (j < lines.length) {
      out.push({
        t: 'code',
        info: 'yaml',
        text: lines.slice(1, j).join('\n'),
        front: true,
        line: nums[0],
        end: nums[j] + 1,
      });
      i = j + 1;
    }
  }
  while (i < lines.length) {
    const l = lines[i];
    if (isBlank(l)) {
      i++;
      continue;
    }
    const start = i;
    const push = (b, end) => {
      // blank lines a block took up at its end are not part of it
      let last = end;
      while (last > start + 1 && isBlank(lines[last - 1])) last--;
      b.line = nums[start];
      b.end = nums[last - 1] + 1;
      b.from = start;
      b.to = last;
      out.push(b);
      i = end;
    };
    let m;
    // indented code
    if (indentOf(l) >= 4) {
      let j = i;
      const body = [];
      while (j < lines.length && (isBlank(lines[j]) || indentOf(lines[j]) >= 4)) {
        body.push(lines[j].slice(Math.min(4, indentOf(lines[j]))));
        j++;
      }
      while (body.length && isBlank(body[body.length - 1])) {
        body.pop();
        j--;
      }
      push({ t: 'code', info: '', text: body.join('\n') }, j);
      continue;
    }
    if ((m = FENCE.exec(l)) && !(m[2][0] === '`' && m[3].includes('`'))) {
      const pad = m[1].length,
        fence = m[2],
        info = unescapeMd(m[3].trim());
      const body = [];
      let j = i + 1;
      const close = new RegExp('^ {0,3}' + (fence[0] === '`' ? '`' : '~') + '{' + fence.length + ',}[ \\t]*$');
      while (j < lines.length && !close.test(lines[j])) {
        const s = lines[j];
        body.push(s.slice(Math.min(pad, indentOf(s))));
        j++;
      }
      const closed = j < lines.length;
      const kind = info.split(/\s/)[0].toLowerCase();
      push(
        kind === 'math' ? { t: 'math', text: body.join('\n') } : { t: 'code', info, text: body.join('\n') },
        closed ? j + 1 : j
      );
      continue;
    }
    if ((m = MATH_OPEN.exec(l))) {
      const first = m[1];
      const one = /^(.*?)\$\$[ \t]*$/.exec(first);
      if (one && first.trim() !== '') {
        push({ t: 'math', text: one[1] }, i + 1);
        continue;
      }
      const body = first.trim() ? [first] : [];
      let j = i + 1;
      while (j < lines.length && !/\$\$[ \t]*$/.test(lines[j])) body.push(lines[j++]);
      if (j < lines.length) body.push(lines[j].replace(/\$\$[ \t]*$/, ''));
      push({ t: 'math', text: body.join('\n') }, Math.min(j + 1, lines.length));
      continue;
    }
    if ((m = ATX.exec(l))) {
      const text = m[2].replace(/(?:^|[ \t]+)#+[ \t]*$/, '').trim();
      push({ t: 'heading', level: m[1].length, text }, i + 1);
      continue;
    }
    if (HR.test(l)) {
      push({ t: 'hr' }, i + 1);
      continue;
    }
    if (QUOTE.test(l) && depth < MAX_DEPTH) {
      const inner = [],
        innerNums = [];
      let j = i,
        lazyOk = false;
      while (j < lines.length) {
        const s = lines[j];
        if (QUOTE.test(s)) {
          let rest = s.replace(/^ {0,3}>/, '');
          if (rest[0] === ' ') rest = rest.slice(1);
          rest = expandIndent(rest);
          inner.push(rest);
          innerNums.push(nums[j]);
          lazyOk = !isBlank(rest) && !FENCE.test(rest) && indentOf(rest) < 4;
          j++;
        } else if (lazyOk && !isBlank(s) && !startsBlock(s)) {
          inner.push(s);
          innerNums.push(nums[j]);
          j++;
        } else break;
      }
      let alert = null;
      if (inner.length && ALERT.test(inner[0].trim())) {
        alert = ALERT.exec(inner[0].trim())[1].toLowerCase();
        inner.shift();
        innerNums.shift();
      }
      push({ t: 'quote', alert, children: parseBlocks(inner, innerNums, doc, false, depth + 1) }, j);
      continue;
    }
    const lm = depth < MAX_DEPTH && listMarker(l);
    if (lm) {
      const { block, end } = parseList(lines, nums, i, lm, doc, depth);
      push(block, end);
      continue;
    }
    if (depth < MAX_DEPTH && (m = FOOTNOTE.exec(l))) {
      const inner = [m[2]],
        innerNums = [nums[i]];
      let j = i + 1;
      while (j < lines.length) {
        const s = lines[j];
        if (isBlank(s)) {
          // a blank line belongs to the note only if an indented line follows
          let k = j;
          while (k < lines.length && isBlank(lines[k])) k++;
          if (k < lines.length && indentOf(lines[k]) >= 4) {
            for (; j < k; j++) {
              inner.push('');
              innerNums.push(nums[j]);
            }
            continue;
          }
          break;
        }
        if (indentOf(s) >= 4) inner.push(s.slice(4));
        else if (!startsBlock(s) && !FOOTNOTE.test(s)) inner.push(s);
        else break;
        innerNums.push(nums[j]);
        j++;
      }
      const id = normLabel(m[1]);
      if (!doc.notes.has(id))
        doc.notes.set(id, { label: m[1], blocks: parseBlocks(inner, innerNums, doc, false, depth + 1) });
      i = j;
      continue;
    }
    const html = htmlStart(l, false);
    if (html) {
      let j = i;
      if (html === 1 || html === 2) {
        const end = html === 2 ? /-->/ : /<\/(script|pre|style|textarea)>/i;
        while (j < lines.length && !end.test(lines[j])) j++;
        j = Math.min(j + 1, lines.length);
      } else while (j < lines.length && !isBlank(lines[j])) j++;
      push({ t: 'html', text: lines.slice(i, j).join('\n') }, j);
      continue;
    }
    // a table: a row of cells, then the row that sets their alignment, as many cells in each
    if (l.includes('|') && i + 1 < lines.length && TABLE_DELIM.test(lines[i + 1])) {
      const head = splitRow(l),
        delim = splitRow(lines[i + 1]);
      if (head.length === delim.length) {
        const align = delim.map((d) => {
          const c = d.trim();
          return c.startsWith(':') && c.endsWith(':')
            ? 'center'
            : c.endsWith(':')
              ? 'right'
              : c.startsWith(':')
                ? 'left'
                : '';
        });
        const rows = [];
        let j = i + 2;
        while (j < lines.length && !isBlank(lines[j]) && !interrupts(lines[j])) {
          const cells = splitRow(lines[j]);
          rows.push(head.map((_, k) => cells[k] ?? ''));
          j++;
        }
        push({ t: 'table', head, align, rows }, j);
        continue;
      }
    }
    // a paragraph, up to a blank line or something that interrupts it; a line of = or - under it makes it a heading
    let j = i + 1,
      setext = 0;
    while (j < lines.length) {
      const s = lines[j];
      const sm = SETEXT.exec(s);
      if (sm && indentOf(s) < 4) {
        setext = sm[1][0] === '=' ? 1 : 2;
        break;
      }
      if (interrupts(s)) break;
      j++;
    }
    let text = lines
      .slice(i, j)
      .map((s) => s.replace(/^[ \t]+/, ''))
      .join('\n');
    text = takeRefs(text, doc);
    if (setext && text.trim()) {
      push({ t: 'heading', level: setext, text: text.trim() }, j + 1);
      continue;
    }
    if (setext) j++;
    if (text.trim()) push({ t: 'para', text: text.replace(/[ \t]+$/, '') }, j);
    else i = j;
  }
  return out;
}

function splitRow(line) {
  let s = line.trim();
  if (s.startsWith('|')) s = s.slice(1);
  if (s.endsWith('|') && !s.endsWith('\\|')) s = s.slice(0, -1);
  const cells = [];
  let cur = '';
  for (let i = 0; i < s.length; i++) {
    if (s[i] === '\\' && s[i + 1] === '|') {
      cur += '|';
      i++;
    } else if (s[i] === '|') {
      cells.push(cur.trim());
      cur = '';
    } else cur += s[i];
  }
  cells.push(cur.trim());
  return cells;
}

function parseList(lines, nums, i, first, doc, depth) {
  const items = [];
  let loose = false,
    j = i,
    lm = first;
  while (j < lines.length && lm && lm.ordered === first.ordered && lm.char === first.char) {
    const inner = [lm.rest],
      innerNums = [nums[j]];
    let k = j + 1,
      lazyOk = !lm.empty,
      inFence = FENCE.test(lm.rest);
    // an item that starts empty may hold one blank line before its content, no more
    if (lm.empty && k < lines.length && isBlank(lines[k])) {
      /* the item stays empty */
    } else
      while (k < lines.length) {
        const s = lines[k];
        if (isBlank(s)) {
          inner.push('');
          innerNums.push(nums[k]);
          k++;
          lazyOk = false;
          continue;
        }
        if (indentOf(s) >= lm.indent) {
          const rest = s.slice(lm.indent);
          if (FENCE.test(rest)) inFence = !inFence;
          inner.push(rest);
          innerNums.push(nums[k]);
          lazyOk = !inFence;
          k++;
          continue;
        }
        if (lazyOk && !inFence && !startsBlock(s)) {
          inner.push(s.trimStart());
          innerNums.push(nums[k]);
          k++;
          continue;
        }
        break;
      }
    // blank lines at the end belong between this item and the next
    let tail = 0;
    while (inner.length > 1 && isBlank(inner[inner.length - 1])) {
      inner.pop();
      innerNums.pop();
      tail++;
    }
    const children = parseBlocks(inner, innerNums, doc, false, depth + 1);
    for (let c = 1; c < children.length; c++) if (children[c].from > children[c - 1].to) loose = true;
    let task = null;
    if (children[0] && children[0].t === 'para') {
      const tm = /^\[([ xX])\](?:[ \t]+|$)/.exec(children[0].text);
      if (tm && (children[0].text.length > 3 || children.length > 1)) {
        task = tm[1] !== ' ' ? 'done' : 'open';
        children[0].text = children[0].text.slice(tm[0].length);
        if (!children[0].text) children.shift();
      }
    }
    items.push({ children, task, line: nums[j] });
    j = k;
    const next = j < lines.length ? listMarker(lines[j]) : null;
    if (tail && next && next.ordered === first.ordered && next.char === first.char) loose = true;
    // a line of --- under an item is a divider, not another item
    lm = next && !HR.test(lines[j]) ? next : null;
  }
  return { block: { t: 'list', ordered: first.ordered, start: first.start, loose, items }, end: j };
}

// ---------- inline ----------
const BARE = /^(?:https?:\/\/|www\.)[^\s<]*/i;
const AUTOLINK = /^<([a-zA-Z][a-zA-Z0-9+.-]{1,31}:[^\s<>]*)>/;
const AUTOMAIL =
  /^<([a-zA-Z0-9.!#$%&'*+/=?^_`{|}~-]+@[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(?:\.[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)*)>/;

const linkHtml = (href, title, inner) => {
  const h = cleanHref(href);
  if (h === null) return inner;
  return `<a class="lk" href="#" data-href="${escAttr(h)}"${title ? ` title="${escAttr(title)}"` : ''}>${inner}</a>`;
};
const imageHtml = (src, title, alt) => {
  const s = cleanSrc(src);
  return `<img data-src="${escAttr(s || '')}" alt="${escAttr(alt)}"${title ? ` title="${escAttr(title)}"` : ''}>`;
};

// GitHub's bare links end before trailing punctuation and an unmatched closing bracket
function trimBare(url) {
  let u = url;
  for (;;) {
    const before = u;
    u = u.replace(/[?!.,:*_~'"]+$/, '');
    if (u.endsWith(')')) {
      const open = (u.match(/\(/g) || []).length,
        close = (u.match(/\)/g) || []).length;
      if (close > open) u = u.slice(0, -1);
    }
    if (/&[a-zA-Z0-9]+;$/.test(u)) u = u.replace(/&[a-zA-Z0-9]+;$/, '');
    if (u === before) return u;
  }
}

/** One run of inline Markdown as HTML. */
function inline(src, doc) {
  const pieces = []; // { h } text or HTML, or a delimiter run { d, n, orig, open, close, tags }
  const delims = [];
  const brackets = [];
  const bal = new Balance();
  let text = '';
  const flush = () => {
    if (text) pieces.push({ h: text });
    text = '';
  };
  const s = src;
  for (let i = 0; i < s.length;) {
    const c = s[i];
    if (c === '\\') {
      const n = s[i + 1];
      if (n === '\n') {
        text += '<br>';
        i += 2;
        continue;
      }
      if (n !== undefined && ASCII_PUNCT.test(n)) {
        text += esc(n);
        i += 2;
        continue;
      }
      text += '\\';
      i++;
      continue;
    }
    if (c === '`') {
      let n = 1;
      while (s[i + n] === '`') n++;
      const fence = '`'.repeat(n);
      let at = i + n,
        end = -1;
      while ((at = s.indexOf(fence, at)) >= 0) {
        let k = at + n;
        if (s[at - 1] !== '`' && s[k] !== '`') {
          end = at;
          break;
        }
        while (s[k] === '`') k++;
        at = k;
      }
      if (end < 0) {
        text += fence;
        i += n;
        continue;
      }
      let code = s.slice(i + n, end).replace(/\n/g, ' ');
      if (code.length > 2 && code[0] === ' ' && code[code.length - 1] === ' ' && code.trim()) code = code.slice(1, -1);
      text += `<code>${esc(code)}</code>`;
      i = end + n;
      continue;
    }
    if (c === '$' && s[i + 1] !== '$') {
      // maths: $x$, the $ not against a space inside, and the closing one not followed by a digit ($5 and $10)
      const m = /^\$([^\s$](?:[^$\n]|\n(?!\n))*?)\$(?![0-9])/.exec(s.slice(i));
      if (m && !/\s$/.test(m[1])) {
        text += `<span class="rd-eq">${toMathML(decodeEntities(m[1]))}</span>`;
        i += m[0].length;
        continue;
      }
    }
    if (c === '<') {
      let m;
      if ((m = AUTOLINK.exec(s.slice(i)))) {
        text += linkHtml(m[1], '', esc(m[1]));
        i += m[0].length;
        continue;
      }
      if ((m = AUTOMAIL.exec(s.slice(i)))) {
        text += linkHtml('mailto:' + m[1], '', esc(m[1]));
        i += m[0].length;
        continue;
      }
      const t = htmlTagAt(s, i, bal, false);
      if (t) {
        text += t.html;
        i += t.len;
        continue;
      }
      text += '&lt;';
      i++;
      continue;
    }
    if (c === '&') {
      const m = ENTITY.exec(s.slice(i));
      if (m) {
        text += m[0];
        i += m[0].length;
        continue;
      }
      text += '&amp;';
      i++;
      continue;
    }
    if (c === '\n') {
      // a paragraph's lines stay lines; two spaces or a backslash before the break mean the same here
      text = text.replace(/ +$/, '') + '<br>';
      i++;
      while (s[i] === ' ') i++;
      continue;
    }
    if (c === '[' && s[i + 1] === '^') {
      const m = /^\[\^([^\]\s]+)\]/.exec(s.slice(i));
      const id = m && normLabel(m[1]);
      if (m && doc.notes.has(id)) {
        if (!doc.noteOrder.includes(id)) doc.noteOrder.push(id);
        const n = doc.noteOrder.indexOf(id) + 1;
        text += `<sup class="rd-fn"><a href="#" data-href="#fn-${escAttr(n + '')}" id="fnref-${n}">${n}</a></sup>`;
        i += m[0].length;
        continue;
      }
    }
    if (c === '!' && s[i + 1] === '[') {
      flush();
      brackets.push({ at: pieces.length, image: true, active: true, delims: delims.length, src: i + 2 });
      pieces.push({ h: '![' });
      i += 2;
      continue;
    }
    if (c === '[') {
      flush();
      brackets.push({ at: pieces.length, image: false, active: true, delims: delims.length, src: i + 1 });
      pieces.push({ h: '[' });
      i++;
      continue;
    }
    if (c === ']') {
      const op = brackets.pop();
      if (!op) {
        text += ']';
        i++;
        continue;
      }
      if (!op.active) {
        text += ']';
        i++;
        continue;
      }
      const got = linkAfter(s, i + 1, s.slice(op.src, i), doc);
      if (!got) {
        text += ']';
        i++;
        continue;
      }
      flush();
      // what is inside the brackets is finished first: its emphasis, then the link around it
      emphasis(pieces, delims, op.delims);
      delims.length = op.delims;
      const inner = pieces
        .slice(op.at + 1)
        .map(pieceHtml)
        .join('');
      pieces.length = op.at;
      if (op.image) pieces.push({ h: imageHtml(got.href, got.title, stripTags(inner)) });
      else {
        // a web address inside a link's words is only words
        pieces.push({ h: linkHtml(got.href, got.title, inner.replace(/<a [^>]*>|<\/a>/g, '')) });
        // no link inside a link
        for (const b of brackets) if (!b.image) b.active = false;
      }
      i = got.end;
      continue;
    }
    if (c === '*' || c === '_' || c === '~') {
      let n = 1;
      while (s[i + n] === c) n++;
      const before = i > 0 ? s[i - 1] : undefined,
        after = s[i + n];
      const left = !isSpace(after) && (!isPunct(after) || isSpace(before) || isPunct(before));
      const right = !isSpace(before) && (!isPunct(before) || isSpace(after) || isPunct(after));
      let open = left,
        close = right;
      if (c === '_') {
        open = left && (!right || isPunct(before));
        close = right && (!left || isPunct(after));
      }
      if (c === '~' && n > 2) {
        text += '~'.repeat(n);
        i += n;
        continue;
      }
      flush();
      const d = { d: c, n, orig: n, open, close, opens: [], closes: [] };
      if (open || close) delims.push(d);
      pieces.push(d);
      i += n;
      continue;
    }
    // a bare web address, where a word could start
    if ((c === 'h' || c === 'w' || c === 'H' || c === 'W') && (i === 0 || /[\s*_~(]/.test(s[i - 1]))) {
      const m = BARE.exec(s.slice(i));
      if (m) {
        const url = trimBare(m[0]);
        if (url.length > 7 && (/^www\.[^.\s]+\./i.test(url) || /^https?:\/\/[^/\s]/i.test(url))) {
          text += linkHtml(/^www\./i.test(url) ? 'http://' + url : url, '', esc(url));
          i += url.length;
          continue;
        }
      }
    }
    text += esc(c);
    i++;
  }
  flush();
  emphasis(pieces, delims, 0);
  return pieces.map(pieceHtml).join('') + bal.end();
}

// a run's closing tags stand before its unused characters and its opening tags after them; the first match made is the
// one nearest the words
const pieceHtml = (p) => (p.d ? p.closes.join('') + p.d.repeat(p.n) + [...p.opens].reverse().join('') : p.h);

/** The link after a closing bracket: (destination "title"), [label], [] or nothing (the words are the label). */
function linkAfter(s, i, words, doc) {
  if (s[i] === '(') {
    let j = i + 1;
    while (/[ \t\n]/.test(s[j] || '')) j++;
    let href = '';
    if (s[j] === '<') {
      const end = s.indexOf('>', j);
      if (end < 0 || s.slice(j, end).includes('\n')) return null;
      href = s.slice(j + 1, end);
      j = end + 1;
    } else {
      let depth = 0;
      const from = j;
      for (; j < s.length; j++) {
        const ch = s[j];
        if (ch === '\\' && ASCII_PUNCT.test(s[j + 1] || '')) {
          j++;
          continue;
        }
        if (/[\s]/.test(ch)) break;
        if (ch === '(') depth++;
        if (ch === ')') {
          if (!depth) break;
          depth--;
        }
      }
      href = s.slice(from, j);
    }
    let title = '';
    const ws = j;
    while (/[ \t\n]/.test(s[j] || '')) j++;
    if (j > ws && (s[j] === '"' || s[j] === "'" || s[j] === '(')) {
      const close = s[j] === '(' ? ')' : s[j];
      let k = j + 1;
      for (; k < s.length && s[k] !== close; k++) if (s[k] === '\\') k++;
      if (k >= s.length) return null;
      title = s.slice(j + 1, k);
      j = k + 1;
      while (/[ \t\n]/.test(s[j] || '')) j++;
    }
    if (s[j] !== ')') return null;
    return { href: unescapeMd(href), title: unescapeMd(title), end: j + 1 };
  }
  let label = words,
    end = i;
  if (s[i] === '[') {
    const close = s.indexOf(']', i + 1);
    if (close >= 0) {
      const l = s.slice(i + 1, close);
      if (l.trim()) label = l;
      end = close + 1;
    }
  }
  const ref = doc.refs.get(normLabel(label));
  return ref ? { ...ref, end } : null;
}

/** CommonMark's emphasis over the delimiter runs from `bottom` on: * and _ as em and strong, ~ and ~~ as strikethrough. */
function emphasis(pieces, delims, bottom) {
  // where a search for an opener of each kind last came up empty: no need to look below it again (CommonMark's
  // openers_bottom), which keeps long runs of stars linear
  const floors = new Map();
  for (let ci = bottom; ci < delims.length; ci++) {
    const closer = delims[ci];
    if (!closer.close || !closer.n) continue;
    const kind = closer.d + (closer.open ? 1 : 0) + (closer.orig % 3);
    const floor = Math.max(bottom, floors.get(kind) ?? bottom);
    let found = -1;
    for (let oi = ci - 1; oi >= floor; oi--) {
      const o = delims[oi];
      if (o.d !== closer.d || !o.open || !o.n) continue;
      if (o.d === '~') {
        if (o.n !== closer.n) continue;
      } else if ((o.close || closer.open) && (o.orig + closer.orig) % 3 === 0 && (o.orig % 3 || closer.orig % 3))
        continue;
      found = oi;
      break;
    }
    if (found < 0) {
      floors.set(kind, ci);
      continue;
    }
    const opener = delims[found];
    const use = opener.d === '~' ? opener.n : opener.n >= 2 && closer.n >= 2 ? 2 : 1;
    const tag = opener.d === '~' ? 'del' : use === 2 ? 'strong' : 'em';
    opener.n -= use;
    closer.n -= use;
    opener.opens.push(`<${tag}>`);
    closer.closes.push(`</${tag}>`);
    // the runs between them can no longer match anything outside
    for (let k = found + 1; k < ci; k++) delims[k].open = delims[k].close = false;
    if (closer.n) ci--;
  }
}

// ---------- the document ----------
function renderBlocks(blocks, doc, { tight = false, top = false } = {}) {
  const bal = doc.html,
    floor = bal.floor,
    mark = bal.open.length;
  bal.floor = mark;
  const html = blocks.map((b) => renderBlock(b, doc, tight, top)).join('') + bal.closeTo(mark);
  bal.floor = floor;
  return html;
}
function lineAttrs(b, top) {
  return b.line === undefined ? '' : ` data-line="${b.line}"` + (top ? ` data-end="${b.end}"` : '');
}
function renderBlock(b, doc, tight, top) {
  const at = lineAttrs(b, top);
  switch (b.t) {
    case 'para': {
      const h = inline(b.text, doc);
      if (tight) return h;
      // a picture on a line of its own (perhaps a link) is set as a figure, as wide as it is, at most the column
      const pic = /^(?:<a [^>]*>)?<img [^>]*>(?:<\/a>)?$/.test(h);
      return `<p${at}${pic ? ' class="rd-pic"' : ''}>${h}</p>`;
    }
    case 'heading': {
      const h = inline(b.text, doc);
      const base = slugOf(stripTags(h)) || 'section';
      const n = doc.slugs.get(base) || 0;
      doc.slugs.set(base, n + 1);
      const id = n ? `${base}-${n}` : base;
      return `<h${b.level}${at} id="h-${escAttr(id)}">${h}</h${b.level}>`;
    }
    case 'hr':
      return `<hr${at}>`;
    case 'code': {
      const lang = b.info.split(/\s/)[0];
      return `<pre${at} class="rd-code${lang ? ' has-lang' : ''}${b.front ? ' rd-front' : ''}">${lang ? `<span class="lang">${esc(lang)}</span>` : ''}<code>${esc(b.text)}</code></pre>`;
    }
    case 'math':
      return `<div${at} class="rd-math">${toMathML(b.text.trim(), true)}</div>`;
    case 'html':
      // no wrapper of its own: an element it opens may close in a later HTML block
      return sanitizeHtmlBlock(b.text, doc.html);
    case 'quote': {
      const inner = renderBlocks(b.children, doc);
      if (!b.alert) return `<blockquote${at}>${inner}</blockquote>`;
      return `<blockquote${at} class="alert" data-alert="${b.alert}"><div class="alert-t"></div><div class="alert-b">${inner}</div></blockquote>`;
    }
    case 'list': {
      const tag = b.ordered ? 'ol' : 'ul';
      const start = b.ordered && b.start !== 1 ? ` start="${b.start}"` : '';
      const items = b.items
        .map((it) => {
          const cls = it.task ? ` class="task${it.task === 'done' ? ' done' : ''}"` : '';
          return `<li data-line="${it.line}"${cls}>${renderBlocks(it.children, doc, { tight: !b.loose })}</li>`;
        })
        .join('');
      return `<${tag}${at}${start}${b.loose ? '' : ' class="tight"'}>${items}</${tag}>`;
    }
    case 'table': {
      const al = (k) => (b.align[k] ? ` style="text-align:${b.align[k]}"` : '');
      const head = b.head.map((c, k) => `<th${al(k)}>${inline(c, doc)}</th>`).join('');
      const rows = b.rows
        .map((r) => `<tr>${r.map((c, k) => `<td${al(k)}>${inline(c, doc)}</td>`).join('')}</tr>`)
        .join('');
      return `<div${at} class="rd-table"><table><thead><tr>${head}</tr></thead>${rows ? `<tbody>${rows}</tbody>` : ''}</table></div>`;
    }
    default:
      return '';
  }
}

/** The whole file as HTML for the reading view: { html, headings: [{ level, text, id, line }] }. */
export function renderMarkdown(src) {
  const text = src.replace(/\r\n?/g, '\n').replace(/\0/g, '\ufffd');
  const lines = text.split('\n').map(expandIndent);
  if (lines.length && lines[lines.length - 1] === '') lines.pop();
  const doc = new Doc();
  const blocks = parseBlocks(
    lines,
    lines.map((_, i) => i),
    doc,
    true
  );
  let html = renderBlocks(blocks, doc, { top: true });
  // footnotes, in the order they are first used, after the rest
  if (doc.noteOrder.length) {
    let notes = '';
    // a note may cite another, which then joins the list
    for (let k = 0; k < doc.noteOrder.length; k++) {
      const n = k + 1;
      const body = renderBlocks(doc.notes.get(doc.noteOrder[k]).blocks, doc);
      const back = `<a href="#" class="rd-back" data-href="#fnref-${n}">↩</a>`;
      // the way back goes at the end of the note's last paragraph
      const withBack = body.endsWith('</p>') ? body.slice(0, -4) + ' ' + back + '</p>' : body + back;
      notes += `<li id="fn-${n}">${withBack}</li>`;
    }
    html += `<section class="rd-notes"><ol>${notes}</ol></section>`;
  }
  const headings = [];
  html.replace(/<h([1-6]) data-line="(\d+)"[^>]* id="h-([^"]*)">([\s\S]*?)<\/h\1>/g, (m, level, line, id, inner) => {
    headings.push({ level: +level, line: +line, id, text: stripTags(inner) });
    return m;
  });
  return { html, headings };
}
