// Find's words: a page's text as it is searched, and the few words around a match for the list of them.
//
// What a page holds and what a person types differ in ways that don't matter to either: capitals, where a line ends, and
// the gaps a scan's recognised text has between Chinese characters. So both are folded the same way before they are
// compared, and a match is given as places in the page's own text.

const WIDE = /[\u2e80-\u30ff\u3130-\u318f\u3400-\u4dbf\u4e00-\u9fff\uac00-\ud7af\uf900-\ufaff\uff00-\uffef]/;
// Korean writes spaces between its words, and they count
const TIGHT = /[\u2e80-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\uff00-\uffef]/;
const GAP = /\s/;

/** A page's text as PDF.js reads it: what each piece says, with a line break where one ends a line. */
export const wordsOf = (items) =>
  items.map((i) => (i.str === undefined ? '' : i.str + (i.hasEOL ? '\n' : ''))).join('');

/**
 * The text folded for comparing: lower case, every run of spaces and line breaks one space, and none beside a Chinese or
 * Japanese character. `at[i]` is where the folded text's character `i` stands in `raw`.
 */
export function fold(raw) {
  const at = [];
  let out = '',
    gap = -1;
  for (let i = 0; i < raw.length; i++) {
    const c = raw[i];
    if (GAP.test(c)) {
      if (gap < 0) gap = i;
      continue;
    }
    if (gap >= 0) {
      if (out && !TIGHT.test(c) && !TIGHT.test(out[out.length - 1])) {
        out += ' ';
        at.push(gap);
      }
      gap = -1;
    }
    // a letter whose lower case is two characters stays as it is, so places keep matching
    const l = c.toLowerCase();
    out += l.length === 1 ? l : c;
    at.push(i);
  }
  return { text: out, at };
}

/** Where `q` (folded) stands in a folded text: the start of each match, none running into another. */
export function matchesIn(text, q) {
  const out = [];
  if (!q) return out;
  for (let i = text.indexOf(q); i >= 0; i = text.indexOf(q, i + q.length)) out.push(i);
  return out;
}

// how much is said ahead of a match, in Chinese characters (two letters take the room of one): little enough for the match
// to stand on the first line
const BEFORE = 5,
  AFTER = 60;
/**
 * The words around a match, from `from` to `to` in `raw`: [before, match, after] on one line. `before` starts at the
 * beginning of a word, with a mark ahead of it when the text went on before that.
 */
export function around(raw, from, to) {
  const wide = (c) => !!c && WIDE.test(c),
    line = (s) => s.replace(/\s+/g, (gap, i) => (wide(s[i - 1]) && wide(s[i + gap.length]) ? '' : ' '));
  let start = from;
  for (let room = BEFORE; start > 0 && room > 0; start--)
    if (!GAP.test(raw[start - 1])) room -= wide(raw[start - 1]) ? 1 : 0.5;
  // half a word says nothing: on to the next one, unless the match itself comes first
  if (start > 0 && !WIDE.test(raw[start]) && !GAP.test(raw[start - 1]) && !WIDE.test(raw[start - 1])) {
    const next = raw.slice(start, from).search(/\s/);
    if (next >= 0) start += next + 1;
  }
  // the line is made of the whole, so that a gap beside the match is judged by both its sides
  const before = line(raw.slice(start, from + 1))
      .slice(0, -1)
      .trimStart(),
    more = raw.slice(0, start).trim() ? '…' : '';
  return [
    more + before,
    line(raw.slice(from, to)),
    line(raw.slice(to - 1, to + AFTER))
      .slice(1)
      .trimEnd(),
  ];
}
