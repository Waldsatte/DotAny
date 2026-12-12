// Reading molecular structures (PDB, mmCIF, SDF and MOL, MOL2, XYZ) into one shape, drawing that shape (cartoon,
// ball and stick, space filling, surface) and writing it back out (PDB, mmCIF, SDF, XYZ). The structure readers and the
// cartoon's maths (phi/psi, the spline, the ribbon's sweep) started from code contributed by shurena837-afk (GitHub) in
// pull request #3, MIT, rewritten for this shape and with chain breaks handled.
import * as THREE from 'three';
import { gunzipSync } from 'fflate';
import { edgeTable, triTable } from 'three/examples/jsm/objects/MarchingCubes.js';

export class NotMolecule extends Error {}
export class Damaged extends Error {}

// ---------- elements ----------
// covalent radii (Å), for guessing bonds; van der Waals radii (Å), for space filling; masses, for the formula's weight
const COV = {
  H: 0.31,
  C: 0.76,
  N: 0.71,
  O: 0.66,
  S: 1.05,
  P: 1.07,
  F: 0.57,
  CL: 1.02,
  BR: 1.2,
  I: 1.39,
  SE: 1.2,
  B: 0.84,
  SI: 1.11,
  NA: 1.66,
  K: 2.03,
  MG: 1.41,
  CA: 1.76,
  ZN: 1.22,
  FE: 1.32,
  CU: 1.32,
  MN: 1.39,
  CO: 1.26,
  NI: 1.24,
};
const VDW = {
  H: 1.1,
  C: 1.7,
  N: 1.55,
  O: 1.52,
  S: 1.8,
  P: 1.8,
  F: 1.47,
  CL: 1.75,
  BR: 1.85,
  I: 1.98,
  SE: 1.9,
  B: 1.92,
  SI: 2.1,
  NA: 2.27,
  K: 2.75,
  MG: 1.73,
  CA: 2.31,
  ZN: 1.39,
  FE: 1.94,
  CU: 1.4,
  MN: 1.97,
  CO: 1.92,
  NI: 1.63,
};
const MASS = {
  H: 1.008,
  C: 12.011,
  N: 14.007,
  O: 15.999,
  S: 32.06,
  P: 30.974,
  F: 18.998,
  CL: 35.45,
  BR: 79.904,
  I: 126.9,
  SE: 78.97,
  B: 10.81,
  SI: 28.085,
  NA: 22.99,
  K: 39.098,
  MG: 24.305,
  CA: 40.078,
  ZN: 65.38,
  FE: 55.845,
  CU: 63.546,
  MN: 54.938,
  CO: 58.933,
  NI: 58.693,
};
// the colours chemists read without a key (Jmol's), except carbon, which takes the stage's own clay
const CPK = {
  H: 0xffffff,
  C: 0xb9b6ae,
  N: 0x3050f8,
  O: 0xff0d0d,
  S: 0xffff30,
  P: 0xff8000,
  F: 0x90e050,
  CL: 0x1ff01f,
  BR: 0xa62929,
  I: 0x940094,
  SE: 0xffa100,
  B: 0xffb5b5,
  SI: 0xf0c8a0,
  NA: 0xab5cf2,
  K: 0x8f40d4,
  MG: 0x8aff00,
  CA: 0x3dff00,
  ZN: 0x7d80b0,
  FE: 0xe06633,
  CU: 0xc88033,
  MN: 0x9c7ac7,
  CO: 0xf090a0,
  NI: 0x50d050,
};
const OTHER = 0xff1493;
export const covR = (e) => COV[e] || 0.77;
export const vdwR = (e) => VDW[e] || 1.8;
const TWO = new Set([
  'CL',
  'BR',
  'NA',
  'MG',
  'CA',
  'ZN',
  'FE',
  'CU',
  'MN',
  'CO',
  'NI',
  'SE',
  'SI',
  'LI',
  'AL',
  'HG',
  'CD',
  'PT',
  'AU',
  'AG',
]);
const WATER = /^(HOH|WAT|H2O|DOD|SOL|TIP3?)$/i;
const AMINO = new Set(
  'ALA ARG ASN ASP CYS GLN GLU GLY HIS ILE LEU LYS MET PHE PRO SER THR TRP TYR VAL SEC PYL MSE'.split(' ')
);
const NUCLEIC = new Set('A C G U T DA DC DG DT DU I DI'.split(' '));
function elementFrom(sym, atomName, het) {
  let s = (sym || '').replace(/[^A-Za-z]/g, '').toUpperCase();
  if (s) return s;
  const n = (atomName || '').replace(/[^A-Za-z]/g, '').toUpperCase();
  if (het && TWO.has(n.slice(0, 2))) return n.slice(0, 2);
  return n.slice(0, 1) || 'C';
}
const titleCase = (e) => e[0] + e.slice(1).toLowerCase();

// ---------- one shape for every format ----------
// atoms: what each atom is. models: where every atom is, one Float32Array per model. bonds: pairs of atom indices
function makeMol(kind, format, atoms, models, extra = {}) {
  if (!atoms.length) throw new Damaged();
  const m = {
    kind,
    format,
    atoms,
    models,
    bonds: null,
    orders: null,
    title: '',
    method: '',
    resolution: null,
    helices: [],
    sheets: [],
    ...extra,
  };
  for (const a of atoms) {
    a.water = !!a.het && WATER.test(a.resName);
    a.polymer = !a.het && (AMINO.has(a.resName) || NUCLEIC.has(a.resName));
  }
  if (!m.bonds) inferBonds(m);
  m.polymerish = atoms.filter((a) => a.polymer && (a.name === 'CA' || a.name === 'P')).length >= 3;
  m.groups = groupsOf(m);
  for (const A of m.assemblies || [])
    A.same =
      A.parts.length === 1
      && A.parts[0].ops.length === 1
      && isIdentity(A.parts[0].ops[0])
      && atoms.every((a) => A.parts[0].ids.has(A.parts[0].by === 'asym' ? a.asym : a.chain));
  return m;
}

// ---------- PDB ----------
export function parsePdb(text) {
  const atoms = [],
    models = [],
    helices = [],
    sheets = [];
  let cur = [],
    model = 0,
    title = [],
    method = '',
    resolution = null,
    conect = [],
    cell = null;
  const asm = [];
  const serialAt = new Map();
  let first = true;
  for (const line of text.split(/\r?\n/)) {
    const rec = line.slice(0, 6).trim();
    if (rec === 'MODEL') {
      model++;
      cur = [];
      continue;
    }
    if (rec === 'ENDMDL') {
      if (cur.length) models.push(cur);
      first = false;
      cur = [];
      continue;
    }
    if (rec === 'TITLE') {
      title.push(line.slice(10).trim());
      continue;
    }
    if (line.startsWith('REMARK 350')) {
      remark350(line.slice(10).trim(), asm);
      continue;
    }
    if (rec === 'EXPDTA') {
      method = line.slice(10).trim();
      continue;
    }
    if (rec === 'CRYST1') {
      cell = {
        a: +line.slice(6, 15),
        b: +line.slice(15, 24),
        c: +line.slice(24, 33),
        al: +line.slice(33, 40),
        be: +line.slice(40, 47),
        ga: +line.slice(47, 54),
        group: line.slice(55, 66).trim(),
      };
      continue;
    }
    if (rec === 'REMARK' && line.startsWith('REMARK   2') && /RESOLUTION\.\s+([\d.]+)/.test(line)) {
      resolution = parseFloat(RegExp.$1);
      continue;
    }
    if (rec === 'HELIX') {
      helices.push({ chain: line[19].trim(), from: +line.slice(21, 25), to: +line.slice(33, 37) });
      continue;
    }
    if (rec === 'SHEET') {
      sheets.push({ chain: line[21].trim(), from: +line.slice(22, 26), to: +line.slice(33, 37) });
      continue;
    }
    if (rec === 'CONECT') {
      const n = (line.slice(6).match(/.{1,5}/g) || []).map((s) => parseInt(s, 10)).filter((v) => v > 0);
      for (let i = 1; i < n.length; i++) conect.push([n[0], n[i]]);
      continue;
    }
    if (rec !== 'ATOM' && rec !== 'HETATM') continue;
    const alt = line[16] || ' ';
    if (alt !== ' ' && alt !== 'A' && alt !== '1') continue;
    const x = parseFloat(line.slice(30, 38)),
      y = parseFloat(line.slice(38, 46)),
      z = parseFloat(line.slice(46, 54));
    if (!isFinite(x + y + z)) continue;
    if (first) {
      const name = line.slice(12, 16).trim(),
        het = rec === 'HETATM';
      const a = {
        serial: parseInt(line.slice(6, 11), 10) || atoms.length + 1,
        name,
        resName: line.slice(17, 20).trim(),
        chain: (line[21] || '').trim(),
        resSeq: parseInt(line.slice(22, 26), 10) || 0,
        iCode: (line[26] || '').trim(),
        b: parseFloat(line.slice(60, 66)) || 0,
        el: elementFrom(line.slice(76, 78), name, het),
        het,
      };
      serialAt.set(a.serial, atoms.length);
      atoms.push(a);
    }
    cur.push(x, y, z);
  }
  if (cur.length) models.push(cur);
  const n = atoms.length * 3,
    good = models.filter((c) => c.length === n).map((c) => Float32Array.from(c));
  const m = makeMol('pdb', 'PDB', atoms, good.length ? good : [Float32Array.from(models[0] || [])], {
    title: titleCaseSentence(title.join(' ')),
    method: methodName(method),
    resolution,
    helices,
    sheets,
    cell: realCell(cell),
    assemblies: finishPdbAssemblies(asm),
  });
  m.conect = conect.map(([a, b]) => [serialAt.get(a), serialAt.get(b)]).filter(([a, b]) => a != null && b != null);
  if (m.conect.length) addPairs(m, m.conect);
  return m;
}
// NMR and model files carry a placeholder cell of 1 Å; only a real crystal's is worth showing
const realCell = (c) => (c && c.a > 1.5 && c.b > 1.5 && c.c > 1.5 ? c : null);
const titleCaseSentence = (s) => s.replace(/\s+/g, ' ').trim();
const methodName = (s) => {
  const u = (s || '').toUpperCase();
  return /X-RAY/.test(u)
    ? 'X 射线衍射'
    : /NMR/.test(u)
      ? '核磁共振（NMR）'
      : /ELECTRON MICROSCOPY|CRYO/.test(u)
        ? '电子显微镜'
        : s
          ? s
          : '';
};

