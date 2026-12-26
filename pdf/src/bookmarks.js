// The document's bookmarks (its outline) as the contents panel edits them, and as a save writes them. The panel keeps
// them as one flat list in reading order, each entry with a depth (0 at the top level; a child is one deeper than the
// entry it belongs to), which is what the panel shows row by row. Everything here takes such a list and gives a new
// one; an entry is copied when it changes and never changed in place. Entries are told apart by `id`. Nothing here
// draws or reads the file.
//
// An entry: { id, title, depth, key, y, dest, url, open, color, style }. `key` is the page it leads to (whatever the
// window uses for a page; null for none), `y` how far down that page, in the page's coordinates at scale 1, `dest` the
// destination as the file wrote it (a kind and its numbers, ISO 32000-1, 12.3.2.2), `url` a web address for an entry
// that opens one instead, `open` whether its children show in a reader's list, `color` [r, g, b] from 0 to 1 and
// `style` the flags a reader draws its title with (1 italic, 2 bold).

/** The depths made sound: the first entry at the top level, none more than one deeper than the entry before it. */
export function normalize(list) {
  let prev = -1;
  return list.map((e) => {
    const d = Math.max(0, Math.min(e.depth | 0, prev + 1));
    prev = d;
    return d === e.depth ? e : { ...e, depth: d };
  });
}

/** Where the entries under entry `i` end: the index after its last descendant. */
export function subtreeEnd(list, i) {
  let j = i + 1;
  while (j < list.length && list[j].depth > list[i].depth) j++;
  return j;
}

// ---------- folding: an entry's children shown or folded away. It is how the list is looked at, not part of the
// bookmarks: a Set of the ids folded (`shut`) beside the list, which a save writes only with bookmarks that were
// edited, as each entry's /Count sign (withOpen). ----------

/** Whether entry `i` has entries under it. */
export const hasKids = (list, i) => i + 1 < list.length && list[i + 1].depth > list[i].depth;

/** Which entries show, one boolean per entry: those with no folded entry (in `shut`) above them. */
export function shownOf(list, shut) {
  // entries deeper than this are under a folded one
  let under = Infinity;
  return list.map((e, i) => {
    if (e.depth > under) return false;
    under = shut.has(e.id) && hasKids(list, i) ? e.depth : Infinity;
    return true;
  });
}

/** The ids of the entries entry `i` is under, the nearest first. */
export function ancestorsOf(list, i) {
  const out = [];
  let d = list[i] ? list[i].depth : 0;
  for (let k = i - 1; k >= 0 && d > 0; k--)
    if (list[k].depth < d) {
      out.push(list[k].id);
      d = list[k].depth;
    }
  return out;
}

/** The folded entries as they are once the entries `ids` show: what they are under is opened. The same Set when
 *  nothing had to open. An entry under one in `held` (folded by hand) opens nothing: it stays hidden there. */
export function revealed(list, shut, ids, held) {
  if (!shut.size) return shut;
  const open = new Set();
  list.forEach((e, i) => {
    if (!ids.has(e.id)) return;
    const over = ancestorsOf(list, i).filter((a) => shut.has(a));
    if (!held || !over.some((a) => held.has(a))) over.forEach((a) => open.add(a));
  });
  if (!open.size) return shut;
  return new Set([...shut].filter((id) => !open.has(id)));
}

/** The folded entries kept to those still in the list that still have children. */
export function shutIn(list, shut) {
  if (!shut.size) return shut;
  const keep = new Set();
  list.forEach((e, i) => {
    if (shut.has(e.id) && hasKids(list, i)) keep.add(e.id);
  });
  return keep.size === shut.size ? shut : keep;
}

/** The entry shown in place of entry `i`: itself when it shows, otherwise the folded entry it is hidden under. */
export function shownFor(list, shut, i) {
  if (i < 0 || i >= list.length) return -1;
  const shown = shownOf(list, shut);
  while (i > 0 && !shown[i]) i--;
  return i;
}

/** Where in the list a place after the `n`th entry shown (0: before them all) is: right after that entry, or after all
 *  that is under it when it is folded. */
export function placeAfter(list, shut, n) {
  if (n <= 0) return 0;
  const shown = shownOf(list, shut);
  let seen = 0;
  for (let i = 0; i < list.length; i++) {
    if (!shown[i]) continue;
    if (++seen === n) return shut.has(list[i].id) ? subtreeEnd(list, i) : i + 1;
  }
  return list.length;
}

/** The list with each entry's `open` as it is shown: a folded entry closed, every other open. */
export const withOpen = (list, shut) =>
  list.map((e) => {
    const open = !shut.has(e.id);
    return e.open === open ? e : { ...e, open };
  });

