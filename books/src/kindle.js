// Kindle books without DRM: the PalmDB file that MOBI and KF8 (AZW3) share, its three compressions, and KF8's text.
// Nothing here needs a page: bytes go in, HTML strings and pictures' bytes come out, and readers.js lays them out.
// A lock is read from the encryption field of a record 0 (byte 12) and is never opened.
//
// KF8 keeps a book's XHTML files cut up: each file's outline (its "skeleton") and the pieces of its body
// ("fragments") lie one after another in the text, and two indexes (SKEL and FRAG) say where each piece goes back in.
// The CSS and SVG files are further "flows" of the same text (the FDST record says where each starts), pictures are
// records of their own (`kindle:embed:0001`), and links point at a fragment and an offset into it
// (`kindle:pos:fid:0001:off:0000000020`). A file that is both an old MOBI and KF8 has the KF8 part after a record that
// says BOUNDARY; it is read from the KF8 part.

const NULL = /* prettier-ignore */ 0xFFFFFFFF;

const view = (b) => new DataView(b.buffer, b.byteOffset, b.byteLength);
const ascii = (b) => String.fromCharCode(...b);
// bytes as a string of one character each, for searching with patterns and cutting at byte offsets
const binary = (b) => {
  let s = '';
  for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode.apply(null, b.subarray(i, i + 0x8000));
  return s;
};
const unbinary = (s) => {
  const b = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) b[i] = s.charCodeAt(i);
  return b;
};
export const concat = (parts) => {
  const n = parts.reduce((a, p) => a + p.length, 0),
    o = new Uint8Array(n);
  let at = 0;
  for (const p of parts) {
    o.set(p, at);
    at += p.length;
  }
  return o;
};