// ---------- mmCIF ----------
function cifTokens(text) {
  const out = [];
  const n = text.length;
  let i = 0;
  while (i < n) {
    const c = text[i];
    if (c === '#') {
      while (i < n && text[i] !== '\n') i++;
      continue;
    }
    if (c === ' ' || c === '\t' || c === '\r' || c === '\n') {
      i++;
      continue;
    }
    if (c === ';' && (i === 0 || text[i - 1] === '\n')) {
      const end = text.indexOf('\n;', i + 1);
      const e = end < 0 ? n : end;
      out.push(text.slice(i + 1, e).trim());
      i = e + 2;
      continue;
    }
    if (c === "'" || c === '"') {
      let j = i + 1;
      while (j < n && !(text[j] === c && (j + 1 >= n || /\s/.test(text[j + 1])))) j++;
      out.push(text.slice(i + 1, j));
      i = j + 1;
      continue;
    }
    let j = i;
    while (j < n && !/\s/.test(text[j])) j++;
    out.push(text.slice(i, j));
    i = j;
  }
  return out;
}
function cifBlocks(text) {
  const t = cifTokens(text),
    items = new Map(),
    loops = [];
  let i = 0;
  while (i < t.length) {
    const w = t[i];
    if (w.toLowerCase() === 'loop_') {
      i++;
      const keys = [];
      while (i < t.length && t[i][0] === '_') keys.push(t[i++].toLowerCase());
      const rows = [];
      while (i < t.length && t[i][0] !== '_' && t[i].toLowerCase() !== 'loop_' && !/^data_/i.test(t[i]))
        rows.push(t[i++]);
      loops.push({ keys, rows });
      continue;
    }
    if (w[0] === '_') {
      items.set(w.toLowerCase(), t[i + 1]);
      i += 2;
      continue;
    }
    i++;
  }
  const table = (prefix) => {
    const L = loops.find((l) => l.keys[0] && l.keys[0].startsWith(prefix + '.'));
    if (L) return L;
    const keys = [...items.keys()].filter((k) => k.startsWith(prefix + '.'));
    return keys.length ? { keys, rows: keys.map((k) => items.get(k)) } : null;
  };
  return { items, table };
}
const nul = (v) => (v == null || v === '?' || v === '.' ? '' : v);
export function parseCif(text) {
  const { items, table } = cifBlocks(text);
  // a small-molecule crystal: a unit cell and fractional coordinates, its names written the mmCIF way (_cell.length_a)
  // or, as crystallographers mostly write them, the core CIF way (_cell_length_a)
  const small = () => items.has('_cell.length_a') || items.has('_cell_length_a');
  const A = table('_atom_site');
  if (!A) throw new NotMolecule(small() ? 'smallcif' : '');
  const K = A.keys,
    w = K.length,
    col = (k) => K.indexOf('_atom_site.' + k);
  const c = {
    grp: col('group_pdb'),
    el: col('type_symbol'),
    name: col('auth_atom_id') >= 0 ? col('auth_atom_id') : col('label_atom_id'),
    alt: col('label_alt_id'),
    res: col('auth_comp_id') >= 0 ? col('auth_comp_id') : col('label_comp_id'),
    chain: col('auth_asym_id') >= 0 ? col('auth_asym_id') : col('label_asym_id'),
    seq: col('auth_seq_id') >= 0 ? col('auth_seq_id') : col('label_seq_id'),
    ins: col('pdbx_pdb_ins_code'),
    x: col('cartn_x'),
    y: col('cartn_y'),
    z: col('cartn_z'),
    b: col('b_iso_or_equiv'),
    model: col('pdbx_pdb_model_num'),
    id: col('id'),
    asym: col('label_asym_id'),
  };
  if (c.x < 0 || c.y < 0 || c.z < 0) {
    if (small()) throw new NotMolecule('smallcif');
    throw new NotMolecule();
  }
  const atoms = [],
    models = new Map();
  let firstModel = null;
  for (let r = 0; r + w <= A.rows.length; r += w) {
    const v = (k) => (k >= 0 ? A.rows[r + k] : '');
    const alt = nul(v(c.alt));
    if (alt && alt !== 'A' && alt !== '1') continue;
    const mdl = v(c.model) || '1';
    if (firstModel == null) firstModel = mdl;
    const x = +v(c.x),
      y = +v(c.y),
      z = +v(c.z);
    if (!isFinite(x + y + z)) continue;
    if (!models.has(mdl)) models.set(mdl, []);
    models.get(mdl).push(x, y, z);
    if (mdl === firstModel) {
      const het = v(c.grp) === 'HETATM',
        name = nul(v(c.name));
      atoms.push({
        serial: +v(c.id) || atoms.length + 1,
        name,
        resName: nul(v(c.res)),
        chain: nul(v(c.chain)),
        resSeq: parseInt(v(c.seq), 10) || 0,
        iCode: nul(v(c.ins)),
        b: +v(c.b) || 0,
        el: elementFrom(v(c.el), name, het),
        het,
        asym: nul(v(c.asym)),
      });
    }
  }
  const n = atoms.length * 3,
    good = [...models.values()].filter((q) => q.length === n).map((q) => Float32Array.from(q));
  // what the file says about the shape of the chains, by the author's numbering
  const helices = [],
    sheets = [];
  const S = table('_struct_conf');
  if (S) {
    const k = (x) => S.keys.indexOf('_struct_conf.' + x),
      ww = S.keys.length;
    for (let r = 0; r + ww <= S.rows.length; r += ww) {
      const g = (x) => S.rows[r + k(x)];
      if (!/HELX/i.test(g('conf_type_id'))) continue;
      helices.push({ chain: g('beg_auth_asym_id'), from: +g('beg_auth_seq_id'), to: +g('end_auth_seq_id') });
    }
  }
  const R = table('_struct_sheet_range');
  if (R) {
    const k = (x) => R.keys.indexOf('_struct_sheet_range.' + x),
      ww = R.keys.length;
    for (let r = 0; r + ww <= R.rows.length; r += ww) {
      const g = (x) => R.rows[r + k(x)];
      sheets.push({ chain: g('beg_auth_asym_id'), from: +g('beg_auth_seq_id'), to: +g('end_auth_seq_id') });
    }
  }
  return makeMol('cif', 'mmCIF', atoms, good, {
    title: nul(items.get('_struct.title')),
    method: methodName(nul(items.get('_exptl.method'))),
    resolution: parseFloat(nul(items.get('_refine.ls_d_res_high'))) || null,
    helices,
    sheets,
    entry: nul(items.get('_entry.id')),
    cell: realCell({
      a: +items.get('_cell.length_a'),
      b: +items.get('_cell.length_b'),
      c: +items.get('_cell.length_c'),
      al: +items.get('_cell.angle_alpha'),
      be: +items.get('_cell.angle_beta'),
      ga: +items.get('_cell.angle_gamma'),
      group: nul(items.get('_symmetry.space_group_name_h-m')),
    }),
    assemblies: cifAssemblies(table),
  });
}

