// DotAny Molecule: a PDB file read into a three.js scene. Parsing (parsePdb) and drawing (buildScene) are separate
// so a trajectory reader can feed the same scene later: positions in, geometry out.

import * as THREE from 'three';
import { buildCartoon } from './cartoon.js';

export class Empty extends Error {}

const VDW = {
  H: 1.2,
  C: 1.7,
  N: 1.55,
  O: 1.52,
  S: 1.8,
  P: 1.8,
  F: 1.47,
  CL: 1.75,
  BR: 1.85,
  I: 1.98,
  FE: 1.8,
  ZN: 1.39,
  MG: 1.73,
  CA: 1.95,
  NA: 2.27,
  K: 2.75,
  MN: 1.79,
  CO: 1.79,
  NI: 1.63,
  CU: 1.4,
  SE: 1.9,
  CD: 1.58,
  HG: 1.55,
  PT: 1.75,
  AU: 1.66,
  AG: 1.72,
  AL: 1.84,
  SI: 2.1,
  LI: 1.82,
  B: 1.92,
};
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
  FE: 1.32,
  ZN: 1.22,
  MG: 1.41,
  CA: 1.76,
  NA: 1.66,
  K: 2.03,
  MN: 1.39,
  CO: 1.26,
  NI: 1.24,
  CU: 1.32,
  SE: 1.2,
  CD: 1.44,
  HG: 1.32,
  PT: 1.36,
  AU: 1.36,
  AG: 1.45,
  AL: 1.21,
  SI: 1.11,
  LI: 1.28,
  B: 0.84,
};
// the colours chemists expect, a little quieter than pure CPK
const CPK = {
  H: 0xf2f2f2,
  C: 0x8f9095,
  N: 0x3d5fa8,
  O: 0xd94a3d,
  S: 0xd8b23a,
  P: 0xe08a3c,
  F: 0x74b96a,
  CL: 0x4fae5c,
  BR: 0xa4543f,
  I: 0x7d4a9c,
  FE: 0xc4703d,
  ZN: 0x7c7fae,
  MG: 0x6fae4a,
  CA: 0x5aab5a,
  NA: 0x8a6cc4,
  K: 0x7a5cae,
  MN: 0x9a7ab0,
  CO: 0xc47a92,
  NI: 0x5aa87a,
  CU: 0xb08050,
  SE: 0xd8952f,
  DEFAULT: 0xb07aa8,
};
const CHAIN = [
  0x4a7ebb, 0xd98e3a, 0x5aa469, 0xc0574f, 0x8a6fb0, 0x3f9c9c, 0xb08a4a, 0x6b7b8c, 0xa86a92, 0x7a9e3a, 0x9c5f3f,
  0x4f8fa8,
];
const TWO = new Set([
  'CL',
  'BR',
  'FE',
  'ZN',
  'MG',
  'NA',
  'CA',
  'MN',
  'CO',
  'NI',
  'CU',
  'SE',
  'CD',
  'HG',
  'PT',
  'AU',
  'AG',
  'LI',
  'AL',
  'SI',
]);
const WATER = /^(HOH|WAT|H2O|DOD|SOL)$/i;

export const ELEMENTS = CPK;

function elementOf(name, col, het) {
  const given = (col || '').trim().toUpperCase();
  if (given && /^[A-Z]{1,2}$/.test(given)) return given;
  const letters = (name || '').replace(/[^A-Za-z]/g, '').toUpperCase();
  if (!letters) return 'C';
  // an old file without the element column: CA in a residue is a carbon, CA the ion is calcium
  if (het && letters.length <= 2 && TWO.has(letters)) return letters;
  return letters[0];
}

export const covRadius = (el) => COV[el] || 0.77;
export const vdwRadius = (el) => VDW[el] || 1.7;

