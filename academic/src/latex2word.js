// A LaTeX document as the blocks of a Word file (docxwrite.js). What TeX worked out stays TeX's: the numbers labels
// got (from the .aux) and the reference list as the bibliography style wrote it (from the .bbl). The rest is read from
// the source: headings, paragraphs and their bold and italic, formulas (as Word's own equations), lists, tables,
// pictures with their captions, the title and the table of contents. The page is read from the source too: the paper
// and margins (geometry), the line spacing (setspace, \linespread), the paragraph indent, the running heads and page
// numbers (the page style, fancyhdr) and where the numbering turns from roman to arabic. Captions, formula numbers,
// cross-references and page numbers are Word's own fields, so they stay right when the Word copy is edited. Layout
// that only TeX knows (a template's own commands, its fonts for each part) is not carried over.

import { HEAD_SIZES } from './docxwrite.js';

// ---------- reading LaTeX: a {…} or […] argument, comments ----------
function group(s, i, open = '{', close = '}') {
  while (s[i] === ' ' || s[i] === '\n') i++;
  if (s[i] !== open) return null;
  let depth = 0;
  for (let j = i; j < s.length; j++) {
    if (s[j] === '\\') {
      j++;
      continue;
    }
    if (s[j] === open) depth++;
    else if (s[j] === close && --depth === 0) return { text: s.slice(i + 1, j), end: j + 1 };
  }
  return { text: s.slice(i + 1), end: s.length };
}
const opt = (s, i) => group(s, i, '[', ']');
const arg = (s, i) => group(s, i);
export const stripComments = (s) => s.replace(/(^|[^\\])%.*$/gm, '$1');
// a formula's own number, \tag{A} (in round brackets) or \tag*{A} (as written), as the words it shows; null if none.
// The last one counts, as for \label
export function tagOf(tex) {
  let found = null;
  for (const m of tex.matchAll(/\\tag(\*?)(?![A-Za-z])/g)) {
    const g = arg(tex, m.index + m[0].length);
    if (g) found = { text: tagWords(g.text), bare: !!m[1] };
  }
  return found;
}
const TAG_SIGNS = { ast: '∗', star: '⋆', dagger: '†', ddagger: '‡', prime: '′', S: '§', P: '¶' };
const tagWords = (t) =>
  t
    .replace(/\\(?:text|textrm|textup|mathrm|mbox)\s*\{([^{}]*)\}/g, '$1')
    .replace(/\\([A-Za-z]+)\s*/g, (all, name) => TAG_SIGNS[name] ?? '')
    .replace(/'/g, '′')
    .replace(/[$\{}^_]/g, '')
    .trim();
// the formula without the commands that only say how it is numbered: \label, \tag, \nonumber, \notag
function unnumbered(tex) {
  let out = '',
    at = 0;
  for (const m of tex.matchAll(/\\(label|tag\*?)(?![A-Za-z])/g)) {
    if (m.index < at) continue;
    const g = arg(tex, m.index + m[0].length);
    out += tex.slice(at, m.index);
    at = g ? g.end : m.index + m[0].length;
  }
  return (out + tex.slice(at)).replace(/\\(nonumber|notag)(?![A-Za-z])/g, '');
}

// ---------- the document's own commands: \newcommand{\Vth}{V_{\mathrm{th}}} is written out where it is used ----------
export function macrosOf(text) {
  const out = new Map(),
    s = stripComments(text);
  for (const m of s.matchAll(/\\(?:re)?newcommand\*?\s*\{?\\([A-Za-z]+)\}?\s*(?:\[(\d)\])?(?:\[[^\]]*\])?/g)) {
    const body = arg(s, m.index + m[0].length);
    if (body) out.set(m[1], { n: +(m[2] || 0), body: body.text });
  }
  for (const m of s.matchAll(/\\DeclareMathOperator(\*?)\s*\{\\([A-Za-z]+)\}/g)) {
    const body = arg(s, m.index + m[0].length);
    if (body) out.set(m[2], { n: 0, body: `\\operatorname${m[1]}{${body.text}}` });
  }
  return out;
}
export function expand(text, macros) {
  if (!macros.size) return text;
  const names = [...macros.keys()].sort((a, b) => b.length - a.length).join('|');
  const find = new RegExp('\\\\(' + names + ')(?![A-Za-z])', 'g');
  // a command whose body uses another is written out again, a few times at most
  for (let pass = 0; pass < 6; pass++) {
    let changed = false;
    text = text.replace(find, (all, name, at, whole) => {
      const d = macros.get(name);
      if (!d.n) {
        changed = true;
        return d.body + ' ';
      }
      return all;
    });
    // commands with arguments: their {…} after them fill #1, #2 …
    let out = '',
      i = 0;
    for (const m of text.matchAll(find)) {
      const d = macros.get(m[1]);
      if (!d.n || m.index < i) continue;
      let j = m.index + m[0].length,
        body = d.body,
        ok = true;
      for (let k = 1; k <= d.n; k++) {
        const g = arg(text, j);
        if (!g) {
          ok = false;
          break;
        }
        body = body.split('#' + k).join(g.text);
        j = g.end;
      }
      if (!ok) continue;
      out += text.slice(i, m.index) + body;
      i = j;
      changed = true;
    }
    text = out + text.slice(i);
    if (!changed) break;
  }
  return text;
}

const CJK = /[\p{Script=Han}\u3000-\u303f\uff00-\uffef]/u;
const CN = '零一二三四五六七八九';
function chineseNumber(n) {
  if (n < 10) return CN[n];
  if (n < 20) return '十' + (n % 10 ? CN[n % 10] : '');
  return CN[Math.floor(n / 10)] + '十' + (n % 10 ? CN[n % 10] : '');
}
const LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';

// ---------- what TeX wrote down ----------
/** \newlabel{key}{{1.2}{3}…} lines of every .aux: the number each label got. */
export function labelsOf(auxTexts) {
  const out = new Map();
  for (const t of auxTexts)
    for (const m of t.matchAll(/\\newlabel\{([^}]+)\}\{\{([^{}]*(?:\{[^{}]*\}[^{}]*)*)\}/g))
      out.set(m[1], m[2].replace(/\\[A-Za-z@]+\s*/g, '').replace(/[{}]/g, ''));
  return out;
}
/**
 * The headings TeX numbered, in order, from the contents lines every .aux writes: { kind, num, title }. The number is
 * as the class sets it ("第1章", "第一章", "2.1"), which is what the Word copy's headings show.
 */
export function tocOf(auxTexts) {
  const out = [];
  const clean = (t) =>
    t
      .replace(/\\(hspace|hskip|vspace)\s*\*?\s*(\{[^}]*\}|[-\d.]+\s*[a-z]{2})(\s*\\relax)?/g, '')
      .replace(/\\[A-Za-z@]+\s*/g, '')
      .replace(/[{}]/g, '')
      .replace(/\s+/g, ' ')
      .trim();
  for (const t of auxTexts)
    for (const m of t.matchAll(/\\@writefile\{toc\}\{\\contentsline\s*\{(\w+)\}\{/g)) {
      const g = arg(t, m.index + m[0].length - 1);
      if (!g) continue;
      const n = /\\numberline\s*\{/.exec(g.text),
        num = n && arg(g.text, n.index + n[0].length - 1);
      out.push({ kind: m[1], num: num ? clean(num.text) : '', title: clean(num ? g.text.slice(num.end) : g.text) });
    }
  return out;
}
/** The .bbl's items, numbered in its order: key and the item's LaTeX. */
export function bibOf(bbl) {
  const items = [];
  if (!bbl) return items;
  // biblatex's .bbl (biber's) holds the entries' fields, not the list as set: the keys come in its first list's order,
  // which is the order the numbers go in, and their text is left for the typeset pages to give
  if (/\\entry\s*\{/.test(bbl) && !/\\begin\{thebibliography\}/.test(bbl)) {
    const list = /\\datalist\[entry\]\{[^}]*\}([\s\S]*?)\\enddatalist/.exec(bbl);
    for (const m of (list ? list[1] : bbl).matchAll(/\\entry\s*\{([^}]*)\}/g))
      items.push({ key: m[1].trim(), text: '' });
    return items;
  }
  const body = bbl
    .replace(/^[\s\S]*?\\begin\{thebibliography\}\{[^}]*\}/, '')
    .replace(/\\end\{thebibliography\}[\s\S]*$/, '');
  const parts = body.split(/\\bibitem/).slice(1);
  for (const p of parts) {
    let i = 0;
    const o = opt(p, i);
    if (o) i = o.end;
    const k = arg(p, i);
    if (!k) continue;
    // the .bbl's own line breaks and \newblock are spaces; where they meet other spaces, one is kept
    const text = p
      .slice(k.end)
      .replace(/\\newblock\s*/g, ' ')
      .replace(/\\allowbreak\s*/g, '')
      .replace(/[ \t]*\n[ \t]*/g, '\n')
      .replace(/[ \t]{2,}/g, ' ')
      .trim();
    items.push({ key: k.text.trim(), text });
  }
  return items;
}

