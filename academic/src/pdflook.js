// ---------- what the typeset pages show of their layout ----------
// A class of its own (a school's thesis class) sets its margins, running heads, page numbers and headings inside,
// where reading the source can't reach them. The typeset pages show them all, so the Word copy takes them from there:
// pdf.js reads the words and where they sit, SyncTeX the text block, and the page's drawing the lines under a head.
// Lengths are in PDF points, y from the top of the page unless said otherwise.

const ROMAN = /^[ivxlc]+$/,
  UPPER_ROMAN = /^[IVXLC]+$/;
const squash = (t) => t.replace(/\s+/g, '');

/** The words on a page as lines: { y (baseline from the top), x0, x1, size, text, items }. */
async function linesOf(page, h) {
  const byLine = new Map();
  for (const it of (await page.getTextContent()).items) {
    if (!it.str || !it.str.trim()) continue;
    const size = Math.round(Math.hypot(it.transform[2], it.transform[3]) * 2) / 2,
      x = it.transform[4],
      y = h - it.transform[5];
    // superscripts (a citation, a footnote mark) sit a little above their line: they belong to it
    const key = [...byLine.keys()].find((k) => Math.abs(k - y) < size * 0.4) ?? y;
    const l = byLine.get(key) || { y: key, x0: x, x1: x + it.width, size, items: [] };
    l.x0 = Math.min(l.x0, x);
    l.x1 = Math.max(l.x1, x + it.width);
    l.size = Math.max(l.size, size);
    l.items.push({ x, x1: x + it.width, str: it.str, size });
    byLine.set(key, l);
  }
  const lines = [...byLine.values()];
  // the words of a line, a space where the gap between two pieces is a word space's
  for (const l of lines) {
    l.items.sort((a, b) => a.x - b.x);
    l.text = l.items.reduce(
      (t, it, k) => t + (k && it.x - l.items[k - 1].x1 > it.size * 0.15 && !/\s$/.test(t) ? ' ' : '') + it.str,
      ''
    );
  }
  return lines.sort((a, b) => a.y - b.y);
}

/** Horizontal lines the page draws (strokes or thin filled boxes): { y, x0, x1 }, y from the top. */
async function rulesOf(page, h, OPS) {
  if (!OPS) return [];
  const list = await page.getOperatorList(),
    out = [];
  let m = [1, 0, 0, 1, 0, 0];
  const stack = [];
  const mul = (a, b) => [
    a[0] * b[0] + a[1] * b[2],
    a[0] * b[1] + a[1] * b[3],
    a[2] * b[0] + a[3] * b[2],
    a[2] * b[1] + a[3] * b[3],
    a[4] * b[0] + a[5] * b[2] + b[4],
    a[4] * b[1] + a[5] * b[3] + b[5],
  ];
  const at = (x, y) => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
  for (let i = 0; i < list.fnArray.length; i++) {
    const fn = list.fnArray[i],
      args = list.argsArray[i];
    if (fn === OPS.save) stack.push(m);
    else if (fn === OPS.restore) m = stack.pop() || [1, 0, 0, 1, 0, 0];
    else if (fn === OPS.transform) m = mul(args, m);
    else if (fn === OPS.constructPath) {
      // the path's extent, as pdf.js works it out: [minX, minY, maxX, maxY] before the transform
      const box = args[args.length - 1];
      if (!box || box.length < 4) continue;
      const [x0, y0] = at(box[0], box[1]),
        [x1, y1] = at(box[2], box[3]);
      if (Math.abs(y1 - y0) < 1.5 && Math.abs(x1 - x0) > 20)
        out.push({ y: h - (y0 + y1) / 2, x0: Math.min(x0, x1), x1: Math.max(x0, x1) });
    }
  }
  return out;
}

/** The text block's margins from SyncTeX: the box most pages share, the smallest that still spans most of a page. */
function blockOf(sync, w, h) {
  const seen = new Map();
  for (const pg of (sync && sync.pages) || []) {
    const big = pg.recs.filter((r) => r.kind === '[' && r.w > w * 0.4 && r.h > h * 0.4 && r.y - r.h > 1);
    const box = big.sort((a, b) => a.w * a.h - b.w * b.h)[0];
    if (!box) continue;
    const key = [box.x, box.y - box.h, box.w, box.h].map(Math.round).join(',');
    seen.set(key, (seen.get(key) || 0) + 1);
  }
  const best = [...seen].sort((a, b) => b[1] - a[1])[0];
  if (!best) return null;
  const [x, y, bw, bh] = best[0].split(',').map(Number);
  return { left: x, right: w - x - bw, top: y, bottom: h - y - bh };
}

const mostOf = (vals) => {
  const n = new Map();
  for (const v of vals) if (v != null) n.set(v, (n.get(v) || 0) + 1);
  return [...n].sort((a, b) => b[1] - a[1])[0] || null;
};

