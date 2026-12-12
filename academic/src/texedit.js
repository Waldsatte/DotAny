// Edits the program makes to a document's own source on its writer's behalf: the reference style, the lines that make
// a bibliography, a package a command needs, the lines that pull a chapter in. Each function reads the text as it is
// and returns CodeMirror changes ({ from, to, insert }), so an edit is one step to undo and the rest of the file stays
// exactly as it was written.

// the parts of a text that TeX reads: a % starts a comment unless it is written \%
const uncommented = (text) => text.replace(/(^|[^\\])%.*$/gm, (m, a) => a + ' '.repeat(m.length - a.length));
const bodyAt = (text) => {
  const i = uncommented(text).indexOf('\\begin{document}');
  return i < 0 ? text.length : i;
};
const endAt = (text) => {
  const i = uncommented(text).lastIndexOf('\\end{document}');
  return i < 0 ? text.length : i;
};

// ---------- reference styles ----------
// The four every field uses. GB/T 7714 comes in its numbered and its author-and-year form; with BibTeX it is the
// gbt7714 package's styles (which follow the 2025 edition), with biblatex the biblatex-gb7714-2015 package's, in Typst
// the styles Typst ships. APA and IEEE are the usual BibTeX and biblatex ones.
export const REF_STYLES = [
  {
    key: 'gb',
    short: '国标 · 顺序',
    label: '新国标 · 顺序编码',
    bst: 'gbt7714-numeric',
    bbx: 'gb7714-2025',
    typ: 'gb-7714-2015-numeric',
    round: false,
  },
  {
    key: 'gbay',
    short: '国标 · 著者',
    label: '新国标 · 著者-出版年',
    bst: 'gbt7714-authoryear',
    bbx: 'gb7714-2025ay',
    typ: 'gb-7714-2015-author-date',
    round: true,
  },
  { key: 'apa', short: 'APA', label: 'APA', bst: 'apalike', bbx: 'apa', typ: 'apa', round: true },
  { key: 'ieee', short: 'IEEE', label: 'IEEE', bst: 'IEEEtran', bbx: 'ieee', typ: 'ieee', round: false },
];
const byBst = (n) =>
  REF_STYLES.find(
    (s) =>
      s.bst === n
      || (s.key === 'gb' && /^gbt7714-(numerical|2025-numeric|2015-numeric)$/.test(n))
      || (s.key === 'gbay' && /^gbt7714-(author-year|2025-authoryear|2015-authoryear)$/.test(n))
      || (s.key === 'ieee' && /^(ieeetr|IEEEtranN?)$/.test(n))
  );
const byBbx = (n) =>
  REF_STYLES.find(
    (s) =>
      s.bbx === n
      || (s.key === 'gb' && /^gb7714-(2015|2005|1987)?$/.test(n))
      || (s.key === 'gbay' && /^gb7714-(2015|2005|1987)?ay$/.test(n))
  );
const byTyp = (n) =>
  REF_STYLES.find(
    (s) =>
      s.typ === n
      || (s.key === 'gb' && n === 'gb-7714-2025-numeric')
      || (s.key === 'gbay' && n === 'gb-7714-2025-author-date')
  );

// The classes a writer's own document is made with. Any other class is a journal's or a school's template, which
// sets the references as that journal wants them: the program leaves its style alone.
const OWN_CLASSES =
  /^(article|report|book|ctexart|ctexrep|ctexbook|ctexbeamer|beamer|amsart|amsbook|amsproc|scrartcl|scrreprt|scrbook|memoir|extarticle|extreport|extbook|letter|minimal|standalone)$/;
export const classOf = (text) =>
  (/\\documentclass\s*(?:\[[^\]]*\])?\s*\{([^}]+)\}/.exec(uncommented(text)) || [])[1]?.trim() || '';
export const templateDecides = (text) => {
  const c = classOf(text);
  return !!c && !OWN_CLASSES.test(c);
};

