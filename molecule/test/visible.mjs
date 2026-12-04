// visibility smoke test: node test/visible.mjs   (needs npm install)
import { readFile } from 'node:fs/promises';
import { parsePdb, buildScene } from '../src/pdb.js';

const text = await readFile(new URL('./samples/1crn.pdb', import.meta.url), 'utf8');
const s = buildScene(parsePdb(text, '1crn.pdb'), {});
const c0 = s.counts();
console.log('all:', c0.atoms, 'shown:', c0.shown, 'waters:', c0.waters, 'bonds:', c0.bonds);
if (c0.shown !== c0.atoms) throw new Error('nothing hidden to begin with');

s.setHide({ backbone: true });
const c1 = s.counts();
console.log('backbone only:', c1.shown);
if (c1.shown >= c0.shown) throw new Error('backbone filter did nothing');

s.showAll();
s.showChain('A', false);
const c2 = s.counts();
console.log('chain A hidden:', c2.shown);
if (c2.shown !== 0) throw new Error('chain hide did not empty the scene');

s.showChain('A', true);
s.setHide({ het: true });
console.log('restored:', s.counts().shown);
if (s.counts().shown !== c0.shown) throw new Error('show all did not restore');
console.log('VISIBILITY OK');
