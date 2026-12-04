// Builds the page into dist/ with the family's build (shared/scripts/build.mjs). Only what is this tool's own is here:
// its buttons' icons. three.js and the reader are part of the page bundle; nothing else is added.
import { buildTool } from '../../shared/scripts/build.mjs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

await buildTool({
  root,
  name: 'DotAny Molecule',
  // the recent-files rows' icon, then the tool's own buttons
  icons: {
    file: 'atom',
    chains: 'layers',
    info: 'info',
    home: 'scan-eye',
    eye: 'eye',
    eyeOff: 'eye-off',
    select: 'box-select',
  },
  notices: { before: [] },
});
