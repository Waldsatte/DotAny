// A formula as Word writes it (Office Math, OMML) from its MathML: KaTeX sets each formula of the source once more for
// it. The shapes are the ones DotAny Text writes for its own equations: the same runs, fractions, roots, scripts,
// big operators, brackets and matrices, so a formula saved here edits in Word like one typed there.

const OMML_NS = 'http://schemas.openxmlformats.org/officeDocument/2006/math';
const LOOK = '<w:rPr><w:rFonts w:ascii="Cambria Math" w:hAnsi="Cambria Math"/></w:rPr>';
// signs whose limits Word sets beside them rather than over and under (integrals); the rest stack (sums, products)
const BESIDE = new Set(['∫', '∬', '∭', '∮', '∯', '∰']);
const NARY = new Set(['∑', '∏', '∐', '⋃', '⋂', '⨁', '⨂', '⨀', '⨄', '⋁', '⋀', ...BESIDE]);
const esc = (s) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const attr = (s) => esc(s).replace(/"/g, '&quot;');
// letters drawn upright: a name (sin, log), or what KaTeX marks as normal
const upright = (n) =>
  n.localName === 'mi' && (n.getAttribute('mathvariant') === 'normal' || [...n.textContent].length > 1);
const bold = (n) => /bold/.test(n.getAttribute('mathvariant') || '');
const kids = (n) => [...n.children].filter((c) => c.localName !== 'annotation' && c.localName !== 'annotation-xml');

function run(text, n) {
  if (!text) return '';
  const sty = bold(n) ? (upright(n) ? 'b' : 'bi') : n.localName === 'mi' && upright(n) ? 'p' : '';
  const rpr = n.localName === 'mtext' ? '<m:rPr><m:nor/></m:rPr>' : sty ? `<m:rPr><m:sty m:val="${sty}"/></m:rPr>` : '';
  return `<m:r>${rpr}${n.localName === 'mtext' ? '' : LOOK}<m:t xml:space="preserve">${esc(text)}</m:t></m:r>`;
}
const part = (name, nodes) => `<m:${name}>${row(nodes)}</m:${name}>`;
const one = (name, n) => part(name, n ? [n] : []);
// a row of nodes; a bracket that grows with what it holds (\left( … \right)) becomes Word's own bracket around it
function row(nodes) {
  const d = delimited(nodes);
  if (d) return d;
  let out = '';
  for (let i = 0; i < nodes.length; i++) {
    const n = nodes[i];
    // a big operator takes what follows it as its body
    const op = naryOf(n);
    if (op) {
      const rest = nodes.slice(i + 1);
      out += nary(op, rest);
      break;
    }
    out += node(n);
  }
  return out;
}
// KaTeX sets \left … \right as a row of its own: the opening sign first, the closing sign last, a \middle sign
// between. A side written as "." is left out of the MathML, so a row may have only its closing sign
// (\left. … \right\}) or only its opening one (cases); Word's bracket then has an empty character on that side.
function delimited(nodes) {
  const grows = (n) => !!n && fence(n) && n.getAttribute('stretchy') !== 'false';
  const open = grows(nodes[0]) ? nodes[0] : null;
  const close = nodes.length > (open ? 1 : 0) && grows(nodes[nodes.length - 1]) ? nodes[nodes.length - 1] : null;
  if (!open && !close) return null;
  const parts = [[]];
  let sep = null;
  for (const n of nodes.slice(open ? 1 : 0, close ? -1 : undefined)) {
    if (grows(n)) {
      sep = sep ?? n.textContent;
      parts.push([]);
    } else parts[parts.length - 1].push(n);
  }
  const begin = open ? open.textContent : '',
    end = close ? close.textContent : '';
  const props =
    (begin === '(' ? '' : `<m:begChr m:val="${attr(begin)}"/>`)
    + (sep === null || sep === '|' ? '' : `<m:sepChr m:val="${attr(sep)}"/>`)
    + (end === ')' ? '' : `<m:endChr m:val="${attr(end)}"/>`);
  return `<m:d>${props ? `<m:dPr>${props}</m:dPr>` : ''}${parts.map((p) => part('e', p)).join('')}</m:d>`;
}
const fence = (n) => n.localName === 'mo' && n.getAttribute('fence') === 'true';
// ∑, ∫ … alone, or with limits under, over or beside them
function naryOf(n) {
  const base = ['msub', 'msup', 'msubsup', 'munder', 'mover', 'munderover'].includes(n.localName) ? kids(n)[0] : n;
  if (!base || base.localName !== 'mo' || !NARY.has(base.textContent.trim())) return null;
  const k = kids(n),
    name = n.localName;
  const sub = name === 'msub' || name === 'munder' || name === 'msubsup' || name === 'munderover' ? k[1] : null;
  const sup = name === 'msup' || name === 'mover' ? k[1] : name === 'msubsup' || name === 'munderover' ? k[2] : null;
  return { chr: base.textContent.trim(), sub, sup };
}
function nary(op, body) {
  const props =
    (op.chr === '∫' ? '' : `<m:chr m:val="${attr(op.chr)}"/>`)
    + `<m:limLoc m:val="${BESIDE.has(op.chr) ? 'subSup' : 'undOvr'}"/>`
    + (op.sub ? '' : '<m:subHide m:val="1"/>')
    + (op.sup ? '' : '<m:supHide m:val="1"/>');
  return `<m:nary><m:naryPr>${props}</m:naryPr>${one('sub', op.sub)}${one('sup', op.sup)}${part('e', body)}</m:nary>`;
}

function node(n) {
  const k = kids(n);
  switch (n.localName) {
    case 'math':
    case 'semantics':
    case 'mrow':
    case 'mstyle':
    case 'mpadded':
    case 'mphantom':
    case 'menclose':
      return n.localName === 'mphantom' ? '' : row(k);
    case 'mi':
    case 'mn':
    case 'mo':
    case 'mtext':
    case 'ms':
      return run(n.textContent.replace(/⁡/g, ''), n);
    case 'mspace':
      return '';
    case 'mfrac': {
      const noBar = /^0/.test(n.getAttribute('linethickness') || '');
      return `<m:f>${noBar ? '<m:fPr><m:type m:val="noBar"/></m:fPr>' : ''}${one('num', k[0])}${one('den', k[1])}</m:f>`;
    }
    case 'msqrt':
      return `<m:rad><m:radPr><m:degHide m:val="1"/></m:radPr><m:deg/>${part('e', k)}</m:rad>`;
    case 'mroot':
      return `<m:rad>${one('deg', k[1])}${one('e', k[0])}</m:rad>`;
    case 'msub':
      return `<m:sSub>${one('e', k[0])}${one('sub', k[1])}</m:sSub>`;
    case 'msup':
      return `<m:sSup>${one('e', k[0])}${one('sup', k[1])}</m:sSup>`;
    case 'msubsup':
      return `<m:sSubSup>${one('e', k[0])}${one('sub', k[1])}${one('sup', k[2])}</m:sSubSup>`;
    case 'mover': {
      // an accent (a hat, a bar, a dot) sits on its letter; anything else is a limit above
      if (n.getAttribute('accent') === 'true' && k[1] && k[1].localName === 'mo') {
        const chr = k[1].textContent.trim();
        if (chr === '‾' || chr === '¯')
          return `<m:bar><m:barPr><m:pos m:val="top"/></m:barPr>${one('e', k[0])}</m:bar>`;
        return `<m:acc><m:accPr><m:chr m:val="${attr(chr)}"/></m:accPr>${one('e', k[0])}</m:acc>`;
      }
      return `<m:limUpp>${one('e', k[0])}${one('lim', k[1])}</m:limUpp>`;
    }
    case 'munder':
      return `<m:limLow>${one('e', k[0])}${one('lim', k[1])}</m:limLow>`;
    case 'munderover':
      return `<m:limUpp><m:e><m:limLow>${one('e', k[0])}${one('lim', k[1])}</m:limLow></m:e>${one('lim', k[2])}</m:limUpp>`;
    case 'mtable':
      return table(n);
    default:
      return row(k);
  }
}
// aligned rows (align, gather) are Word's equation array, the & marks kept where Word lines them up; a matrix is a matrix
function table(n) {
  const rows = kids(n)
    .filter((r) => r.localName === 'mtr' || r.localName === 'mlabeledtr')
    .map((r) =>
      kids(r)
        .slice(r.localName === 'mlabeledtr' ? 1 : 0)
        .map((c) => kids(c))
    );
  // KaTeX gives each column's alignment (an align's are right, left, right, left; an array's are its {rl}). In Word's
  // equation array the & marks split a row into parts that sit right of an alignment point and left of it in turn, so
  // each column goes in a part of its side, an empty part put before it where needed; a left column alone ({l}) is
  // "&x", which lines its rows up on their left edge
  const aligns = (n.getAttribute('columnalign') || '').split(/\s+/);
  if (aligns.includes('left') || aligns.includes('right')) {
    const amp = `<m:r>${LOOK}<m:t>&amp;</m:t></m:r>`,
      cols = Math.max(...rows.map((r) => r.length));
    const line = (r) => {
      const parts = [];
      for (let c = 0; c < cols; c++) {
        // a part with an even place sits right of its point, an odd one left of it
        const side = (aligns[c] || aligns[aligns.length - 1]) === 'right' ? 0 : 1;
        if (parts.length % 2 !== side) parts.push('');
        parts.push(row(r[c] || []));
      }
      while (parts.length > 2 && parts[parts.length - 1] === '') parts.pop();
      if (parts.length === 1) parts.push('');
      return parts.join(amp);
    };
    return `<m:eqArr>${rows.map((r) => `<m:e>${line(r)}</m:e>`).join('')}</m:eqArr>`;
  }
  const cols = Math.max(...rows.map((r) => r.length));
  const props = `<m:mPr><m:mcs><m:mc><m:mcPr><m:count m:val="${cols}"/><m:mcJc m:val="center"/></m:mcPr></m:mc></m:mcs></m:mPr>`;
  return `<m:m>${props}${rows.map((r) => `<m:mr>${[...r, ...Array(cols - r.length).fill([])].map((c) => part('e', c)).join('')}</m:mr>`).join('')}</m:m>`;
}

/**
 * A MathML `math` element as an `m:oMath` (in a line of words), or an `m:oMathPara` when `display`. A `number` is set
 * as Word numbers its own equations: the formula and "#(1)" in one row of an equation array, which Word sets with the
 * number at the right edge. It is text ("2.1"), or { prefix, value, field, bookmark }: the counting part as a field
 * Word works out (SEQ), the part before it as text, and the whole number inside a bookmark a cross-reference can
 * point at; with `bare` it is set without its round brackets (\tag*). The bookmark's ends carry its name only; the
 * Word writer gives them their ids.
 */
export function toOMML(math, { display = false, number = '' } = {}) {
  let body = node(math);
  if (number) {
    const n = typeof number === 'string' ? { prefix: '', value: number } : number;
    // the number is set as words (m:nor), as TeX sets it: in a formula Word would space its "." as punctuation
    const text = (t) => (t ? `<m:r><m:rPr><m:nor/></m:rPr><m:t xml:space="preserve">${esc(t)}</m:t></m:r>` : '');
    // a field inside a formula, as Word writes one: its marks and its code in runs of their own (the code as
    // w:instrText, which a reader that doesn't know fields leaves out), then the number it has now
    const fld = (kind) => `<m:r>${LOOK}<w:fldChar w:fldCharType="${kind}"/></m:r>`;
    const value = n.field
      ? `${fld('begin')}<m:r>${LOOK}<w:instrText xml:space="preserve"> ${esc(n.field)} </w:instrText></m:r>${fld('separate')}${text(n.value)}${fld('end')}`
      : text(n.value);
    const inner = text(n.prefix) + value;
    const marked = n.bookmark
      ? `<w:bookmarkStart w:name="${esc(n.bookmark)}"/>${inner}<w:bookmarkEnd w:name="${esc(n.bookmark)}"/>`
      : inner;
    // as Word writes it: the row's widest spacing (maxDist), a # run, then the number in round brackets (or as it is)
    const shown = n.bare ? marked : `<m:d><m:e>${marked}</m:e></m:d>`;
    body = `<m:eqArr><m:eqArrPr><m:maxDist m:val="1"/></m:eqArrPr><m:e>${body}<m:r>${LOOK}<m:t>#</m:t></m:r>${shown}</m:e></m:eqArr>`;
  }
  const ns = `xmlns:m="${OMML_NS}" xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"`;
  return display ? `<m:oMathPara ${ns}><m:oMath>${body}</m:oMath></m:oMathPara>` : `<m:oMath ${ns}>${body}</m:oMath>`;
}
