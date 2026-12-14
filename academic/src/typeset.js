// ---------- a stand-in for the TeX engine: LaTeX.js sets the document as HTML, and main.js cuts it into A4 sheets ----------
// The pages normally come from the TeX engine as a PDF. LaTeX.js sets them where the engine isn't there, and sets each
// formula on its own (main.js katexOf: the formula beside the caret, a formula copied for Word, the Word copy).
// LaTeX.js knows only part of LaTeX, so before it reads the source a few things are rewritten here, always within the
// same line, so a line it complains about is the line the writer sees.
import { parse, HtmlGenerator } from 'latex.js';
import { readBib, layout, gb, ieee, people, plain } from './bib.js';

const MARK0 = 0xe000,
  OPEN = '',
  CLOSE = '';
// a line number written as private-use letters, which no font draws and no text contains
const mark = (n) => OPEN + String(n).replace(/\d/g, (d) => String.fromCharCode(MARK0 + +d)) + CLOSE;
const MARKS = /([-]+)/g;
const lineOf = (s) => +[...s].map((c) => c.charCodeAt(0) - MARK0).join('');

const DISPLAY = /\\begin\{(equation|align|gather|multline|eqnarray)(\*?)\}([\s\S]*?)\\end\{\1\2\}/g;
const INNER = { align: 'aligned', eqnarray: 'aligned', gather: 'gathered', multline: 'gathered', equation: '' };
const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