// ---------- biological assemblies ----------
// a file holds the asymmetric unit; the molecule as it exists is made by copying chains through rotations and shifts
// the file lists. An operation is [r11 r12 r13 t1  r21 r22 r23 t2  r31 r32 r33 t3]
const isIdentity = (M) => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0].every((v, i) => Math.abs(M[i] - v) < 1e-4);
const mul = (A, B) => {
  const o = new Array(12);
  for (let r = 0; r < 3; r++) {
    for (let c = 0; c < 3; c++) o[r * 4 + c] = A[r * 4] * B[c] + A[r * 4 + 1] * B[4 + c] + A[r * 4 + 2] * B[8 + c];
    o[r * 4 + 3] = A[r * 4] * B[3] + A[r * 4 + 1] * B[7] + A[r * 4 + 2] * B[11] + A[r * 4 + 3];
  }
  return o;
};
// "1", "1,2,3", "(1-60)", "(1-5)(6-10)": a list, a range, or every combination of two lists
function opsOf(expr, byId) {
  const groups = expr.includes('(') ? (expr.match(/\(([^)]*)\)/g) || []).map((g) => g.slice(1, -1)) : [expr];
  const ids = (g) =>
    g.split(',').flatMap((t) => {
      t = t.trim();
      const m = t.match(/^(\d+)-(\d+)$/);
      if (m) {
        const out = [];
        for (let i = +m[1]; i <= +m[2] && out.length < 10000; i++) out.push(String(i));
        return out;
      }
      return t ? [t] : [];
    });
  let list = ids(groups[0] || '').map((i) => byId.get(i));
  for (const g of groups.slice(1)) {
    const next = [];
    for (const a of list) for (const b of ids(g).map((i) => byId.get(i))) if (a && b) next.push(mul(a, b));
    list = next;
  }
  return list.filter(Boolean);
}
function cifAssemblies(table) {
  const G = table('_pdbx_struct_assembly_gen'),
    O = table('_pdbx_struct_oper_list');
  if (!G || !O) return [];
  const rows = (T, pre) => {
    const w = T.keys.length,
      out = [];
    for (let r = 0; r + w <= T.rows.length; r += w) {
      const o = {};
      T.keys.forEach((k, i) => {
        o[k.slice(pre.length + 1)] = T.rows[r + i];
      });
      out.push(o);
    }
    return out;
  };
  const byId = new Map();
  for (const o of rows(O, '_pdbx_struct_oper_list')) {
    const M = [];
    for (let r = 1; r <= 3; r++) {
      for (let c = 1; c <= 3; c++) M.push(+o[`matrix[${r}][${c}]`]);
      M.push(+o[`vector[${r}]`]);
    }
    if (M.every(isFinite)) byId.set(o.id, M);
  }
  const info = new Map();
  const S = table('_pdbx_struct_assembly');
  if (S)
    for (const o of rows(S, '_pdbx_struct_assembly'))
      info.set(o.id, { olig: nul(o.oligomeric_details).toLowerCase(), count: +o.oligomeric_count || 0 });
  const out = new Map();
  for (const g of rows(G, '_pdbx_struct_assembly_gen')) {
    let A = out.get(g.assembly_id);
    if (!A)
      out.set(
        g.assembly_id,
        (A = { id: g.assembly_id, ...(info.get(g.assembly_id) || { olig: '', count: 0 }), parts: [] })
      );
    A.parts.push({
      by: 'asym',
      ids: new Set(g.asym_id_list.split(',').map((x) => x.trim())),
      ops: opsOf(g.oper_expression, byId),
    });
  }
  return [...out.values()].filter((A) => A.parts.every((p) => p.ops.length));
}
// PDB keeps the same thing in REMARK 350: BIOMOLECULE, the chains, then three BIOMT rows per operation
function remark350(t, asm) {
  let m;
  const A = asm[asm.length - 1];
  if ((m = t.match(/^BIOMOLECULE:\s*(\S+)/))) {
    asm.push({ id: m[1], olig: '', count: 0, parts: [] });
    return;
  }
  if (!A) return;
  if ((m = t.match(/^(AUTHOR DETERMINED BIOLOGICAL UNIT|SOFTWARE DETERMINED QUATERNARY STRUCTURE):\s*(.+)$/))) {
    if (!A.olig || m[1].startsWith('AUTHOR')) A.olig = m[2].trim().toLowerCase();
    return;
  }
  if ((m = t.match(/^(APPLY THE FOLLOWING TO CHAINS|AND CHAINS):\s*(.*)$/))) {
    const ids = m[2]
      .split(',')
      .map((x) => x.trim())
      .filter(Boolean);
    if (m[1].startsWith('APPLY')) A.parts.push({ by: 'chain', ids: new Set(ids), raw: new Map() });
    else if (A.parts.length) ids.forEach((i) => A.parts[A.parts.length - 1].ids.add(i));
    return;
  }
  if ((m = t.match(/^BIOMT([123])\s+(\d+)\s+(\S+)\s+(\S+)\s+(\S+)\s+(\S+)/)) && A.parts.length) {
    const part = A.parts[A.parts.length - 1],
      row = +m[1] - 1;
    let M = part.raw.get(m[2]);
    if (!M) part.raw.set(m[2], (M = new Array(12).fill(0)));
    M.splice(row * 4, 4, +m[3], +m[4], +m[5], +m[6]);
  }
}
const finishPdbAssemblies = (asm) =>
  asm
    .map((A) => ({
      ...A,
      parts: A.parts
        .map((p) => ({ by: p.by, ids: p.ids, ops: [...p.raw.values()].filter((M) => M.every(isFinite)) }))
        .filter((p) => p.ops.length),
    }))
    .filter((A) => A.parts.length);
// the molecule as the assembly makes it: each copy of a chain gets the chain's name and its copy number (A, A·2, A·3…)
export function assemble(m, k) {
  const A = m.assemblies[k],
    atoms = [],
    from = [];
  for (const part of A.parts)
    part.ops.forEach((M, o) => {
      m.atoms.forEach((a, i) => {
        if (!part.ids.has(part.by === 'asym' ? a.asym : a.chain)) return;
        atoms.push({ ...a, auth: a.chain, chain: o ? `${a.chain}·${o + 1}` : a.chain });
        from.push(i, M);
      });
    });
  if (!atoms.length || atoms.length > 1500000) return null;
  const models = m.models.map((P) => {
    const out = new Float32Array(atoms.length * 3);
    for (let j = 0; j < atoms.length; j++) {
      const i = from[j * 2],
        M = from[j * 2 + 1],
        x = P[i * 3],
        y = P[i * 3 + 1],
        z = P[i * 3 + 2];
      out[j * 3] = M[0] * x + M[1] * y + M[2] * z + M[3];
      out[j * 3 + 1] = M[4] * x + M[5] * y + M[6] * z + M[7];
      out[j * 3 + 2] = M[8] * x + M[9] * y + M[10] * z + M[11];
    }
    return out;
  });
  return makeMol(m.kind, m.format, atoms, models, {
    title: m.title,
    method: m.method,
    resolution: m.resolution,
    helices: m.helices,
    sheets: m.sheets,
    entry: m.entry,
    cell: m.cell,
  });
}

// ---------- SDF / MOL ----------
export function parseSdf(text, kind = 'sdf') {
  const recs = text.split(/^\$\$\$\$\s*$/m).filter((r) => /V2000|V3000/.test(r));
  if (!recs.length) throw new NotMolecule();
  const one = (rec) => {
    const L = rec.replace(/^\s*\n/, '').split(/\r?\n/);
    const ci = L.findIndex((l) => /V2000/.test(l));
    if (ci < 0) return v3000(L);
    const na = parseInt(L[ci].slice(0, 3), 10),
      nb = parseInt(L[ci].slice(3, 6), 10);
    const atoms = [],
      xyz = [],
      pairs = [],
      orders = [];
    for (let i = 0; i < na; i++) {
      const l = L[ci + 1 + i];
      if (!l) throw new Damaged();
      xyz.push(+l.slice(0, 10), +l.slice(10, 20), +l.slice(20, 30));
      const el = elementFrom(l.slice(31, 34), '', false);
      atoms.push({
        serial: i + 1,
        name: titleCase(el) + (i + 1),
        resName: 'MOL',
        chain: '',
        resSeq: 1,
        iCode: '',
        b: 0,
        el,
        het: true,
      });
    }
    for (let i = 0; i < nb; i++) {
      const l = L[ci + 1 + na + i];
      if (!l) break;
      pairs.push([+l.slice(0, 3) - 1, +l.slice(3, 6) - 1]);
      orders.push(+l.slice(6, 9) || 1);
    }
    return { title: (L[ci - 3] || '').trim(), atoms, xyz, pairs, orders };
  };
  const first = one(recs[0]);
  const models = [Float32Array.from(first.xyz)];
  for (const r of recs.slice(1)) {
    try {
      const o = one(r);
      if (o.atoms.length === first.atoms.length) models.push(Float32Array.from(o.xyz));
    } catch {
      /* a damaged record further on is left out */
    }
  }
  const flat = first.xyz.every((v, i) => i % 3 !== 2 || Math.abs(v) < 1e-4);
  return makeMol(kind, kind === 'mol' ? 'MOL' : 'SDF', first.atoms, models, {
    title: first.title,
    bonds: pairsToArray(first.pairs),
    orders: Uint8Array.from(first.orders),
    flat,
    records: recs.length,
  });
}

// a V3000 record, which has no limit of 999 atoms and bonds: blocks of "M  V30" lines, a line ending in "-" going on
// in the next. Atoms are numbered by the file; bonds name atoms by those numbers
function v3000(L) {
  const ci = L.findIndex((l) => /V3000/.test(l));
  if (ci < 0) throw new Damaged();
  const v30 = [];
  for (const l of L.slice(ci + 1)) {
    if (!l.startsWith('M  V30 ')) continue;
    const body = l.slice(7);
    if (v30.length && v30[v30.length - 1].endsWith('-')) v30[v30.length - 1] = v30[v30.length - 1].slice(0, -1) + body;
    else v30.push(body);
  }
  const block = (name) => {
    const a = v30.findIndex((l) => l.trim() === 'BEGIN ' + name),
      b = v30.findIndex((l, i) => i > a && l.trim() === 'END ' + name);
    return a < 0 || b < 0 ? [] : v30.slice(a + 1, b).map((l) => l.trim().split(/\s+/));
  };
  const atoms = [],
    xyz = [],
    pairs = [],
    orders = [],
    at = new Map();
  for (const [idx, sym, x, y, z] of block('ATOM')) {
    if (z === undefined) throw new Damaged();
    at.set(idx, atoms.length);
    xyz.push(+x, +y, +z);
    const el = elementFrom(sym.length > 3 ? '' : sym, '', false),
      i = atoms.length;
    atoms.push({
      serial: i + 1,
      name: titleCase(el) + (i + 1),
      resName: 'MOL',
      chain: '',
      resSeq: 1,
      iCode: '',
      b: 0,
      el,
      het: true,
    });
  }
  if (!atoms.length) throw new Damaged();
  for (const [, type, a1, a2] of block('BOND')) {
    if (!at.has(a1) || !at.has(a2)) continue;
    pairs.push([at.get(a1), at.get(a2)]);
    orders.push(+type || 1);
  }
  return { title: (L[ci - 3] || '').trim(), atoms, xyz, pairs, orders };
}

