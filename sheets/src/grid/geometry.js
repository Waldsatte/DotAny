// Where rows and columns sit: offsets as prefix sums of their sizes, rebuilt only when something marks them stale, and
// found again by binary search, so a sheet of a million rows of different heights scrolls as lightly as ten. A hidden
// row or column has size 0. When every item has the same size (most text tables) no array is built at all.

/**
 * One axis (rows or columns). `set(count, sizeOf, even)` describes it: `count` items, `sizeOf(i)` the size of item i,
 * `even` the size every item has when they are all alike (then `sizeOf` is never called), 0 when they differ.
 * Items past `count` take the size `tail` (the default), so a position just past the last row still has a place.
 */
export function axis(tail = 30) {
  let n = 0,
    pre = new Float64Array(1),
    even = tail,
    sizeOf = null,
    stale = false;
  const build = () => {
    if (!stale) return;
    stale = false;
    if (even) return;
    if (pre.length < n + 1) pre = new Float64Array(Math.max(n + 1, Math.ceil(pre.length * 1.5)));
    pre[0] = 0;
    for (let i = 0; i < n; i++) pre[i + 1] = pre[i] + sizeOf(i);
  };
  const ax = {
    set(count, fn, evenSize = 0) {
      n = Math.max(0, count | 0);
      sizeOf = fn;
      even = evenSize;
      stale = true;
    },
    /** Mark the sizes as changed without changing how they are worked out. */
    invalidate() {
      stale = true;
    },
    get count() {
      return n;
    },
    get even() {
      return even;
    },
    /** Where item i starts (0 for the first); past the last item, the default size each. */
    start(i) {
      build();
      if (i <= 0) return 0;
      if (even) return i * even;
      if (i <= n) return pre[i];
      return pre[n] + (i - n) * tail;
    },
    /** The size of item i. */
    size(i) {
      build();
      if (even) return even;
      if (i < 0) return 0;
      if (i >= n) return tail;
      return pre[i + 1] - pre[i];
    },
    /** The total size of all items. */
    total() {
      return ax.start(n);
    },
    /** The item at offset y: the last item that starts at or before y and has a size (y past the end: the last). */
    at(y) {
      build();
      if (n <= 0) return 0;
      if (even) return Math.max(0, Math.min(n - 1, Math.floor(y / even)));
      if (y <= 0) {
        let i = 0;
        while (i < n - 1 && pre[i + 1] - pre[i] === 0) i++;
        return i;
      }
      let lo = 0,
        hi = n - 1;
      while (lo < hi) {
        const mid = (lo + hi + 1) >> 1;
        if (pre[mid] <= y) lo = mid;
        else hi = mid - 1;
      }
      // a run of hidden items starting exactly at y: the one after them, which is what shows there
      while (lo < n - 1 && pre[lo + 1] - pre[lo] === 0) lo++;
      return lo;
    },
  };
  return ax;
}
