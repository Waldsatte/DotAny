// This tool's own commands. The family's are in @dotany/web/backend.js.
import { invoke } from '@dotany/web/backend.js';

/** The structure's bytes, whole, as an ArrayBuffer. Rejects with 'missing', 'refused' or 'damaged'. */
export const readStructure = (path) => invoke('read_structure', { path });
/** The page has read it: now it's the open file, watched and on the recent list. */
export const adoptStructure = (path) => invoke('adopt_structure', { path });
/** A picture of the stage, written whole. It isn't the structure, so it doesn't go on the recent list. */
export const savePicture = (path, bytes, picture) =>
  invoke('save_picture', bytes, { headers: { path: encodeURIComponent(path), picture: picture ? '1' : '0' } });