/** The entries a file starts with folded: those with children that the file lists closed (a negative /Count). */
export const shutFrom = (list) => new Set(list.filter((e, i) => !e.open && hasKids(list, i)).map((e) => e.id));

/** The entries picked (a Set of ids) that aren't under another picked entry, as indices in list order: what moves,
 *  indents or outdents, each taking the entries under it along. */
export function headsOf(list, picked) {
  const out = [];
  let end = -1;
  list.forEach((e, i) => {
    if (i < end || !picked.has(e.id)) return;
    out.push(i);
    end = subtreeEnd(list, i);
  });
  return out;
}

const shift = (list, from, to, by) => {
  for (let k = from; k < to; k++) list[k] = { ...list[k], depth: list[k].depth + by };
};

/** Tab: each picked entry becomes the last child of the entry before it at its own level, with what is under it. An
 *  entry that has none before it at its level stays, and so does one that would go under a picked entry that stayed. */
export function indent(list, picked) {
  const out = list.slice(),
    stayed = new Set();
  for (const i of headsOf(out, picked)) {
    const d = out[i].depth;
    let sib = -1;
    for (let k = i - 1; k >= 0 && out[k].depth >= d; k--)
      if (out[k].depth === d) {
        sib = k;
        break;
      }
    if (sib < 0 || stayed.has(out[sib].id)) {
      stayed.add(out[i].id);
      continue;
    }
    shift(out, i, subtreeEnd(out, i), 1);
  }
  return out;
}

/** Shift+Tab: each picked entry goes up one level, with what is under it, staying where it is in the list; the entries
 *  after it that were its siblings become its children. An entry at the top level stays. */
export function outdent(list, picked) {
  const out = list.slice();
  for (const i of headsOf(out, picked)) if (out[i].depth > 0) shift(out, i, subtreeEnd(out, i), -1);
  return normalize(out);
}

/** The depth an entry put in at index `at` takes: the level of the entry before it, or one deeper when the entry after
 *  it is that entry's first child (it joins those children). 0 at the very top. With `shut` (folded entries, see
 *  shownOf), the entry before it is the one shown there: a place after a folded entry's hidden children is beside that
 *  entry, not among them. */
export function depthAt(list, at, shut) {
  if (at <= 0) return 0;
  let k = at - 1;
  if (shut && shut.size) {
    const shown = shownOf(list, shut);
    while (k > 0 && !shown[k]) k--;
  }
  const above = list[k].depth,
    below = at < list.length ? list[at].depth : -1;
  return below > above ? below : above;
}

/** The picked entries and those under them, moved to index `at` of the list the others make (0 is before all of
 *  them). Each moved group keeps its own shape, its first entry at the level depthAt gives that place (`shut` as
 *  there). */
export function moveTo(list, picked, at, shut) {
  const heads = headsOf(list, picked),
    moving = [],
    groups = [];
  for (const i of heads) {
    const g = list.slice(i, subtreeEnd(list, i));
    groups.push(g);
    moving.push(...g);
  }
  const gone = new Set(moving.map((e) => e.id)),
    rest = list.filter((e) => !gone.has(e.id));
  at = Math.max(0, Math.min(at, rest.length));
  const d = depthAt(rest, at, shut),
    placed = [];
  for (const g of groups) {
    const by = d - g[0].depth;
    placed.push(...g.map((e) => (by ? { ...e, depth: e.depth + by } : e)));
  }
  return normalize([...rest.slice(0, at), ...placed, ...rest.slice(at)]);
}

/** The picked entries taken out; what was under one of them moves up a level, into its place. */
export function removeAll(list, picked) {
  const out = [];
  // the depths of the removed entries still open above the one being read
  const gone = [];
  for (const e of list) {
    while (gone.length && gone[gone.length - 1] >= e.depth) gone.pop();
    if (picked.has(e.id)) {
      gone.push(e.depth);
      continue;
    }
    out.push(gone.length ? { ...e, depth: e.depth - gone.length } : e);
  }
  return normalize(out);
}

/** Entry `id` with a new title; the list as it was for a title that is empty once trimmed. */
export function renamed(list, id, title) {
  const t = titleOf(title);
  if (!t) return list;
  return list.map((e) => (e.id === id && e.title !== t ? { ...e, title: t } : e));
}

/** Where a new bookmark goes in reading order: right after the last entry that leads to the same place or earlier
 *  (`whereOf(entry)` gives [page index, y], or null for one that leads nowhere, which doesn't count). Put in there at
 *  depthAt's level, it becomes the first child of that entry when the entry has children, which all lead further on. */
export function placeOf(list, where, whereOf) {
  let at = 0;
  list.forEach((e, i) => {
    const w = whereOf(e);
    if (w && (w[0] < where[0] || (w[0] === where[0] && w[1] <= where[1]))) at = i + 1;
  });
  return at;
}

