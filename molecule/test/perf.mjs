// node test/perf.mjs — 65k atoms, switching time
import { readFile } from 'node:fs/promises';
import { parsePdb, buildScene } from '../src/pdb.js';

const base = await readFile(new URL('./samples/1crn.pdb', import.meta.url), 'utf8');
const lines = base.split('\n').filter((l) => l.startsWith('ATOM'));
const COLS = 10,
  ROWS = 10,
  SHIFT = 60;
const chains = 'ABCDEFGHIJ';
const big = [];
let serial = 0;
for (let cy = 0; cy < COLS; cy++) {
  for (let cx = 0; cx < ROWS; cx++) {
    const chain = chains[(cy * ROWS + cx) % chains.length];
    for (const l of lines) {
      const x = parseFloat(l.slice(30, 38)) + cx * SHIFT;
      const y = parseFloat(l.slice(38, 46)) + cy * SHIFT;
      const z = parseFloat(l.slice(46, 54));
      serial++;
      const s =
        l.slice(0, 6)
        + String(serial).padStart(5)
        + l.slice(11, 21)
        + chain
        + l.slice(22, 30)
        + x.toFixed(3).padStart(8)
        + y.toFixed(3).padStart(8)
        + z.toFixed(3).padStart(8)
        + l.slice(54);
      big.push(s);
    }
  }
}
const text = ['HEADER    PERF TEST', ...big, 'END'].join('\n');
console.log('atoms in file:', big.length);

const t0 = performance.now();
const parsed = parsePdb(text, 'perf.pdb');
const t1 = performance.now();
const s = buildScene(parsed, {});
const t2 = performance.now();
console.log('parse', (t1 - t0).toFixed(0), 'ms; scene', (t2 - t1).toFixed(0), 'ms; bonds', s.bonds.length);

const time = (label, fn) => {
  const a = performance.now();
  fn();
  const ms = performance.now() - a;
  console.log(label.padEnd(22), ms.toFixed(1), 'ms');
  return ms;
};
time('scheme: chain', () => s.setScheme('chain'));
time('scheme: bfactor', () => s.setScheme('bfactor'));
time('scheme: element', () => s.setScheme('element'));
time('representation: space', () => s.setRepresentation('space'));
time('representation: ball', () => s.setRepresentation('ball'));
time('hide: backbone', () => s.setHide({ backbone: true }));
time('hide: off', () => s.setHide({ backbone: false }));
const range = s.selectResidues('A', 1, 46);
time('select: 46 residues', () => s.setSelection(range));
const near = s.selectAround(range, 5);
time('select: within 5 A', () => s.setSelection(near));
time('show only', () => s.showOnly(near));
time('show all', () => s.showAll());
console.log('selected', range.length, 'near', near.length);
