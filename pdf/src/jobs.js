// What the `dotany` command's jobs on a PDF work out without a window (main.js's cfg.job runs them): which pages a page
// edit leaves and how far each turns, a page's paragraphs as Markdown, the outline as a tree, the form's fields one per
// name, and for an edit: a paragraph's text with words replaced, the value a field takes, where added pages go. Nothing
// here reads the file or draws.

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

// ---------- the edit job: a file changed the way a person changes it in the window ----------

/** How many times `needle` stands in `hay`, counted without overlap from the start (as a replace takes them). */
export function countIn(hay, needle) {
  if (!needle) return 0;
  let n = 0;
  for (let at = hay.indexOf(needle); at >= 0; at = hay.indexOf(needle, at + needle.length)) n++;
  return n;
}

/** A paragraph's text with each of `list` ([{ find, with }], in order, each on the text the ones before it left)
 *  replaced wherever it stands. Answers { text, found: [n], changed: [n] }, one count per entry: how often its `find`
 *  stood there, and how often that changed something (none when `with` is `find` itself). */
export function replaceIn(text, list) {
  const found = [],
    changed = [];
  for (const r of list || []) {
    const find = String(r?.find ?? ''),
      put = String(r?.with ?? ''),
      n = countIn(text, find);
    found.push(n);
    changed.push(put === find ? 0 : n);
    if (n && put !== find) text = text.split(find).join(put);
  }
  return { text, found, changed };
}

/** What an edit job's page edit changed, for its answer: { keep, delete, rotate } (only the ones asked), counting the
 *  pages `keep` left out, the pages `delete` took that `keep` had left, and the pages turned. `pages` is pageEdit's. */
export function pageEditDone(count, edit, pages) {
  const done = {},
    left = new Set(pages.map((p) => p.n)),
    kept = Array.isArray(edit.keep) ? pageSet(edit.keep, count) : null;
  if (edit.keep != null) done.keep = kept ? count - kept.size : 0;
  if (edit.delete != null) {
    const gone = pageSet(edit.delete, count);
    done.delete = [...gone].filter((n) => !kept || kept.has(n)).filter((n) => !left.has(n)).length;
  }
  if (edit.rotate != null) done.rotate = pages.filter((p) => p.turn).length;
  return done;
}

/** Where pages added after page `after` of the file go among the pages left: `nums` is each page's number in the file
 *  as it was opened, in the order they stand now (null for one that wasn't in it). After the last page numbered `after`
 *  or less (a page taken out puts them after the one before it); 0 puts them first, null or undefined last. */
export function insertAt(nums, after) {
  if (after == null) return nums.length;
  let at = 0;
  nums.forEach((n, i) => {
    if (n != null && n <= after) at = i + 1;
  });
  return at;
}

/** The save card's file size choices that make the file smaller, by the key the save plan takes ('small', 'least');
 *  the words the card shows them by ('balanced', 'compact') are taken too. Anything else is null. */
export function compressKey(level) {
  const k = String(level ?? '')
    .trim()
    .toLowerCase();
  return { small: 'small', balanced: 'small', least: 'least', compact: 'least' }[k] || null;
}

const same = (a, b) => a.toLowerCase() === b.toLowerCase();

/** The value a form field takes when a job fills it: `f` is { name, type: 'text' | 'checkbox' | 'radio' | 'choice',
 *  readOnly?, maxLen?, on? (a checkbox's export value), values? (a radio group's buttons' values), options? ([{ value,
 *  label }] of a choice) }. A text field takes the text; a checkbox true or false (as words, or its export value for
 *  true, 'Off' for false); a radio group the value of one of its buttons; a choice one of its options, by value or by
 *  the words it shows (matched exactly first, then ignoring case). Answers { value } as the window keeps it (a
 *  checkbox's is true or false), or { bad } with the sentence saying why it can't. */
export function fillValue(f, given) {
  const name = `"${f.name}"`;
  if (f.readOnly) return { bad: `The field ${name} is read-only.` };
  const v = typeof given === 'string' ? given : given == null ? '' : String(given);
  if (f.type === 'text') {
    if (f.maxLen && [...v].length > f.maxLen) return { bad: `The field ${name} takes at most ${f.maxLen} characters.` };
    return { value: v };
  }
  if (f.type === 'checkbox') {
    const t = v.trim().toLowerCase();
    if (['true', 'yes', 'on', '1'].includes(t) || (f.on && v.trim() === f.on)) return { value: true };
    if (['false', 'no', 'off', '0', ''].includes(t)) return { value: false };
    return { bad: `The checkbox ${name} takes true or false.` };
  }
  const want = v.trim();
  if (f.type === 'radio') {
    const vals = [...new Set((f.values || []).filter((x) => x != null).map(String))];
    const hit = vals.find((x) => x === want) ?? vals.find((x) => same(x, want));
    if (hit != null) return { value: hit };
    return { bad: `The field ${name} takes one of: ${vals.join(', ')}.` };
  }
  if (f.type === 'choice') {
    const opts = (f.options || []).map((o) => ({
      value: String(o.value ?? ''),
      label: String(o.label ?? o.value ?? ''),
    }));
    const hit =
      opts.find((o) => o.value === want)
      ?? opts.find((o) => o.label === want)
      ?? opts.find((o) => same(o.value, want) || same(o.label, want));
    if (hit) return { value: hit.value };
    return { bad: `The field ${name} takes one of: ${opts.map((o) => o.label).join(', ')}.` };
  }
  return { bad: `The field ${name} can't be filled in.` };
}