// { how: 'bibtex' | 'biblatex' | 'typst' | 'none', style: one of REF_STYLES or null, name: the style as written }
export function refStyleOf(text, typst) {
  if (typst) {
    const b = /#bibliography\s*\(([^)]*)\)/.exec(text);
    if (!b) return { how: 'none', style: null, name: '' };
    const s = /style\s*:\s*"([^"]+)"/.exec(b[1]),
      name = s ? s[1] : 'ieee';
    return { how: 'typst', style: byTyp(name) || null, name };
  }
  const t = uncommented(text);
  const bl = /\\usepackage\s*(\[[^\]]*\])?\s*\{biblatex\}/.exec(t);
  if (bl) {
    const s = /(?:^|[,\s[])(?:style|bibstyle)\s*=\s*([\w-]+)/.exec(bl[1] || ''),
      name = s ? s[1] : 'numeric';
    return { how: 'biblatex', style: byBbx(name) || null, name };
  }
  const bs = /\\bibliographystyle\s*\{([^}]*)\}/.exec(t);
  if (bs) return { how: 'bibtex', style: byBst(bs[1].trim()) || null, name: bs[1].trim() };
  return { how: /\\bibliography\s*\{/.test(t) ? 'bibtex' : 'none', style: null, name: '' };
}

// the line a package is loaded on, if it is
const packageLine = (text, pkg) => {
  const m = new RegExp(
    '^[ \\t]*\\\\usepackage\\s*(?:\\[[^\\]]*\\])?\\s*\\{' + pkg + '\\}[ \\t]*(?:%.*)?(?:\\r?\\n|$)',
    'm'
  ).exec(uncommented(text).slice(0, bodyAt(text)));
  return m ? { from: m.index, to: m.index + m[0].length } : null;
};
const hasPackage = (text, pkg) =>
  new RegExp('\\\\usepackage\\s*(?:\\[[^\\]]*\\])?\\s*\\{[^}]*\\b' + pkg + '\\b[^}]*\\}').test(
    uncommented(text).slice(0, bodyAt(text))
  );

// the main file's preamble gets a package it lacks, after its last \usepackage (or after \documentclass)
export function withPackage(main, pkg, options = '') {
  if (hasPackage(main, pkg)) return null;
  const pre = uncommented(main).slice(0, bodyAt(main));
  const uses = [...pre.matchAll(/^\\usepackage.*$/gm)],
    last = uses[uses.length - 1];
  const dc = /^\\documentclass.*$/m.exec(pre);
  const at = last ? last.index + last[0].length : dc ? dc.index + dc[0].length : 0;
  const line = `\\usepackage${options ? '[' + options + ']' : ''}{${pkg}}`;
  return { from: at, insert: at ? '\n' + line : line + '\n' };
}

