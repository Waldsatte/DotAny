// A paper's headings, as the outline lists them: LaTeX's sectioning commands and Typst's = lines, each with the file and
// line it is on, numbered the way the document numbers them.
import { headOf } from './typst.js';

export const LEVEL = {
  part: 0,
  chapter: 1,
  section: 2,
  subsection: 3,
  subsubsection: 4,
  paragraph: 5,
  subparagraph: 6,
};
const HEAD = /\\(part|chapter|section|subsection|subsubsection|paragraph|subparagraph)(\*?)\{([^}]*)\}/;
const isTyp = (f) => /\.typ$/i.test(f || '');

/**
 * doc: the paper as it is read (main.js assembleDoc): { text, from: [{ file, line }] for each of its lines }; typMain:
 * whether its main file is Typst. Answers [{ lv, title, star, file, line, num? }] in reading order: lv as LEVEL counts
 * (Typst: the number of =), star for a heading without a number, num ('2.1') for one with.
 */
export function headingsOf(doc, typMain) {
  const heads = [];
  // Typst numbers headings only when the document asks for it
  const typNumbered = typMain && /#set\s+heading\s*\(\s*numbering/.test(doc.text);
  doc.text.split('\n').forEach((line, i) => {
    if (!doc.from[i]) return;
    if (isTyp(doc.from[i].file)) {
      const h = headOf(line);
      if (h) heads.push({ ...h, star: !typNumbered, ...doc.from[i] });
      return;
    }
    const m = HEAD.exec(line);
    if (m) heads.push({ lv: LEVEL[m[1]], star: !!m[2], title: m[3], ...doc.from[i] });
  });
  // sections are numbered in the order the document reads them, from its highest level down
  const top = heads.length ? Math.min(...heads.map((h) => h.lv)) : 0,
    counts = [0, 0, 0, 0, 0, 0, 0];
  // LaTeX numbers down to \subsubsection, or \subsection in a document with chapters, unless secnumdepth says otherwise;
  // the levels below are headings without a number
  const depthSet = /\\setcounter\s*\{secnumdepth\}\s*\{(-?\d+)\}/.exec(doc.text);
  const deepest = depthSet ? +depthSet[1] + 1 : heads.some((h) => h.lv === 1) ? 3 : 4;
  heads.forEach((h) => {
    if (h.star || (!isTyp(h.file) && h.lv > deepest)) return;
    counts[h.lv]++;
    for (let k = h.lv + 1; k < counts.length; k++) counts[k] = 0;
    h.num = counts.slice(top, h.lv + 1).join('.');
  });
  return heads;
}
