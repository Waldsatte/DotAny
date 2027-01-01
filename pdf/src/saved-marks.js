// The marks an earlier save put into a file, taken up again as marks of this window: what own-marks.js read off a page's
// annotations, turned into the marks the window draws, in the page's coordinates.
import { THIN, rectOf } from './highlight.js';

const KINDS = {
  DotAnyHl: 'Highlight',
  DotAnyUnder: 'Underline',
  DotAnyStrike: 'StrikeOut',
  DotAnyInk: 'Ink',
  DotAnyBox: 'Square',
  DotAnyNote: 'FreeText',
};
const hexOf = (rgb) =>
  '#'
  + [...rgb]
    .map((v) => Math.round(v).toString(16).padStart(2, '0'))
    .join('')
    .toUpperCase();
// the family's own fonts, as a note's appearance names them (embed.rs)
const FAMILY = ['StackSansText', 'HarmonyOSSansSC'];

/** The marks among a page's annotations (PDF.js's getAnnotations, of every kind) that can be taken up again, as
 *  [{ id, mark }]. `vt`: the page's viewport transform, from the file's coordinates to the page's; `named`: the
 *  highlighter's own colours, { name: '#RRGGBB' }. A note also says in `box` where the file shows it, and in `upright`
 *  whether that is the way the window would write it. */
export function marksIn(notes, vt, named) {
  const mine = notes.filter((a) => a.dotanyMark),
    toPage = (x, y) => [vt[0] * x + vt[2] * y + vt[4], vt[1] * x + vt[3] * y + vt[5]],
    scale = Math.sqrt(Math.abs(vt[0] * vt[3] - vt[1] * vt[2])),
    out = [];
  for (const a of mine) {
    const got = a.dotanyMark,
      { name } = got,
      kind = name.replace(/\d+$/, '');
    // the name is what the save takes a mark out by, so it has to be the only one; and one that was answered with a
    // comment stays the file's, or the answer would be left without what it answers
    if (a.subtype !== KINDS[kind] || mine.some((b) => b !== a && b.dotanyMark.name === name)) continue;
    if (notes.some((b) => b.inReplyTo === a.id)) continue;
    const mark =
      kind === 'DotAnyNote'
        ? note(got, a, toPage, vt, scale)
        : kind === 'DotAnyBox'
          ? box(got, toPage, scale)
          : !a.color
            ? null
            : kind === 'DotAnyInk'
              ? stroke(got, a, toPage, scale)
              : onWords(got, a, toPage, named, { DotAnyHl: 'hl', DotAnyUnder: 'under', DotAnyStrike: 'strike' }[kind]);
    if (mark) out.push({ id: a.id, mark: { ...mark, saved: name } });
  }
  return out;
}
function onWords({ quads }, a, toPage, named, kind) {
  const rects = [];
  for (let i = 0; i < quads.length; i += 8)
    rects.push(rectOf([0, 2, 4, 6].flatMap((k) => toPage(quads[i + k], quads[i + k + 1]))));
  if (rects.includes(null)) return null;
  // a highlight is in the file as the colour it makes on white paper; the panel's own are known by theirs
  const rgb = [...a.color],
    made = (hex, i) => {
      const v = parseInt(hex.slice(1 + 2 * i, 3 + 2 * i), 16);
      return kind === 'hl' ? 255 - THIN * (255 - v) : v;
    },
    known = Object.keys(named).find((k) => rgb.every((v, i) => Math.abs(v - made(named[k], i)) < 1.5));
  return { t: 'hl', kind, color: known || hexOf(rgb), rects };
}
function box({ box: [x, y, w, h], width, stroke: line, fill }, toPage, scale) {
  const [ax, ay] = toPage(x, y),
    [bx, by] = toPage(x + w, y + h),
    hex = (c) => c && hexOf(c.map((v) => v * 255));
  return {
    t: 'box',
    x: Math.min(ax, bx),
    y: Math.min(ay, by),
    w: Math.abs(bx - ax),
    h: Math.abs(by - ay),
    // one with no line around it has the line it would get, should it be given one
    size: width ? Math.round(width * scale * 100) / 100 : 1,
    stroke: hex(line),
    fill: hex(fill),
  };
}
// a stroke's outline is kept as the file draws it, not worked out again from its line
function stroke({ width, outline }, a, toPage, scale) {
  const [line] = a.inkLists || [];
  if (a.inkLists?.length !== 1 || line.length < 2) return null;
  const pts = [];
  for (let i = 0; i < line.length; i += 2) pts.push(...toPage(line[i], line[i + 1]));
  const mark = { t: 'brush', color: hexOf(a.color), size: width * scale, pts };
  if (outline) {
    mark.edge = edgeOf(outline, toPage);
    if (!mark.edge) return null;
  }
  return mark;
}
/** The points a stroke's outline was drawn through (ink.js's `outline`), from the closed path in the file ("x y m
 *  x y x y x y c … h"): each curve there stands for one with a single control point, which is the outline's own. Null
 *  for a path that wasn't made that way. */
export function edgeOf(ops, toPage) {
  const f = (v) => Math.round(v * 1000) / 1000,
    out = [],
    ends = [];
  let at = [],
    now = null;
  for (const w of ops.split(' ')) {
    if (w === 'm') now = toPage(...at);
    else if (w === 'c') {
      const c = toPage(at[0], at[1]);
      out.push(...[0, 1].map((k) => f(now[k] + 1.5 * (c[k] - now[k]))));
      ends.push((now = toPage(at[4], at[5])));
    } else if (w !== 'h') {
      at.push(+w);
      continue;
    }
    at = [];
  }
  const n = ends.length,
    between = (i, k) => (out[2 * i + k] + out[2 * ((i + 1) % n) + k]) / 2;
  return n > 2 && ends.every((e, i) => [0, 1].every((k) => Math.abs(e[k] - between(i, k)) < 0.05)) ? out : null;
}
function note(got, a, toPage, vt, scale) {
  const [ax, ay] = toPage(a.rect[0], a.rect[1]),
    [bx, by] = toPage(a.rect[2], a.rect[3]),
    size = Math.round(got.size * scale * 100) / 100,
    box = { x: Math.min(ax, bx), y: Math.min(ay, by), w: Math.abs(bx - ax), h: Math.abs(by - ay) },
    m = got.place;
  if (/[\r\n]/.test(got.words) || !(size > 0)) return null;
  // the words stand upright on the page when the matrix they are placed by undoes the page's own
  const undone = [
    vt[0] * m[0] + vt[2] * m[1],
    vt[1] * m[0] + vt[3] * m[1],
    vt[0] * m[2] + vt[2] * m[3],
    vt[1] * m[2] + vt[3] * m[3],
  ];
  const upright = [1, 0, 0, 1].every((v, i) => Math.abs(undone[i] - v) < 0.01) && Math.abs(box.h - size * 1.2) < 0.1;
  // the computer's font it was written in, if one was picked, by its name without spaces
  const plain = got.fonts.map((f) => f.replace(/-Bold$/, '')),
    font = plain.find((f) => f && !FAMILY.includes(f)) || null;
  return {
    t: 'text',
    x: box.x,
    y: box.y,
    words: got.words,
    color: hexOf(got.color.map((v) => v * 255)),
    size,
    bold: got.heavier || got.fonts.some((f) => /-Bold$/.test(f)),
    font,
    box,
    upright,
  };
}
