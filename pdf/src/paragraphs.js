// A PDF only knows where each word sits, so its paragraphs are worked out from its lines: the same size, under one
// another, overlapping sideways, and no farther apart than the lines of a paragraph are. That last test is what keeps
// two paragraphs apart when the only thing between them is a little more room: the line pitch most lines of their size
// have on the page, or the paragraph's own where it is wider. A paragraph with no room above it starts where a line is
// set in after a short one, and a paragraph in the next column is never in the way.
//
// A page's words as PDF.js gives them ({ s, x, base, w, h, f }: words, left edge, baseline, width, size, font name, in
// the page's points at scale 1, y down) put together into lines: the pieces on one baseline, left to right, until a gap
// too wide for a space between words. A gap that wide is a column's gutter or a table's next cell, so two columns side by
// side stay two lines, and so do two cells.
const GUTTER = 1.5;
export function linesOf(items) {
  const sorted = [...items].sort((p, q) => (Math.abs(p.base - q.base) < p.h * 0.5 ? p.x - q.x : p.base - q.base)),
    lines = [];
  for (const it of sorted) {
    const l = lines[lines.length - 1],
      beside = l && Math.abs(l.base - it.base) < it.h * 0.5;
    if (!it.s.trim()) {
      if (beside && it.x - l.right < it.h) l.s += it.s;
      continue;
    }
    if (beside && it.x - l.right < it.h * GUTTER) {
      if (it.x - l.right > it.h * 0.3 && /[\w,.;:]$/.test(l.s)) l.s += ' ';
      l.s += it.s;
      l.right = Math.max(l.right, it.x + it.w);
    } else lines.push({ s: it.s, x: it.x, right: it.x + it.w, base: it.base, h: it.h, f: it.f });
  }
  return lines;
}

// A line is { s, x, right, base, h, f }: its words, left and right edge, baseline and size, in the page's points at scale 1
// (y grows downwards), and the name of its first font. `ruleBetween(block, line)` says whether a drawn rule separates
// them. Lines come sorted top to bottom, left to right.

// further than any paragraph's lines are apart: the gap above which two lines never belong together
const FAR = 2.3;
// how much more than a paragraph's own line pitch the next line may be and still be one of its lines (lines with a
// taller word in them, a superscript, rounding)
const SLACK = 1.3;

const sameSize = (a, b) => Math.abs(a - b) < b * 0.15;
const overlaps = (a, b) => a.x < b.right && a.right > b.x;

// The usual line pitch for each size of words on the page: the most common distance from a line to the next line of
// the same size under it. Sizes and distances are kept to half a point; on a tie the smaller distance wins.
export function usualPitches(lines) {
  const counts = new Map(); // size -> Map(distance -> count)
  for (let i = 0; i < lines.length; i++) {
    const a = lines[i];
    for (let j = i + 1; j < lines.length; j++) {
      const b = lines[j],
        gap = b.base - a.base;
      if (gap > a.h * FAR) break;
      if (gap <= a.h * 0.5 || !sameSize(a.h, b.h) || !overlaps(a, b)) continue;
      const size = Math.round(a.h * 2) / 2,
        d = Math.round(gap * 2) / 2;
      if (!counts.has(size)) counts.set(size, new Map());
      const m = counts.get(size);
      m.set(d, (m.get(d) || 0) + 1);
      break;
    }
  }
  const out = new Map();
  for (const [size, m] of counts) {
    let best = 0,
      most = 0;
    for (const [d, n] of m) if (n > most || (n === most && d < best)) [best, most] = [d, n];
    out.set(size, best);
  }
  return out;
}

// Two lines of one paragraph read as one text: a space between them where the words are Latin (after a letter, a digit
// or the punctuation that ends a word, before a letter, a digit or an opening mark); none in Chinese, Japanese or Korean,
// and none after a hyphen.
const ENDS_WORD = /[A-Za-z0-9\u00C0-\u024F\u0370-\u03FF\u0400-\u04FF,.;:!?)\]}%"'’”»]$/;
const STARTS_WORD = /^[A-Za-z0-9\u00C0-\u024F\u0370-\u03FF\u0400-\u04FF("'‘“«[]/;
export function joinText(a, b) {
  return a + (ENDS_WORD.test(a) && STARTS_WORD.test(b) ? ' ' : '') + b;
}

// A paragraph set without room above it still shows where it starts: the line before it, flush left, stops short of the
// right edge, and it is set in. Centred lines aren't mistaken for that: the line before them doesn't start flush left
// and stop short, or it is the widest one.
function startsAnew(k, l) {
  return l.x - k.x > l.h * 0.8 && Math.abs(k.lastX - k.x) < l.h * 0.3 && k.x + k.w - k.lastRight > l.h * 2;
}

export function paragraphs(lines, ruleBetween = () => false) {
  const usual = usualPitches(lines),
    blocks = [];
  for (const l of lines) {
    const home = blocks.find((k) => {
      // the larger of the two, so that one line set a little tight (a fraction, a footnote mark) doesn't cut the rest off
      const gap = l.base - k.lastBase,
        pitch = Math.max(k.pitch, usual.get(Math.round(k.size * 2) / 2) || 0),
        far = pitch ? Math.min(pitch * SLACK, l.h * FAR) : l.h * FAR;
      return (
        gap > 0
        && gap < far
        && sameSize(k.size, l.h)
        && l.x < k.x + k.w
        && l.right > k.x
        && Math.abs(l.x - k.x) < l.h * 2.5
        && !ruleBetween(k, l)
        && !startsAnew(k, l)
        // no other paragraph in between, above this line (one in the next column doesn't count)
        && !blocks.some(
          (o) => o !== k && o.lastBase > k.lastBase && o.lastBase < l.base && o.x < l.right && o.x + o.w > l.x
        )
      );
    });
    const s = l.s.trimEnd();
    if (home) {
      const gap = l.base - home.lastBase;
      home.lh = gap;
      home.pitch = home.pitch ? Math.min(home.pitch, gap) : gap;
      home.text = joinText(home.text, s);
      home.lastBase = l.base;
      home.lastX = l.x;
      home.lastRight = l.right;
      // a first line set in from the left mustn't cut off the right edge once a later line starts further left
      const right = Math.max(home.x + home.w, l.right);
      home.x = Math.min(home.x, l.x);
      home.w = right - home.x;
      home.h = l.base + l.h * 0.25 - home.y;
      home.lines++;
    } else
      blocks.push({
        id: blocks.length,
        text: s,
        x: l.x,
        y: l.base - l.h * 0.95,
        w: l.right - l.x,
        h: l.h * 1.2,
        size: l.h,
        lh: l.h * 1.5,
        pitch: 0,
        // where the first line starts: further right than the rest when the paragraph is indented
        first: l.x,
        lastX: l.x,
        lastRight: l.right,
        lastBase: l.base,
        firstBase: l.base,
        f: l.f,
        lines: 1,
      });
  }
  return blocks;
}
