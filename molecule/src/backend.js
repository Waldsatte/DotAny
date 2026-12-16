// This tool's own commands. The family's are in @dotany/web/backend.js.
import { invoke } from '@dotany/web/backend.js';

/** The structure file's bytes, whole (a gzipped one as it is), as an ArrayBuffer. Rejects with 'missing', 'refused'
 *  or 'damaged'. */
export const readMolecule = (path) => invoke('read_molecule', { path });
/** The page has read it: now it's the open file, watched and on the recent list. */
export const adoptMolecule = (path) => invoke('adopt_molecule', { path });
/** Bytes the page made, written whole. A picture doesn't go on the recent list. */
export const saveMolecule = (path, bytes, picture) =>
  invoke('save_molecule', bytes, { headers: { path: encodeURIComponent(path), picture: picture ? '1' : '0' } });
/** The document a drawing was handed over from (`{ from }`) by another program, or null when it wasn't. */
export const handOff = (path) => invoke('hand_off', { path });
/** One file of a drawing handed back, written into the hand-off folder of the drawing at `path`. */
export const handBack = (path, name, bytes) =>
  invoke('hand_back', bytes, { headers: { path: encodeURIComponent(path), name: encodeURIComponent(name) } });
