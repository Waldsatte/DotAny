// Editing spans: `spans` are the parts of the source still in the song, in frames, and every edit makes a new list, so
// undo is just keeping the old ones. A span [x, y] with x > y plays source frames y to x backwards, from x - 1 down (a
// reverse). A dotany job's edit (shared/web/job.js) is the same edits, read from its args.

const spanLen = ([x, y]) => Math.abs(y - x);
// frames p to q of a span, counted the way it plays
const part = ([x, y], p, q) => (x <= y ? [x + p, x + q] : [x - p, x - q]);

/** The spans without frames a to z of the song as it now plays (a cut). */
export function cutSpans(list, a, z) {
  const out = [];
  let at = 0;
  for (const span of list) {
    const len = spanLen(span),
      from = at,
      to = at + len;
    if (a > from) out.push(part(span, 0, Math.min(len, a - from)));
    if (z < to) out.push(part(span, Math.max(0, z - from), len));
    at = to;
  }
  return out.filter((span) => spanLen(span) > 0);
}
/** Only frames a to z of the song as it now plays (a trim to the selection). */
export function keepSpans(list, a, z) {
  const out = [];
  let at = 0;
  for (const span of list) {
    const len = spanLen(span),
      from = at,
      to = at + len;
    const p = Math.max(a, from),
      q = Math.min(z, to);
    if (q > p) out.push(part(span, p - from, q - from));
    at = to;
  }
  return out;
}
/** Frames a to z of the song as it now plays, played backwards (a reverse); the rest stays as it is. */
export function reverseSpans(list, a, z) {
  const middle = keepSpans(list, a, z)
    .reverse()
    .map(([x, y]) => [y, x]);
  return [...keepSpans(list, 0, a), ...middle, ...keepSpans(list, z, Infinity)];
}
export const lengthOf = (list) => list.reduce((n, span) => n + spanLen(span), 0);

// the adjust panel's reverb spaces, besides off (fx.rs's Space)
const SPACES = ['room', 'hall'];

const seconds = (v, what) => {
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0) throw new Error(`${what} must be a number of seconds, 0 or more`);
  return n;
};

/**
 * A job's edit of a whole song (frames long, at rate): args { format, trim?: [start, end] seconds, fadeIn?, fadeOut?,
 * normalize?, reverb?: { space: 'room' | 'hall', amount?: 0-100 }, tags?: { title?, artist?, album? }, cover?: path
 * of a JPEG or PNG }. Answers the editor's own settings for it: the spans kept (the selection's Keep), the fades (no
 * longer than half the song, as the sliders keep them), loudness levelling, the reverb's space and strength (the
 * adjust panel's chips and slider, 50 when no strength is given), the tags to change and the cover to set. formats:
 * the formats the song can be saved in. Throws for an edit the editor can't make.
 */
export function editFrom(args, frames, rate, formats) {
  const format = String(args.format || '').toLowerCase();
  if (!formats.includes(format)) throw new Error(`format ${args.format} is not one this tool writes`);
  let spans = [[0, frames]];
  if (args.trim != null) {
    if (!Array.isArray(args.trim) || args.trim.length !== 2) throw new Error('trim is [start, end] in seconds');
    const a = seconds(args.trim[0], 'trim start'),
      z = Math.min(seconds(args.trim[1], 'trim end'), frames / rate);
    if (!(z > a)) throw new Error('trim leaves nothing of the song');
    spans = keepSpans(spans, Math.round(a * rate), Math.round(z * rate));
    if (!lengthOf(spans)) throw new Error('trim leaves nothing of the song');
  }
  const half = lengthOf(spans) / rate / 2;
  let space = 'off',
    wet = 50;
  if (args.reverb != null) {
    const r = typeof args.reverb === 'string' ? { space: args.reverb } : args.reverb;
    space = String(r?.space ?? '').toLowerCase();
    if (!SPACES.includes(space)) throw new Error(`reverb is one of ${SPACES.join(', ')}`);
    if (r.amount != null) {
      wet = Number(r.amount);
      if (!Number.isFinite(wet) || wet < 0 || wet > 100) throw new Error('reverb amount is from 0 to 100');
      wet = Math.round(wet);
    }
  }
  let cover = null;
  if (args.cover != null) {
    if (typeof args.cover !== 'string' || !args.cover.trim()) throw new Error('cover is the path of a JPEG or PNG');
    cover = args.cover;
  }
  const tags = {};
  for (const k of ['title', 'artist', 'album']) if (args.tags && args.tags[k] != null) tags[k] = String(args.tags[k]);
  return {
    format,
    spans,
    fadeIn: Math.min(args.fadeIn == null ? 0 : seconds(args.fadeIn, 'fadeIn'), half),
    fadeOut: Math.min(args.fadeOut == null ? 0 : seconds(args.fadeOut, 'fadeOut'), half),
    level: !!args.normalize,
    space,
    wet,
    tags,
    cover,
  };
}
