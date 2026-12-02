// Turning a book file into something the reading page can lay out. A text book is a list of chapters of clean HTML (no
// scripts, no styles, nothing that loads from outside the file; pictures are blob: addresses made from the file's own
// bytes) plus its contents; a comic is a list of pictures. A locked book is refused before anything of it is shown.
//
// Links inside the book survive as <a data-go="path#id"> (path is the chapter file inside the book, '' for FB2); every
// element with an id keeps it, so the page can find where a link or a contents entry points.
import { unzipSync, strFromU8 } from '../fflate.js';

export class Refused extends Error {
  constructor(kind) {
    super(kind);
    this.kind = kind;
  }
}

// ---------- a zip's own sizes are only what it says ----------
// fflate makes each entry's buffer at the size the zip declares, before inflating it. Deflate can't shrink anything
// more than about 1032 to 1, so an entry claiming more than that over what it really takes in the file is a lie; and
// the whole book may unpack to at most 8 times its file (256 MB for any small one). Past either, the book isn't opened,
// rather than the page running out of memory.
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
  new DOMParser().parseFromString(s.replace(/<(a|div|span|p|title|script|style|h[1-6]|i|b|em|td)(\s[^<>]*)?\/>/gi, '<$1$2></$1>'), 'text/html');
const esc = (s) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const natural = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' }).compare;
const plainLen = (h) => h.replace(/<[^>]+>/g, '').replace(/&nbsp;|\s/g, '').length;
const XLINK = 'http://www.w3.org/1999/xlink';

