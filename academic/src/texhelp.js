// Small pieces the editor leans on: counting a document's words, turning a pasted spreadsheet into a table, the
// formula under the caret, and a DOI's BibTeX made into an entry that reads like the rest of a .bib file.

// ---------- words ----------
// What the reader reads: the body only (after \begin{document}), without comments, formulas, the commands' names
// and the arguments that aren't words (labels, references, file names). A CJK character counts as one word, as in
// DotAny Text; a run of letters or digits as one.
const NOT_WORDS =
  /\\(?:label|ref|eqref|cref|Cref|cite[pt]?|citep|citet|input|include|includegraphics|bibliography|bibliographystyle|addbibresource|usepackage|documentclass|begin|end|url|href|hspace|vspace|setlength|newcommand|renewcommand)\*?\s*(?:\[[^\]]*\]\s*)*(?:\{[^{}]*\}\s*)*/g;
export function countWords(doc) {
  let t = doc.replace(/(?<!\\)%.*$/gm, '');
  const body = t.indexOf('\\begin{document}');
  if (body >= 0) t = t.slice(body + 16);
  t = t
    .replace(/\\begin\{(equation|align|gather|multline|eqnarray|displaymath)\*?\}[\s\S]*?\\end\{\1\*?\}/g, ' ')
    .replace(/\\\[[\s\S]*?\\\]|\$\$[\s\S]*?\$\$|(?<!\\)\$[^$]*\$|\\\([\s\S]*?\\\)/g, ' ')
    .replace(NOT_WORDS, ' ')
    .replace(/\\[A-Za-z]+\*?/g, ' ')
    .replace(/\\./g, ' ');
  const cjk = (t.match(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/gu) || []).length;
  const latin = (
    t.replace(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/gu, ' ').match(/[\p{L}\p{N}]+/gu)
    || []
  ).length;
  return cjk + latin;
}

// ---------- a spreadsheet pasted ----------
// Excel, Numbers, WPS and Google Sheets put the cells on the clipboard as text: a tab between cells, a line break
// between rows. A block where every row has the same number of cells (two or more) is taken for a table.
export function cellsOf(text) {
  const rows = text.replace(/\r\n?/g, '\n').replace(/\n+$/, '').split('\n');
  if (!rows.length || !rows[0].includes('\t')) return null;
  const cells = rows.map((r) => r.split('\t'));
  const n = cells[0].length;
  return n >= 2 && cells.every((r) => r.length === n) ? cells : null;
}
const esc = (s) =>
  s
    .trim()
    .replace(/\\/g, '\\textbackslash{}')
    .replace(/([&%$#_{}])/g, '\\$1')
    .replace(/~/g, '\\textasciitilde{}')
    .replace(/\^/g, '\\textasciicircum{}');
export const tableRows = (cells, indent = '') => cells.map((r) => indent + r.map(esc).join(' & ') + ' \\\\').join('\n');
// a three-line table (booktabs), the first row taken for the heads; the caption above it, as theses want
export function tableOf(cells) {
  const [headRow, ...rest] = cells;
  return [
    '\\begin{table}[htbp]',
    '  \\centering',
    '  \\caption{}',
    '  \\label{tab:}',
    '  \\begin{tabular}{' + 'c'.repeat(headRow.length) + '}',
    '    \\toprule',
    tableRows([headRow], '    '),
    '    \\midrule',
    ...(rest.length ? [tableRows(rest, '    ')] : []),
    '    \\bottomrule',
    '  \\end{tabular}',
    '\\end{table}',
  ].join('\n');
}
export const figureOf = (path, label) =>
  [
    '\\begin{figure}[htbp]',
    '  \\centering',
    `  \\includegraphics[width=0.8\\linewidth]{${path}}`,
    '  \\caption{}',
    `  \\label{fig:${label}}`,
    '\\end{figure}',
  ].join('\n');

// whether the text before a point is inside a tabular (or tabularx, longtable ...) still open there
export function inTabular(before) {
  const opens = (before.match(/\\begin\{(?:tabular|tabularx|longtable|tabu|array)\*?\}/g) || []).length;
  const closes = (before.match(/\\end\{(?:tabular|tabularx|longtable|tabu|array)\*?\}/g) || []).length;
  return opens > closes;
}

// the main file's preamble gets a package it lacks, after its last \usepackage (or after \documentclass)
export function withPackage(main, pkg) {
  const body = main.indexOf('\\begin{document}'),
    pre = body < 0 ? main : main.slice(0, body);
  if (new RegExp('\\\\usepackage(?:\\[[^\\]]*\\])?\\{[^}]*\\b' + pkg + '\\b[^}]*\\}').test(pre)) return null;
  const uses = [...pre.matchAll(/^\\usepackage.*$/gm)],
    last = uses[uses.length - 1];
  const dc = /^\\documentclass.*$/m.exec(pre);
  const at = last ? last.index + last[0].length : dc ? dc.index + dc[0].length : 0;
  return { at, insert: (at ? '\n' : '') + `\\usepackage{${pkg}}` + (at ? '' : '\n') };
}

// ---------- the formula the caret is in ----------
// { from, to, tex, display } for a displayed environment or \[ \] around `pos`, or a $ $ / \( \) on its line
const DISPLAY = /\\begin\{(equation|align|gather|multline|eqnarray)(\*?)\}([\s\S]*?)\\end\{\1\2\}|\\\[([\s\S]*?)\\\]/g;
export function mathAt(text, pos) {
  for (const m of text.matchAll(DISPLAY)) {
    if (m.index > pos) break;
    if (pos <= m.index + m[0].length) {
      const body = (m[3] != null ? m[3] : m[4]).replace(/\\label\{[^}]*\}/g, '').replace(/\\(?:nonumber|notag)\b/g, '');
      const aligned = m[1] && /align|eqnarray/.test(m[1]);
      return {
        from: m.index,
        to: m.index + m[0].length,
        display: true,
        tex: aligned ? `\\begin{aligned}${body}\\end{aligned}` : body.trim(),
      };
    }
  }
  const ls = text.lastIndexOf('\n', pos - 1) + 1,
    le = text.indexOf('\n', pos),
    line = text.slice(ls, le < 0 ? undefined : le);
  for (const m of line.matchAll(/(?<!\\)\$([^$]+)\$|\\\(([\s\S]*?)\\\)/g)) {
    const a = ls + m.index,
      b = a + m[0].length;
    if (pos > a && pos < b) return { from: a, to: b, display: false, tex: (m[1] != null ? m[1] : m[2]).trim() };
  }
  return null;
}
// a formula worth showing: more than a letter or a number
export const worthShowing = (tex) => /[\\^_{}]/.test(tex) || tex.replace(/\s/g, '').length > 3;

// ---------- a DOI ----------
// a DOI as written or pasted: bare, with doi:, or as a doi.org link
export function doiOf(s) {
  const m = /^\s*(?:https?:\/\/(?:dx\.)?doi\.org\/|doi:\s*)?(10\.\d{4,9}\/\S+?)\s*$/i.exec(decodeURIComponentSafe(s));
  return m ? m[1].replace(/[.,;]$/, '') : null;
}
function decodeURIComponentSafe(s) {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}

// The BibTeX doi.org answers with comes in one line, with the registry's own key (Dennard_1974, or the whole DOI for
// arXiv) and some fields a reference list doesn't need; Zotero's export adds the abstract, keywords, the date the page
// was read and the paths of the PDFs it keeps. The entry is written again in the shape of a hand-kept .bib:
// a key from the first author's family name and the year, one field a line, en dashes as --, plain quotes.
const KEEP = [
  'author',
  'editor',
  'title',
  'journal',
  'booktitle',
  'edition',
  'address',
  'publisher',
  'school',
  'institution',
  'organization',
  'year',
  'month',
  'volume',
  'number',
  'pages',
  'doi',
  'isbn',
  'url',
];
const ASCII = (s) =>
  s
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^A-Za-z]/g, '')
    .toLowerCase();
