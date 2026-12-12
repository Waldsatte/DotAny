// The pictures on a page, for Word: where each picture the page paints lands, from PDF.js's operator list.
// A picture is painted into the unit square of the transform current at that moment, so following the operator list's
// save, restore and transform (and the transforms forms and groups bring) gives each picture's box on the page. Ones
// covering most of the page (a background, or the scan under the words of a scanned page) are left out first, so they
// don't swallow the pictures over them; the rest that touch are joined into one (a picture cut into strips, a photo with
// a frame painted as a second picture), and what is then still very small (bullets, rules drawn as pictures) is left
// out. Boxes are in the page's viewport coordinates at scale 1: x to the right, y down.

const mul = (m, n) => [
  m[0] * n[0] + m[2] * n[1],
  m[1] * n[0] + m[3] * n[1],
  m[0] * n[2] + m[2] * n[3],
  m[1] * n[2] + m[3] * n[3],
  m[0] * n[4] + m[2] * n[5] + m[4],
  m[1] * n[4] + m[3] * n[5] + m[5],
];
const apply = (m, x, y) => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];

// smaller than this on either side, in points: a dot, a rule, an icon in a line of text
export const MIN_SIDE = 24;
// more of the page than this: a background or a scan, not a picture among the words
export const MAX_SHARE = 0.8;

// ops: { fnArray, argsArray } from page.getOperatorList(); OPS: PDF.js's operator numbers; vt: the page's viewport
// transform at scale 1; w, h: the page's size in that viewport
export function pictureBoxes({ fnArray, argsArray }, OPS, vt, w, h) {
  const paints = new Set(
    [OPS.paintImageXObject, OPS.paintInlineImageXObject, OPS.paintImageMaskXObject].filter((n) => n != null)
  );
  const stack = [];
  let ctm = [1, 0, 0, 1, 0, 0];
  const found = [];
  for (let i = 0; i < fnArray.length; i++) {
    const fn = fnArray[i],
      args = argsArray[i];
    if (fn === OPS.save) stack.push(ctm);
    else if (fn === OPS.restore) ctm = stack.pop() || ctm;
    else if (fn === OPS.transform) ctm = mul(ctm, args);
    else if (fn === OPS.paintFormXObjectBegin) {
      stack.push(ctm);
      if (Array.isArray(args[0]) && args[0].length === 6) ctm = mul(ctm, args[0]);
    } else if (fn === OPS.beginGroup) {
      stack.push(ctm);
      const g = args[0];
      if (g && Array.isArray(g.matrix) && g.matrix.length === 6) ctm = mul(ctm, g.matrix);
    } else if (fn === OPS.paintFormXObjectEnd || fn === OPS.endGroup) ctm = stack.pop() || ctm;
    else if (paints.has(fn)) {
      const m = mul(vt, ctm),
        q = [apply(m, 0, 0), apply(m, 1, 0), apply(m, 0, 1), apply(m, 1, 1)],
        xs = q.map((p) => p[0]),
        ys = q.map((p) => p[1]);
      found.push({
        x0: Math.max(0, Math.min(...xs)),
        y0: Math.max(0, Math.min(...ys)),
        x1: Math.min(w, Math.max(...xs)),
        y1: Math.min(h, Math.max(...ys)),
      });
    }
  }
  // join boxes that overlap or touch: each pass folds every box into the first it touches, until a pass joins none
  const touch = (a, b) => a.x0 <= b.x1 + 1 && b.x0 <= a.x1 + 1 && a.y0 <= b.y1 + 1 && b.y0 <= a.y1 + 1;
  let boxes = found.filter((b) => b.x1 > b.x0 && b.y1 > b.y0 && (b.x1 - b.x0) * (b.y1 - b.y0) <= MAX_SHARE * w * h);
  for (let n = -1; n !== boxes.length;) {
    n = boxes.length;
    const out = [];
    for (const b of boxes) {
      const a = out.find((o) => touch(o, b));
      if (!a) out.push({ ...b });
      else {
        a.x0 = Math.min(a.x0, b.x0);
        a.y0 = Math.min(a.y0, b.y0);
        a.x1 = Math.max(a.x1, b.x1);
        a.y1 = Math.max(a.y1, b.y1);
      }
    }
    boxes = out;
  }
  // pictures joined can come to cover most of the page too: that is a background in pieces
  return boxes
    .filter((b) => b.x1 - b.x0 >= MIN_SIDE && b.y1 - b.y0 >= MIN_SIDE)
    .filter((b) => (b.x1 - b.x0) * (b.y1 - b.y0) <= MAX_SHARE * w * h)
    .sort((a, b) => a.y0 - b.y0 || a.x0 - b.x0);
}
