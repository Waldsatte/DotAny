// Word's one-line way of writing an equation (its "linear format", UnicodeMath): read into a tree, written out as
// MathML for the page to draw and as Office Math (OMML) for the Word file. Pure, so it can be tested under Node.
// What it takes:
//   a/b          a fraction; a space ends what it takes: 1/2 μ is a half times μ, (a+b)/c puts a+b on top
//   x^2  x_i     scripts; brackets around a script, a fraction's part or a root are dropped: x^(10) is x to the 10
//   √x  √(n&x)   a root, with its degree before &
//   ∑_(i=1)^n▒x  a sum, product or integral with its limits, and after ▒ what it applies to
//   (…) […] {…}  brackets that grow with what they hold; 〖…〗 groups without brackets
//   ■(a&b@c&d)   a matrix: & between cells, @ between rows
//   █(x&=a@&=b)  rows lined up at their & marks
//   sin x        function names stay upright; lim_(x→0) puts the limit under the name
//   "words"      words in an equation
//   \^ \/ …      a sign written as itself, not read as structure
// LaTeX that people type out of habit is taken too: \alpha, \frac{a}{b}, \sqrt{x}, x^{10}.
// It never fails: half-typed input draws as far as it goes, with an empty box where a part is still missing.

const SUP = {
  '⁰': '0',
  '¹': '1',
  '²': '2',
  '³': '3',
  '⁴': '4',
  '⁵': '5',
  '⁶': '6',
  '⁷': '7',
  '⁸': '8',
  '⁹': '9',
  '⁺': '+',
  '⁻': '-',
  '⁼': '=',
  '⁽': '(',
  '⁾': ')',
  'ⁿ': 'n',
  'ⁱ': 'i',
};
const SUB = {
  '₀': '0',
  '₁': '1',
  '₂': '2',
  '₃': '3',
  '₄': '4',
  '₅': '5',
  '₆': '6',
  '₇': '7',
  '₈': '8',
  '₉': '9',
  '₊': '+',
  '₋': '-',
  '₌': '=',
  '₍': '(',
  '₎': ')',
};

// LaTeX names, turned into their signs as they are typed (as Word does) and when read
export const LATEX = {
  alpha: 'α',
  beta: 'β',
  gamma: 'γ',
  delta: 'δ',
  epsilon: 'ε',
  varepsilon: 'ε',
  zeta: 'ζ',
  eta: 'η',
  theta: 'θ',
  iota: 'ι',
  kappa: 'κ',
  lambda: 'λ',
  mu: 'μ',
  nu: 'ν',
  xi: 'ξ',
  pi: 'π',
  rho: 'ρ',
  sigma: 'σ',
  tau: 'τ',
  upsilon: 'υ',
  phi: 'ϕ',
  varphi: 'φ',
  chi: 'χ',
  psi: 'ψ',
  omega: 'ω',
  Gamma: 'Γ',
  Delta: 'Δ',
  Theta: 'Θ',
  Lambda: 'Λ',
  Xi: 'Ξ',
  Pi: 'Π',
  Sigma: 'Σ',
  Phi: 'Φ',
  Psi: 'Ψ',
  Omega: 'Ω',
  sum: '∑',
  prod: '∏',
  int: '∫',
  iint: '∬',
  oint: '∮',
  cdot: '⋅',
  times: '×',
  div: '÷',
  pm: '±',
  mp: '∓',
  le: '≤',
  leq: '≤',
  ge: '≥',
  geq: '≥',
  ne: '≠',
  neq: '≠',
  approx: '≈',
  equiv: '≡',
  sim: '∼',
  propto: '∝',
  infty: '∞',
  partial: '∂',
  nabla: '∇',
  to: '→',
  rightarrow: '→',
  leftarrow: '←',
  Rightarrow: '⇒',
  in: '∈',
  notin: '∉',
  subset: '⊂',
  cup: '∪',
  cap: '∩',
  forall: '∀',
  exists: '∃',
  degree: '°',
  ldots: '…',
  cdots: '⋯',
  matrix: '■',
  eqarray: '█',
};

