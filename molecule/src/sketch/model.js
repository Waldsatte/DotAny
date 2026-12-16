// A structure drawing being edited: atoms, bonds, reaction arrows, plus signs and words, as plain data. Lengths are in
// bonds (a standard bond is 1 long) and y points down, as on the screen. Every change here returns nothing and changes
// the sketch it is given; the editor keeps copies for undo.

/** A drawing with nothing in it. */
export const emptySketch = () => ({ atoms: [], bonds: [], arrows: [], pluses: [], texts: [], next: 1 });

const ELEMENTS = new Set(
  (
    'H He Li Be B C N O F Ne Na Mg Al Si P S Cl Ar K Ca Sc Ti V Cr Mn Fe Co Ni Cu Zn Ga Ge As Se Br Kr Rb Sr Y Zr Nb Mo '
    + 'Tc Ru Rh Pd Ag Cd In Sn Sb Te I Xe Cs Ba La Ce Pr Nd Pm Sm Eu Gd Tb Dy Ho Er Tm Yb Lu Hf Ta W Re Os Ir Pt Au Hg Tl '
    + 'Pb Bi Po At Rn Fr Ra Ac Th Pa U Np Pu Am Cm Bk Cf Es Fm Md No Lr'
  ).split(' ')
);
export const isElement = (e) => ELEMENTS.has(e);

const id = (s) => s.next++;
export const atom = (s, i) => s.atoms.find((a) => a.id === i);
export const bond = (s, i) => s.bonds.find((b) => b.id === i);
export const bondsOf = (s, i) => s.bonds.filter((b) => b.a === i || b.b === i);
const other = (b, i) => (b.a === i ? b.b : b.a);
export const neighbours = (s, i) => bondsOf(s, i).map((b) => atom(s, other(b, i)));
export const bondBetween = (s, i, j) => s.bonds.find((b) => (b.a === i && b.b === j) || (b.a === j && b.b === i));

/** A new atom at (x, y); its id. */
export function addAtom(s, x, y, el = 'C') {
  const a = { id: id(s), x, y, el, charge: 0 };
  s.atoms.push(a);
  return a.id;
}

// an atom already standing at (x, y), within a third of a bond
export function atomNear(s, x, y, r = 0.3, but = null) {
  let best = null,
    bd = r * r;
  for (const a of s.atoms) {
    if (a.id === but) continue;
    const d = (a.x - x) ** 2 + (a.y - y) ** 2;
    if (d < bd) {
      bd = d;
      best = a;
    }
  }
  return best;
}

/** A bond between two atoms, or the one already there; its id. */
export function connect(s, i, j, order = 1, stereo = 0) {
  if (i === j) return null;
  const was = bondBetween(s, i, j);
  if (was) return was.id;
  const b = { id: id(s), a: i, b: j, order, stereo };
  s.bonds.push(b);
  return b.id;
}

const angleOf = (from, to) => Math.atan2(to.y - from.y, to.x - from.x);
const turn = (a) => Math.atan2(Math.sin(a), Math.cos(a));

/**
 * The way a new bond from an atom goes, the way chemists draw it: from a lone atom up and to the right; from the end of
 * a chain on, in a zigzag; from an atom with more bonds into the widest gap between them.
 */
export function freeAngle(s, i) {
  const a = atom(s, i),
    ns = neighbours(s, i);
  if (!ns.length) return -Math.PI / 6;
  if (ns.length === 1) {
    const n = ns[0],
      back = angleOf(a, n),
      options = [back + (2 * Math.PI) / 3, back - (2 * Math.PI) / 3];
    // a zigzag: the new bond runs the same way as the bond before the one it follows
    const before = neighbours(s, n.id).filter((m) => m.id !== i);
    let want;
    if (before.length) want = angleOf(before[0], n);
    else {
      // the second bond of a chain turns down when the first went up, and up when it went down or across
      const down = Math.sin(angleOf(n, a)) < -1e-9;
      return options.find((q) => (down ? Math.sin(q) > 1e-9 : Math.sin(q) < -1e-9)) ?? options[0];
    }
    return options.reduce((p, q) => (Math.abs(turn(q - want)) < Math.abs(turn(p - want)) ? q : p));
  }
  const angles = ns.map((n) => angleOf(a, n)).sort((p, q) => p - q);
  let best = 0,
    gap = -1;
  for (let k = 0; k < angles.length; k++) {
    const from = angles[k],
      to = k + 1 < angles.length ? angles[k + 1] : angles[0] + 2 * Math.PI;
    if (to - from > gap) {
      gap = to - from;
      best = from + gap / 2;
    }
  }
  return turn(best);
}

