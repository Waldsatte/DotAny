// Builds the page into dist/ with the family's build: shared/scripts/build.mjs. Only what is this tool's own is here.
import { buildTool } from '../../shared/scripts/build.mjs';
import { lameNotices } from '../../shared/sound-encode/notices.mjs';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkDeps } from './check-deps.mjs';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
// the formats DotAny Audio leaves out stay out: no code for them is ever compiled in (check-deps.mjs)
console.log('deps', JSON.stringify(checkDeps()));

// the C libraries' sources are in the crates that build them: shared/sound-encode (LAME, libFLAC) and shared/sound (libopenmpt)
const vendor = (crate, f) => readFileSync(join(root, '../shared', crate, 'vendor', f), 'utf8');
await buildTool({
  root,
  name: 'DotAny Audio',
  // the recent-files rows' icon, then the tool's own buttons
  icons: {
    file: 'file-audio',
    play: 'play',
    pause: 'pause',
    prev: 'skip-back',
    next: 'skip-forward',
    adjust: 'audio-lines',
    undo: 'undo-2',
    redo: 'redo-2',
    trash: 'trash-2',
    crop: 'crop',
    image: 'image-plus',
    volume: 'volume-2',
    mute: 'volume-x',
    reverse: 'arrow-left-right',
  },
  // what LAME's, libFLAC's and libopenmpt's licences ask to be said about how they ship, before the fonts
  notices: {
    before: [
      ...lameNotices(),
      { title: 'libFLAC 1.5.0', text: vendor('sound-encode', 'flac/COPYING.Xiph') },
      {
        title: 'libopenmpt 0.8.9, which plays MOD, XM, S3M and IT',
        text:
          "Built from the source in the folder shared/sound/vendor/libopenmpt of DotAny's source (https://lib.openmpt.org), without the third-party decoders its release carries. It was not modified.\n\n"
          + vendor('sound', 'libopenmpt/LICENSE'),
      },
    ],
  },
});
