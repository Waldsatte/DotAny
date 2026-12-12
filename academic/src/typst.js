// Typst beside LaTeX: how its source is coloured, which lines are headings, which pull in other files, how many words
// it has, and what goes in for a pasted picture or table. The rest of the page is the same for both languages.

// ---------- colours: the same few kinds as LaTeX's, so one ink serves both ----------
// headings and the names after # read as LaTeX's commands do; comments, strings, labels and references as theirs
export const typstMode = {
  name: 'typst',
  startState: () => ({ block: false, math: false }),
  token(stream, st) {
    if (st.block) {
      if (stream.match(/^.*?\*\//)) st.block = false;
      else stream.skipToEnd();
      return 'comment';
    }
    if (stream.match('//')) {
      stream.skipToEnd();
      return 'comment';
    }
    if (stream.match('/*')) {
      st.block = true;
      return 'comment';
    }
    if (stream.sol() && stream.match(/^\s*=+\s/)) {
      stream.skipToEnd();
      return 'tagName';
    }
    if (stream.peek() === '$') {
      stream.next();
      st.math = !st.math;
      return 'keyword';
    }
    if (st.math) {
      if (stream.match(/^[A-Za-z][A-Za-z.]+/)) return 'keyword';
      stream.next();
      return null;
    }
    if (stream.match(/^#[A-Za-z_][\w-]*(\.[A-Za-z_][\w-]*)*/)) return 'tagName';
    if (stream.match(/^"(?:[^"\\]|\\.)*"?/)) return 'string';
    if (stream.match(/^<[\w:.-]+>/) || stream.match(/^@[\w:.-]+/)) return 'atom';
    if (stream.match(/^\\./)) return null;
    stream.next();
    return null;
  },
  languageData: { commentTokens: { line: '//', block: { open: '/*', close: '*/' } } },
};

// ---------- headings: = Title, == Section, and so on ----------
const HEAD = /^\s*(=+)\s+(.+?)\s*(<[\w:.-]+>)?\s*$/;
export function headOf(line) {
  const m = HEAD.exec(line);
  return m ? { lv: m[1].length, title: m[2].replace(/\s*\/\/.*$/, '') } : null;
}

// ---------- files pulled in: #include "a.typ" reads a file beside the one that has the line ("/a.typ" from the root) ----------
const INCLUDE = /^\s*#include\s+"([^"]+)"\s*(?:\/\/.*)?$/;
export function includedBy(line, file) {
  const m = INCLUDE.exec(line);
  if (!m) return null;
  const dir = m[1].startsWith('/') ? '' : file.includes('/') ? file.slice(0, file.lastIndexOf('/') + 1) : '';
  const parts = [];
  for (const p of (dir + m[1]).split('/')) {
    if (p === '..') parts.pop();
    else if (p && p !== '.') parts.push(p);
  }
  return parts.join('/');
}

// ---------- words: the text of the document, without its code, comments and formulas ----------
export function countTypstWords(src) {
  const t = src
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/(^|[^:])\/\/.*$/gm, '$1')
    .replace(/\$[^$]*\$/g, ' ')
    // a line of code: #set, #show, #let, #import and the like say nothing of their own
    .replace(/^\s*#(set|show|let|import|include)\b.*$/gm, ' ')
    .replace(/#[A-Za-z_][\w.-]*/g, ' ')
    .replace(/"[^"\n]*"/g, ' ')
    .replace(/<[\w:.-]+>|@[\w:.-]+/g, ' ');
  const cjk = (t.match(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/gu) || []).length;
  const latin = (
    t.replace(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/gu, ' ').match(/[\p{L}\p{N}]+/gu)
    || []
  ).length;
  return cjk + latin;
}

// ---------- a picture and a table pasted in ----------
const quote = (s) => String(s).replace(/\\/g, '\\\\').replace(/"/g, '\\"');
export function typstFigure(name, caption) {
  return `#figure(\n  image("${quote(name)}", width: 70%),\n  caption: [${caption}],\n) <fig:${caption.replace(/[^\w-]+/g, '-')}>`;
}
export function typstTable(cells) {
  const cell = (c) => `[${c.trim().replace(/[\\\]\[#*_$@<]/g, (x) => '\\' + x)}]`;
  const [head, ...rest] = cells;
  return [
    '#figure(',
    '  table(',
    `    columns: ${head.length},`,
    '    stroke: none,',
    '    table.hline(),',
    `    table.header(${head.map(cell).join(', ')}),`,
    '    table.hline(stroke: 0.5pt),',
    ...rest.map((r) => `    ${r.map(cell).join(', ')},`),
    '    table.hline(),',
    '  ),',
    '  caption: [],',
    ')',
  ].join('\n');
}

// ---------- Typst's own words for where it stopped, said as the page says LaTeX's ----------
// "unknown variable: foo", "unclosed delimiter" and the like; anything else is shown as Typst wrote it
export function typstProblem(message) {
  let m;
  if ((m = /^unknown variable: (\S+)/.exec(message))) return { key: 'typ-unknown', name: m[1] };
  if (/^unclosed delimiter|^unclosed string|^unclosed raw text|^unexpected closing/.test(message))
    return { key: 'braces' };
  if ((m = /^file not found \(searched at (.+)\)/.exec(message)))
    return { key: 'missing', name: m[1].replace(/^.*[\\/]/, '') };
  if ((m = /^unknown font family: (.+)/.exec(message))) return { key: 'font', font: m[1] };
  return { key: 'typ-other', text: message };
}