/**
 * A bond from an atom (or, with `from` null, from a new atom at `at`) towards `angle`, or to the atom `to`. An atom
 * already where the new one would go is used instead. Returns the id of the atom at its far end.
 */
export function growBond(s, from, { angle, to = null, at = null, order = 1, stereo = 0, el = 'C' } = {}) {
  let start = from;
  if (start == null) start = addAtom(s, at.x, at.y);
  const a = atom(s, start);
  if (to == null) {
    const g = angle != null ? angle : freeAngle(s, start),
      x = a.x + Math.cos(g),
      y = a.y + Math.sin(g),
      near = atomNear(s, x, y, 0.3, start);
    to = near ? near.id : addAtom(s, x, y, el);
  }
  connect(s, start, to, order, stereo);
  return to;
}

/** A click on a bond with a bond tool: the plain bond steps from single to double to triple; the others set themselves,
 *  and a wedge clicked again turns round. */
export function bondClick(s, i, tool) {
  const b = bond(s, i);
  if (!b) return;
  if (tool === 'single') {
    if (b.stereo) b.stereo = 0;
    else b.order = b.order >= 3 ? 1 : b.order + 1;
  } else if (tool === 'double' || tool === 'triple') {
    b.order = tool === 'double' ? 2 : 3;
    b.stereo = 0;
  } else if (tool === 'wedge' || tool === 'hash') {
    if (b.stereo === tool) [b.a, b.b] = [b.b, b.a];
    else {
      b.order = 1;
      b.stereo = tool;
    }
  }
}

/** The element of an atom. */
export function setElement(s, i, el) {
  const a = atom(s, i);
  if (a) a.el = el;
}

/** One more or one less charge on an atom. */
export function addCharge(s, i, by) {
  const a = atom(s, i);
  if (a) a.charge = Math.max(-4, Math.min(4, (a.charge || 0) + by));
}

// the usual valences, lowest first; a charged atom of groups 15 to 17 has one more bond per plus charge, carbon one
// fewer per charge of either sign
const VALENCE = {
  H: [1],
  B: [3],
  C: [4],
  Si: [4],
  N: [3, 5],
  P: [3, 5],
  As: [3, 5],
  O: [2],
  S: [2, 4, 6],
  Se: [2, 4, 6],
  F: [1],
  Cl: [1, 3, 5, 7],
  Br: [1, 3, 5],
  I: [1, 3, 5, 7],
};
const PNICTOGENS = new Set(['N', 'P', 'As', 'O', 'S', 'Se', 'F', 'Cl', 'Br', 'I']);

/** The hydrogens an atom has without their being drawn: its valence less its bonds. Metals and the rest have none. */
export function implicitH(s, a) {
  const vals = VALENCE[a.el];
  if (!vals) return 0;
  const used = bondsOf(s, a.id).reduce((n, b) => n + b.order, 0),
    q = a.charge || 0;
  let shift = 0;
  if (PNICTOGENS.has(a.el)) shift = q;
  else if (a.el === 'C' || a.el === 'Si') shift = -Math.abs(q);
  else if (a.el === 'B') shift = -q;
  const fits = vals.map((v) => v + shift).find((v) => v >= used);
  return fits == null ? 0 : fits - used;
}

/** Everything about one atom removed: its bonds too. */
export function removeAtom(s, i) {
  s.atoms = s.atoms.filter((a) => a.id !== i);
  s.bonds = s.bonds.filter((b) => b.a !== i && b.b !== i);
}

/** A bond removed; a carbon left with no bonds at all goes with it, as in ChemDraw. */
export function removeBond(s, i) {
  const b = bond(s, i);
  if (!b) return;
  s.bonds = s.bonds.filter((x) => x.id !== i);
  for (const end of [b.a, b.b]) {
    const a = atom(s, end);
    if (a && a.el === 'C' && !a.charge && !bondsOf(s, end).length) removeAtom(s, end);
  }
}

/** A thing of any kind removed: { kind, id }. */
export function remove(s, t) {
  if (!t) return;
  if (t.kind === 'atom') removeAtom(s, t.id);
  else if (t.kind === 'bond') removeBond(s, t.id);
  else {
    const list = LISTS[t.kind];
    s[list] = s[list].filter((x) => x.id !== t.id);
  }
}
const LISTS = { arrow: 'arrows', plus: 'pluses', text: 'texts' };