// ---------- MOL2 ----------
export function parseMol2(text) {
  const sec = (name) => {
    const m = text.split(/^@<TRIPOS>/m).find((s) => s.startsWith(name));
    return m ? m.split(/\r?\n/).slice(1) : null;
  };
  const mol = sec('MOLECULE'),
    at = sec('ATOM'),
    bo = sec('BOND');
  if (!at) throw new NotMolecule();
  const atoms = [],
    xyz = [],
    id = new Map(),
    pairs = [],
    orders = [];
  for (const l of at) {
    const f = l.trim().split(/\s+/);
    if (f.length < 6) continue;
    const type = f[5],
      el = elementFrom(type.split('.')[0], f[1], true);
    id.set(f[0], atoms.length);
    xyz.push(+f[2], +f[3], +f[4]);
    atoms.push({
      serial: +f[0],
      name: f[1],
      resName: (f[7] || 'MOL').replace(/\d+$/, '').slice(0, 3) || 'MOL',
      chain: '',
      resSeq: parseInt(f[6], 10) || 1,
      iCode: '',
      b: 0,
      el,
      het: true,
    });
  }
  for (const l of bo || []) {
    const f = l.trim().split(/\s+/);
    if (f.length < 4) continue;
    const a = id.get(f[1]),
      b = id.get(f[2]);
    if (a == null || b == null) continue;
    pairs.push([a, b]);
    orders.push(f[3] === 'ar' ? 4 : +f[3] || 1);
  }
  return makeMol('mol2', 'MOL2', atoms, [Float32Array.from(xyz)], {
    title: mol ? (mol[0] || '').trim() : '',
    bonds: pairsToArray(pairs),
    orders: Uint8Array.from(orders),
  });
}

// ---------- XYZ ----------
export function parseXyz(text) {
  const L = text.split(/\r?\n/);
  let i = 0;
  const frames = [];
  let atoms = null,
    title = '';
  while (i < L.length) {
    const n = parseInt(L[i], 10);
    if (!(n > 0)) {
      i++;
      continue;
    }
    const xyz = [],
      list = [];
    for (let k = 0; k < n; k++) {
      const f = (L[i + 2 + k] || '').trim().split(/\s+/);
      if (f.length < 4) throw new Damaged();
      const el = elementFrom(f[0], '', false);
      list.push({
        serial: k + 1,
        name: titleCase(el) + (k + 1),
        resName: 'MOL',
        chain: '',
        resSeq: 1,
        iCode: '',
        b: 0,
        el,
        het: true,
      });
      xyz.push(+f[1], +f[2], +f[3]);
    }
    if (!atoms) {
      atoms = list;
      title = (L[i + 1] || '').trim();
    }
    if (list.length === atoms.length) frames.push(Float32Array.from(xyz));
    i += n + 2;
  }
  if (!atoms) throw new NotMolecule();
  return makeMol('xyz', 'XYZ', atoms, frames, { title });
}

// ---------- which one ----------
export function readMolecule(bytes, name) {
  if (bytes[0] === 0x1f && bytes[1] === 0x8b) {
    try {
      bytes = gunzipSync(bytes);
    } catch {
      throw new Damaged();
    }
    name = name.replace(/\.gz$/i, '');
  }
  const m = readPlain(bytes, name);
  // the file's own bytes, unpacked: saving in its own format writes these back, so nothing the reader skipped is lost
  m.source = bytes;
  return m;
}

function readPlain(bytes, name) {
  const text = new TextDecoder().decode(bytes),
    ext = (name.match(/\.([a-z0-9]+)$/i) || [, ''])[1].toLowerCase();
  if (ext === 'pdb' || ext === 'ent' || ext === 'pdbqt') {
    if (!/^(ATOM  |HETATM)/m.test(text)) throw new NotMolecule();
    return parsePdb(text);
  }
  if (ext === 'cif' || ext === 'mmcif') return parseCif(text);
  if (ext === 'sdf' || ext === 'sd' || ext === 'mol') return parseSdf(text, ext === 'mol' ? 'mol' : 'sdf');
  if (ext === 'mol2') return parseMol2(text);
  if (ext === 'xyz') return parseXyz(text);
  throw new NotMolecule();
}

// ---------- bonds ----------
const pairsToArray = (p) => {
  const a = new Uint32Array(p.length * 2);
  p.forEach(([x, y], i) => {
    a[i * 2] = x;
    a[i * 2 + 1] = y;
  });
  return a;
};
function addPairs(m, more) {
  const seen = new Set();
  for (let i = 0; i < m.bonds.length; i += 2) seen.add(key(m.bonds[i], m.bonds[i + 1]));
  const add = more.filter(([a, b]) => a !== b && !seen.has(key(a, b)));
  if (!add.length) return;
  const b = new Uint32Array(m.bonds.length + add.length * 2);
  b.set(m.bonds);
  add.forEach(([x, y], i) => {
    b[m.bonds.length + i * 2] = x;
    b[m.bonds.length + i * 2 + 1] = y;
  });
  m.bonds = b;
  if (m.orders) {
    const o = new Uint8Array(b.length / 2).fill(1);
    o.set(m.orders);
    m.orders = o;
  }
}
const key = (a, b) => (a < b ? a * 4294967296 + b : b * 4294967296 + a);
// atoms closer than their covalent radii allow (plus a little) are bonded. A grid keeps it linear; atoms on top of each
// other (a damaged or unplaced file) and atoms that already have many partners are left alone
export function inferBonds(m) {
  const A = m.atoms,
    P = m.models[0],
    n = A.length,
    cell = 2.4,
    grid = new Map(),
    out = [],
    count = new Uint8Array(n);
  const k3 = (x, y, z) => (x * 73856093) ^ (y * 19349663) ^ (z * 83492791);
  for (let i = 0; i < n; i++) {
    const g = k3(Math.floor(P[i * 3] / cell), Math.floor(P[i * 3 + 1] / cell), Math.floor(P[i * 3 + 2] / cell));
    let l = grid.get(g);
    if (!l) grid.set(g, (l = []));
    l.push(i);
  }
  for (let i = 0; i < n; i++) {
    if (A[i].water && A[i].el !== 'O' && A[i].el !== 'H') continue;
    const x = P[i * 3],
      y = P[i * 3 + 1],
      z = P[i * 3 + 2],
      gx = Math.floor(x / cell),
      gy = Math.floor(y / cell),
      gz = Math.floor(z / cell),
      ri = covR(A[i].el);
    for (let dx = -1; dx <= 1; dx++)
      for (let dy = -1; dy <= 1; dy++)
        for (let dz = -1; dz <= 1; dz++) {
          const l = grid.get(k3(gx + dx, gy + dy, gz + dz));
          if (!l) continue;
          for (const j of l) {
            if (j <= i || count[i] >= 6 || count[j] >= 6) continue;
            if (A[i].het !== A[j].het && !(A[i].polymer || A[j].polymer)) continue;
            if (A[i].el === 'H' && A[j].el === 'H') continue;
            const ex = P[j * 3] - x,
              ey = P[j * 3 + 1] - y,
              ez = P[j * 3 + 2] - z,
              d2 = ex * ex + ey * ey + ez * ez,
              lim = ri + covR(A[j].el) + 0.45;
            if (d2 < 0.16 || d2 > lim * lim) continue;
            // one residue to the next only through the backbone, so side chains don't fuse with their neighbours
            if (
              A[i].polymer
              && A[j].polymer
              && (A[i].resSeq !== A[j].resSeq || A[i].chain !== A[j].chain)
              && !(
                (A[i].name === 'C' && A[j].name === 'N')
                || (A[i].name === 'N' && A[j].name === 'C')
                || (A[i].name === "O3'" && A[j].name === 'P')
                || (A[i].name === 'P' && A[j].name === "O3'")
                || (A[i].name === 'SG' && A[j].name === 'SG')
              )
            )
              continue;
            out.push(i, j);
            count[i]++;
            count[j]++;
          }
        }
  }
  m.bonds = Uint32Array.from(out);
  m.orders = null;
}

// ---------- what a structure is made of: the rows of its panel ----------
function groupsOf(m) {
  const A = m.atoms,
    chains = new Map(),
    ligands = new Map(),
    ions = new Map(),
    water = [],
    hyd = [];
  const resKey = (a) => a.chain + '|' + a.resSeq + '|' + a.iCode;
  // how many atoms each residue has, counted once: a residue of one atom is an ion
  const size = new Map();
  if (m.polymerish) for (const a of A) size.set(resKey(a), (size.get(resKey(a)) || 0) + 1);
  A.forEach((a, i) => {
    if (a.el === 'H' && m.polymerish) hyd.push(i);
    if (a.water) {
      water.push(i);
      return;
    }
    if (a.polymer || (!a.het && m.polymerish)) {
      let c = chains.get(a.chain);
      if (!c) chains.set(a.chain, (c = { atoms: [], res: new Set() }));
      c.atoms.push(i);
      c.res.add(resKey(a));
      return;
    }
    if (!m.polymerish) return;
    const one = size.get(resKey(a)) === 1;
    const map = one && TWO.has(a.el) ? ions : ligands;
    let g = map.get(a.resName);
    if (!g) map.set(a.resName, (g = { atoms: [], res: new Set() }));
    g.atoms.push(i);
    g.res.add(resKey(a));
  });
  const out = [];
  for (const [id, c] of chains) out.push({ key: 'chain:' + id, kind: 'chain', id, atoms: c.atoms, count: c.res.size });
  for (const [id, g] of ligands) out.push({ key: 'lig:' + id, kind: 'ligand', id, atoms: g.atoms, count: g.res.size });
  for (const [id, g] of ions) out.push({ key: 'ion:' + id, kind: 'ion', id, atoms: g.atoms, count: g.res.size });
  if (water.length)
    out.push({
      key: 'water',
      kind: 'water',
      id: 'HOH',
      atoms: water,
      count: water.filter((i) => A[i].el === 'O').length || water.length,
    });
  if (hyd.length) out.push({ key: 'h', kind: 'hydrogen', id: 'H', atoms: hyd, count: hyd.length });
  return out;
}