// The changes that give the document a style. With BibTeX it is the \bibliographystyle line and the package the style
// needs: gbt7714 for GB/T 7714, natbib for APA's author and year; with biblatex the style= option; in Typst the
// bibliography's style: argument. A change to the preamble's packages is marked main: true, for a document whose
// \bibliographystyle line is in another file than its preamble.
export function setRefStyle(text, key, typst) {
  const want = REF_STYLES.find((s) => s.key === key);
  if (!want) return [];
  const now = refStyleOf(text, typst);
  if (typst) {
    const b = /#bibliography\s*\(([^)]*)\)/.exec(text);
    if (!b) return [];
    const inner = b.index + b[0].indexOf('(') + 1,
      s = /style\s*:\s*"([^"]+)"/.exec(b[1]);
    if (s) return [{ from: inner + s.index, to: inner + s.index + s[0].length, insert: `style: "${want.typ}"` }];
    const end = inner + b[1].length;
    return [{ from: end, to: end, insert: `, style: "${want.typ}"` }];
  }
  if (now.how === 'biblatex') {
    const t = uncommented(text),
      bl = /\\usepackage\s*(\[([^\]]*)\])?\s*\{biblatex\}/.exec(t);
    if (bl[1]) {
      const optFrom = bl.index + bl[0].indexOf('[') + 1,
        s = /((?:^|,)\s*)(style|bibstyle)\s*=\s*[\w-]+/.exec(bl[2]);
      if (s)
        return [
          { from: optFrom + s.index + s[1].length, to: optFrom + s.index + s[0].length, insert: `style=${want.bbx}` },
        ];
      return [{ from: optFrom, to: optFrom, insert: `style=${want.bbx}${bl[2].trim() ? ',' : ''}` }];
    }
    const at = bl.index + '\\usepackage'.length;
    return [{ from: at, to: at, insert: `[style=${want.bbx}]` }];
  }
  const changes = [],
    t = uncommented(text),
    bs = /\\bibliographystyle\s*\{([^}]*)\}/.exec(t);
  if (bs) {
    const from = bs.index + bs[0].indexOf('{') + 1;
    changes.push({ from, to: from + bs[1].length, insert: want.bst });
  } else {
    // no style yet: it goes right before the \bibliography line
    const b = /^([ \t]*)\\bibliography\s*\{/m.exec(t);
    if (b) changes.push({ from: b.index, to: b.index, insert: b[1] + `\\bibliographystyle{${want.bst}}\n` });
  }
  const gb = packageLine(text, 'gbt7714'),
    nat = hasPackage(text, 'natbib');
  if (want.key === 'gb' || want.key === 'gbay') {
    // gbt7714 loads natbib itself, with its own settings: a natbib line of its own makes way for it
    const natLine = packageLine(text, 'natbib');
    if (natLine && !hasPackage(text, 'gbt7714'))
      changes.push({ main: true, from: natLine.from, to: natLine.to, insert: '\\usepackage{gbt7714}\n' });
    else if (!gb && !hasPackage(text, 'gbt7714')) {
      const add = withPackage(text, 'gbt7714');
      if (add) changes.push({ main: true, from: add.from, to: add.from, insert: add.insert });
    }
  } else {
    // gbt7714 loads natbib and sets it for its own styles; another style has natbib of its own when it needs it.
    // natbib reads author and year unless told [numbers], and stops at a numbered bibliography: IEEE's numbers get it.
    const line = want.key === 'apa' ? '\\usepackage{natbib}\n' : '\\usepackage[numbers]{natbib}\n';
    const natLine = packageLine(text, 'natbib');
    if (gb)
      changes.push({ main: true, from: gb.from, to: gb.to, insert: natLine ? '' : want.key === 'apa' ? line : '' });
    if (natLine) {
      if (text.slice(natLine.from, natLine.to).replace(/\r?\n$/, '\n') !== line)
        changes.push({ main: true, from: natLine.from, to: natLine.to, insert: line });
    } else if (want.key === 'apa' && !gb) {
      const add = withPackage(text, 'natbib');
      if (add) changes.push({ main: true, from: add.from, to: add.from, insert: add.insert });
    }
  }
  return changes.sort((a, b) => b.from - a.from);
}

