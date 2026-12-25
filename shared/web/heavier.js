// Bold words in a font that has no bold face (楷体, 仿宋, 宋体 and most single-weight fonts). The browser makes such a bold
// itself by widening each letter's outline, and with outlines drawn in the unexpected direction it leaves the inside of
// the letter empty: some characters of a font come out hollow, others are fine. Where a font is known to have no bold,
// the page turns that off and draws the letters with a thin line round them instead (`.heavier` in family.css), the
// fill and the line apart, which no outline can leave hollow. PDF's paragraphs are drawn, and saved, the same way.

// each installed font by every name it goes by, in lower case: { cjk, bold }
let known = new Map();
/** The computer's fonts, as the `installed_fonts` command lists them. One that doesn't say has a bold. */
export function learnFonts(list) {
  known = new Map();
  for (const f of list || [])
    for (const n of [f.name, ...Object.values(f.local || {})])
      known.set(n.toLowerCase(), { cjk: !!f.cjk, bold: f.bold !== false });
}

// what a Chinese, Japanese or Korean font draws rather than a Latin one: the characters, their punctuation and the
// full-width forms
const EAST = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\u3000-\u303f\uff00-\uffef]/u;

/**
 * Whether the browser would have to make up the bold of these characters: the first of `names` (a font list's own
 * names, in order) that is installed and has them is a font without a bold face. `east`: they are Chinese, Japanese or
 * Korean. A name that isn't installed is passed over, as the browser passes it over. A null in the list is the page's own
 * Latin face, which has a bold and no Chinese, Japanese or Korean characters.
 */
export function boldMadeUp(names, east) {
  for (const n of names) {
    if (n == null && !east) return false;
    const f = n && known.get(n.toLowerCase());
    if (f && (f.cjk || !east)) return !f.bold;
  }
  return false;
}

/** The stretches of `text` whose bold the browser would have to make up, as [{ from, to }]. */
export function madeUpRuns(text, names) {
  const forEast = boldMadeUp(names, true),
    forOthers = boldMadeUp(names, false);
  if (!forEast && !forOthers) return [];
  if (forEast && forOthers) return text ? [{ from: 0, to: text.length }] : [];
  const out = [];
  let at = 0;
  for (const ch of text) {
    const to = at + ch.length;
    if (EAST.test(ch) === forEast) {
      const last = out[out.length - 1];
      if (last && last.to === at) last.to = to;
      else out.push({ from: at, to });
    }
    at = to;
  }
  return out;
}
