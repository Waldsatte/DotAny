// Markdown <-> the article view, under one rule: a file is never damaged.
//
// parseMarkdown returns null unless every part of the file is something the article view can really show (headings 1-6,
// paragraphs, the lines inside a paragraph, bold and italic, inline code, lists and task lists, simple tables, dividers,
// pictures alone on a line, quotes of paragraphs and GitHub's alerts, fenced code blocks). Inline links and bare URLs
// are shown and edited as the text they are, character for character. Anything else (reference links, HTML, front
// matter, hard line breaks written with two spaces or a backslash, a quote holding a list or another quote and so on)
// sends the whole file to the code view.
//
// A paragraph's lines stay lines: the article view shows a line break where the file has one, as most editors do, where
// a web page would join them with a space. Saving writes them back as the same plain line breaks.
//
// Each top-level block remembers the exact text it came from. Saving writes that text back for every block that is
// still the same, and new Markdown only for blocks that were edited. So unedited bytes stay what they were, whatever
// style the file was written in, and the tests check it.

import { schema, ALERTS } from './schema.js';

const N = schema.nodes,
  M = schema.marks;
class Foreign extends Error {}
const foreign = (why) => {
  throw new Foreign(why);
};

// ---------- one line of text ----------
// A link is kept as the exact characters that spell it: nothing inside one is read as formatting or ever escaped.
// CommonMark's inline link: [text](destination "title"), without nested brackets.
const LINK =
  /\[(?:[^[\]\\\n]|\\.)*\]\((?:<[^<>\n]*>|(?:[^\s()\\]|\\.|\((?:[^\s()\\]|\\.)*\))*)(?:[ \t]+(?:"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'))?\)/y;
// A backtick ends one: CommonMark finds code spans first, and GFM's bare links only in the text around them. So does a
// backslash, which escapes the character after it, as it does anywhere in text.
const BARE_URL = /https?:\/\/[^\s<>[\]`\\]+/y;
function tokenAt(s, i) {
  if (s[i] === '[') {
    LINK.lastIndex = i;
    const m = LINK.exec(s);
    return m ? m[0].length : 0;
  }
  if (s[i] === 'h') {
    BARE_URL.lastIndex = i;
    const m = BARE_URL.exec(s);
    return m ? m[0].length : 0;
  }
  return 0;
}
/** Where links and URLs are in a line, for showing them; escaped brackets are not links. */
export function linkRanges(s) {
  const out = [];
  for (let i = 0; i < s.length;) {
    if (s[i] === '\\') {
      i += 2;
      continue;
    }
    const n = tokenAt(s, i);
    if (n) {
      out.push([i, i + n]);
      i += n;
    } else i++;
  }
  return out;
}
// ---------- the spans in a line: code, then links ----------
// A code span is a run of backticks, the text after it, and the next run of exactly as many. CommonMark reads code spans
// before anything else, so a span opened first takes precedence over a link or a star that starts inside it; inside one,
// nothing is formatting and nothing is escaped. A run with no partner is plain backticks.
function codeEnd(s, i) {
  let n = 1;
  while (s[i + n] === '`') n++;
  for (let j = i + n; j < s.length;) {
    if (s[j] !== '`') {
      j++;
      continue;
    }
    let m = 1;
    while (s[j + m] === '`') m++;
    if (m === n) return { n, end: j + m };
    j += m;
  }
  return { n, end: 0 };
}
// A link's own text may hold code spans, as long as each closes inside it: then a link it is, as here. A backtick that
// would pair with one outside the link, or in its address, could make CommonMark read the line another way.
function checkLinkTicks(t) {
  let close = 1;
  while (t[close] !== ']') close += t[close] === '\\' ? 2 : 1;
  if (t.slice(close).includes('`')) foreign('backtick in a link address');
  const text = t.slice(1, close);
  for (let i = 0; i < text.length;) {
    if (text[i] === '\\') i += 2;
    else if (text[i] === '`') {
      const { end } = codeEnd(text, i);
      if (!end) foreign('backtick that leaves a link');
      i = end;
    } else i++;
  }
}
/** Code spans ({a, b, code}) and links ({a, b}) in a paragraph's text, left to right. */
function spansOf(s, { cell = false } = {}) {
  const out = [];
  for (let i = 0; i < s.length;) {
    if (s[i] === '\\' && PUNCT.test(s[i + 1] || '')) {
      i += 2;
      continue;
    }
    if (s[i] === '`') {
      const { n, end } = codeEnd(s, i);
      if (!end) {
        i += n;
        continue;
      }
      let code = s.slice(i + n, end - n);
      if (code.includes('\n')) foreign('code over a line break');
      // in a table, a pipe in code is written \| like everywhere else in a cell
      if (cell) code = code.replace(/\\\|/g, '|');
      if (code.length > 2 && code[0] === ' ' && code.at(-1) === ' ' && /[^ ]/.test(code)) code = code.slice(1, -1);
      if (!code) foreign('empty code');
      out.push({ a: i, b: end, code });
      i = end;
      continue;
    }
    const link = tokenAt(s, i);
    if (link) {
      if (s.slice(i, i + link).includes('`')) checkLinkTicks(s.slice(i, i + link));
      out.push({ a: i, b: i + link });
      i += link;
      continue;
    }
    i++;
  }
  return out;
}
const HOLE = '',
  CODE_HOLE = '';
const withoutSpans = (s, spans) => {
  let out = '',
    at = 0;
  for (const t of spans) {
    out += s.slice(at, t.a) + (t.code != null ? CODE_HOLE : HOLE);
    at = t.b;
  }
  return out + s.slice(at);
};
const PUNCT = /[!-/:-@[-`{-~]/;
const WORD = /[\p{L}\p{N}]/u;
// what CommonMark counts as punctuation when it decides whether a star can open or close
const ANY_PUNCT = /[\p{P}\p{S}]/u;
const loose = (c) => c === undefined || /\s/.test(c) || ANY_PUNCT.test(c);
// things that would mean something the article view can't show
function checkInline(raw, spans) {
  const s = withoutSpans(raw, spans);
  // an escaped character stands in its place as nothing that means anything: [a]\*(b) is no link
  const bare = s.replace(/\\./g, '');
  if (bare.includes('!' + HOLE)) foreign('inline picture');
  if (/!\[|\[[^\]]*\]\s*[([]|\[\^/.test(bare)) foreign('reference link, image or footnote');
  if (/<[a-zA-Z/!?]/.test(bare)) foreign('html or autolink');
  if (/&(#\d+|#[xX][0-9a-fA-F]+|[a-zA-Z][a-zA-Z0-9]*);/.test(bare)) foreign('entity');
  if (bare.includes('~~')) foreign('strikethrough');
  for (const line of s.split('\n')) if (/(^|[^\\])(\\\\)*\\$/.test(line)) foreign('hard break');
  const plain = s.replace(/\\./g, 'x');
  for (let i = plain.indexOf('_'); i >= 0; i = plain.indexOf('_', i + 1)) {
    let a = i;
    while (plain[a - 1] === '_') a--;
    let b = i;
    while (plain[b + 1] === '_') b++;
    const before = plain[a - 1],
      after = plain[b + 1];
    // inside a word it is just a character (snake_case); at a word's edge it would be emphasis
    if (!(before && after && WORD.test(before) && WORD.test(after))) {
      if ((after && !/\s/.test(after)) || (before && !/\s/.test(before))) foreign('underscore emphasis');
    }
    i = b;
  }
}

function runsOf(s, spans, firstStars = false) {
  // [text, strong, em, code] pieces, with escapes resolved; each code span is a piece of its own. firstStars: a long run
  // of stars ends what is open with its first stars (findClose)
  const at = new Map(spans.map((t) => [t.a, t])),
    codeEnds = new Set(spans.filter((t) => t.code != null).map((t) => t.b));
  const out = [];
  const push = (t, strong, em, code = false) => {
    if (t) {
      const l = out[out.length - 1];
      if (l && !code && !l[3] && l[1] === strong && l[2] === em) l[0] += t;
      else out.push([t, strong, em, code]);
    }
  };
  const walk = (from, to, strong, em) => {
    let i = from,
      text = '';
    while (i < to) {
      const c = s[i];
      if (c === '\\' && i + 1 < to && PUNCT.test(s[i + 1])) {
        text += s[i + 1];
        i += 2;
        continue;
      }
      const span = at.get(i);
      if (span) {
        if (span.code != null) {
          push(text, strong, em);
          text = '';
          push(span.code, strong, em, true);
        } else text += s.slice(i, span.b);
        i = span.b;
        continue;
      }
      if (c !== '*') {
        text += c;
        i++;
        continue;
      }
      let n = 1;
      while (i + n < to && s[i + n] === '*') n++;
      const nextCh = i + n < to ? s[i + n] : undefined;
      let close =
        nextCh && !/\s/.test(nextCh) ? findClose(s, i + n, to, Math.min(n, 3), at, codeEnds, firstStars) : null;
      let k = Math.min(n, 3);
      // three stars with no three to end them: bold and italic that start together and end apart (***a*b**, ***a**b*),
      // read as the outer one opening with two or one star and the inner one with the rest; the one that ends first is
      // the inner one
      if (!close && n === 3 && nextCh && !/\s/.test(nextCh)) {
        const one = findClose(s, i + 3, to, 1, at, codeEnds, firstStars),
          two = findClose(s, i + 3, to, 2, at, codeEnds, firstStars);
        const outer = one && (!two || one.at < two.at) ? 2 : two ? 1 : 0;
        close = outer ? findClose(s, i + outer, to, outer, at, codeEnds, firstStars) : null;
        if (close) n = k = outer;
      }
      if (!close) {
        text += s.slice(i, i + n);
        i += n;
        continue;
      }
      // next to a code span a star follows CommonMark's rule for punctuation: a**`x`** is not bold there
      const inside = at.get(i + n);
      if (inside && inside.code != null && !loose(s[i - 1])) foreign('star against code');
      push(text, strong, em);
      text = '';
      text = s.slice(i, i + n - k);
      push(text, strong, em);
      text = '';
      if (k === 3) walk(i + n, close.at, true, true);
      else if (k === 2) walk(i + n, close.at, true, em);
      else walk(i + n, close.at, strong, true);
      i = close.at + k;
    }
    push(text, strong, em);
  };
  walk(0, s.length, false, false);
  return out;
}
function findClose(s, from, to, k, at, codeEnds, firstStars) {
  for (let i = from; i < to;) {
    if (s[i] === '\\') {
      i += 2;
      continue;
    }
    const span = at.get(i);
    if (span) {
      i = span.b;
      continue;
    }
    if (s[i] !== '*') {
      i++;
      continue;
    }
    let n = 1;
    while (i + n < to && s[i + n] === '*') n++;
    const prev = s[i - 1];
    const closes = prev && !/\s/.test(prev);
    // a run of exactly this length ends it; a longer run ends it with its last stars (**a *b***: its first star ends the
    // italic inside), or with its first ones when the rest open what comes next (**bold***italic*, *italic***bold**)
    const found =
      closes && n === k
        ? { at: i }
        : closes && n > k && firstStars
          ? { at: i }
          : closes && n > k && n === 3
            ? { at: i + n - k }
            : null;
    if (found) {
      if (codeEnds.has(i) && !loose(s[i + n])) foreign('star against code');
      return found;
    }
    i += n;
  }
  return null;
}
function inlineNodes(s, opts = {}) {
  const spans = spansOf(s, opts);
  checkInline(s, spans);
  const read = (firstStars) => {
    const nodes = [];
    for (const [t, strong, em, code] of runsOf(s, spans, firstStars)) {
      const marks = [
        ...(strong ? [M.strong.create()] : []),
        ...(em ? [M.em.create()] : []),
        ...(code ? [M.code.create()] : []),
      ];
      // a paragraph's lines: a line break between them
      t.split('\n').forEach((part, k) => {
        if (k) nodes.push(N.hard_break.create());
        if (part) nodes.push(schema.text(part, marks));
      });
    }
    return nodes;
  };
  // stars have many tricky readings; only the plain, unambiguous way of writing them is trusted. Bold right before
  // italic (**bold***italic*) is the one run of stars that both ends and starts, read the other way when the first
  // reading doesn't write back the same
  const same = (nodes) =>
    !s.includes('*') || inlineText(N.paragraph.create(null, nodes), { ...opts, breaks: true }) === s;
  const nodes = read(false);
  if (same(nodes)) return nodes;
  const other = s.includes('***') ? read(true) : null;
  if (other && same(other)) return other;
  foreign('unusual stars');
}

const LINK_LIKE = /\[[^\]]*\]\s*[([:]/;
function escapeText(t, { cell = false } = {}) {
  let out = '';
  for (let i = 0; i < t.length; i++) {
    const c = t[i],
      prev = t[i - 1],
      next = t[i + 1];
    const link = c === '\\' ? 0 : linkAt(t, i);
    if (link) {
      out += t.slice(i, i + link);
      i += link - 1;
      continue;
    }
    if (c === '\\') out += next === undefined || PUNCT.test(next) ? '\\\\' : '\\';
    else if (c === '*') out += prev && next && /\s/.test(prev) && /\s/.test(next) ? '*' : '\\*';
    else if (c === '`') out += '\\`';
    else if (c === '[') out += LINK_LIKE.test(t.slice(i)) || next === '^' ? '\\[' : '[';
    else if (c === '!' && next === '[') out += '\\!';
    else if (c === '<') out += next && /[a-zA-Z/!?]/.test(next) ? '\\<' : '<';
    else if (c === '&') out += /^&(#\d+|#[xX][0-9a-fA-F]+|[a-zA-Z][a-zA-Z0-9]*);/.test(t.slice(i)) ? '\\&' : '&';
    else if (c === '~' && (next === '~' || prev === '~')) out += '\\~';
    else if (c === '_')
      out +=
        prev && next && WORD.test(prev) && WORD.test(next)
          ? '_'
          : (prev && !/\s/.test(prev)) || (next && !/\s/.test(next))
            ? '\\_'
            : '_';
    else if (c === '|' && cell) out += '\\|';
    else out += c;
  }
  return out;
}
// a link the way it is read: one with a backtick that would pair outside it isn't a link, its characters are escaped
function linkAt(t, i) {
  const n = tokenAt(t, i);
  if (!n || !t.slice(i, i + n).includes('`')) return n;
  try {
    checkLinkTicks(t.slice(i, i + n));
    return n;
  } catch (e) {
    if (e instanceof Foreign) return 0;
    throw e;
  }
}
// what would start another block at the beginning of a line
const textStart = (s) =>
  s
    .replace(/^(#{1,6})(?=\s|$)/, '\\$1')
    .replace(/^([-+])(?=\s|$)/, '\\$1')
    .replace(/^(\d{1,9})([.)])(?=\s|$)/, '$1\\$2')
    .replace(/^>/, '\\>')
    .replace(/^(-{3,}|=+)\s*$/, '\\$1')
    // a table's delimiter row, which would make the line above it a table's header
    .replace(/^[-|:]/, (c) => (ANY_DELIM.test(s) ? '\\' + c : c));

// Code as a span: fenced by the shortest run of backticks that isn't in it, with a space inside each fence when the code
// starts or ends with a backtick, or with a space at both ends (CommonMark takes one off each side).
function codeSpan(t, { cell = false } = {}) {
  // a cell's pipes are written \| even in code; a backslash right before one can't be written there
  if (cell && t.includes('\\|')) return escapeText(t, { cell });
  if (cell) t = t.replace(/\|/g, '\\|');
  const runs = new Set((t.match(/`+/g) || []).map((r) => r.length));
  let n = 1;
  while (runs.has(n)) n++;
  const fence = '`'.repeat(n),
    pad = t[0] === '`' || t.at(-1) === '`' || (t[0] === ' ' && t.at(-1) === ' ' && /[^ ]/.test(t)) ? ' ' : '';
  return fence + pad + t + pad + fence;
}

// `breaks`: a line break is written as one (a paragraph); elsewhere (a heading, a cell) it becomes a space
function inlineText(node, opts = {}) {
  const open = [];
  let out = '';
  const closeTo = (keep) => {
    while (open.length > keep) out += open.pop();
  };
  const delims = (child) => [
    ...(child && M.strong.isInSet(child.marks) ? ['**'] : []),
    ...(child && M.em.isInSet(child.marks) ? ['*'] : []),
  ];
  const common = (want) => {
    let n = 0;
    while (n < open.length && want.includes(open[n])) n++;
    return n;
  };
  // the pieces to write: text, code (next pieces of code with the same bold and italic as one), and line breaks
  const kids = [];
  node.forEach((child) => {
    // words a Word file's tracked change took out: Markdown has the words as they read with every change accepted
    if (child.isText && M.del.isInSet(child.marks)) return;
    const code = child.isText && M.code.isInSet(child.marks),
      last = kids[kids.length - 1];
    if (child.type === N.hard_break && !opts.breaks) kids.push({ text: ' ', marks: [] });
    else if (child.type === N.hard_break) kids.push({ br: true, marks: [] });
    else if (code && last && last.code && delims(last).join() === delims(child).join()) last.text += child.text;
    else if (child.isText) kids.push({ text: child.text, marks: child.marks, code: !!code });
    // an equation from a Word file: Markdown gets Word's one-line writing of it
    else if (child.type.name === 'math') kids.push({ text: child.attrs.src, marks: [] });
    // a field from a Word file: the result it shows
    else if (child.type.name === 'field') kids.push({ text: child.attrs.text, marks: [] });
  });
  // the next piece that isn't a line break: emphasis stays open over a break only if the words after it have it too
  const after = (i) => kids.slice(i + 1).find((k) => !k.br);
  let lineStart = false;
  kids.forEach((child, i) => {
    if (child.br) {
      out = out.replace(/[ \t]+$/, '');
      closeTo(common(delims(after(i))));
      out += '\n';
      lineStart = true;
      return;
    }
    const want = delims(child);
    // a mark can't start or end against a space, so spaces at a mark's edge stay outside it; code keeps its own
    const m = child.code ? ['', '', child.text, ''] : /^(\s*)(.*?)(\s*)$/s.exec(child.text);
    closeTo(common(want));
    // a line starts with its words: spaces there would be read as indentation
    if (!lineStart) out += m[1];
    if (m[2]) {
      want
        .filter((d) => !open.includes(d))
        .forEach((d) => {
          out += d;
          open.push(d);
        });
      out += child.code ? codeSpan(m[2], opts) : escapeText(m[2], opts);
      lineStart = false;
    }
    if (m[3]) {
      closeTo(common(delims(after(i))));
      out += m[3];
    }
  });
  closeTo(0);
  return out;
}
// a paragraph: each of its lines must not read as the start of another block
const lineOf = (node, opts) =>
  inlineText(node, { ...opts, breaks: true })
    .trim()
    .split('\n')
    .map(textStart)
    .join('\n');

// ---------- blocks: new Markdown for what was edited ----------
function cellText(cell) {
  const parts = [];
  cell.forEach((b) => {
    if (b.isTextblock) parts.push(inlineText(b, { cell: true }).trim());
    else parts.push(plain(b));
  });
  return parts.join('<br>');
}
const plain = (n) => n.textContent.replace(/\|/g, '\\|');
// A picture's words as the article view reads them back: as written, with no escapes and no brackets. Words that would
// need either (a picture's file name such as "a_[1].png" is its words when it is put in) lose the characters Markdown
// gives a meaning to.
function pictureAlt(alt) {
  if (!/[[\]\\\n]/.test(alt) && escapeText(alt) === alt) return alt;
  const out = alt.replace(/\n/g, ' ').replace(/[[\]\\*_`~<>&!]/g, '');
  return escapeText(out) === out ? out : '';
}
// a list item with no words at all: only paragraphs with nothing (or only spaces and line breaks) in them
const emptyItem = (item) => {
  let empty = true;
  item.forEach((b) => {
    if (b.type !== N.paragraph || lineOf(b)) empty = false;
  });
  return empty;
};
function blockText(node, indent = '') {
  if (node.type === N.paragraph) return lineOf(node);
  if (node.type === N.heading) {
    const words = inlineText(node).trim();
    // a heading with no words has nothing to write, as an empty paragraph hasn't
    return words ? '#'.repeat(node.attrs.level) + ' ' + words : '';
  }
  if (node.type === N.horizontal_rule) return '---';
  if (node.type === N.code_block) return fenceText(node);
  if (node.type === N.blockquote) return quoteText(node);
  if (node.type === N.image) return `![${pictureAlt(node.attrs.alt)}](${node.attrs.src})`;
  if (node.type === N.bullet_list || node.type === N.ordered_list) {
    const ordered = node.type === N.ordered_list,
      lines = [];
    // an item with no words at all (Enter pressed after the last one) has nothing to write, as an empty paragraph
    // hasn't: "- " alone isn't an item the article view could take back
    const items = [];
    node.forEach((item) => {
      if (!emptyItem(item)) items.push(item);
    });
    items.forEach((item, i) => {
      const mark = ordered ? `${node.attrs.start + i}. ` : `${node.attrs.marker} `;
      // a task's box goes before its words; GFM has boxes in numbered lists too, the article view only in bullet ones
      const box = !ordered && item.attrs.task != null ? `[${item.attrs.task}] ` : '';
      const pad = indent + ' '.repeat(mark.length);
      let first = true,
        body = [];
      item.forEach((b) => {
        const text = blockText(b, pad);
        if (first) {
          // the item's own further lines sit under its words
          // words that start like a box are escaped, or they would read as one; after a box they can't
          const words = box ? text : text.replace(/^\[([ xX])\]/, '\\[$1]');
          body.push(indent + mark + box + words.replace(/\n/g, '\n' + pad));
          first = false;
        } else if (b.type === N.bullet_list || b.type === N.ordered_list) body.push(text);
        else
          body.push(
            text
              .split('\n')
              .map((l) => pad + l)
              .join('\n')
          );
      });
      lines.push(body.join('\n'));
    });
    return lines.join(node.attrs.loose ? '\n\n' : '\n');
  }
  if (node.type === N.table) {
    const rows = tableGrid(node);
    const line = (cells) => '| ' + cells.join(' | ') + ' |';
    const [head, ...rest] = rows;
    return [line(head), line(head.map(() => '---')), ...rest.map(line)].join('\n');
  }
  return node.textContent;
}

// A code block: the code between two fences. A line of the code that CommonMark would read as the closing fence (the
// same character, at least as many, up to three spaces before and only spaces after) makes the fence one longer.
const CLOSING = /^ {0,3}(`{3,}|~{3,})[ \t]*$/;
function fenceText(node) {
  const code = node.textContent,
    lines = code.split('\n');
  let { fence, info } = node.attrs;
  // a backtick fence can't have a backtick after it
  if (fence[0] === '`' && info.includes('`')) fence = '~~~';
  const closes = (f) =>
    lines.some((l) => {
      const m = l.match(CLOSING);
      return m && m[1][0] === f[0] && m[1].length >= f.length;
    });
  while (closes(fence)) fence += fence[0];
  return fence + info + '\n' + (code ? code + '\n' : '') + fence;
}
// A quote: each line behind "> ", an empty one behind ">" alone, a blank line between paragraphs. An alert starts with
// its tag; a plain quote whose words start like one is escaped, or it would read as an alert.
const ALERT_TAG = /^\[!([a-zA-Z]+)\]$/;
const isAlertTag = (l) => {
  const m = l.match(ALERT_TAG);
  return !!m && ALERTS.includes(m[1].toLowerCase());
};
function quoteText(node) {
  const lines = [];
  let words = false;
  if (node.attrs.alert) lines.push(node.attrs.tag || `[!${node.attrs.alert.toUpperCase()}]`);
  node.forEach((p) => {
    // a paragraph emptied in the editor (or left with only spaces and line breaks) has nothing to write
    let text = blockText(p);
    if (!text) return;
    if (!lines.length && isAlertTag(text.split('\n')[0])) text = '\\' + text;
    if (lines.length && !node.attrs.alert) lines.push('');
    else if (lines.length > 1) lines.push('');
    lines.push(...text.split('\n'));
    words = true;
  });
  // a quote with no words left has nothing to write, an alert's tag alone included
  if (!words) return '';
  return lines.map((l) => (l ? '> ' + l : '>')).join('\n');
}

// A table's words in its grid: a merged cell's words where it starts, and nothing in the other places it covers, so
// every row has a place for each column.
function tableGrid(node) {
  const out = [];
  node.forEach((row, _, r) => {
    out[r] = out[r] || [];
    let col = 0;
    row.forEach((c) => {
      while (out[r][col] != null) col++;
      const w = Math.max(1, c.attrs.colspan || 1),
        h = Math.min(Math.max(1, c.attrs.rowspan || 1), node.childCount - r);
      for (let dr = 0; dr < h; dr++) {
        const line = (out[r + dr] = out[r + dr] || []);
        for (let dc = 0; dc < w; dc++) line[col + dc] = dr === 0 && dc === 0 ? cellText(c) : '';
      }
      col += w;
    });
  });
  const width = Math.max(0, ...out.map((l) => l.length));
  return out.map((l) => Array.from({ length: width }, (_, i) => l[i] ?? ''));
}

// ---------- reading blocks ----------
const LIST = /^(?:([-*+])|(\d{1,9})\.) (.*)$/;
const DELIM = /^\|?\s*-+\s*(\|\s*-+\s*)*\|?$/;
// any delimiter row GFM takes, aligned ones too: a line like this under another makes that one a table's header
const ANY_DELIM = /^\|?[ \t]*:?-+:?[ \t]*(\|[ \t]*:?-+:?[ \t]*)*\|?$/;
function splitRow(line) {
  let s = line.trim();
  if (s.startsWith('|')) s = s.slice(1);
  if (s.endsWith('|') && !s.endsWith('\\|')) s = s.slice(0, -1);
  const cells = [];
  let cur = '';
  for (let i = 0; i < s.length; i++) {
    if (s[i] === '\\' && i + 1 < s.length) {
      cur += s[i] + s[i + 1];
      i++;
      continue;
    }
    if (s[i] === '|') {
      cells.push(cur);
      cur = '';
      continue;
    }
    cur += s[i];
  }
  cells.push(cur);
  return cells.map((c) => c.trim());
}
// a divider as the article view takes one (three or more of one mark, spaces between), and any line CommonMark reads as one
const RULE = /^([-*_])( *\1){2,}$/,
  ANY_RULE = /^ {0,3}([-*_])[ \t]*(\1[ \t]*){2,}$/;
const HEADING_START = /^#{1,6}(\s|$)/;
function checkLine(l) {
  if (/\s$/.test(l)) foreign('trailing space');
  if (/^\s/.test(l)) foreign('indented text');
  if (/^(>|~~~|<|:::|\$\$)/.test(l)) foreign('block construct');
  // three backticks start a code block unless another backtick follows on the line (then it is inline code)
  if (/^`{3,}[^`]*$/.test(l)) foreign('code block');
  if (/^#{1,6}\t/.test(l)) foreign('heading after a tab');
  if (ANY_RULE.test(l)) foreign('thematic break');
  if (/^=+$/.test(l) || /^-+$/.test(l)) foreign('setext underline');
  if (/^\[[^\]]+\]:/.test(l)) foreign('link definition');
  if (/^\d{1,9}\)\s/.test(l)) foreign('other list marker');
}
// a paragraph's next line, which CommonMark would read as the start of something else, or as its underline
function checkNextLine(l) {
  checkLine(l);
  if (HEADING_START.test(l) || LIST.test(l) || ANY_DELIM.test(l)) foreign('block inside a paragraph');
}
// an item's words, which would be another block inside the item
function checkItemStart(t) {
  if (HEADING_START.test(t) || LIST.test(t) || ANY_RULE.test(t)) foreign('block inside a list item');
  checkLine(t);
}
const isBlank = (l) => l === '';

function parseList(lines, start, indent) {
  const first = lines[start].slice(indent).match(LIST);
  if (!first) foreign('list expected');
  const ordered = !first[1];
  const marker = first[1];
  const items = [];
  let i = start,
    loose = null;
  for (;;) {
    const m = lines[i].slice(indent).match(LIST);
    // the item's further lines sit under its words, a task's box included
    const contentIndent = indent + (lines[i].length - indent - m[3].length);
    // a task: a box, one space, then the words (GFM). Any other way of writing a box is left to the code view
    const box = ordered ? null : m[3].match(/^\[([ xX])\] (.*)$/);
    const task = box ? box[1] : null,
      text = box ? box[2] : m[3];
    if (/^\[[ xX]\]/.test(m[3]) && !box) foreign('task list');
    if (/\s$/.test(text) || /^\s/.test(text) || !text) foreign('list item spacing');
    checkItemStart(text);
    // the item's words, its further lines under them, then any lists nested in it
    const words = [text],
      kids = [];
    i++;
    while (
      i < lines.length
      && lines[i].startsWith(' '.repeat(contentIndent))
      && lines[i][contentIndent] !== ' '
      && !isBlank(lines[i])
    ) {
      const rest = lines[i].slice(contentIndent),
        nest = rest.match(LIST);
      if (!nest) {
        if (kids.length) foreign('item continuation');
        checkNextLine(rest);
        words.push(rest);
        i++;
        continue;
      }
      // right after words, a numbered list has to start at 1, or CommonMark reads it as more of the words
      if (!kids.length && nest[2] && +nest[2] !== 1) foreign('numbered list inside an item');
      const nested = parseList(lines, i, contentIndent);
      kids.push(nested.node);
      i = nested.end;
    }
    items.push(N.list_item.create({ task }, [N.paragraph.create(null, inlineNodes(words.join('\n'))), ...kids]));
    if (i >= lines.length) break;
    if (!isBlank(lines[i])) {
      const peek = lines[i].startsWith(' '.repeat(indent)) ? lines[i].slice(indent).match(LIST) : null;
      if (peek && lines[i][indent] !== ' ') {
        if (ordered ? !!peek[1] : peek[1] !== marker) foreign('list changes marker');
        if (loose === true) foreign('mixed list spacing');
        loose = false;
        continue;
      }
      if (indent > 0 && !lines[i].startsWith(' '.repeat(indent))) break;
      if (indent > 0 && LIST.test(lines[i].trimStart())) break;
      foreign('text right after a list');
    }
    // one blank line, then another item of the same list: a loose list
    let j = i;
    while (j < lines.length && isBlank(lines[j])) j++;
    const again =
      j < lines.length && lines[j].startsWith(' '.repeat(indent)) && lines[j][indent] !== ' '
        ? lines[j].slice(indent).match(LIST)
        : null;
    const same = again && (ordered ? !again[1] : again[1] === marker);
    if (same) {
      if (j - i !== 1 || indent > 0 || loose === false) foreign('mixed list spacing');
      loose = true;
      i = j;
      continue;
    }
    if (j < lines.length && /^ /.test(lines[j])) foreign('indented text after a list');
    break;
  }
  const attrs = ordered ? { start: +first[2], loose: !!loose } : { marker, loose: !!loose };
  return { node: (ordered ? N.ordered_list : N.bullet_list).create(attrs, items), end: i };
}

// An opening fence at the line's start: three or more backticks or tildes, then the info. After backticks the info has
// none (then the line is inline code); it is read with its spaces trimmed, and nothing in it may be escaped.
const OPENING = /^(`{3,}|~{3,})(.*)$/;
const fenceAt = (l) => {
  const m = l.match(OPENING);
  return m && !(m[1][0] === '`' && m[2].includes('`')) ? m : null;
};
// lines that end a paragraph without a blank line before them, as CommonMark has it
const interrupts = (l) => l.startsWith('>') || !!fenceAt(l);
function parseFence(lines, i, [, fence, rawInfo]) {
  const info = rawInfo.trim();
  if (/[\\&]/.test(info)) foreign('code block info');
  for (let j = i + 1; j < lines.length; j++) {
    const m = lines[j].match(CLOSING);
    if (!m || m[1][0] !== fence[0] || m[1].length < fence.length) continue;
    // the code ends at the first line that closes it; one written any other way than the opening fence is not kept
    if (lines[j] !== fence) foreign('code block closing fence');
    const code = lines.slice(i + 1, j).join('\n');
    return { node: N.code_block.create({ info, fence }, code ? schema.text(code) : null), end: j + 1 };
  }
  // CommonMark runs an unclosed block to the end of the file; that is almost always a mistake, so it is left alone
  foreign('code block not closed');
}
// A quote: its lines start with ">" and one optional space; its paragraphs are read as paragraphs are anywhere. A line
// right after it without ">" would still belong to its last paragraph (CommonMark's lazy continuation), and a quote
// holding anything but paragraphs (a list, a heading, a quote, code) is more than the article view shows.
function parseQuote(lines, i) {
  const inner = [];
  let end = i;
  for (; end < lines.length && lines[end].startsWith('>'); end++) {
    const l = lines[end];
    inner.push(l[1] === ' ' ? l.slice(2) : l.slice(1));
  }
  if (end < lines.length && !isBlank(lines[end])) foreign('line right after a quote');
  let k = 0,
    alert = null,
    tag = null;
  if (isAlertTag(inner[0])) {
    tag = inner[0];
    alert = tag.slice(2, -1).toLowerCase();
    k = 1;
  }
  const kids = [];
  while (k < inner.length) {
    if (isBlank(inner[k])) {
      k++;
      continue;
    }
    const { node, end: e } = parseBlock(inner, k);
    if (node.type !== N.paragraph) foreign('block inside a quote');
    kids.push(node);
    k = e;
  }
  if (!kids.length) foreign('empty quote');
  return { node: N.blockquote.create({ alert, tag }, kids), end };
}

function parseBlock(lines, i) {
  const l = lines[i];
  if (RULE.test(l)) return { node: N.horizontal_rule.create(), end: i + 1 };
  const fence = fenceAt(l);
  if (fence) return parseFence(lines, i, fence);
  if (l.startsWith('>')) return parseQuote(lines, i);
  checkLine(l);
  const heading = l.match(/^(#{1,6}) (.+)$/);
  if (heading) {
    if (/\s#+$/.test(heading[2]) || /^\s/.test(heading[2])) foreign('heading with closing marks');
    return { node: N.heading.create({ level: heading[1].length }, inlineNodes(heading[2])), end: i + 1 };
  }
  if (/^#{1,6}$/.test(l)) foreign('empty heading');
  if (LIST.test(l)) return parseList(lines, i, 0);
  const pic = l.match(/^!\[([^\]\\]*)\]\(([^()\s]+)\)$/);
  if (pic) {
    if (/^(https?:)?\/\//i.test(pic[2])) foreign('remote picture');
    if (i + 1 < lines.length && !isBlank(lines[i + 1])) foreign('text right after a picture');
    return { node: N.image.create({ alt: pic[1], src: pic[2] }), end: i + 1 };
  }
  if (l.includes('|') && i + 1 < lines.length && DELIM.test(lines[i + 1]) && lines[i + 1].includes('-')) {
    const head = splitRow(l),
      width = head.length;
    if (splitRow(lines[i + 1]).length !== width) foreign('table shape');
    const cell = (type, s) => type.create(null, N.paragraph.create(null, inlineNodes(s, { cell: true })));
    const rows = [
      N.table_row.create(
        null,
        head.map((c) => cell(N.table_header, c))
      ),
    ];
    let j = i + 2;
    for (; j < lines.length && !isBlank(lines[j]); j++) {
      if (!lines[j].includes('|') || /\s$/.test(lines[j])) foreign('table row');
      const cells = splitRow(lines[j]);
      if (cells.length !== width) foreign('table shape');
      rows.push(
        N.table_row.create(
          null,
          cells.map((c) => cell(N.table_cell, c))
        )
      );
    }
    return { node: N.table.create(null, rows), end: j };
  }
  if (ANY_DELIM.test(l)) foreign('table delimiter');
  // a paragraph runs to the next blank line, a line break between each of its lines
  let end = i + 1;
  while (end < lines.length && !isBlank(lines[end]) && !interrupts(lines[end])) checkNextLine(lines[end++]);
  return { node: N.paragraph.create(null, inlineNodes(lines.slice(i, end).join('\n'))), end };
}

const keyOf = (node) => JSON.stringify(node.toJSON());

/** { doc, sources } for the article view, or null: this file belongs in the code view. */
export function parseMarkdown(src) {
  if (src.includes('\r') || src.includes('\0')) return null;
  try {
    const lines = src.split('\n');
    let i = 0;
    while (i < lines.length && isBlank(lines[i])) i++;
    if (i === lines.length)
      return { doc: N.doc.create(null, N.paragraph.create()), sources: { head: src, tail: '', blocks: new Map() } };
    if (lines[i] === '---' && i === 0) return null;
    const head = lines.slice(0, i).join('\n') + (i ? '\n' : '');
    const nodes = [],
      blocks = new Map();
    let tail = '';
    while (i < lines.length) {
      const { node, end } = parseBlock(lines, i);
      const text = lines.slice(i, end).join('\n');
      let j = end;
      while (j < lines.length && isBlank(lines[j])) j++;
      // what stands between this block and the next, or ends the file
      const gap = j < lines.length ? '\n'.repeat(j - end + 1) : '';
      if (j >= lines.length) tail = '\n'.repeat(Math.max(0, lines.length - end));
      // new Markdown for this block must mean the same thing, or editing it later could change the file's meaning
      const again = parseBlock(blockText(node).split('\n'), 0);
      if (!again.node.eq(node)) return null;
      const key = keyOf(node);
      if (!blocks.has(key)) blocks.set(key, []);
      blocks.get(key).push({ text, gap });
      nodes.push(node);
      i = j;
    }
    const result = { doc: N.doc.create(null, nodes), sources: { head, tail, blocks } };
    // the last word: nothing goes in that doesn't come out exactly as it was
    return serializeMarkdown(result.doc, result.sources) === src ? result : null;
  } catch (e) {
    if (e instanceof Foreign) return null;
    throw e;
  }
}

// each top-level block's text and what follows it, with the block's index in the document
function partsOf(doc, sources) {
  const used = new Map();
  const parts = [];
  doc.forEach((node, _, index) => {
    // a paragraph with nothing to write: empty, or only a Word footnote's number, which Markdown here doesn't carry
    if (node.type === N.paragraph && !node.content.content.some((c) => c.type.name !== 'footnote')) return;
    // a quote whose words were all deleted goes with them
    if (node.type === N.blockquote && !node.textContent) return;
    // a Word table of contents is made from the headings; Markdown has none to keep
    if (node.type === N.toc) return;
    const key = keyOf(node),
      list = sources && sources.blocks.get(key),
      n = used.get(key) || 0;
    used.set(key, n + 1);
    const known = list && list[Math.min(n, list.length - 1)];
    if (known && n < list.length) parts.push({ ...known, index });
    else {
      // a block left with nothing to write (a heading or a list with no words) goes, as an empty paragraph does
      const text = blockText(node);
      if (text) parts.push({ text, gap: '\n\n', index });
    }
  });
  return parts;
}

/** The file's text: original text for every unchanged block, new Markdown for the rest. */
export function serializeMarkdown(doc, sources) {
  const parts = partsOf(doc, sources);
  if (!parts.length) return sources ? sources.head + sources.tail : '';
  const head = sources ? sources.head : '';
  // "---" on a file's first line opens front matter in many tools, which sends the file to the code view: a divider
  // there is written with stars, which every reader takes as the same divider
  if (!head && parts[0].text === '---') parts[0] = { ...parts[0], text: '***' };
  // a file that was empty ends its first line properly once it has one
  const tail = sources && (sources.tail || sources.blocks.size) ? sources.tail : '\n';
  return head + parts.map((p, i) => p.text + (i < parts.length - 1 ? p.gap || '\n\n' : '')).join('') + tail;
}

/** Where each top-level block stands in the text serializeMarkdown writes, by its index in the document: [its first
 *  line, the line after its last] counted from 0, or null for a block that writes nothing. */
export function blockLines(doc, sources) {
  const parts = partsOf(doc, sources);
  const out = new Array(doc.childCount).fill(null);
  const breaks = (t) => t.split('\n').length - 1;
  let line = sources ? breaks(sources.head) : 0;
  parts.forEach((p, i) => {
    const n = breaks(p.text) + 1;
    out[p.index] = [line, line + n];
    line += n - 1 + (i < parts.length - 1 ? breaks(p.gap || '\n\n') : 0);
  });
  return out;
}

// ---------- plain text: one paragraph per line ----------
export function parseText(text) {
  return N.doc.create(
    null,
    text.split('\n').map((line) => N.paragraph.create(null, line ? schema.text(line) : null))
  );
}
export function serializeText(doc) {
  const out = [];
  doc.forEach((node) => out.push(node.textContent));
  return out.join('\n');
}
