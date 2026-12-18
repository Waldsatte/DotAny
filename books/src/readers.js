// Turning files into books. A text book is chapters of clean HTML; a page book (comics, scans) is a list of pictures.
// The Rust side has already refused a locked book; the checks here are a second look. A chapter with no title of its own
// gets one from the page, in the window's language: `auto` says which kind ('part' for a long text cut in pieces,
// 'start' for what comes before the first chapter).
import { unzipSync, strFromU8 } from 'fflate';
import { Palm, header, kf8At, readKf8, readMobi6 } from './kindle.js';
import { lookOf, declarations, markOf, writingValue, spineDirection, comicRtl, pictureSize } from './direction.js';

// Every hexadecimal number here with a capital letter in it is marked prettier-ignore, so Prettier leaves it as it is
// written. Prettier would write it in small letters: the same number, but esbuild picks the minifier's short names by
// how often each letter occurs in the source, and with these numbers in small letters the built page's names come out
// differently. Marked, the build is the same bytes whether or not the code is formatted.

export class Refused extends Error {
  constructor(kind) {
    super(kind);
    this.kind = kind;
  }
}

// ---------- a zip's own sizes are only what it says ----------
// fflate makes each entry's buffer at the size the zip declares, before inflating it. Deflate can't shrink anything
// more than about 1032 to 1, so an entry claiming more than that over what it really takes in the file is a lie; and
// the whole book may unpack to at most 8 times its file (256 MB for any small one, never over 2 GB). Past either, the
// book isn't opened, rather than the window running out of memory.
const DEFLATE_MOST = 1032;
export function unzipBounded(bytes) {
  const limit = Math.min(2 ** 31, Math.max(256 * 2 ** 20, bytes.length * 8));
  let total = 0;
  return unzipSync(bytes, {
    filter: (f) => {
      const honest = f.compression === 0 ? f.originalSize <= f.size : f.originalSize <= f.size * DEFLATE_MOST + 1024;
      total += f.originalSize;
      if (!honest || total > limit) throw new Error('too large');
      return true;
    },
  });
}
const parseXml = (s) => new DOMParser().parseFromString(s, 'application/xml');
// XHTML may close any tag with a slash; the HTML parser would otherwise swallow what follows
const parseHtml = (s) =>
  new DOMParser().parseFromString(
    s.replace(/<(a|div|span|p|title|script|style|h[1-6]|i|b|em|td)(\s[^<>]*)?\/>/gi, '<$1$2></$1>'),
    'text/html'
  );
const esc = (s) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const natural = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' }).compare;
const plainLen = (h) => h.replace(/<[^>]+>/g, '').replace(/&nbsp;|\s/g, '').length;

export function decodeText(buf) {
  const b = new Uint8Array(buf);
  if (b[0] === /* prettier-ignore */ 0xFF && b[1] === /* prettier-ignore */ 0xFE)
    return new TextDecoder('utf-16le').decode(b);
  if (b[0] === /* prettier-ignore */ 0xFE && b[1] === /* prettier-ignore */ 0xFF)
    return new TextDecoder('utf-16be').decode(b);
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(b);
  } catch {
    return new TextDecoder('gb18030').decode(b);
  }
}