/** Several things removed at once: atoms take their bonds with them. */
export function removeAll(s, things) {
  const atoms = new Set(things.filter((t) => t.kind === 'atom').map((t) => t.id));
  for (const t of things) if (t.kind !== 'atom') remove(s, t);
  s.atoms = s.atoms.filter((a) => !atoms.has(a.id));
  s.bonds = s.bonds.filter((b) => !atoms.has(b.a) && !atoms.has(b.b));
}

/** Things moved by (dx, dy). A bond moves its two atoms. */
export function move(s, things, dx, dy) {
  const atoms = new Set();
  for (const t of things) {
    if (t.kind === 'atom') atoms.add(t.id);
    else if (t.kind === 'bond') {
      const b = bond(s, t.id);
      if (b) atoms.add(b.a).add(b.b);
    }
  }
  for (const a of s.atoms)
    if (atoms.has(a.id)) {
      a.x += dx;
      a.y += dy;
    }
  for (const t of things) {
    if (t.kind === 'arrow') {
      const r = s.arrows.find((x) => x.id === t.id);
      if (r) Object.assign(r, { x1: r.x1 + dx, y1: r.y1 + dy, x2: r.x2 + dx, y2: r.y2 + dy });
    } else if (t.kind === 'plus' || t.kind === 'text') {
      const r = s[LISTS[t.kind]].find((x) => x.id === t.id);
      if (r) Object.assign(r, { x: r.x + dx, y: r.y + dy });
    }
  }
}

/** Atoms that stand on one another after a move join: the moved one is folded into the one it landed on. */
export function mergeAtoms(s, moved) {
  for (const i of moved) {
    const a = atom(s, i);
    if (!a) continue;
    const on = atomNear(s, a.x, a.y, 0.2, i);
    if (!on || moved.includes(on.id)) continue;
    for (const b of bondsOf(s, i)) {
      const far = other(b, i);
      if (far !== on.id && !bondBetween(s, on.id, far)) connect(s, on.id, far, b.order, b.stereo);
    }
    removeAtom(s, i);
  }
}

export function addArrow(s, x1, y1, x2, y2, mode = 'open-angle') {
  s.arrows.push({ id: id(s), x1, y1, x2, y2, mode });
}
export function addPlus(s, x, y) {
  s.pluses.push({ id: id(s), x, y });
}
/** Words at (x, y), the middle of their first line's left end. */
export function addText(s, x, y, text) {
  const t = { id: id(s), x, y, text };
  s.texts.push(t);
  return t.id;
}
export function setText(s, i, text) {
  const t = s.texts.find((x) => x.id === i);
  if (!t) return;
  if (text.trim()) {
    if (t.text !== text) delete t.raw;
    t.text = text;
  } else s.texts = s.texts.filter((x) => x.id !== i);
}

// ---------- rings ----------
// a ring of n atoms with sides one bond long: its corners' distance from the middle
const radius = (n) => 1 / (2 * Math.sin(Math.PI / n));

/**
 * A ring of `n` atoms, aromatic (a benzene, drawn with alternating double bonds) or not, placed the way ChemDraw places
 * one: alone around a point, sharing an atom (on the end of a chain, which then carries it), or sharing a bond (fused).
 * Corners that land on atoms already there become those atoms.
 */
