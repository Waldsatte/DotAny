// LaTeX and BibTeX in the code view: their colours, and the outline of a LaTeX file's parts. A few rules on the
// stream parser are enough for the one ink the code view draws in: commands stand out by weight, comments are quiet.
// Pure, so the outline can be tested under Node.
import { StreamLanguage } from '@codemirror/language';

const latexMode = {
  name: 'latex',
  token(stream) {
    if (stream.match('%')) {
      stream.skipToEnd();
      return 'comment';
    }
    // a command: a backslash and the letters of its name, or a backslash and one sign (\\, \{, \%)
    if (stream.match(/^\\[A-Za-z@]+\*?/) || stream.match(/^\\./)) return 'keyword';
    if (stream.match(/^\$\$?/) || stream.match(/^[&^_]/)) return 'operator';
    if (stream.match(/^[{}[\]]/)) return 'bracket';
    stream.next();
    while (!stream.eol() && !/[\\%$&^_{}[\]]/.test(stream.peek())) stream.next();
    return null;
  },
  languageData: { commentTokens: { line: '%' } },
};

const bibMode = {
  name: 'bibtex',
  token(stream) {
    if (stream.sol() && stream.match(/^\s*%/)) {
      stream.skipToEnd();
      return 'comment';
    }
    // an entry's type (@article) and each field's name (author =) carry the shape of the file
    if (stream.match(/^@[A-Za-z]+/)) return 'keyword';
    if (stream.match(/^[A-Za-z][\w-]*(?=\s*=)/)) return 'propertyName';
    if (stream.match(/^[{}]/)) return 'bracket';
    stream.next();
    while (!stream.eol() && !/[@{}A-Za-z%]/.test(stream.peek())) stream.next();
    return null;
  },
  languageData: { commentTokens: { line: '%' } },
};

export const latex = () => StreamLanguage.define(latexMode);
export const bibtex = () => StreamLanguage.define(bibMode);

const LEVEL = { part: 0, chapter: 1, section: 2, subsection: 3, subsubsection: 4, paragraph: 5 };
const HEAD = /\\(part|chapter|section|subsection|subsubsection|paragraph)(\*?)\s*(?:\[[^\]]*\])?\s*\{([^}]*)\}/;

/**
 * A LaTeX file's parts, in the outline's shape: { key: the title, val: its number, from, end, depth }. Numbered as
 * the document numbers them, from the highest level the file uses; a starred part has no number. A part ends where
 * the next part of its level or a higher one begins.
 */
export function texOutline(text) {
  const heads = [];
  let at = 0;
  for (const line of text.split('\n')) {
    // what follows an unescaped % is a comment
    const code = line.replace(/(^|[^\\])%.*$/, '$1');
    const m = HEAD.exec(code);
    if (m) heads.push({ lv: LEVEL[m[1]], star: !!m[2], key: m[3].trim(), from: at + m.index });
    at += line.length + 1;
  }
  const top = heads.length ? Math.min(...heads.map((h) => h.lv)) : 0;
  const counts = [0, 0, 0, 0, 0, 0];
  return heads.map((h, i) => {
    let val = '';
    if (!h.star) {
      counts[h.lv]++;
      for (let k = h.lv + 1; k < counts.length; k++) counts[k] = 0;
      val = counts.slice(top, h.lv + 1).join('.');
    }
    const next = heads.slice(i + 1).find((n) => n.lv <= h.lv);
    return { key: h.key, val, from: h.from, end: next ? next.from - 1 : text.length, depth: h.lv - top };
  });
}
