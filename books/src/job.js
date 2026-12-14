// What a dotany job (shared/web/job.js) answers about a book: its facts, and its chapters as Markdown. A chapter is the
// clean HTML the readers make (src/readers.js keeps only reading tags, with id, src, alt and a note reference's
// data-note), so it is read here as a string, without a document: the same code runs in the page and in node's tests.

const VOID = new Set(['br', 'hr', 'img']);
const BLOCK = new Set(
  'p div h1 h2 h3 h4 h5 h6 blockquote ul ol li pre hr table thead tbody tr td th figure figcaption section article aside dl dt dd center'.split(
    ' '
  )
);
const ENTITY = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };

const decode = (s) =>
  s.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => {
    if (e[0] !== '#') return ENTITY[e.toLowerCase()] ?? m;
    const n = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : +e.slice(1);
    try {
      return String.fromCodePoint(n);
    } catch {
      return '';
    }
  });
const attr = (n, name) => {
  const m = new RegExp(`\\b${name}="([^"]*)"`).exec(n.attrs);
  return m ? decode(m[1]) : '';
};

/** The HTML as a tree of { tag, attrs, kids } with text as strings. A closing tag closes what it matches; one that
 *  matches nothing open is left out. */
export function parse(html) {
  const top = { tag: '', attrs: '', kids: [] },
    stack = [top];
  for (const m of String(html).matchAll(/<(\/?)([a-zA-Z][\w-]*)([^>]*)>|<!--[\s\S]*?-->|([^<]+|<)/g)) {
    const here = stack[stack.length - 1];
    if (m[4] != null) {
      here.kids.push(decode(m[4]));
      continue;
    }
    if (!m[2]) continue;
    const tag = m[2].toLowerCase();
    if (m[1]) {
      const at = stack.map((n) => n.tag).lastIndexOf(tag);
      if (at > 0) stack.length = at;
      continue;
    }
    const node = { tag, attrs: m[3], kids: [] };
    here.kids.push(node);
    if (!VOID.has(tag) && !/\/\s*$/.test(m[3])) stack.push(node);
  }
  return top;
}