// ---------- only plain reading content survives: no scripts, no styles, nothing that reaches out ----------
const KEEP = new Set(
  'p div h1 h2 h3 h4 h5 h6 em i strong b u s sub sup br hr blockquote ul ol li img a table thead tbody tr td th pre code ruby rt rp figure figcaption section article aside span cite small dl dt dd center'.split(
    ' '
  )
);
// where a mark of the book's own (set across, upright, emphasis) is looked for
const INLINE = new Set('span em i b strong u s sub sup small cite code'.split(' '));
const DROP = new Set(
  'script style link meta iframe object embed audio video svg math form input button nav head title'.split(' ')
);
function clean(node, ctx) {
  const out = [];
  for (const n of node.childNodes) {
    if (n.nodeType === 3) {
      out.push(esc(n.nodeValue));
      continue;
    }
    if (n.nodeType !== 1) continue;
    const tag = n.localName.toLowerCase();
    if (tag === 'svg') {
      const im = n.querySelector('image'),
        s = im && ctx.image && ctx.image(im);
      if (s) out.push(`<img src="${esc(s)}" alt="">`);
      continue;
    }
    if (DROP.has(tag)) continue;
    const inner = () => clean(n, ctx);
    if (!KEEP.has(tag)) {
      out.push(inner());
      continue;
    }
    if (tag === 'img') {
      const src = ctx.image && ctx.image(n);
      if (src) out.push(`<img src="${esc(src)}" alt="${esc(n.getAttribute('alt') || '')}">`);
      continue;
    }
    if (tag === 'br' || tag === 'hr') {
      out.push(`<${tag}>`);
      continue;
    }
    const id = n.getAttribute('id');
    // characters the book's style marks for vertical setting (direction.js markOf): kept as a class
    const mark = ctx.mark && INLINE.has(tag) ? ctx.mark(n) : '';
    const attr = (id ? ` id="${esc(id)}"` : '') + (mark ? ` class="${mark}"` : '');
    if (tag === 'a') {
      const note = ctx.note && ctx.note(n);
      out.push(
        note ? `<a class="noteref" data-note="${esc(note)}" href="#">${inner()}</a>` : `<span${attr}>${inner()}</span>`
      );
      continue;
    }
    const t = tag === 'center' ? 'p' : tag;
    out.push(`<${t}${attr}>${inner()}</${t}>`);
  }
  return out.join('');
}
// every picture is a blob: address, kept with the book being read and let go when that book closes
let urls = new Set();
const imageUrl = (bytes, type) => {
  const u = URL.createObjectURL(new Blob([bytes], type ? { type } : {}));
  urls.add(u);
  return u;
};
/** Call before reading a file: the pictures made from here on are the new book's, and this returns their list. */
export function newImages() {
  urls = new Set();
  return urls;
}
export function releaseImages(list) {
  list.forEach((u) => URL.revokeObjectURL(u));
  list.clear();
}
const MIME = {
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  gif: 'image/gif',
  webp: 'image/webp',
  svg: 'image/svg+xml',
  bmp: 'image/bmp',
};