// a key from a family name and a year (vaswani2017), with a letter after it while it is taken (vaswani2017a)
export function keyFor(family, year, taken) {
  const base = (ASCII(String(family).replace(/[{}]/g, '')) || 'ref') + (String(year || '').match(/\d{4}/) || [''])[0];
  let key = base,
    n = 0;
  while (taken.has(key)) key = base + String.fromCharCode(97 + n++);
  return key;
}
// The key a work from Zotero gets: the one its writer gave it there, or one made from its first creator's family name and
// its year, as for a DOI
export function zoteroKey(work, taken) {
  if (work.cite_key && !taken.has(work.cite_key)) return work.cite_key;
  const family = /\S*$/.exec(String(work.family || '').trim())[0];
  return keyFor(family, work.year, taken);
}
// A work as entryOf writes it; `want` is the key it should have when that one is free (a Zotero work's)
export function entryOf(entry, taken, want) {
  const f = entry.fields,
    type = /^(misc|article|inproceedings|book|incollection|phdthesis|mastersthesis|techreport)$/.test(entry.type)
      ? entry.type
      : 'misc';
  const first = String(f.author || '').split(/\s+and\s+/i)[0] || '';
  const family = first.includes(',') ? first.split(',')[0] : first.trim().split(/\s+/).pop() || '';
  const key = want && !taken.has(want) ? want : keyFor(family, f.year, taken);
  const tidy = (k, v) => {
    v = String(v)
      .replace(/\s+/g, ' ')
      .trim()
      .replace(/[‘’]/g, "'")
      .replace(/[“”]/g, '"')
      .replace(/\s*[–—]\s*/g, '--');
    // a DOI says where the work is; a second link to the same place adds nothing
    if (k === 'url' && f.doi && /doi\.org/.test(v)) return null;
    // an article is found by its journal; the publisher belongs to books
    if (k === 'publisher' && f.journal) return null;
    return v;
  };
  const lines = KEEP.filter((k) => f[k] != null)
    .map((k) => [k, tidy(k, f[k])])
    .filter(([, v]) => v);
  const w = Math.max(...lines.map(([k]) => k.length));
  return { key, text: `@${type}{${key},\n` + lines.map(([k, v]) => `  ${k.padEnd(w)} = {${v}},`).join('\n') + '\n}\n' };
}