// the same names Word's files set upright (the Word reader in shared/words keeps this list too)
const FN = new Set(
  'sin cos tan cot sec csc sinh cosh tanh arcsin arccos arctan ln log lg exp lim max min sup inf det dim ker deg arg gcd'.split(
    ' '
  )
);
// names whose limit goes under them
const UNDER = new Set(['lim', 'max', 'min', 'sup', 'inf']);
const OPEN = { '(': ')', '[': ']', '{': '}', '⟨': '⟩', '⌊': '⌋', '⌈': '⌉', '〖': '〗' };
const CLOSE = new Set(Object.values(OPEN));
const NARY = new Set('∑∏∐∫∬∭∮⋃⋂'.split(''));
const BESIDE = new Set('∫∬∭∮'.split('')); // an integral's limits go beside it
const ROOT = { '√': null, '∛': '3', '∜': '4' };
const UPRIGHT = /[ΓΔΘΛΞΠΣΥΦΨΩ]/; // Word sets capital Greek upright

const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const escAttr = (s) => esc(s).replace(/"/g, '&quot;');

// ---------- the characters as words ----------
function tokens(src) {
  const out = [];
  const chars = [...src];
  for (let i = 0; i < chars.length;) {
    const c = chars[i];
    if (c === '\\') {
      let j = i + 1;
      while (j < chars.length && /[A-Za-z]/.test(chars[j])) j++;
      const name = chars.slice(i + 1, j).join('');
      if (LATEX[name]) {
        // the sign takes the name's place, and is read as if it had been typed
        chars.splice(i, j - i, LATEX[name]);
        continue;
      }
      if (name === 'frac') out.push({ t: 'frac' });
      else if (name === 'sqrt') out.push({ t: 'root', v: null });
      else if (FN.has(name)) out.push({ t: 'fn', v: name });
      else if (name === '' && j < chars.length) out.push({ t: 'op', v: chars[j++] });
      i = j;
      continue;
    }
    // superscript and subscript digits as typed (x²) are scripts written out
    const small = SUP[c] ? SUP : SUB[c] ? SUB : null;
    if (small) {
      let j = i;
      while (j < chars.length && small[chars[j]]) j++;
      const written = [small === SUP ? '^' : '_', '(', ...chars.slice(i, j).map((x) => small[x]), ')'];
      chars.splice(i, j - i, ...written);
      continue;
    }
    if (/\s/.test(c)) {
      while (i < chars.length && /\s/.test(chars[i])) i++;
      out.push({ t: 'space' });
    } else if (/[0-9]/.test(c) || (c === '.' && /[0-9]/.test(chars[i + 1] || ''))) {
      let j = i;
      while (j < chars.length && (/[0-9]/.test(chars[j]) || (chars[j] === '.' && /[0-9]/.test(chars[j + 1] || ''))))
        j++;
      out.push({ t: 'num', v: chars.slice(i, j).join('') });
      i = j;
    } else if (/[A-Za-z]/.test(c)) {
      let j = i;
      while (j < chars.length && /[A-Za-z]/.test(chars[j])) j++;
      const word = chars.slice(i, j).join('');
      if (FN.has(word)) out.push({ t: 'fn', v: word });
      else for (const ch of word) out.push({ t: 'id', v: ch });
      i = j;
    } else if (c === '"') {
      let j = i + 1;
      while (j < chars.length && chars[j] !== '"') j++;
      out.push({ t: 'text', v: chars.slice(i + 1, j).join('') });
      i = j + 1;
    } else {
      i++;
      if (c === '⁡')
        out.push({ t: 'apply' }); // the invisible "function of" Word puts after a function's name
      else if (c === '▒') out.push({ t: 'body' });
      else if (c === '^') out.push({ t: 'sup' });
      else if (c === '_') out.push({ t: 'sub' });
      else if (c === '/') out.push({ t: 'over' });
      else if (c === '&') out.push({ t: 'amp' });
      else if (c === '@') out.push({ t: 'at' });
      else if (OPEN[c]) out.push({ t: 'open', v: c });
      else if (CLOSE.has(c)) out.push({ t: 'close', v: c });
      else if (c in ROOT) out.push({ t: 'root', v: ROOT[c] });
      else if (NARY.has(c)) out.push({ t: 'nary', v: c });
      else if (c === '■') out.push({ t: 'matrix' });
      else if (c === '█') out.push({ t: 'eqarr' });
      else if (/\p{L}/u.test(c) || c === '∞' || c === '∂' || c === '∇') out.push({ t: 'id', v: c });
      else out.push({ t: 'op', v: c });
    }
  }
  return out;
}

// ---------- the words as a tree ----------
// A row is a list of nodes:
//   { k: 'num'|'id'|'fn'|'text'|'op', v }      a leaf; an op that is a bracket on its own keeps the size of the text
//   { k: 'fence', open, close, row }           brackets that grow; 〖〗 draws none
//   { k: 'frac', num, den }   { k: 'root', deg, row }   { k: 'scripts', base, sub, sup }   { k: 'under', base, lim }
//   { k: 'nary', v, sub, sup, body }           body: the node it applies to, or null
//   { k: 'func', name, body }                  name: a fn, or one with scripts or a limit under it
//   { k: 'table', eqarr, rows }                rows of cells, each a row
// The reader works on items: { k: 'atom', n, group } for a part (group: a bracket's row, dropped where brackets are
// only grouping), or the marks between parts: 'space', 'over', 'amp', 'at'.
class Reader {
  constructor(toks) {
    this.k = toks;
    this.i = 0;
  }
  peek() {
    return this.k[this.i];
  }
  next() {
    return this.k[this.i++];
  }

  // a run of parts up to the bracket that closes it (or the end)
  seq(close) {
    const items = [];
    for (let t = this.peek(); t; t = this.peek()) {
      if (t.t === 'close') {
        if (close) return items;
        this.next();
        items.push(atom({ k: 'op', v: t.v, fixed: true }));
        continue;
      }
      if (t.t === 'space') {
        this.next();
        items.push({ k: 'space' });
        continue;
      }
      if (t.t === 'over' || t.t === 'amp' || t.t === 'at') {
        this.next();
        items.push({ k: t.t });
        continue;
      }
      if (t.t === 'op') {
        this.next();
        items.push(atom({ k: 'op', v: t.v, fixed: t.v === '|' || t.v === '‖' }));
        continue;
      }
      if (t.t === 'apply' || t.t === 'body') {
        this.next();
        continue;
      }
      if (t.t === 'sup' || t.t === 'sub') {
        // a script with nothing before it: on an empty box
        items.push(this.scripts(atom(null)));
        continue;
      }
      const a = this.atom();
      if (a) items.push(a);
      else this.next();
    }
    return items;
  }

  // one part, with any scripts after it; a function's name takes what it applies to
  atom() {
    const t = this.peek();
    const base = this.base();
    if (!base || base.nary) return base;
    if (t.t === 'fn') return this.func(base);
    return this.scripts(base);
  }

  func(name) {
    let n = name.n;
    if (UNDER.has(n.v) && this.peek() && this.peek().t === 'sub') {
      this.next();
      n = { k: 'under', base: n, lim: render(this.operandItems()) };
    }
    n = this.scripts(atom(n)).n;
    const body = this.bodyAfter();
    // a name with nothing after it is only upright letters (with its scripts or limit)
    return body ? atom({ k: 'func', name: n, body }) : atom(n);
  }

  // what a sum or a function applies to: after ▒ (or Word's invisible ⁡) the next part, or the part right after it
  bodyAfter() {
    let t = this.peek();
    if (t && (t.t === 'body' || t.t === 'apply')) {
      this.next();
      t = this.peek();
    } else if (t && t.t === 'space') {
      const after = this.k[this.i + 1];
      if (!after || !startsAtom(after)) return null;
      this.next();
      t = after;
    }
    if (!t || !startsAtom(t)) return null;
    const a = this.atom();
    return a ? a.n : null;
  }

  base() {
    const t = this.peek();
    if (!t) return null;
    switch (t.t) {
      case 'num':
        this.next();
        return atom({ k: 'num', v: t.v });
      case 'id':
        this.next();
        return atom({ k: 'id', v: t.v });
      case 'fn':
        this.next();
        return atom({ k: 'fn', v: t.v });
      case 'text':
        this.next();
        return atom({ k: 'text', v: t.v });
      case 'open': {
        this.next();
        const inner = this.seq(true);
        const close = this.peek() && this.peek().t === 'close' ? this.next().v : OPEN[t.v];
        const a = atom({ k: 'fence', open: t.v, close, row: render(inner) });
        a.group = inner;
        return a;
      }
      case 'root': {
        this.next();
        const arg = this.operandItems();
        const amp = arg.findIndex((x) => x.k === 'amp');
        const deg = amp >= 0 ? render(arg.slice(0, amp)) : t.v ? [{ k: 'num', v: t.v }] : null;
        return atom({ k: 'root', deg, row: render(amp >= 0 ? arg.slice(amp + 1) : arg) });
      }
      case 'frac': {
        this.next();
        const num = render(this.operandItems()),
          den = render(this.operandItems());
        return atom({ k: 'frac', num, den });
      }
      case 'nary': {
        this.next();
        const lim = { sub: null, sup: null };
        while (this.peek() && (this.peek().t === 'sub' || this.peek().t === 'sup')) {
          const s = this.next().t;
          lim[s] = render(this.operandItems());
        }
        const a = atom({ k: 'nary', v: t.v, sub: lim.sub, sup: lim.sup, body: this.bodyAfter() });
        a.nary = true;
        return a;
      }
      case 'matrix':
      case 'eqarr': {
        this.next();
        return atom({ k: 'table', eqarr: t.t === 'eqarr', rows: this.cellsOf() });
      }
      default:
        return null;
    }
  }

  // what a ■ or █ holds: its rows (at @) cut into cells (at &)
  cellsOf() {
    if (!this.peek() || this.peek().t !== 'open') return [[[]]];
    this.next();
    const inner = this.seq(true);
    if (this.peek() && this.peek().t === 'close') this.next();
    const rows = [[[]]];
    for (const x of inner) {
      if (x.k === 'at') rows.push([[]]);
      else if (x.k === 'amp') rows[rows.length - 1].push([]);
      else rows[rows.length - 1][rows[rows.length - 1].length - 1].push(x);
    }
    return rows.map((r) => r.map((c) => render(c)));
  }

  // the part after ^, _, √ or \frac: one part without scripts, its brackets dropped; braces too, as LaTeX writes them.
  // A run of letters and digits is taken whole, as Word takes it: V_GS, C_ox, x^10.
  operandItems() {
    const t = this.peek();
    // a sign before a number goes up with it: 10^-3
    const after = this.k[this.i + 1];
    if (t && t.t === 'op' && /^[-+−±]$/.test(t.v) && after && (after.t === 'num' || after.t === 'id')) {
      this.next();
      return [atom({ k: 'op', v: t.v }), ...this.operandItems()];
    }
    if (!t || t.t === 'space' || t.t === 'op' || t.t === 'close' || t.t === 'over') return [];
    const plain = t.t === 'id' || t.t === 'num';
    const b = this.base();
    if (!b) return [];
    if (!plain) return b.group || [b];
    const run = [b];
    while (this.peek() && (this.peek().t === 'id' || this.peek().t === 'num')) run.push(this.base());
    return run;
  }

  scripts(base) {
    let sub = null,
      sup = null;
    while (this.peek() && (this.peek().t === 'sub' || this.peek().t === 'sup')) {
      const s = this.next().t;
      const v = render(this.operandItems());
      if (s === 'sub' && sub == null) sub = v;
      else if (s === 'sup' && sup == null) sup = v;
    }
    if (sub == null && sup == null) return base;
    return atom({ k: 'scripts', base: base.n, sub, sup });
  }
}

const atom = (n) => ({ k: 'atom', n });
const startsAtom = (t) => !['space', 'op', 'close', 'over', 'amp', 'at', 'sup', 'sub', 'apply', 'body'].includes(t.t);

// parts into a row: a / takes the parts touching it on each side (a space or a sign ends them), brackets dropped
function render(items) {
  const out = [];
  for (let i = 0; i < items.length; i++) {
    const x = items[i];
    if (x.k !== 'over') {
      out.push(x);
      continue;
    }
    const num = [];
    while (out.length && out[out.length - 1].k === 'atom') num.unshift(out.pop());
    const den = [];
    while (i + 1 < items.length && items[i + 1].k === 'atom') den.push(items[++i]);
    const part = (xs) => render(xs.length === 1 && xs[0].group ? xs[0].group : xs);
    out.push(atom({ k: 'frac', num: part(num), den: part(den) }));
  }
  return out.filter((x) => x.k === 'atom' && x.n).map((x) => x.n);
}

/** One equation in the linear format, as its tree: a row. */
export const parse = (src) => render(new Reader(tokens(src)).seq(false));

// ---------- MathML, for the page ----------
const SLOT = '<mi class="slot">⬚</mi>';
const mrow = (row) => `<mrow>${row && row.length ? row.map(ml).join('') : SLOT}</mrow>`;

function ml(n) {
  switch (n.k) {
    case 'num':
      return `<mn>${esc(n.v)}</mn>`;
    case 'id':
      return UPRIGHT.test(n.v) ? `<mi mathvariant="normal">${esc(n.v)}</mi>` : `<mi>${esc(n.v)}</mi>`;
    case 'fn':
      return `<mi>${esc(n.v)}</mi>`;
    case 'text':
      return `<mtext>${esc(n.v)}</mtext>`;
    case 'op': {
      const v = n.v === '-' ? '−' : n.v === '*' ? '∗' : n.v;
      return n.fixed ? `<mo stretchy="false">${esc(v)}</mo>` : `<mo>${esc(v)}</mo>`;
    }
    case 'fence': {
      const body = n.row.map(ml).join('');
      if (n.open === '〖') return `<mrow>${body}</mrow>`;
      return `<mrow><mo fence="true" form="prefix">${esc(n.open)}</mo>${body}<mo fence="true" form="postfix">${esc(n.close)}</mo></mrow>`;
    }
    case 'frac':
      return `<mfrac>${mrow(n.num)}${mrow(n.den)}</mfrac>`;
    case 'root':
      return n.deg ? `<mroot>${mrow(n.row)}${mrow(n.deg)}</mroot>` : `<msqrt>${mrow(n.row)}</msqrt>`;
    case 'scripts': {
      const b = `<mrow>${n.base ? ml(n.base) : SLOT}</mrow>`;
      if (n.sub && n.sup) return `<msubsup>${b}${mrow(n.sub)}${mrow(n.sup)}</msubsup>`;
      return n.sub ? `<msub>${b}${mrow(n.sub)}</msub>` : `<msup>${b}${mrow(n.sup)}</msup>`;
    }
    case 'under':
      return `<munder><mrow>${ml(n.base)}</mrow>${mrow(n.lim)}</munder>`;
    case 'nary': {
      const op = `<mo>${esc(n.v)}</mo>`;
      const beside = BESIDE.has(n.v);
      let big = op;
      if (n.sub && n.sup)
        big = beside
          ? `<msubsup>${op}${mrow(n.sub)}${mrow(n.sup)}</msubsup>`
          : `<munderover>${op}${mrow(n.sub)}${mrow(n.sup)}</munderover>`;
      else if (n.sub) big = beside ? `<msub>${op}${mrow(n.sub)}</msub>` : `<munder>${op}${mrow(n.sub)}</munder>`;
      else if (n.sup) big = beside ? `<msup>${op}${mrow(n.sup)}</msup>` : `<mover>${op}${mrow(n.sup)}</mover>`;
      return `<mrow>${big}${n.body ? ml(n.body) : ''}</mrow>`;
    }
    case 'func':
      return `<mrow>${ml(n.name)}<mo>⁡</mo>${n.body ? ml(n.body) : ''}</mrow>`;
    case 'table': {
      // an empty cell of lined-up rows is a row that goes on from the mark, not a gap to fill
      const cell = (c) => `<mtd><mrow>${c.length ? c.map(ml).join('') : n.eqarr ? '' : SLOT}</mrow></mtd>`;
      const attrs = n.eqarr && n.rows.some((r) => r.length > 1) ? ' columnalign="right left"' : '';
      const row = (r) => {
        const { cells, number } = n.eqarr ? numbered(r) : { cells: r };
        if (!number) return `<mtr>${cells.map(cell).join('')}</mtr>`;
        return `<mlabeledtr><mtd><mrow>${number.map(ml).join('')}</mrow></mtd>${cells.map(cell).join('')}</mlabeledtr>`;
      };
      return `<mtable${attrs}>${n.rows.map(row).join('')}</mtable>`;
    }
    default:
      return '';
  }
}

// a row of lined-up rows cut at its first #: what follows is the equation's number, which Word sets at the right
// margin. It becomes the row's label (mlabeledtr, label first), as the reader gives a Word file's numbered equation.
function numbered(row) {
  for (let i = 0; i < row.length; i++) {
    const at = row[i].findIndex((x) => x.k === 'op' && x.v === '#');
    if (at < 0) continue;
    return {
      cells: [...row.slice(0, i), row[i].slice(0, at)],
      number: [row[i].slice(at + 1), ...row.slice(i + 1)].flat(),
    };
  }
  return { cells: row, number: null };
}

/** One equation in the linear format, as a MathML element's source. `display` sets it on a line of its own. */
export function toMathML(src, display = false) {
  const row = parse(src);
  const body = row.length ? row.map(ml).join('') : SLOT;
  return `<math xmlns="http://www.w3.org/1998/Math/MathML"${display ? ' display="block"' : ''}><mrow>${body}</mrow></math>`;
}

// ---------- Office Math, for the Word file ----------
const OMML_NS = 'http://schemas.openxmlformats.org/officeDocument/2006/math';
// Word's own look for a new equation, which a file without equations has none of
export const WORD_LOOK = '<w:rPr><w:rFonts w:ascii="Cambria Math" w:hAnsi="Cambria Math"/></w:rPr>';

function omml(row, look) {
  let out = '',
    plain = ''; // letters, digits and signs go into one run, as Word writes them
  const flush = () => {
    if (plain) out += `<m:r>${look}<m:t>${esc(plain)}</m:t></m:r>`;
    plain = '';
  };
  const part = (name, r) => `<m:${name}>${omml(r || [], look)}</m:${name}>`;
  const one = (n) => omml(n ? [n] : [], look);
  for (const n of row) {
    if (n.k === 'num' || n.k === 'id' || n.k === 'op') {
      plain += n.v;
      continue;
    }
    flush();
    switch (n.k) {
      case 'fn':
        out += `<m:r><m:rPr><m:sty m:val="p"/></m:rPr>${look}<m:t>${esc(n.v)}</m:t></m:r>`;
        break;
      case 'text':
        out += `<m:r><m:rPr><m:nor/></m:rPr><m:t xml:space="preserve">${esc(n.v)}</m:t></m:r>`;
        break;
      case 'fence':
        if (n.open === '〖') out += omml(n.row, look);
        else {
          const beg = n.open === '(' ? '' : `<m:begChr m:val="${escAttr(n.open)}"/>`;
          const end = n.close === ')' ? '' : `<m:endChr m:val="${escAttr(n.close)}"/>`;
          out += `<m:d>${beg || end ? `<m:dPr>${beg}${end}</m:dPr>` : ''}${part('e', n.row)}</m:d>`;
        }
        break;
      case 'frac':
        out += `<m:f>${part('num', n.num)}${part('den', n.den)}</m:f>`;
        break;
      case 'root':
        out += n.deg
          ? `<m:rad>${part('deg', n.deg)}${part('e', n.row)}</m:rad>`
          : `<m:rad><m:radPr><m:degHide m:val="1"/></m:radPr><m:deg/>${part('e', n.row)}</m:rad>`;
        break;
      case 'scripts': {
        const name = n.sub && n.sup ? 'sSubSup' : n.sub ? 'sSub' : 'sSup';
        out += `<m:${name}><m:e>${one(n.base)}</m:e>${n.sub ? part('sub', n.sub) : ''}${n.sup ? part('sup', n.sup) : ''}</m:${name}>`;
        break;
      }
      case 'under':
        out += `<m:limLow><m:e>${one(n.base)}</m:e>${part('lim', n.lim)}</m:limLow>`;
        break;
      case 'nary': {
        // limits placed as the page draws them, whatever the file's default
        const props =
          (n.v === '∫' ? '' : `<m:chr m:val="${escAttr(n.v)}"/>`)
          + `<m:limLoc m:val="${BESIDE.has(n.v) ? 'subSup' : 'undOvr'}"/>`
          + (n.sub ? '' : '<m:subHide m:val="1"/>')
          + (n.sup ? '' : '<m:supHide m:val="1"/>');
        out += `<m:nary><m:naryPr>${props}</m:naryPr>${part('sub', n.sub)}${part('sup', n.sup)}<m:e>${one(n.body)}</m:e></m:nary>`;
        break;
      }
      case 'func':
        out += `<m:func><m:fName>${one(n.name)}</m:fName><m:e>${one(n.body)}</m:e></m:func>`;
        break;
      case 'table':
        if (n.eqarr) {
          // the & marks stay in the rows' words, where Word lines them up
          const amp = `<m:r>${look}<m:t>&amp;</m:t></m:r>`;
          out += `<m:eqArr>${n.rows.map((r) => `<m:e>${r.map((c) => omml(c, look)).join(amp)}</m:e>`).join('')}</m:eqArr>`;
        } else {
          // every row as wide as the widest, as Word's matrices are
          const cols = Math.max(...n.rows.map((r) => r.length));
          const props = `<m:mPr><m:mcs><m:mc><m:mcPr><m:count m:val="${cols}"/><m:mcJc m:val="center"/></m:mcPr></m:mc></m:mcs></m:mPr>`;
          const rowXml = (r) =>
            `<m:mr>${[...r, ...Array(cols - r.length).fill([])].map((c) => part('e', c)).join('')}</m:mr>`;
          out += `<m:m>${props}${n.rows.map(rowXml).join('')}</m:m>`;
        }
        break;
      default:
    }
  }
  flush();
  return out;
}

/**
 * One equation in the linear format as Word's: an `m:oMath`, or an `m:oMathPara` when `display`. `look` is the run
 * properties its words take (the file's own equation's, so an edit keeps its font and size); `paraPr` the properties
 * of an equation on a line of its own. It names its own namespace: a document without equations hasn't declared it.
 */
export function toOMML(src, { display = false, look = WORD_LOOK, paraPr = '' } = {}) {
  const ns = ` xmlns:m="${OMML_NS}"`;
  const math = (attrs) => `<m:oMath${attrs}>${omml(parse(src), look)}</m:oMath>`;
  return display ? `<m:oMathPara${ns}>${paraPr}${math('')}</m:oMathPara>` : math(ns);
}

/** The run properties a file's equation's words share, to write an edit of it with; Word's own when it has none. */
export function lookOf(omml) {
  for (const m of (omml || '').matchAll(/<m:r>([\s\S]*?)<\/m:r>/g)) {
    if (m[1].includes('<m:nor')) continue;
    const w = /<w:rPr\/>|<w:rPr>[\s\S]*?<\/w:rPr>/.exec(m[1]);
    return w ? w[0] : '';
  }
  return WORD_LOOK;
}

/** The properties of an equation on a line of its own (how it is aligned), kept through an edit. */
export const paraPrOf = (omml) => (/<m:oMathParaPr>[\s\S]*?<\/m:oMathParaPr>/.exec(omml || '') || [''])[0];

/**
 * The file's own equation, set among words or on a line of its own: Word's `m:oMath` goes into or out of an
 * `m:oMathPara` as it is, so nothing else about it changes.
 */
export function placed(omml, display) {
  const isPara = /^<m:oMathPara\b/.test(omml);
  if (isPara === display) return omml;
  if (display) return `<m:oMathPara>${omml}</m:oMathPara>`;
  const inner = /<m:oMath\b[\s\S]*<\/m:oMath>/.exec(omml);
  return inner ? inner[0] : omml;
}

/**
 * A LaTeX name just finished in the edit line, turned into its sign: `\alpha` followed by a space or a sign becomes
 * α (the space is used up, as in Word). Returns the new text and caret, or null when there is nothing to turn.
 */
export function autocorrect(text, caret) {
  const before = text.slice(0, caret);
  const m = /\\([A-Za-z]+)([^A-Za-z])$/.exec(before);
  if (!m || !LATEX[m[1]]) return null;
  const keep = m[2] === ' ' ? '' : m[2];
  const head = before.slice(0, m.index) + LATEX[m[1]] + keep;
  return { text: head + text.slice(caret), caret: head.length };
}

/** LaTeX names still written out when an edit is done, as their signs. */
export const settle = (src) => src.replace(/\\([A-Za-z]+)/g, (m, name) => LATEX[name] || m);
