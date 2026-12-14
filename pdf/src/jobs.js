// What the `dotany` command's jobs on a PDF work out without a window (main.js's cfg.job runs them): which pages a page
// edit leaves and how far each turns, a page's paragraphs as Markdown, the outline as a tree, the form's fields one per
// name. Nothing here reads the file or draws.

const pageSet = (list, count) =>
  new Set((Array.isArray(list) ? list : []).filter((n) => Number.isInteger(n) && n >= 1 && n <= count));

/** A page edit on a file of `count` pages: { keep?: [n], delete?: [n], rotate?: { degrees, pages?: [n] } }, pages
 *  numbered from 1 (a range the command was given as text is expanded before, with job.js's pagesOf). Answers
 *  { pages: [{ n, turn }] }, the pages left in the file's order with the degrees each turns by (clockwise), or { bad }
 *  when the edit can't be done: degrees other than 90, 180 or 270, or no page left. Numbers outside the file are left
 *  out. `keep` and `rotate.pages` left out mean every page; given, only the pages in them (an empty one, none). */
export function pageEdit(count, edit = {}) {
  const { keep, delete: drop, rotate } = edit || {};
  let turn = 0,
    turned = null;
  if (rotate != null) {
    turn = Number(rotate.degrees);
    if (![90, 180, 270].includes(turn)) return { bad: 'rotate degrees must be 90, 180 or 270' };
    if (Array.isArray(rotate.pages)) turned = pageSet(rotate.pages, count);
  }
  const kept = Array.isArray(keep) ? pageSet(keep, count) : null,
    gone = pageSet(drop, count),
    pages = [];
  for (let n = 1; n <= count; n++) {
    if ((kept && !kept.has(n)) || gone.has(n)) continue;
    pages.push({ n, turn: turned && !turned.has(n) ? 0 : turn });
  }
  if (!pages.length) return { bad: 'no pages left' };
  return { pages };
}

// a bullet a paragraph starts with, as a PDF draws it (it is a character like any other)
const BULLET = /^[•●◦▪■□▸►‣⁃–—*·-]\s+/;

/** A page's paragraphs ({ text, size } each, in reading order, as paragraphs.js finds them) as Markdown: one paragraph
 *  each, a bullet as a list item, and a short paragraph set clearly larger than most of the page's words as a heading
 *  (`#` from 1.6 times their size, `##` from 1.25). A page without words is ''. */
export function pageMarkdown(blocks) {
  const paras = (blocks || [])
    .map((k) => ({ text: String(k.text || '').trim(), size: +k.size || 0 }))
    .filter((k) => k.text);
  if (!paras.length) return '';
  // the size most of the page's characters are set in
  const chars = new Map();
  for (const k of paras) {
    const s = Math.round(k.size * 2) / 2;
    chars.set(s, (chars.get(s) || 0) + k.text.length);
  }
  let body = 0,
    most = -1;
  for (const [s, n] of chars)
    if (n > most || (n === most && s < body)) {
      body = s;
      most = n;
    }
  return paras
    .map(({ text, size }) => {
      if (BULLET.test(text)) return '- ' + text.replace(BULLET, '');
      if (body && text.length <= 200 && size >= body * 1.25) return (size >= body * 1.6 ? '# ' : '## ') + text;
      return text;
    })
    .join('\n\n');
}

/** The outline as main.js's readOutline gives it ([{ title, n, depth }], depth first, an entry's own entries after it
 *  one level deeper) as a tree: [{ title, page, children? }]. */
export function outlineTree(flat) {
  const top = [],
    stack = [];
  for (const it of flat || []) {
    const node = { title: String(it.title || ''), page: it.n };
    while (stack.length && stack[stack.length - 1].depth >= it.depth) stack.pop();
    const parent = stack[stack.length - 1];
    if (parent) (parent.node.children || (parent.node.children = [])).push(node);
    else top.push(node);
    stack.push({ depth: it.depth, node });
  }
  return top;
}

/** A form's fields, one row per widget ({ name, type, value? }; a radio button gives its value only when it is the one
 *  chosen), as one entry per field name in the order first met, with the first value a widget of it has. */
export function fieldsOf(rows) {
  const out = new Map();
  for (const r of rows || []) {
    if (!r || !r.name) continue;
    const has = r.value !== undefined && r.value !== null;
    const was = out.get(r.name);
    if (!was) {
      const f = { name: r.name, type: r.type };
      if (has) f.value = r.value;
      out.set(r.name, f);
    } else if (has && was.value === undefined) was.value = r.value;
  }
  return [...out.values()];
}
