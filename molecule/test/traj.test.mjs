// Gromacs trajectories: a real two-frame excerpt of each format, cross-checked against one another.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { readTrajectory, TrajError } from '../src/traj.js';

const load = async (name) => new Uint8Array(await readFile(new URL('./samples/' + name, import.meta.url)));

test('XTC: two frames, 22 atoms, in angstroms', async () => {
  const t = readTrajectory(await load('two-frames.xtc'), 'two-frames.xtc', 22);
  assert.equal(t.format, 'XTC');
  assert.equal(t.natoms, 22);
  assert.equal(t.frames, 2);
  const c = t.coords(0);
  assert.equal(c.length, 66);
  for (const v of c) assert.ok(Number.isFinite(v) && Math.abs(v) < 100);
  // Gromacs writes nanometers; the reader gives angstroms
  assert.ok(Math.abs(c[0] - 4.3) < 0.05, 'first x ' + c[0]);
});

test('TRR: two frames, and the same first frame as the XTC', async () => {
  const t = readTrajectory(await load('two-frames.trr'), 'two-frames.trr', 22);
  assert.equal(t.format, 'TRR');
  assert.equal(t.frames, 2);
  const x = readTrajectory(await load('two-frames.xtc'), 'two-frames.xtc', 22);
  const a = t.coords(0),
    b = x.coords(0);
  for (let i = 0; i < a.length; i++) assert.ok(Math.abs(a[i] - b[i]) < 0.05, 'atom ' + i);
});

test('a Gromacs trajectory whose atom count is not the structure is refused', async () => {
  await assert.rejects(
    async () => readTrajectory(await load('two-frames.xtc'), 'two-frames.xtc', 23),
    (e) => e instanceof TrajError && e.code === 'count'
  );
});