// ---------- facts ----------
export function formulaOf(m) {
  const c = {};
  for (const a of m.atoms) c[a.el] = (c[a.el] || 0) + 1;
  const order = Object.keys(c).sort((x, y) =>
    x === 'C' ? -1 : y === 'C' ? 1 : x === 'H' ? -1 : y === 'H' ? 1 : x < y ? -1 : 1
  );
  return {
    text: order.map((e) => titleCase(e) + (c[e] > 1 ? c[e] : '')).join(''),
    weight: Object.entries(c).reduce((s, [e, n]) => s + (MASS[e] || 0) * n, 0),
  };
}
export function residuesOf(m) {
  const s = new Set();
  for (const a of m.atoms) if (a.polymer) s.add(a.chain + '|' + a.resSeq + '|' + a.iCode);
  return s.size;
}

// ---------- the cartoon: which residues are helix or strand ----------
const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]],
  cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]],
  dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2],
  unit = (a) => {
    const l = Math.hypot(a[0], a[1], a[2]) || 1;
    return [a[0] / l, a[1] / l, a[2] / l];
  };
function dihedral(a, b, c, d) {
  if (!a || !b || !c || !d) return NaN;
  const b1 = sub(b, a),
    b2 = sub(c, b),
    b3 = sub(d, c),
    n1 = cross(b1, b2),
    n2 = cross(b2, b3),
    mm = cross(n1, unit(b2));
  return (-Math.atan2(dot(mm, n2), dot(n1, n2)) * 180) / Math.PI;
}
function smooth(raw) {
  const out = raw.slice();
  for (let i = 0; i < raw.length;) {
    let j = i;
    while (j < raw.length && raw[j] === raw[i]) j++;
    if ((raw[i] === 'H' && j - i < 4) || (raw[i] === 'E' && j - i < 3)) for (let k = i; k < j; k++) out[k] = 'L';
    i = j;
  }
  return out;
}
// each chain as runs of residues that touch (a gap in the model starts a new run), each residue with its trace atom,
// the way its carbonyl points (the ribbon's flat side), and H, E or L
export function backbone(m, P) {
  const A = m.atoms,
    by = new Map();
  A.forEach((a, i) => {
    if (!a.polymer) return;
    const k = a.chain + '|' + a.resSeq + '|' + a.iCode;
    let r = by.get(k);
    if (!r)
      by.set(
        k,
        (r = {
          chain: a.chain,
          auth: a.auth ?? a.chain,
          resSeq: a.resSeq,
          resName: a.resName,
          nucleic: NUCLEIC.has(a.resName),
          atoms: [],
        })
      );
    r.atoms.push(i);
    const p = [P[i * 3], P[i * 3 + 1], P[i * 3 + 2]];
    if (a.name === 'CA') r.CA = p;
    else if (a.name === 'N') r.N = p;
    else if (a.name === 'C') r.C = p;
    else if (a.name === 'O') r.O = p;
    else if (a.name === 'P') r.P = p;
    else if (a.name === "C4'") r.C4 = p;
  });
  const fromFile = (r) => {
    for (const h of m.helices) if (h.chain === r.auth && r.resSeq >= h.from && r.resSeq <= h.to) return 'H';
    for (const s of m.sheets) if (s.chain === r.auth && r.resSeq >= s.from && r.resSeq <= s.to) return 'E';
    return 'L';
  };
  const runs = [];
  let run = [];
  const list = [...by.values()].filter((r) => r.CA || r.P);
  list.forEach((r, i) => {
    r.T = r.CA || r.P;
    const prev = list[i - 1];
    if (prev && (prev.chain !== r.chain || Math.hypot(...sub(prev.T, r.T)) > (r.nucleic ? 8 : 4.3))) {
      if (run.length > 1) runs.push(run);
      run = [];
    }
    run.push(r);
  });
  if (run.length > 1) runs.push(run);
  const told = m.helices.length + m.sheets.length > 0;
  for (const rr of runs) {
    const ss = told
      ? rr.map(fromFile)
      : smooth(
          rr.map((r, i) => {
            if (r.nucleic) return 'L';
            const phi = dihedral(rr[i - 1] && rr[i - 1].C, r.N, r.CA, r.C),
              psi = dihedral(r.N, r.CA, r.C, rr[i + 1] && rr[i + 1].N);
            return phi > -100 && phi < -30 && psi > -80 && psi < -5
              ? 'H'
              : phi > -170 && phi < -60 && (psi > 90 || psi < -160)
                ? 'E'
                : 'L';
          })
        );
    rr.forEach((r, i) => {
      r.ss = ss[i];
      r.side = r.O && r.C ? sub(r.O, r.C) : r.C4 && r.P ? sub(r.C4, r.P) : null;
    });
  }
  return runs;
}

// ---------- drawing ----------
export const BACKBONE = new Set(['N', 'CA', 'C', 'O', 'OXT', 'P', 'OP1', 'OP2', "O5'", "C5'", "C4'", "C3'", "O3'"]);
// what colouring asks of a structure over and over, per atom and per slice of ribbon, worked out once for its atoms
const facts = new WeakMap();
const factsOf = (m) => {
  let f = facts.get(m.atoms);
  if (!f) facts.set(m.atoms, (f = {}));
  return f;
};
// the B-factor's spread, without the few outliers that would wash everything else into one colour
export function bRange(m) {
  const f = factsOf(m);
  if (!('bRange' in f)) f.bRange = spreadOf(m);
  return f.bRange;
}
function spreadOf(m) {
  const v = m.atoms
    .filter((a) => !a.water)
    .map((a) => a.b)
    .sort((x, y) => x - y);
  if (!v.length) return null;
  const lo = v[Math.floor(v.length * 0.02)],
    hi = v[Math.ceil(v.length * 0.98) - 1];
  return hi - lo > 0.01 ? [lo, hi] : null;
}
const B_LO = new THREE.Color(0x3050c8),
  B_MID = new THREE.Color(0xf2f2f2),
  B_HI = new THREE.Color(0xd23030);
const bColor = (b, R) => {
  const t = Math.min(1, Math.max(0, (b - R[0]) / (R[1] - R[0])));
  return t < 0.5 ? B_LO.clone().lerp(B_MID, t * 2) : B_MID.clone().lerp(B_HI, t * 2 - 1);
};
export function ssCounts(runs) {
  let h = 0,
    e = 0;
  for (const rr of runs)
    rr.forEach((r, i) => {
      if (r.ss !== (rr[i - 1] && rr[i - 1].ss)) {
        if (r.ss === 'H') h++;
        else if (r.ss === 'E') e++;
      }
    });
  return { h, e };
}
const CHAIN = [0x6a8fc7, 0xd99a5b, 0x7fb07a, 0xc77a7a, 0x9d88c2, 0x5fa8a8, 0xc4a861, 0x8a96a3];
const SS = { H: 0xc8645c, E: 0xd9a948, L: 0xb9b6ae };
// each polymer chain its colour, in the order the chains first appear
const chainColor = (m, id) => {
  const f = factsOf(m);
  if (!f.chains) {
    f.chains = new Map();
    for (const a of m.atoms) if (a.polymer && !f.chains.has(a.chain)) f.chains.set(a.chain, f.chains.size);
  }
  return CHAIN[(f.chains.get(id) ?? 0) % CHAIN.length];
};
const rainbow = (t) => new THREE.Color().setHSL(0.66 * (1 - t), 0.58, 0.56);
// one colour per atom, by the chosen scheme
export function colorsOf(m, scheme, runs) {
  const A = m.atoms,
    out = new Array(A.length);
  let ord = null;
  const R = scheme === 'bfactor' ? bRange(m) : null;
  if (scheme === 'rainbow' || scheme === 'ss') {
    ord = new Map();
    for (const rr of runs || [])
      rr.forEach((r, i) => r.atoms.forEach((a) => ord.set(a, { t: i / Math.max(1, rr.length - 1), ss: r.ss })));
  }
  A.forEach((a, i) => {
    const el = new THREE.Color(CPK[a.el] ?? OTHER);
    if (R) {
      out[i] = a.water ? el : bColor(a.b, R);
      return;
    }
    if (a.el !== 'C' || (!a.polymer && !(scheme === 'chain' || scheme === 'rainbow'))) {
      out[i] = el;
      if (a.el !== 'C') return;
    }
    if (scheme === 'chain' && a.polymer) out[i] = new THREE.Color(chainColor(m, a.chain));
    else if (scheme === 'rainbow' && ord && ord.has(i)) out[i] = rainbow(ord.get(i).t);
    else if (scheme === 'ss' && ord && ord.has(i)) out[i] = new THREE.Color(SS[ord.get(i).ss]);
    else out[i] = el;
  });
  return out;
}
function ribbonColor(m, r, t, scheme) {
  if (scheme === 'bfactor') {
    const R = bRange(m),
      ca = r.atoms.find((i) => m.atoms[i].name === 'CA' || m.atoms[i].name === 'P') ?? r.atoms[0];
    if (R) return bColor(m.atoms[ca].b, R);
  }
  if (scheme === 'chain') return new THREE.Color(chainColor(m, r.chain));
  if (scheme === 'rainbow') return rainbow(t);
  if (scheme === 'ss') return new THREE.Color(SS[r.ss]);
  return new THREE.Color(SS.L);
}