// ---------- EPUB ----------
const resolve = (base, rel) => {
  const parts = (base.replace(/[^/]*$/, '') + decodeURI(rel.split('#')[0])).split('/'),
    out = [];
  for (const p of parts) {
    if (p === '..') out.pop();
    else if (p && p !== '.') out.push(p);
  }
  return out.join('/');
};
export async function readEpub(buf) {
  const zip = unzipBounded(new Uint8Array(buf));
  if (zip['META-INF/rights.xml'] || zip['META-INF/license.lcpl']) throw new Refused('drm');
  // obfuscating fonts is allowed; encrypting anything else means the book is locked
  if (zip['META-INF/encryption.xml']) {
    const algos = [...parseXml(strFromU8(zip['META-INF/encryption.xml'])).querySelectorAll('EncryptionMethod')].map(
      (e) => e.getAttribute('Algorithm') || ''
    );
    if (algos.some((a) => !/obfuscation|ns\.adobe\.com\/pdf\/enc#RC/.test(a))) throw new Refused('drm');
  }
  const opfPath = parseXml(strFromU8(zip['META-INF/container.xml']))
    .querySelector('rootfile')
    .getAttribute('full-path');
  const opfText = strFromU8(zip[opfPath]),
    opf = parseXml(opfText);
  const items = new Map([...opf.querySelectorAll('manifest > item')].map((i) => [i.getAttribute('id'), i]));
  const text = (sel) => (opf.getElementsByTagName(sel)[0] || {}).textContent;
  const spine = [...opf.querySelectorAll('spine > itemref')].map((r) =>
    resolve(opfPath, items.get(r.getAttribute('idref')).getAttribute('href'))
  );
  // the table of contents: EPUB 3's nav, or the older NCX
  const toc = [];
  const addToc = (href, label, base, depth) => toc.push({ path: resolve(base, href), title: label, depth });
  const navItem = [...items.values()].find((i) => /\bnav\b/.test(i.getAttribute('properties') || ''));
  const ncxItem = [...items.values()].find((i) => i.getAttribute('media-type') === 'application/x-dtbncx+xml');
  if (navItem) {
    const p = resolve(opfPath, navItem.getAttribute('href')),
      doc = parseHtml(strFromU8(zip[p]));
    const nav =
      [...doc.querySelectorAll('nav')].find((n) =>
        /toc/.test(n.getAttribute('epub:type') || n.getAttribute('type') || '')
      ) || doc.querySelector('nav');
    if (nav)
      for (const a of nav.querySelectorAll('a[href]')) {
        let d = 0;
        for (let e = a.parentElement; e && e !== nav; e = e.parentElement) if (e.localName === 'ol') d++;
        addToc(a.getAttribute('href'), a.textContent.trim(), p, d - 1);
      }
  } else if (ncxItem) {
    const p = resolve(opfPath, ncxItem.getAttribute('href')),
      doc = parseXml(strFromU8(zip[p]));
    for (const np of doc.querySelectorAll('navPoint')) {
      let d = 0;
      for (let e = np.parentElement; e; e = e.parentElement) if (e.localName === 'navPoint') d++;
      addToc(np.querySelector('content').getAttribute('src'), np.querySelector('navLabel').textContent.trim(), p, d);
    }
  }
  const docs = spine.filter((p) => zip[p]).map((p) => [p, parseHtml(strFromU8(zip[p]))]);
  const picture = (path, n) => {
    const raw = n.getAttribute('src') || n.getAttribute('xlink:href') || n.getAttribute('href');
    if (!raw || /^[a-z]+:/i.test(raw)) return null;
    const p = resolve(path, raw),
      b = zip[p];
    return b ? imageUrl(b, MIME[p.split('.').pop().toLowerCase()]) : null;
  };
  // its style sheets are read for the direction of its text, never applied
  const css = [...items.values()]
    .filter((i) => i.getAttribute('media-type') === 'text/css')
    .map((i) => zip[resolve(opfPath, i.getAttribute('href') || '')])
    .filter(Boolean)
    .map((b) => strFromU8(b));
  return textBook(
    docs,
    toc,
    picture,
    {
      title: text('dc:title') || '',
      author: text('dc:creator') || '',
      // the book's own language tag (en, zh-CN, …), when its package says it
      language: (text('dc:language') || '').trim(),
    },
    { css, rtl: spineDirection(opfText) === 'rtl' }
  );
}

// A book of XHTML files in reading order (EPUB's spine, KF8's parts): `docs` is [path, document] pairs, `toc` its
// contents as { path, title, depth }, and `picture(path, node)` a picture's address. The notes are taken out to be shown
// where they are called, and a file with nothing to read in it is left out.
// `style` is what the book says about its direction: `css`, its style sheets' text; `rtl`, pages that turn right to left;
// `vertical`, set when the book's metadata says it outright (Kindle's).
function textBook(docs, toc, picture, meta, style = {}) {
  const way = directionOf(docs, style);
  const titles = new Map();
  for (const t of toc) if (!titles.has(t.path)) titles.set(t.path, t.title);
  // footnotes: read every target first so a click can show it where you are
  const notes = {},
    noteTargets = new Map();
  for (const [p, doc] of docs)
    for (const a of doc.querySelectorAll('a[href]')) {
      const href = a.getAttribute('href');
      if (/^[a-z]+:/i.test(href) || !href.includes('#')) continue;
      const isNote =
        /noteref/.test(a.getAttribute('epub:type') || '')
        || a.closest('sup')
        || /^\[?[\d*†]+\]?$/.test(a.textContent.trim());
      if (isNote) noteTargets.set(a, [href.startsWith('#') ? p : resolve(p, href), href.split('#')[1]]);
    }
  const byPath = new Map(docs);
  const removeLater = new Set();
  for (const [a, [path, id]] of noteTargets) {
    const doc = byPath.get(path),
      t = doc && doc.getElementById(id);
    if (!t) continue;
    const box = t.closest('aside, li, p, div') || t;
    const key = path + '#' + id;
    notes[key] = clean(box, { image: () => null });
    a.setAttribute('data-note-key', key);
    if (box.localName === 'aside') removeLater.add(box);
  }
  removeLater.forEach((b) => b.remove());
  const chapters = docs
    .map(([path, doc]) => {
      const image = (n) => picture(path, n);
      const html = clean(doc.body, { image, note: (a) => a.getAttribute('data-note-key'), mark: way.mark });
      const head = doc.querySelector('h1, h2, h3');
      return { path, title: titles.get(path) || (head && head.textContent.trim()) || '', html, len: plainLen(html) };
    })
    .filter((c) => c.len > 0 || /<img/.test(c.html));
  const index = new Map(chapters.map((c, i) => [c.path, i]));
  const list = toc
    .filter((t) => index.has(t.path))
    .map((t) => ({ title: t.title, ch: index.get(t.path), depth: t.depth || 0 }));
  return {
    type: 'text',
    ...meta,
    chapters,
    toc: list.length ? list : chapters.map((c, i) => ({ title: c.title, ch: i, depth: 0 })),
    notes,
    // vertical: most of its text is set vertically; rtl: its pages turn right to left; marked: it marks its own
    // numbers set across (so none are added)
    way: { vertical: way.vertical, rtl: !!style.rtl, marked: way.marked() },
  };
}

// ---------- which way the text runs: the book's own style, as it falls on each file's outer elements ----------
const matchesAny = (n, list) => {
  let hit = '';
  for (const r of list)
    try {
      if (n.matches(r.selector)) hit = r.way || r.mark;
    } catch {
      /* a selector the window doesn't know matches nothing */
    }
  return hit;
};
function directionOf(docs, style) {
  const look = lookOf(
    (style.css || [])
      .concat(docs.flatMap(([, d]) => [...d.querySelectorAll('style')].map((s) => s.textContent)))
      .join('\n')
  );
  // a file is vertical when its html, its body, or a lone wrapper inside it says so; the innermost that says wins
  let v = 0,
    all = 0;
  for (const [, doc] of docs) {
    const chain = [doc.documentElement, doc.body];
    for (let e = doc.body; e && e.children.length === 1 && chain.length < 5; ) chain.push((e = e.children[0]));
    let way = '';
    for (const e of chain) {
      if (!e) continue;
      const own = writingValue(
        Object.entries(declarations(e.getAttribute('style'))).find(([k]) => /writing-mode$/.test(k))?.[1] || ''
      );
      way = own || matchesAny(e, look.writing) || way;
    }
    const len = ((doc.body && doc.body.textContent) || '').replace(/\s/g, '').length + 1;
    all += len;
    if (way === 'v') v += len;
  }
  let marked = false;
  return {
    vertical: style.vertical ?? v * 2 > all,
    marked: () => marked,
    mark: (n) => {
      const own = n.hasAttribute('style') ? markOf(declarations(n.getAttribute('style'))) : '';
      const m = own || (look.marks.length ? matchesAny(n, look.marks) : '');
      if (m === 'tcy') marked = true;
      return m;
    },
  };
}

// ---------- plain text: chapters are found, not assumed ----------
const CHAPTER =
  /^\s*(第\s*[0-9一二三四五六七八九十百千万零〇两]+\s*[章节回卷集部篇].{0,40}|序[章言]?|楔子|引子|前言|后记|尾声|番外.{0,30}|chapter\s+[\divxlc]+\b.{0,50})\s*$/i;
export function readTxt(text, name) {
  const lines = text.split(/\r\n|\r|\n/);
  const chapters = [];
  let cur = { title: '', out: [] };
  const push = () => {
    if (cur.title || cur.out.length) chapters.push(cur);
  };
  for (const raw of lines) {
    const line = raw.replace(/^[\s　]+|\s+$/g, '');
    if (!line) continue;
    if (CHAPTER.test(line)) {
      push();
      cur = { title: line, out: [] };
      continue;
    }
    cur.out.push(line);
  }
  push();
  // a title line or two above the first chapter is not a chapter of its own
  const base = name.replace(/\.[^.]+$/, '');
  if (chapters.length > 1 && !chapters[0].title && chapters[0].out.join('').length < 80) {
    const [front] = chapters.splice(0, 1);
    chapters[0].front = front.out.filter((l) => l !== base);
  }
  // very long text without chapters is cut so a page never has to hold a whole book
  const made = [];
  for (const c of chapters) {
    for (let i = 0, part = 0; i < c.out.length || !part; i += 400, part++) {
      const body = c.out
        .slice(i, i + 400)
        .map((l) => `<p>${esc(l)}</p>`)
        .join('');
      const front = !part && c.front ? c.front.map((l) => `<p>${esc(l)}</p>`).join('') : '';
      made.push({
        title: c.title,
        auto: c.title ? null : chapters.length === 1 ? 'part' : 'start',
        n: part + 1,
        html: front + (c.title && !part ? `<h2>${esc(c.title)}</h2>` : '') + body,
      });
    }
  }
  const out = made.map((c) => ({ ...c, len: plainLen(c.html) }));
  return {
    type: 'text',
    title: name.replace(/\.[^.]+$/, ''),
    author: '',
    chapters: out,
    // a chapter cut in pieces is one row of the contents, at its start; only a text with no chapters at all lists its
    // parts, which are named by number
    toc: out
      .map((c, i) => ({ title: c.title, ch: i, depth: 0, first: c.n === 1 || c.auto === 'part' }))
      .filter((t) => t.first)
      .map(({ title, ch, depth }) => ({ title, ch, depth })),
    notes: {},
  };
}

// ---------- FB2: one XML file, or the same inside a zip ----------
export function readFb2(buf) {
  let bytes = new Uint8Array(buf);
  if (bytes[0] === 0x50 && bytes[1] === /* prettier-ignore */ 0x4B) {
    const z = unzipBounded(bytes);
    const f = Object.keys(z).find((k) => /\.fb2$/i.test(k));
    if (!f) throw new Error('no fb2');
    bytes = z[f];
  }
  const head = new TextDecoder('latin1').decode(bytes.subarray(0, 200));
  const label = (head.match(/encoding=["']([^"']+)/i) || [])[1] || 'utf-8';
  const doc = parseXml(new TextDecoder(label).decode(bytes));
  if (doc.querySelector('parsererror')) throw new Error('bad xml');
  const bin = new Map([...doc.getElementsByTagName('binary')].map((b) => [b.getAttribute('id'), b]));
  const image = (n) => {
    const id = (
        n.getAttribute('l:href')
        || n.getAttributeNS('http://www.w3.org/1999/xlink', 'href')
        || n.getAttribute('href')
        || ''
      ).replace(/^#/, ''),
      b = bin.get(id);
    if (!b) return null;
    return imageUrl(
      Uint8Array.from(atob(b.textContent.replace(/\s/g, '')), (c) => c.charCodeAt(0)),
      b.getAttribute('content-type')
    );
  };
  const notes = {};
  const conv = (el) =>
    [...el.childNodes]
      .map((n) => {
        if (n.nodeType === 3) return esc(n.nodeValue);
        if (n.nodeType !== 1) return '';
        const t = n.localName,
          kids = () => conv(n);
        switch (t) {
          case 'p':
            return `<p>${kids()}</p>`;
          case 'emphasis':
            return `<em>${kids()}</em>`;
          case 'strong':
            return `<strong>${kids()}</strong>`;
          case 'sup':
            return `<sup>${kids()}</sup>`;
          case 'sub':
            return `<sub>${kids()}</sub>`;
          case 'strikethrough':
            return `<s>${kids()}</s>`;
          case 'code':
            return `<code>${kids()}</code>`;
          case 'empty-line':
            return '<p class="gap">&nbsp;</p>';
          case 'subtitle':
            return `<h3>${kids()}</h3>`;
          case 'epigraph':
          case 'cite':
            return `<blockquote>${kids()}</blockquote>`;
          case 'poem':
          case 'stanza':
            return `<blockquote class="verse">${kids()}</blockquote>`;
          case 'v':
            return `<p>${kids()}</p>`;
          case 'text-author':
            return `<p class="by">${kids()}</p>`;
          case 'title':
            return `<h2>${esc([...n.children].map((p) => p.textContent).join(' '))}</h2>`;
          case 'image': {
            const s = image(n);
            return s ? `<img src="${esc(s)}" alt="">` : '';
          }
          case 'a': {
            const id = (
              n.getAttribute('l:href')
              || n.getAttributeNS('http://www.w3.org/1999/xlink', 'href')
              || ''
            ).replace(/^#/, '');
            return notes[id] != null
              ? `<a class="noteref" data-note="${esc(id)}" href="#">${kids()}</a>`
              : `<span>${kids()}</span>`;
          }
          default:
            return kids();
        }
      })
      .join('');
  const bodies = [...doc.getElementsByTagName('body')];
  for (const b of bodies.filter((x) => /notes|comments/.test(x.getAttribute('name') || '')))
    for (const s of b.getElementsByTagName('section')) notes[s.getAttribute('id')] = conv(s);
  const main = bodies.find((x) => !/notes|comments/.test(x.getAttribute('name') || '')) || bodies[0];
  const chapters = [];
  const walk = (node) => {
    const subs = [...node.children].filter((c) => c.localName === 'section');
    const own = node.cloneNode(true);
    [...own.children].forEach((c) => {
      if (c.localName === 'section') c.remove();
    });
    const title = [...node.children].find((c) => c.localName === 'title');
    const html = conv(own);
    if (plainLen(html) > 0 || /<img/.test(html))
      chapters.push({
        title: title
          ? [...title.children]
              .map((p) => p.textContent)
              .join(' ')
              .trim()
              .replace(/\s+/g, ' ')
          : '',
        html,
        len: plainLen(html),
      });
    subs.forEach(walk);
  };
  walk(main);
  const info = doc.getElementsByTagName('title-info')[0];
  const person = info && info.getElementsByTagName('author')[0];
  return {
    type: 'text',
    title:
      info && info.getElementsByTagName('book-title')[0] ? info.getElementsByTagName('book-title')[0].textContent : '',
    author: person ? [...person.children].map((c) => c.textContent).join(' ') : '',
    language:
      info && info.getElementsByTagName('lang')[0] ? info.getElementsByTagName('lang')[0].textContent.trim() : '',
    chapters,
    toc: chapters.map((c, i) => ({ title: c.title, ch: i, depth: 0 })),
    notes,
  };
}

// ---------- MOBI and KF8 (AZW3): PalmDB records; the lock is read from a flag and never opened ----------
// The file's own reading is in kindle.js. A file with a KF8 part (an AZW3, or a MOBI that carries both) is read from
// that part: its own files, contents and links. A joint file whose KF8 part can't be read falls back to its MOBI part.
export function readMobi(buf) {
  const palm = new Palm(buf),
    h0 = header(palm, 0);
  if (h0.lock !== 0) throw new Refused('drm');
  const at = kf8At(palm, h0);
  if (at >= 0) {
    const h = at ? header(palm, at) : h0;
    if (h.lock !== 0) throw new Refused('drm');
    if (h.mobi && h.version >= 8)
      try {
        return kf8Book(readKf8(palm, h, h0));
      } catch (e) {
        if (!at) throw e;
      }
  }
  const { html, title, author, picture } = readMobi6(palm, h0);
  const image = (n) => {
    const bytes = picture(parseInt(n.getAttribute('recindex') || '', 10));
    return bytes ? imageUrl(bytes) : null;
  };
  const pieces = html.split(/<mbp:pagebreak\s*\/?>(?:<\/mbp:pagebreak>)?/i);
  const chapters = [];
  for (const piece of pieces) {
    const doc = parseHtml(piece),
      body = clean(doc.body, { image });
    if (!plainLen(body) && !/<img/.test(body)) continue;
    const head = doc.querySelector('h1, h2, h3');
    chapters.push({ title: head ? head.textContent.trim() : '', html: body, len: plainLen(body) });
  }
  return {
    type: 'text',
    title,
    author,
    chapters,
    toc: chapters.map((c, i) => ({ title: c.title, ch: i, depth: 0 })),
    notes: {},
  };
}
// KF8's files laid out as EPUB's are: its pictures from `kindle:embed:` (or an SVG flow), each made once
function kf8Book(k) {
  const made = new Map();
  const picture = (path, n) => {
    const ref = n.getAttribute('src') || n.getAttribute('xlink:href') || n.getAttribute('href') || '';
    if (!made.has(ref)) {
      const p = k.embed(ref);
      made.set(ref, p ? imageUrl(p.bytes, p.type) : null);
    }
    return made.get(ref);
  };
  const docs = k.parts.map((p) => [p.name, parseHtml(p.html)]);
  const toc = k.toc
    .filter((t) => t.part >= 0)
    .map((t) => ({ path: k.parts[t.part].name, title: t.title, depth: t.depth }));
  // EXTH 525 and 527, when the book has them, say its writing mode and page direction outright
  return textBook(
    docs,
    toc,
    picture,
    { title: k.title, author: k.author, language: k.language },
    {
      css: k.flows.filter((f) => f.type === 'css').map((f) => f.text),
      vertical: k.writing ? writingValue(k.writing) === 'v' : undefined,
      rtl: k.direction === 'rtl' || (!k.direction && writingValue(k.writing || '') === 'v'),
    }
  );
}

// ---------- comics: a zip of pictures, in the order a person would count them ----------
export function readCbz(buf, name) {
  const z = unzipBounded(new Uint8Array(buf));
  const names = Object.keys(z)
    .filter((k) => /\.(jpe?g|png|webp|gif|bmp)$/i.test(k) && !/(^|\/)(__MACOSX|\.)/.test(k))
    .sort(natural);
  if (!names.length) throw new Error('no pictures');
  // ComicInfo.xml, the comic's own description, may say it reads right to left (a manga)
  const info = Object.keys(z).find((k) => /(^|\/)comicinfo\.xml$/i.test(k));
  return {
    type: 'pages',
    kind: 'cbz',
    title: name.replace(/\.[^.]+$/, ''),
    author: '',
    pages: names.map((k) => ({ url: imageUrl(z[k], MIME[k.split('.').pop().toLowerCase()]), size: pictureSize(z[k]) })),
    way: { rtl: !!info && comicRtl(strFromU8(z[info])) },
  };
}

// ---------- scanned books: decoded a page at a time ----------
// the decoder is a large script of its own (vendor/djvujs), fetched from the program the first time a scan opens
let djvuLoading = null;
const djvuReady = () =>
  window.DjVu
    ? Promise.resolve()
    : (djvuLoading =
        djvuLoading
        || new Promise((ok, no) => {
          const s = document.createElement('script');
          s.src = 'djvu.js';
          s.onload = ok;
          s.onerror = () => {
            djvuLoading = null;
            no(new Error('no decoder'));
          };
          document.head.appendChild(s);
        }));
export async function readDjvu(buf, name) {
  await djvuReady();
  const doc = new window.DjVu.Document(buf.slice(0));
  const n = doc.pages.length;
  if (!n) throw new Error('no pages');
  return {
    type: 'pages',
    kind: 'djvu',
    title: name.replace(/\.[^.]+$/, ''),
    author: '',
    pages: Array.from({ length: n }, (_, i) => ({
      draw: async () => {
        const page = await doc.getPage(i + 1),
          data = page.getImageData(),
          c = document.createElement('canvas');
        c.width = data.width;
        c.height = data.height;
        c.getContext('2d').putImageData(data, 0, 0);
        if (page.reset) page.reset();
        return c;
      },
      // the scan's hidden text layer, when it has one: its words with their boxes (y from the bottom), for find
      words: async () => {
        const page = await doc.getPage(i + 1),
          zones = (page.getNormalizedTextZones() || []).map((z) => ({
            x: z.x,
            y: z.y,
            width: z.width,
            height: z.height,
            text: z.text,
          }));
        const size = { w: page.getWidth(), h: page.getHeight() };
        if (page.reset) page.reset();
        return { zones, ...size };
      },
    })),
  };
}

export const noteHtml = (t) => esc(t);
