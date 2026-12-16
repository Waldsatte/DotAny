// Small molecules as chemists draw them. Indigo (EPAM, compiled to WebAssembly) reads ChemDraw's drawings (.cdx, .cdxml),
// lays a structure out flat and draws it as SVG, PDF or PNG. OpenChemLib builds a 3D shape from a flat drawing and gives
// the formula and masses with the hydrogens a drawing leaves implicit.
//
// The page runs this file in a worker (chem-worker.js), started only for a small molecule. OpenChemLib comes with it;
// Indigo's WebAssembly (about 12 MB) is fetched the first time a drawing is read or drawn, so a protein never pays for it.
import * as OCL from 'openchemlib';
import createIndigo from 'indigo-ketcher/binaryWasm';
import { gunzipSync } from 'fflate';

// both files are copied next to the page by scripts/build.mjs
const INDIGO_WASM = 'chem/indigo.wasm',
  OCL_DATA = 'chem/ocl-resources.json';

let indigo = null,
  indigoPromise = null,
  oclPromise = null;

/** Indigo, ready to use. */
export const indigoReady = () =>
  (indigoPromise ||= fetch(INDIGO_WASM)
    .then((r) => {
      if (!r.ok) throw new Error('indigo: ' + r.status);
      return r.arrayBuffer();
    })
    .then((wasmBinary) => createIndigo({ wasmBinary, print() {}, printErr() {} }))
    .then(
      (m) => (indigo = m),
      (e) => {
        indigoPromise = null;
        throw e;
      }
    ));

// the conformer generator reads bond lengths and torsion preferences from OpenChemLib's own tables; nothing else does
const oclReady = () =>
  (oclPromise ||= fetch(OCL_DATA)
    .then((r) => {
      if (!r.ok) throw new Error('openchemlib: ' + r.status);
      return r.text();
    })
    .then(
      (t) => OCL.Resources.register(t),
      (e) => {
        oclPromise = null;
        throw e;
      }
    ));

/** For tests in Node: the same two files, read from disk instead of fetched. */
export async function readyFrom(wasmBinary, oclData) {
  indigoPromise = createIndigo({ wasmBinary, print() {}, printErr() {} }).then((m) => (indigo = m));
  OCL.Resources.register(oclData);
  oclPromise = Promise.resolve();
  await indigoPromise;
}

// Indigo takes its options as a map that lives in WebAssembly memory and has to be freed
function withOptions(set, run) {
  const o = new indigo.MapStringString();
  // ChemDraw lets a person draw wedges that contradict each other, and atoms with more bonds than they can have; the
  // drawing is still what they meant to show, so it is read as drawn
  o.set('ignore-stereochemistry-errors', 'true');
  o.set('ignore-bad-valence', 'true');
  o.set('molfile-saving-mode', '2000');
  for (const k in set) o.set(k, set[k]);
  try {
    return run(o);
  } finally {
    o.delete();
  }
}