// ---------- only plain reading content survives ----------
const KEEP = new Set(
  'p div h1 h2 h3 h4 h5 h6 em i strong b u s sub sup br hr blockquote ul ol li img a table thead tbody tr td th pre code ruby rt rp figure figcaption section article aside span cite small dl dt dd center'.split(' ')
);
const DROP = new Set('script style link meta iframe object embed audio video math form input button nav head title template noscript'.split(' '));
function clean(node, ctx) {
  const out = [];
  for (const n of node.childNodes) {
    if (n.nodeType === 3) { out.push(esc(n.nodeValue)); continue; }
    if (n.nodeType !== 1) continue;
    const tag = n.localName.toLowerCase();
    // a picture drawn as SVG around an <image> (a common way to set a cover): only the picture is kept
    if (tag === 'svg') {
      const im = n.querySelector('image'), s = im && ctx.image(im);
      if (s) out.push(`<img src="${esc(s)}" alt="">`);
      continue;
    }
    if (DROP.has(tag)) continue;
    const inner = () => clean(n, ctx);
    if (!KEEP.has(tag)) { out.push(inner()); continue; }
    if (tag === 'img') {
      const src = ctx.image(n);
      if (src) out.push(`<img src="${esc(src)}" alt="${esc(n.getAttribute('alt') || '')}">`);
      continue;
    }
    if (tag === 'br' || tag === 'hr') { out.push(`<${tag}>`); continue; }
    const id = n.getAttribute('id');
    const attr = id ? ` id="${esc(id)}"` : '';
    if (tag === 'a') {
      const to = ctx.link(n);
      out.push(to != null ? `<a${attr} data-go="${esc(to)}">${inner()}</a>` : `<span${attr}>${inner()}</span>`);
      continue;
    }
    const t = tag === 'center' ? 'p' : tag;
    out.push(`<${t}${attr}>${inner()}</${t}>`);
  }
  return out.join('');
}
// every picture is a blob: address, kept with the book being read
const imageUrl = (bytes, type) => URL.createObjectURL(new Blob([bytes], type ? { type } : {}));
const MIME = { jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', gif: 'image/gif', webp: 'image/webp', svg: 'image/svg+xml', bmp: 'image/bmp', avif: 'image/avif' };

// ---------- EPUB ----------
const resolve = (base, rel) => {
  let rest = rel.split('#')[0];
  try { rest = decodeURI(rest); } catch { /* a name with a stray % in it: taken as written */ }
  const parts = (base.replace(/[^/]*$/, '') + rest).split('/'), out = [];
  for (const p of parts) {
    if (p === '..') out.pop();
    else if (p && p !== '.') out.push(p);
  }
  return out.join('/');
};
// the zip's own names, also when a book writes a name with different escaping than the zip stores it
const finder = (zip) => {
  const lower = new Map(Object.keys(zip).map((k) => [k.toLowerCase(), k]));
  return (p) => zip[p] || zip[lower.get(p.toLowerCase())] || null;
};
export function readEpub(buf) {
  const zip = unzipBounded(new Uint8Array(buf)), get = finder(zip);
  if (get('META-INF/rights.xml') || get('META-INF/license.lcpl')) throw new Refused('drm');
  // obfuscating fonts is allowed; encrypting anything else means the book is locked
  const enc = get('META-INF/encryption.xml');
  if (enc) {
    const algos = [...parseXml(strFromU8(enc)).getElementsByTagNameNS('*', 'EncryptionMethod')].map((e) => e.getAttribute('Algorithm') || '');
    if (algos.some((a) => !/obfuscation|ns\.adobe\.com\/pdf\/enc#RC/.test(a))) throw new Refused('drm');
  }
  const container = get('META-INF/container.xml');
  if (!container) throw new Error('no container');
  const opfPath = parseXml(strFromU8(container)).getElementsByTagNameNS('*', 'rootfile')[0].getAttribute('full-path');
  const opf = parseXml(strFromU8(get(opfPath)));
  const items = new Map([...opf.getElementsByTagNameNS('*', 'item')].map((i) => [i.getAttribute('id'), i]));
  const meta = (name) => ((opf.getElementsByTagNameNS('*', name)[0] || {}).textContent || '').trim();
  const spine = [...opf.getElementsByTagNameNS('*', 'itemref')]
    .map((r) => items.get(r.getAttribute('idref')))
    .filter(Boolean)
    .map((i) => resolve(opfPath, i.getAttribute('href')));

  // the contents: EPUB 3's nav, or the older NCX. Each entry keeps the place inside its chapter it points to
  const toc = [];
  const addToc = (href, title, base, depth) => {
    if (!href || /^[a-z]+:/i.test(href)) return;
    toc.push({ path: resolve(base, href), id: href.split('#')[1] || '', title: title.replace(/\s+/g, ' ').trim(), depth: Math.max(0, depth) });
  };
  const navItem = [...items.values()].find((i) => /\bnav\b/.test(i.getAttribute('properties') || ''));
  const ncxItem = [...items.values()].find((i) => i.getAttribute('media-type') === 'application/x-dtbncx+xml');
  const navBytes = navItem && get(resolve(opfPath, navItem.getAttribute('href')));
  if (navBytes) {
    const p = resolve(opfPath, navItem.getAttribute('href')), doc = parseHtml(strFromU8(navBytes));
    const nav = [...doc.querySelectorAll('nav')].find((n) => /toc/.test(n.getAttribute('epub:type') || n.getAttribute('type') || n.getAttribute('role') || '')) || doc.querySelector('nav');
    if (nav)
      for (const a of nav.querySelectorAll('a[href]')) {
        let d = 0;
        for (let e = a.parentElement; e && e !== nav; e = e.parentElement) if (e.localName === 'ol') d++;
        addToc(a.getAttribute('href'), a.textContent, p, d - 1);
      }
  }
  const ncxBytes = !toc.length && ncxItem && get(resolve(opfPath, ncxItem.getAttribute('href')));
  if (ncxBytes) {
    const p = resolve(opfPath, ncxItem.getAttribute('href')), doc = parseXml(strFromU8(ncxBytes));
    for (const np of doc.getElementsByTagNameNS('*', 'navPoint')) {
      let d = 0;
      for (let e = np.parentElement; e; e = e.parentElement) if (e.localName === 'navPoint') d++;
      const content = np.getElementsByTagNameNS('*', 'content')[0], label = np.getElementsByTagNameNS('*', 'navLabel')[0];
      if (content && label) addToc(content.getAttribute('src'), label.textContent, p, d);
    }
  }

  const docs = spine.filter((p) => get(p)).map((p) => [p, parseHtml(strFromU8(get(p)))]);
  const inBook = new Set(docs.map(([p]) => p));
  const chapters = docs
    .map(([path, doc]) => {
      const image = (n) => {
        const raw = n.getAttribute('src') || n.getAttributeNS(XLINK, 'href') || n.getAttribute('xlink:href') || n.getAttribute('href');
        if (!raw || /^[a-z]+:/i.test(raw)) return null;
        const p = resolve(path, raw), b = get(p);
        return b ? imageUrl(b, MIME[p.split('.').pop().toLowerCase()]) : null;
      };
      // a link to another place in the book; one to the web stays plain words
      const link = (a) => {
        const href = a.getAttribute('href');
        if (!href || /^[a-z]+:/i.test(href)) return null;
        const target = href.startsWith('#') ? path : resolve(path, href);
        if (!inBook.has(target)) return null;
        const id = href.split('#')[1];
        return id ? `${target}#${id}` : target;
      };
      const html = doc.body ? clean(doc.body, { image, link }) : '';
      const head = doc.querySelector('h1, h2, h3');
      return { path, title: (head && head.textContent.replace(/\s+/g, ' ').trim()) || '', html, len: plainLen(html) };
    })
    .filter((c) => c.len > 0 || /<img/.test(c.html));
  const have = new Set(chapters.map((c) => c.path));
  const list = toc.filter((t) => have.has(t.path));
  return {
    type: 'text',
    title: meta('title'),
    author: meta('creator'),
    lang: meta('language'),
    chapters,
    // a book whose contents lead nowhere it has: its chapters, by their own headings
    toc: list.length ? list : chapters.filter((c) => c.title).map((c) => ({ path: c.path, id: '', title: c.title, depth: 0 })),
  };
}

// ---------- FB2: one XML file, or the same inside a zip ----------
export function readFb2(buf) {
  let bytes = new Uint8Array(buf);
  if (bytes[0] === 0x50 && bytes[1] === 0x4b) {
    const z = unzipBounded(bytes), f = Object.keys(z).find((k) => /\.fb2$/i.test(k));
    if (!f) throw new Error('no fb2');
    bytes = z[f];
  }
  const head = new TextDecoder('latin1').decode(bytes.subarray(0, 200));
  const label = (head.match(/encoding=["']([^"']+)/i) || [])[1] || 'utf-8';
  let dec;
  try { dec = new TextDecoder(label); } catch { dec = new TextDecoder(); }
  const doc = parseXml(dec.decode(bytes));
  if (doc.querySelector('parsererror')) throw new Error('bad xml');
  const bin = new Map([...doc.getElementsByTagName('binary')].map((b) => [b.getAttribute('id'), b]));
  const hrefOf = (n) => (n.getAttribute('l:href') || n.getAttributeNS(XLINK, 'href') || n.getAttribute('xlink:href') || n.getAttribute('href') || '');
  const image = (n) => {
    const b = bin.get(hrefOf(n).replace(/^#/, ''));
    if (!b) return null;
    try {
      return imageUrl(Uint8Array.from(atob(b.textContent.replace(/\s/g, '')), (c) => c.charCodeAt(0)), b.getAttribute('content-type'));
    } catch { return null; }
  };
  const ids = new Set([...doc.querySelectorAll('[id]')].map((n) => n.getAttribute('id')));
  const idAttr = (n) => (n.getAttribute('id') ? ` id="${esc(n.getAttribute('id'))}"` : '');
  const conv = (el) =>
    [...el.childNodes]
      .map((n) => {
        if (n.nodeType === 3) return esc(n.nodeValue);
        if (n.nodeType !== 1) return '';
        const kids = () => conv(n);
        switch (n.localName) {
          case 'p': case 'v': return `<p${idAttr(n)}>${kids()}</p>`;
          case 'emphasis': return `<em>${kids()}</em>`;
          case 'strong': return `<strong>${kids()}</strong>`;
          case 'sup': return `<sup>${kids()}</sup>`;
          case 'sub': return `<sub>${kids()}</sub>`;
          case 'strikethrough': return `<s>${kids()}</s>`;
          case 'code': return `<code>${kids()}</code>`;
          case 'empty-line': return '';
          case 'subtitle': return `<h3${idAttr(n)}>${kids()}</h3>`;
          case 'epigraph': case 'cite': case 'poem': case 'stanza': return `<blockquote${idAttr(n)}>${kids()}</blockquote>`;
          case 'text-author': return `<p>${kids()}</p>`;
          case 'title': return `<h2>${esc([...n.children].map((p) => p.textContent).join(' ').replace(/\s+/g, ' ').trim())}</h2>`;
          case 'image': { const s = image(n); return s ? `<img src="${esc(s)}" alt="">` : ''; }
          case 'a': {
            const id = hrefOf(n).replace(/^#/, '');
            return ids.has(id) ? `<a data-go="#${esc(id)}">${kids()}</a>` : `<span>${kids()}</span>`;
          }
          case 'section': return '';
          default: return kids();
        }
      })
      .join('');
  const chapters = [], toc = [];
  // a section's own words make a chapter; the sections inside it follow as chapters of their own, one level deeper
  const walk = (node, depth) => {
    const title = [...node.children].find((c) => c.localName === 'title');
    const name = title ? [...title.children].map((p) => p.textContent).join(' ').replace(/\s+/g, ' ').trim() : '';
    const html = (node.getAttribute && node.getAttribute('id') ? `<span${idAttr(node)}></span>` : '') + conv(node);
    if (plainLen(html) > 0 || /<img/.test(html)) {
      const id = `fb2-${chapters.length}`;
      chapters.push({ path: '', title: name, html: `<span id="${id}"></span>` + html, len: plainLen(html) });
      if (name) toc.push({ path: '', id, title: name, depth: Math.max(0, depth) });
    }
    [...node.children].filter((c) => c.localName === 'section').forEach((s) => walk(s, depth + 1));
  };
  // every body in order: the book, then its notes, so a note's link has somewhere to go
  [...doc.getElementsByTagName('body')].forEach((b) => walk(b, -1));
  const info = doc.getElementsByTagName('title-info')[0];
  const person = info && info.getElementsByTagName('author')[0];
  const pick = (n) => (info && info.getElementsByTagName(n)[0] ? info.getElementsByTagName(n)[0].textContent.trim() : '');
  return {
    type: 'text',
    title: pick('book-title'),
    author: person ? [...person.children].filter((c) => /name$/.test(c.localName)).map((c) => c.textContent.trim()).join(' ') : '',
    lang: pick('lang'),
    chapters,
    toc,
  };
}

// ---------- MOBI: PalmDB records; the lock is read from a flag and never opened ----------
class Huff {
  constructor(records) {
    const d = new DataView(records[0].buffer, records[0].byteOffset, records[0].byteLength);
    const off1 = d.getUint32(8), off2 = d.getUint32(12);
    this.table = [];
    this.min = new Array(33).fill(0n);
    this.max = new Array(33).fill(0n);
    for (let i = 0; i < 256; i++) {
      const v = d.getUint32(off1 + i * 4), len = v & 0x1f;
      this.table.push([len, !!(v & 0x80), ((BigInt(v >>> 8) + 1n) << BigInt(32 - len)) - 1n]);
    }
    for (let len = 1; len <= 32; len++) {
      const a = d.getUint32(off2 + (len - 1) * 8), b = d.getUint32(off2 + (len - 1) * 8 + 4);
      this.min[len] = BigInt(a) << BigInt(32 - len);
      this.max[len] = ((BigInt(b) + 1n) << BigInt(32 - len)) - 1n;
    }
    this.dict = [];
    for (const r of records.slice(1)) {
      const v = new DataView(r.buffer, r.byteOffset, r.byteLength), phrases = v.getUint32(8), bits = v.getUint32(12);
      const n = Math.min(1 << bits, phrases - this.dict.length);
      for (let i = 0; i < n; i++) {
        const o = v.getUint16(16 + i * 2), blen = v.getUint16(16 + o);
        this.dict.push([r.subarray(16 + o + 2, 16 + o + 2 + (blen & 0x7fff)), !!(blen & 0x8000)]);
      }
    }
  }
  unpack(data) {
    const padded = new Uint8Array(data.length + 8);
    padded.set(data);
    const v = new DataView(padded.buffer), out = [];
    let bitsLeft = data.length * 8, pos = 0, x = v.getBigUint64(0), n = 32;
    for (;;) {
      if (n <= 0) { pos += 4; x = v.getBigUint64(pos); n += 32; }
      const code = (x >> BigInt(n)) & 0xffffffffn;
      let [len, term, max] = this.table[Number(code >> 24n)];
      if (!term) { while (code < this.min[len]) len++; max = this.max[len]; }
      n -= len;
      bitsLeft -= len;
      if (bitsLeft < 0) break;
      const r = Number((max - code) >> BigInt(32 - len));
      let [piece, done] = this.dict[r];
      if (!done) { this.dict[r] = null; piece = this.unpack(piece); this.dict[r] = [piece, true]; }
      out.push(piece);
    }
    return concat(out);
  }
}
const concat = (parts) => {
  const o = new Uint8Array(parts.reduce((a, p) => a + p.length, 0));
  let at = 0;
  for (const p of parts) { o.set(p, at); at += p.length; }
  return o;
};
function palmdoc(src) {
  const out = new Uint8Array(src.length * 8 + 16);
  let o = 0;
  for (let i = 0; i < src.length;) {
    const c = src[i++];
    if (c >= 1 && c <= 8) { for (let k = 0; k < c && i < src.length; k++) out[o++] = src[i++]; }
    else if (c < 0x80) out[o++] = c;
    else if (c >= 0xc0) { out[o++] = 0x20; out[o++] = c ^ 0x80; }
    else {
      const v = ((c << 8) | src[i++]) & 0x3fff, d = v >> 3, n = (v & 7) + 3;
      for (let k = 0; k < n; k++, o++) out[o] = out[o - d];
    }
  }
  return out.subarray(0, o);
}
function trailing(rec, flags) {
  const size = rec.length;
  let cut = 0;
  const entry = (end) => {
    let bit = 0, res = 0, s = end;
    while (s > 0) {
      const v = rec[s - 1];
      res |= (v & 0x7f) << bit;
      bit += 7;
      s--;
      if (v & 0x80 || bit >= 28) break;
    }
    return res;
  };
  for (let f = flags >> 1; f; f >>= 1) if (f & 1) cut += entry(size - cut);
  if (flags & 1) cut += (rec[size - cut - 1] & 3) + 1;
  return rec.subarray(0, Math.max(0, size - cut));
}
export function readMobi(buf) {
  const b = new Uint8Array(buf), v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const magic = new TextDecoder().decode(b.subarray(60, 68));
  if (magic !== 'BOOKMOBI' && magic !== 'TEXtREAd') throw new Error('not mobi');
  const count = v.getUint16(76), starts = [];
  for (let i = 0; i < count; i++) starts.push(v.getUint32(78 + i * 8));
  const rec = (i) => b.subarray(starts[i], i + 1 < count ? starts[i + 1] : b.length);
  const r0 = rec(0), h = new DataView(r0.buffer, r0.byteOffset, r0.byteLength);
  const comp = h.getUint16(0), textRecs = h.getUint16(8);
  if (h.getUint16(12) !== 0) throw new Refused('drm');
  const hasMobi = new TextDecoder().decode(r0.subarray(16, 20)) === 'MOBI';
  const hdrLen = hasMobi ? h.getUint32(20) : 0;
  const utf8 = hasMobi && h.getUint32(28) === 65001;
  const extra = hasMobi && hdrLen >= 0xe4 ? h.getUint16(0xf2) : 0;
  let huff = null;
  if (comp === 17480) {
    const first = h.getUint32(0x70), n = h.getUint32(0x74);
    huff = new Huff(Array.from({ length: n }, (_, i) => rec(first + i)));
  } else if (comp !== 1 && comp !== 2) throw new Error('compression');
  const parts = [];
  for (let i = 1; i <= textRecs; i++) {
    const raw = trailing(rec(i), extra);
    parts.push(huff ? huff.unpack(raw) : comp === 2 ? palmdoc(raw) : raw);
  }
  const dec = new TextDecoder(utf8 ? 'utf-8' : 'windows-1252');
  const html = dec.decode(concat(parts));
  let title = '', author = '';
  if (hasMobi) {
    const o = h.getUint32(0x54), l = h.getUint32(0x58);
    title = dec.decode(r0.subarray(o, o + l));
    if (h.getUint32(0x80) & 0x40) {
      const e = 16 + hdrLen, n = h.getUint32(e + 8);
      let p = e + 12;
      for (let i = 0; i < n; i++) {
        const t = h.getUint32(p), s = h.getUint32(p + 4);
        if (t === 100 && !author) author = dec.decode(r0.subarray(p + 8, p + s));
        p += s;
      }
    }
  } else title = new TextDecoder('latin1').decode(b.subarray(0, 32)).replace(/\0.*$/, '');
  const firstImg = hasMobi ? h.getUint32(0x6c) : 0xffffffff;
  const image = (n) => {
    const idx = parseInt(n.getAttribute('recindex') || '', 10);
    if (!idx || firstImg === 0xffffffff || firstImg + idx - 1 >= count) return null;
    return imageUrl(rec(firstImg + idx - 1));
  };
  const chapters = [];
  for (const piece of html.split(/<mbp:pagebreak\s*\/?>(?:<\/mbp:pagebreak>)?/i)) {
    const doc = parseHtml(piece), body = clean(doc.body, { image, link: () => null });
    if (!plainLen(body) && !/<img/.test(body)) continue;
    const head = doc.querySelector('h1, h2, h3');
    chapters.push({ path: `mobi-${chapters.length}`, title: head ? head.textContent.replace(/\s+/g, ' ').trim() : '', html: body, len: plainLen(body) });
  }
  return { type: 'text', title, author, lang: '', chapters, toc: chapters.filter((c) => c.title).map((c) => ({ path: c.path, id: '', title: c.title, depth: 0 })) };
}

// ---------- comics: a zip of pictures, in the order a person would count them ----------
export function readCbz(buf) {
  const z = unzipBounded(new Uint8Array(buf));
  const names = Object.keys(z)
    .filter((k) => /\.(jpe?g|png|webp|gif|bmp|avif)$/i.test(k) && !/(^|\/)(__MACOSX|\.)/.test(k))
    .sort(natural);
  if (!names.length) throw new Error('no pictures');
  return { type: 'pages', pages: names.map((k) => imageUrl(z[k], MIME[k.split('.').pop().toLowerCase()])) };
}
