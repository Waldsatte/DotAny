// Builds the page into dist/ with the family's build: shared/scripts/build.mjs. Only what is this tool's own is here.
import { buildTool } from '../../shared/scripts/build.mjs';
import { lameNotices } from '../../shared/sound-encode/notices.mjs';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
// LAME's and libFLAC's sources are in the crate that builds them, shared with Audio
const vendor = (f) => readFileSync(join(root, '../shared/sound-encode/vendor', f), 'utf8');
await buildTool({
  root,
  name: 'DotAny Recorder',
  // the recent-files rows' icon, then the tool's own buttons
  icons: {
    file: 'file-audio',
    list: 'list-music',
    mic: 'mic',
    computer: 'monitor',
    program: 'app-window',
    audio: 'audio-lines',
    play: 'play',
    pause: 'pause',
    rewind: 'rewind',
    forward: 'fast-forward',
    flag: 'flag',
    search: 'search',
    close: 'x',
    trash: 'trash-2',
  },
  // what LAME's and libFLAC's licences ask to be said about how they ship, with their licence texts
  notices: {
    before: [...lameNotices(), { title: 'libFLAC 1.5.0', text: vendor('flac/COPYING.Xiph') }],
  },
});