/**
 * The layout the typeset pages show: { w, h, size, margins, head, foot, headRule, footRule, frontNumbering,
 * headings }. `size` is the body's font size (the size most words are set in). `margins` are in twips. `head` and
 * `foot` are { l, c, r } (on odd pages, with `headEven` and `footEven` where even pages differ) as a running head is written in LaTeX: \thepage for the page number, \leftmark for the
 * chapter's title, \rightmark for the section's, or the words themselves. `headings` gives, for each kind of heading
 * TeX numbered (chapter, section …), its size and whether it is centred. `refs` is the list of references as set,
 * one string per item, without its number. `toc` is the contents the .aux recorded
 * ({ kind, num, title }), `sync` the read SyncTeX, `OPS` pdf.js's operator codes.
 */
export async function lookOf(pdf, { sync = null, toc = [], OPS = null } = {}) {
  const first = await pdf.getPage(1),
    [, , w, h] = first.view;
  const pages = [];
  for (let i = 1; i <= Math.min(pdf.numPages, 40); i++) {
    const page = i === 1 ? first : await pdf.getPage(i);
    pages.push({ lines: await linesOf(page, h), page });
  }
  const sizes = new Map();
  for (const p of pages)
    for (const l of p.lines) for (const it of l.items) sizes.set(it.size, (sizes.get(it.size) || 0) + it.str.length);
  if (!sizes.size) return { w, h };
  const size = [...sizes].sort((a, b) => b[1] - a[1])[0][0];
  const tw = (pt) => Math.round(pt * 20);

  // the text block: SyncTeX's box, or where most lines of body text start and end
  let block = blockOf(sync, w, h);
  if (!block) {
    const body = pages.flatMap((p) => p.lines).filter((l) => l.size === size && !/^[\divxlcIVXLC\s–—-]+$/.test(l.text));
    const left = mostOf(body.map((l) => Math.round(l.x0))),
      right = mostOf(body.map((l) => Math.round(l.x1)));
    if (!left || !right || left[1] < 3 || right[1] < 3 || right[0] - left[0] < w / 3) return { w, h, size };
    block = {
      left: left[0],
      right: w - right[0],
      top: Math.max(36, Math.min(...body.map((l) => l.y)) - size),
      bottom: Math.max(36, h - Math.max(...body.map((l) => l.y))),
    };
  }
  const out = {
    w,
    h,
    size,
    margins: { left: tw(block.left), right: tw(block.right), top: tw(block.top), bottom: tw(block.bottom) },
  };
  const bl = block.left,
    br = w - block.right,
    mid = (bl + br) / 2;
  const where = (x0, x1, sz) =>
    Math.abs((x0 + x1) / 2 - mid) < (br - bl) * 0.06 ? 'c' : x0 - bl < sz * 1.5 ? 'l' : br - x1 < sz * 1.5 ? 'r' : 'c';

  // the running head and foot: the words above and below the block, in up to three places, read on each page
  const chapters = toc
    .filter((e) => e.num && e.kind === toc.find((t) => t.num)?.kind)
    .map((e) => squash(e.num + e.title));
  const sections = toc
    .filter((e) => e.num && !chapters.includes(squash(e.num + e.title)))
    .map((e) => squash(e.num + e.title));
  const meaning = (text) => {
    const t = squash(text);
    if (/^\d+$/.test(t) || ROMAN.test(t) || UPPER_ROMAN.test(t)) return '\\thepage';
    if (chapters.some((c) => c === t || c.endsWith(t))) return '\\leftmark';
    if (sections.some((c) => c === t)) return '\\rightmark';
    return text.trim().replace(/[\\{}$&#%_^~]/g, '');
  };
  const sides = (lines) => {
    const out = {};
    for (const l of lines) {
      // words close together are one piece; a wide gap starts another
      let run = null;
      for (const it of l.items) {
        if (run && it.x - run.x1 < l.size * 2) {
          run.x1 = it.x1;
          run.text += it.str;
          continue;
        }
        if (run) (out[where(run.x0, run.x1, l.size)] ||= []).push(run.text);
        run = { x0: it.x, x1: it.x1, text: it.str };
      }
      if (run) (out[where(run.x0, run.x1, l.size)] ||= []).push(run.text);
    }
    return out;
  };
  const regular = [],
    numbers = [];
  for (const p of pages) {
    const above = p.lines.filter((l) => l.y < block.top - 1),
      below = p.lines.filter((l) => l.y > h - block.bottom + size * 0.6);
    const hs = sides(above),
      fs = sides(below);
    const num = [...Object.values(hs), ...Object.values(fs)]
      .flat()
      .map(squash)
      .find((t) => /^\d+$/.test(t) || ROMAN.test(t) || UPPER_ROMAN.test(t));
    if (!num) continue;
    const kind = /^\d+$/.test(num) ? 'decimal' : UPPER_ROMAN.test(num) ? 'upperRoman' : 'lowerRoman';
    numbers.push(kind);
    if (kind !== 'decimal') continue;
    // the body's pages say what the running head is; lines drawn between it and the block are its rule
    const rules = await rulesOf(p.page, h, OPS).catch(() => []);
    const wide = (r) => r.x1 - r.x0 > (br - bl) * 0.6;
    regular.push({
      odd: +num % 2 === 1,
      head: {
        ...hs,
        rule:
          above.length > 0 && rules.some((r) => wide(r) && r.y < block.top && r.y > Math.max(...above.map((l) => l.y))),
      },
      foot: {
        ...fs,
        rule:
          below.length > 0
          && rules.some(
            (r) => wide(r) && r.y > h - block.bottom && r.y < Math.min(...below.map((l) => l.y)) - size * 0.5
          ),
      },
      headed: above.length > 0,
    });
  }
  // a chapter's first page often has a plainer style of its own; the pages with a head show the regular one
  const shown = regular.some((p) => p.headed) ? regular.filter((p) => p.headed) : regular;
  const settle = (list) => {
    if (!list.length) return null;
    const side = { l: '', c: '', r: '' };
    for (const k of 'lcr') {
      const m = mostOf(list.map((s) => (s[k] ? s[k].map(meaning).join(' ') : '')));
      side[k] = m ? m[0] : '';
    }
    return { side, rule: (mostOf(list.map((s) => s.rule)) || [false])[0] };
  };
  const none = { l: '', c: '', r: '' };
  const hd = settle(shown.map((p) => p.head)),
    ft = settle(shown.map((p) => p.foot));
  if (hd || ft) {
    out.head = hd ? hd.side : none;
    out.headRule = !!hd?.rule;
    out.foot = ft ? ft.side : none;
    out.footRule = !!ft?.rule;
    // a two-sided class sets its even pages' head apart (the thesis's name there, the chapter's on odd pages)
    const odd = shown.filter((p) => p.odd),
      even = shown.filter((p) => !p.odd);
    const ho = settle(odd.map((p) => p.head)),
      he = settle(even.map((p) => p.head));
    const fo = settle(odd.map((p) => p.foot)),
      fe = settle(even.map((p) => p.foot));
    const same = (a, b) => JSON.stringify(a?.side || none) === JSON.stringify(b?.side || none);
    if (odd.length && even.length && (!same(ho, he) || !same(fo, fe))) {
      out.head = ho ? ho.side : none;
      out.foot = fo ? fo.side : none;
      out.headEven = he ? he.side : none;
      out.footEven = fe ? fe.side : none;
    }
  }
  const front = numbers.find((k) => k !== 'decimal');
  if (front) out.frontNumbering = front;

  // headings: each numbered one found where it is set (not in the contents, which ends its line with a page number)
  const headings = {};
  for (const e of toc) {
    if (!e.num || headings[e.kind]) continue;
    const want = squash(e.num + e.title);
    for (const p of pages) {
      const l = p.lines.find((x) => squash(x.text) === want && x.y > block.top - 2);
      if (l) {
        headings[e.kind] = { size: l.size, align: where(l.x0, l.x1, l.size) === 'c' ? 'center' : 'left' };
        break;
      }
    }
  }
  out.headings = headings;

  // the list of references as the pages set it, item by item, for a .bbl that holds only the entries' fields
  // (biblatex's): from the heading over it to the end of the list
  const refs = [];
  let inList = false,
    item = null;
  // a line ending in a hyphen goes on without a space: the hyphen is TeX's own before a small letter, the word's own
  // otherwise
  const join = (a, b) =>
    /-$/.test(a)
      ? (/^[a-z]/.test(b) ? a.slice(0, -1) : a) + b
      : /[\p{Script=Han}，。；：]$/u.test(a) && /^[\p{Script=Han}]/u.test(b)
        ? a + b
        : a + ' ' + b;
  for (const p of pages) {
    for (const l of p.lines) {
      if (l.y < block.top - 1 || l.y > h - block.bottom + size * 0.6) continue;
      const t = squash(l.text);
      if (!inList) {
        inList = /^(参考文献|参考资料|References|Bibliography|REFERENCES|BIBLIOGRAPHY)$/.test(t) && l.size >= size;
        continue;
      }
      if (l.size > size * 1.15) {
        inList = false;
        break;
      }
      const start = /^\s*\[(\d+)\]\s*/.exec(l.text);
      if (start) {
        item = l.text.slice(start[0].length).trim();
        refs.push(item);
      } else if (refs.length) refs[refs.length - 1] = join(refs[refs.length - 1], l.text.trim());
    }
    if (refs.length && !inList) break;
  }
  if (refs.length) out.refs = refs;
  // footnotes numbered with circled figures (①, as Chinese thesis classes set them): a footnote line, smaller than the
  // body text, that starts with one
  if (pages.some((p) => p.lines.some((l) => l.size < size && /^[\u2460-\u2473]/.test(l.text.trim()))))
    out.noteMarks = 'circle';
  return out;
}