// a ribbon through a run: Catmull-Rom through the trace atoms, its flat side turned by the carbonyls, wide where a helix
// or strand is, round where it loops, and an arrow where a strand ends
function ribbon(m, rr, scheme, per = 8) {
  const n = rr.length,
    at = (i) => rr[Math.min(n - 1, Math.max(0, i))].T;
  const wide = rr.map((r, i) =>
    r.ss === 'H'
      ? [1.35, 0.3]
      : r.ss === 'E'
        ? i === n - 1 || rr[i + 1].ss !== 'E'
          ? [2.3, 0.3]
          : [1.55, 0.3]
        : [0.34, 0.34]
  );
  // carbonyls alternate in a strand: keep each one on the same side as the last
  let last = null;
  const side = rr.map((r) => {
    let s = r.side || [0, 1, 0];
    if (last && dot(s, last) < 0) s = s.map((v) => -v);
    last = s;
    return s;
  });
  const pts = [],
    frames = [];
  const pos = [],
    col = [],
    idx = [],
    res = [];
  for (let i = 0; i < n - 1; i++)
    for (let s = 0; s < per + (i === n - 2 ? 1 : 0); s++) {
      const t = s / per,
        t2 = t * t,
        t3 = t2 * t,
        p0 = at(i - 1),
        p1 = at(i),
        p2 = at(i + 1),
        p3 = at(i + 2);
      const f = (k) =>
        0.5
        * (2 * p1[k]
          + (-p0[k] + p2[k]) * t
          + (2 * p0[k] - 5 * p1[k] + 4 * p2[k] - p3[k]) * t2
          + (-p0[k] + 3 * p1[k] - 3 * p2[k] + p3[k]) * t3);
      const r0 = rr[i],
        r1 = rr[i + 1],
        arrowEnd = r0.ss === 'E' && r1.ss !== 'E';
      let w = arrowEnd ? 2.3 * (1 - t) + 0.34 * t : wide[i][0] * (1 - t) + wide[i + 1][0] * t,
        h = wide[i][1] * (1 - t) + wide[i + 1][1] * t;
      if (r0.ss !== r1.ss && !arrowEnd) {
        const e = t * t * (3 - 2 * t);
        w = wide[i][0] * (1 - e) + wide[i + 1][0] * e;
      }
      const sd = [
        side[i][0] * (1 - t) + side[i + 1][0] * t,
        side[i][1] * (1 - t) + side[i + 1][1] * t,
        side[i][2] * (1 - t) + side[i + 1][2] * t,
      ];
      pts.push([f(0), f(1), f(2)]);
      frames.push({ w, h, sd, r: t < 0.5 ? r0 : r1, ti: (i + t) / Math.max(1, n - 1) });
    }
  const K = 8; // corners around the cross-section: a rounded rectangle when flat, a circle when round
  for (let i = 0; i < pts.length; i++) {
    const a = pts[Math.max(0, i - 1)],
      b = pts[Math.min(pts.length - 1, i + 1)],
      T = unit(sub(b, a)),
      F = frames[i];
    let B = unit(
      sub(
        F.sd,
        T.map((v) => v * dot(F.sd, T))
      )
    );
    const N = unit(cross(T, B));
    B = unit(cross(N, T));
    const c = ribbonColor(m, F.r, F.ti, scheme);
    for (let k = 0; k < K; k++) {
      const ang = (k / K) * Math.PI * 2,
        cx = Math.cos(ang),
        cy = Math.sin(ang),
        sx = Math.sign(cx) * Math.pow(Math.abs(cx), 0.45),
        sy = Math.sign(cy) * Math.pow(Math.abs(cy), 0.45),
        u = (F.w / 2) * sx,
        v = (F.h / 2) * sy;
      pos.push(pts[i][0] + B[0] * u + N[0] * v, pts[i][1] + B[1] * u + N[1] * v, pts[i][2] + B[2] * u + N[2] * v);
      col.push(c.r, c.g, c.b);
      res.push(F.r);
    }
  }
  for (let i = 0; i < pts.length - 1; i++)
    for (let k = 0; k < K; k++) {
      const a = i * K + k,
        b = i * K + ((k + 1) % K),
        c2 = a + K,
        d = b + K;
      idx.push(a, c2, b, b, c2, d);
    }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  g.setIndex(idx);
  g.computeVertexNormals();
  const mesh = new THREE.Mesh(g, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.5, metalness: 0 }));
  mesh.userData.res = res;
  mesh.userData.kind = 'ribbon';
  return mesh;
}

// ---------- a surface: a smooth density around the atoms, cut at the level where a lone atom's surface sits at its van der
// Waals radius; marching cubes over a grid turns that into triangles. Each point of the grid remembers its nearest atom,
// so the surface takes that atom's colour and a click on it finds the atom
// a surface has no atoms to read, so a residue's colour covers the whole residue, the way it does on a ribbon
function skinColors(m, scheme, runs, colors) {
  if (scheme === 'element' || scheme === 'bfactor') return colors;
  const out = colors.slice(),
    ord = new Map();
  for (const rr of runs || [])
    rr.forEach((r, i) => r.atoms.forEach((a) => ord.set(a, { t: i / Math.max(1, rr.length - 1), ss: r.ss })));
  m.atoms.forEach((a, i) => {
    if (!a.polymer) return;
    if (scheme === 'chain') out[i] = new THREE.Color(chainColor(m, a.chain));
    else if (ord.has(i)) out[i] = scheme === 'rainbow' ? rainbow(ord.get(i).t) : new THREE.Color(SS[ord.get(i).ss]);
  });
  return out;
}
function surface(m, P, list, colors) {
  if (!list.length) return null;
  const K = 2.2,
    iso = Math.exp(-K),
    reach = Math.sqrt(1 + Math.log(100) / K);
  let lo = [Infinity, Infinity, Infinity],
    hi = [-Infinity, -Infinity, -Infinity],
    rmax = 0;
  for (const i of list) {
    const r = vdwR(m.atoms[i].el);
    rmax = Math.max(rmax, r);
    for (let k = 0; k < 3; k++) {
      lo[k] = Math.min(lo[k], P[i * 3 + k]);
      hi[k] = Math.max(hi[k], P[i * 3 + k]);
    }
  }
  const pad = rmax * reach + 1;
  lo = lo.map((v) => v - pad);
  hi = hi.map((v) => v + pad);
  const vol = (hi[0] - lo[0]) * (hi[1] - lo[1]) * (hi[2] - lo[2]),
    h = Math.max(0.55, Math.cbrt(vol / 4e6));
  const nx = Math.ceil((hi[0] - lo[0]) / h) + 1,
    ny = Math.ceil((hi[1] - lo[1]) / h) + 1,
    nz = Math.ceil((hi[2] - lo[2]) / h) + 1,
    yd = nx,
    zd = nx * ny;
  const F = new Float32Array(nx * ny * nz),
    best = new Float32Array(nx * ny * nz),
    who = new Int32Array(nx * ny * nz).fill(-1);
  for (const i of list) {
    const R = vdwR(m.atoms[i].el),
      cut = R * reach,
      x = P[i * 3],
      y = P[i * 3 + 1],
      z = P[i * 3 + 2];
    const x0 = Math.max(0, Math.floor((x - cut - lo[0]) / h)),
      x1 = Math.min(nx - 1, Math.ceil((x + cut - lo[0]) / h)),
      y0 = Math.max(0, Math.floor((y - cut - lo[1]) / h)),
      y1 = Math.min(ny - 1, Math.ceil((y + cut - lo[1]) / h)),
      z0 = Math.max(0, Math.floor((z - cut - lo[2]) / h)),
      z1 = Math.min(nz - 1, Math.ceil((z + cut - lo[2]) / h));
    for (let c = z0; c <= z1; c++) {
      const dz = lo[2] + c * h - z;
      for (let b = y0; b <= y1; b++) {
        const dy = lo[1] + b * h - y;
        for (let a = x0; a <= x1; a++) {
          const dx = lo[0] + a * h - x,
            d2 = (dx * dx + dy * dy + dz * dz) / (R * R);
          if (d2 > reach * reach) continue;
          const v = Math.exp(-K * d2),
            q = a + b * yd + c * zd;
          F[q] += v;
          if (v > best[q]) {
            best[q] = v;
            who[q] = i;
          }
        }
      }
    }
  }
  const pos = [],
    nor = [],
    col = [],
    atomOf = [],
    grad = (q, a, b, c) => [
      F[q + (a < nx - 1 ? 1 : 0)] - F[q - (a > 0 ? 1 : 0)],
      F[q + (b < ny - 1 ? yd : 0)] - F[q - (b > 0 ? yd : 0)],
      F[q + (c < nz - 1 ? zd : 0)] - F[q - (c > 0 ? zd : 0)],
    ];
  // corners and edges in the usual marching-cubes order, the one three.js's tables use
  const CO = [
      [0, 0, 0],
      [1, 0, 0],
      [1, 1, 0],
      [0, 1, 0],
      [0, 0, 1],
      [1, 0, 1],
      [1, 1, 1],
      [0, 1, 1],
    ],
    ED = [
      [0, 1],
      [1, 2],
      [2, 3],
      [3, 0],
      [4, 5],
      [5, 6],
      [6, 7],
      [7, 4],
      [0, 4],
      [1, 5],
      [2, 6],
      [3, 7],
    ];
  const vq = new Int32Array(8),
    vf = new Float32Array(8),
    ev = new Array(12);
  for (let c = 0; c < nz - 1; c++)
    for (let b = 0; b < ny - 1; b++)
      for (let a = 0; a < nx - 1; a++) {
        let idx = 0;
        for (let k = 0; k < 8; k++) {
          const o = CO[k],
            q = a + o[0] + (b + o[1]) * yd + (c + o[2]) * zd;
          vq[k] = q;
          vf[k] = F[q];
          if (vf[k] < iso) idx |= 1 << k;
        }
        const bits = edgeTable[idx];
        if (!bits) continue;
        for (let e = 0; e < 12; e++) {
          if (!(bits & (1 << e))) continue;
          const [u, w] = ED[e],
            t = (iso - vf[u]) / (vf[w] - vf[u] || 1e-9),
            U = CO[u],
            W = CO[w];
          const gu = grad(vq[u], a + U[0], b + U[1], c + U[2]),
            gw = grad(vq[w], a + W[0], b + W[1], c + W[2]);
          ev[e] = [
            lo[0] + (a + U[0] + (W[0] - U[0]) * t) * h,
            lo[1] + (b + U[1] + (W[1] - U[1]) * t) * h,
            lo[2] + (c + U[2] + (W[2] - U[2]) * t) * h,
            -(gu[0] + (gw[0] - gu[0]) * t),
            -(gu[1] + (gw[1] - gu[1]) * t),
            -(gu[2] + (gw[2] - gu[2]) * t),
            who[vf[u] > vf[w] ? vq[u] : vq[w]],
          ];
        }
        for (let k = idx * 16; triTable[k] !== -1; k++) {
          const v = ev[triTable[k]],
            l = Math.hypot(v[3], v[4], v[5]) || 1,
            at = v[6] >= 0 ? v[6] : list[0],
            cc = colors[at];
          pos.push(v[0], v[1], v[2]);
          nor.push(v[3] / l, v[4] / l, v[5] / l);
          col.push(cc.r, cc.g, cc.b);
          atomOf.push(at);
        }
      }
  if (!pos.length) return null;
  // the tables wind one way; turn the triangles round if they face into the molecule
  let agree = 0;
  for (let t = 0; t < pos.length; t += 9 * 7) {
    const e1 = [pos[t + 3] - pos[t], pos[t + 4] - pos[t + 1], pos[t + 5] - pos[t + 2]],
      e2 = [pos[t + 6] - pos[t], pos[t + 7] - pos[t + 1], pos[t + 8] - pos[t + 2]],
      n = cross(e1, e2);
    agree += Math.sign(dot(n, [nor[t], nor[t + 1], nor[t + 2]]));
  }
  if (agree < 0)
    for (const arr of [pos, nor, col])
      for (let t = 0; t < arr.length; t += 9)
        for (let k = 0; k < 3; k++) {
          const x = arr[t + 3 + k];
          arr[t + 3 + k] = arr[t + 6 + k];
          arr[t + 6 + k] = x;
        }
  if (agree < 0)
    for (let t = 0; t < atomOf.length; t += 3) {
      const x = atomOf[t + 1];
      atomOf[t + 1] = atomOf[t + 2];
      atomOf[t + 2] = x;
    }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  const mesh = new THREE.Mesh(g, new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.55, metalness: 0 }));
  mesh.userData.kind = 'surface';
  mesh.userData.atomOf = Int32Array.from(atomOf);
  return mesh;
}

