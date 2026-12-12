// References: read BibTeX, write it back, and lay entries out in GB/T 7714-2015 (numeric) or APA 7.
// Written here rather than taken from citeproc-js, whose licence (CPAL / AGPL) doesn't fit the family's.

// ---------- reading ----------
// LaTeX's accents and escapes that turn up in exported .bib files
const ACCENT = {
  '"': { a: 'ä', o: 'ö', u: 'ü', e: 'ë', i: 'ï', A: 'Ä', O: 'Ö', U: 'Ü' },
  "'": { a: 'á', e: 'é', i: 'í', o: 'ó', u: 'ú', E: 'É', c: 'ć', n: 'ń', s: 'ś', z: 'ź' },
  '`': { a: 'à', e: 'è', i: 'ì', o: 'ò', u: 'ù' },
  '^': { a: 'â', e: 'ê', i: 'î', o: 'ô', u: 'û' },
  '~': { a: 'ã', n: 'ñ', o: 'õ' },
  c: { c: 'ç', C: 'Ç' },
  v: { c: 'č', s: 'š', z: 'ž', r: 'ř', e: 'ě', C: 'Č', S: 'Š', Z: 'Ž' },
};
export function plain(s) {
  return String(s || '')
    .replace(/\\([`'^"~])\{?([A-Za-z])\}?/g, (m, a, ch) => (ACCENT[a] && ACCENT[a][ch]) || ch)
    .replace(/\\([cv])\{([A-Za-z])\}/g, (m, a, ch) => (ACCENT[a] && ACCENT[a][ch]) || ch)
    .replace(/\\&/g, '&')
    .replace(/\\%/g, '%')
    .replace(/\\_/g, '_')
    .replace(/\\\$/g, '$')
    .replace(/--/g, '–')
    .replace(/~/g, ' ')
    .replace(/[{}]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

// every @type{key, field = value, ...}; @comment, @preamble and @string are skipped, a broken entry is skipped too
export function readBib(text) {
  const out = [],
    s = String(text);
  let i = 0;
  while ((i = s.indexOf('@', i)) !== -1) {
    const m = /^@\s*([A-Za-z]+)\s*([{(])/.exec(s.slice(i));
    if (!m) {
      i++;
      continue;
    }
    const type = m[1].toLowerCase(),
      close = m[2] === '{' ? '}' : ')';
    let j = i + m[0].length,
      depth = 1;
    const start = j;
    for (; j < s.length && depth; j++) {
      const c = s[j];
      if (c === '{' || (c === '(' && close === ')')) depth++;
      else if (c === '}' || (c === ')' && close === ')')) depth--;
    }
    const body = s.slice(start, j - 1),
      raw = s.slice(i, j);
    i = j;
    if (depth || /^(comment|preamble|string)$/.test(type)) continue;
    const e = readFields(body);
    if (e) out.push({ type, key: e.key, fields: e.fields, raw: raw.trim() });
  }
  return out;
}
function readFields(body) {
  const comma = body.indexOf(',');
  if (comma < 0) return null;
  const key = body.slice(0, comma).trim(),
    fields = {};
  let i = comma + 1;
  while (i < body.length) {
    const m = /^[\s,]*([A-Za-z][\w-]*)\s*=\s*/.exec(body.slice(i));
    if (!m) break;
    i += m[0].length;
    let v = '';
    // a value is {…}, "…" or a bare number, and pieces can be joined with #
    for (;;) {
      const c = body[i];
      if (c === '{') {
        let d = 1,
          j = i + 1;
        for (; j < body.length && d; j++) {
          if (body[j] === '{') d++;
          else if (body[j] === '}') d--;
        }
        v += body.slice(i + 1, j - 1);
        i = j;
      } else if (c === '"') {
        let d = 0,
          j = i + 1;
        for (; j < body.length; j++) {
          if (body[j] === '{') d++;
          else if (body[j] === '}') d--;
          else if (body[j] === '"' && !d) break;
        }
        v += body.slice(i + 1, j);
        i = j + 1;
      } else {
        const n = /^[^,#\s}]+/.exec(body.slice(i));
        if (n) {
          v += n[0];
          i += n[0].length;
        }
      }
      const h = /^\s*#\s*/.exec(body.slice(i));
      if (!h) break;
      i += h[0].length;
    }
    fields[m[1].toLowerCase()] = v;
  }
  return { key, fields };
}

// "Last, First and First Last and 张三"
export function people(s) {
  if (!s) return [];
  return String(s)
    .split(/\s+and\s+/i)
    .map((p) => p.trim())
    .filter(Boolean)
    .map((p) => {
      const t = plain(p);
      if (/[㐀-鿿]/.test(t)) return { family: t.replace(/[,，\s]/g, ''), given: '', cjk: true };
      if (t.includes(',')) {
        const [f, ...g] = t.split(',');
        return { family: f.trim(), given: g.join(' ').trim() };
      }
      const w = t.split(' ');
      // "van der Waals": lower-case particles belong to the family name
      let k = w.length - 1;
      while (k > 0 && /^[a-z]/.test(w[k - 1])) k--;
      return { family: w.slice(k).join(' '), given: w.slice(0, k).join(' ') };
    });
}

// ---------- from Crossref's record of a DOI ----------
export function fromCrossref(m) {
  const T = {
    'journal-article': 'article',
    'proceedings-article': 'inproceedings',
    book: 'book',
    'book-chapter': 'incollection',
    dissertation: 'phdthesis',
  };
  const year = ((m.issued || m.published || {})['date-parts'] || [[]])[0][0];
  const au = (m.author || [])
    .map((a) => (a.family ? `${a.family}, ${a.given || ''}`.trim().replace(/,$/, '') : a.name))
    .join(' and ');
  const f = { author: au, title: (m.title || [])[0], year: year ? String(year) : '', doi: m.DOI };
  const box = (m['container-title'] || [])[0];
  if (box) f[T[m.type] === 'inproceedings' ? 'booktitle' : 'journal'] = box;
  if (m.volume) f.volume = m.volume;
  if (m.issue) f.number = m.issue;
  if (m.page) f.pages = m.page.replace('-', '--');
  if (m.publisher && T[m.type] !== 'article') f.publisher = m.publisher;
  const first = (m.author && m.author[0] && (m.author[0].family || m.author[0].name)) || 'ref';
  const key = (first.toLowerCase().replace(/[^a-z0-9]/g, '') || 'ref') + (year || '');
  const type = T[m.type] || 'misc';
  return { type, key, fields: f, raw: writeEntry({ type, key, fields: f }) };
}

// ---------- writing BibTeX back ----------
const ORDER = [
  'author',
  'editor',
  'title',
  'journal',
  'booktitle',
  'edition',
  'publisher',
  'school',
  'address',
  'year',
  'volume',
  'number',
  'pages',
  'doi',
  'url',
];
export function writeEntry(e) {
  const ks = Object.keys(e.fields).sort((a, b) => (ORDER.indexOf(a) + 1 || 99) - (ORDER.indexOf(b) + 1 || 99));
  return `@${e.type}{${e.key},\n` + ks.map((k) => `  ${k} = {${e.fields[k]}}`).join(',\n') + '\n}';
}
export const writeBib = (list) => list.map((e) => e.raw || writeEntry(e)).join('\n\n') + '\n';

// ---------- laying out ----------
const cjk = (e) => /[㐀-鿿]/.test(plain(e.fields.title) + plain(e.fields.author));
const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const dash = (p, d) => plain(p).replace(/\s*[–-]+\s*/g, d);
const ed = (n) => {
  const v = plain(n);
  if (!/^\d+$/.test(v)) return v;
  const k = +v;
  return (
    k
    + (k % 10 === 1 && k % 100 !== 11
      ? 'st'
      : k % 10 === 2 && k % 100 !== 12
        ? 'nd'
        : k % 10 === 3 && k % 100 !== 13
          ? 'rd'
          : 'th')
    + ' ed.'
  );
};

// GB/T 7714-2015, 8.1: family name in capitals, given names as initials without full stops; more than three
// authors are cut to three and "et al." (or 等)
const gbName = (p) =>
  p.cjk
    ? p.family
    : (
        p.family.toUpperCase()
        + ' '
        + p.given
          .split(/[\s.-]+/)
          .filter(Boolean)
          .map((g) => g[0].toUpperCase())
          .join(' ')
      ).trim();
function gbAuthors(list, zh) {
  if (!list.length) return '';
  const a = list.slice(0, 3).map(gbName);
  if (list.length > 3) a.push(zh ? '等' : 'et al.');
  return a.join(', ');
}
const MARK = {
  article: 'J',
  book: 'M',
  inbook: 'M',
  incollection: 'M',
  inproceedings: 'C',
  conference: 'C',
  proceedings: 'C',
  phdthesis: 'D',
  mastersthesis: 'D',
  techreport: 'R',
  patent: 'P',
  online: 'EB/OL',
  misc: 'Z',
};
export function gb(e) {
  const f = e.fields,
    zh = cjk(e),
    au = gbAuthors(people(f.author), zh),
    t = plain(f.title),
    y = plain(f.year);
  const parts = [],
    mark = MARK[e.type] || 'Z',
    place = (a, b) => [plain(a), plain(b)].filter(Boolean).join(': ');
  if (au) parts.push(au.replace(/\.$/, '') + '. ');
  if (e.type === 'article') {
    parts.push(`${t}[J]. ${plain(f.journal)}, ${y}`);
    if (f.volume) parts.push(`, ${plain(f.volume)}`);
    if (f.number) parts.push(`(${plain(f.number)})`);
    if (f.pages) parts.push(`: ${dash(f.pages, '-')}`);
    parts.push('.');
  } else if (mark === 'C') {
    parts.push(`${t}[C]//${plain(f.booktitle)}. ${[place(f.address, f.publisher), y].filter(Boolean).join(', ')}`);
    if (f.pages) parts.push(`: ${dash(f.pages, '-')}`);
    parts.push('.');
  } else if (mark === 'D') {
    parts.push(`${t}[D]. ${[place(f.address, f.school), y].filter(Boolean).join(', ')}.`);
  } else {
    parts.push(`${t}[${mark}]. `);
    if (f.edition) parts.push((zh ? plain(f.edition).replace(/^(\d+)$/, '$1 版') + '.' : ed(f.edition)) + ' ');
    parts.push(`${[place(f.address, f.publisher), y].filter(Boolean).join(', ')}.`);
  }
  if (f.doi) parts.push(` DOI:${plain(f.doi)}.`);
  const text = parts.join('');
  return { text, html: esc(text) };
}

// APA 7: "Family, G. G." joined with commas and an ampersand; italics for the journal and volume, or the book
const apaName = (p) =>
  p.cjk
    ? p.family
    : `${p.family}, ${p.given
        .split(/\s+/)
        .filter(Boolean)
        .map((g) =>
          g
            .split('-')
            .map((h) => h[0].toUpperCase() + '.')
            .join('-')
        )
        .join(' ')}`.replace(/,\s*$/, '');
function apaAuthors(list) {
  const a = list.map(apaName);
  if (a.length > 20) return a.slice(0, 19).join(', ') + ', . . . ' + a[a.length - 1];
  return a.length < 2
    ? a.join('')
    : a.length === 2
      ? a.join(', & ')
      : a.slice(0, -1).join(', ') + ', & ' + a[a.length - 1];
}
export function apa(e) {
  const f = e.fields,
    au = apaAuthors(people(f.author)),
    y = plain(f.year) || 'n.d.',
    t = plain(f.title);
  const bits = []; // [text, italic]
  const put = (s, i = false) => bits.push([s, i]);
  put(au ? `${au} (${y}). ` : '');
  if (e.type === 'article') {
    put(`${t}. `);
    put(plain(f.journal), true);
    if (f.volume) {
      put(', ');
      put(plain(f.volume), true);
    }
    if (f.number) put(`(${plain(f.number)})`);
    if (f.pages) put(`, ${dash(f.pages, '–')}`);
    put('.');
  } else if (e.type === 'inproceedings' || e.type === 'incollection') {
    put(`${t}. In `);
    put(plain(f.booktitle), true);
    if (f.pages) put(` (pp. ${dash(f.pages, '–')})`);
    put('.');
    if (f.publisher) put(` ${plain(f.publisher)}.`);
  } else if (e.type === 'phdthesis' || e.type === 'mastersthesis') {
    put(t, true);
    put(
      ` [${e.type === 'phdthesis' ? 'Doctoral dissertation' : "Master's thesis"}${f.school ? ', ' + plain(f.school) : ''}].`
    );
  } else {
    put(t, true);
    if (f.edition) put(` (${ed(f.edition)})`);
    put('.');
    if (f.publisher) put(` ${plain(f.publisher)}.`);
  }
  if (f.doi) put(` https://doi.org/${plain(f.doi)}`);
  return {
    text: bits.map((b) => b[0]).join(''),
    html: bits.map(([s, i]) => (i ? `<i>${esc(s)}</i>` : esc(s))).join(''),
  };
}

// IEEE: initials before the family name, the title in quotes, the journal or the book in italics
const ieeeName = (p) =>
  p.cjk
    ? p.family
    : `${p.given
        .split(/\s+/)
        .filter(Boolean)
        .map((g) =>
          g
            .split('-')
            .map((h) => h[0].toUpperCase() + '.')
            .join('-')
        )
        .join(' ')} ${p.family}`.trim();
export function ieee(e) {
  const f = e.fields,
    a = people(f.author).map(ieeeName),
    t = plain(f.title),
    y = plain(f.year);
  const au =
    a.length > 6
      ? a[0] + ' et al.'
      : a.length < 3
        ? a.join(' and ')
        : a.slice(0, -1).join(', ') + ', and ' + a[a.length - 1];
  const bits = [],
    put = (s, i = false) => bits.push([s, i]);
  if (au) put(au + ', ');
  if (e.type === 'article') {
    put(`“${t},” `);
    put(plain(f.journal), true);
    if (f.volume) put(`, vol. ${plain(f.volume)}`);
    if (f.number) put(`, no. ${plain(f.number)}`);
    if (f.pages) put(`, pp. ${dash(f.pages, '–')}`);
    put(`, ${y}.`);
  } else {
    put(t, true);
    if (f.edition) put(`, ${ed(f.edition).replace(/\.$/, '')}`);
    put(`. ${[plain(f.address), plain(f.publisher)].filter(Boolean).join(': ')}, ${y}.`);
  }
  if (f.doi) put(` doi: ${plain(f.doi)}.`);
  return {
    text: bits.map((b) => b[0]).join(''),
    html: bits.map(([s, i]) => (i ? `<i>${esc(s)}</i>` : esc(s))).join(''),
  };
}

// the whole list: GB/T 7714's numeric system keeps the order they are cited in, APA goes by author
export function layout(list, style) {
  if (style === 'gb') return list.map((e, i) => ({ e, i, n: `[${i + 1}]`, ...gb(e) }));
  const key = (e) =>
    (people(e.fields.author)[0] || { family: plain(e.fields.title) }).family.toLowerCase() + ' ' + plain(e.fields.year);
  return list.map((e, i) => ({ e, i, n: '', ...apa(e) })).sort((a, b) => key(a.e).localeCompare(key(b.e)));
}