const isGzip = (b) => b[0] === 0x1f && b[1] === 0x8b;
function base64(bytes) {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

/**
 * A ChemDraw file, read. Returns { input, ket, mols, molfile }: input is what Indigo reads again to draw it (CDXML as
 * text, CDX as base64), ket the drawing as Ketcher's JSON, mols how many molecules it holds, and molfile all of them in
 * one MDL molfile with the drawing's flat coordinates. Throws when nothing in it is a molecule.
 */
export async function readDrawing(bytes, name) {
  await indigoReady();
  if (isGzip(bytes)) bytes = gunzipSync(bytes);
  // a CDX file is binary; Indigo takes binary input as base64. Some programs write the CDX name on CDXML text
  const text = !/\.cdx$/i.test(name.replace(/\.gz$/i, '')) || bytes[0] === 0x3c || bytes[0] === 0xef;
  const input = text ? new TextDecoder().decode(bytes) : base64(bytes);
  const d = drawingOf(
    input,
    withOptions({}, (o) => indigo.convert(input, 'ket', o))
  );
  if (!d.mols) throw new Error('nomol');
  return d;
}
// a drawing's parts: its molecules, by their keys in the KET, and all of them as one molfile
function drawingOf(input, ket) {
  const k = JSON.parse(ket);
  // the molecules are the "mol" objects; arrows, pluses, text and pictures are the drawing around them. A word set as
  // a node of its own in ChemDraw ("toluene" beside a structure) comes in as a molecule of one atom with that word as
  // its element: it is text, not a molecule. A structure with a generic atom in it (R1, an attachment point) is kept
  const molKeys = Object.keys(k).filter(
    (x) =>
      x !== 'root'
      && k[x]
      && k[x].type === 'molecule'
      && (k[x].atoms || []).length
      && !(k[x].atoms.length === 1 && !(k[x].bonds || []).length && !ELEMENTS.has(k[x].atoms[0].label))
  );
  return { input, ket, keys: molKeys, mols: molKeys.length, molfile: molKeys.length ? molfileOf(k, molKeys) : '' };
}

/** A drawing made in the editor (its KET), as readDrawing gives one; `mols` is 0 when it holds no molecule. */
export async function drawingOfKet(ket) {
  await indigoReady();
  return drawingOf(ket, ket);
}

/** A drawing to edit, as KET: rings Indigo reads as aromatic are written with alternating double bonds, as drawn. */
export async function editable(input) {
  await indigoReady();
  const ket = withOptions({}, (o) => indigo.convert(input, 'ket', o));
  try {
    return withOptions({}, (o) => indigo.dearomatize(ket, 'ket', o));
  } catch {
    return ket;
  }
}

/** A drawing from the editor written as a file: 'cdx' (bytes), 'cdxml' or 'mol' (text, as bytes). */
export async function writeDrawing(ket, fmt) {
  await indigoReady();
  if (fmt === 'cdx') return fromBase64(withOptions({}, (o) => indigo.convert(ket, 'cdx', o)));
  if (fmt === 'cdxml') return new TextEncoder().encode(withOptions({}, (o) => indigo.convert(ket, 'cdxml', o)));
  const d = drawingOf(ket, ket);
  return new TextEncoder().encode(d.molfile);
}

/** The drawing tidied: bond lengths and angles evened out where they were drawn roughly (Indigo's clean). */
export async function tidy(ket) {
  await indigoReady();
  const all = new indigo.VectorInt();
  try {
    return withOptions({}, (o) => indigo.clean2d(ket, 'ket', o, all));
  } finally {
    all.delete();
  }
}

/**
 * For each molecule of a drawing from the editor, in the order of its keys: { formula, weight, exact, composition },
 * the composition as [[element, percent by mass]]. Hydrogens the drawing leaves implicit are counted.
 */
export async function analysis(ket) {
  await indigoReady();
  const k = JSON.parse(ket),
    { keys } = drawingOf(ket, ket);
  return keys.map((key) => {
    const one = JSON.stringify({ root: { nodes: [{ $ref: key }] }, [key]: k[key] }),
      none = new indigo.VectorInt();
    try {
      const r = JSON.parse(withOptions({}, (o) => indigo.calculate(one, o, none))),
        parts = String(r['mass-composition'] || '')
          .trim()
          .split(/\s+/),
        composition = [];
      for (let i = 0; i + 1 < parts.length; i += 2) composition.push([parts[i], +parts[i + 1]]);
      return {
        formula: hill(String(r['gross-formula'] || '').replace(/\s+/g, '')),
        weight: +r['molecular-weight'],
        exact: +r['monoisotopic-mass'],
        composition,
      };
    } catch {
      return null;
    } finally {
      none.delete();
    }
  });
}
// the molecules named, alone, as one MDL molfile: V2000, which counts to 999 atoms and bonds, or V3000 past that
function molfileOf(k, keys) {
  const only = { root: { nodes: keys.map((x) => ({ $ref: x })) } };
  let atoms = 0,
    bonds = 0;
  for (const x of keys) {
    only[x] = k[x];
    atoms += k[x].atoms.length;
    bonds += (k[x].bonds || []).length;
  }
  const mode = atoms > 999 || bonds > 999 ? '3000' : '2000';
  return withOptions({ 'molfile-saving-mode': mode }, (o) => indigo.convert(JSON.stringify(only), 'molfile', o));
}

/** One molecule of a drawing read by readDrawing, by its place in `keys`, as a molfile. */
export async function moleculeOf(ket, key) {
  await indigoReady();
  return molfileOf(JSON.parse(ket), [key]);
}

/**
 * A molfile ready to draw: hydrogens written as atoms are folded into their neighbours' labels (CH3, OH), as chemists
 * draw them, and a structure with depth is laid out flat. A flat one keeps the places it was drawn at.
 */
export async function flatten(molfile, flat) {
  await indigoReady();
  const folded = withOptions({}, (o) => indigo.convert_explicit_hydrogens(molfile, 'fold', 'molfile', o));
  return flat ? folded : withOptions({}, (o) => indigo.layout(folded, 'molfile', o));
}

// ACS Document 1996, the style most chemistry journals ask for: 14.4 pt bonds, 0.6 pt lines. Indigo draws lines at a
// thirtieth of a bond; ACS asks for a twenty-fourth
const ACS = { 'render-relative-thickness': '1.25', 'render-margins': '10,10' };
// on screen a bond is 28 px, a little larger than print, so labels stay readable at the window's own size
const SCREEN_BOND = 28;

/**
 * The drawing for the page: SVG whose black follows the page's text colour (currentColor), with its size in px. Colours
 * the person chose in ChemDraw stay as they are.
 */
export async function svgForPage(input) {
  await indigoReady();
  const raw = withOptions({ ...ACS, 'render-output-format': 'svg', 'render-bond-length': String(SCREEN_BOND) }, (o) =>
    indigo.render(input, o)
  );
  const svg = atob(raw)
    .replace(/<\?xml[^>]*>\s*/, '')
    .replace(/rgb\(0%, 0%, 0%\)/g, 'currentColor');
  const m = svg.match(/<svg[^>]*\bwidth="([\d.]+)(?:pt|px)?"[^>]*\bheight="([\d.]+)(?:pt|px)?"/);
  return { svg, w: m ? +m[1] : 0, h: m ? +m[2] : 0 };
}

// Where each molecule of a drawing is, so it can be picked by clicking. Indigo can draw a molecule in a colour of its
// own (highlighting), but only from its own JSON, and a drawing redrawn from that JSON loses colours and may move text
// and even whole molecules: so the page keeps showing the drawing made from the file, and each molecule is drawn once
// more, highlighted, from the JSON. Both drawings give every line in the same units, one bond long, under a transform
// that only scales and moves. A molecule's lines keep their shape from one drawing to the other, so the move that lays
// its highlighted lines on the same lines of the page's drawing is found by vote, and its lines and labels are moved by
// it.
const MARK = '0.25,0.5,0.75',
  MARKED = 'rgb(25%, 50%, 75%)';
const placeOf = (svg) => {
  const m = svg.match(/transform="matrix\(([-\d.e]+), 0, 0, [-\d.e]+, ([-\d.e]+), ([-\d.e]+)\)"/);
  return m && { k: +m[1], x: +m[2], y: +m[3] };
};

/**
 * For each molecule of a drawing read by readDrawing, in the order of its keys: its box on the page's drawing (from
 * svgForPage) in px, [x0, y0, x1, y1], and an SVG of the same size that draws that molecule alone, in currentColor, to
 * lay over the drawing.
 */
export async function drawingParts(ket, keys, pageSvg) {
  await indigoReady();
  const page = placeOf(pageSvg),
    pageLines = linesOf(pageSvg),
    box = pageSvg.match(/<svg[^>]*>/)[0].replace(/<svg/, '<svg aria-hidden="true"');
  // the page's labels, whatever their colour, each to be drawn again in the overlay's
  const pageGlyphs = [
    ...pageSvg.replace(/<defs>[\s\S]*?<\/defs>/, '').matchAll(/<g fill="[^"]*"[^>]*>([\s\S]*?)<\/g>/g),
  ].flatMap(([, inner]) =>
    [...inner.matchAll(/<use [^>]*?x="([-\d.]+)" y="([-\d.]+)"[^>]*\/>/g)].map((u) => ({
      use: u[0],
      x: +u[1],
      y: +u[2],
    }))
  );
  const pageDefs = (pageSvg.match(/<defs>[\s\S]*?<\/defs>/) || [''])[0],
    k = JSON.parse(ket);
  // a molecule Indigo can't draw alone (a query atom, say) can't be picked; the rest still can
  const each = (key) => {
    try {
      return partOf(key);
    } catch {
      return { box: null, svg: '' };
    }
  };
  return keys.map(each);
  function partOf(key) {
    const found = (part) => ({ box: part.box, svg: box + part.defs + part.out.join('') + '</svg>' });
    // drawn alone first, which is quick: its lines, found among the page's, say where it is, when all of them are
    // found in one place only
    let part = marked(k, key, page, pageLines, { alone: true });
    if (part.box && part.sure) return found(part);
    // otherwise (an ion or a label has no lines to find; a ring drawn the same way elsewhere is found twice) it is
    // drawn highlighted within the whole drawing, where it lies where the page has it
    part = marked(k, key, page, pageLines, {});
    if (part.box) return found(part);
    // a molecule written as one label (NaOH, KOtBu) is an abbreviation, which Indigo does not highlight: it is drawn
    // once more spelled out, only to learn where it is, and the page's own label there is what is coloured
    part = marked(k, key, page, pageLines, { spelled: true });
    if (!part.box) return { box: null, svg: '' };
    const [x0, y0, x1, y1] = part.box,
      pad = SCREEN_BOND / 2,
      inside = pageGlyphs.filter((g) => g.x >= x0 - pad && g.x <= x1 + pad && g.y >= y0 - pad && g.y <= y1 + pad);
    // the label found must be this one, letter for letter in number: a spelled-out drawing may not lie where the
    // file's label does, and then the page's text near it belongs to something else
    if (!inside.length || inside.length !== labelSize(k, key)) return { box: null, svg: '' };
    const xs = inside.map((g) => g.x),
      ys = inside.map((g) => g.y);
    return {
      box: [Math.min(...xs), Math.min(...ys) - SCREEN_BOND / 3, Math.max(...xs) + SCREEN_BOND / 3, Math.max(...ys)],
      svg: box + pageDefs + '<g fill="currentColor">' + inside.map((g) => g.use).join('') + '</g></svg>',
    };
  }
}

// how many glyphs a molecule's own drawing has: for one written as a label, the letters of that label
function labelSize(k, key) {
  const m = k[key],
    raw = atob(
      withOptions({ ...ACS, 'render-output-format': 'svg', 'render-bond-length': String(SCREEN_BOND) }, (o) =>
        indigo.render(JSON.stringify({ root: { nodes: [{ $ref: key }] }, [key]: m }), o)
      )
    );
  return (raw.replace(/<defs>[\s\S]*?<\/defs>/, '').match(/<use /g) || []).length;
}

// one molecule of a drawing drawn highlighted, its marked lines and labels moved onto the page's drawing, the box they
// cover, and how many of its lines were found on the page. Alone, it is drawn without the rest of the drawing; spelled
// out, its abbreviations are drawn as atoms and bonds
function marked(k, key, page, pageLines, { alone, spelled }) {
  const m = structuredClone(k[key]),
    all = (list) => (list || []).map((_, i) => i);
  if (spelled) delete m.sgroups;
  m.highlight = [
    { entityType: 'atoms', items: all(m.atoms) },
    { entityType: 'bonds', items: all(m.bonds) },
  ];
  const raw = atob(
    withOptions(
      {
        ...ACS,
        'render-output-format': 'svg',
        'render-bond-length': String(SCREEN_BOND),
        'render-highlight-color-enabled': 'true',
        'render-highlight-thickness-enabled': 'false',
        'render-highlight-color': MARK,
      },
      (o) =>
        indigo.render(JSON.stringify(alone ? { root: { nodes: [{ $ref: key }] }, [key]: m } : { ...k, [key]: m }), o)
    )
  );
  const own = placeOf(raw),
    lines = (raw.match(/<path [^>]*(?:stroke|fill)="rgb\(25%, 50%, 75%\)"[^>]*\/>/g) || []).map(lineOf),
    { shift, sure } = shiftOf(
      lines.filter((l) => l.t),
      pageLines
    ),
    scale = page ? page.k : 1,
    // in px, for what is placed in px (labels, and lines without a transform)
    dx = page && own ? page.x - own.x + scale * shift[0] : 0,
    dy = page && own ? page.y - own.y + scale * shift[1] : 0;
  const lo = [Infinity, Infinity],
    hi = [-Infinity, -Infinity],
    reach = (x, y) => {
      lo[0] = Math.min(lo[0], x);
      lo[1] = Math.min(lo[1], y);
      hi[0] = Math.max(hi[0], x);
      hi[1] = Math.max(hi[1], y);
    };
  const out = [];
  // lines and wedges: points under the path's own transform (a scale and an offset), or in px without one
  for (const { p, t, n } of lines) {
    const [a, d, e, f] = t ? t.slice(1).map(Number) : [1, 1, 0, 0];
    for (let i = 0; i + 1 < n.length; i += 2) reach(a * n[i] + e + dx, d * n[i + 1] + f + dy);
    const drawn = p.split(MARKED).join('currentColor');
    out.push(
      t
        ? drawn.replace(t[0], `transform="matrix(${a}, 0, 0, ${d}, ${e + dx}, ${f + dy})"`)
        : `<g transform="translate(${dx} ${dy})">${drawn}</g>`
    );
  }
  // labels: glyphs placed in px; a glyph reaches about a bond's third up and to the right
  for (const [g, inner] of raw.matchAll(/<g [^>]*fill="rgb\(25%, 50%, 75%\)"[^>]*>([\s\S]*?)<\/g>/g)) {
    const moved = inner.replace(/<use ([^>]*?)x="([-\d.]+)" y="([-\d.]+)"/g, (_, at, x, y) => {
      const X = +x + dx,
        Y = +y + dy;
      reach(X, Y - SCREEN_BOND / 3);
      reach(X + SCREEN_BOND / 3, Y);
      return `<use ${at}x="${X}" y="${Y}"`;
    });
    out.push(
      g
        .slice(0, g.indexOf('>') + 1)
        .split(MARKED)
        .join('currentColor')
        + moved
        + '</g>'
    );
  }
  return {
    box: lo[0] <= hi[0] ? [lo[0], lo[1], hi[0], hi[1]] : null,
    out,
    sure,
    defs: (raw.match(/<defs>[\s\S]*?<\/defs>/) || [''])[0],
  };
}

// a path of Indigo's SVG: the element, its transform if it has one, and the numbers of its outline
function lineOf(p) {
  return {
    p,
    t: p.match(/transform="matrix\(([-\d.e]+), 0, 0, ([-\d.e]+), ([-\d.e]+), ([-\d.e]+)\)"/),
    n: (((p.match(/ d="([^"]*)"/) || [])[1] || '').match(/-?[\d.]+(?:e-?\d+)?/g) || []).map(Number),
  };
}
// the page's lines drawn under a transform, by how many numbers they have
function linesOf(svg) {
  const by = new Map();
  for (const p of svg.replace(/<defs>[\s\S]*?<\/defs>/, '').match(/<path [^>]*\/>/g) || []) {
    const l = lineOf(p);
    if (!l.t || l.n.length < 4) continue;
    if (!by.has(l.n.length)) by.set(l.n.length, []);
    by.get(l.n.length).push(l.n);
  }
  return by;
}
// the move, in bond units, that lays most of a molecule's lines exactly on lines of the page; none if nothing matches.
// Sure when it lays every one of them there, and no other move does
function shiftOf(lines, pageLines) {
  const votes = new Map();
  let best = [0, 0],
    most = 0;
  for (const { n } of lines) {
    for (const q of pageLines.get(n.length) || []) {
      const sx = q[0] - n[0],
        sy = q[1] - n[1];
      let same = true;
      for (let i = 2; i < n.length && same; i += 2)
        same = Math.abs(q[i] - n[i] - sx) < 1e-3 && Math.abs(q[i + 1] - n[i + 1] - sy) < 1e-3;
      if (!same) continue;
      const key = (Math.round(sx * 1000) || 0) + ',' + (Math.round(sy * 1000) || 0),
        v = (votes.get(key) || 0) + 1;
      votes.set(key, v);
      if (v > most) ((most = v), (best = [sx, sy]));
    }
  }
  // a molecule of a few lines can match lines elsewhere as often as its own: then it hasn't moved
  const sure = most > 0 && most === lines.length && [...votes.values()].filter((v) => v === most).length === 1;
  return { shift: (votes.get('0,0') || 0) >= most ? [0, 0] : best, sure };
}

// the element symbols, with the isotopes D and T and the query atoms a drawing may use
const ELEMENTS = new Set(
  (
    'H He Li Be B C N O F Ne Na Mg Al Si P S Cl Ar K Ca Sc Ti V Cr Mn Fe Co Ni Cu Zn Ga Ge As Se Br Kr Rb Sr Y Zr '
    + 'Nb Mo Tc Ru Rh Pd Ag Cd In Sn Sb Te I Xe Cs Ba La Ce Pr Nd Pm Sm Eu Gd Tb Dy Ho Er Tm Yb Lu Hf Ta W Re Os Ir Pt '
    + 'Au Hg Tl Pb Bi Po At Rn Fr Ra Ac Th Pa U Np Pu Am Cm Bk Cf Es Fm Md No Lr Rf Db Sg Bh Hs Mt Ds Rg Cn Nh Fl Mc '
    + 'Lv Ts Og D T A Q X M AH QH XH MH R R#'
  ).split(' ')
);

const fromBase64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

/**
 * The drawing as a file: 'svg' or 'pdf' in black at print size (a bond of 14.4 pt), or 'png' `tall` pixels high, on a
 * transparent page or a white one.
 */
export async function exportDrawing(input, fmt, { tall = 2160, clear = true } = {}) {
  await indigoReady();
  const opts = { ...ACS, 'render-output-format': fmt };
  if (fmt === 'svg')
    opts['render-bond-length'] = '19.2'; // 14.4 pt in CSS px
  else if (fmt === 'pdf')
    opts['render-bond-length'] = '14.4'; // PDF's unit is the point
  else {
    // the picture is made at the bond length that makes it `tall` pixels high, no wider than 16384. Labels and margins
    // do not grow quite in step with the bonds, so the size is measured once more at the first guess and corrected
    const sized = (bond) => {
      const m = String(Math.round((10 * bond) / SCREEN_BOND));
      return { 'render-bond-length': String(bond), 'render-margins': m + ',' + m };
    };
    const measure = (bond) => {
      const raw = atob(
        withOptions({ ...ACS, ...sized(bond), 'render-output-format': 'svg' }, (o) => indigo.render(input, o))
      );
      const n = (k) => +((raw.match(new RegExp(`<svg[^>]*\\b${k}="([\\d.]+)`)) || [])[1] || 1);
      return { w: n('width'), h: n('height') };
    };
    let bond = SCREEN_BOND;
    for (let i = 0; i < 2; i++) {
      const { w, h } = measure(bond);
      bond *= Math.min(tall / h, 16384 / w);
    }
    Object.assign(opts, sized(Math.max(4, bond)));
    if (!clear) opts['render-background-color'] = '1,1,1';
  }
  return fromBase64(withOptions(opts, (o) => indigo.render(input, o)));
}

/**
 * A 3D shape for a flat molecule, as a molfile (V2000) with hydrogens added. The wedges and double bonds of the
 * drawing decide which way each stereocentre and double bond goes. Null when no shape can be made.
 */
export async function shape3d(molfile) {
  await oclReady();
  const mol = OCL.Molecule.fromMolfile(await kekule(molfile));
  if (!mol.getAllAtoms()) return null;
  // the same seed every time, so the same file always opens to the same shape
  const c = new OCL.ConformerGenerator(1).getOneConformerAsMolecule(mol);
  return c ? c.toMolfile() : null;
}

// OpenChemLib reads a molfile's aromatic bonds (type 4) as single bonds, and would count six hydrogens too many on a
// benzene ring drawn that way; Indigo writes them as alternating single and double bonds first. Most files have none,
// and then Indigo is not needed
async function kekule(molfile) {
  if (/V3000/.test(molfile.slice(0, 400))) {
    await indigoReady();
    return withOptions({ 'molfile-saving-mode': '3000' }, (o) => indigo.dearomatize(molfile, 'molfile', o));
  }
  const lines = molfile.split(/\r?\n/),
    atoms = +lines[3].slice(0, 3),
    bonds = +lines[3].slice(3, 6);
  const aromatic = lines.slice(4 + atoms, 4 + atoms + bonds).some((l) => +l.slice(6, 9) === 4);
  if (!aromatic) return molfile;
  await indigoReady();
  return withOptions({}, (o) => indigo.dearomatize(molfile, 'molfile', o));
}

// Hill order, the way formulas are written: carbon, then hydrogen, then the rest alphabetically (with no carbon, all
// alphabetically). OpenChemLib writes them in its own order
export function hill(formula) {
  const n = {};
  for (const [, e, c] of formula.matchAll(/([A-Z][a-z]?)(\d*)/g)) n[e] = (n[e] || 0) + (c ? +c : 1);
  const els = Object.keys(n).sort();
  const order = n.C ? ['C', ...(n.H ? ['H'] : []), ...els.filter((e) => e !== 'C' && e !== 'H')] : els;
  return order.map((e) => e + (n[e] > 1 ? n[e] : '')).join('');
}

/** Formula, average mass and monoisotopic (exact) mass, counting the hydrogens the drawing leaves implicit. */
export async function facts(molfile) {
  await oclReady();
  const f = OCL.Molecule.fromMolfile(await kekule(molfile)).getMolecularFormula();
  return { formula: hill(f.formula), weight: f.relativeWeight, exact: f.absoluteWeight };
}
