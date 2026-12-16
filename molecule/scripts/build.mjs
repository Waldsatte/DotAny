// Builds the page into dist/ with the family's build: shared/scripts/build.mjs. Only what is this tool's own is here:
// its icons, the worker the small-molecule code runs in (src/chem-worker.js), and the two data files that code fetches
// (src/chem.js): Indigo's WebAssembly and OpenChemLib's tables. The libraries' licences travel with the page through the family's notices, which follow what
// the page imports.
import { buildTool } from '../../shared/scripts/build.mjs';
import { copyFileSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

// Indigo's WebAssembly has other people's libraries compiled into it; their licences are kept in licenses/indigo and
// said here in full. cairo may be taken under the LGPL 2.1 or the MPL 1.1: it is taken under the MPL 1.1, unchanged,
// and its source is in Indigo's repository (third_party/cairo) at the tag indigo-1.49.0
const lic = (f) =>
  readFileSync(join(root, 'licenses/indigo', f), 'utf8')
    .replace(/\r\n/g, '\n')
    .trim();
const inIndigo = (what) => `${what}, inside Indigo's WebAssembly (indigo-ketcher)`;
const before = [
  {
    title: inIndigo(
      'cairo 1.17.4, under the Mozilla Public License 1.1 (source: github.com/epam/Indigo, third_party/cairo)'
    ),
    text: lic('cairo-COPYING') + '\n\n' + lic('cairo-COPYING-MPL-1.1'),
  },
  { title: inIndigo('pixman'), text: lic('pixman-COPYING') },
  { title: inIndigo('FreeType'), text: lic('freetype-LICENSE.TXT') + '\n\n' + lic('freetype-FTL.TXT') },
  { title: inIndigo('libpng'), text: lic('libpng-LICENSE') },
  { title: inIndigo('zlib'), text: lic('zlib-LICENSE') },
  { title: inIndigo('Noto Sans (Google), the font labels are drawn in'), text: lic('googlefonts-OFL.txt') },
  { title: inIndigo('InChI'), text: lic('inchi-LICENCE') },
  { title: inIndigo('RapidJSON'), text: lic('rapidjson-license.txt') },
  { title: inIndigo('TinyXML-2'), text: lic('tinyxml2-LICENSE.txt') },
  { title: inIndigo('lunasvg 3.0.0'), text: lic('lunasvg-LICENSE') },
  { title: inIndigo('cppcodec'), text: lic('cppcodec-LICENSE') },
];

await buildTool({
  root,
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
    // the structure editor's tools
    skEdit: 'pen',
    skSelect: 'mouse-pointer-2',
    skSingle: 'minus',
    skDouble: 'equal',
    skTriple: 'menu',
    skWedge: 'triangle',
    skHash: 'triangle-dashed',
    skBenzene: 'hexagon',
    skPentagon: 'pentagon',
    skMore: 'ellipsis',
    skArrow: 'move-right',
    skPlus: 'plus',
    skText: 'type',
    skErase: 'eraser',
    skPlusCharge: 'circle-plus',
    skMinusCharge: 'circle-minus',
    skUndo: 'undo-2',
    skRedo: 'redo-2',
    skTidy: 'wand-sparkles',
    skDone: 'check',
    skReturn: 'file-input',
  },
  notices: { before },
  // the small-molecule work runs in a worker, beside the page (src/chem-worker.js)
  entries: ['src/chem-worker.js'],
});

// fetched by src/chem.js, in the worker, from chem/ next to the worker's script; buildTool has just emptied dist/
const pkg = (name) => join(root, 'node_modules', name);
const { version } = JSON.parse(readFileSync(join(pkg('indigo-ketcher'), 'package.json'), 'utf8'));
mkdirSync(join(root, 'dist/chem'), { recursive: true });
copyFileSync(join(pkg('indigo-ketcher'), `indigo-ketcher-${version}.wasm`), join(root, 'dist/chem/indigo.wasm'));
copyFileSync(join(pkg('openchemlib'), 'dist/resources.json'), join(root, 'dist/chem/ocl-resources.json'));