// ---------- the compressions: PalmDOC and HUFF/CDIC ----------
class Huff {
  constructor(records) {
    if (!records.length) throw new Error('huff');
    const d = view(records[0]);
    const off1 = d.getUint32(8),
      off2 = d.getUint32(12);
    this.table = [];
    this.min = new Array(34).fill(0n);
    this.max = new Array(34).fill(0n);
    for (let i = 0; i < 256; i++) {
      const v = d.getUint32(off1 + i * 4),
        len = v & /* prettier-ignore */ 0x1F;
      this.table.push([len, !!(v & 0x80), ((BigInt(v >>> 8) + 1n) << BigInt(32 - len)) - 1n]);
    }
    for (let len = 1; len <= 32; len++) {
      const a = d.getUint32(off2 + (len - 1) * 8),
        b = d.getUint32(off2 + (len - 1) * 8 + 4);
      this.min[len] = BigInt(a) << BigInt(32 - len);
      this.max[len] = ((BigInt(b) + 1n) << BigInt(32 - len)) - 1n;
    }
    this.dict = [];
    for (const r of records.slice(1)) {
      const v = view(r),
        phrases = v.getUint32(8),
        bits = v.getUint32(12),
        n = Math.min(2 ** Math.min(bits, 31), phrases - this.dict.length);
      for (let i = 0; i < n; i++) {
        const o = v.getUint16(16 + i * 2),
          blen = v.getUint16(16 + o);
        this.dict.push([r.subarray(16 + o + 2, 16 + o + 2 + (blen & /* prettier-ignore */ 0x7FFF)), !!(blen & 0x8000)]);
      }
    }
  }
  unpack(data) {
    const padded = new Uint8Array(data.length + 8);
    padded.set(data);
    const v = new DataView(padded.buffer),
      out = [];
    let bitsLeft = data.length * 8,
      pos = 0,
      x = v.getBigUint64(0),
      n = 32,
      size = 0;
    for (;;) {
      if (n <= 0) {
        pos += 4;
        x = v.getBigUint64(pos);
        n += 32;
      }
      const code = (x >> BigInt(n)) & /* prettier-ignore */ 0xFFFFFFFFn;
      let [len, term, max] = this.table[Number(code >> 24n)];
      if (!term) {
        while (len <= 32 && code < this.min[len]) len++;
        max = this.max[len];
      }
      // a code of no length would read the same bits for ever
      if (len < 1 || len > 32) throw new Error('huff');
      n -= len;
      bitsLeft -= len;
      if (bitsLeft < 0) break;
      const r = Number((max - code) >> BigInt(32 - len));
      if (!this.dict[r]) throw new Error('huff');
      let [piece, done] = this.dict[r];
      if (!done) {
        // an entry that refers to itself finds null here and stops
        this.dict[r] = null;
        piece = this.unpack(piece);
        this.dict[r] = [piece, true];
      }
      size += piece.length;
      if (size > RECORD_MOST) throw new Error('too large');
      out.push(piece);
    }
    return concat(out);
  }
}
// a text record holds 4 KB; one that unpacks past a megabyte is not a real one
const RECORD_MOST = 1 << 20;
function palmdoc(src) {
  const out = new Uint8Array(src.length * 8 + 16);
  let o = 0;
  for (let i = 0; i < src.length;) {
    const c = src[i++];
    if (c >= 1 && c <= 8) {
      for (let k = 0; k < c && i < src.length; k++) out[o++] = src[i++];
    } else if (c < 0x80) out[o++] = c;
    else if (c >= /* prettier-ignore */ 0xC0) {
      out[o++] = 0x20;
      out[o++] = c ^ 0x80;
    } else {
      const v = ((c << 8) | src[i++]) & /* prettier-ignore */ 0x3FFF,
        d = v >> 3,
        n = (v & 7) + 3;
      // a copy from before the record's start is damage
      if (!d || d > o) throw new Error('palmdoc');
      for (let k = 0; k < n; k++, o++) out[o] = out[o - d];
    }
  }
  return out.subarray(0, o);
}
// the bytes a text record carries after its text (an index of its own, a character cut in two): cut off
function trailing(rec, flags) {
  let size = rec.length,
    cut = 0;
  const entry = (end) => {
    let bit = 0,
      res = 0,
      s = end;
    while (s > 0) {
      const v = rec[s - 1];
      res |= (v & /* prettier-ignore */ 0x7F) << bit;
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

// ---------- the PalmDB file and its record 0 ----------
export class Palm {
  constructor(buf) {
    const b = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
    const type = b.length >= 78 ? ascii(b.subarray(60, 68)) : '';
    if (type !== 'BOOKMOBI' && type !== 'TEXtREAd') throw new Error('not mobi');
    const v = view(b);
    this.bytes = b;
    this.count = v.getUint16(76);
    if (78 + this.count * 8 > b.length) throw new Error('records');
    this.starts = [];
    for (let i = 0; i < this.count; i++) this.starts.push(v.getUint32(78 + i * 8));
  }
  rec(i) {
    if (!(i >= 0 && i < this.count)) throw new Error('no record');
    const s = Math.min(this.starts[i], this.bytes.length),
      e = i + 1 < this.count ? Math.min(this.starts[i + 1], this.bytes.length) : this.bytes.length;
    return this.bytes.subarray(s, Math.max(s, e));
  }
}

/** Record 0 of the book, or of its KF8 part (`at`): how the text is stored, the lock, and the MOBI header's fields. */
export function header(palm, at) {
  const r = palm.rec(at);
  if (r.length < 16) throw new Error('header');
  const h = view(r);
  const o = {
    at,
    rec: r,
    comp: h.getUint16(0),
    textRecs: h.getUint16(8),
    // the encryption type: anything but 0 is a lock
    lock: h.getUint16(12),
    mobi: r.length >= 24 && ascii(r.subarray(16, 20)) === 'MOBI',
    exth: new Map(),
  };
  if (!o.mobi) return o;
  const len = (o.hdrLen = h.getUint32(20));
  const u32 = (off) => (off + 4 <= 16 + len && off + 4 <= r.length ? h.getUint32(off) : NULL);
  o.utf8 = u32(28) === 65001;
  o.version = u32(36);
  o.titleAt = u32(0x54);
  o.titleLen = u32(0x58);
  o.firstImg = u32(/* prettier-ignore */ 0x6C);
  o.huffAt = u32(0x70);
  o.huffN = u32(0x74);
  o.extra =
    len >= /* prettier-ignore */ 0xE4 && r.length >= /* prettier-ignore */ 0xF4
      ? h.getUint16(/* prettier-ignore */ 0xF2)
      : 0;
  if (o.version >= 8 && o.version !== NULL) {
    o.fdst = u32(/* prettier-ignore */ 0xC0);
    o.ncx = u32(/* prettier-ignore */ 0xF4);
    o.frag = u32(/* prettier-ignore */ 0xF8);
    o.skel = u32(/* prettier-ignore */ 0xFC);
  }
  // EXTH: the book's metadata, each a type and its bytes
  if (u32(0x80) & 0x40) {
    const e = 16 + len;
    if (e + 12 <= r.length && ascii(r.subarray(e, e + 4)) === 'EXTH') {
      const n = h.getUint32(e + 8);
      let p = e + 12;
      for (let i = 0; i < n && p + 8 <= r.length; i++) {
        const t = h.getUint32(p),
          s = h.getUint32(p + 4);
        if (s < 8 || p + s > r.length) break;
        if (!o.exth.has(t)) o.exth.set(t, r.subarray(p + 8, p + s));
        p += s;
      }
    }
  }
  return o;
}

/** The book's text records, taken out of their compression and put together. */
export function bookText(palm, h) {
  let huff = null;
  if (h.comp === 17480) {
    if (h.huffAt === NULL || h.huffN > palm.count) throw new Error('huff');
    huff = new Huff(Array.from({ length: h.huffN }, (_, i) => palm.rec(h.at + h.huffAt + i)));
  } else if (h.comp !== 1 && h.comp !== 2) throw new Error('compression');
  // as much as a zip may unpack to: 8 times the file, 256 MB for any small one, never over 2 GB
  const most = Math.min(2 ** 31, Math.max(256 * 2 ** 20, palm.bytes.length * 8));
  const parts = [];
  let total = 0;
  for (let i = 1; i <= h.textRecs; i++) {
    const raw = trailing(palm.rec(h.at + i), h.extra || 0);
    const out = huff ? huff.unpack(raw) : h.comp === 2 ? palmdoc(raw) : raw;
    total += out.length;
    if (total > most) throw new Error('too large');
    parts.push(out);
  }
  return concat(parts);
}

const exthText = (h, type, dec) => (h.exth.has(type) ? dec.decode(h.exth.get(type)).trim() : '');
// the updated title (EXTH 503) when there is one, else the full name record 0 points at
export function titleOf(h, dec, updated = true) {
  if (!h.mobi) return '';
  if (updated && exthText(h, 503, dec)) return exthText(h, 503, dec);
  if (h.titleAt === NULL || h.titleAt >= h.rec.length) return '';
  return dec.decode(h.rec.subarray(h.titleAt, Math.min(h.rec.length, h.titleAt + h.titleLen)));
}
export const authorOf = (h, dec) => exthText(h, 100, dec);

/** Where a file's KF8 part starts: 0 for a KF8-only file (AZW3), the record after BOUNDARY in a joint one, else -1. */
export function kf8At(palm, h0) {
  if (!h0.mobi) return -1;
  if (h0.version >= 8 && h0.version !== NULL) return 0;
  const boundary = (i) => i > 0 && i < palm.count && ascii(palm.rec(i).subarray(0, 8)) === 'BOUNDARY';
  // EXTH 121 names the KF8 part's record 0
  const named = h0.exth.get(121);
  if (named && named.length >= 4) {
    const i = view(named).getUint32(0);
    if (boundary(i - 1) && i < palm.count) return i;
  }
  for (let i = 1; i + 1 < palm.count; i++) if (boundary(i)) return i + 1;
  return -1;
}

// ---------- KF8's indexes (INDX records): a label and numbered values for each entry ----------
// a number in 7-bit pieces, the last one marked by its high bit
function vwi(d, o) {
  let v = 0;
  for (let n = 0; n < 5; n++) {
    if (o + n >= d.length) break;
    const b = d[o + n];
    v = v * 128 + (b & /* prettier-ignore */ 0x7F);
    if (b & 0x80) return [n + 1, v];
  }
  throw new Error('index');
}
const bitsSet = (m) => {
  let n = 0;
  for (; m; m >>= 1) n += m & 1;
  return n;
};
function tagValues(cbCount, table, d, start, end) {
  const found = [];
  let ci = 0,
    at = start + cbCount;
  for (const [tag, per, mask, endFlag] of table) {
    if (endFlag === 1) {
      ci++;
      continue;
    }
    if (start + ci >= end) throw new Error('index');
    let value = d[start + ci] & mask;
    if (!value) continue;
    if (value === mask && bitsSet(mask) > 1) {
      // all of a wide mask's bits: a length in bytes follows
      const [n, bytes] = vwi(d, at);
      at += n;
      found.push([tag, null, bytes, per]);
    } else {
      for (let m = mask; !(m & 1); m >>= 1) value >>= 1;
      found.push([tag, value, null, per]);
    }
  }
  const map = new Map();
  for (const [tag, count, bytes, per] of found) {
    const values = [];
    if (count != null) {
      for (let i = 0; i < count * per; i++) {
        const [n, v] = vwi(d, at);
        at += n;
        values.push(v);
      }
    } else {
      for (let used = 0; used < bytes;) {
        const [n, v] = vwi(d, at);
        at += n;
        used += n;
        values.push(v);
      }
    }
    map.set(tag, values);
  }
  return map;
}
export function readIndex(palm, at) {
  const r = palm.rec(at),
    v = view(r);
  if (ascii(r.subarray(0, 4)) !== 'INDX') throw new Error('index');
  const len = v.getUint32(4),
    count = v.getUint32(24),
    nCncx = v.getUint32(52);
  if (count > palm.count || nCncx > palm.count || ascii(r.subarray(len, len + 4)) !== 'TAGX') throw new Error('index');
  const tagxLen = v.getUint32(len + 4),
    cbCount = v.getUint32(len + 8),
    table = [];
  if (len + tagxLen > r.length) throw new Error('index');
  for (let i = 12; i + 4 <= tagxLen; i += 4) table.push([r[len + i], r[len + i + 1], r[len + i + 2], r[len + i + 3]]);
  // CNCX: the strings the entries point at, by their offset (each record counts as 0x10000 more)
  const cncx = new Map();
  for (let j = 0; j < nCncx; j++) {
    const c = palm.rec(at + count + 1 + j);
    for (let o = 0; o < c.length && c[o] !== 0;) {
      const start = o,
        [n, l] = vwi(c, o);
      o += n;
      cncx.set(j * 0x10000 + start, c.subarray(o, o + l));
      o += l;
    }
  }
  const entries = [];
  for (let k = 1; k <= count; k++) {
    const d = palm.rec(at + k),
      dv = view(d);
    if (ascii(d.subarray(0, 4)) !== 'INDX') throw new Error('index');
    const idxt = dv.getUint32(20),
      n = dv.getUint32(24);
    if (ascii(d.subarray(idxt, idxt + 4)) !== 'IDXT' || idxt + 4 + n * 2 > d.length) throw new Error('index');
    const pos = [];
    for (let j = 0; j < n; j++) pos.push(dv.getUint16(idxt + 4 + j * 2));
    pos.push(idxt);
    for (let j = 0; j < n; j++) {
      const s = pos[j],
        e = pos[j + 1];
      if (!(s < e && e <= d.length)) throw new Error('index');
      const l = d[s];
      entries.push({ label: ascii(d.subarray(s + 1, s + 1 + l)), tags: tagValues(cbCount, table, d, s + 1 + l, e) });
    }
  }
  return { entries, cncx };
}
const tag = (entry, n) => entry.tags.get(n) || [];

// ---------- KF8 ----------
const B32 = '0123456789ABCDEFGHIJKLMNOPQRSTUV';
const base32 = (s) => [...s.toUpperCase()].reduce((v, c) => v * 32 + Math.max(0, B32.indexOf(c)), 0);
const POS = /kindle:pos:fid:([0-9A-Va-v]{4}):off:([0-9A-Va-v]{10})/g;
export const partName = (i) => `part${String(i).padStart(4, '0')}.html`;

const sniff = (b) =>
  b[0] === /* prettier-ignore */ 0xFF && b[1] === /* prettier-ignore */ 0xD8
    ? 'image/jpeg'
    : b[0] === 0x89 && ascii(b.subarray(1, 4)) === 'PNG'
      ? 'image/png'
      : ascii(b.subarray(0, 4)) === 'GIF8'
        ? 'image/gif'
        : ascii(b.subarray(0, 4)) === 'RIFF' && ascii(b.subarray(8, 12)) === 'WEBP'
          ? 'image/webp'
          : ascii(b.subarray(0, 2)) === 'BM'
            ? 'image/bmp'
            : null;

/**
 * A KF8 book, read from its part of the file (`h`, its record 0; `h0`, the file's own). Returns its files as HTML in
 * reading order (`parts`, each `{ name, html }`, with every `kindle:pos` link written as `partNNNN.html#id` and an id
 * put where a link lands), the table of contents (`toc`: `{ title, depth, part, id }`), the CSS and SVG flows
 * (`flows`: `{ type, text }`), and `embed(ref)`, a picture's bytes and type for a `kindle:embed:` or `kindle:flow:`
 * address.
 */
export function readKf8(palm, h, h0 = h) {
  const dec = new TextDecoder(h.utf8 ? 'utf-8' : 'windows-1252');
  const raw = bookText(palm, h);
  // the flows: 0 is the XHTML, the rest CSS or SVG
  let ranges = [[0, raw.length]];
  if (h.fdst !== undefined && h.fdst !== NULL) {
    const r = palm.rec(h.at + h.fdst),
      v = view(r);
    if (ascii(r.subarray(0, 4)) !== 'FDST') throw new Error('fdst');
    const off = v.getUint32(4),
      n = v.getUint32(8);
    if (!n || off + n * 8 > r.length) throw new Error('fdst');
    ranges = Array.from({ length: n }, (_, i) => [v.getUint32(off + i * 8), v.getUint32(off + i * 8 + 4)]);
  }
  const flowBytes = ranges.map(([s, e]) => raw.subarray(Math.min(s, raw.length), Math.min(Math.max(s, e), raw.length)));
  const text = binary(flowBytes[0]);
  const flows = flowBytes.map((b, i) => {
    if (!i) return null;
    const t = dec.decode(b);
    return { type: /<svg[\s>]/i.test(t) ? 'svg' : 'css', text: t };
  });

  // the files: each skeleton with its fragments put back in, in order
  const skels = h.skel !== undefined && h.skel !== NULL ? readIndex(palm, h.at + h.skel).entries : [];
  const frags =
    h.frag !== undefined && h.frag !== NULL ? readIndex(palm, h.at + h.frag) : { entries: [], cncx: new Map() };
  const insertAt = (f) => {
    const n = parseInt(f.label, 10);
    if (!Number.isFinite(n)) throw new Error('fragment');
    return n;
  };
  const parts = [];
  let next = 0,
    total = 0;
  for (const s of skels) {
    const [count = 0] = tag(s, 1),
      [skelPos, skelLen] = tag(s, 6);
    if (skelPos === undefined || skelLen === undefined || skelPos + skelLen > text.length) throw new Error('skeleton');
    let base = skelPos + skelLen,
      doc = text.slice(skelPos, base);
    for (let k = 0; k < count; k++) {
      const f = frags.entries[next++];
      if (!f) throw new Error('fragment');
      const [, len] = tag(f, 6),
        at = insertAt(f) - skelPos;
      if (len === undefined || base + len > text.length || at < 0 || at > doc.length) throw new Error('fragment');
      doc = doc.slice(0, at) + text.slice(base, base + len) + doc.slice(at);
      base += len;
    }
    // each piece of the text is put in once; more than that is not a book
    total += doc.length;
    if (total > text.length) throw new Error('fragment');
    parts.push({ doc, start: skelPos, end: base });
  }
  if (!skels.length) parts.push({ doc: text, start: 0, end: text.length });

  // where a position lands: its file, and the opening tag at or just before it
  const partOf = (pos) => parts.findIndex((p) => pos >= p.start && pos < p.end);
  const targets = parts.map(() => new Map());
  const land = (fid, off) => {
    const f = frags.entries[fid];
    if (!f) return null;
    const pos = insertAt(f) + off,
      i = partOf(pos);
    if (i < 0) return null;
    const s = parts[i].doc,
      at = pos - parts[i].start;
    const open = (t) => s[t] === '<' && /[A-Za-z]/.test(s[t + 1] || '');
    // the tag it is in or starts; in the text between tags, the next tag
    let t = at;
    if (s[at] !== '<') {
      const lt = s.lastIndexOf('<', at);
      if (lt > s.lastIndexOf('>', at)) t = lt;
    }
    while (t >= 0 && t < s.length && !open(t)) t = s.indexOf('<', t + 1);
    if (t < 0 || t >= s.length) return { part: i };
    if (!targets[i].has(t)) targets[i].set(t, null);
    return { part: i, tagAt: t };
  };
  const links = new Map();
  const linkOf = (fid, off) => {
    const key = fid + ':' + off;
    if (!links.has(key)) links.set(key, land(fid, off));
    return links.get(key);
  };
  for (const p of parts) for (const m of p.doc.matchAll(POS)) linkOf(base32(m[1]), base32(m[2]));

  // the contents: the NCX index's labels, levels and places
  const toc = [];
  if (h.ncx !== undefined && h.ncx !== NULL) {
    const ncx = readIndex(palm, h.at + h.ncx);
    const rows = ncx.entries.map((e) => {
      const label = ncx.cncx.get(tag(e, 3)[0]);
      const [fid, off] = tag(e, 6);
      return {
        title: label ? dec.decode(label).trim() : '',
        depth: tag(e, 4)[0] || 0,
        child: tag(e, 22)[0],
        last: tag(e, 23)[0],
        to: fid === undefined ? null : linkOf(fid, off || 0),
      };
    });
    const add = (r, depth) => toc.push({ title: r.title, depth, to: r.to });
    if (rows.some((r) => r.child !== undefined)) {
      // children are listed after their parents; each parent names its first and last child
      const seen = new Set();
      const walk = (i, depth) => {
        if (seen.has(i) || depth > 32) return;
        seen.add(i);
        add(rows[i], depth);
        const r = rows[i];
        if (r.child !== undefined)
          for (let c = r.child; c <= Math.min(r.last ?? r.child, rows.length - 1); c++) walk(c, depth + 1);
      };
      rows.forEach((r, i) => {
        if (r.depth === 0) walk(i, 0);
      });
    } else rows.forEach((r) => add(r, r.depth));
  }

  // an id at every place a link lands: the tag's own, or one put in
  const ids = parts.map((p, i) => {
    const put = [];
    for (const t of targets[i].keys()) {
      const end = p.doc.indexOf('>', t);
      const own = /\sid\s*=\s*["']([^"']+)["']/i.exec(p.doc.slice(t, end < 0 ? undefined : end));
      if (own) targets[i].set(t, own[1]);
      else {
        targets[i].set(t, `kf8-${i}-${t}`);
        put.push(t);
      }
    }
    let doc = p.doc;
    for (const t of put.sort((a, b) => b - a)) {
      const name = /^<[A-Za-z][^\s/>]*/.exec(doc.slice(t, t + 80))[0].length;
      doc = doc.slice(0, t + name) + ` id="kf8-${i}-${t}"` + doc.slice(t + name);
    }
    return doc;
  });
  const href = (to) =>
    to ? partName(to.part) + (to.tagAt !== undefined ? '#' + targets[to.part].get(to.tagAt) : '') : '';
  const out = ids.map((doc, i) => ({
    name: partName(i),
    html: dec.decode(
      unbinary(doc.replace(POS, (m, fid, off) => href(links.get(base32(fid) + ':' + base32(off))) || '#'))
    ),
  }));

  // pictures: kindle:embed:N is the Nth record from the first picture's. A joint file keeps them once, in its MOBI
  // part, and its KF8 header's own count is tried after that
  const kf8Start = h.at > 0 ? h.at - 1 : palm.count;
  const starts = [];
  if (h0.firstImg !== undefined && h0.firstImg !== NULL) starts.push([h0.at + h0.firstImg, kf8Start]);
  else starts.push([h0.at + h0.textRecs + 1, kf8Start]);
  if (h !== h0 && h.firstImg !== undefined && h.firstImg !== NULL) starts.push([h.at + h.firstImg, palm.count]);
  const embed = (ref) => {
    const m = /^kindle:(embed|flow):([0-9A-Va-v]+)(?:\?mime=([\w/+.-]+))?/.exec(ref || '');
    if (!m) return null;
    const n = base32(m[2]);
    if (m[1] === 'flow') {
      const f = flows[n];
      if (!f || f.type !== 'svg') return null;
      // an SVG that only frames one picture is that picture
      const inner = /<image[^>]*?href\s*=\s*["'](kindle:embed:[0-9A-Va-v]+)/i.exec(f.text);
      if (inner && !/<(path|rect|circle|text|polygon|line|ellipse|polyline)[\s>]/i.test(f.text)) return embed(inner[1]);
      return { bytes: new TextEncoder().encode(f.text.slice(f.text.search(/<svg[\s>]/i))), type: 'image/svg+xml' };
    }
    if (n < 1) return null;
    for (const [from, to] of starts) {
      const i = from + n - 1;
      if (i >= to || i >= palm.count) continue;
      const bytes = palm.rec(i),
        type = sniff(bytes) || (/^image\/(jpeg|png|gif|webp|bmp)$/.test(m[3] || '') ? m[3] : null);
      if (type) return { bytes, type };
    }
    return null;
  };

  return {
    title: titleOf(h, dec) || titleOf(h0, dec),
    author: authorOf(h, dec) || authorOf(h0, dec),
    language: exthText(h, 524, dec) || exthText(h0, 524, dec),
    // the writing mode (EXTH 525: horizontal-lr, vertical-rl) and page direction (EXTH 527: ltr, rtl), when given
    writing: exthText(h, 525, dec) || exthText(h0, 525, dec),
    direction: exthText(h, 527, dec) || exthText(h0, 527, dec),
    parts: out,
    toc: toc.map((t) => ({
      title: t.title,
      depth: t.depth,
      part: t.to ? t.to.part : -1,
      id: t.to && t.to.tagAt !== undefined ? targets[t.to.part].get(t.to.tagAt) : '',
    })),
    flows: flows.slice(1),
    embed,
  };
}

/** The old MOBI text: HTML with `<mbp:pagebreak>` between chapters and pictures as `recindex`. */
export function readMobi6(palm, h0) {
  const dec = new TextDecoder(h0.utf8 ? 'utf-8' : 'windows-1252');
  const html = dec.decode(bookText(palm, h0));
  const title = h0.mobi ? titleOf(h0, dec, false) : ascii(palm.bytes.subarray(0, 32)).replace(/\0.*$/, '');
  const firstImg = h0.mobi ? h0.firstImg : NULL;
  const picture = (index) => {
    if (!index || firstImg === NULL || firstImg + index - 1 >= palm.count) return null;
    return palm.rec(firstImg + index - 1);
  };
  return { html, title, author: h0.mobi ? authorOf(h0, dec) : '', picture };
}
