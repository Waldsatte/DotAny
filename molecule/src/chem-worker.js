// The small-molecule work of chem.js, off the window's thread: building a 3D shape can take seconds for a large
// molecule, and finding each molecule of a big drawing most of one. The page posts { id, fn, args } and is answered with
// { id, value } or { id, error }. chem.js fetches its data files relative to this script, which sits next to the page.
import * as C from './chem.js';

const ASKED = new Set([
  'readDrawing',
  'moleculeOf',
  'drawingParts',
  'flatten',
  'svgForPage',
  'exportDrawing',
  'shape3d',
  'facts',
  'drawingOfKet',
  'editable',
  'writeDrawing',
  'tidy',
  'analysis',
]);

self.onmessage = async ({ data: { id, fn, args } }) => {
  try {
    if (!ASKED.has(fn)) throw new Error('chem: no such call: ' + fn);
    self.postMessage({ id, value: await C[fn](...args) });
  } catch (e) {
    self.postMessage({ id, error: String((e && e.message) || e) });
  }
};