// ---------- hydrogen bonds: nitrogen and oxygen 2.5–3.5 Å apart, not bonded, not neighbours along a chain ----------
// with a ligand in the selection only its bonds are drawn, the question being how it is held
function hbonds(m, P, sel, drawn) {
  const A = m.atoms,
    polar = (i) => A[i].el === 'N' || A[i].el === 'O',
    lig = [...sel].some((i) => !A[i].polymer && !A[i].water);
  const bonded = new Set();
  for (let k = 0; k < m.bonds.length; k += 2) {
    const a = m.bonds[k],
      b = m.bonds[k + 1];
    if (sel.has(a) || sel.has(b)) {
      bonded.add(a + ':' + b);
      bonded.add(b + ':' + a);
    }
  }
  const cell = 3.5,
    grid = new Map(),
    g3 = (x, y, z) => Math.floor(x / cell) + ',' + Math.floor(y / cell) + ',' + Math.floor(z / cell);
  for (const j of drawn)
    if (polar(j)) {
      const k = g3(P[j * 3], P[j * 3 + 1], P[j * 3 + 2]);
      let l = grid.get(k);
      if (!l) grid.set(k, (l = []));
      l.push(j);
    }
  const out = [],
    seen = new Set();
  for (const i of sel) {
    if (!polar(i) || !drawn.has(i)) continue;
    if (lig && (A[i].polymer || A[i].water)) continue;
    const x = P[i * 3],
      y = P[i * 3 + 1],
      z = P[i * 3 + 2],
      gx = Math.floor(x / cell),
      gy = Math.floor(y / cell),
      gz = Math.floor(z / cell);
    for (let a = -1; a <= 1; a++)
      for (let b = -1; b <= 1; b++)
        for (let c = -1; c <= 1; c++)
          for (const j of grid.get(gx + a + ',' + (gy + b) + ',' + (gz + c)) || []) {
            if (j === i || seen.has(j + ':' + i) || bonded.has(i + ':' + j)) continue;
            const p = A[i],
              q = A[j];
            if (p.chain === q.chain && p.resSeq === q.resSeq && p.iCode === q.iCode) continue;
            if (p.polymer && q.polymer && p.chain === q.chain && Math.abs(p.resSeq - q.resSeq) < 2) continue;
            const dx = P[j * 3] - x,
              dy = P[j * 3 + 1] - y,
              dz = P[j * 3 + 2] - z,
              d = Math.sqrt(dx * dx + dy * dy + dz * dz);
            if (d >= 2.5 && d <= 3.5) {
              out.push([i, j]);
              seen.add(i + ':' + j);
            }
          }
  }
  return out;
}
// a dashed line as short sticks, so it is lit and shaded like everything else
function dashes(pairs, P, color, r, dash = 0.28, gap = 0.22) {
  const seg = [];
  const a = new THREE.Vector3(),
    b = new THREE.Vector3(),
    d = new THREE.Vector3();
  for (const [p, q] of pairs) {
    a.fromArray(p);
    b.fromArray(q);
    d.subVectors(b, a);
    const L = d.length();
    d.normalize();
    for (let s = gap / 2; s + dash <= L; s += dash + gap)
      seg.push(a.clone().addScaledVector(d, s), a.clone().addScaledVector(d, s + dash));
  }
  if (!seg.length) return null;
  const mesh = new THREE.InstancedMesh(
      new THREE.CylinderGeometry(1, 1, 1, 8),
      new THREE.MeshStandardMaterial({ color, roughness: 0.5, metalness: 0 }),
      seg.length / 2
    ),
    M = new THREE.Matrix4(),
    qt = new THREE.Quaternion(),
    up = new THREE.Vector3(0, 1, 0),
    sc = new THREE.Vector3();
  for (let k = 0; k < seg.length; k += 2) {
    const v = seg[k + 1].clone().sub(seg[k]),
      L = v.length();
    qt.setFromUnitVectors(up, v.normalize());
    sc.set(r, L, r);
    M.compose(
      seg[k]
        .clone()
        .add(seg[k + 1])
        .multiplyScalar(0.5),
      qt,
      sc
    );
    mesh.setMatrixAt(k / 2, M);
  }
  mesh.userData.kind = 'dashes';
  mesh.computeBoundingBox();
  mesh.computeBoundingSphere();
  return mesh;
}