// ---------- a line of words: runs, with their bold, italic, scripts and formulas ----------
// A run is words ({ t } and their look) or one of: a formula (math), a line break (br), a field Word works out
// ({ t: its value now, field: its code }), a cross-reference not yet tied to its target ({ t, ref } or { pageref }),
// a bookmark's start or end ({ bm, at }) or a footnote ({ note: runs }).
const plain = (r) => r.t != null && !r.math && !r.br && !r.field && !r.bm && !r.note && !r.ref && !r.pageref;
function inline(src, ctx, look = {}) {
  const runs = [];
  const put = (t) => {
    if (!t) return;
    const last = runs[runs.length - 1];
    if (last && plain(last) && same(last, look)) last.t += t;
    else runs.push({ t, ...look });
  };
  const same = (a, b) => ['b', 'i', 'u', 'mono', 'va'].every((k) => !!a[k] === !!b[k] && (k !== 'va' || a.va === b.va));
  let s = src,
    i = 0;
  while (i < s.length) {
    const c = s[i];
    if (c === '$' || (c === '\\' && s[i + 1] === '(')) {
      const close = c === '$' ? '$' : '\\)',
        from = i + (c === '$' ? 1 : 2);
      let j = from;
      while (j < s.length && !(s.startsWith(close, j) && s[j - 1] !== '\\')) j++;
      runs.push({ t: '￼', math: { omml: ctx.math(s.slice(from, j), false) } });
      i = j + close.length;
      continue;
    }
    if (c === '{') {
      const g = arg(s, i);
      runs.push(...inline(g.text, ctx, look));
      i = g.end;
      continue;
    }
    if (c === '}') {
      i++;
      continue;
    }
    if (c === '~') {
      put(' ');
      i++;
      continue;
    }
    if (c === '-' && s.startsWith('---', i)) {
      put('—');
      i += 3;
      continue;
    }
    if (c === '-' && s.startsWith('--', i)) {
      put('–');
      i += 2;
      continue;
    }
    if (c === '`' && s[i + 1] === '`') {
      put('“');
      i += 2;
      continue;
    }
    if (c === "'" && s[i + 1] === "'") {
      put('”');
      i += 2;
      continue;
    }
    if (c === '\n') {
      // a line end between Chinese characters is no space, as TeX (with ctex) sets it
      const before = s[i - 1] || '',
        after = s[i + 1] || '';
      if (!(CJK.test(before) || CJK.test(after))) put(' ');
      i++;
      continue;
    }
    if (c !== '\\') {
      put(c);
      i++;
      continue;
    }
    // a command
    if (s[i + 1] === '\\') {
      runs.push({ br: true });
      i += 2;
      const o = opt(s, i);
      if (o) i = o.end;
      continue;
    }
    const sym = /^\\([%&#$_{}\s,;:!>])/.exec(s.slice(i));
    if (sym) {
      put(/[,;:!> ]/.test(sym[1]) || sym[1] === '\n' ? ' ' : sym[1]);
      i += 2;
      continue;
    }
    const m = /^\\([A-Za-z@]+)\*?/.exec(s.slice(i));
    if (!m) {
      i++;
      continue;
    }
    const name = m[1];
    i += m[0].length;
    const take = () => {
      const g = arg(s, i);
      if (!g) return '';
      i = g.end;
      return g.text;
    };
    const skipOpt = () => {
      const o = opt(s, i);
      if (o) {
        i = o.end;
        return o.text;
      }
      return null;
    };
    switch (name) {
      case 'textbf':
      case 'mathbf':
        runs.push(...inline(take(), ctx, { ...look, b: true }));
        break;
      case 'textit':
      case 'emph':
      case 'textsl':
        runs.push(...inline(take(), ctx, { ...look, i: true }));
        break;
      case 'underline':
      case 'uline':
        runs.push(...inline(take(), ctx, { ...look, u: true }));
        break;
      case 'texttt':
      case 'url':
      case 'path':
      case 'nolinkurl':
        runs.push(...inline(take(), ctx, { ...look, mono: true }));
        break;
      case 'textsuperscript':
        runs.push(...inline(take(), ctx, { ...look, va: 'superscript' }));
        break;
      case 'textsubscript':
        runs.push(...inline(take(), ctx, { ...look, va: 'subscript' }));
        break;
      case 'href':
        take();
        runs.push(...inline(take(), ctx, look));
        break;
      // a style that writes its own label before \doi (GB/T 7714 writes "DOI: \doi{…}") gets no second one
      case 'doi':
        if (!/DOI:\s*$/i.test(runs.map((r) => r.t || '').join(''))) put('DOI: ');
        runs.push(...inline(take(), ctx, look));
        break;
      case 'cite':
      case 'citep':
      case 'parencite':
      case 'supercite':
      case 'upcite':
      case 'citet':
      case 'textcite': {
        skipOpt();
        skipOpt();
        const nums = take()
          .split(',')
          .map((k) => ctx.citeNumber(k.trim()))
          .filter((n) => n != null);
        if (nums.length)
          runs.push({
            t: '[' + ranges(nums) + ']',
            ...look,
            va: name === 'citet' || name === 'textcite' ? undefined : ctx.superCites ? 'superscript' : undefined,
          });
        break;
      }
      // the number TeX gave the label; where the label is a heading's, a caption's or a table's, a field that points at
      // it (tied once the whole document is read)
      case 'ref':
      case 'autoref':
      case 'cref':
      case 'Cref': {
        const k = take().trim();
        runs.push({ t: ctx.label(k), ref: k, ...look });
        break;
      }
      case 'nameref':
        put(ctx.label(take()));
        break;
      case 'eqref': {
        const k = take().trim();
        put('(');
        runs.push({ t: ctx.label(k), ref: k, ...look });
        put(')');
        break;
      }
      case 'pageref':
        runs.push({ t: '', pageref: take().trim(), ...look });
        break;
      case 'footnote': {
        skipOpt();
        runs.push({ note: trimRuns(inline(take(), ctx)) });
        break;
      }
      case 'thepage':
        runs.push({ t: '1', field: 'PAGE', ...look });
        break;
      // the running head's chapter or section title: the nearest heading of that level, as Word finds it
      // the top-level heading's title: the words the copy marks in every top-level heading, numbered or not
      case 'leftmark':
        runs.push({ t: '', field: 'STYLEREF "Chapter Mark"', ...look });
        break;
      case 'rightmark':
        runs.push({ t: '', field: ctx.book ? 'STYLEREF 2' : 'STYLEREF "Chapter Mark"', ...look });
        break;
      case 'label':
      case 'index':
      case 'hspace':
      case 'vspace':
      case 'phantom':
      case 'hphantom':
      case 'vphantom':
      case 'thanks':
        skipOpt();
        take();
        break;
      case 'LaTeX':
        put('LaTeX');
        break;
      case 'TeX':
        put('TeX');
        break;
      case 'today':
        put(ctx.today);
        break;
      case 'quad':
      case 'qquad':
      case 'enspace':
      case 'hfill':
      case 'ldots':
        put(name === 'ldots' ? '…' : ' ');
        break;
      case 'and':
        runs.push({ br: true });
        break;
      case 'newline':
      case 'linebreak':
        runs.push({ br: true });
        break;
      case 'textbackslash':
        put('\\');
        break;
      case 'S':
        put('§');
        break;
      case 'bfseries':
        look = { ...look, b: true };
        break;
      case 'itshape':
      case 'em':
      case 'it':
      case 'slshape':
        look = { ...look, i: true };
        break;
      case 'ttfamily':
        look = { ...look, mono: true };
        break;
      default: {
        // a command this reader doesn't know: its words stay, the command goes
        skipOpt();
        const g = arg(s, i);
        if (g) {
          i = g.end;
          runs.push(...inline(g.text, ctx, look));
        }
      }
    }
  }
  return runs;
}
function ranges(nums) {
  const n = [...new Set(nums)].sort((a, b) => a - b),
    out = [];
  for (let i = 0; i < n.length; i++) {
    let j = i;
    while (j + 1 < n.length && n[j + 1] === n[j] + 1) j++;
    out.push(j - i >= 2 ? `${n[i]}–${n[j]}` : j > i ? `${n[i]},${n[j]}` : `${n[i]}`);
    i = j;
  }
  return out.join(',');
}
const trimRuns = (runs) => {
  const blank = (r) => plain(r) && !r.t.trim();
  while (runs.length && blank(runs[0])) runs.shift();
  while (runs.length && blank(runs[runs.length - 1])) runs.pop();
  if (runs.length && plain(runs[0])) runs[0] = { ...runs[0], t: runs[0].t.replace(/^\s+/, '') };
  if (runs.length && plain(runs[runs.length - 1]))
    runs[runs.length - 1] = { ...runs[runs.length - 1], t: runs[runs.length - 1].t.replace(/\s+$/, '') };
  return runs;
};

// ---------- the page: paper, margins, line spacing, indent, running heads ----------
// Lengths are kept in twentieths of a point (twips), as Word writes them.
const PAPER = {
  a4paper: [595.28, 841.89],
  a5paper: [419.53, 595.28],
  a3paper: [841.89, 1190.55],
  b5paper: [498.9, 708.66],
  letterpaper: [612, 792],
  legalpaper: [612, 1008],
  executivepaper: [522, 756],
};
const BP = { pt: 72 / 72.27, bp: 1, mm: 72 / 25.4, cm: 72 / 2.54, in: 72, pc: (12 * 72) / 72.27 };
/** A TeX length (2.5cm, 1in, 2em) in twips, or null. `em` is the font size in points. */
function twipsOf(v, em = 10) {
  const m = /^\s*(-?[\d.]+)\s*(pt|bp|mm|cm|in|pc|em|ex)\s*$/.exec(typeof v === 'string' ? v : '');
  if (!m) return null;
  const unit = m[2] === 'em' ? em : m[2] === 'ex' ? em / 2 : BP[m[2]];
  return Math.round(+m[1] * unit * 20);
}
/** key=value options, as a class or package takes them; a key alone is true. Braces keep a value's commas. */
function optionsOf(text) {
  const out = [];
  let depth = 0,
    cur = '';
  for (const c of (text || '') + ',') {
    if (c === '{') depth++;
    if (c === '}') depth--;
    if (c === ',' && depth <= 0) {
      const at = cur.indexOf('='),
        k = (at < 0 ? cur : cur.slice(0, at)).trim();
      if (k)
        out.push([
          k,
          at < 0
            ? true
            : cur
                .slice(at + 1)
                .trim()
                .replace(/^\{([\s\S]*)\}$/, '$1'),
        ]);
      cur = '';
    } else cur += c;
  }
  return out;
}
const NUMBERING = {
  arabic: 'decimal',
  roman: 'lowerRoman',
  Roman: 'upperRoman',
  alph: 'lowerLetter',
  Alph: 'upperLetter',
};

/**
 * What the preamble says about the page. `paper` is the typeset PDF's page size in points, when there is one: it
 * settles what a class's default paper was. Margins TeX works out by itself (no geometry) are its standard classes'
 * text block, centred on the page.
 */
function layoutOf(pre, all, cls, clsOpts, zh, paper) {
  const opts = new Map(optionsOf(clsOpts));
  const ctex = /^ctex/.test(cls);
  const zihao = { '-4': 12, 5: 10.5, 4: 14, '-3': 15, '-5': 9 }[opts.get('zihao')];
  // a class of its own (a school's thesis class) sets its sizes and margins inside: the typeset pages say what they
  // are. The standard classes' options are taken at their word
  const standard = /^(article|report|book|ctexart|ctexrep|ctexbook|amsart|amsbook|scrartcl|scrreprt|scrbook)$/.test(
    cls
  );
  const told = zihao || (opts.has('12pt') ? 12 : opts.has('11pt') ? 11 : opts.has('10pt') ? 10 : null);
  const pt = (standard || !paper?.size ? told : null) || paper?.size || told || (ctex ? 10.5 : 10);
  // the paper: the PDF's, else the options' (the class's, then geometry's), else TeX's default, US letter
  const geo = [];
  for (const m of pre.matchAll(/\\usepackage\[([^\]]*)\]\{[^}]*\bgeometry\b[^}]*\}/g)) geo.push(...optionsOf(m[1]));
  for (const m of pre.matchAll(/\\geometry\s*\{/g)) {
    const g = arg(pre, m.index + m[0].length - 1);
    if (g) geo.push(...optionsOf(g.text));
  }
  const usesGeometry = /\\usepackage(\[[^\]]*\])?\{[^}]*\bgeometry\b/.test(pre) || geo.length > 0;
  let size = PAPER.letterpaper;
  for (const [k] of [...opts, ...geo]) if (PAPER[k]) size = PAPER[k];
  for (const [k, v] of geo) if (k === 'paper' && PAPER[v]) size = PAPER[v];
  let w = Math.round(size[0] * 20),
    h = Math.round(size[1] * 20);
  for (const [k, v] of geo) {
    if (k === 'paperwidth') w = twipsOf(v, pt) || w;
    if (k === 'paperheight') h = twipsOf(v, pt) || h;
    if (k === 'papersize') {
      const [a, b] = String(v).split(',');
      w = twipsOf(a, pt) || w;
      h = twipsOf(b, pt) || h;
    }
  }
  if ([...opts.keys(), ...geo.map((g) => g[0])].includes('landscape')) [w, h] = [Math.max(w, h), Math.min(w, h)];
  if (paper && paper.w > 0 && paper.h > 0) {
    w = Math.round(paper.w * 20);
    h = Math.round(paper.h * 20);
  }
  // the margins
  const textWidth = { 10: 345, 10.5: 345, 11: 360, 12: 390 }[pt] || 360;
  let left, right, top, bottom;
  if (usesGeometry) {
    left = right = Math.round(w * 0.15);
    top = bottom = Math.round(h * 0.15);
  } else {
    left = right = Math.round((w - textWidth * 20) / 2);
    top = bottom = Math.round(h * 0.16);
  }
  const pair = (v) =>
    String(v)
      .split(',')
      .map((x) => twipsOf(x, pt));
  let tw = null,
    th = null,
    headsep = 25 * 20,
    headheight = 12 * 20,
    footskip = 30 * 20;
  for (const [k, v] of geo) {
    const t = twipsOf(v, pt);
    if (k === 'margin') {
      const [a, b] = pair(v);
      if (a != null) {
        left = right = a;
        top = bottom = b ?? a;
      }
    } else if (k === 'hmargin') {
      const [a, b] = pair(v);
      if (a != null) {
        left = a;
        right = b ?? a;
      }
    } else if (k === 'vmargin') {
      const [a, b] = pair(v);
      if (a != null) {
        top = a;
        bottom = b ?? a;
      }
    } else if (t == null) {
      if (k === 'hscale') left = right = Math.round((w * (1 - +v)) / 2);
      if (k === 'vscale') top = bottom = Math.round((h * (1 - +v)) / 2);
      if (k === 'scale') {
        left = right = Math.round((w * (1 - +v)) / 2);
        top = bottom = Math.round((h * (1 - +v)) / 2);
      }
    } else if (/^(left|lmargin|inner)$/.test(k)) left = t;
    else if (/^(right|rmargin|outer)$/.test(k)) right = t;
    else if (/^(top|tmargin)$/.test(k)) top = t;
    else if (/^(bottom|bmargin)$/.test(k)) bottom = t;
    else if (/^(textwidth|width|body)$/.test(k)) tw = t;
    else if (/^(textheight|height)$/.test(k)) th = t;
    else if (k === 'headsep') headsep = t;
    else if (k === 'headheight') headheight = t;
    else if (k === 'footskip') footskip = t;
  }
  // no geometry of the document's own: the margins the typeset pages show, where they show them
  if (!geo.length && paper?.margins) ({ left, right, top, bottom } = paper.margins);
  // what a class of its own sets inside (its running heads, page numbers and headings), as the pages show it
  const look = !standard && paper?.margins ? paper : null;
  const set = (k) =>
    geo.some(
      (g) =>
        (k === 'h' && /^(margin|hmargin|left|lmargin|inner|right|rmargin|outer)$/.test(g[0]))
        || (k === 'v' && /^(margin|vmargin|top|tmargin|bottom|bmargin)$/.test(g[0]))
    );
  if (tw && !set('h')) left = right = Math.round((w - tw) / 2);
  if (th && !set('v')) top = bottom = Math.round((h - th) / 2);
  // where the running head and foot sit: Word measures from the page's edge to the head's top and the foot's bottom
  const header = Math.max(360, top - headsep - headheight),
    footer = Math.max(360, bottom - footskip - Math.round(pt * 20));
  // line spacing, as Word's multiple of a single line; Chinese papers default to one and a half lines
  let lines = zh ? 1.5 : 1;
  for (const m of all.matchAll(
    /\\(doublespacing|onehalfspacing|singlespacing)\b|\\(?:setstretch|linespread)\s*\{\s*([\d.]+)\s*\}|\\renewcommand\s*\{?\\baselinestretch\}?\s*\{\s*([\d.]+)\s*\}|\\begin\{spacing\}\{([\d.]+)\}/g
  )) {
    lines =
      m[1] === 'doublespacing'
        ? 2
        : m[1] === 'onehalfspacing'
          ? 1.5
          : m[1] === 'singlespacing'
            ? 1
            : +(m[2] || m[3] || m[4]) || lines;
  }
  // the paragraph indent: Chinese text two characters in (ctex), Western text one and a half ems
  let indent = zh ? { chars: 200 } : { twips: Math.round(pt * 1.5 * 20) };
  const pi = /\\setlength\s*\{?\\parindent\}?\s*\{?\s*([^}\s]+)\s*\}?/.exec(pre);
  if (pi) {
    const em = /^([\d.]+)em$/.exec(pi[1]);
    indent = em && zh ? { chars: Math.round(+em[1] * 100) } : { twips: twipsOf(pi[1], pt) ?? 0 };
  }
  // the page style: what runs at the top and bottom of every page
  const book = /book/.test(cls);
  const styleMatch = [...pre.matchAll(/\\pagestyle\s*\{(\w+)\}/g)].pop() || /\\pagestyle\s*\{(\w+)\}/.exec(all);
  const style = styleMatch ? styleMatch[1] : book ? 'headings' : 'plain';
  const head = { l: '', c: '', r: '' },
    foot = { l: '', c: '', r: '' };
  let headRule = false,
    footRule = false,
    headEven = null,
    footEven = null;
  if (style === 'plain') foot.c = '\\thepage';
  else if (style === 'headings') {
    head.l = '\\leftmark';
    head.r = '\\thepage';
  } else if (style === 'myheadings') head.r = '\\thepage';
  else if (style === 'fancy') {
    head.l = '\\leftmark';
    head.r = book ? '\\rightmark' : '';
    foot.c = '\\thepage';
    headRule = true;
    // a page style defined for later (\fancypagestyle{plain}{…}) is not this one
    let text = all;
    for (let k; (k = text.search(/\\fancypagestyle\s*\{/)) >= 0;) {
      const a = arg(text, k + 15),
        b = a && arg(text, a.end);
      text = text.slice(0, k) + text.slice(b ? b.end : k + 15);
    }
    const put = (where, pos, value) => {
      // positions like C, LE,RO or none (all three); a one-sided page is an odd page
      const parts =
        pos == null
          ? ['LCR']
          : pos
              .split(',')
              .map((p) => p.trim().toUpperCase())
              .filter((p) => !/E/.test(p) || /O/.test(p));
      for (const part of parts)
        for (const c of 'LCR') if (part.includes(c) || !/[LCR]/.test(part)) where[c.toLowerCase()] = value;
    };
    for (const m of text.matchAll(
      /\\(fancyhf|fancyhead|fancyfoot|lhead|chead|rhead|lfoot|cfoot|rfoot)\b|\\renewcommand\s*\{?\\(headrulewidth|footrulewidth)\}?\s*\{([^}]*)\}/g
    )) {
      if (m[2]) {
        const on = !/^\s*0(\.0*)?\s*(pt|mm|cm|in)?\s*$/.test(m[3]);
        if (m[2] === 'headrulewidth') headRule = on;
        else footRule = on;
        continue;
      }
      let k = m.index + m[0].length;
      const o = opt(text, k);
      if (o) k = o.end;
      const g = arg(text, k);
      if (m[1] === 'fancyhf') {
        if (g) {
          put(head, o ? o.text : null, g.text);
          put(foot, o ? o.text : null, g.text);
        }
        continue;
      }
      if (!g) continue;
      if (m[1] === 'fancyhead') put(head, o ? o.text : null, g.text);
      else if (m[1] === 'fancyfoot') put(foot, o ? o.text : null, g.text);
      else (m[1].endsWith('head') ? head : foot)[m[1][0]] = g.text;
    }
  } else if (style !== 'empty') foot.c = '\\thepage';
  if (look && look.head && !styleMatch && !/\\fancy(head|foot|hf)\b/.test(all)) {
    Object.assign(head, look.head);
    Object.assign(foot, look.foot);
    headRule = look.headRule;
    footRule = look.footRule;
    if (look.headEven) {
      headEven = { ...look.headEven };
      footEven = { ...look.footEven };
    }
  }
  // a book's or report's title has a page of its own, unless the class is told otherwise
  const titlePage =
    opts.has('titlepage')
    || ((/book|report|rep\b|thesis/.test(cls) || /\\chapter\*?\s*[{[]/.test(all)) && !opts.has('notitlepage'));
  const first = [...pre.matchAll(/\\pagenumbering\s*\{(\w+)\}/g)].pop();
  // a class that numbers its front pages itself, without \frontmatter in the document, starts the copy that way
  const ownFront = look && look.frontNumbering && /\\mainmatter/.test(all) && !/\\frontmatter/.test(all);
  return {
    pt,
    page: { w, h, top, bottom, left, right, header, footer },
    lines,
    indent,
    head,
    foot,
    headEven,
    footEven,
    headRule,
    footRule,
    titlePage,
    numbering: (first && NUMBERING[first[1]]) || 'decimal',
    ownFront,
    frontNumbering: (look && look.frontNumbering) || 'lowerRoman',
    headings: (look && look.headings) || {},
  };
}

// ---------- the document ----------
const DISPLAY = [
  'equation',
  'equation*',
  'align',
  'align*',
  'gather',
  'gather*',
  'multline',
  'multline*',
  'eqnarray',
  'eqnarray*',
  'displaymath',
  'flalign',
  'flalign*',
];
const LEVELS = { part: 0, chapter: 1, section: 2, subsection: 3, subsubsection: 4, paragraph: 5 };

/**
 * The blocks of the Word file for one LaTeX document. `doc` is the whole source with every file it pulls in written
 * in; `tools` gives { math(tex, display) → OMML, picture(name) → { bytes, ext, width, height } (in twentieths of a
 * point, at the size it is set) or null, labels: Map, bib: [{ key, text }] }.
 */
export function toBlocks(doc, tools) {
  const src = stripComments(doc);
  const begin = src.indexOf('\\begin{document}'),
    end = src.lastIndexOf('\\end{document}');
  const macros = macrosOf(tools.defs || src);
  const pre = begin >= 0 ? src.slice(0, begin) : '',
    body = expand(begin >= 0 ? src.slice(begin + 16, end >= 0 ? end : undefined) : src, macros);
  const dc = /\\documentclass\s*(?:\[([^\]]*)\])?\s*\{([^}]+)\}/.exec(pre) || [];
  const cls = (dc[2] || 'article').trim();
  const zh = /ctex|CJK|xeCJK/.test(pre + cls) || /\p{Script=Han}/u.test(body);
  // chapters: a book's or a report's class, or any class the document writes chapters in (pkuthss, for one)
  const book = /book|report|thesis/.test(cls) || /\\chapter\*?\s*[{[]/.test(body);
  const cite = new Map(tools.bib.map((b, i) => [b.key, i + 1]));
  const today = (() => {
    const d = new Date();
    return zh
      ? `${d.getFullYear()} 年 ${d.getMonth() + 1} 月 ${d.getDate()} 日`
      : d.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' });
  })();
  const ctx = {
    zh,
    book,
    today,
    superCites: zh && !/authoryear|author-year|natbib.*round/.test(pre),
    math: (tex, display, number) => tools.math(unnumbered(tex), display, number),
    citeNumber: (k) => (cite.has(k) ? cite.get(k) : null),
    label: (k) => tools.labels.get(k.trim()) || '??',
  };
  const metaOf = (cmd) => {
    const k = pre.search(new RegExp('\\\\' + cmd + '(?![A-Za-z])'));
    if (k < 0) return null;
    const o = opt(pre, k + cmd.length + 1);
    const g = arg(pre, o ? o.end : k + cmd.length + 1);
    return g && { text: expand(g.text, macros) };
  };
  // a school's class takes the title in its own setup command (\thusetup{title = …}, \pkuthssinfo{ctitle = …})
  const keyOf = (...names) => {
    for (const n of names) {
      const m = new RegExp('[{,\\s]' + n + '\\s*=\\s*(?=\\{)').exec(pre);
      const g = m && arg(pre, m.index + m[0].length);
      if (g && g.text.trim()) return { text: expand(g.text, macros) };
    }
    return null;
  };
  const meta = {
    title: metaOf('title') || keyOf('title', 'ctitle'),
    author: metaOf('author') || keyOf('author', 'cauthor'),
    date: metaOf('date') || keyOf('date', 'cdate'),
  };
  const layout = layoutOf(pre, src, cls, dc[1] || '', zh, tools.paper);
  // footnote marks as the typeset pages show them
  if (tools.paper?.noteMarks) layout.noteMarks = tools.paper.noteMarks;
  const textWidth = layout.page.w - layout.page.left - layout.page.right;
  const titleSize = Math.round((layout.pt >= 12 ? 20.74 : 17.28) * 2);
  // labels a field can point at: headings', captions' and tables' (a formula's number is part of the formula)
  const targets = new Map();
  const markOf = (label) => {
    if (!targets.has(label)) targets.set(label, `_Ref${100000001 + targets.size}`);
    return targets.get(label);
  };
  const bookmark = (label, runs) => {
    if (!label) return runs;
    const name = markOf(label);
    return [{ bm: name, at: 'start' }, ...runs, { bm: name, at: 'end' }];
  };
  // a number as Word counts it: the chapter's part as text ("2."), the count as a SEQ field of `name` started again
  // at each heading of the level the chapter's part belongs to
  const counted = (num, name) => {
    const m = /^((?:[^.]+\.)*)(\d+)$/.exec(num),
      depth = m && m[1] ? m[1].split('.').length - 1 : 0;
    return m
      ? { prefix: m[1], value: m[2], field: `SEQ ${name} \\* ARABIC${depth ? ` \\s ${depth}` : ''}` }
      : { prefix: '', value: num };
  };
  // starred headings and lists of references stay out of the contents unless the document puts them in
  const tocBib =
    /\\usepackage(\[[^\]]*\])?\{[^}]*tocbibind|heading\s*=\s*bibintoc|\\addcontentsline\s*\{toc\}\s*\{[^}]*\}\s*\{[^}]*(参考文献|\\bibname|\\refname|References|Bibliography)/.test(
      src
    );
  // ctex sets its chapters and sections centred, unless told to set a section flush left; a class of its own sets
  // them as its pages show
  const seen = layout.headings;
  const centred = (name) =>
    seen[name.replace(/\*$/, '')]
      ? seen[name.replace(/\*$/, '')].align === 'center'
      : zh
        && (name === 'chapter'
          || (name === 'section' && !/section\s*\/\s*format\s*\+?=\s*\{?[^,}]*\\raggedright/.test(pre)));
  const headLook = {};
  for (const [kind, v] of Object.entries(seen))
    if (LEVELS[kind])
      headLook[Math.min(4, Math.max(1, LEVELS[kind] - (book ? 1 : 2) + 1))] = {
        sz: Math.round(v.size * 2),
        center: v.align === 'center',
      };
  const headSize = (level) => headLook[level]?.sz ?? HEAD_SIZES[level](book);
  // headings TeX put in the contents without a number (an abstract, the references, by a class's own choice)
  const squashed = (t) => t.replace(/\\[A-Za-z@]+\s*/g, '').replace(/[{}~\s　]/g, '');
  const listedPlain = (tools.toc || []).filter((e) => !e.num);
  const inContents = (words) => listedPlain.find((e) => squashed(e.title) === squashed(words));
  // a class that spaces a short heading out ("摘 要") does it with a space between the two characters
  const asListed = (words) => {
    const e = inContents(words);
    return e ? e.title.replace(/(\p{Script=Han}) (?=\p{Script=Han})/gu, '$1　') : words;
  };
  const blocks = [],
    heads = [],
    toc = { type: 'toc', title: asListed(zh ? '目录' : 'Contents'), entries: heads };
  const count = { chapter: 0, section: 0, subsection: 0, subsubsection: 0, figure: 0, table: 0, equation: 0 };
  let numbered = true,
    appendix = false,
    para = [],
    listKey = 0;
  // the next paragraph starts flush left: after \noindent, or as the rest of a paragraph a formula, a float or a list
  // stood in (no blank line), or after a heading in a Western paper (TeX doesn't indent the first paragraph there)
  // (a blank line ends the rest of a paragraph, but the first paragraph after a heading stays the first)
  let noind = false,
    cont = false,
    first = false,
    tocNext = false;
  const flush = () => {
    const r = trimRuns(inline(para.join(''), ctx));
    para = [];
    if (!r.length) return;
    blocks.push({ type: 'para', runs: r, noIndent: noind || cont || first || undefined });
    noind = cont = first = false;
  };
  const top = book ? 1 : 2;
  const chapterNo = () => (appendix ? LETTERS[count.chapter - 1] : String(count.chapter));
  const numberOf = (kind) => {
    // figures, tables and formulas count within a chapter in a book, through the paper otherwise
    count[kind]++;
    return book && count.chapter ? `${chapterNo()}.${count[kind]}` : String(count[kind]);
  };
  // the numbers TeX gave the headings, taken in order where the title matches
  const tocLeft = (tools.toc || []).filter((e) => e.num);
  const texNumber = (name, title) => {
    const words = (t) => t.replace(/\\[A-Za-z@]+\s*/g, '').replace(/[{}~\s]/g, '');
    const i = tocLeft.findIndex((e) => e.kind === name && words(e.title) === words(title));
    return i < 0 ? null : tocLeft.splice(0, i + 1).pop().num;
  };
  const heading = (name, star, title, label) => {
    const lv = LEVELS[name];
    let num = '';
    if (!star && numbered) {
      if (name === 'chapter') {
        count.chapter++;
        count.section = count.figure = count.table = count.equation = 0;
        num = appendix
          ? zh
            ? `附录 ${chapterNo()}`
            : `Appendix ${chapterNo()}`
          : zh
            ? `第${chineseNumber(count.chapter)}章`
            : `Chapter ${count.chapter}`;
      } else if (name === 'section') {
        count.section++;
        count.subsection = 0;
        num = book ? `${chapterNo()}.${count.section}` : appendix ? LETTERS[count.section - 1] : String(count.section);
      } else if (name === 'subsection') {
        count.subsection++;
        count.subsubsection = 0;
        num = `${book ? chapterNo() + '.' : ''}${appendix && !book ? LETTERS[count.section - 1] : count.section}.${count.subsection}`;
      } else if (name === 'subsubsection') {
        count.subsubsection++;
        num = `${book ? chapterNo() + '.' : ''}${count.section}.${count.subsection}.${count.subsubsection}`;
      }
      // the contents' number, as the class sets it; a chapter's bare number there is "Chapter 2" in the body
      const own = texNumber(name, title);
      if (own && !(name === 'chapter' && /^[\dA-Z]+$/.test(own))) num = own;
    }
    let runs = trimRuns(inline(title, ctx));
    const level = Math.min(4, Math.max(1, lv - top + 1));
    const words = runs
      .filter((r) => plain(r))
      .map((r) => r.t)
      .join('');
    if (num) {
      // a label points at the number TeX gave it ("2.1", or the "二" of 第二章): that part is the bookmark
      const v = label ? tools.labels.get(label) || '' : '',
        at = v ? num.indexOf(v) : -1;
      const parts = at >= 0 ? [num.slice(0, at), v, num.slice(at + v.length)] : ['', num, ''];
      runs = [
        ...(parts[0] ? [{ t: parts[0] }] : []),
        ...bookmark(label, [{ t: parts[1] }]),
        { t: parts[2] + (zh ? '　' : '  ') },
        ...runs,
      ];
    }
    // the alignment is written on the paragraph as well as in the style, for a reader that doesn't look the style up.
    // An unnumbered heading has a style of its own, which keeps it out of the contents; its look is written on its
    // words, since only Word knows that style is a heading's
    const plainHead = !!star;
    if (plainHead) runs = runs.map((r) => (plain(r) ? { ...r, b: true, sz: headSize(level) } : r));
    if (plainHead && inContents(words)) tocNext = true;
    blocks.push({
      type: 'para',
      style: (plainHead ? 'HeadingPlain' : 'Heading') + level,
      align: centred(name) ? 'center' : undefined,
      runs,
      level,
      plain: plainHead || undefined,
    });
    if (level <= 3 && !plainHead) heads.push({ level, text: (num ? num + ' ' : '') + words });
    if (plainHead && tocNext && level <= 3) {
      const b = blocks[blocks.length - 1];
      b.style = 'Heading' + level;
      delete b.plain;
      heads.push({ level, text: words });
    }
    tocNext = false;
    first = !zh;
  };
  const display = (env, tex) => {
    flush();
    const labels = [...tex.matchAll(/\\label\{([^}]+)\}/g)].map((m) => m[1]);
    const starred = /\*$/.test(env) || env === 'displaymath' || env === '\\[';
    // several lines are set inside one formula: align as aligned, gather and multline as gathered (each line centred)
    const inner = {
      align: 'aligned',
      flalign: 'aligned',
      eqnarray: 'aligned',
      gather: 'gathered',
      multline: 'gathered',
    }[env.replace('*', '')];
    const body = inner ? `\\begin{${inner}}${tex}\\end{${inner}}` : tex;
    // a \tag is the formula's number, starred environment or not, in place of the count (which it doesn't advance)
    const tag = tagOf(tex);
    if (tag) {
      const label = labels[labels.length - 1];
      const number = { prefix: '', value: tag.text, bare: tag.bare, bookmark: label ? markOf(label) : null };
      blocks.push({
        type: 'para',
        style: 'Equation',
        runs: [{ t: '￼', math: { omml: ctx.math(body, true, number) } }],
      });
      return;
    }
    if (starred || (/\\(nonumber|notag)\b/.test(tex) && !labels.length)) {
      blocks.push({ type: 'para', style: 'Equation', runs: [{ t: '\uFFFC', math: { omml: ctx.math(body, true) } }] });
      return;
    }
    // the number is Word's own count too, and a \ref or \eqref to the formula points at it
    const label = labels[labels.length - 1];
    const own = numberOf('equation'),
      num = label ? tools.labels.get(label) || own : own;
    const number = { ...counted(num, zh ? '式' : 'Equation'), bookmark: label ? markOf(label) : null };
    blocks.push({
      type: 'para',
      style: 'Equation',
      runs: [{ t: '\uFFFC', math: { omml: ctx.math(body, true, number) } }],
    });
  };
  const afterDisplay = (env, inner) => {
    display(env, inner);
    cont = true;
    first = false;
  };
  const caption = (kind, text, label) => {
    const own = numberOf(kind),
      num = (label && tools.labels.get(label)) || own;
    const word = zh ? (kind === 'figure' ? '图' : '表') : kind === 'figure' ? 'Figure' : 'Table';
    // the number is Word's own count of this kind of caption (SEQ), started again at each heading of the level its
    // prefix belongs to ("2." counts within a chapter); the chapter's part stays as TeX wrote it
    const c = counted(num, word);
    const numRuns = [...(c.prefix ? [{ t: c.prefix }] : []), c.field ? { t: c.value, field: c.field } : { t: c.value }];
    blocks.push({
      type: 'para',
      style: 'Caption',
      keepNext: kind === 'table',
      runs: [{ t: `${word} ` }, ...bookmark(label, numRuns), { t: zh ? '　' : ': ' }, ...trimRuns(inline(text, ctx))],
    });
  };
  // a column spec (l c r p{…} X, | for lines, *{n}{…} repeated) as each column's alignment
  const columnsOf = (spec) => {
    const cols = [];
    let lines = false;
    for (let i = 0; i < spec.length; i++) {
      const c = spec[i];
      if (c === '|') lines = true;
      else if ('lcr'.includes(c)) cols.push(c);
      else if (c === 'S') cols.push('c');
      else if (/[pmbX]/.test(c)) {
        cols.push('l');
        if (c !== 'X') {
          const g = arg(spec, i + 1);
          if (g) i = g.end - 1;
        }
      } else if ('@<>!'.includes(c)) {
        const g = arg(spec, i + 1);
        if (g) i = g.end - 1;
      } else if (c === '*') {
        const n = arg(spec, i + 1),
          g = n && arg(spec, n.end);
        if (g) {
          const inner = columnsOf(g.text.repeat(Math.max(1, +n.text || 1)));
          cols.push(...inner.cols);
          lines ||= inner.lines;
          i = g.end - 1;
        }
      }
    }
    return { cols, lines };
  };
  const RULE = { toprule: 12, bottomrule: 12, midrule: 6, cmidrule: 6, hline: 4, cline: 4 };
  const tabular = (s, spec = '') => {
    const rows = [],
      { cols, lines } = columnsOf(spec);
    // a rule written before a row's cells is drawn above it; one after the last row is the table's bottom line
    let above = 0;
    for (let line of s.split(/\\\\(?:\[[^\]]*\])?/)) {
      for (const m of line.matchAll(/\\(hline|toprule|midrule|bottomrule|cmidrule|cline)\b/g))
        above = Math.max(above, RULE[m[1]]);
      line = line
        .replace(
          /\\(hline|toprule|midrule|bottomrule|cmidrule(\([^)]*\))?(\{[^}]*\})?|cline\{[^}]*\}|addlinespace(\[[^\]]*\])?)/g,
          ''
        )
        .trim();
      if (!line) continue;
      const cells = line.split(/(?<!\\)&/).map((c) => {
        let span = 1,
          align = null;
        const mc = /^\s*\\multicolumn\s*\{(\d+)\}\s*\{([^}]*)\}/.exec(c);
        if (mc) {
          span = +mc[1];
          align = columnsOf(mc[2]).cols[0] || 'c';
          const g = arg(c, mc.index + mc[0].length);
          c = g ? g.text : '';
        }
        const mr = /^\s*\\multirow\s*\{[^}]*\}\s*(\[[^\]]*\])?\s*\{[^}]*\}/.exec(c);
        if (mr) {
          const g = arg(c, mr.index + mr[0].length);
          c = g ? g.text : '';
        }
        return { span, align, paras: [{ runs: trimRuns(inline(c.trim(), ctx)) }] };
      });
      rows.push({ above, cells });
      above = 0;
    }
    return { type: 'table', rows, bottom: above, cols, lines };
  };
  const float = (kind, inner) => {
    flush();
    const cap = /\\caption(?:\[[^\]]*\])?/.exec(inner);
    const capText = cap ? (arg(inner, cap.index + cap[0].length) || { text: '' }).text : null;
    const label = (/\\label\{([^}]+)\}/.exec(inner) || [])[1];
    const tab = /\\begin\{(tabular\*?|tabularx|longtable)\}/.exec(inner);
    const capFirst = cap && tab && cap.index < tab.index;
    if (kind === 'table' && capFirst && capText != null) caption('table', capText, label);
    for (const m of inner.matchAll(/\\includegraphics\*?(\[[^\]]*\])?\{([^}]+)\}/g)) {
      const pic = tools.picture(m[2].trim(), m[1] || '', textWidth);
      if (pic) blocks.push({ type: 'image', ...pic, alt: m[2] });
      else blocks.push({ type: 'para', align: 'center', noIndent: true, runs: [{ t: `[${m[2]}]` }] });
    }
    if (tab) {
      const at = tab.index + tab[0].length,
        endTag = `\\end{${tab[1]}}`,
        stop = inner.indexOf(endTag, at);
      let i = at;
      const o = opt(inner, i);
      if (o) i = o.end;
      if (tab[1] !== 'tabular' && tab[1] !== 'longtable') {
        const w = arg(inner, i);
        if (w) i = w.end;
      }
      const spec = arg(inner, i);
      if (spec) i = spec.end;
      blocks.push(tabular(inner.slice(i, stop < 0 ? undefined : stop), spec ? spec.text : ''));
    }
    if (capText != null && !(kind === 'table' && capFirst))
      caption(kind === 'table' ? 'table' : 'figure', capText, label);
  };
  const list = (env, inner, level) => {
    flush();
    const key = ++listKey,
      kind = env === 'enumerate' ? 'number' : 'bullet';
    const items = inner.split(/\\item\b/).slice(1);
    for (let it of items) {
      let lead = '';
      const o = opt(it, 0);
      if (o && /^\s*\[/.test(it)) {
        lead = o.text;
        it = it.slice(o.end);
      }
      // a list inside an item follows it one level in
      const inner_ = /\\begin\{(itemize|enumerate|description)\}([\s\S]*)\\end\{\1\}/.exec(it);
      const own = inner_ ? it.slice(0, inner_.index) : it;
      const runs = trimRuns(inline(own, ctx));
      if (lead) runs.unshift({ t: lead + ' ', b: env === 'description' });
      blocks.push({ type: 'para', list: { kind: env === 'description' ? 'bullet' : kind, level, new: key }, runs });
      if (inner_) list(inner_[1], inner_[2], level + 1);
    }
    cont = true;
    first = false;
  };

  // the title, as \maketitle sets it
  const titleBlock = () => {
    flush();
    if (layout.titlePage) blocks.push({ type: 'titlepage' });
    // the title's look is written on its words as well as in the style, for a reader that doesn't look the style up:
    // \maketitle sets it in the body's font at \LARGE, not bold
    if (meta.title)
      blocks.push({
        type: 'para',
        style: 'Title',
        align: 'center',
        runs: trimRuns(inline(meta.title.text, ctx)).map((r) => (plain(r) ? { ...r, sz: titleSize } : r)),
      });
    if (meta.author)
      blocks.push({
        type: 'para',
        style: 'Subtitle',
        align: 'center',
        runs: trimRuns(inline(meta.author.text.replace(/\\and/g, '　'), ctx)),
      });
    const date = meta.date ? meta.date.text : '\\today';
    if (date.trim())
      blocks.push({ type: 'para', style: 'Subtitle', align: 'center', runs: trimRuns(inline(date, ctx)) });
    if (layout.titlePage) blocks.push({ type: 'pagebreak' });
    // the front pages a class numbers itself start counting after the title page
    if (layout.ownFront) blocks.push({ type: 'section', numbering: layout.frontNumbering });
  };
  const references = () => {
    flush();
    if (!tools.bib.length) return;
    const said = zh ? '参考文献' : book ? 'Bibliography' : 'References',
      listed = tocBib || tocNext || !!inContents(said);
    const word = asListed(said);
    blocks.push({
      type: 'para',
      style: listed ? 'Heading1' : 'HeadingPlain1',
      align: (headLook[1] ? headLook[1].center : zh) ? 'center' : undefined,
      runs: [{ t: word, ...(listed ? {} : { b: true, sz: headSize(1) }) }],
      level: 1,
    });
    if (listed) heads.push({ level: 1, text: word });
    tocNext = false;
    tools.bib.forEach((b, i) =>
      blocks.push({
        type: 'para',
        style: 'Bibliography',
        runs: [{ t: `[${i + 1}] ` }, ...trimRuns(inline(b.text, ctx))],
      })
    );
  };

  let i = 0,
    s = body;
  while (i < s.length) {
    // a blank line ends a paragraph
    if (s[i] === '\n' && /^\n[ \t]*\n/.test(s.slice(i, i + 40))) {
      flush();
      cont = false;
      i = s.indexOf('\n', i + 1) + 1;
      continue;
    }
    if (s.startsWith('\\[', i)) {
      const j = s.indexOf('\\]', i);
      afterDisplay('\\[', s.slice(i + 2, j));
      i = j + 2;
      continue;
    }
    if (s.startsWith('$$', i)) {
      const j = s.indexOf('$$', i + 2);
      afterDisplay('\\[', s.slice(i + 2, j));
      i = j + 2;
      continue;
    }
    if (s[i] !== '\\') {
      para.push(s[i]);
      i++;
      continue;
    }
    const m = /^\\([A-Za-z]+)(\*?)/.exec(s.slice(i));
    if (!m) {
      para.push(s.slice(i, i + 2));
      i += 2;
      continue;
    }
    const name = m[1],
      star = !!m[2],
      after = i + m[0].length;
    if (name === 'begin') {
      const e = arg(s, after),
        env = e.text.trim();
      const close = `\\end{${env}}`;
      // the end that belongs to this begin, past any of the same name inside it
      let depth = 1,
        j = e.end;
      const open = `\\begin{${env}}`;
      while (depth && j < s.length) {
        const a = s.indexOf(open, j),
          b = s.indexOf(close, j);
        if (b < 0) {
          j = s.length;
          break;
        }
        if (a >= 0 && a < b) {
          depth++;
          j = a + open.length;
        } else {
          depth--;
          j = b + (depth ? close.length : 0);
        }
      }
      const inner = s.slice(e.end, j),
        next = j + close.length;
      if (DISPLAY.includes(env)) afterDisplay(env, inner);
      else if (/^(figure|table|wrapfigure|sidewaystable)\*?$/.test(env)) {
        float(env.startsWith('table') || env === 'sidewaystable' ? 'table' : 'figure', inner);
        cont = true;
        first = false;
      } else if (/^(tabular\*?|tabularx|longtable)$/.test(env)) {
        flush();
        let k = 0;
        const o = opt(inner, k);
        if (o) k = o.end;
        if (env !== 'tabular' && env !== 'longtable') {
          const w = arg(inner, k);
          if (w) k = w.end;
        }
        const sp = arg(inner, k);
        blocks.push(tabular(sp ? inner.slice(sp.end) : inner, sp ? sp.text : ''));
        cont = true;
      } else if (env === 'itemize' || env === 'enumerate' || env === 'description') list(env, inner, 0);
      else if (env === 'abstract') {
        // an article's abstract: a small bold title over the text. A class that puts its abstract in the contents
        // sets it as a chapter of its own, with the keywords its setup gives under it
        flush();
        const said = zh ? '摘要' : 'Abstract';
        // the class's own name for it, as the contents have it ("中文摘要", "ABSTRACT")
        const entry = listedPlain.find((e) => (zh ? /摘要$/ : /^abstract$/i).test(squashed(e.title)));
        if (entry) {
          const words = asListed(
            entry.title.replace(/ /g, '') === squashed(entry.title) ? squashed(entry.title) : entry.title
          );
          blocks.push({
            type: 'para',
            style: 'Heading1',
            align: (headLook[1] ? headLook[1].center : true) ? 'center' : undefined,
            runs: [{ t: words }],
            level: 1,
          });
          heads.push({ level: 1, text: words });
        } else
          blocks.push({
            type: 'para',
            style: 'AbstractHeading',
            align: 'center',
            runs: [{ t: said, b: true, sz: Math.round(layout.pt * 2) }],
          });
        para.push(inner);
        flush();
        const kw = zh ? keyOf('ckeywords', 'keywords') : keyOf('ekeywords', 'keywords');
        if (kw && !/关键词|关键字|Keywords|Key words/i.test(inner)) {
          const list = kw.text
            .split(/\s*[,，;；]\s*/)
            .filter(Boolean)
            .join(zh ? '；' : ', ');
          blocks.push({
            type: 'para',
            noIndent: true,
            runs: [{ t: zh ? '关键词：' : 'Keywords: ', b: true }, ...trimRuns(inline(list, ctx))],
          });
        }
      } else if (env === 'thebibliography') {
        flush();
        tools.bib = bibOf(`\\begin{thebibliography}{}${inner}\\end{thebibliography}`);
        references();
      } else if (/^(titlepage|tikzpicture|comment)$/.test(env)) flush();
      else {
        // any other environment (center, quote, minipage …): its contents, read as if written here
        s = s.slice(0, i) + '\n\n' + inner + '\n\n' + s.slice(next);
        continue;
      }
      i = next;
      continue;
    }
    if (name in LEVELS && name !== 'part' && name !== 'paragraph') {
      flush();
      let k = after;
      const o = opt(s, k);
      if (o) k = o.end;
      const t = arg(s, k);
      k = t ? t.end : k;
      // a label right after the heading is the heading's
      const lab = /^\s*\\label\s*\{([^}]+)\}/.exec(s.slice(k));
      heading(name, star, t ? t.text : '', lab ? lab[1].trim() : null);
      i = lab ? k + lab[0].length : k;
      continue;
    }
    if (name === 'maketitle') {
      titleBlock();
      i = after;
      continue;
    }
    if (name === 'tableofcontents') {
      flush();
      toc.newPage = book;
      blocks.push(toc);
      i = after;
      continue;
    }
    if (name === 'bibliography' || name === 'printbibliography') {
      const t = name === 'bibliography' ? arg(s, after) : opt(s, after);
      references();
      i = t ? t.end : after;
      continue;
    }
    // where the page numbers turn roman, then arabic from 1 again: a section of its own in Word
    if (name === 'frontmatter') {
      numbered = false;
      flush();
      if (book) blocks.push({ type: 'section', numbering: layout.frontNumbering });
      i = after;
      continue;
    }
    if (name === 'mainmatter') {
      numbered = true;
      flush();
      if (book) blocks.push({ type: 'section', numbering: 'decimal' });
      i = after;
      continue;
    }
    if (name === 'pagenumbering') {
      const g = arg(s, after);
      flush();
      if (g && NUMBERING[g.text.trim()]) blocks.push({ type: 'section', numbering: NUMBERING[g.text.trim()] });
      i = g ? g.end : after;
      continue;
    }
    if (name === 'backmatter') {
      numbered = false;
      i = after;
      continue;
    }
    if (name === 'appendix') {
      appendix = true;
      count.chapter = 0;
      count.section = 0;
      i = after;
      continue;
    }
    if (name === 'newpage' || name === 'clearpage' || name === 'cleardoublepage') {
      flush();
      cont = false;
      blocks.push({ type: 'pagebreak' });
      i = after;
      continue;
    }
    if (name === 'noindent') {
      flush();
      noind = true;
      i = after;
      continue;
    }
    if (name === 'addcontentsline') {
      // \addcontentsline{toc}{…}{…} puts the unnumbered heading just before it in the contents, or the next one
      const a = arg(s, after),
        b = a && arg(s, a.end),
        c = b && arg(s, b.end);
      const last = blocks[blocks.length - 1];
      if (a && a.text.trim() === 'toc') {
        if (last && last.plain && !para.join('').trim()) {
          last.style = 'Heading' + last.level;
          if (last.level <= 3)
            heads.push({
              level: last.level,
              text: last.runs
                .filter(plain)
                .map((r) => r.t)
                .join(''),
            });
          delete last.plain;
        } else tocNext = true;
      }
      i = c ? c.end : after;
      continue;
    }
    if (
      /^(par|centering|bibliographystyle|nocite|listoffigures|listoftables|pagestyle|thispagestyle|setcounter|graphicspath)$/.test(
        name
      )
    ) {
      if (name === 'par') {
        flush();
        cont = false;
      }
      let k = after;
      for (let n = 0; n < 3; n++) {
        const g = arg(s, k);
        if (!g || /^(par|centering|listoffigures|listoftables)$/.test(name)) break;
        k = g.end;
      }
      i = k;
      continue;
    }
    para.push(m[0]);
    i = after;
  }
  flush();
  // cross-references: a field where the label is one Word has a bookmark for, the number as text otherwise
  const tie = (runs) => {
    for (const r of runs) {
      if (r.note) tie(r.note);
      if (r.ref) {
        if (targets.has(r.ref)) r.field = `REF ${targets.get(r.ref)} \\h`;
        delete r.ref;
      }
      if (r.pageref) {
        if (targets.has(r.pageref)) {
          r.field = `PAGEREF ${targets.get(r.pageref)} \\h`;
          r.t = '1';
        }
        delete r.pageref;
      }
    }
  };
  for (const b of blocks) {
    if (b.runs) tie(b.runs);
    if (b.type === 'table') for (const row of b.rows) for (const c of row.cells) for (const p of c.paras) tie(p.runs);
  }
  const runsOf = (text) => trimRuns(inline(text, ctx));
  const side = (o) => ({ l: runsOf(o.l), c: runsOf(o.c), r: runsOf(o.r) });
  const size = Math.round(layout.pt * 2);
  return {
    title: meta.title
      ? meta.title.text
          .replace(/\\[A-Za-z]+/g, '')
          .replace(/[{}]/g, '')
          .trim()
      : '',
    blocks,
    fonts: {
      latin: 'Times New Roman',
      east: zh ? '宋体' : 'Times New Roman',
      head: zh ? '黑体' : 'Times New Roman',
      size,
      zh,
      book,
    },
    layout: {
      ...layout,
      textWidth,
      headLook,
      head: side(layout.head),
      foot: side(layout.foot),
      headEven: layout.headEven && side(layout.headEven),
      footEven: layout.footEven && side(layout.footEven),
    },
  };
}
