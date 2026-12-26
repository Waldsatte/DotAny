// Finding a page in PDF.js's worker walks the page tree from the first page every time. A tree is meant to be balanced,
// but many programs list every page of a book in one node: reading the sizes of its 6,000 pages then takes some 20
// million steps, seconds of waiting before the first page shows. For a tree like that this reads the list once and
// answers [[page's Dict, its Ref], …] in order; for any other tree, or one with anything in the list that isn't a page,
// it answers null and PDF.js walks as before. scripts/build.mjs puts this function into PDF.js's worker, at the start of
// Catalog.getPageDict. Kept free of imports so it can be copied in as it is; PDF.js's own classes are handed in.
export function flatPages(catalog, { Ref, Dict, isName }) {
  return (catalog.dotanyFlat ||= (async () => {
    try {
      const top = catalog.toplevelPagesDict,
        kids = top.get('Kids');
      if (!Array.isArray(kids) || kids.length < 64 || top.get('Count') !== kids.length) return null;
      const pages = [];
      for (const ref of kids) {
        if (!(ref instanceof Ref)) return null;
        const page = await catalog.xref.fetchAsync(ref);
        if (!(page instanceof Dict) || !(isName(page.get('Type'), 'Page') || !page.has('Kids'))) return null;
        pages.push([page, ref]);
      }
      // what the walk would have noted, for the bookmarks and links that ask which page a Ref is
      pages.forEach(([, ref], i) => {
        if (!catalog.pageKidsCountCache.has(ref)) catalog.pageKidsCountCache.put(ref, 1);
        if (!catalog.pageIndexCache.has(ref)) catalog.pageIndexCache.put(ref, i);
      });
      return pages;
    } catch {
      return null;
    }
  })());
}
