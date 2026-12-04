// Run with: npm test  (node --test, after npm ci)
import test from 'node:test';
import assert from 'node:assert/strict';
import { parsePdb, inferBonds, readStructure, Empty } from '../src/pdb.js';
import { smoothRuns, dihedral, spline, sweep } from '../src/cartoon.js';
import { readTrajectory, TrajError } from '../src/traj.js';

const ALA = [
  'HEADER    TEST                                    01-JAN-00   TST1',
  'TITLE     A TINY TEST STRUCTURE',
  'CRYST1   30.000   30.000   30.000  90.00  90.00  90.00 P 1           1',
  'REMARK   2 RESOLUTION.    1.50 ANGSTROMS.',
  'HELIX    1   1 ALA A    1  ALA A    2  1                                   2',
  'ATOM      1  N   ALA A   1      11.104   6.134  -6.504  1.00 20.00           N',
  'ATOM      2  CA  ALA A   1      11.639   6.071  -5.147  1.00 20.00           C',
  'ATOM      3  C   ALA A   1      13.149   6.242  -5.196  1.00 20.00           C',
  'ATOM      4  O   ALA A   1      13.779   5.343  -4.599  1.00 20.00           O',
  'ATOM      5  N   ALA A   2      13.695   7.379  -5.843  1.00 20.00           N',
  'ATOM      6  CA  ALA A   2      14.999   7.636  -5.900  1.00 20.00           C',
  'TER',
  'HETATM    7 CA    CA A 101      20.000  20.000  20.000  1.00 30.00          CA',
  'HETATM    8  O   HOH A 201      25.000  25.000  25.000  1.00 40.00           O',
  'CONECT    1    2',
  'END',
].join('\n');

test('a PDB is read: atoms, chains, residues, header facts', () => {
  const s = parsePdb(ALA, 'test.pdb');
  assert.equal(s.atoms.length, 8);
  assert.equal(s.meta.chains.length, 1);
  assert.equal(s.meta.residues, 3);
  assert.equal(s.meta.resolution, 1.5);
  assert.equal(s.meta.ss.helix, 1);
  assert.equal(s.meta.waters, 1);
  assert.equal(s.meta.title, 'A TINY TEST STRUCTURE');
});

test('CA in a residue is a carbon; the calcium ion is calcium', () => {
  const s = parsePdb(ALA, 'test.pdb');
  assert.equal(s.atoms[1].el, 'C');
  assert.equal(s.atoms[6].el, 'CA');
});

test('bonds come from CONECT and from distances', () => {
  const s = parsePdb(ALA, 'test.pdb');
  const bonds = inferBonds(s.atoms, s.conect);
  assert.ok(
    bonds.some(([i, j]) => i === 1 && j === 2),
    'N-CA'
  );
  assert.ok(
    bonds.some(([i, j]) => i === 2 && j === 4),
    'peptide C-N'
  );
});

test('only the first model of an NMR file is read', () => {
  const text =
    'MODEL        1\nATOM      1  CA  ALA A   1       0.000   0.000   0.000  1.00 20.00           C\nENDMDL\n'
    + 'MODEL        2\nATOM      1  CA  ALA A   1       9.000   0.000   0.000  1.00 20.00           C\nENDMDL\n';
  const s = parsePdb(text, 'nmr.pdb');
  assert.equal(s.meta.models, 2);
  assert.equal(s.atoms.length, 1);
  assert.equal(s.atoms[0].x, 0);
});

test('the scene knows its own box, and says what it holds', async () => {
  const s = await readStructure(new TextEncoder().encode(ALA), 'test.pdb');
  const st = s.stats();
  assert.equal(st.atoms, 7); // the calcium stays in; only the water is apart
  assert.equal(st.water, 1);
  assert.ok(s.root.userData.box.max.x > s.root.userData.box.min.x);
  s.dispose();
});

test('a file with no atoms is refused as empty', async () => {
  await assert.rejects(() => readStructure(new TextEncoder().encode('HEADER  EMPTY\nEND\n'), 'empty.pdb'), Empty);
});

/* ---------- cartoon ---------- */

test('a helix or strand shorter than a turn is a loop', () => {
  assert.deepEqual(smoothRuns(['H', 'H', 'L', 'H', 'H', 'H']), ['L', 'L', 'L', 'H', 'H', 'H']);
  assert.deepEqual(smoothRuns(['E', 'L', 'E', 'E']), ['L', 'L', 'E', 'E']);
});