// what is drawn: rep is 'cartoon', 'ball' or 'space'; hidden holds the keys of the panel's rows that are off
export function buildScene(
  m,
  { rep, scheme, hidden, model = 0, sel = null, selMode = '', backboneOnly = false, lineColor = 0x808080 }
) {
  const A = m.atoms,
    P = m.models[Math.min(model, m.models.length - 1)],
    root = new THREE.Group(),
    groupOf = new Array(A.length);
  for (const g of m.groups)
    for (const i of g.atoms)
      if (!groupOf[i] || g.kind !== 'hydrogen') groupOf[i] = groupOf[i] && g.kind === 'hydrogen' ? groupOf[i] : g;
  const picked = (i) => !!sel && sel.has(i);
  // what the panel hides (a group, the selection, or everything but it) is out of the picture altogether, ribbon included
  const away = (i) => {
    const g = groupOf[i];
    if (g && hidden.has(g.key)) return true;
    if (selMode === 'only' && !picked(i)) return true;
    if (selMode === 'hide' && picked(i)) return true;
    return false;
  };
  const off = (i) =>
    away(i)
    || (A[i].el === 'H' && m.polymerish && hidden.has('h'))
    || (backboneOnly && A[i].polymer && !BACKBONE.has(A[i].name));
  const runs = m.polymerish ? backbone(m, P) : [];
  const colors = colorsOf(m, scheme, runs);
  // in the cartoon the chains are ribbons; what isn't part of a chain stays as balls and sticks
  // a selected residue also shows its atoms over the ribbon, the way viewers show what you picked
  const asRibbon = (i) => rep === 'cartoon' && A[i].polymer && !(picked(i) && selMode !== 'hide');
  const asSurface = (i) => rep === 'surface' && !A[i].water && (m.polymerish ? A[i].polymer : true);
  const shown = [],
    skin = [];
  for (let i = 0; i < A.length; i++) {
    if (off(i) && !(rep === 'surface' && A[i].el === 'H' && !away(i) && !A[i].polymer && !m.polymerish)) continue;
    if (asSurface(i)) {
      if (A[i].el !== 'H' || !m.polymerish) skin.push(i);
      if (!(picked(i) && selMode !== 'hide')) continue;
    }
    if (!asRibbon(i)) shown.push(i);
  }
  if (skin.length) {
    const s = surface(m, P, skin, skinColors(m, scheme, runs, colors));
    if (s) root.add(s);
  }
  if (rep === 'cartoon')
    for (const rr of runs) {
      let part = [];
      const flush = () => {
        if (part.length > 1) root.add(ribbon(m, part, scheme));
        part = [];
      };
      for (const r of rr) {
        const t = r.atoms.find((i) => A[i].name === 'CA' || A[i].name === 'P') ?? r.atoms[0];
        if (away(t)) flush();
        else part.push(r);
      }
      flush();
    }
  const big = shown.length > 20000,
    seg = big ? [10, 7] : [22, 16];
  const ballR = (i) => (rep === 'space' ? vdwR(A[i].el) : A[i].el === 'H' ? 0.16 : A[i].water ? 0.22 : 0.27);
  if (shown.length) {
    const sphere = new THREE.InstancedMesh(
        new THREE.SphereGeometry(1, seg[0], seg[1]),
        new THREE.MeshStandardMaterial({ roughness: 0.42, metalness: 0 }),
        shown.length
      ),
      M = new THREE.Matrix4();
    shown.forEach((i, k) => {
      const r = ballR(i);
      M.makeScale(r, r, r).setPosition(P[i * 3], P[i * 3 + 1], P[i * 3 + 2]);
      sphere.setMatrixAt(k, M);
      sphere.setColorAt(k, colors[i]);
    });
    sphere.userData.atoms = shown;
    sphere.userData.kind = 'atoms';
    sphere.computeBoundingBox();
    sphere.computeBoundingSphere();
    root.add(sphere);
  }
  if (rep !== 'space' && m.bonds) {
    const visible = new Uint8Array(A.length);
    shown.forEach((i) => {
      visible[i] = 1;
    });
    const list = [];
    for (let k = 0; k < m.bonds.length; k += 2) {
      const a = m.bonds[k],
        b = m.bonds[k + 1];
      if (visible[a] && visible[b]) list.push([a, b, m.orders ? m.orders[k / 2] : 1]);
    }
    // a double bond is two thin sticks side by side, in the plane of a neighbour, the way it is drawn on paper
    const neighbours = new Map();
    for (const [a, b] of list) {
      (neighbours.get(a) || neighbours.set(a, []).get(a)).push(b);
      (neighbours.get(b) || neighbours.set(b, []).get(b)).push(a);
    }
    const halves = [];
    for (const [a, b, o] of list) {
      const pa = new THREE.Vector3(P[a * 3], P[a * 3 + 1], P[a * 3 + 2]),
        pb = new THREE.Vector3(P[b * 3], P[b * 3 + 1], P[b * 3 + 2]);
      const lines = o === 2 || o === 3 ? o : 1,
        d = pb.clone().sub(pa);
      let off_ = new THREE.Vector3();
      if (lines > 1) {
        const nb = (neighbours.get(a) || []).find((q) => q !== b) ?? (neighbours.get(b) || []).find((q) => q !== a);
        const ref =
          nb != null ? new THREE.Vector3(P[nb * 3], P[nb * 3 + 1], P[nb * 3 + 2]).sub(pa) : new THREE.Vector3(0, 0, 1);
        off_ = ref.clone().sub(d.clone().multiplyScalar(ref.dot(d) / d.lengthSq()));
        if (off_.lengthSq() < 1e-6) off_ = new THREE.Vector3(0, 1, 0).cross(d);
        off_.normalize();
      }
      for (let L = 0; L < lines; L++) {
        const shift = lines === 1 ? 0 : (L - (lines - 1) / 2) * 0.26,
          s = off_.clone().multiplyScalar(shift),
          mid = pa.clone().add(pb).multiplyScalar(0.5);
        halves.push(
          [pa.clone().add(s), mid.clone().add(s), a, lines > 1 ? 0.07 : 0.12],
          [mid.clone().add(s), pb.clone().add(s), b, lines > 1 ? 0.07 : 0.12]
        );
      }
    }
    if (halves.length) {
      const stick = new THREE.InstancedMesh(
          new THREE.CylinderGeometry(1, 1, 1, big ? 6 : 12, 1, true),
          new THREE.MeshStandardMaterial({ roughness: 0.45, metalness: 0 }),
          halves.length
        ),
        M = new THREE.Matrix4(),
        q = new THREE.Quaternion(),
        up = new THREE.Vector3(0, 1, 0),
        s = new THREE.Vector3();
      halves.forEach(([p, r, i, w], k) => {
        const d = r.clone().sub(p),
          l = d.length();
        q.setFromUnitVectors(up, d.normalize());
        s.set(w, l, w);
        M.compose(p.clone().add(r).multiplyScalar(0.5), q, s);
        stick.setMatrixAt(k, M);
        stick.setColorAt(k, colors[i]);
      });
      stick.userData.kind = 'bonds';
      stick.computeBoundingBox();
      stick.computeBoundingSphere();
      root.add(stick);
    }
  }
  if (rep === 'cartoon') {
    const gaps = [];
    for (let k = 1; k < runs.length; k++) {
      const a = runs[k - 1][runs[k - 1].length - 1],
        b = runs[k][0],
        ta = a.atoms.find((i) => A[i].name === 'CA' || A[i].name === 'P'),
        tb = b.atoms.find((i) => A[i].name === 'CA' || A[i].name === 'P');
      if (a.chain === b.chain && ta != null && tb != null && !away(ta) && !away(tb)) gaps.push([a.T, b.T]);
    }
    const g = dashes(gaps, P, lineColor, 0.07, 0.5, 0.5);
    if (g) root.add(g);
  }
  root.userData.hb = 0;
  if (sel && selMode !== 'hide' && sel.size <= 8000) {
    const drawnSet = new Set(shown),
      hb = hbonds(m, P, sel, drawnSet);
    root.userData.hb = hb.length;
    const d = dashes(
      hb.map(([i, j]) => [
        [P[i * 3], P[i * 3 + 1], P[i * 3 + 2]],
        [P[j * 3], P[j * 3 + 1], P[j * 3 + 2]],
      ]),
      P,
      lineColor,
      0.055
    );
    if (d) root.add(d);
  }
  root.userData.runs = runs;
  return root;
}

// ---------- writing ----------
const f3 = (v, w, d = 3) => v.toFixed(d).padStart(w);
export function writePdb(m, model = 0) {
  const P = m.models[model],
    L = [];
  if (m.title) L.push('TITLE     ' + m.title.slice(0, 70));
  m.atoms.forEach((a, i) => {
    const nm = a.name.length < 4 && a.el.length === 1 ? ' ' + a.name.padEnd(3) : a.name.padEnd(4).slice(0, 4);
    L.push(
      (a.het ? 'HETATM' : 'ATOM  ')
        + String((i + 1) % 100000).padStart(5)
        + ' '
        + nm
        + ' '
        + a.resName.padStart(3).slice(0, 3)
        + ' '
        + (a.chain || 'A').slice(0, 1)
        + String(a.resSeq).padStart(4)
        + (a.iCode || ' ')
        + '   '
        + f3(P[i * 3], 8)
        + f3(P[i * 3 + 1], 8)
        + f3(P[i * 3 + 2], 8)
        + '  1.00'
        + f3(a.b, 6, 2)
        + '          '
        + titleCase(a.el).toUpperCase().padStart(2)
    );
  });
  L.push('END');
  return new TextEncoder().encode(L.join('\n') + '\n');
}
export function writeCif(m, model = 0) {
  const P = m.models[model],
    L = [
      'data_' + (m.entry || 'molecule').replace(/\s/g, '_'),
      '#',
      'loop_',
      ...[
        'group_PDB',
        'id',
        'type_symbol',
        'label_atom_id',
        'label_comp_id',
        'auth_asym_id',
        'auth_seq_id',
        'Cartn_x',
        'Cartn_y',
        'Cartn_z',
        'occupancy',
        'B_iso_or_equiv',
        'pdbx_PDB_model_num',
      ].map((k) => '_atom_site.' + k),
    ];
  const q = (s) => (/[\s'"]/.test(s) || !s ? `"${s || '.'}"` : s);
  m.atoms.forEach((a, i) =>
    L.push(
      [
        a.het ? 'HETATM' : 'ATOM',
        i + 1,
        a.el,
        q(a.name),
        q(a.resName),
        q(a.chain || 'A'),
        a.resSeq,
        P[i * 3].toFixed(3),
        P[i * 3 + 1].toFixed(3),
        P[i * 3 + 2].toFixed(3),
        '1.00',
        a.b.toFixed(2),
        1,
      ].join(' ')
    )
  );
  L.push('#');
  return new TextEncoder().encode(L.join('\n') + '\n');
}
export function writeSdf(m, model = 0) {
  const P = m.models[model],
    nb = m.bonds.length / 2,
    L = [
      m.title || 'molecule',
      '  DotAny',
      '',
      String(m.atoms.length).padStart(3) + String(nb).padStart(3) + '  0  0  0  0  0  0  0  0999 V2000',
    ];
  m.atoms.forEach((a, i) =>
    L.push(
      f3(P[i * 3], 10, 4)
        + f3(P[i * 3 + 1], 10, 4)
        + f3(P[i * 3 + 2], 10, 4)
        + ' '
        + titleCase(a.el).padEnd(3)
        + ' 0  0  0  0  0  0  0  0  0  0  0  0'
    )
  );
  for (let k = 0; k < m.bonds.length; k += 2)
    L.push(
      String(m.bonds[k] + 1).padStart(3)
        + String(m.bonds[k + 1] + 1).padStart(3)
        + String(m.orders ? Math.min(3, m.orders[k / 2]) : 1).padStart(3)
        + '  0'
    );
  L.push('M  END', '$$$$');
  return new TextEncoder().encode(L.join('\n') + '\n');
}
export function writeXyz(m, model = 0) {
  const P = m.models[model],
    L = [String(m.atoms.length), m.title || ''];
  m.atoms.forEach((a, i) =>
    L.push(titleCase(a.el).padEnd(3) + f3(P[i * 3], 12, 5) + f3(P[i * 3 + 1], 12, 5) + f3(P[i * 3 + 2], 12, 5))
  );
  return new TextEncoder().encode(L.join('\n') + '\n');
}