/** `entry` put in at index `at`, at the level depthAt gives. */
export function insertAt(list, entry, at) {
  at = Math.max(0, Math.min(at, list.length));
  return normalize([...list.slice(0, at), { ...entry, depth: depthAt(list, at) }, ...list.slice(at)]);
}

/** Words chosen on a page as a bookmark's title: on one line, without the spaces at the ends, at most 200 characters
 *  (cut at a space near the end when there is one). */
export function titleOf(text) {
  let t = String(text || '')
    .replace(/\s+/g, ' ')
    .trim();
  if (t.length > 200) {
    const cut = t.lastIndexOf(' ', 200);
    t = t.slice(0, cut > 150 ? cut : 200).trim();
  }
  return t;
}

/** A fingerprint of the list as a save would write it: which entries, in which order, at which level, under which
 *  title. Two lists with the same one write the same outline. */
export const outlineKey = (list) => list.map((e) => `${e.id}\u0001${e.depth}\u0001${e.title}`).join('\u0002');

/** The list as the save's plan carries it: a tree of { title, page, dest, url, open, color, style, kids }, `page` an
 *  index into the pages saved (`pageOf(entry)`, -1 for a page that isn't among them). An entry that leads to no saved
 *  page and opens no web address is left out, and the entries under it take its place. */
export function treeOf(list, pageOf) {
  const top = [],
    stack = [];
  for (const e of list) {
    while (stack.length && stack[stack.length - 1].depth >= e.depth) stack.pop();
    const page = e.key != null ? pageOf(e) : -1,
      keep = page >= 0 || !!e.url;
    const node = { title: e.title, kids: [] };
    if (keep) {
      if (page >= 0) {
        node.page = page;
        node.dest = Array.isArray(e.dest) && e.dest.length ? e.dest : ['Fit'];
      } else node.url = e.url;
      node.open = !!e.open;
      if (e.color) node.color = e.color;
      if (e.style) node.style = e.style;
    }
    const parent = stack[stack.length - 1];
    (parent ? parent.node.kids : top).push(node);
    stack.push({ depth: e.depth, node, keep });
  }
  // the entries left out hand their children to their parent, in their place
  const lift = (nodes) =>
    nodes.flatMap((n) => {
      const kids = lift(n.kids);
      if (!('page' in n) && !('url' in n)) return kids;
      n.kids = kids;
      return [n];
    });
  return lift(top);
}

// ---------- where on the page: PDF.js's viewport transform at scale 1 (user space to the page as shown) ----------

const apply = (m, x, y) => [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];

/** A point of the page as shown (at scale 1) in the page's user space, where a destination's numbers are. */
export function toUser(vt, x, y) {
  const [a, b, c, d, e, f] = vt,
    det = a * d - b * c;
  if (!det) return [x, y];
  const px = x - e,
    py = y - f;
  return [(d * px - c * py) / det + 0, (a * py - b * px) / det + 0];
}

/** A destination's numbers rounded as a file writes them: two decimals (and never -0). */
const r2 = (v) => Math.round(v * 100) / 100 + 0;

/** The destination a new bookmark gets for a place `y` down a page shown at scale 1: the page's left edge at that
 *  height, the reader's own zoom kept (XYZ with no zoom). */
export function destAt(vt, y) {
  const [ux, uy] = toUser(vt, 0, y);
  return ['XYZ', r2(ux), r2(uy), null];
}

/** How far down the page as shown (at scale 1, 0 its top edge) a destination puts the reader; 0 when it doesn't say.
 *  `dest` is [kind, ...numbers] in user space; `h` the page's height as shown. */
export function destY(dest, vt, h) {
  if (!Array.isArray(dest) || !dest.length) return 0;
  const [kind, ...n] = dest,
    num = (v) => typeof v === 'number' && Number.isFinite(v);
  // a page turned a quarter has user space's x running down the page, not y
  const sideways = Math.abs(vt[1]) > Math.abs(vt[0]);
  let y = null;
  const at = (l, t) => {
    if (sideways ? !num(l) : !num(t)) return null;
    return apply(vt, num(l) ? l : 0, num(t) ? t : 0)[1];
  };
  if (kind === 'XYZ') y = at(n[0], n[1]);
  else if (kind === 'FitH' || kind === 'FitBH') y = at(null, n[0]);
  else if (kind === 'FitV' || kind === 'FitBV') y = at(n[0], null);
  else if (kind === 'FitR' && n.slice(0, 4).every(num)) {
    const ys = [apply(vt, n[0], n[1])[1], apply(vt, n[2], n[3])[1], apply(vt, n[0], n[3])[1], apply(vt, n[2], n[1])[1]];
    y = Math.min(...ys);
  }
  if (y == null || !Number.isFinite(y)) return 0;
  return Math.max(0, Math.min(h || y, y));
}