test('the dihedral of four points on a plane is 0 or 180', () => {
  assert.ok(Math.abs(dihedral([0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0])) < 1e-6);
  assert.ok(Math.abs(Math.abs(dihedral([0, 0, 0], [1, 0, 0], [1, 1, 0], [2, 1, 0])) - 180) < 1e-6);
});

test('the spline passes through every residue and the ribbon keeps four corners', () => {
  const pts = [
    [0, 0, 0],
    [3.8, 0, 0],
    [7.6, 0.2, 0],
    [11.4, 0.4, 0.2],
  ];
  const sp = spline(pts, [1, 1, 1, 1], 5);
  assert.equal(sp.length, 16);
  assert.deepEqual(
    sp[0].p.map((v) => +v.toFixed(3)),
    [0, 0, 0]
  );
  assert.deepEqual(
    sp[15].p.map((v) => +v.toFixed(3)),
    [11.4, 0.4, 0.2]
  );
  for (const s of sp) assert.ok(Math.abs(Math.hypot(...s.t) - 1) < 1e-6);
  const sw = sweep(sp, 1, 0.12);
  assert.equal(sw.length, sp.length);
  assert.equal(sw[0].corners.length, 4);
});

/* ---------- trajectories ---------- */

function makeDcd(natoms, frames) {
  const parts = [];
  const push = (payload) => parts.push({ len: payload.length, payload });
  const icntrl = new Int32Array(20);
  icntrl[0] = 84;
  icntrl[1] = 1;
  icntrl[2] = 1;
  icntrl[3] = 1;
  push(new Uint8Array(icntrl.buffer));
  const title = new Uint8Array(80);
  title.set(new TextEncoder().encode('a test'), 0);
  push(title);
  push(new Uint8Array(new Int32Array([natoms]).buffer));
  for (let f = 0; f < frames; f++) {
    for (let c = 0; c < 3; c++) {
      const arr = new Float32Array(natoms);
      for (let a = 0; a < natoms; a++) arr[a] = f * 10 + c * 100 + a;
      push(new Uint8Array(arr.buffer));
    }
  }
  let total = 0;
  for (const p of parts) total += 8 + p.len;
  const out = new Uint8Array(total);
  const dv = new DataView(out.buffer);
  let o = 0;
  for (const p of parts) {
    dv.setInt32(o, p.len, true);
    o += 4;
    out.set(p.payload, o);
    o += p.len;
    dv.setInt32(o, p.len, true);
    o += 4;
  }
  return out;
}

test('a DCD is read frame by frame', () => {
  const bytes = makeDcd(3, 2);
  const t = readTrajectory(bytes, 'a.dcd', 3);
  assert.equal(t.format, 'DCD');
  assert.equal(t.frames, 2);
  assert.equal(t.natoms, 3);
  assert.deepEqual(Array.from(t.coords(0)).slice(0, 3), [0, 100, 200]);
  assert.deepEqual(Array.from(t.coords(1)).slice(0, 3), [10, 110, 210]);
});

test('a trajectory whose atom count is not the structure is refused', () => {
  const bytes = makeDcd(3, 1);
  assert.throws(
    () => readTrajectory(bytes, 'a.dcd', 4),
    (e) => e instanceof TrajError && e.code === 'count'
  );
});

test('AMBER text .trj is read, title line and all', () => {
  const bytes = new TextEncoder().encode('title\n1.0 2.0 3.0\n4.0 5.0 6.0\n7.0 8.0 9.0\n');
  const t = readTrajectory(bytes, 'a.trj', 1);
  assert.equal(t.format, 'AMBER TRJ');
  assert.equal(t.frames, 3);
  assert.deepEqual(Array.from(t.coords(2)), [7, 8, 9]);
});

test('the models of an NMR file are frames', () => {
  const text =
    'MODEL        1\n'
    + 'ATOM      1  CA  ALA A   1       0.000   0.000   0.000  1.00 20.00           C\n'
    + 'ENDMDL\n'
    + 'MODEL        2\n'
    + 'ATOM      1  CA  ALA A   1       9.000   0.000   0.000  1.00 20.00           C\n'
    + 'ENDMDL\n';
  const s = parsePdb(text, 'nmr.pdb');
  assert.equal(s.meta.models, 2);
  assert.equal(s.traj.frames, 2);
  assert.equal(s.traj.coords(1)[0], 9);
});
