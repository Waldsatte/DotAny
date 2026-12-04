// Trajectories: DCD (CHARMM, NAMD, X-PLOR) and AMBER's text .trj, read into frames of coordinates. The topology is
// never in these files: the structure that is already open gives it, and the atom order must match it exactly.
//
// Gromacs XTC and TRR are recognised and refused with a word about what is coming; so is AMBER's NetCDF form.

import { readXtc } from './xtc.js';
import { readTrr } from './trr.js';

export class TrajError extends Error {
  constructor(code, detail) {
    super(code);
    this.code = code;
    this.detail = detail || '';
  }
}

const text = (b, i, n) => String.fromCharCode.apply(null, b.subarray(i, i + n));

/** What kind of trajectory these bytes are, by their first bytes and their first line. */
export function sniff(bytes) {
  if (bytes.length < 4) return null;
  if (bytes[0] === 0x43 && bytes[1] === 0x44 && bytes[2] === 0x46) return 'netcdf'; // CDF
  if (bytes[0] === 0x89 && text(bytes, 1, 3) === 'HDF') return 'netcdf';
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  // the first record is 84 bytes of control integers; its length is 84 too, but some writers say 80
  if (dv.getInt32(0, true) === 84 || dv.getInt32(0, false) === 84) return 'dcd';
  if (dv.getInt32(4, true) === 84 || dv.getInt32(4, false) === 84) return 'dcd';
  if (dv.getInt32(0, false) === 1995) return 'xtc'; // Gromacs XTC
  if (dv.getInt32(0, false) === 1993) return 'trr'; // Gromacs TRR
  // AMBER's text form: numbers in columns, sometimes under a title line
  const head = text(bytes, 0, Math.min(4096, bytes.length));
  const lines = head.split(/\r?\n/).slice(0, 8);
  const numeric = lines.filter((l) => /^[\s\d.+\-eE]+$/.test(l) && /\d/.test(l)).length;
  if (numeric >= 2) return 'amber';
  return null;
}

/* ---------- DCD ---------- */

function view(bytes) {
  return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}

/** The Fortran records of a DCD: where each one starts and how long it is. */
export function fortranRecords(dv, le) {
  const out = [];
  let o = 0;
  while (o + 8 <= dv.byteLength) {
    const n = dv.getInt32(o, le);
    if (n < 0 || o + n + 8 > dv.byteLength) break;
    out.push({ start: o + 4, len: n });
    o += n + 8;
  }
  return out;
}

export function readDcd(bytes) {
  const dv = view(bytes);
  let le = true;
  if (dv.getInt32(0, true) !== 84) {
    if (dv.getInt32(0, false) === 84) le = false;
    else if (dv.getInt32(4, true) === 84) le = true;
    else if (dv.getInt32(4, false) === 84) le = false;
    else throw new TrajError('badDcd');
  }
  const recs = fortranRecords(dv, le);
  if (recs.length < 3 || recs[0].len < 80) throw new TrajError('badDcd');
  const icntrl = [];
  for (let i = 0; i < 20; i++) icntrl.push(dv.getInt32(recs[0].start + i * 4, le));
  const natoms = dv.getInt32(recs[2].start, le);
  if (!(natoms > 0)) throw new TrajError('badDcd');
  // ICNTRL(11): the file carries a unit cell before each frame
  const cell = icntrl.length > 10 && icntrl[10] === 1;
  const frames = [];
  let k = 3;
  while (k < recs.length) {
    if (cell) {
      if (recs[k].len < 48) break;
      k += 1;
    }
    if (k + 2 >= recs.length) break;
    if (recs[k].len !== natoms * 4 || recs[k + 1].len !== natoms * 4 || recs[k + 2].len !== natoms * 4) break;
    frames.push({ x: recs[k].start, y: recs[k + 1].start, z: recs[k + 2].start });
    k += 3;
  }
  if (!frames.length) throw new TrajError('empty');
  return {
    format: 'DCD',
    natoms,
    frames: frames.length,
    coords(i) {
      const f = frames[i],
        out = new Float32Array(natoms * 3);
      for (let a = 0; a < natoms; a++) {
        out[a * 3] = dv.getFloat32(f.x + a * 4, le);
        out[a * 3 + 1] = dv.getFloat32(f.y + a * 4, le);
        out[a * 3 + 2] = dv.getFloat32(f.z + a * 4, le);
      }
      return out;
    },
  };
}

/* ---------- AMBER text .trj ---------- */

export function readAmberTrj(bytes, natoms) {
  const body = new TextDecoder('latin1').decode(bytes);
  const tokens = body.split(/\s+/).filter((s) => s && /^[-+]?[\d.]+([eE][-+]?\d+)?$/.test(s));
  const per = natoms * 3;
  const frames = Math.floor(tokens.length / per);
  if (!frames) throw new TrajError('badTrj');
  const nums = new Float32Array(frames * per);
  for (let i = 0; i < nums.length; i++) nums[i] = Number(tokens[i]);
  return {
    format: 'AMBER TRJ',
    natoms,
    frames,
    coords(i) {
      return nums.subarray(i * per, (i + 1) * per);
    },
  };
}

/** A trajectory file into frames, given the number of atoms the open structure has. */
export function readTrajectory(bytes, name, natoms) {
  if (bytes.length > 600 * 1024 * 1024) throw new TrajError('large');
  const kind = sniff(bytes);
  if (kind === 'dcd') {
    const t = readDcd(bytes);
    if (t.natoms !== natoms) throw new TrajError('count', t.natoms + '/' + natoms);
    return t;
  }
  if (kind === 'amber') {
    const t = readAmberTrj(bytes, natoms);
    return t;
  }
  if (kind === 'xtc' || kind === 'trr') {
    // Gromacs writes nanometers; the structure is in angstroms
    const t = kind === 'xtc' ? readXtc(bytes) : readTrr(bytes);
    if (t.natoms !== natoms) throw new TrajError('count', t.natoms + '/' + natoms);
    return {
      format: t.format,
      natoms: t.natoms,
      frames: t.frames,
      coords(i) {
        const c = t.coords(i);
        const out = new Float32Array(c.length);
        for (let k = 0; k < c.length; k++) out[k] = c[k] * 10;
        return out;
      },
    };
  }
  if (kind === 'netcdf') throw new TrajError('netcdf');
  throw new TrajError('unknown', name || '');
}