export function addRing(s, n, aromatic, { at = null, atomId = null, bondId = null } = {}) {
  const r = radius(n);
  let corners;
  if (bondId != null) {
    const b = bond(s, bondId),
      p = atom(s, b.a),
      q = atom(s, b.b),
      mx = (p.x + q.x) / 2,
      my = (p.y + q.y) / 2;
    // the side of the bond with less already drawn on it
    let nx = -(q.y - p.y),
      ny = q.x - p.x;
    const len = Math.hypot(nx, ny) || 1;
    nx /= len;
    ny /= len;
    let weight = 0;
    for (const a of s.atoms) if (a.id !== p.id && a.id !== q.id) weight += Math.sign((a.x - mx) * nx + (a.y - my) * ny);
    if (weight > 0) {
      nx = -nx;
      ny = -ny;
    }
    const apothem = r * Math.cos(Math.PI / n),
      cx = mx + nx * apothem,
      cy = my + ny * apothem;
    corners = cornersFrom(cx, cy, r, n, angleOf({ x: cx, y: cy }, p), angleOf({ x: cx, y: cy }, q));
  } else if (atomId != null) {
    const a = atom(s, atomId),
      g = bondsOf(s, atomId).length ? freeAngle(s, atomId) : -Math.PI / 2,
      cx = a.x + Math.cos(g) * r,
      cy = a.y + Math.sin(g) * r;
    corners = cornersFrom(cx, cy, r, n, g + Math.PI);
  } else {
    // alone: a corner at the top, so an even ring's sides stand upright and an odd ring stands on a flat side
    corners = cornersFrom(at.x, at.y, r, n, -Math.PI / 2);
  }
  const ids = corners.map((c) => {
    const there = atomNear(s, c.x, c.y, 0.25);
    return there ? there.id : addAtom(s, c.x, c.y);
  });
  const made = [];
  for (let k = 0; k < n; k++) {
    const i = ids[k],
      j = ids[(k + 1) % n];
    if (!bondBetween(s, i, j)) made.push(connect(s, i, j));
  }
  if (aromatic) {
    // alternating double bonds, each placed where neither of its atoms has one yet, starting next to a shared bond
    const hasDouble = (i) => bondsOf(s, i).some((b) => b.order === 2);
    for (let k = 0; k < n; k++) {
      const b = bondBetween(s, ids[k], ids[(k + 1) % n]);
      if (made.includes(b.id) && !hasDouble(b.a) && !hasDouble(b.b)) b.order = 2;
    }
  }
  return ids;
}
// n corners round (cx, cy), the first at `start`; when `towards` is given, they go round the way that reaches it next
function cornersFrom(cx, cy, r, n, start, towards = null) {
  let dir = 1;
  if (towards != null && Math.abs(turn(towards - (start + (2 * Math.PI) / n))) > 0.01) dir = -1;
  return Array.from({ length: n }, (_, k) => {
    const g = start + (dir * 2 * Math.PI * k) / n;
    return { x: cx + Math.cos(g) * r, y: cy + Math.sin(g) * r };
  });
}

// ---------- rings found, for drawing a ring's double bonds inside it ----------
/** For a bond in a ring, the middle of the smallest ring it is in (up to eight atoms); null for a bond in no ring. */
export function ringMiddle(s, b) {
  // the shortest way from one end to the other without the bond itself
  const prev = new Map([[b.a, null]]),
    queue = [b.a];
  while (queue.length) {
    const i = queue.shift();
    if (i === b.b) break;
    for (const c of bondsOf(s, i)) {
      if (c.id === b.id) continue;
      const j = other(c, i);
      if (prev.has(j)) continue;
      prev.set(j, i);
      queue.push(j);
    }
  }
  if (!prev.has(b.b)) return null;
  const path = [];
  for (let i = b.b; i != null; i = prev.get(i)) path.push(atom(s, i));
  if (path.length > 8) return null;
  return { x: path.reduce((t, a) => t + a.x, 0) / path.length, y: path.reduce((t, a) => t + a.y, 0) / path.length };
}

// ---------- reading and writing Ketcher's JSON (KET), which Indigo reads and writes ----------
const blocks = (text) =>
  JSON.stringify({
    blocks: text.split('\n').map((line, k) => ({
      key: 'k' + k,
      text: line,
      type: 'unstyled',
      depth: 0,
      inlineStyleRanges: [],
      entityRanges: [],
      data: {},
    })),
    entityMap: {},
  });
// words in KET hold the editor's own rich-text JSON
const textOf = (content) => {
  try {
    return JSON.parse(content)
      .blocks.map((b) => b.text)
      .join('\n');
  } catch {
    return String(content || '');
  }
};
// KET counts y up; the sketch counts it down
const STEREO_OUT = { wedge: 1, hash: 6 },
  STEREO_IN = { 1: 'wedge', 6: 'hash' };

/** The sketch's separate structures, each as its atoms' ids, in the order toKet writes them. */
export function parts(s) {
  const seen = new Set(),
    out = [];
  for (const start of s.atoms) {
    if (seen.has(start.id)) continue;
    const part = [],
      queue = [start.id];
    seen.add(start.id);
    while (queue.length) {
      const i = queue.shift();
      part.push(i);
      for (const n of neighbours(s, i))
        if (!seen.has(n.id)) {
          seen.add(n.id);
          queue.push(n.id);
        }
    }
    out.push(part);
  }
  return out;
}