const hasBlock = (n) => typeof n !== 'string' && (BLOCK.has(n.tag) || n.kids.some(hasBlock));
// what Markdown would read as its own marks, in running text
const escape = (s) => s.replace(/[\\*_`]/g, '\\$&');
// emphasis hugs its words: spaces inside the marks go outside them
const wrap = (s, mark) => {
  const m = /^(\s*)([\s\S]*?)(\s*)$/.exec(s);
  return m[2] ? m[1] + mark + m[2] + mark + m[3] : s;
};
const textOf = (n) => (typeof n === 'string' ? n : n.tag === 'br' ? '\n' : n.kids.map(textOf).join(''));

/** One chapter's HTML as Markdown. notes: the book's notes by id (HTML), for the chapter's note references, which come
 *  out as [^1], [^2] … with the notes' words after the chapter. */
export function markdownOf(html, notes = {}) {
  const used = [];
  const noteMark = (id) => {
    let k = used.indexOf(id);
    if (k < 0) k = used.push(id) - 1;
    return `[^${k + 1}]`;
  };
  const inline = (kids) => kids.map(inlineOf).join('');
  function inlineOf(n) {
    if (typeof n === 'string') return escape(n.replace(/\s+/g, ' '));
    switch (n.tag) {
      case 'br':
        return '  \n';
      case 'img':
      case 'rt':
      case 'rp':
        return '';
      case 'em':
      case 'i':
      case 'cite':
        return wrap(inline(n.kids), '*');
      case 'strong':
      case 'b':
        return wrap(inline(n.kids), '**');
      case 's':
        return wrap(inline(n.kids), '~~');
      case 'code':
        return '`' + textOf(n).replace(/`/g, '') + '`';
      case 'a': {
        const id = attr(n, 'data-note');
        return id && notes[id] != null ? noteMark(id) : inline(n.kids);
      }
      default:
        return hasBlock(n) ? ' ' + blocks(n.kids).join(' ') + ' ' : inline(n.kids);
    }
  }
  // a paragraph's lines without the spaces the HTML left at their ends (a line break keeps its two)
  const tidy = (s) =>
    s
      .replace(/[ \t]*( {2}\n)[ \t]*/g, '$1')
      .replace(/^[ \t]+|[ \t]+$/g, '')
      .replace(/[ \t]{2,}(?!\n)/g, ' ');
  function blocks(kids) {
    const out = [];
    let run = [];
    const flush = () => {
      const p = tidy(inline(run));
      if (p.replace(/\s/g, '')) out.push(p.replace(/( {2}\n)+$/, ''));
      run = [];
    };
    for (const k of kids) {
      if (hasBlock(k)) {
        flush();
        out.push(...blockOf(k));
      } else run.push(k);
    }
    flush();
    return out;
  }
  function list(n) {
    const ordered = n.tag === 'ol';
    let k = Math.max(1, parseInt(attr(n, 'start'), 10) || 1);
    const items = [];
    for (const li of n.kids) {
      if (typeof li === 'string' && !li.trim()) continue;
      const body = typeof li !== 'string' && li.tag === 'li' ? blocks(li.kids) : blocks([li]);
      const mark = ordered ? `${k++}. ` : '- ',
        pad = ' '.repeat(mark.length);
      // a list inside an item follows its words on the next line, so the outer list stays tight
      const lines = body
        .map((x, i) => (i && /^(- |\d+\. )/.test(x) ? '\n' : i ? '\n\n' : '') + x)
        .join('')
        .split('\n');
      items.push(lines.map((l, i) => (i ? (l ? pad + l : '') : mark + l)).join('\n'));
    }
    return items.join('\n');
  }
  function table(n) {
    const rows = [];
    const walk = (x) => {
      for (const k of x.kids)
        if (typeof k !== 'string') {
          if (k.tag === 'tr') rows.push(k.kids.filter((c) => typeof c !== 'string' && /^t[hd]$/.test(c.tag)));
          else if (k.tag !== 'table') walk(k);
        }
    };
    walk(n);
    const cells = rows
      .map((r) =>
        r.map((c) =>
          tidy(
            blocks(c.kids)
              .join(' ')
              .replace(/\s*\n\s*/g, ' ')
          ).replace(/\|/g, '\\|')
        )
      )
      .filter((r) => r.length);
    if (!cells.length) return '';
    const w = Math.max(...cells.map((r) => r.length)),
      line = (r) => '| ' + Array.from({ length: w }, (_, i) => r[i] || '').join(' | ') + ' |';
    return [line(cells[0]), line(Array(w).fill('---')), ...cells.slice(1).map(line)].join('\n');
  }
  function blockOf(n) {
    const h = /^h([1-6])$/.exec(n.tag);
    if (h) {
      const t = tidy(inline(n.kids).replace(/ {2}\n/g, ' '));
      return t ? ['#'.repeat(+h[1]) + ' ' + t] : [];
    }
    switch (n.tag) {
      case 'hr':
        return ['---'];
      case 'pre':
        return ['```\n' + textOf(n).replace(/\n+$/, '') + '\n```'];
      case 'blockquote': {
        const inner = blocks(n.kids).join('\n\n');
        return inner ? [inner.replace(/^/gm, '> ').replace(/^> $/gm, '>')] : [];
      }
      case 'ul':
      case 'ol': {
        const l = list(n);
        return l ? [l] : [];
      }
      case 'table': {
        const t = table(n);
        return t ? [t] : [];
      }
      case 'dt': {
        const t = tidy(inline(n.kids));
        return t ? [wrap(t, '**')] : [];
      }
      default:
        return blocks(n.kids);
    }
  }
  const body = blocks(parse(html).kids).join('\n\n');
  // the notes this chapter points to; a note's own references are left as its words
  const defs = used.map((id, i) => {
    const words = blocks(parse(notes[id]).kids)
      .join(' ')
      .replace(/\[\^\d+\]/g, '')
      .replace(/\s*\n\s*/g, ' ')
      .trim();
    return `[^${i + 1}]: ${words}`;
  });
  return defs.length ? body + '\n\n' + defs.join('\n') : body;
}

/** A book's facts, as `dotany` answers them. book: what src/readers.js read; titleOf(i): the title the window gives
 *  chapter i (its own, or one made for it). */
export function infoOf(book, titleOf) {
  const out = { kind: book.type === 'pages' ? 'comic' : 'book' };
  if (book.title) out.title = book.title;
  if (book.author) out.author = book.author;
  if (book.language) out.language = book.language;
  if (book.type === 'pages') out.pages = book.pages.length;
  else out.chapters = book.chapters.map((_, i) => ({ n: i + 1, title: titleOf(i) }));
  return out;
}

/** The chapters asked for (numbers from 1, as `dotany` counts them), as `read` answers them. A book of pictures has no
 *  words to read: its pages are counted, and pictures of them are what `look` gives. */
export function readOf(book, asked, titleOf) {
  if (book.type === 'pages') return { unit: 'page', total: book.pages.length, parts: [] };
  return {
    unit: 'chapter',
    total: book.chapters.length,
    parts: asked.map((n) => ({
      n,
      title: titleOf(n - 1),
      markdown: markdownOf(book.chapters[n - 1].html, book.notes || {}),
    })),
  };
}