/** A .gz file is opened as the file inside it. */
export async function inflate(bytes) {
  if (!(bytes.length > 2 && bytes[0] === 0x1f && bytes[1] === 0x8b)) return bytes;
  if (typeof DecompressionStream === 'undefined') throw new Error('gzip');
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/** The text of a PDB file into atoms, explicit bonds and what the header says. Only the first model is read. */
export function parsePdb(text, name) {
  const atoms = [],
    conect = new Map();
  const meta = {
    format: 'PDB',
    name: name || '',
    title: '',
    header: '',
    resolution: null,
    cell: null,
    models: 0,
    chains: [],
    ss: { helix: 0, sheet: 0 },
    hasHet: false,
    waters: 0,
  };
  const title = [];
  const chains = new Map();
  const residues = new Set();
  const frames = [];
  let frame = null;
  let modelNo = 0;
  const lines = text.split(/\r?\n/);
  for (let n = 0; n < lines.length; n++) {
    const line = lines[n];
    if (line.length < 6) continue;
    const rec = line.slice(0, 6).trim();
    if (rec === 'MODEL') {
      modelNo += 1;
      meta.models = modelNo;
      frame = [];
      continue;
    }
    if (rec === 'ENDMDL') {
      if (frame && frame.length) frames.push(frame);
      frame = null;
      continue;
    }
    if (rec !== 'ATOM' && rec !== 'HETATM') {
      if (rec === 'TITLE') title.push(line.slice(10).trim());
      else if (rec === 'HEADER') meta.header = (line.slice(10, 50).trim() + ' ' + line.slice(62, 66).trim()).trim();
      else if (rec === 'CRYST1') meta.cell = line.slice(6, 54).trim().split(/\s+/).join(' ');
      else if (rec === 'HELIX') meta.ss.helix += 1;
      else if (rec === 'SHEET') meta.ss.sheet += 1;
      else if (rec === 'CONECT') {
        const nums = (line.slice(6).match(/.{1,5}/g) || []).map((s) => parseInt(s, 10)).filter((v) => v > 0);
        if (nums.length > 1) {
          const from = nums[0];
          for (let i = 1; i < nums.length; i++) {
            const to = nums[i];
            if (from === to) continue;
            const k = from < to ? from + ':' + to : to + ':' + from;
            conect.set(k, true);
          }
        }
      } else if (rec === 'REMARK' && line.startsWith('REMARK   2')) {
        const m = line.match(/RESOLUTION\.\s+([\d.]+)\s+ANGSTROM/i);
        if (m) meta.resolution = parseFloat(m[1]);
      }
      continue;
    }
    if (modelNo > 1) {
      // only the first model is a structure; the rest are frames of one, kept as coordinates
      if (frame) {
        const fx = parseFloat(line.slice(30, 38)),
          fy = parseFloat(line.slice(38, 46)),
          fz = parseFloat(line.slice(46, 54));
        if (isFinite(fx) && isFinite(fy) && isFinite(fz)) frame.push(fx, fy, fz);
      }
      continue;
    }
    const alt = line[16] || ' ';
    if (alt !== ' ' && alt !== 'A') continue;
    const x = parseFloat(line.slice(30, 38)),
      y = parseFloat(line.slice(38, 46)),
      z = parseFloat(line.slice(46, 54));
    if (!isFinite(x) || !isFinite(y) || !isFinite(z)) continue;
    const resName = (line.slice(17, 20) || '').trim();
    const name4 = (line.slice(12, 16) || '').trim();
    const het = rec === 'HETATM';
    const water = het && WATER.test(resName);
    const atom = {
      serial: parseInt(line.slice(6, 11), 10) || 0,
      name: name4,
      resName,
      chain: (line[21] || ' ').trim(),
      resSeq: parseInt(line.slice(22, 26), 10) || 0,
      iCode: (line[26] || ' ').trim(),
      x,
      y,
      z,
      b: parseFloat(line.slice(60, 66)) || 0,
      occ: parseFloat(line.slice(54, 60)) || 0,
      el: elementOf(name4, line.slice(76, 78), het),
      het,
      water,
    };
    atoms.push(atom);
    if (frame) frame.push(x, y, z);
    if (het) meta.hasHet = true;
    if (water) {
      meta.waters += 1;
      continue;
    }
    const ck = atom.chain || ' ';
    let c = chains.get(ck);
    if (!c) {
      c = { id: atom.chain, atoms: 0, residues: new Set() };
      chains.set(ck, c);
    }
    c.atoms += 1;
    c.residues.add(atom.resSeq + '|' + atom.iCode + '|' + resName);
    residues.add(ck + '|' + atom.resSeq + '|' + atom.iCode + '|' + resName);
  }
  if (frame && frame.length) frames.push(frame);
  meta.title = title.join(' ').trim();
  meta.models = Math.max(1, modelNo);
  meta.residues = residues.size;
  meta.chains = [...chains.values()].map((c) => ({ id: c.id, atoms: c.atoms, residues: c.residues.size }));
  meta.atoms = atoms.length;
  const traj =
    frames.length > 1 && frames.every((f) => f.length === atoms.length * 3)
      ? {
          kind: 'models',
          frames: frames.length,
          natoms: atoms.length,
          name: 'NMR models',
          coords: (i) => Float32Array.from(frames[i]),
        }
      : null;
  return { atoms, conect, meta, traj };
}

/** Bonds: what CONECT says, and between atoms whose covalent radii say they touch. A grid keeps this linear in atoms. */
export function inferBonds(atoms, conect) {
  const bonds = [];
  const bySerial = new Map();
  for (let i = 0; i < atoms.length; i++) bySerial.set(atoms[i].serial, i);
  const seen = new Set();
  const add = (i, j) => {
    if (i === j) return;
    const k = i < j ? i + ':' + j : j + ':' + i;
    if (seen.has(k)) return;
    seen.add(k);
    bonds.push([i, j]);
  };
  for (const key of conect.keys()) {
    const [a, b] = key.split(':').map((v) => bySerial.get(parseInt(v, 10)));
    if (a != null && b != null) add(a, b);
  }
  const cell = 2.9,
    grid = new Map();
  const keyOf = (i, j, k) => i + ',' + j + ',' + k;
  for (let i = 0; i < atoms.length; i++) {
    const a = atoms[i];
    const k = keyOf(Math.floor(a.x / cell), Math.floor(a.y / cell), Math.floor(a.z / cell));
    let bucket = grid.get(k);
    if (!bucket) grid.set(k, (bucket = []));
    bucket.push(i);
  }
  const MAX = 2.3;
  for (let i = 0; i < atoms.length; i++) {
    const a = atoms[i];
    const ci = Math.floor(a.x / cell),
      cj = Math.floor(a.y / cell),
      ck = Math.floor(a.z / cell);
    for (let dx = -1; dx <= 1; dx++)
      for (let dy = -1; dy <= 1; dy++)
        for (let dz = -1; dz <= 1; dz++) {
          const bucket = grid.get(keyOf(ci + dx, cj + dy, ck + dz));
          if (!bucket) continue;
          for (let n = 0; n < bucket.length; n++) {
            const j = bucket[n];
            if (j <= i) continue;
            const b = atoms[j];
            if (a.water !== b.water) continue;
            if (a.el === 'H' && b.el === 'H') continue;
            const cut = Math.min(MAX, 1.25 * (covRadius(a.el) + covRadius(b.el)) + 0.12);
            const ddx = a.x - b.x,
              ddy = a.y - b.y,
              ddz = a.z - b.z;
            if (ddx * ddx + ddy * ddy + ddz * ddz <= cut * cut) add(i, j);
          }
        }
  }
  return bonds;
}

function schemeColors(atoms, scheme) {
  const colors = new Array(atoms.length);
  if (scheme === 'chain') {
    const ids = [...new Set(atoms.map((a) => a.chain))].sort();
    const map = new Map(ids.map((id, i) => [id, CHAIN[i % CHAIN.length]]));
    for (let i = 0; i < atoms.length; i++) colors[i] = new THREE.Color(map.get(atoms[i].chain) ?? 0x8f9095);
    return colors;
  }
  if (scheme === 'bfactor') {
    let lo = Infinity,
      hi = -Infinity;
    for (const a of atoms) {
      if (a.b < lo) lo = a.b;
      if (a.b > hi) hi = a.b;
    }
    const span = Math.max(1e-6, hi - lo);
    const cold = new THREE.Color(0x3d5fa8),
      mid = new THREE.Color(0xeceff4),
      hot = new THREE.Color(0xc0574f);
    for (let i = 0; i < atoms.length; i++) {
      const t = Math.min(1, Math.max(0, (atoms[i].b - lo) / span));
      colors[i] = t < 0.5 ? mid.clone().lerp(cold, 1 - t * 2) : mid.clone().lerp(hot, (t - 0.5) * 2);
    }
    return colors;
  }
  for (let i = 0; i < atoms.length; i++) colors[i] = new THREE.Color(CPK[atoms[i].el] ?? CPK.DEFAULT);
  return colors;
}

/** The scene: one instanced sphere mesh, one instanced cylinder mesh for the bonds, water apart, and the facts. */
export function buildScene(parsed, opts) {
  const options = Object.assign({ hydrogens: false, scheme: 'element', style: 'ball' }, opts || {});
  const all = parsed.atoms;
  const keep = [];
  const keepOf = new Array(all.length).fill(-1);
  for (let i = 0; i < all.length; i++) {
    const a = all[i];
    if (a.water) continue;
    keepOf[i] = keep.length;
    keep.push(a);
  }
  const bonds = inferBonds(all, parsed.conect)
    .filter(([i, j]) => keepOf[i] >= 0 && keepOf[j] >= 0)
    .map(([i, j]) => [keepOf[i], keepOf[j]]);
  if (!keep.length) throw new Empty();

  const detail = keep.length > 200000 ? [6, 4] : keep.length > 50000 ? [8, 6] : [16, 12];
  const root = new THREE.Group();
  const surface = new THREE.MeshStandardMaterial({ roughness: 0.4, metalness: 0.02, envMapIntensity: 0.9 });
  const spheres = new THREE.InstancedMesh(new THREE.SphereGeometry(1, detail[0], detail[1]), surface, keep.length);
  spheres.name = 'atoms';
  spheres.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  spheres.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(keep.length * 3), 3);
  root.add(spheres);

  let cylinders = null;
  if (bonds.length) {
    cylinders = new THREE.InstancedMesh(new THREE.CylinderGeometry(1, 1, 1, 8, 1, true), surface, bonds.length);
    cylinders.name = 'bonds';
    cylinders.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    cylinders.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(bonds.length * 3), 3);
    root.add(cylinders);
  }

  const water = all.filter((a) => a.water);
  let waterMesh = null;
  if (water.length) {
    waterMesh = new THREE.InstancedMesh(new THREE.SphereGeometry(1, 8, 6), surface, water.length);
    waterMesh.name = 'water';
    waterMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    waterMesh.instanceColor = new THREE.InstancedBufferAttribute(new Float32Array(water.length * 3), 3);
    root.add(waterMesh);
  }

  const ribbon = options.cartoon === false ? null : buildCartoon(parsed);
  if (ribbon) {
    ribbon.group.visible = false;
    root.add(ribbon.group);
  }

  // colours are kept as linear floats, written straight into the buffers: no Color per atom, no allocation per switch
  const lin = (hex) => {
    const c = new THREE.Color(hex);
    return [c.r, c.g, c.b];
  };
  const CPK_LIN = {};
  for (const k of Object.keys(CPK)) CPK_LIN[k] = lin(CPK[k]);
  const CHAIN_LIN = CHAIN.map(lin);
  const COLD = lin(0x3d5fa8),
    MID = lin(0xeceff4),
    HOT = lin(0xc0574f),
    GRAY = lin(0xb6b9bd);
  let bLo = Infinity,
    bHi = -Infinity;
  for (const a of keep) {
    if (a.b < bLo) bLo = a.b;
    if (a.b > bHi) bHi = a.b;
  }
  const bSpan = Math.max(1e-6, bHi - bLo);

  const baseColor = new Float32Array(keep.length * 3);
  const bondColor = new Float32Array(bonds.length * 3);
  const atomMatrix = spheres.instanceMatrix.array;
  const bondMatrix = cylinders ? cylinders.instanceMatrix.array : null;
  const colorAttr = spheres.instanceColor;
  const bondAttr = cylinders ? cylinders.instanceColor : null;

  function computeBase(name) {
    if (name === 'chain') {
      const ids = [...new Set(keep.map((a) => a.chain))].sort();
      const idx = new Map(ids.map((id, i) => [id, i]));
      for (let i = 0; i < keep.length; i++) {
        const c = CHAIN_LIN[idx.get(keep[i].chain) % CHAIN_LIN.length];
        baseColor[i * 3] = c[0];
        baseColor[i * 3 + 1] = c[1];
        baseColor[i * 3 + 2] = c[2];
      }
    } else if (name === 'bfactor') {
      for (let i = 0; i < keep.length; i++) {
        const t = Math.min(1, Math.max(0, (keep[i].b - bLo) / bSpan));
        const a = t < 0.5 ? COLD : MID,
          b = t < 0.5 ? MID : HOT,
          k = t < 0.5 ? t * 2 : (t - 0.5) * 2;
        baseColor[i * 3] = a[0] + (b[0] - a[0]) * k;
        baseColor[i * 3 + 1] = a[1] + (b[1] - a[1]) * k;
        baseColor[i * 3 + 2] = a[2] + (b[2] - a[2]) * k;
      }
    } else {
      for (let i = 0; i < keep.length; i++) {
        const c = CPK_LIN[keep[i].el] || CPK_LIN.DEFAULT;
        baseColor[i * 3] = c[0];
        baseColor[i * 3 + 1] = c[1];
        baseColor[i * 3 + 2] = c[2];
      }
    }
    for (let n = 0; n < bonds.length; n++) {
      const [i, j] = bonds[n],
        o = n * 3,
        a = i * 3,
        b = j * 3;
      bondColor[o] = (baseColor[a] + baseColor[b]) * 0.5;
      bondColor[o + 1] = (baseColor[a + 1] + baseColor[b + 1]) * 0.5;
      bondColor[o + 2] = (baseColor[a + 2] + baseColor[b + 2]) * 0.5;
    }
  }

  let schemeName = options.scheme;
  let chainFocus = null;
  let selection = null;
  computeBase(schemeName);

  const DIM = 0.86;
  function applyColors() {
    const ca = colorAttr.array;
    for (let i = 0; i < keep.length; i++) {
      const o = i * 3;
      const dim = (selection && !selection.has(i)) || (chainFocus != null && keep[i].chain !== chainFocus);
      if (dim) {
        ca[o] = baseColor[o] + (GRAY[0] - baseColor[o]) * DIM;
        ca[o + 1] = baseColor[o + 1] + (GRAY[1] - baseColor[o + 1]) * DIM;
        ca[o + 2] = baseColor[o + 2] + (GRAY[2] - baseColor[o + 2]) * DIM;
      } else {
        ca[o] = baseColor[o];
        ca[o + 1] = baseColor[o + 1];
        ca[o + 2] = baseColor[o + 2];
      }
    }
    colorAttr.needsUpdate = true;
    if (bondAttr) {
      const ba = bondAttr.array;
      for (let n = 0; n < bonds.length; n++) {
        const [i, j] = bonds[n],
          o = n * 3;
        const dim =
          (selection && (!selection.has(i) || !selection.has(j)))
          || (chainFocus != null && (keep[i].chain !== chainFocus || keep[j].chain !== chainFocus));
        if (dim) {
          ba[o] = bondColor[o] + (GRAY[0] - bondColor[o]) * DIM;
          ba[o + 1] = bondColor[o + 1] + (GRAY[1] - bondColor[o + 1]) * DIM;
          ba[o + 2] = bondColor[o + 2] + (GRAY[2] - bondColor[o + 2]) * DIM;
        } else {
          ba[o] = bondColor[o];
          ba[o + 1] = bondColor[o + 1];
          ba[o + 2] = bondColor[o + 2];
        }
      }
      bondAttr.needsUpdate = true;
    }
  }

  // what is out of the picture: whole chains, picked atoms, and the families one hides to read a big structure
  const hiddenChains = new Set();
  const hiddenAtoms = new Set();
  const BACKBONE = new Set(['N', 'CA', 'C', 'O']);
  let hideH = options.hydrogens !== true;
  let hideWaters = options.waters !== true;
  let hideHet = false;
  let backboneOnly = false;
  const isHidden = (i) => {
    const a = keep[i];
    if (hideH && a.el === 'H') return true;
    if (hideHet && a.het) return true;
    if (backboneOnly && !BACKBONE.has(a.name)) return true;
    if (hiddenAtoms.has(i)) return true;
    return hiddenChains.has(a.chain);
  };

  const radiusOf = (style) => (style === 'space' ? 1 : 0);
  function updateAtoms(style) {
    for (let i = 0; i < keep.length; i++) {
      const a = keep[i],
        o = i * 16;
      const r = isHidden(i)
        ? 0
        : style === 'space'
          ? vdwRadius(a.el) * 0.92
          : 0.2 + 0.24 * Math.min(1, covRadius(a.el) / 1.1);
      atomMatrix[o] = r;
      atomMatrix[o + 1] = 0;
      atomMatrix[o + 2] = 0;
      atomMatrix[o + 3] = 0;
      atomMatrix[o + 4] = 0;
      atomMatrix[o + 5] = r;
      atomMatrix[o + 6] = 0;
      atomMatrix[o + 7] = 0;
      atomMatrix[o + 8] = 0;
      atomMatrix[o + 9] = 0;
      atomMatrix[o + 10] = r;
      atomMatrix[o + 11] = 0;
      atomMatrix[o + 12] = a.x;
      atomMatrix[o + 13] = a.y;
      atomMatrix[o + 14] = a.z;
      atomMatrix[o + 15] = 1;
    }
    spheres.instanceMatrix.needsUpdate = true;
    if (waterMesh) {
      const wm = waterMesh.instanceMatrix.array;
      for (let i = 0; i < water.length; i++) {
        const a = water[i],
          o = i * 16,
          r = style === 'space' ? 1.5 : 0.32;
        wm[o] = r;
        wm[o + 1] = 0;
        wm[o + 2] = 0;
        wm[o + 3] = 0;
        wm[o + 4] = 0;
        wm[o + 5] = r;
        wm[o + 6] = 0;
        wm[o + 7] = 0;
        wm[o + 8] = 0;
        wm[o + 9] = 0;
        wm[o + 10] = r;
        wm[o + 11] = 0;
        wm[o + 12] = a.x;
        wm[o + 13] = a.y;
        wm[o + 14] = a.z;
        wm[o + 15] = 1;
      }
      waterMesh.instanceMatrix.needsUpdate = true;
      waterMesh.visible = !hideWaters && repNow !== 'cartoon';
    }
    if (cylinders) cylinders.visible = style !== 'space' && repNow !== 'cartoon';
  }

  function updateBonds() {
    if (!cylinders) return;
    const q = new THREE.Quaternion(),
      up = new THREE.Vector3(0, 1, 0),
      dir = new THREE.Vector3();
    for (let n = 0; n < bonds.length; n++) {
      const [i, j] = bonds[n],
        a = keep[i],
        b = keep[j],
        o = n * 16;
      if (isHidden(i) || isHidden(j)) {
        for (let k = 0; k < 16; k++) bondMatrix[o + k] = 0;
        continue;
      }
      dir.set(b.x - a.x, b.y - a.y, b.z - a.z);
      const len = Math.max(1e-4, dir.length());
      dir.divideScalar(len);
      q.setFromUnitVectors(up, dir);
      const x = q.x,
        y = q.y,
        z = q.z,
        w = q.w,
        br = 0.13;
      const r00 = 1 - 2 * (y * y + z * z),
        r01 = 2 * (x * y - z * w),
        r02 = 2 * (x * z + y * w);
      const r10 = 2 * (x * y + z * w),
        r11 = 1 - 2 * (x * x + z * z),
        r12 = 2 * (y * z - x * w);
      const r20 = 2 * (x * z - y * w),
        r21 = 2 * (y * z + x * w),
        r22 = 1 - 2 * (x * x + y * y);
      bondMatrix[o] = r00 * br;
      bondMatrix[o + 1] = r10 * br;
      bondMatrix[o + 2] = r20 * br;
      bondMatrix[o + 3] = 0;
      bondMatrix[o + 4] = r01 * len;
      bondMatrix[o + 5] = r11 * len;
      bondMatrix[o + 6] = r21 * len;
      bondMatrix[o + 7] = 0;
      bondMatrix[o + 8] = r02 * br;
      bondMatrix[o + 9] = r12 * br;
      bondMatrix[o + 10] = r22 * br;
      bondMatrix[o + 11] = 0;
      bondMatrix[o + 12] = (a.x + b.x) / 2;
      bondMatrix[o + 13] = (a.y + b.y) / 2;
      bondMatrix[o + 14] = (a.z + b.z) / 2;
      bondMatrix[o + 15] = 1;
    }
    cylinders.instanceMatrix.needsUpdate = true;
  }

  const box = new THREE.Box3();
  const tmpV = new THREE.Vector3();
  for (const a of keep) box.expandByPoint(tmpV.set(a.x, a.y, a.z));
  for (const a of water) box.expandByPoint(tmpV.set(a.x, a.y, a.z));
  box.expandByScalar(1.6);
  root.userData.box = box;

  if (waterMesh) {
    const wc = waterMesh.instanceColor.array;
    for (let i = 0; i < water.length; i++) {
      wc[i * 3] = 0.27;
      wc[i * 3 + 1] = 0.36;
      wc[i * 3 + 2] = 0.47;
    }
    waterMesh.instanceColor.needsUpdate = true;
  }

  let repNow = options.style;
  applyColors();
  updateAtoms(repNow);
  updateBonds();
  root.userData.noShadows = keep.length > 6000;

  let stats = null;
  const count = () => {
    if (!stats) {
      stats = {
        atoms: keep.length,
        bonds: bonds.length,
        water: water.length,
        residues: parsed.meta.residues,
        chains: parsed.meta.chains.length,
      };
    }
    return stats;
  };

  // ---------- selections ----------
  const CELL = 4;
  function gridOf() {
    const g = new Map();
    for (let i = 0; i < keep.length; i++) {
      const a = keep[i],
        k = Math.floor(a.x / CELL) + ',' + Math.floor(a.y / CELL) + ',' + Math.floor(a.z / CELL);
      let b = g.get(k);
      if (!b) g.set(k, (b = []));
      b.push(i);
    }
    return g;
  }
  function residuesIn(chain, from, to) {
    const out = [];
    const lo = Math.min(from, to),
      hi = Math.max(from, to);
    for (let i = 0; i < keep.length; i++) {
      const a = keep[i];
      if (chain && a.chain !== chain) continue;
      if (a.resSeq >= lo && a.resSeq <= hi) out.push(i);
    }
    return out;
  }
  function around(indices, dist) {
    const set = new Set(indices);
    if (!set.size) return [];
    const g = gridOf(),
      r = Math.max(0.5, dist),
      r2 = r * r,
      span = Math.ceil(r / CELL);
    const out = new Set(set);
    for (const i of set) {
      const a = keep[i];
      const ci = Math.floor(a.x / CELL),
        cj = Math.floor(a.y / CELL),
        ck = Math.floor(a.z / CELL);
      for (let dx = -span; dx <= span; dx++)
        for (let dy = -span; dy <= span; dy++)
          for (let dz = -span; dz <= span; dz++) {
            const b = g.get(ci + dx + ',' + (cj + dy) + ',' + (ck + dz));
            if (!b) continue;
            for (const j of b) {
              if (out.has(j)) continue;
              const q = keep[j],
                ddx = q.x - a.x,
                ddy = q.y - a.y,
                ddz = q.z - a.z;
              if (ddx * ddx + ddy * ddy + ddz * ddz <= r2) out.add(j);
            }
          }
    }
    return [...out];
  }

  return {
    root,
    meta: parsed.meta,
    atoms: keep,
    all,
    bonds,
    box,
    traj: parsed.traj || null,
    stats: count,
    counts() {
      let shown = 0;
      for (let i = 0; i < keep.length; i++) if (!isHidden(i)) shown++;
      return { shown, atoms: keep.length, waters: water.length, bonds: bonds.length };
    },
    setStyle(style) {
      setRepresentation(style);
    },
    setRepresentation(name) {
      repNow = name === 'space' ? 'space' : name === 'cartoon' ? 'cartoon' : 'ball';
      const solid = repNow !== 'cartoon';
      spheres.visible = solid;
      if (waterMesh) waterMesh.visible = solid && !hideWaters;
      if (ribbon) ribbon.group.visible = !solid;
      else repNow = 'ball';
      updateAtoms(repNow === 'space' ? 'space' : 'ball');
    },
    setPositions(xyz) {
      if (!xyz || xyz.length < all.length * 3) return false;
      for (let i = 0; i < all.length; i++) {
        const a = all[i];
        a.x = xyz[i * 3];
        a.y = xyz[i * 3 + 1];
        a.z = xyz[i * 3 + 2];
      }
      updateAtoms(repNow === 'space' ? 'space' : 'ball');
      updateBonds();
      return true;
    },
    setScheme(name) {
      schemeName = name;
      computeBase(name);
      applyColors();
    },
    selectChain(id) {
      chainFocus = id == null ? null : id;
      applyColors();
    },
    showChain(id, on) {
      if (on) hiddenChains.delete(id);
      else hiddenChains.add(id);
      if (ribbon) ribbon.setChainVisible(id, !!on);
      updateAtoms(repNow === 'space' ? 'space' : 'ball');
      updateBonds();
    },
    setHide(opts) {
      if ('waters' in opts) hideWaters = !!opts.waters;
      if ('hydrogens' in opts) hideH = !!opts.hydrogens;
      if ('het' in opts) hideHet = !!opts.het;
      if ('backbone' in opts) backboneOnly = !!opts.backbone;
      updateAtoms(repNow === 'space' ? 'space' : 'ball');
      updateBonds();
    },
    showAll() {
      hiddenChains.clear();
      hiddenAtoms.clear();
      hideH = true;
      hideWaters = true;
      hideHet = false;
      backboneOnly = false;
      selection = null;
      if (ribbon) ribbon.showAllChains();
      updateAtoms(repNow === 'space' ? 'space' : 'ball');
      updateBonds();
      applyColors();
    },
    selectResidues: residuesIn,
    selectAround: around,
    setSelection(indices) {
      selection = indices && indices.length ? new Set(indices) : null;
      applyColors();
      return selection ? selection.size : 0;
    },
    hideSelection(indices) {
      for (const i of indices) hiddenAtoms.add(i);
      updateAtoms(repNow === 'space' ? 'space' : 'ball');
      updateBonds();
    },
    showOnly(indices) {
      const keepSet = new Set(indices);
      hiddenAtoms.clear();
      for (let i = 0; i < keep.length; i++) if (!keepSet.has(i)) hiddenAtoms.add(i);
      selection = keepSet;
      applyColors();
      updateAtoms(repNow === 'space' ? 'space' : 'ball');
      updateBonds();
    },
    clearSelection() {
      selection = null;
      applyColors();
    },
    setHydrogens(on) {
      hideH = !on;
      updateAtoms(repNow === 'space' ? 'space' : 'ball');
    },
    dispose() {
      if (ribbon) ribbon.dispose();
      root.traverse((o) => {
        if (o.geometry) o.geometry.dispose();
        if (o.material) o.material.dispose();
      });
    },
  };
}

/** A PDB file (or the .gz holding one) into a scene of its own. */
export async function readStructure(bytes, name, opts) {
  const raw = await inflate(bytes);
  const text = new TextDecoder('utf-8').decode(raw);
  const parsed = parsePdb(text, name || '');
  if (!parsed.atoms.length) throw new Empty();
  return buildScene(parsed, opts);
}
