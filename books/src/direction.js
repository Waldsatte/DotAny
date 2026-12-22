// Which way a book reads, read from the book itself: a text set vertically (columns top to bottom, right to left) and
// pages turned right to left; and, for comics, the size of each picture, so two pages can be shown side by side.
// Nothing here needs a window or the DOM: the readers (readers.js) hand it text and bytes, so it also runs in Node.

// ---------- CSS: only what decides the direction of the text, read from the rules as written ----------
/** The style rules of a style sheet, in order: `{ selector, body }`. Rules inside @media and @supports count; @font-face,
 * @page and the like are not style rules. */
export function cssRules(text) {
  const src = String(text || '').replace(/\/\*[\s\S]*?\*\//g, '');
  const out = [];
  const walk = (s) => {
    let i = 0;
    while (i < s.length) {
      const open = s.indexOf('{', i);
      if (open < 0) break;
      // a statement before the rule (@charset, @import, @namespace) ends with a semicolon
      let head = s.slice(i, open);
      head = head.slice(head.lastIndexOf(';') + 1).trim();
      let depth = 1,
        j = open + 1;
      for (; j < s.length && depth; j++) {
        if (s[j] === '{') depth++;
        else if (s[j] === '}') depth--;
      }
      const body = s.slice(open + 1, depth ? j : j - 1);
      if (/^@(media|supports|layer|document)\b/i.test(head)) walk(body);
      else if (head && head[0] !== '@') out.push({ selector: head, body });
      i = j;
    }
  };
  walk(src);
  return out;
}
/** A rule's (or a `style` attribute's) declarations, by property name in lower case; the last one written wins. */
export function declarations(body) {
  const d = {};
  for (const part of String(body || '').split(';')) {
    const c = part.indexOf(':');
    if (c < 0) continue;
    const name = part.slice(0, c).trim().toLowerCase(),
      value = part
        .slice(c + 1)
        .replace(/!important/i, '')
        .trim()
        .toLowerCase();
    if (name && value) d[name] = value;
  }
  return d;
}
const pick = (d, names) => {
  for (const n of names) if (d[n]) return d[n];
  return '';
};
// the EPUB 3 and Kindle prefixed names, and WebKit's, beside the standard one
const WRITING = ['writing-mode', '-epub-writing-mode', '-webkit-writing-mode'];
const COMBINE = ['text-combine-upright', '-epub-text-combine', '-webkit-text-combine', 'text-combine'];
const ORIENT = ['text-orientation', '-epub-text-orientation', '-webkit-text-orientation'];
const DOTS = [
  'text-emphasis-style',
  '-epub-text-emphasis-style',
  '-webkit-text-emphasis-style',
  'text-emphasis',
  '-epub-text-emphasis',
  '-webkit-text-emphasis',
];
/** 'v' for a vertical writing mode that reads right to left, 'h' for horizontal, '' when not said. (vertical-lr, which
 * reads left to right, is Mongolian's; it is not taken as the vertical this reader lays out.) */
export function writingValue(v) {
  if (/^(vertical-rl|tb-rl|tb)\b/.test(v)) return 'v';
  if (/^(horizontal-tb|lr-tb|lr|rl-tb|rl|horizontal)\b/.test(v)) return 'h';
  return '';
}
/** How an element is marked by its declarations: 'tcy' (a few characters set across within a vertical line),
 * 'up' (characters kept upright), 'em-dot' or 'em-sesame' (emphasis marks beside the characters), or ''. */
export function markOf(d) {
  const c = pick(d, COMBINE);
  if (c && /^(all|horizontal|digits)\b/.test(c)) return 'tcy';
  if (/^upright\b/.test(pick(d, ORIENT))) return 'up';
  const e = pick(d, DOTS);
  if (e && !/^none\b/.test(e)) return /\bdot\b/.test(e) ? 'em-dot' : 'em-sesame';
  return '';
}
/**
 * What a book's style sheets say about direction: `writing`, the rules that set a writing mode, in order
 * (`{ selector, way: 'v' | 'h' }`); and `marks`, the rules that mark characters (`{ selector, mark }`, see markOf).
 */
export function lookOf(cssText) {
  const writing = [],
    marks = [];
  for (const { selector, body } of cssRules(cssText)) {
    const d = declarations(body);
    const way = writingValue(pick(d, WRITING));
    if (way) writing.push({ selector, way });
    const mark = markOf(d);
    if (mark) marks.push({ selector, mark });
  }
  return { writing, marks };
}

// ---------- the package and ComicInfo ----------
/** The spine's page-progression-direction in an OPF: 'rtl', 'ltr', or '' (the book's default). */
export function spineDirection(opf) {
  const spine = /<(?:\w+:)?spine\b[^>]*>/i.exec(String(opf || ''));
  const m = spine && /\bpage-progression-direction\s*=\s*["']\s*(rtl|ltr)\s*["']/i.exec(spine[0]);
  return m ? m[1].toLowerCase() : '';
}
/** Whether a comic's ComicInfo.xml says it reads right to left (Manga: YesAndRightToLeft). */
export function comicRtl(xml) {
  return /<Manga>\s*YesAndRightToLeft\s*<\/Manga>/i.test(String(xml || ''));
}

// ---------- pictures: their size from the first bytes, without decoding them ----------
/** `{ w, h }` of a JPEG, PNG, GIF, WebP or BMP, or null when it can't be told. */
export function pictureSize(b) {
  if (!b || b.length < 16) return null;
  const be16 = (i) => (b[i] << 8) | b[i + 1],
    le16 = (i) => b[i] | (b[i + 1] << 8),
    le24 = (i) => b[i] | (b[i + 1] << 8) | (b[i + 2] << 16),
    be32 = (i) => ((b[i] << 24) | (b[i + 1] << 16) | (b[i + 2] << 8) | b[i + 3]) >>> 0,
    le32 = (i) => b[i] | (b[i + 1] << 8) | (b[i + 2] << 16) | (b[i + 3] << 24) | 0,
    tag = (i, s) => [...s].every((c, k) => b[i + k] === c.charCodeAt(0));
  const ok = (w, h) => (w > 0 && h > 0 ? { w, h } : null);
  if (b[0] === 0x89 && tag(1, 'PNG')) return b.length >= 24 ? ok(be32(16), be32(20)) : null;
  if (tag(0, 'GIF8')) return ok(le16(6), le16(8));
  if (tag(0, 'BM') && b.length >= 26) return ok(Math.abs(le32(18)), Math.abs(le32(22)));
  if (tag(0, 'RIFF') && tag(8, 'WEBP') && b.length >= 30) {
    if (tag(12, 'VP8 ')) return ok(le16(26) & 0x3fff, le16(28) & 0x3fff);
    if (tag(12, 'VP8L'))
      return ok(
        1 + (((b[22] & 0x3f) << 8) | b[21]),
        1 + (((b[24] & 0x0f) << 10) | (b[23] << 2) | ((b[22] & 0xc0) >> 6))
      );
    if (tag(12, 'VP8X')) return ok(1 + le24(24), 1 + le24(27));
    return null;
  }
  if (b[0] === 0xff && b[1] === 0xd8) {
    let i = 2;
    while (i + 9 < b.length) {
      if (b[i] !== 0xff) return null;
      const m = b[i + 1];
      // fill bytes, and markers that stand alone
      if (m === 0xff) {
        i++;
        continue;
      }
      if (m === 0x01 || (m >= 0xd0 && m <= 0xd7)) {
        i += 2;
        continue;
      }
      // a start of frame (every kind but DHT, JPG and DAC) holds the size
      if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) return ok(be16(i + 7), be16(i + 5));
      i += 2 + be16(i + 2);
    }
  }
  return null;
}

// ---------- what is shown together ----------
/**
 * The pages shown at once, as lists of page numbers from 0. One by one, or (`two`) side by side as a printed book lies
 * open: the first page, its cover, alone, and then pairs; a picture wider than it is tall is already a spread and stands
 * alone, and so does a page whose partner would be one. A page whose size isn't known is taken as an upright one.
 */
export function spreads(sizes, two) {
  const n = sizes.length,
    out = [];
  if (!two) {
    for (let i = 0; i < n; i++) out.push([i]);
    return out;
  }
  const wide = (i) => !!sizes[i] && sizes[i].w > sizes[i].h;
  for (let i = 0; i < n;) {
    if (i === 0 || wide(i) || i + 1 >= n || wide(i + 1)) out.push([i++]);
    else {
      out.push([i, i + 1]);
      i += 2;
    }
  }
  return out;
}

// ---------- numbers set across ----------
/**
 * Vertical Japanese and Chinese set a number of one or two half-width digits across, inside the line (縦中横), and so
 * a pair of half-width ! and ?. A book that marks these itself is left as it marks them; for one that doesn't, this
 * wraps them in the HTML of a chapter (text only, never inside a tag). Longer numbers stay turned on their side.
 */
export function setAcross(html) {
  return String(html).replace(/(<[^>]*>)|([^<]+)/g, (m, tag, text) =>
    tag
      ? tag
      : text.replace(
          /(?<![0-9A-Za-z.,:/#&!?])([0-9]{1,2}|[!?]{2})(?![0-9A-Za-z.,:/%;!?])/g,
          '<span class="tcy">$1</span>'
        )
  );
}
