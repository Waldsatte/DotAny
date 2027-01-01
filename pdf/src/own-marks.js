// A mark DotAny PDF put into a file (a highlight, a line under or through words, a pen stroke, a rectangle, a note) is an annotation
// like any other program's. Opened again it is to be a mark that can be changed and deleted, so it has to be told from
// the others, by the name it was given (/NM, save.rs). PDF.js keeps that name to itself, puts the corners of a mark on
// words in an order that no longer says which way they run, and says nothing of a stroke's outline or a note's fonts.
// scripts/build.mjs puts this function into PDF.js's worker, where an annotation is read. It answers
//   { name, quads }                               a mark on words: its corners as they are written
//   { name, width, outline }                      a stroke: the closed path it fills, "x y m … c h", or '' for a plain line
//   { name, words, size, color, place, fonts, heavier }   a note: size and colour as its /DA says, the matrix its words
//                                                 are placed by, its fonts' names, and whether they are drawn heavier
//   { name, width, stroke, fill, box }            a rectangle: its colours (0 to 1, or null), and x, y, width, height
// or null for one that isn't such a mark, or that another program has since changed or added something to (a comment, an
// opacity, a lock), which stays in the page as the file has it.
// Kept free of imports so it can be copied in as it is.
export function ownMark(dict) {
  const name = dict.get('NM'),
    kind = typeof name === 'string' && (/^DotAny(Hl|Under|Strike|Ink|Box|Note)\d+$/.exec(name) || [])[1];
  // 4 is /F's bit for printing: it may be on or off, and any other one means something this window wouldn't keep
  if (!kind || (dict.get('CA') ?? 1) !== 1 || (dict.get('F') || 0) & ~4) return null;
  if (['RC', 'IRT', 'OC'].some((k) => dict.has(k))) return null;
  // a note's words are its /Contents; on any other mark they are a comment someone wrote
  const words = dict.get('Contents');
  if (kind !== 'Note' && words) return null;
  if (kind !== 'Note' && kind !== 'Ink' && kind !== 'Box') {
    const quads = dict.getArray('QuadPoints');
    const whole = Array.isArray(quads) && quads.length && !(quads.length % 8) && quads.every(Number.isFinite);
    return whole ? { name, quads } : null;
  }
  // how it looks, as save.rs draws it; a program that changed the mark has drawn it its own way, or moved it by /Rect
  const look = dict.get('AP')?.get?.('N'),
    rect = dict.getArray('Rect'),
    box = look?.dict?.getArray('BBox');
  if (!box || !rect || look.dict.has('Matrix') || rect.some((v, i) => !(Math.abs(v - box[i]) < 0.01))) return null;
  const ops = look.getString();
  if (kind === 'Ink') {
    const width = dict.get('BS')?.get('W');
    if (!(width > 0)) return null;
    if (/^[-\d. ]+ RG [\d.]+ w 1 J 1 j [^f]*S\s*$/.test(ops)) return { name, width, outline: '' };
    const filled = /^[-\d. ]+ rg ([-\d. ]+ m (?:[-\d. ]+ c )+h) f\s*$/.exec(ops);
    return filled && { name, width, outline: filled[1] };
  }
  if (kind === 'Box') {
    const n4 = '((?:-?[\\d.]+ ){4})re ',
      m = new RegExp(`^(?:((?:[\\d.]+ ){3})rg ${n4}f )?(?:((?:[\\d.]+ ){3})RG ([\\d.]+) w ${n4}S )?$`).exec(ops),
      list = (v) => (v ? v.trim().split(' ').map(Number) : null);
    if (!m || (!m[1] && !m[3]) || (m[2] && m[5] && m[2] !== m[5])) return null;
    return { name, width: m[4] ? +m[4] : 0, fill: list(m[1]), stroke: list(m[3]), box: list(m[2] || m[5]) };
  }
  const n = '(-?[\\d.]+) ',
    placed = new RegExp(`^q ${n.repeat(6)}cm\\s`).exec(ops),
    da = new RegExp(`^/Helv ${n}Tf ${n}${n}${n}rg$`).exec(dict.get('DA') || ''),
    fonts = look.dict.get('Resources')?.get('Font');
  if (!placed || !da || !fonts || typeof words !== 'string' || !words) return null;
  const nums = (m) => m.slice(1).map(Number),
    [size, ...color] = nums(da);
  // text strings outside ASCII are UTF-16 after a byte order mark
  const said = words.startsWith('\xFE\xFF')
    ? words.slice(2).replace(/([^])([^])/g, (_, a, b) => String.fromCharCode(a.charCodeAt(0) * 256 + b.charCodeAt(0)))
    : words;
  return {
    name,
    words: said,
    size,
    color,
    place: nums(placed),
    // each without the six letters that say it is a subset
    fonts: [...fonts.getKeys()].map((k) =>
      String(fonts.get(k)?.get('BaseFont')?.name || '').replace(/^[A-Z]{6}\+/, '')
    ),
    heavier: / 2 Tr /.test(ops),
  };
}
