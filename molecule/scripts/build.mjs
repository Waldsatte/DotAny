// Builds the page into dist/ with the family's build: shared/scripts/build.mjs. Only what is this tool's own is here:
// its icons. fflate's licence travels with the page through the family's notices, which follow what the page imports.
import { buildTool } from '../../shared/scripts/build.mjs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

await buildTool({
  root: join(dirname(fileURLToPath(import.meta.url)), '..'),
  name: 'DotAny Molecule',
  // the recent-files rows' icon, then the tool's own buttons
  icons: {
    file: 'hexagon',
    parts: 'layers',
    ruler: 'ruler',
    eye: 'eye',
    hidden: 'eye-off',
    focus: 'scan-eye',
    close: 'x',
  },
});
