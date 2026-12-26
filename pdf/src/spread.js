// Which pages stand side by side while reading: one to a row, two to a row, or two with the first page (a cover) in a
// row of its own. Pages are counted from 0. Nothing here needs a window.

/** The layouts: 'one', 'two', and 'cover' (two, the first page alone). */
export const LAYOUTS = ['one', 'two', 'cover'];

/** The row page `i` of `n` stands in: [its first page, its last]. */
export function rowAt(i, n, layout) {
  if (layout === 'one' || (layout === 'cover' && i === 0)) return [i, i];
  const first = layout === 'cover' ? i - ((i - 1) % 2) : i - (i % 2);
  return [first, Math.min(first + 1, n - 1)];
}

/** The first page of the next row (d = 1) or the one before (d = -1), from page `i`; at either end, the row it is in. */
export function rowStep(i, d, n, layout) {
  const [first, last] = rowAt(i, n, layout);
  if (d > 0) return last + 1 < n ? last + 1 : first;
  return first > 0 ? rowAt(first - 1, n, layout)[0] : first;
}

/** How wide the rows are at scale 1, for pages of these widths (each as shown): the two columns take their widest page
 *  each, a page alone in its row only its own width. */
export function rowsWidth(widths, layout) {
  if (layout === 'one') return Math.max(...widths, 1);
  let left = 0,
    right = 0,
    alone = 1;
  widths.forEach((w, i) => {
    if (layout === 'cover' && i === 0) alone = w;
    else if (rowAt(i, widths.length, layout)[0] === i) left = Math.max(left, w);
    else right = Math.max(right, w);
  });
  return Math.max(left + right, alone);
}