// what is set: the document, the line each part came from, and the references it cites
export function typeset(src, bibText) {
  const zh = /\\documentclass(\[[^\]]*\])?\{ctex/.test(src) || /\\usepackage(\[[^\]]*\])?\{(ctex|xeCJK)\}/.test(src);
  const lines = src.split('\n');
  const labels = new Map(),
    cites = [],
    displays = [];
  let style = 'plain',
    eq = 0;

  // LaTeX.js stops at \; inside maths, which KaTeX reads under its longer name
  src = src.replace(/\\;/g, '\\thickspace ');
  // display maths become \[ … \] with KaTeX's own environments inside, numbered here
  let text = src.replace(DISPLAY, (all, env, star, body, at) => {
    const line = src.slice(0, at).split('\n').length;
    let tag = '';
    if (!star) {
      eq++;
      tag = `\\tag{${eq}}`;
    }
    const inner = body
      .replace(/\\label\{([^}]*)\}/g, (_, l) => {
        labels.set(l, star ? '' : String(eq));
        return '';
      })
      .replace(/\\nonumber|\\notag/g, '');
    const wrap = INNER[env] ? `\\begin{${INNER[env]}}${inner}\\end{${INNER[env]}}` : inner;
    displays.push(line);
    return `\\[${wrap}${tag}\\]`;
  });

  // citations are numbered in the order they first appear
  text = text.replace(/\\cite\{([^}]*)\}/g, (_, keys) => {
    const nums = keys
      .split(',')
      .map((k) => k.trim())
      .filter(Boolean)
      .map((k) => {
        let i = cites.indexOf(k);
        if (i < 0) {
          cites.push(k);
          i = cites.length - 1;
        }
        return i + 1;
      });
    const t = `[${nums.join(', ')}]`;
    return zh ? `$^{${t}}$` : t;
  });
  text = text.replace(/\\ref\{([^}]*)\}/g, (_, l) => (labels.has(l) ? labels.get(l) || '?' : '??'));
  text = text.replace(/\\bibliographystyle\{([^}]*)\}/g, (_, s) => {
    style = s;
    return '';
  });
  text = text.replace(/\\bibliography\{[^}]*\}/g, '\\par DOTANYBIB\\par');

  // the classes and packages LaTeX.js doesn't know: Chinese classes are set as the standard ones
  text = text.replace(
    /\\documentclass(\[[^\]]*\])?\{ctex(art|rep|book)\}/,
    (_, o, k) => `\\documentclass${o || ''}{${k === 'rep' ? 'report' : k === 'book' ? 'book' : 'article'}}`
  );
  text = text.replace(
    /^[ \t]*\\(usepackage|geometry|hypersetup|setmainfont|setCJKmainfont)(\[[^\]]*\])?\{[^}]*\}.*$/gm,
    ''
  );
  // LaTeX.js writes \today with the weekday and always in English; TeX writes "December 14, 2026", ctex
  // "2026 年 12 月 14 日". \maketitle without \date uses \today, so the date is named before \begin{document},
  // on that line
  const now = new Date();
  const today = zh
    ? `${now.getFullYear()} 年 ${now.getMonth() + 1} 月 ${now.getDate()} 日`
    : now.toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' });
  text = text.replace(/\\today(?![a-zA-Z@])\s*/g, today);
  if (!/^[^%\n]*\\date\s*[{[]/m.test(text)) text = text.replace(/\\begin\{document\}/, `\\date{${today}}$&`);

  // a mark at the start of every line of words, so a click on the page finds its line again
  const out = text.split('\n');
  let inMath = false,
    inDoc = false;
  for (let i = 0; i < out.length; i++) {
    const l = out[i],
      n = i + 1;
    if (/\\begin\{document\}/.test(l)) {
      inDoc = true;
      continue;
    }
    if (!inDoc) continue;
    if (/\\\[/.test(l)) inMath = true;
    const wasMath = inMath;
    if (/\\\]/.test(l)) inMath = false;
    if (wasMath || /^\s*(%|$)/.test(l)) continue;
    const head =
      /^(\s*\\(?:(?:sub)*section|paragraph|subparagraph|chapter|title)\*?\{)/.exec(l) || /^(\s*\\item\s*)/.exec(l);
    if (head) out[i] = head[1] + mark(n) + l.slice(head[1].length);
    else if (!/^\s*\\/.test(l)) out[i] = l.replace(/^(\s*)/, '$1' + mark(n));
  }
  text = out.join('\n');

  const gen = new HtmlGenerator({ hyphenate: false });
  const doc = parse(text, { generator: gen });
  const frag = doc.domFragment();
  // KaTeX draws a formula it can't read in red and carries on; TeX would stop, so this stops too
  const bad = frag.querySelector('.katex-error');
  if (bad) throw new Error(bad.getAttribute('title') || bad.textContent);
  // an unknown command inside a formula comes back as its own name, in red
  const red = frag.querySelector('mstyle[mathcolor="#cc0000"]');
  if (red) throw new Error('Undefined control sequence: ' + red.textContent.trim());
  // LaTeX.js names the parts of a document in English; a Chinese document uses ctex's words
  if (zh)
    frag.querySelectorAll('.abstract .title, .abstract > h3').forEach((h) => {
      h.textContent = '摘要';
    });

  // the references, set by the program's own rules for the style the document asks for
  const bib = readBib(bibText || ''),
    byKey = new Map(bib.map((e) => [e.key, e]));
  const used = cites.map((k) => byKey.get(k)).filter(Boolean);
  const bibHtml = used
    .map((e, i) => {
      const r = /gbt7714/i.test(style) ? gb(e) : ieee(e);
      return `<div class="tx-ref"><span class="n">[${i + 1}]</span><span>${r.html}</span></div>`;
    })
    .join('');
  for (const p of frag.querySelectorAll('p')) {
    if (p.textContent.trim() !== 'DOTANYBIB') continue;
    const box = document.createElement('div');
    box.className = 'tx-bib';
    box.innerHTML = `<h2 class="tx-bib-h">${zh ? '参考文献' : 'References'}</h2>${bibHtml}`;
    p.replaceWith(box);
  }

  // the marks become empty spans that remember their line
  const walker = document.createTreeWalker(frag, NodeFilter.SHOW_TEXT);
  const hits = [];
  for (let t = walker.nextNode(); t; t = walker.nextNode()) if (t.data.includes(OPEN)) hits.push(t);
  for (const t of hits) {
    const parts = t.data.split(MARKS),
      bits = [];
    // split() with one group gives text, line, text, line …
    parts.forEach((s, i) => {
      if (i % 2) {
        const sp = document.createElement('span');
        sp.className = 'sl';
        sp.dataset.l = lineOf(s);
        bits.push(sp);
      } else if (s) bits.push(document.createTextNode(s));
    });
    t.replaceWith(...bits);
  }
  frag.querySelectorAll('.katex-display').forEach((d, i) => {
    if (displays[i]) d.dataset.l = displays[i];
  });
  const titleLine = lines.findIndex((l) => /\\title\{/.test(l)) + 1;
  const title = frag.querySelector('.title');
  if (title && titleLine) title.dataset.l = titleLine;

  const size = (/\\documentclass\[[^\]]*?(1[012])pt/.exec(src) || [])[1] || '10';
  return { frag, size: size + 'pt', zh, cites: used.length, missing: cites.filter((k) => !byKey.has(k)) };
}

// ---------- errors, said in words: the line, and what is wrong there ----------
const KNOWN = [
  'alpha',
  'beta',
  'gamma',
  'delta',
  'epsilon',
  'varepsilon',
  'theta',
  'lambda',
  'mu',
  'pi',
  'rho',
  'sigma',
  'tau',
  'phi',
  'varphi',
  'omega',
  'Delta',
  'Omega',
  'frac',
  'sqrt',
  'sum',
  'int',
  'lim',
  'infty',
  'partial',
  'nabla',
  'cdot',
  'times',
  'mathrm',
  'mathbf',
  'left',
  'right',
  'section',
  'subsection',
  'paragraph',
  'cite',
  'ref',
  'label',
  'begin',
  'end',
  'item',
  'textbf',
  'textit',
  'emph',
  'maketitle',
  'quad',
  'qquad',
  'approx',
  'leq',
  'geq',
  'neq',
  'ln',
  'log',
  'exp',
];
function near(word) {
  let best = null,
    bd = 3;
  for (const k of KNOWN) {
    const a = word,
      b = k,
      d = Array.from({ length: a.length + 1 }, (_, i) => [i]);
    for (let j = 1; j <= b.length; j++) d[0][j] = j;
    for (let i = 1; i <= a.length; i++)
      for (let j = 1; j <= b.length; j++)
        d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    if (d[a.length][b.length] < bd) {
      bd = d[a.length][b.length];
      best = k;
    }
  }
  return best;
}
// LaTeX.js and KaTeX each describe a problem in their own way; both are turned into one sentence with a line
export function explain(err, src) {
  const msg = String((err && err.message) || err);
  let line = err && err.location && err.location.start ? err.location.start.line : 0;
  const cmd =
    /(?:unknown macro|Undefined control sequence)[^\\]*\\?([A-Za-z]+)/i.exec(msg)
    || /macro\s*[:'"]?\s*\\([A-Za-z]+)/i.exec(msg);
  const find = (re) => {
    const i = src.split('\n').findIndex((l) => re.test(l));
    return i + 1;
  };
  if (cmd) {
    if (!line) line = find(new RegExp('\\\\' + cmd[1] + '(?![A-Za-z])'));
    const guess = near(cmd[1]);
    return { line, key: guess ? 'unknownGuess' : 'unknown', cmd: cmd[1], guess };
  }
  if (/KaTeX|Expected|Unexpected end|Missing/i.test(msg) && /[{}]|group|brace/i.test(msg))
    return { line, key: 'braces' };
  if (/\$/.test(msg) && /math/i.test(msg)) return { line, key: 'dollar' };
  if (/environment|\\end/i.test(msg)) {
    const env = /environment\s+['"]?(\w+)/i.exec(msg);
    return { line, key: 'env', env: env ? env[1] : '' };
  }
  return { line, key: 'other' };
}

export { people, plain, layout };