// A document that cites from a .bib but doesn't say where its references go gets the lines, before \end{document}
// (or at the end of a Typst file). The style is the one asked for; the bibliography is named as the file is.
export function withBibliography(text, bib, key, typst) {
  const want = REF_STYLES.find((s) => s.key === key) || REF_STYLES[0];
  if (typst) {
    if (/#bibliography\s*\(/.test(text)) return [];
    const zh = /lang\s*:\s*"zh"/.test(text);
    return [
      {
        from: text.length,
        to: text.length,
        insert:
          (text.endsWith('\n') ? '\n' : '\n\n')
          + `#bibliography("${bib}", ${zh ? 'title: "参考文献", ' : ''}style: "${want.typ}")\n`,
      },
    ];
  }
  const t = uncommented(text),
    stem = bib.replace(/\.bib$/i, '');
  if (/\\(bibliography|printbibliography|addbibresource)\s*[{[]/.test(t) || /\\begin\{thebibliography\}/.test(t))
    return [];
  const end = endAt(text),
    changes = [];
  if (end >= text.length) return [];
  const lineStart = text.lastIndexOf('\n', end - 1) + 1,
    before = text.slice(lineStart, end);
  const lines = `\\bibliographystyle{${want.bst}}\n\\bibliography{${stem}}\n`;
  // \end{document} on a line of its own gets the lines above it; otherwise they open a line of their own
  if (!before.trim())
    changes.push({
      from: lineStart,
      to: lineStart,
      insert: (/\n\s*\n\s*$/.test(text.slice(0, lineStart)) ? '' : '\n') + lines + '\n',
    });
  else changes.push({ from: end, to: end, insert: '\n' + lines });
  if (want.key === 'gb' || want.key === 'gbay') {
    const add = withPackage(text, 'gbt7714');
    if (add) changes.push({ from: add.from, to: add.from, insert: add.insert });
  } else if (want.key === 'apa') {
    const add = withPackage(text, 'natbib');
    if (add) changes.push({ from: add.from, to: add.from, insert: add.insert });
  }
  return changes.sort((a, b) => b.from - a.from);
}
// the style a new bibliography gets: GB/T 7714 in a Chinese document, IEEE's numbers otherwise
export const defaultStyle = (text) =>
  /\\documentclass\s*(\[[^\]]*\])?\s*\{ctex|\\usepackage\s*(\[[^\]]*\])?\s*\{(ctex|xeCJK)\}|lang\s*:\s*"zh"/.test(text)
  || /[\u4e00-\u9fff]/.test(text.slice(0, 4000))
    ? 'gb'
    : 'ieee';

// ---------- the package a command needs ----------
// The commands and environments the editor offers that LaTeX itself doesn't have, by the package that makes them.
export const PACKAGE_OF = {
  '\\includegraphics': 'graphicx',
  '\\graphicspath': 'graphicx',
  '\\rotatebox': 'graphicx',
  '\\scalebox': 'graphicx',
  '\\toprule': 'booktabs',
  '\\midrule': 'booktabs',
  '\\bottomrule': 'booktabs',
  '\\cmidrule': 'booktabs',
  '\\mathbb': 'amssymb',
  '\\mathfrak': 'amssymb',
  '\\checkmark': 'amssymb',
  '\\varnothing': 'amssymb',
  '\\leqslant': 'amssymb',
  '\\geqslant': 'amssymb',
  '\\therefore': 'amssymb',
  '\\because': 'amssymb',
  '\\text': 'amsmath',
  '\\operatorname': 'amsmath',
  '\\eqref': 'amsmath',
  '\\boldsymbol': 'amsmath',
  '\\dfrac': 'amsmath',
  '\\tfrac': 'amsmath',
  '\\binom': 'amsmath',
  '\\tag': 'amsmath',
  '\\DeclareMathOperator': 'amsmath',
  '\\intertext': 'amsmath',
  '\\xrightarrow': 'amsmath',
  '\\iint': 'amsmath',
  '\\iiint': 'amsmath',
  '\\numberwithin': 'amsmath',
  '\\url': 'hyperref',
  '\\href': 'hyperref',
  '\\autoref': 'hyperref',
  '\\hypersetup': 'hyperref',
  '\\cref': 'cleveref',
  '\\Cref': 'cleveref',
  '\\textcolor': 'xcolor',
  '\\color': 'xcolor',
  '\\colorbox': 'xcolor',
  '\\definecolor': 'xcolor',
  '\\SI': 'siunitx',
  '\\si': 'siunitx',
  '\\num': 'siunitx',
  '\\qty': 'siunitx',
  '\\unit': 'siunitx',
  '\\ang': 'siunitx',
  '\\multirow': 'multirow',
  '\\bm': 'bm',
  '\\ce': 'mhchem',
  '\\lipsum': 'lipsum',
  '\\subcaption': 'subcaption',
  '\\captionof': 'caption',
  '\\citep': 'natbib',
  '\\citet': 'natbib',
  '\\citeauthor': 'natbib',
  '\\geometry': 'geometry',
  '\\newgeometry': 'geometry',
  '\\lstinline': 'listings',
  '\\lstset': 'listings',
  '\\tikz': 'tikz',
  '\\usetikzlibrary': 'tikz',
  '\\theoremstyle': 'amsthm',
  '\\qedhere': 'amsthm',
  '\\mathscr': 'mathrsfs',
  '\\cancel': 'cancel',
  '\\xspace': 'xspace',
  '\\hl': 'soul',
  '\\ul': 'soul',
  '\\sout': 'ulem',
  '\\uline': 'ulem',
  '\\FloatBarrier': 'placeins',
  '\\setstretch': 'setspace',
  '\\onehalfspacing': 'setspace',
  '\\doublespacing': 'setspace',
};
export const ENV_PACKAGE = {
  'equation*': 'amsmath',
  align: 'amsmath',
  'align*': 'amsmath',
  gather: 'amsmath',
  'gather*': 'amsmath',
  multline: 'amsmath',
  'multline*': 'amsmath',
  aligned: 'amsmath',
  cases: 'amsmath',
  pmatrix: 'amsmath',
  bmatrix: 'amsmath',
  vmatrix: 'amsmath',
  split: 'amsmath',
  subequations: 'amsmath',
  proof: 'amsthm',
  subfigure: 'subcaption',
  subtable: 'subcaption',
  lstlisting: 'listings',
  tikzpicture: 'tikz',
  longtable: 'longtable',
  tabularx: 'tabularx',
  algorithm: 'algorithm',
  algorithmic: 'algorithmic',
  minted: 'minted',
  multicols: 'multicol',
  landscape: 'pdflscape',
  wrapfigure: 'wrapfig',
  spacing: 'setspace',
};
// a package the main file lacks for a command or environment; null where nothing is needed or it is there. Some
// packages come with others: amssymb with amsfonts' commands, amsmath with the many classes and packages that load
// it, so a missing \usepackage{amsmath} in a template that loads it costs only a line LaTeX skips.
export function packageFor(main, name, env) {
  const pkg = env ? ENV_PACKAGE[name] : PACKAGE_OF[name];
  if (!pkg) return null;
  if (hasPackage(main, pkg)) return null;
  // a class or package that brings it along
  const t = uncommented(main).slice(0, bodyAt(main));
  if (pkg === 'amsmath' && /\{(mathtools|amsart|amsbook|amsproc)\}/.test(t)) return null;
  if (pkg === 'graphicx' && /\{(graphicx|tikz|pgfplots)\b/.test(t)) return null;
  if (pkg === 'xcolor' && /\{(xcolor|tikz|pgfplots)\b/.test(t)) return null;
  if (pkg === 'natbib' && /\{(gbt7714|natbib)\}/.test(t)) return null;
  if (pkg === 'subcaption' && /\{subfig\}/.test(t)) return null;
  if (templateDecides(main) && /^(amsmath|amssymb|graphicx|hyperref|xcolor|natbib)$/.test(pkg)) return null;
  return pkg;
}

// ---------- chapters ----------
// the classes whose top level is \chapter
export const chapterly = (main) =>
  /^(report|book|ctexrep|ctexbook|scrreprt|scrbook|memoir|extreport|extbook)$/.test(classOf(main))
  || /\\chapter\s*\*?\s*\{/.test(uncommented(main));
// the lines that pull other files in, with the name each gives as it is written
const PULL = /\\(include|input|subfile|import|subimport|includeonly)\s*(?:\{([^}]*)\}\s*)?\{([^}]*)\}/g;
const TYP_PULL = /#include\s+"([^"]+)"/g;
// whether a name, as a line writes it, means the file (\input{chapters/a} means chapters/a.tex)
const means = (written, folder, file) => {
  const full = (folder ? folder.replace(/\/?$/, '/') : '') + written.trim();
  const norm = (p) => p.replace(/^\.\//, '').replace(/\\/g, '/');
  return norm(full) === file || norm(full) + '.tex' === file;
};
// the changes that make a file's lines name it by its new name
export function renamed(text, from, to, typst, base = '') {
  const changes = [],
    t = typst ? text : uncommented(text);
  const rel = (f) => (base && f.startsWith(base) ? f.slice(base.length) : f);
  if (typst) {
    for (const m of t.matchAll(TYP_PULL))
      if (m[1] === rel(from)) {
        const at = m.index + m[0].indexOf('"') + 1;
        changes.push({ from: at, to: at + m[1].length, insert: rel(to) });
      }
    return changes.reverse();
  }
  for (const m of t.matchAll(PULL)) {
    const folder = m[1] === 'import' || m[1] === 'subimport' ? m[2] || '' : '';
    if (!means(m[3], folder, rel(from))) continue;
    const kept = m[3].trim(),
      noExt = !/\.tex$/i.test(kept);
    const target = rel(to).slice(folder ? folder.replace(/\/?$/, '/').length : 0);
    const name = noExt ? target.replace(/\.tex$/i, '') : target;
    const at = m.index + m[0].lastIndexOf('{') + 1;
    changes.push({ from: at, to: at + m[3].length, insert: name });
  }
  return changes.reverse();
}
// the changes that take out the lines that pull a file in
export function dropped(text, file, typst, base = '') {
  const changes = [],
    t = typst ? text : uncommented(text);
  const rel = (f) => (base && f.startsWith(base) ? f.slice(base.length) : f);
  const lineOf = (i) => {
    const a = text.lastIndexOf('\n', i - 1) + 1;
    let b = text.indexOf('\n', i);
    b = b < 0 ? text.length : b + 1;
    return { a, b };
  };
  const take = (m) => {
    const { a, b } = lineOf(m.index),
      line = text.slice(a, b);
    // the line is only this: it goes; otherwise only the command goes
    if (line.trim() === m[0].trim() || line.replace(m[0], '').replace(/%.*$/, '').trim() === '')
      changes.push({ from: a, to: b, insert: '' });
    else changes.push({ from: m.index, to: m.index + m[0].length, insert: '' });
  };
  if (typst) {
    for (const m of t.matchAll(TYP_PULL)) if (m[1] === rel(file)) take(m);
    return changes.reverse();
  }
  for (const m of t.matchAll(PULL)) {
    const folder = m[1] === 'import' || m[1] === 'subimport' ? m[2] || '' : '';
    if (m[1] !== 'includeonly' && means(m[3], folder, rel(file))) take(m);
  }
  return changes.reverse();
}
// a new chapter's file name: the folder the others are in, the next free number
export function chapterName(files, typst, chap) {
  const ext = typst ? '.typ' : '.tex',
    pulled = files.filter((f) => f.endsWith(ext) && f.includes('/'));
  const folder = pulled.length ? pulled[0].slice(0, pulled[0].lastIndexOf('/') + 1) : '';
  const stem = chap ? 'chapter' : 'section';
  let n = 1;
  while (files.includes(`${folder}${stem}${n}${ext}`)) n++;
  return `${folder}${stem}${n}${ext}`;
}
// the line that pulls a new file into the main file: after the last such line, or before the bibliography and
// \end{document}. \include starts the chapter on a new page, as a chapter does; \input sets a section in the flow.
export function pullIn(main, file, typst, chap) {
  if (typst) {
    const ms = [...main.matchAll(TYP_PULL)],
      last = ms[ms.length - 1],
      line = `#include "${file}"`;
    if (last) {
      const at = last.index + last[0].length;
      return { from: at, to: at, insert: '\n' + line };
    }
    const b = /^#bibliography/m.exec(main);
    if (b) return { from: b.index, to: b.index, insert: line + '\n\n' };
    return { from: main.length, to: main.length, insert: (main.endsWith('\n') ? '' : '\n') + line + '\n' };
  }
  const t = uncommented(main),
    stem = file.replace(/\.tex$/i, ''),
    line = `\\${chap ? 'include' : 'input'}{${stem}}`;
  const ms = [...t.matchAll(PULL)].filter((m) => m[1] !== 'includeonly' && m.index > bodyAt(main)),
    last = ms[ms.length - 1];
  if (last) {
    const at = last.index + last[0].length;
    return { from: at, to: at, insert: '\n' + line };
  }
  const tail = /^[ \t]*\\(appendix|bibliographystyle|bibliography|printbibliography|backmatter)\b/m.exec(
    t.slice(bodyAt(main))
  );
  const end = tail ? bodyAt(main) + tail.index : endAt(main);
  const lineStart = main.lastIndexOf('\n', end - 1) + 1;
  return { from: lineStart, to: lineStart, insert: line + '\n\n' };
}
// what a new chapter's file holds: its heading, waiting for its title
export const chapterText = (typst, chap) =>
  typst ? '= \n' : chap ? '\\chapter{}\n\\label{chap:}\n\n' : '\\section{}\n\\label{sec:}\n\n';

// ---------- headings, lists and the rest of the toolbar ----------
// LaTeX's five heading levels, from \chapter in a chaptered document and from \section otherwise
const levelsOf = (chap) =>
  chap
    ? ['chapter', 'section', 'subsection', 'subsubsection', 'paragraph']
    : ['section', 'subsection', 'subsubsection', 'paragraph', 'subparagraph'];
// the heading a line is, by level: 0 for none
export function headingOf(line, typst, chap) {
  if (typst) {
    const m = /^\s*(=+)\s/.exec(line);
    return m ? Math.min(m[1].length, 5) : 0;
  }
  const m = /^\s*\\(chapter|section|subsection|subsubsection|paragraph|subparagraph)\*?\s*\{/.exec(line);
  if (!m) return 0;
  const order = levelsOf(chap);
  const i = order.indexOf(m[1]);
  return i < 0 ? 0 : i + 1;
}
// Commands a line of running text may start with: a heading made of such a line still reads as words
const TEXTY =
  /^\\(?:textbf|textit|textsc|textrm|textsf|texttt|emph|underline|cite\w*|parencite|textcite|autocite|ref|eqref|cref|Cref|LaTeX|TeX|today|ldots|dots|quad|qquad|noindent)\b/;
// Whether a line can be made a heading: a line of words (or an empty one) in the body of the document, not in an
// environment, a formula or a command's arguments. `before` is the text of the file up to the line.
export function headable(before, line, typst, chap) {
  if (headingOf(line, typst, chap)) return true;
  const t = line.trim();
  if (typst) {
    if (/^(#|-|\+|\/|\$|`|<|\)|\]|\})/.test(t)) return false;
    const code = before.replace(/\/\/.*$/gm, '');
    if ((code.match(/```/g) || []).length % 2) return false;
    if ((code.replace(/\\\$/g, '').match(/\$/g) || []).length % 2) return false;
    let depth = 0;
    for (const ch of code.replace(/"(?:[^"\\\n]|\\.)*"/g, '')) {
      if (ch === '(' || ch === '[' || ch === '{') depth++;
      else if ((ch === ')' || ch === ']' || ch === '}') && depth) depth--;
    }
    return depth === 0;
  }
  if (t.startsWith('%') || t.startsWith('&') || t.startsWith('}')) return false;
  if (t.startsWith('\\') && !TEXTY.test(t)) return false;
  const code = before.replace(/(^|[^\\])%.*$/gm, '$1');
  // a main file: only between \begin{document} and \end{document}
  if (/\\documentclass\b/.test(code) && !/\\begin\s*\{document\}/.test(code)) return false;
  if (/\\end\s*\{document\}/.test(code)) return false;
  const open = [];
  for (const m of code.matchAll(/\\(begin|end)\s*\{([^}]*)\}|\\\[|\\\]/g)) {
    const k = m[1] ? m[2] : m[0] === '\\[' ? '[' : null;
    if (m[1] === 'begin' || m[0] === '\\[') {
      if (k !== 'document') open.push(k);
    } else {
      const want = m[1] ? m[2] : '[';
      const i = open.lastIndexOf(want);
      if (i >= 0) open.length = i;
    }
  }
  if (open.length) return false;
  if ((code.replace(/\\\$/g, '').match(/\$\$/g) || []).length % 2) return false;
  let depth = 0;
  for (const ch of code.replace(/\\[{}]/g, '')) {
    if (ch === '{') depth++;
    else if (ch === '}' && depth) depth--;
  }
  return depth === 0;
}
// the change that makes a line the heading of a level (0: plain words). A heading's own words are kept.
export function setHeading(line, level, typst, chap) {
  const lead = /^\s*/.exec(line)[0];
  let words = line.slice(lead.length),
    star = '',
    label = '';
  if (typst) words = words.replace(/^=+\s*/, '');
  else {
    const m = /^\\(?:chapter|section|subsection|subsubsection|paragraph|subparagraph)(\*?)\s*\{/.exec(words);
    if (m) {
      star = m[1];
      // the heading's braces: everything up to the brace that closes the first
      let depth = 0,
        i = m[0].length - 1,
        end = -1;
      for (; i < words.length; i++) {
        if (words[i] === '{') depth++;
        else if (words[i] === '}' && --depth === 0) {
          end = i;
          break;
        }
      }
      label = end < 0 ? '' : words.slice(end + 1);
      words = end < 0 ? words.slice(m[0].length) : words.slice(m[0].length, end);
    }
  }
  if (!level) return lead + words + label;
  if (typst) return lead + '='.repeat(level) + ' ' + words;
  const order = levelsOf(chap);
  return lead + `\\${order[level - 1]}${star}{${words}}` + label;
}