/** The sketch as KET: each connected structure a molecule of its own, then arrows, plus signs and words. */
export function toKet(s) {
  const root = { nodes: [] },
    out = { root };
  let m = 0;
  for (const part of parts(s)) {
    const at = new Map(part.map((i, k) => [i, k]));
    const key = 'mol' + m++;
    out[key] = {
      type: 'molecule',
      atoms: part.map((i) => {
        const a = atom(s, i),
          o = { label: a.el, location: [round(a.x), round(-a.y), 0] };
        if (a.charge) o.charge = a.charge;
        return o;
      }),
      bonds: s.bonds
        .filter((b) => at.has(b.a))
        .map((b) => {
          const o = { type: b.order, atoms: [at.get(b.a), at.get(b.b)] };
          if (b.stereo) o.stereo = STEREO_OUT[b.stereo];
          return o;
        }),
    };
    root.nodes.push({ $ref: key });
  }
  for (const r of s.arrows)
    root.nodes.push({
      type: 'arrow',
      data: {
        mode: r.mode || 'open-angle',
        pos: [
          { x: round(r.x1), y: round(-r.y1), z: 0 },
          { x: round(r.x2), y: round(-r.y2), z: 0 },
        ],
      },
    });
  for (const p of s.pluses) root.nodes.push({ type: 'plus', location: [round(p.x), round(-p.y), 0] });
  for (const t of s.texts)
    root.nodes.push({
      type: 'text',
      data: { content: t.raw || blocks(t.text), position: { x: round(t.x), y: round(-t.y), z: 0 } },
    });
  return JSON.stringify(out);
}
const round = (v) => Math.round(v * 10000) / 10000;

/**
 * A sketch from KET. Lengths are brought to one per bond (the median bond), and y turned to point down. What the sketch
 * can't hold (abbreviation groups are kept as their atoms; pictures, shapes and query features are left out) is counted
 * in `dropped`.
 */
export function fromKet(ket) {
  const k = typeof ket === 'string' ? JSON.parse(ket) : ket,
    s = emptySketch();
  let dropped = 0;
  const lengths = [];
  for (const node of (k.root && k.root.nodes) || []) {
    if (node.$ref) {
      const m = k[node.$ref];
      if (!m || m.type !== 'molecule') {
        dropped++;
        continue;
      }
      const ids = (m.atoms || []).map((a) => {
        const loc = a.location || [0, 0, 0],
          i = addAtom(s, loc[0], -loc[1], a.label || 'C');
        if (a.charge) atom(s, i).charge = a.charge;
        if (a.type && a.type !== 'atom') dropped++;
        return i;
      });
      for (const b of m.bonds || []) {
        const [p, q] = b.atoms,
          order = b.type === 2 || b.type === 3 ? b.type : 1;
        if (ids[p] == null || ids[q] == null) continue;
        if (b.type > 3 && b.type !== 4) dropped++;
        connect(s, ids[p], ids[q], order, STEREO_IN[b.stereo] || 0);
        const a = atom(s, ids[p]),
          c = atom(s, ids[q]);
        lengths.push(Math.hypot(a.x - c.x, a.y - c.y));
      }
    } else if (node.type === 'arrow' && node.data && node.data.pos) {
      const [p, q] = node.data.pos;
      addArrow(s, p.x, -p.y, q.x, -q.y, node.data.mode);
    } else if (node.type === 'plus' && node.location) addPlus(s, node.location[0], -node.location[1]);
    else if (node.type === 'text' && node.data) {
      const pos = node.data.position || (node.data.pos && node.data.pos[0]) || { x: 0, y: 0 },
        i = addText(s, pos.x, -pos.y, textOf(node.data.content));
      s.texts.find((t) => t.id === i).raw = node.data.content;
    } else dropped++;
  }
  lengths.sort((p, q) => p - q);
  const unit = lengths.length ? lengths[lengths.length >> 1] : 1;
  if (unit > 0 && Math.abs(unit - 1) > 1e-6) scale(s, 1 / unit);
  return { sketch: s, dropped };
}
function scale(s, f) {
  for (const a of s.atoms) {
    a.x *= f;
    a.y *= f;
  }
  for (const r of s.arrows) Object.assign(r, { x1: r.x1 * f, y1: r.y1 * f, x2: r.x2 * f, y2: r.y2 * f });
  for (const p of [...s.pluses, ...s.texts]) Object.assign(p, { x: p.x * f, y: p.y * f });
}

/** The box round everything drawn, [x0, y0, x1, y1]; null for an empty sketch. */
export function bounds(s) {
  const xs = [],
    ys = [];
  const put = (x, y) => {
    xs.push(x);
    ys.push(y);
  };
  for (const a of s.atoms) put(a.x, a.y);
  for (const r of s.arrows) (put(r.x1, r.y1), put(r.x2, r.y2));
  for (const p of [...s.pluses, ...s.texts]) put(p.x, p.y);
  if (!xs.length) return null;
  return [Math.min(...xs), Math.min(...ys), Math.max(...xs), Math.max(...ys)];
}

/** Whether anything is drawn at all. */
export const isEmpty = (s) => !s.atoms.length && !s.arrows.length && !s.pluses.length && !s.texts.length;
