// Which pages are picked in the page view, where a click picks a page or lets it go.

/**
 * Picking by clicks: `click(pages, picked, pg, shift)` gives the pages picked after a click on `pg`. With Shift, every
 * page from the last one clicked through `pg` is picked too, and another Shift-click moves that end of the run, as in
 * Explorer and the Finder. `picked` is never changed: a new Set comes back.
 */
export function pagePicker() {
  // the page clicked last, what was picked then, and the Set given back for the last click
  let from = null,
    base = new Set(),
    last = null;
  return {
    click(pages, picked, pg, shift) {
      const a = shift && picked.size ? pages.indexOf(from) : -1,
        b = pages.indexOf(pg);
      if (a < 0) {
        last = new Set(picked);
        if (!last.delete(pg)) last.add(pg);
        from = pg;
        base = last;
        return last;
      }
      // picked some other way since (Select All, a page put in): that stays, and the run is added to it
      if (picked !== last) base = picked;
      last = new Set([...base, ...pages.slice(Math.min(a, b), Math.max(a, b) + 1)]);
      return last;
    },
  };
}
